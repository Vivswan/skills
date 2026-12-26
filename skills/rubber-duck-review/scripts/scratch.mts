// The scratch dirs under the OS tmp dir: the prompt dir `prepare` mints and a launch consumes, the capture
// dir a launch makes with the launch record beside its stream, and the sweep of stale ones at every prepare
// or launch. run-review.mts and launch.mts write the record, and report.mts reads it back on --extract.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  copyFileSync,
  cpSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { isAbsence, removeTree } from "./copy-mode.mts";
import type { CompanionPage } from "./criteria.mts";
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

// The object guard verdict.mts owns, shared by every reader of a launch record.
const { isRecord } = await import("./verdict.mts");

// The schema of the pages a launch record carries, checked on every read back.
const z = await import("zod/mini");

/** Every scratch dir under the OS tmp dir, a capture's or a prompt's, starts with this. */
export const SCRATCH_PREFIX = "rubber-duck-";

/** A prompt dir minted by `prepare`; the prefix is what a launch checks first. */
const PROMPT_DIR_PREFIX = "rubber-duck-prompt-";

/** The launch record beside a capture; an exit status in it means the review ended. */
const STATUS_FILE = "review.status";

/** The named pages a launch record carries, read back in the shape recordStatus wrote. */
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

/** The file `prepare` leaves in a minted prompt dir: the proof a launch checks. */
const MINT_MARKER = ".minted-by-run-review";

/** A section name `prepare` accepts: a bare file name. */
const SECTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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
export function purgeStaleScratch(keep: { except: string | null }): void {
  const now = Date.now();
  let root: string;
  let entries: Dirent[];
  try {
    root = realpathSync(tmpdir());
    entries = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    process.stderr.write(
      `warning: the stale scratch purge skipped ${tmpdir()}, ${String(error)}\n`,
    );
    return;
  }
  const purge = (dir: string) => removeTree(dir, (line) => process.stderr.write(`${line}\n`));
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
      process.stderr.write(`warning: the stale scratch purge skipped ${dir}, ${String(error)}\n`);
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
export function preparePrompt(section: string): void {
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
export function recordedLaunch(
  tool: Tool,
  promptFile: string,
  captureDir: string,
): CompanionPage[] {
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

export interface Scratch {
  dir: string;
  outFile: string;
  errFile: string;
  statusFile: string;
}

export function scratchPaths(dir: string, tool: Tool): Scratch {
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
export function recordStatus(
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
export function readLaunchRecord(tool: Tool, outputFile: string): LaunchRecord | null {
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

/** The prompt's text, or the usage fact the read refuses with: a file that cannot be read, or an empty one. */
function promptText(promptFile: string): { prompt: string } | { problem: string } {
  let prompt: string;
  try {
    prompt = readFileSync(promptFile, "utf-8");
  } catch (error) {
    return { problem: `cannot read prompt file ${promptFile}: ${String(error)}` };
  }
  if (prompt.trim() === "") return { problem: `prompt file is empty: ${promptFile}` };

  return { prompt };
}

export function readPrompt(promptFile: string): string {
  const read = promptText(promptFile);
  if ("problem" in read) usageError(read.problem);
  return read.prompt;
}

/** The prompt from its minted directory, which goes with the read, however the read ends. Nothing
 * needs the directory once the text is in memory: a --background monitor reads the snapshot beside
 * its capture. Nothing else removed it, and launched prompt dirs piled up under the tmp dir. The
 * directory goes before a refused read's usage block, so a removal notice never follows it. */
export function consumeMintedPrompt(promptFile: string): string {
  const dir = requireMintedPrompt(promptFile);
  const read = promptText(promptFile);
  removeTree(dir, (line) => process.stderr.write(`${line}\n`));
  if ("problem" in read) usageError(read.problem);
  return read.prompt;
}

/** The real path of the directory holding the prompt this launch was asked to read, which the sweep
 * spares, or null where that directory cannot be resolved and the launch will fail on the read. */
export function ownPromptDir(promptFile: string): string | null {
  try {
    return realpathSync(dirname(promptFile));
  } catch {
    return null;
  }
}
