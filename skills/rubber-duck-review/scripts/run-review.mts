#!/usr/bin/env bun
/**
 * Launch a read-only cross-model reviewer and print its verdict as one JSON report.
 * Each reviewer CLI has a trap the launch retires; the usage text is USAGE below.
 *
 *   prompt through a shell       -> backticks and $(...) expand: spawn from an argv array
 *   stdin left open              -> a CLI reviewer blocks forever: 'ignore' for copilot, the protocol for an adapter
 *   a reviewer narrates first    -> an empty verdict reads as clean: a tool call must precede it
 *   a reviewer asks to write     -> the review refuses, the adapter ends the turn: the refusal is the failure's reason
 *   a refused read went on       -> claude's turn ran on and the read counted at its announcement: a read counts once completed unrefused
 *   a named page went unread     -> the criteria rode in unapplied: each page's section lines must appear in a counted read's output first
 *   predictable prompt path      -> one agent overwrites another's: prepare mints a private dir
 *   prompt dir outlives launch   -> launched prompt dirs piled up under tmp: the launch removes the one it accepted once read, prepare and a launch sweep minted ones past an hour, never the launch's own
 *   shared tmp dir               -> captures pile up: rubber-duck-* dirs older than 24 h are purged, and past 100 finished reviews the oldest go too
 *   bwrap denied in a container  -> codex's sandbox cannot start: review an unsandboxed snapshot copy
 *   cp -a of the checkout        -> venvs and nested worktrees weigh gigabytes: snapshot HEAD, the refs, the index
 *   codex reconnects mid-stream  -> an error event precedes the verdict: only a verdict-less capture fails
 *   the stream goes silent       -> a stuck child held one run for hours: --stall kills the reviewer's process group
 *   criteria pasted by hand      -> thirty rounds passed what the house rules forbid: the launcher names this collection's pages
 *   the bundle runs from .build/ -> paths off import.meta would miss scripts/: the skill root is two levels up either way
 *   the probe found its own codex -> PATH's codex answered for the one the adapter runs: the probe goes through codex-acp cli
 *   a fact lives on a provider's page -> review rounds passed a header-case bug: every codex launch asks for its live web search, --network opens its shell
 *   codex trusts the copy's directory -> one trust table per review piled up in config.toml: the launcher removes its own on exit
 *   the template denies the shell network -> a codex with no web search tool never asks for it in the copy: the copy-mode prompt says how, by why the copy was taken
 *   a named page outside the checkout -> copilot and claude could not read it unasked: each page's skill dir joins their readable dirs
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  closeSync,
  copyFileSync,
  cpSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { AcpEnd, PermissionPolicy, ToolCallFacts } from "./acp.mts";
import {
  isAbsence,
  pathPresent,
  removeTree,
  snapshotRepository,
  withoutGitEnv,
} from "./copy-mode.mts";
import type { CompanionPage } from "./criteria.mts";
import { removeTrustEntries } from "./trust-entry.mts";
import type { Extraction, NamedPage, Tool } from "./verdict.mts";

const SYNOPSIS = [
  "run-review.mts <codex|claude|copilot> <prompt-file> [--background] [--network] [--stall <s>]",
  "  [--criteria <names>|none]",
  "run-review.mts <codex|claude|copilot> --extract <output-file>",
  "run-review.mts <codex|claude|copilot> --extract --wait <output-file> [--timeout <s>]",
  "run-review.mts <codex|claude|copilot> <prompt-file> --capture <dir> [--network]",
  "  [--stall <s>]",
  "run-review.mts prepare <section>",
  "run-review.mts criteria [--criteria <names>|none]",
];
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  ...SYNOPSIS.slice(1).map((line) => `       ${line}`),
  "  --background        return at once with output-file: <path> and pid: <n>",
  "  --network           codex only: review the snapshot copy, so its shell reaches the network",
  "  --stall <s>         the seconds of silence that kill the reviewer as stalled (default: 900)",
  "  --criteria <names>  the skills whose Review Criteria ride along, comma-separated, or none",
  "  --extract           the verdict of an earlier launch, read from its output file",
  "  --wait              with --extract: poll every 2 s until the status lands",
  "  --timeout <s>       with --wait: give up, exit 1 (default: 3600)",
  "  --capture <dir>     internal: the launch record names the pages to review",
  "  --help, -h          this text, as the first argument",
  "prints: the JSON report: verdict, tool_calls, capture, trajectory, criteria",
  "        sandbox too, when codex reviewed the snapshot copy",
  "        --background: output-file: <path> and pid: <n>",
  "        prepare: the minted prompt file path",
  "        criteria: the companion block a launch appends",
  "exits:  0  a verdict printed, or a background launch started",
  "        1  no usable verdict, a stall, or --wait timed out, never a clean pass",
  "        2  usage, a reviewer binary missing, or codex's sandbox unavailable outside a repository",
].join("\n");

if (import.meta.main && (process.argv[2] === "--help" || process.argv[2] === "-h")) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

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
const { CriteriaError, companionBlock, selectCriteria, skillDirs, withCriteria } = await import(
  "./criteria.mts"
);
const { extractVerdict, isEnoent, isRecord, isTool } = await import("./verdict.mts");
const z = await import("zod/mini");

/** copilot runs as a CLI; codex and claude run as ACP sessions (acp.mts) and have no argv: ACP_REVIEWERS names the
 * adapter on PATH that serves each and the session mode the review needs. */
