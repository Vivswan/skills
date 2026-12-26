// One reviewer's launch: how codex is confined (its own read-only sandbox, or the snapshot copy when that
// cannot start or --network asks), the prompt as the reviewer receives it, the spawn as a CLI (copilot) or
// an ACP session (codex, claude), the stall clock, and the settling that records the status and releases
// the copy. run-review.mts plans and runs it from the form it parsed: foreground, monitor, or background.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AcpEnd, PermissionPolicy, ToolCallFacts } from "./acp.mts";
import { removeTree, snapshotRepository, withoutGitEnv } from "./copy-mode.mts";
import type { CompanionPage } from "./criteria.mts";
import type { Scratch } from "./scratch.mts";
import { removeTrustEntries } from "./trust-entry.mts";
import { usageError } from "./usage.mts";
import type { Tool } from "./verdict.mts";

// --- Self-build: as source, bundle into <skill>/.build/ and run it; as the bundle, do nothing.
// template/scripts/self-build.mts owns this block; the smoke test keeps every copy identical.

function bundleFingerprint(scripts: string, manifest: string): string {
  // What the build reads, by relative path and bytes: every script and the manifest. The names
  // are the same read from the skill and read from a scratch copy of it.
  const inputs = readdirSync(scripts, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".mts"))
    .sort()
    .map((name): [string, string] => [join("scripts", name), join(scripts, name)]);
  inputs.push(["package.json", manifest]);
  const hash = createHash("sha256");
  for (const [name, path] of inputs) {
    hash.update(name).update("\0").update(readFileSync(path)).update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function buildPaths(source: string) {
  // An entry may sit below scripts/: the skill root is the parent of the scripts/ with the
  // manifest beside it. Every ancestor of a running script is a directory, so ENOENT is the one
  // absence. A manifest that cannot be read (EACCES, ELOOP) is thrown, never walked past.
  let scripts = dirname(source);
  while (
    basename(scripts) !== "scripts" ||
    statSync(join(dirname(scripts), "package.json"), { throwIfNoEntry: false }) === undefined
  ) {
    if (dirname(scripts) === scripts) {
      console.error(`broken: no scripts/ directory with a package.json beside it above ${source}`);
      console.error("next: reinstall the skill");
      process.exit(2);
    }
    scripts = dirname(scripts);
  }
  const skill = dirname(scripts);
  // The bundle is named by the fingerprint of its inputs, so an edit builds a new file beside the
  // old one and a published bundle is never replaced.
  const stem = join(skill, ".build", relative(scripts, source).replace(/\.mts$/, "."));
  const fingerprint = bundleFingerprint(scripts, join(skill, "package.json"));
  return { scripts, skill, stem, built: `${stem}${fingerprint}.js` };
}

/** Runs bun with `args`: null once it exits 0, else the broken block's detail lines and next step. */
function bunFailure(args: string[]): { detail: string[]; next: string } | null {
  const step = spawnSync("bun", args, { stdio: ["ignore", "ignore", "pipe"] });
  if (step.error !== undefined) {
    return { detail: [`bun could not run, ${step.error.message}`], next: "put bun on PATH" };
  }
  if (step.status === 0) return null;
  const words = step.stderr.toString().trimEnd();
  const ended =
    step.status === null
      ? `bun ${args[0]} was killed by ${step.signal ?? "a signal"}`
      : `bun ${args[0]} exited ${step.status}`;
  return {
    detail: [ended, ...words.split("\n").filter(Boolean)],
    next: "fix what bun names, then rerun",
  };
}

function touched(built: string): boolean {
  // A start is a touch, so a bundle's age counts from its last use. ENOENT is the one absence.
  try {
    const now = new Date();
    utimesSync(built, now, now);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

function publish(bundle: string, built: string): void {
  // One link, which fails once another run has published this fingerprint: that bundle may be
  // starting, so it stays, and this start is a use of it like any other. One pruned between the
  // two calls gives way to the link.
  try {
    linkSync(bundle, built);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!touched(built)) publish(bundle, built);
  }
}

function build(source: string, scripts: string, skill: string, stem: string): string | null {
  // bun build resolves installed packages only, from a node_modules beside the entry, and two
  // first runs at once must never share one: each build gets its own scratch under .build/.
  mkdirSync(join(skill, ".build"), { recursive: true });
  const scratch = mkdtempSync(join(skill, ".build", "scratch-"));
  try {
    cpSync(scripts, join(scratch, "scripts"), { recursive: true });
    copyFileSync(join(skill, "package.json"), join(scratch, "package.json"));
    // The name comes from the copy the build reads, so an edit landing between the lookup and
    // the copy still publishes the bundle under the fingerprint of what is in it.
    const fingerprint = bundleFingerprint(join(scratch, "scripts"), join(scratch, "package.json"));
    const built = `${stem}${fingerprint}.js`;
    const entry = join(scratch, "scripts", relative(scripts, source));
    const bundle = join(scratch, "bundle.js");
    const failed =
      bunFailure(["install", "--production", "--no-save", "--cwd", scratch]) ??
      bunFailure(["build", entry, "--target", "bun", "--outfile", bundle]);
    if (failed !== null) {
      console.error("broken: the skill's bundle did not build");
      for (const line of failed.detail) console.error(`  ${line}`);
      console.error(`next: ${failed.next}`);
      return null;
    }
    mkdirSync(dirname(built), { recursive: true });
    publish(bundle, built);
    return built;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function pruneBundles(stem: string, built: string): void {
  // A bundle of another fingerprint is one an edit left behind. One no run has started for an
  // hour goes, and never by the run that built the current one.
  const name = basename(stem);
  for (const entry of readdirSync(dirname(stem))) {
    const path = join(dirname(stem), entry);
    const sibling = entry.startsWith(name) && /^[0-9a-f]{12}\.js$/.test(entry.slice(name.length));
    if (!sibling || path === built) continue;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && Date.now() - stat.mtimeMs > 3_600_000) rmSync(path, { force: true });
  }
}

function ensureBuilt(source: string): Promise<boolean> {
  if (!source.endsWith(".mts")) return Promise.resolve(false);
  const paths = buildPaths(source);
  let built = paths.built;
  if (touched(built)) {
    pruneBundles(paths.stem, built);
  } else {
    const published = build(source, paths.scripts, paths.skill, paths.stem);
    if (published === null) process.exit(2);
    built = published;
  }
  // The bundle runs on this process's stdio, and a signal to this process goes on to it; this
  // process then ends as the bundle did, by its status, or by the same signal once the forwarding
  // is off and the signal's default is back.
  const run = spawn("bun", [built, ...process.argv.slice(2)], { stdio: "inherit" });
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const forward = (signal: NodeJS.Signals) => {
    run.kill(signal);
  };
  for (const signal of signals) process.on(signal, forward);
  return new Promise((resolve) => {
    const settle = (status: number | null, signal: NodeJS.Signals | null) => {
      for (const name of signals) process.off(name, forward);
      if (signal !== null) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = status ?? 1;
      resolve(true);
    };
    run.on("exit", settle);
    // A bundle that never started (no bun on PATH) emits error and no exit: that is the run's
    // failure.
    run.on("error", (error) => {
      console.error(`broken: the bundle did not start, ${error.message}`);
      console.error("next: put bun on PATH");
      settle(1, null);
    });
  });
}

// Only the command builds; a test or a sibling importing this file must not.
if (import.meta.main && (await ensureBuilt(import.meta.path))) process.exit();

// Loaded below the guard: a static import is hoisted above it and would resolve on the source path.

const { startAcpSession } = await import("./acp.mts");
const { skillDirs, withCriteria } = await import("./criteria.mts");
const { recordStatus } = await import("./scratch.mts");
const { isRecord } = await import("./verdict.mts");
const z = await import("zod/mini");

/** copilot runs as a CLI with an argv, and codex and claude as ACP sessions (acp.mts) with none. */
type CliTool = Extract<Tool, "copilot">;
type AcpTool = Exclude<Tool, "copilot">;

/** Each ACP reviewer's adapter on PATH, its read-only session mode, and whether named pages' skill dirs join its session. */
const ACP_REVIEWERS: Record<AcpTool, { adapter: string; mode: string; pageDirs: boolean }> = {
  // read-only: a command or an edit asks and is refused, and its sandbox reads anywhere.
  codex: { adapter: "codex-acp", mode: "read-only", pageDirs: false },
  // plan: reads inside the session's directories run unasked, and anything that asks is refused.
  claude: { adapter: "claude-agent-acp", mode: "plan", pageDirs: true },
};

/** The argv a CLI reviewer gets, each of copilot's flags with its reason beside it. */
const TOOL_ARGS: Record<CliTool, (prompt: string, pageDirs: string[]) => string[]> = {
  copilot: (prompt, pageDirs) => [
    // -p takes the next argument, so the prompt follows it at once.
    "-p",
    prompt,

    // -s prints the agent response alone, no stats, in the default text output format.
    "-s",

    // The allow-list only hides tools.
    // A deny outranks every allow, so the deny flags ride along as belt and braces.
    "--available-tools=view,rg,glob",
    "--deny-tool=write",
    "--deny-tool=shell",
    "--disable-builtin-mcps",

    // Each named page's skill dir: file access stops at the cwd and the temp dir, and -p has no one to
    // approve a read past them.
    ...pageDirs.flatMap((dir) => ["--add-dir", dir]),
  ],
};

/** The labels a step line carries: the stream's life, and the reviewer's kill and exit. */
const STEP_LABELS = ["stream", "reviewer"] as const;

/** The column a step line's fact starts in: the longest label and two spaces. */
const LABEL_WIDTH = Math.max(...STEP_LABELS.map((label) => label.length)) + 2;

type StepLabel = (typeof STEP_LABELS)[number];

/** The binary a tool needs on PATH: its adapter for an ACP reviewer, itself for a CLI one. */
function binaryOf(tool: Tool): string {
  return tool === "copilot" ? tool : ACP_REVIEWERS[tool].adapter;
}

/** The reviewer's binary is not on PATH, exit 2: the block names it and the install that puts it there. */
export function binaryMissing(tool: Tool): string {
  const binary = binaryOf(tool);
  const next =
    tool === "copilot"
      ? "install the copilot CLI"
      : `npm install -g @agentclientprotocol/${binary}`;
  return `broken: reviewer binary not found, ${binary}\nnext: ${next}\n`;
}

/** A progress line, no newline: `label` padded to the fact column, then `fact`. */
export function stepLine(label: StepLabel, fact: string): string {
  return `${label.padEnd(LABEL_WIDTH)}${fact}`;
}

/** What the launch runs under beyond the sandbox: the stall clock, the criteria appended to the prompt, and for
 * codex the adapter's CODEX_CONFIG (null for the other reviewers). */
export interface Rules {
  stallSeconds: number;
  criteria: readonly CompanionPage[];
  codexConfig: string | null;
}

/** The CLI reviewer's argv; the prompt travels as one element, so backticks and $() stay literal. */
interface Delivery {
  args: string[];
}

function argvDelivery(tool: CliTool, prompt: string, criteria: readonly CompanionPage[]): Delivery {
  return { args: TOOL_ARGS[tool](prompt, skillDirs(criteria)) };
}

/** The adapter's environment inside the copy: no GIT_* variable, and the one canonical CODEX_HOME, which the cleanup
 * of the copy's trust entries reads too. */
type CopyEnv = NodeJS.ProcessEnv & { CODEX_HOME: string };

/** How the reviewer is confined. `read-only` is every reviewer's own sandbox.
 * `copy` is codex with no sandbox at all, run inside a snapshot of the
 * repository under the scratch dir: nothing enforces read-only there. The
 * copy keeps a write the prompt forbade out of the checkout under review by
 * path alone (an absolute symlink into the real checkout is the exception),
 * and dies with the review. The copy is taken when codex's sandbox cannot
 * start, or by choice under --network, for a shell that reaches the network;
 * `cause` says which and keys the prompt's notice, `reason` says it in words.
 * The report and the launch record name the mode. */
export type Launch =
  | { sandbox: "read-only" }
  | {
      sandbox: "copy";
      cause: CopyCause;
      reason: string;
      root: string;
      subdir: string;
      env: CopyEnv;
    };

/** Why codex reviews the snapshot copy: --network asked for it over a working sandbox, or the sandbox cannot start. */
type CopyCause = "network" | "no-sandbox";

/** What the copy mode tells the reviewer, by cause. */
interface CopyReason {
  cause: CopyCause;
  reason: string;
}

/** The probe goes through the adapter's passthrough, so it tests the codex the review runs, under the review's own profile (the long flag: codex 0.138 knows no -P); a home set to :danger-full-access passes a bare probe unsandboxed. */
const SANDBOX_PROBE_ARGS = ["cli", "sandbox", "--permissions-profile", ":read-only", "--", "true"];

/** A probe past this reads as no refusal, so a hung codex, or an adapter without the passthrough, keeps the sandboxed launch. */
const SANDBOX_PROBE_TIMEOUT_MS = 15000;

/** The line a container that denies mount propagation prints before bubblewrap runs anything. */
const BWRAP_REFUSAL = /^bwrap: .*$/m;

/** Why codex's sandbox cannot start here, or null where it can. On Linux codex runs every sandboxed command under
 * bubblewrap, and a container whose AppArmor profile denies mount propagation refuses it at start (`bwrap: Failed to
 * make / slave: Permission denied`); a no-op under the sandbox shows that before the reviewer does. The adapter's
 * passthrough runs the codex the review runs (the one it bundles, or CODEX_PATH), which knows its bundled bubblewrap,
 * its /proc fallback, and Seatbelt on macOS; a codex on PATH the adapter would not use is no measure. */
function sandboxRefusal(): string | null {
  const probe = spawnSync(ACP_REVIEWERS.codex.adapter, SANDBOX_PROBE_ARGS, {
    stdio: ["ignore", "ignore", "pipe"],
    timeout: SANDBOX_PROBE_TIMEOUT_MS,
  });
  if (probe.error !== undefined || probe.status === 0) return null;

  return BWRAP_REFUSAL.exec(probe.stderr.toString())?.[0] ?? null;
}

const NETWORK_REASON = "--network asks for shell network, which codex's sandbox refuses";

/** Why codex reviews the snapshot copy, or null for its own sandbox: a network-only grant still starts bubblewrap,
 * so a sandbox refusal outranks --network. */
function copyReason(network: boolean): CopyReason | null {
  const refusal = sandboxRefusal();
  if (refusal !== null) {
    const asked = network ? "\n--network asked too" : "";
    return { cause: "no-sandbox", reason: `codex sandbox unavailable, ${refusal}${asked}` };
  }

  return network ? { cause: "network", reason: NETWORK_REASON } : null;
}

/** `path` absolute as codex absolutizes a relative CODEX_HOME: from the launcher's cwd, never the copy's, and
 * unnormalized, so realpath(3) follows a symlink before a later `..` steps out of it. */
function fromLauncherCwd(path: string): string {
  return isAbsolute(path) ? path : `${process.cwd()}/${path}`;
}

/** `path` canonical by realpath(3) when it is a directory, else the reason it is not. */
function walkedDirectory(path: string): { dir: string } | { reason: string } {
  let dir: string;
  try {
    dir = realpathSync.native(path);
  } catch (error) {
    return { reason: String(error) };
  }
  return statSync(dir).isDirectory() ? { dir } : { reason: "not a directory" };
}

/** codex's default home when CODEX_HOME is unset or empty: `~/.codex` built lexically from HOME, as codex
 * builds it (a `link/..` in HOME drops before any symlink walk), from the launcher's cwd. Where it is missing
 * the launcher makes it, that one directory and 0700 (its own policy; codex makes the directory itself on first
 * use), since codex accepts only a CODEX_HOME that exists; an explicit CODEX_HOME is never made. */
function defaultCodexHome(): string {
  const home = resolve(homedir(), ".codex");
  try {
    mkdirSync(home, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      usageError(`the codex home ${home} cannot be made: ${String(error)}`);
    }
  }
  return home;
}

/** The adapter's environment inside the copy, whose CODEX_HOME is the one home the cleanup reads too, so both
 * read one config file. No GIT_* variable travels, since one would name the live repository. The home is
 * resolved as codex resolves it (its find_codex_home): CODEX_HOME, set and not empty, from the launcher's cwd
 * and canonical; else `~/.codex`, which codex builds lexically from HOME (Bun's homedir returns a relative one
 * as it is, and codex would read it from its own cwd, the copy), made where missing and handed over canonical
 * too. A home that cannot be walked, or made, is a usage error here, where codex would die on it inside the
 * adapter. */
function copyEnvironment(): CopyEnv {
  const given = process.env.CODEX_HOME;
  const wanted = given ? fromLauncherCwd(given) : defaultCodexHome();
  const walked = walkedDirectory(wanted);
  if ("reason" in walked) {
    const named = given ? `CODEX_HOME ${given}` : `the codex home ${wanted}`;
    usageError(`${named} cannot be resolved as codex resolves it: ${walked.reason}`);
  }

  return { ...withoutGitEnv(process.env), CODEX_HOME: walked.dir };
}

export function planLaunch(tool: Tool, network: boolean): Launch {
  if (network && tool !== "codex") {
    usageError(
      "--network applies to codex alone\nclaude's plan mode has its web tools\ncopilot cannot reach the network",
    );
  }
  if (tool !== "codex") return { sandbox: "read-only" };

  const why = copyReason(network);
  if (why === null) return { sandbox: "read-only" };
  const { cause, reason } = why;

  const toplevel = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (toplevel.status !== 0) {
    usageError(
      `${process.cwd()} is not inside a git repository, so there is nothing to snapshot\n${reason}`,
      "rerun from inside a git repository",
    );
  }
  const root = toplevel.stdout.toString().trim();
  // git reports the toplevel by real path; a cwd reached through a symlink,
  // or one outside the toplevel it reported (GIT_DIR and GIT_WORK_TREE point
  // elsewhere), gets the copy's root rather than a twin outside the copy.
  const rel = relative(root, realpathSync(process.cwd()));
  const outside = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  const subdir = outside ? "" : rel;
  return { sandbox: "copy", cause, reason, root, subdir, env: copyEnvironment() };
}

/** A kill of this process reaches the reviewer, so neither it nor its copy
 * outlives the launcher. Installed first: a signal during the synchronous
 * steps (the prompt read and the removal of its minted dir, the probe, the
 * snapshot) is held until they return, by which time the reviewer exists (or
 * its spawn failure is already recorded) and the kill settles it, copy removed
 * and status recorded. With no reviewer to forward to (the parent of a
 * --background launch, a usage error on the way), the launcher ends by the
 * signal, as it would with no listener. Signal listeners do not hold the event
 * loop open, so a finished launcher still exits normally. */
export function forwardSignals(): { child: ReturnType<typeof spawn> | null } {
  const holder: { child: ReturnType<typeof spawn> | null } = { child: null };
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const forward = (signal: NodeJS.Signals) => {
    if (holder.child !== null) {
      killTree(holder.child, signal);
      return;
    }
    for (const name of signals) process.off(name, forward);
    process.kill(process.pid, signal);
  };
  for (const signal of signals) process.on(signal, forward);
  return holder;
}

/** The reviewer leads its own process group (spawned detached), so the signal reaches the
 * children it leaves behind: a stuck helper of codex's once held a silent review for hours.
 * The child alone is the fallback once its group is gone. */
function killTree(child: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

interface ReviewerHooks {
  /** Fires once, on the reviewer's first stdout byte or ACP event. */
  onLife?: () => void;

  /** The reviewer never ran: the spawn failed, or in copy mode the snapshot did; onDone never follows it. */
  onSpawnError: (error: Error) => void;

  /** Receives the recorded status: "0" is the only success. */
  onDone: (status: string) => void;
}

/** The descriptors one run holds until it settles: the stream capture and its stderr. */
interface CaptureFds {
  out: number;
  err: number;
}

/** What the copy mode adds to a run. */
interface CopyMode {
  /** The snapshot, removed when the run settles. */
  copy: string;

  /** Where the session runs: the cwd's twin inside the copy, else the copy's root, by real path. */
  cwd: string;

  /** The keys codex persists the session's trust under: the copy's root (the session directory's git root) and that directory itself when it is a subdirectory. */
  trustKeys: string[];

  /** The adapter's environment inside the copy; its canonical CODEX_HOME is the home the cleanup reads. */
  env: CopyEnv;
}

/** What a run holds while the reviewer works: where the bytes go, what the close handler records, and what settling releases. */
interface Run {
  tool: Tool;
  scratch: Scratch;
  criteria: readonly CompanionPage[];
  sandbox: "copy" | undefined;
  stallSeconds: number;
  fds: CaptureFds;
  copyMode: CopyMode | null;
  warn: (line: string) => void;
}

function openCaptureFds(scratch: Scratch): CaptureFds {
  return { out: openSync(scratch.outFile, "w"), err: openSync(scratch.errFile, "w") };
}

/** A snapshot that failed midway is removed with the failure and named, for the caller to report as a spawn failure. */
function prepareCopyMode(
  launch: Extract<Launch, { sandbox: "copy" }>,
  scratch: Scratch,
  warn: (line: string) => void,
): { ok: true; copyMode: CopyMode } | { ok: false; reason: string } {
  const snapshot = snapshotRepository(launch, scratch.dir, warn);
  if (!snapshot.ok) return snapshot;

  const root = realpathSync(snapshot.copy);
  const trustKeys = snapshot.cwd === root ? [root] : [root, snapshot.cwd];
  return {
    ok: true,
    copyMode: { copy: snapshot.copy, cwd: snapshot.cwd, trustKeys, env: launch.env },
  };
}

/** Let go together on every path: the copy with the trust entries codex kept for it, then the descriptors. */
function releaseRun(
  fds: CaptureFds,
  copyMode: CopyMode | null,
  warn: (line: string) => void,
): void {
  if (copyMode !== null) {
    removeTree(copyMode.copy, warn);
    removeTrustEntries(copyMode.trustKeys, copyMode.env.CODEX_HOME, warn);
  }

  closeSync(fds.out);
  closeSync(fds.err);
}

/** A warning lands in review.err, which outlives the run and is named by a failure, as well as on stderr (ignored for a detached monitor). */
function warner(fds: CaptureFds): (line: string) => void {
  return (line) => {
    writeFileSync(fds.err, `${line}\n`);
    process.stderr.write(`${line}\n`);
  };
}

/** Every byte or event from the reviewer winds the stall clock. When it runs out, the reviewer's whole process
 * group is killed and the run is a stall: a stuck browser-extension host codex spawned once held a silent review
 * for three hours while a 3600 s wait ran. */
function stallClock(
  child: ReturnType<typeof spawn>,
  run: Run,
  onStall: () => void,
): { wind: () => void; stop: () => void } {
  let clock: ReturnType<typeof setTimeout> | null = null;
  const wind = () => {
    if (clock !== null) clearTimeout(clock);
    clock = setTimeout(() => {
      onStall();
      run.warn(stepLine("reviewer", `killing pid ${child.pid}`));
      killTree(child, "SIGKILL");
    }, run.stallSeconds * 1000);
  };
  wind();
  return {
    wind,
    stop: () => {
      if (clock !== null) clearTimeout(clock);
    },
  };
}

/** The one settling of a run: the status recorded, the copy and the descriptors released, the hook told. A spawn
 * failure emits 'error' and may still emit 'close', and an ACP end and the adapter's close both arrive, so the
 * first caller wins. */
function settler(
  run: Run,
  hooks: ReviewerHooks,
  clock: { stop: () => void },
  onRelease: () => void = () => {},
): { done: (status: string) => void; failed: (error: Error) => void } {
  let settled = false;
  const once = (handle: () => void) => {
    if (settled) return;
    settled = true;
    clock.stop();
    onRelease();
    releaseRun(run.fds, run.copyMode, run.warn);
    handle();
  };
  return {
    done: (status) =>
      once(() => {
        recordStatus(run.scratch, run.tool, {
          criteria: run.criteria,
          status,
          sandbox: run.sandbox,
        });
        hooks.onDone(status);
      }),
    failed: (error) => once(() => hooks.onSpawnError(error)),
  };
}

function stallStatus(run: Run): string {
  return `stalled: no stream event for ${run.stallSeconds} s`;
}

/** A CLI reviewer's stream is its stdout: every byte lands in the capture and winds the clock, and its exit code is the status. */
function watchCli(child: ReturnType<typeof spawn>, run: Run, hooks: ReviewerHooks): void {
  let sawLife = false;
  let stalled = false;
  const clock = stallClock(child, run, () => {
    stalled = true;
  });
  const settle = settler(run, hooks, clock);
  // stdio[1] and stdio[2] are "pipe" in the spawn call, so both streams exist; the null in their types only
  // covers other stdio configurations.
  child.stdout!.on("data", (chunk: Buffer) => {
    if (!sawLife) {
      sawLife = true;
      hooks.onLife?.();
    }
    clock.wind();
    writeFileSync(run.fds.out, chunk);
  });
  child.stderr!.on("data", (chunk: Buffer) => {
    clock.wind();
    writeFileSync(run.fds.err, chunk);
  });
  child.on("error", (error) => settle.failed(error));
  child.on("close", (code) => settle.done(stalled ? stallStatus(run) : String(code ?? "signal")));
}

function runCliReviewer(
  tool: CliTool,
  delivery: Delivery,
  scratch: Scratch,
  rules: Rules,
  hooks: ReviewerHooks,
): ReturnType<typeof spawn> | null {
  const { criteria } = rules;
  const fds = openCaptureFds(scratch);
  recordStatus(scratch, tool, { criteria });
  const warn = warner(fds);

  // spawn can also throw synchronously (e.g. a NUL byte in an argv element);
  // that must reach onSpawnError like an async spawn failure, not crash.
  let child: ReturnType<typeof spawn>;
  try {
    // stdin is 'ignore', never an open pipe a reviewer could wait on.
    child = spawn(tool, delivery.args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
  } catch (error) {
    releaseRun(fds, null, warn);
    hooks.onSpawnError(error instanceof Error ? error : new Error(String(error)));
    return null;
  }

  const run: Run = {
    tool,
    scratch,
    criteria,
    sandbox: undefined,
    stallSeconds: rules.stallSeconds,
    fds,
    copyMode: null,
    warn,
  };
  watchCli(child, run, hooks);
  return child;
}

/** codex's live web search, asked for in every codex launch: CODEX_CONFIG is a JSON object the adapter folds into the
 * session config, so web_search = live rides over whatever the caller set there, its other keys kept (a managed
 * install that caps the modes still wins). Unset or blank is none. */
export function codexConfig(): string {
  const raw = process.env.CODEX_CONFIG;
  const own = raw === undefined || raw.trim() === "" ? {} : callerCodexConfig(raw);
  return JSON.stringify({ ...own, web_search: "live" });
}

/** The caller's CODEX_CONFIG as the object it must be. Not JSON is refused here rather than by the adapter, which
 * dies on it at startup with no verdict to name the cause; not an object has nowhere to carry the key. The parser's
 * own message stays out of stderr: it quotes the text it stopped at, which may be a value. */
function callerCodexConfig(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    usageError("CODEX_CONFIG is not JSON");
  }
  if (!isRecord(parsed)) usageError("CODEX_CONFIG must be a JSON object");

  return parsed;
}

/** The adapter's environment: the launcher's own where nothing changes (claude), else the copy's or the launcher's
 * with codex's CODEX_CONFIG set. */
function adapterEnv(
  copyMode: CopyMode | null,
  config: string | null,
): NodeJS.ProcessEnv | undefined {
  if (copyMode === null && config === null) return undefined;

  const env = copyMode === null ? { ...process.env } : { ...copyMode.env };
  if (config !== null) env.CODEX_CONFIG = config;
  return env;
}

/** codex-acp's title for a request_permissions grant (its SandboxPermissionReporter), reported as kind "other". */
const SANDBOX_PERMISSIONS_TITLE = "Additional sandbox permissions";

/** A grant's rawInput asking for network alone: the adapter's profile, its filesystem part null or absent. */
const NETWORK_ONLY_GRANT = z.object({
  permissions: z.object({
    network: z.record(z.string(), z.unknown()),
    fileSystem: z.optional(z.null()),
  }),
});

/** Under codex's own read-only sandbox: reads and searches, since a command that asks is one the sandbox refuses. */
const READ_ONLY_KINDS = new Set(["read", "search"]);

/** Inside the snapshot copy, where the copy is what keeps a write out of the checkout: commands and fetches too. */
const COPY_KINDS = new Set([...READ_ONLY_KINDS, "execute", "fetch"]);

/** What a reviewer may do when it asks. claude's plan mode runs its read-only tools unasked, so whatever asks (a
 * write, a plan approval, a web tool its settings gate) is refused. codex's hosted web search is a search that never
 * asks. Inside the snapshot copy a sandbox-permission grant is allowed as well when it asks for network alone: it
 * answers codex's request_permissions with what it asked for, for the turn, where a command approval answers one
 * command. A grant with a filesystem part would let codex's own edits through unasked, so it is refused like the
 * edits. A file edit is refused under every confinement, and so is any other request whose kind no message named. */
function policyFor(tool: AcpTool, launch: Launch): PermissionPolicy {
  if (tool === "claude") return () => "deny";

  const copy = launch.sandbox === "copy";
  const allowed = copy ? COPY_KINDS : READ_ONLY_KINDS;
  return (toolCall) => {
    if (allowed.has(toolCall.kind)) return "allow";
    if (copy && toolCall.kind === "other" && networkOnlyGrant(toolCall)) return "allow";
    return "deny";
  };
}

/** The sandbox-permission request asking for network alone, read from the profile it carries. The display locations
 * are no proof: a filesystem entry on a special path (a project root) names no path there. */
function networkOnlyGrant(toolCall: ToolCallFacts): boolean {
  return (
    toolCall.title === SANDBOX_PERMISSIONS_TITLE &&
    NETWORK_ONLY_GRANT.safeParse(toolCall.rawInput).success
  );
}

const ADAPTER_CLOSE_GRACE_MS = 1000;

function runAcpReviewer(
  tool: AcpTool,
  launch: Launch,
  prompt: string,
  scratch: Scratch,
  rules: Rules,
  hooks: ReviewerHooks,
): ReturnType<typeof spawn> | null {
  const { criteria } = rules;
  const fds = openCaptureFds(scratch);
  const sandbox = launch.sandbox === "copy" ? "copy" : undefined;
  recordStatus(scratch, tool, { criteria, sandbox });
  const warn = warner(fds);

  let copyMode: CopyMode | null = null;
  if (launch.sandbox === "copy") {
    const built = prepareCopyMode(launch, scratch, warn);
    if (!built.ok) {
      releaseRun(fds, null, warn);
      hooks.onSpawnError(new Error(built.reason));
      return null;
    }
    copyMode = built.copyMode;
    // The reason's first line is the fact and any line after it its detail, then the step taken.
    warn(`warning: ${launch.reason.replaceAll("\n", "\n  ")}`);
    warn(`  reviewing a snapshot copy at ${copyMode.copy}`);
  }

  const run: Run = {
    tool,
    scratch,
    criteria,
    sandbox,
    stallSeconds: rules.stallSeconds,
    fds,
    copyMode,
    warn,
  };
  // A spawn failure settles the run and closes its descriptors before the session reports the broken stream,
  // so a line after the settling has nowhere to go and is dropped.
  const wound = { wind: () => {}, released: false };
  let sawLife = false;
  const capture = (line: Record<string, unknown>) => {
    if (wound.released) return;
    // Life is the adapter answering; the failure line is the launcher's own.
    if (!sawLife && line.event !== "failed") {
      sawLife = true;
      hooks.onLife?.();
    }
    writeFileSync(fds.out, `${JSON.stringify(line)}\n`);
  };
  let session: ReturnType<typeof startAcpSession>;
  try {
    session = startAcpSession({
      adapter: ACP_REVIEWERS[tool].adapter,
      args: [],
      cwd: copyMode?.cwd,
      additionalDirectories: ACP_REVIEWERS[tool].pageDirs ? skillDirs(rules.criteria) : [],
      env: adapterEnv(copyMode, rules.codexConfig),
      mode: ACP_REVIEWERS[tool].mode,
      prompt,
      policy: policyFor(tool, launch),
      capture: (line) => {
        capture(line);
        wound.wind();
      },
      stderr: (chunk) => {
        if (wound.released) return;
        writeFileSync(fds.err, chunk);
        wound.wind();
      },
    });
  } catch (error) {
    releaseRun(fds, copyMode, warn);
    hooks.onSpawnError(error instanceof Error ? error : new Error(String(error)));
    return null;
  }
  wound.wind = watchAcp(session, run, hooks, capture, () => {
    wound.released = true;
  });
  return session.child;
}

/** The session's end is the review's: a stop the verdict reads, or a failure the capture names. The adapter idles
 * after the turn, so the launcher ends it, and the run settles once both the session and the adapter are done.
 * An adapter that dies first gets ADAPTER_CLOSE_GRACE_MS for the session to report the broken stream before the
 * exit itself is written as the failure. Returns the stall clock's wind, for the capture and the stderr to call. */
function watchAcp(
  session: ReturnType<typeof startAcpSession>,
  run: Run,
  hooks: ReviewerHooks,
  capture: (line: Record<string, unknown>) => void,
  onRelease: () => void,
): () => void {
  const { child } = session;
  let stalled = false;
  let ended: AcpEnd | null = null;
  let closed: { code: number | null } | null = null;
  const clock = stallClock(child, run, () => {
    stalled = true;
  });
  const settle = settler(run, hooks, clock, onRelease);
  // After the turn, the launcher's own SIGTERM is the normal close, status 0. An adapter whose stream
  // closed under the turn, by a forwarded signal or an exit of its own, settles as that death.
  const maybeSettle = () => {
    if (ended === null || closed === null) return;
    const gone = ended.kind === "failed" && ended.adapterGone;
    const death = gone ? String(closed.code ?? "signal") : "0";
    settle.done(stalled ? stallStatus(run) : death);
  };
  session.done.then((end) => {
    ended = end;
    if (end.kind === "failed") capture({ event: "failed", reason: end.reason });
    killTree(child, "SIGTERM");
    maybeSettle();
  });
  child.on("error", (error) => settle.failed(error));
  child.on("close", (code) => {
    closed = { code };
    maybeSettle();
    setTimeout(() => {
      if (ended !== null) return;
      ended = {
        kind: "failed",
        reason: `the adapter exited ${code ?? "on a signal"} before the turn ended`,
        adapterGone: true,
      };
      capture({ event: "failed", reason: ended.reason });
      maybeSettle();
    }, ADAPTER_CLOSE_GRACE_MS);
  });
  return clock.wind;
}

/** What one launch runs: the tool, how codex is confined, and the prompt as the CLI delivery or as the ACP request's text. */
export interface Reviewer {
  tool: Tool;
  launch: Launch;
  delivery: Delivery | null;
  prompt: string;
}

/** The reviewer behind one tool: copilot as the CLI the delivery names, the others as an ACP session. */
export function runReviewer(
  reviewer: Reviewer,
  scratch: Scratch,
  rules: Rules,
  hooks: ReviewerHooks,
): ReturnType<typeof spawn> | null {
  const { tool, launch, delivery, prompt } = reviewer;
  if (tool !== "copilot") return runAcpReviewer(tool, launch, prompt, scratch, rules, hooks);
  if (delivery === null) throw new Error(`${tool} needs a delivery`);

  return runCliReviewer(tool, delivery, scratch, rules, hooks);
}

/** How the CLI reviewer gets its prompt; an ACP reviewer gets it in the request and has no delivery. */
export function deliveryFor(
  tool: Tool,
  fullPrompt: string,
  criteria: readonly CompanionPage[],
): Delivery | null {
  return tool === "copilot" ? argvDelivery(tool, fullPrompt, criteria) : null;
}

/** The one sentence copy mode adds after the driver's prompt, by cause, so a codex with no web search tool still reaches a provider's page. */
const COPY_MODE_NOTICE: Record<CopyCause, string> = {
  network:
    "Your shell reaches the network in this review once you ask: request network through your sandbox permissions, which the launcher grants; " +
    "with no web search tool, do so for the `curl` that reads the documentation page, then cite the page.",
  "no-sandbox":
    "Your shell cannot run inside codex's sandbox in this review (it fails to start), so run a command with escalated permissions, outside the sandbox, which the launcher grants; " +
    "with no web search tool, run the `curl` that reads the documentation page that way, then cite the page.",
};

/** The prompt as the reviewer receives it: the driver's text, then the companion criteria, and in copy mode the
 * cause's notice between them. Under --network the sandbox runs read-only with networkAccess false, and a network
 * grant for the turn opens it. Where the sandbox cannot start, a sandboxed command dies at bubblewrap, grant or
 * not, and only a run with escalated permissions outside the sandbox gets through. */
export function reviewPrompt(
  prompt: string,
  launch: Launch,
  criteria: readonly CompanionPage[],
): string {
  if (launch.sandbox !== "copy") return withCriteria(prompt, criteria);

  const told = `${prompt.trimEnd()}\n\n${COPY_MODE_NOTICE[launch.cause]}\n`;
  return withCriteria(told, criteria);
}