type CliTool = Extract<Tool, "copilot">;
type AcpTool = Exclude<Tool, "copilot">;

/** The ACP adapter on PATH for each reviewer, the session mode a read-only review needs, and whether the named
 * pages' skill dirs join the session as additional directories. */
const ACP_REVIEWERS: Record<AcpTool, { adapter: string; mode: string; pageDirs: boolean }> = {
  // read-only: a command or an edit asks and is refused, and its sandbox reads anywhere.
  codex: { adapter: "codex-acp", mode: "read-only", pageDirs: false },
  // plan: reads inside the session's directories run unasked, and anything that asks is refused.
  claude: { adapter: "claude-agent-acp", mode: "plan", pageDirs: true },
};

/**
 * The argv a CLI reviewer gets. copilot's flags:
 * - `-p` takes the next argument, so the prompt follows it at once, and `-s` strips the decoration from stdout.
 * - `--available-tools` is a visibility allow-list of the read tools (view, rg, glob). The deny flags stay as
 *   belt-and-braces, since a deny outranks every allow.
 * - `--add-dir` opens each named page's skill dir: file access stops at the cwd and the temp dir, and `-p` has no
 *   one to approve a read past them.
 * - copilot streams no JSON, so its stdout is plain text.
 */
const TOOL_ARGS: Record<CliTool, (prompt: string, pageDirs: string[]) => string[]> = {
  copilot: (prompt, pageDirs) => [
    "-p",
    prompt,
    "-s",
    "--available-tools=view,rg,glob",
    "--deny-tool=write",
    "--deny-tool=shell",
    "--disable-builtin-mcps",
    ...pageDirs.flatMap((dir) => ["--add-dir", dir]),
  ],
};

/** Every scratch dir under the OS tmp dir, a capture's or a prompt's, starts with this. */
const SCRATCH_PREFIX = "rubber-duck-";

/** A prompt dir minted by `prepare`; the prefix is what a launch checks first. */
const PROMPT_DIR_PREFIX = "rubber-duck-prompt-";

/** The launch record beside a capture; an exit status in it means the review ended. */
const STATUS_FILE = "review.status";

/** The named pages a launch record carries, as recordStatus writes them: each with its granted directory and its
 * section lines, never none. */
const RECORDED_PAGES = z.array(
  z.strictObject({
    name: z.string(),
    page: z.string(),
    dir: z.string(),
    section: z.array(z.string()).check(z.minLength(1)),
  }),
);

/** A scratch dir older than this goes at the next prepare or launch. */
const SCRATCH_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Past this many finished reviews the oldest go too: a busy day outruns the retention. */
const SCRATCH_KEEP = 100;

/** A minted prompt dir older than this goes at the next prepare or launch too: a launch removes its own once read, so one still standing was never launched. */
const PROMPT_DIR_RETENTION_MS = 60 * 60 * 1000;

/** How often `--extract --wait` reads the launch record. */
const WAIT_POLL_MS = 2000;

/** How long `--extract --wait` polls before it gives up, unless `--timeout` says otherwise. */
const DEFAULT_WAIT_TIMEOUT_SECONDS = 3600;

/** How long the stream may stay silent before the reviewer is killed, unless `--stall` says otherwise. */
const DEFAULT_STALL_SECONDS = 900;

/** The shape of a seconds argument: whole and positive. */
const WHOLE_SECONDS = /^[1-9][0-9]*$/;

/** The longest delay a timer takes, a 32-bit count of milliseconds; past it the timer fires at once. */
const MAX_TIMER_SECONDS = 2147483;

/** Every flag of both forms, parsed together so a flag of the other form is refused by name, never as unknown. */
const FLAGS = {
  background: { type: "boolean" },
  capture: { type: "string" },
  network: { type: "boolean" },
  stall: { type: "string" },
  criteria: { type: "string" },
  wait: { type: "boolean" },
  timeout: { type: "string" },
} as const;

/** The flags a launch takes. */
const LAUNCH_FLAGS = ["background", "capture", "network", "stall", "criteria"] as const;

/** The flags `--extract` takes. */
const EXTRACT_FLAGS = ["wait", "timeout"] as const;

/** The status a stalled run records, which the failure reports as itself. */
const STALL_STATUS = /^stalled: /;

/** The status a run whose reviewer never started records, which the failure reports as itself. */
const SPAWN_FAILED = /^spawn failed\n/;

/** The file `prepare` leaves in a minted prompt dir: the proof a launch checks. */
const MINT_MARKER = ".minted-by-run-review";

/** A section name `prepare` accepts: a bare file name. */
const SECTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Thrown after exit output is queued, so `never`-typed helpers stay honest. */
class SilentExit extends Error {}

/**
 * The usage block, exit 2: the fact, the detail lines the message carries after it, the command forms, and
 * the way out, `rerun with --help` unless the caller names another.
 */
function reportUsage(message: string, next = "rerun with --help"): void {
  const [fact, ...detail] = message.split("\n");
  const lines = [
    `usage: ${fact}`,
    ...detail.map((line) => `  ${line}`),
    ...SYNOPSIS.map((line) => `  ${line}`),
    `next: ${next}`,
  ];
  process.stderr.write(`${lines.join("\n")}\n`);
  process.exitCode = 2;
}

/** Names the capture only when it is there to read: an --extract whose stream was already deleted
 * must not point at a path that is gone. One that cannot be read is named with the error. */
function keptNote(outputFile: string): string | null {
  try {
    return pathPresent(outputFile) ? `output kept at ${outputFile}` : null;
  } catch (error) {
    return `output at ${outputFile} could not be read: ${String(error)}`;
  }
}

/** The binary a tool needs on PATH: its adapter for an ACP reviewer, itself for a CLI one. */
function binaryOf(tool: Tool): string {
  return tool === "copilot" ? tool : ACP_REVIEWERS[tool].adapter;
}

/**
 * A review with no usable verdict, exit 1: the reasons one per line, the kept output when it is
 * there to read, and the one next step. Never a clean pass.
 */
function reviewFailed(reason: string, outputFile?: string, next = "relaunch"): string {
  const lines = ["broken: review failed", ...reason.split("\n").map((line) => `  ${line}`)];
  const kept = outputFile === undefined ? null : keptNote(outputFile);
  if (kept !== null) lines.push(`  ${kept}`);
  lines.push(`next: ${next}`);
  return `${lines.join("\n")}\n`;
}

/** The reviewer's binary is not on PATH, exit 2: the block names it and the install that puts it there. */
function binaryMissing(tool: Tool): string {
  const binary = binaryOf(tool);
  const next =
    tool === "copilot"
      ? "install the copilot CLI"
      : `npm install -g @agentclientprotocol/${binary}`;
  return `broken: reviewer binary not found, ${binary}\nnext: ${next}\n`;
}

function usageError(message: string, next?: string): never {
  reportUsage(message, next);
  throw new SilentExit();
}

/** A dir `prepare` minted: the prefix, and the marker it left inside. The marker is the proof, so a
 * prefix-named dir made by hand is never one: the marker is the regular file `prepare` wrote, and a
 * link there, dangling or not, is no marker. A marker that cannot be read is thrown, never read as
 * absent: each caller reports it its own way. */
function isMintedDir(dir: string): boolean {
  if (!basename(dir).startsWith(PROMPT_DIR_PREFIX)) return false;
  try {
    return lstatSync(join(dir, MINT_MARKER)).isFile();
  } catch (error) {
    if (isAbsence(error)) return false;
    throw error;
  }
}

/** The tmp dir is shared with other sessions' live reviews, so age decides first and a symlink
 * is never followed: everything past the retention goes. A minted prompt dir goes past its own,
 * shorter retention. A launch removes the dir it accepted once read, so one still standing was
 * never launched. The launch's own prompt dir, `except` by real path, is never touched: a prompt
 * minted over an hour ago still launches. Then the count, purgeFinishedPastCap. A purge that
 * fails is reported and must never fail the review. */
function purgeStaleScratch(keep: { except: string | null }): void {
  const now = Date.now();
  let root: string;
  let entries: Dirent[];
  try {
    root = realpathSync(tmpdir());
    entries = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    process.stderr.write(`stale scratch purge skipped: ${String(error)}\n`);
    return;
  }
  const purge = (dir: string) =>
    removeTree(dir, (line) => process.stderr.write(`stale scratch purge skipped: ${line}\n`));
  const kept: { dir: string; mtimeMs: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(SCRATCH_PREFIX)) continue;
    // The entry is a real directory under the real tmp dir, so this is its real path.
    const dir = join(root, entry.name);
    if (dir === keep.except) continue;
    let mtimeMs: number;
    let stale: boolean;
    try {
      mtimeMs = lstatSync(dir).mtimeMs;
      const age = now - mtimeMs;
      stale = age > SCRATCH_RETENTION_MS || (age > PROMPT_DIR_RETENTION_MS && isMintedDir(dir));
    } catch (error) {
      process.stderr.write(`stale scratch purge skipped ${dir}: ${String(error)}\n`);
      continue;
    }
    if (stale) purge(dir);
    else kept.push({ dir, mtimeMs });
  }
  purgeFinishedPastCap(kept, purge);
}

/** The count: past SCRATCH_KEEP finished reviews the oldest go too. A dir whose record carries no
 * exit status yet is a review still running, and a dir with no record is a prompt dir a lead may
 * still launch from; the count neither touches nor counts either. No more scratch dirs than the
 * cap means no more finished reviews than it: no record is read. */
function purgeFinishedPastCap(
  kept: { dir: string; mtimeMs: number }[],
  purge: (dir: string) => void,
): void {
  if (kept.length <= SCRATCH_KEEP) return;

  kept.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const finished = kept.filter(({ dir }) => isFinishedCapture(dir));
  for (const { dir } of finished.slice(SCRATCH_KEEP)) purge(dir);
}

/** A capture whose launch record carries an exit status: the review ended. A missing, unreadable,
 * or still-pending record reads as not finished, so a doubt never removes a live review. */
function isFinishedCapture(dir: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dir, STATUS_FILE), "utf-8"));
  } catch {
    return false;
  }
  return isRecord(parsed) && "status" in parsed;
}

/** Mint a private directory for one review's prompt file and print the
 * section's prompt file path inside it. mkdtemp is atomic, so two callers can
 * never receive the same directory. The launch removes the directory once it
 * has read the prompt. One nobody launches goes at the next purge once it is
 * an hour old. */
function preparePrompt(section: string): void {
  if (!SECTION_NAME.test(section)) {
    usageError(`prepare: section must match ${SECTION_NAME}, got ${JSON.stringify(section)}`);
  }
  purgeStaleScratch({ except: null });
  const dir = mkdtempSync(join(tmpdir(), PROMPT_DIR_PREFIX));
  writeFileSync(join(dir, MINT_MARKER), "");
  process.stdout.write(`${join(dir, `${section}.md`)}\n`);
}

/** A launch accepts only a regular, singly-linked file directly inside a
 * prepare-minted directory (prefix plus marker, and not itself a symlink), so
 * a predictable shared path cannot come back, and no symlink or hard link can
 * alias the launch onto a shared file elsewhere. Returns the minted directory,
 * which the launch removes once it has read the prompt. A refusal here leaves
 * it, since the caller may still launch the right file from it. */
function requireMintedPrompt(promptFile: string): string {
  const dir = dirname(promptFile);
  const notMinted = (): never =>
    usageError(
      `prompt file must live in a directory minted by \`run-review.mts prepare <section>\`, got ${promptFile}`,
    );
  let minted: boolean;
  try {
    minted = isMintedDir(dir);
  } catch (error) {
    usageError(`cannot read prompt file ${promptFile}: ${String(error)}`);
  }
  if (!minted) notMinted();
  let dirStat: ReturnType<typeof lstatSync>;
  let stat: ReturnType<typeof lstatSync>;
  try {
    dirStat = lstatSync(dir);
    stat = lstatSync(promptFile);
  } catch (error) {
    usageError(`cannot read prompt file ${promptFile}: ${String(error)}`);
  }
  if (dirStat.isSymbolicLink()) notMinted();
  if (!stat.isFile() || stat.nlink !== 1) {
    usageError(
      `prompt file ${promptFile} is not a plain file with one link\na symlink or a hard link in the minted directory is refused`,
    );
  }
  return dir;
}

/** --capture is the monitor half of --background: it may consume only the
 * prompt snapshot inside a scratch dir whose launch record names this
 * reviewer, and it reviews the pages that record names, never a selection of
 * its own. A caller cannot use it to launch an unminted prompt. */
function recordedLaunch(tool: Tool, promptFile: string, captureDir: string): CompanionPage[] {
  const scratch = scratchPaths(captureDir, tool);
  // Typed as a variable so the compiler narrows through the call.
  const refuse: () => never = () =>
    usageError(
      `--capture is internal to --background\n${captureDir} has no matching launch record`,
    );
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(scratch.statusFile, "utf-8"));
  } catch {
    refuse();
  }
  if (
    !isRecord(record) ||
    record.tool !== tool ||
    record.output !== basename(scratch.outFile) ||
    promptFile !== join(captureDir, "prompt.txt")
  ) {
    refuse();
  }
  const pages = RECORDED_PAGES.safeParse(record.criteria);
  if (!pages.success) refuse();
  return pages.data;
}

/** What the launch runs under beyond the sandbox: the stall clock, the criteria appended to the prompt, and for
 * codex the adapter's CODEX_CONFIG (null for the other reviewers). */
interface Rules {
  stallSeconds: number;
  criteria: readonly CompanionPage[];
  codexConfig: string | null;
}

/** The `criteria` subcommand: the same block for a review run through a dedicated tool, which the
 * launcher never sees, so that path cannot omit the companion criteria either. */
function printCriteria(args: string[]): void {
  let spec: string | null = null;
  if (args.length === 2 && args[0] === "--criteria") spec = args[1] ?? null;
  else if (args.length !== 0)
    usageError("criteria takes at most --criteria <name>[,<name>] or none");
  process.stdout.write(companionBlock(selectCriteria(spec)));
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
type Launch =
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

function planLaunch(tool: Tool, network: boolean): Launch {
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
function forwardSignals(): { child: ReturnType<typeof spawn> | null } {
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

/** A stall, or a reviewer that never started, is the launcher's own verdict and is reported as itself; any
 * other failure is the reviewer's. */
function failureReason(status: string, otherwise: string): string {
  return STALL_STATUS.test(status) || SPAWN_FAILED.test(status) ? status : otherwise;
}

/** Why the reviewer never ran, one fact per line: the spawn error, or in copy mode the snapshot's failure. */
function spawnFailure(error: unknown): string {
  return `spawn failed\n${error instanceof Error ? error.message : String(error)}`;
}

// Exits go through process.exitCode + a natural event-loop drain, never
// process.exit(): an explicit exit can truncate a large pending stream write.
function reportVerdict(
  extraction: Extraction,
  outputFile: string,
  sandbox?: "copy",
  criteria: readonly NamedPage[] = [],
): void {
  if (extraction.ok) {
    const { verdict, toolCalls, trajectory } = extraction.review;
    const report = {
      verdict,
      tool_calls: toolCalls,
      capture: outputFile,
      ...(sandbox === undefined ? {} : { sandbox }),
      criteria: criteria.map(({ name }) => name),
      trajectory,
    };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 0;
    return;
  }
  process.stderr.write(reviewFailed(extraction.reason, outputFile, extraction.next));
  process.exitCode = 1;
}

interface Scratch {
  dir: string;
  outFile: string;
  errFile: string;
  statusFile: string;
}

function scratchPaths(dir: string, tool: Tool): Scratch {
  return {
    dir,
    outFile: join(dir, tool === "copilot" ? "review.out" : "review.jsonl"),
    errFile: join(dir, "review.err"),
    statusFile: join(dir, STATUS_FILE),
  };
}

/** review.status binds a capture to its reviewer and output file, so
 * --extract cannot be pointed at another reviewer's stream (or a non-stream
 * file) and read it with the wrong rules. Written without `status` at launch;
 * rewritten with it on completion. `sandbox: "copy"` travels with it so an
 * --extract report says how the reviewer was confined. Each named page travels
 * too: its real path for the prompt, its skill dir for the claude and copilot
 * grants a --background monitor makes, and its section lines so --extract
 * judges as the live run did, however the page changed since. */
function recordStatus(
  scratch: Scratch,
  tool: Tool,
  fields: { criteria: readonly CompanionPage[]; status?: string; sandbox?: "copy" },
): void {
  // Write-then-rename: a concurrent --extract must never observe a truncated
  // record (writeFileSync truncates before writing).
  const pending = `${scratch.statusFile}.tmp`;
  writeFileSync(
    pending,
    JSON.stringify({
      tool,
      output: basename(scratch.outFile),
      criteria: fields.criteria.map(({ name, page, dir, section }) => ({
        name,
        page,
        dir,
        section,
      })),
      ...(fields.sandbox === undefined ? {} : { sandbox: fields.sandbox }),
      ...(fields.status === undefined ? {} : { status: fields.status }),
    }),
  );
  renameSync(pending, scratch.statusFile);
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
      run.warn(`review stalled, no stream event for ${run.stallSeconds} s`);
      run.warn(`killing the reviewer, pid ${child.pid}`);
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
function codexConfig(): string {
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
    for (const line of launch.reason.split("\n")) warn(line);
    warn(`reviewing a snapshot copy at ${copyMode.copy}`);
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
interface Reviewer {
  tool: Tool;
  launch: Launch;
  delivery: Delivery | null;
  prompt: string;
}

/** The reviewer behind one tool: copilot as the CLI the delivery names, the others as an ACP session. */
function runReviewer(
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

function runForeground(
  reviewer: Reviewer,
  scratch: Scratch,
  rules: Rules,
): ReturnType<typeof spawn> | null {
  const { tool, launch } = reviewer;
  return runReviewer(reviewer, scratch, rules, {
    onLife: () => process.stderr.write("review stream alive\n"),
    onSpawnError: (error) => {
      // Nothing was captured; a retained empty scratch dir would be noise.
      removeTree(scratch.dir, (line) => process.stderr.write(`${line}\n`));
      if (isEnoent(error)) {
        process.stderr.write(binaryMissing(tool));
        process.exitCode = 2;
        return;
      }
      process.stderr.write(reviewFailed(spawnFailure(error)));
      process.exitCode = 1;
    },
    onDone: (status) => {
      const killed = status === "signal" || STALL_STATUS.test(status);
      process.stderr.write(killed ? "reviewer killed\n" : `reviewer exited ${status}\n`);
      let extraction = extractVerdict(tool, readFileSync(scratch.outFile, "utf-8"), rules.criteria);
      if (STALL_STATUS.test(status) || (status !== "0" && extraction.ok)) {
        extraction = {
          ok: false,
          reason: failureReason(
            status,
            `reviewer status: ${status}\nstderr kept at ${scratch.errFile}`,
          ),
        };
      }
      // The capture stays on success too: the printed report names it, so a
      // surprising verdict can be traced to the exact reviewer message.
      reportVerdict(
        extraction,
        scratch.outFile,
        launch.sandbox === "copy" ? "copy" : undefined,
        rules.criteria,
      );
    },
  });
}

/** Detached monitor: capture the stream and record the exit status, silently. */
function runCapture(
  reviewer: Reviewer,
  scratch: Scratch,
  rules: Rules,
): ReturnType<typeof spawn> | null {
  return runReviewer(reviewer, scratch, rules, {
    onSpawnError: (error) => {
      recordStatus(scratch, reviewer.tool, {
        criteria: rules.criteria,
        status: isEnoent(error) ? "not-found" : spawnFailure(error),
      });
    },
    onDone: () => {},
  });
}

function runBackground(
  tool: Tool,
  launch: Launch,
  prompt: string,
  rules: Rules,
  options: LaunchOptions,
): void {
  const scratch = scratchPaths(mkdtempSync(join(tmpdir(), SCRATCH_PREFIX)), tool);
  // Snapshot the prompt: the minted file is already gone, so the detached
  // monitor reads a copy the launch owns.
  const promptSnapshot = join(scratch.dir, "prompt.txt");
  writeFileSync(promptSnapshot, prompt);
  // The launch record is what lets the monitor's --capture prove its
  // provenance (and what --extract reads while the run is still pending).
  recordStatus(scratch, tool, {
    criteria: rules.criteria,
    sandbox: launch.sandbox === "copy" ? "copy" : undefined,
  });
  // The monitor re-reads the snapshot and the pages this record names, and plans the launch itself, so it takes
  // the same selection and the same confinement.
  const monitorArgs = [
    fileURLToPath(import.meta.url),
    tool,
    promptSnapshot,
    "--capture",
    scratch.dir,
    "--stall",
    String(rules.stallSeconds),
  ];
  if (options.network) monitorArgs.push("--network");
  const monitor = spawn(process.execPath, monitorArgs, { detached: true, stdio: "ignore" });
  monitor.on("error", (error) => {
    process.stderr.write(reviewFailed(`failed to detach monitor: ${String(error)}`));
    process.exitCode = 1;
  });
  monitor.on("spawn", () => {
    monitor.unref();
    process.stdout.write(`output-file: ${scratch.outFile}\npid: ${monitor.pid}\n`);
  });
}

interface LaunchRecord {
  /** The skills whose Review Criteria the launch appended to the prompt, each with its page, directory, and section. */
  criteria: CompanionPage[];

  /** Absent until the monitor records the reviewer's exit. */
  status?: string;

  /** Present when the reviewer ran unsandboxed in a snapshot copy. */
  sandbox?: "copy";
}

/** The record beside the output file, once its reviewer and output name are
 * checked against this invocation; null when there is no record at all.
 * A record that is present but not a matching launch record is a usage error. */
function readLaunchRecord(tool: Tool, outputFile: string): LaunchRecord | null {
  let recordText: string;
  try {
    recordText = readFileSync(join(dirname(outputFile), STATUS_FILE), "utf-8");
  } catch {
    return null;
  }
  // Typed as a variable so the compiler narrows `parsed` through the call.
  const notCapture: () => never = () =>
    usageError(`unrecognized review.status beside ${outputFile}: not a run-review capture`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(recordText);
  } catch {
    notCapture();
  }
  if (!isRecord(parsed)) notCapture();
  const { tool: recordedTool, output: recordedOutput, status, sandbox } = parsed;
  if (typeof recordedTool !== "string" || typeof recordedOutput !== "string") notCapture();
  const pages = RECORDED_PAGES.safeParse(parsed.criteria);
  if (!pages.success) notCapture();
  const criteria = pages.data;
  if (recordedTool !== tool) {
    usageError(
      `this capture was launched with reviewer ${recordedTool}, not ${tool}`,
      `extract with ${recordedTool}`,
    );
  }
  if (recordedOutput !== basename(outputFile)) {
    usageError(`this capture's output file is ${recordedOutput}, not ${basename(outputFile)}`);
  }
  if ("sandbox" in parsed && sandbox !== "copy") {
    usageError(`unrecognized review.status beside ${outputFile}: unknown sandbox`);
  }
  const record: LaunchRecord = sandbox === "copy" ? { criteria, sandbox } : { criteria };
  if (!("status" in parsed)) return record;
  if (typeof status !== "string") {
    usageError(`unrecognized review.status beside ${outputFile}: non-string status`);
  }
  return { ...record, status };
}

function reportRecordedRun(
  tool: Tool,
  outputFile: string,
  status: string,
  sandbox: "copy" | undefined,
  criteria: CompanionPage[],
): void {
  if (status === "not-found") {
    process.stderr.write(binaryMissing(tool));
    process.exitCode = 2;
    return;
  }
  if (status !== "0") {
    const reason = failureReason(status, `recorded reviewer status: ${status}`);
    reportVerdict({ ok: false, reason }, outputFile);
    return;
  }
  let raw: string;
  try {
    raw = readFileSync(outputFile, "utf-8");
  } catch (error) {
    reportVerdict({ ok: false, reason: `cannot read output file: ${String(error)}` }, outputFile);
    return;
  }
  reportVerdict(extractVerdict(tool, raw, criteria), outputFile, sandbox, criteria);
}

function extractRecorded(tool: Tool, outputFile: string): void {
  // Before the monitor records completion (or even creates the stream),
  // extraction must fail as an unfinished review, not a usage error.
  const record = readLaunchRecord(tool, outputFile);
  if (record === null) {
    // The launch writes its record before it prints the path: none means the capture is gone.
    reportVerdict({ ok: false, reason: `no launch record beside ${outputFile}` }, outputFile);
    return;
  }
  if (record.status === undefined) {
    reportVerdict(
      {
        ok: false,
        reason: "no exit status recorded, the reviewer may still be running",
        next: "wait, then extract again",
      },
      outputFile,
    );
    return;
  }
  reportRecordedRun(tool, outputFile, record.status, record.sandbox, record.criteria);
}

/** A whole number of seconds up to MAX_TIMER_SECONDS: a timer's delay is a 32-bit count of milliseconds, and
 * past it the timer fires at once. */
function secondsArg(flag: string, value: string | undefined): number {
  if (value === undefined || !WHOLE_SECONDS.test(value) || Number(value) > MAX_TIMER_SECONDS) {
    usageError(`${flag} requires a whole number of seconds, 1 to ${MAX_TIMER_SECONDS}`);
  }
  return Number(value);
}

type FlagForm = "launch" | "extract";

/** The other form's flags, which this form refuses by name. */
function foreignFlags(form: FlagForm): readonly (keyof typeof FLAGS)[] {
  return form === "launch" ? EXTRACT_FLAGS : LAUNCH_FLAGS;
}

function refuseForeignFlag(flag: string, form: FlagForm): never {
  const belongsTo = form === "launch" ? "--extract" : "a launch";
  return usageError(`--${flag} applies only to ${belongsTo}`);
}

/** node's refusal of the argv as this tool's own usage error, which the tests pin, with the flag read out of
 * node's message. A refusal of another kind is rethrown. */
function refuseArgv(error: unknown, form: FlagForm): never {
  const message = isRecord(error) ? String(error.message) : String(error);
  const flag = /'(-[^ ']+)/.exec(message)?.[1] ?? "";
  const code = isRecord(error) ? error.code : undefined;
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") usageError(`unknown flag: ${flag}`);
  if (code !== "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") throw error;

  const name = flag.slice(2);
  if (foreignFlags(form).some((foreign) => foreign === name)) refuseForeignFlag(name, form);
  if (flag === "--capture") usageError("--capture requires a directory");
  if (flag === "--criteria") usageError("--criteria requires <name>[,<name>] or none");
  if (flag === "--timeout" || flag === "--stall") secondsArg(flag, undefined);
  usageError(message);
}

/** The flags of one form, parsed by node over FLAGS, which holds both forms: a flag of the other form is
 * refused by name, never as unknown. */
function parseFlags(args: string[], form: FlagForm) {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof FLAGS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args, options: FLAGS, allowPositionals: true, strict: true });
  } catch (error) {
    refuseArgv(error, form);
  }

  for (const flag of foreignFlags(form)) {
    if (parsed.values[flag] !== undefined) refuseForeignFlag(flag, form);
  }
  return parsed;
}

/** The launch writes the record before it prints the output-file line, so
 * a missing record on the first read is a wrong path, never an early read. */
function extractAfterWait(tool: Tool, outputFile: string, timeoutSeconds: number): void {
  const started = Date.now();
  const deadline = started + timeoutSeconds * 1000;
  const noRecord = (): never =>
    usageError(
      `no launch record beside ${outputFile}\n--wait needs the output-file a --background launch printed`,
    );
  let record = readLaunchRecord(tool, outputFile) ?? noRecord();
  while (record.status === undefined) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const elapsed = Math.round((Date.now() - started) / 1000);
      reportVerdict(
        {
          ok: false,
          reason: `--wait timed out: no exit status recorded beside ${outputFile} after ${elapsed} s`,
          next: "extract again later, or relaunch",
        },
        outputFile,
      );
      return;
    }
    Bun.sleepSync(Math.min(WAIT_POLL_MS, remaining));
    record = readLaunchRecord(tool, outputFile) ?? noRecord();
  }
  reportRecordedRun(tool, outputFile, record.status, record.sandbox, record.criteria);
}

/** The `--extract` form: the recorded verdict of a capture, after a wait for it under `--wait`. */
function extractCommand(tool: Tool, args: string[]): void {
  const { values, positionals } = parseFlags(args, "extract");
  const wait = values.wait === true;
  const timeoutSeconds =
    values.timeout === undefined ? null : secondsArg("--timeout", values.timeout);
  if (timeoutSeconds !== null && !wait) usageError("--timeout applies only to --extract --wait");

  const outputFile = positionals[0];
  if (outputFile === undefined || positionals.length !== 1) {
    usageError("--extract takes exactly one <output-file>");
  }
  if (wait) extractAfterWait(tool, outputFile, timeoutSeconds ?? DEFAULT_WAIT_TIMEOUT_SECONDS);
  else extractRecorded(tool, outputFile);
}

interface LaunchOptions {
  background: boolean;
  captureDir: string | null;
  network: boolean;
  stallSeconds: number;
  criteriaSpec: string | null;
  promptFile: string;
}

function launchOptions(args: string[]): LaunchOptions {
  const { values, positionals } = parseFlags(args, "launch");
  const background = values.background === true;
  const captureDir = values.capture ?? null;
  const stallSeconds =
    values.stall === undefined ? DEFAULT_STALL_SECONDS : secondsArg("--stall", values.stall);
  if (background && captureDir !== null) {
    usageError("--background and --capture are mutually exclusive");
  }
  if (captureDir !== null && values.criteria !== undefined) {
    usageError(
      "--criteria applies to a launch\n--capture reviews the pages its launch record names",
    );
  }

  const promptFile = positionals[0];
  if (promptFile === undefined || positionals.length !== 1) {
    usageError("expected exactly one <prompt-file>");
  }

  return {
    background,
    captureDir,
    network: values.network === true,
    stallSeconds,
    criteriaSpec: values.criteria ?? null,
    promptFile,
  };
}

function readPrompt(promptFile: string): string {
  let prompt: string;
  try {
    prompt = readFileSync(promptFile, "utf-8");
  } catch (error) {
    usageError(`cannot read prompt file ${promptFile}: ${String(error)}`);
  }
  if (prompt.trim() === "") usageError(`prompt file is empty: ${promptFile}`);

  return prompt;
}

/** The prompt from its minted directory, which goes with the read, however the read ends. Nothing
 * needs the directory once the text is in memory: a --background monitor reads the snapshot beside
 * its capture. Nothing else removed it, and launched prompt dirs piled up under the tmp dir. */
function consumeMintedPrompt(promptFile: string): string {
  const dir = requireMintedPrompt(promptFile);
  try {
    return readPrompt(promptFile);
  } finally {
    removeTree(dir, (line) => process.stderr.write(`${line}\n`));
  }
}

/** The monitor's prompt and pages: the snapshot beside its launch record, which the capture dir owns and keeps, and
 * the pages that record names. */
function snapshotLaunch(
  tool: Tool,
  promptFile: string,
  captureDir: string,
): { prompt: string; criteria: CompanionPage[] } {
  const criteria = recordedLaunch(tool, promptFile, captureDir);
  return { prompt: readPrompt(promptFile), criteria };
}

/** A launch's prompt and the pages it selects, in that order: a selection refused after the prompt is read still
 * removes its minted directory. */
function mintedLaunch(
  promptFile: string,
  criteriaSpec: string | null,
): { prompt: string; criteria: CompanionPage[] } {
  const prompt = consumeMintedPrompt(promptFile);
  return { prompt, criteria: selectCriteria(criteriaSpec) };
}

/** The real path of the directory holding the prompt this launch was asked to read, which the sweep
 * spares, or null where that directory cannot be resolved and the launch will fail on the read. */
function ownPromptDir(promptFile: string): string | null {
  try {
    return realpathSync(dirname(promptFile));
  } catch {
    return null;
  }
}

/** How the CLI reviewer gets its prompt; an ACP reviewer gets it in the request and has no delivery. */
function deliveryFor(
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
function reviewPrompt(prompt: string, launch: Launch, criteria: readonly CompanionPage[]): string {
  if (launch.sandbox !== "copy") return withCriteria(prompt, criteria);

  const told = `${prompt.trimEnd()}\n\n${COPY_MODE_NOTICE[launch.cause]}\n`;
  return withCriteria(told, criteria);
}

/** The reviewer run in this process: the foreground run that prints the verdict, or under `--capture` the
 * detached monitor's silent one. */
function runInThisProcess(
  tool: Tool,
  launch: Launch,
  options: LaunchOptions,
  prompt: string,
  rules: Rules,
): ReturnType<typeof spawn> | null {
  const scratch = scratchPaths(
    options.captureDir ?? mkdtempSync(join(tmpdir(), SCRATCH_PREFIX)),
    tool,
  );
  // The snapshot lives and dies with the capture; the minted prompt file is already gone.
  const fullPrompt = reviewPrompt(prompt, launch, rules.criteria);
  const promptSnapshot = join(scratch.dir, "prompt.txt");
  writeFileSync(promptSnapshot, fullPrompt);
  const reviewer: Reviewer = {
    tool,
    launch,
    delivery: deliveryFor(tool, fullPrompt, rules.criteria),
    prompt: fullPrompt,
  };
  if (options.captureDir === null) return runForeground(reviewer, scratch, rules);

  return runCapture(reviewer, scratch, rules);
}

function launchCommand(tool: Tool, args: string[]): void {
  // Every process forwards its kill to the reviewer it is about to launch,
  // listening from here so the prompt read, the probe, and the snapshot
  // below are covered too; with no reviewer yet, the signal ends the launcher.
  const forwarded = forwardSignals();
  const options = launchOptions(args);
  const { background, captureDir, criteriaSpec, network, promptFile } = options;
  // Swept once the flags parse, ahead of anything that can refuse the launch, so every launch
  // sweeps whatever it exits with; the dir of the prompt it was asked to read is never swept.
  purgeStaleScratch({ except: ownPromptDir(promptFile) });
  // Selected once, by the launching process, so an unknown name is its usage error and a --background monitor never
  // parses a page again. A CODEX_CONFIG the adapter would die on is the parent's usage error too.
  const { prompt, criteria } =
    captureDir === null
      ? mintedLaunch(promptFile, criteriaSpec)
      : snapshotLaunch(tool, promptFile, captureDir);
  const rules: Rules = {
    stallSeconds: options.stallSeconds,
    criteria,
    codexConfig: tool === "codex" ? codexConfig() : null,
  };

  // Settled in every process, parent and monitor alike, so a --background
  // launch outside a repository is the parent's usage error, not a monitor
  // that dies silently with the record left pending.
  const launch = planLaunch(tool, network);
  if (background) {
    runBackground(tool, launch, prompt, rules, options);
    return;
  }

  forwarded.child = runInThisProcess(tool, launch, options, prompt, rules);
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv[0] === "--help" || argv[0] === "-h") {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (argv[0] === "prepare") {
    const section = argv[1];
    if (section === undefined || argv.length !== 2)
      usageError("prepare takes exactly one <section>");
    preparePrompt(section);
    return;
  }
  if (argv[0] === "criteria") {
    printCriteria(argv.slice(1));
    return;
  }

  const toolArg = argv[0];
  if (toolArg === undefined || !isTool(toolArg)) {
    usageError(
      toolArg === undefined ? "no reviewer or subcommand given" : `unknown reviewer: ${toolArg}`,
    );
  }
  const rest = argv.slice(1);
  if (rest[0] === "--extract") {
    extractCommand(toolArg, rest.slice(1));
    return;
  }

  launchCommand(toolArg, rest);
}

try {
  main();
} catch (error) {
  // A page, a record, or a name the criteria refused is this command's usage error.
  if (error instanceof CriteriaError) reportUsage(error.message);
  else if (!(error instanceof SilentExit)) throw error;
}
