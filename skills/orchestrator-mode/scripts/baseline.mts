#!/usr/bin/env bun
/**
 * baseline.mts - pinned-content snapshots for landing verification.
 *
 * Replaces hand-minted substring tokens (which go falsely red when a reflow
 * splits a token across lines or a locale words things differently, and
 * falsely green when a bad merge resurrects a deleted line) with exact pinned
 * copies compared byte for byte and rendered as a unified diff, so every
 * change is a visible diff instead of a bare count.
 *
 * The commands, the output streams, and the exit codes are USAGE below; `--help` prints it.
 *
 * Baseline layout: <baseline-dir>/manifest.json plus exact copies under
 * <baseline-dir>/content/<relative-path>, so a pinned file named
 * manifest.json can never collide with the manifest itself.
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  linkSync,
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
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const SYNOPSIS = [
  "baseline.mts pin <baseline-dir> <tree-root> <file...>",
  "baseline.mts check <baseline-dir> <tree-root>",
];
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  `       ${SYNOPSIS[1]}`,
  "  pin         copy each file's exact content, by its path under tree-root, into baseline-dir",
  "              and write a manifest.json of the pinned set",
  "              a failure keeps the previous baseline",
  "  check       compare every manifest entry against the tree byte for byte",
  "              per file: identical, drifted with the unified diff, missing-in-tree, missing-baseline",
  "  --help, -h  as the first argument",
  "prints: one JSON summary object on stdout",
  "        the findings, their unified diffs, and a closing block on stderr",
  "exits:  0  clean",
  "        1  drift found, or ok:false",
  "        2  usage",
].join("\n");

// Above the self-build: a cold install with no network still answers --help.
if (import.meta.main && (process.argv[2] === "--help" || process.argv[2] === "-h")) {
  console.log(USAGE);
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
const { createTwoFilesPatch, FILE_HEADERS_ONLY } = await import("diff");

// Renaming it orphans every baseline already on disk; tests/skills/orchestrator-mode/baseline.test.ts writes the name directly.
const MANIFEST_NAME = "manifest.json";

// Copies sit one level down, so a pinned file named manifest.json can never collide with the manifest.
const CONTENT_DIR = "content";

// jsdiff's line diff is quadratic in the changed lines (10,000 rewritten end to end: over 30 s); past the bound the finding stays drifted and says the diff was abandoned.
const DIFF_TIMEOUT_MS = 10_000;

/** CLI misuse (bad subcommand, arity, or file argument). Rendered as exit 2. */
class UsageError extends Error {}

function usageError(message: string): never {
  throw new UsageError(message);
}

/** How a run ended: the verdict and its fact, the detail lines, and the one next step. */
interface Closing {
  readonly verdict: "ok" | "refused" | "broken";
  readonly fact: string;
  readonly detail: readonly string[];
  readonly next?: string;
}

/** The closing block on stderr: `<verdict>: <fact>`, the detail indented, `next:` last. */
function noteClosing({ verdict, fact, detail, next }: Closing): void {
  note(`${verdict}: ${fact}`);
  for (const line of detail) note(`  ${line}`);
  if (next !== undefined) note(`next: ${next}`);
}

/** The same words as the JSON summary's `error`: the fact, then the detail lines. */
function errorText({ fact, detail }: Pick<Closing, "fact" | "detail">): string {
  return [fact, ...detail].join("\n");
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function emitSummary(summary: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

function note(line: string): void {
  process.stderr.write(`${line}\n`);
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Why a path cannot be used relative to a root, as a clause after the path,
 * or null if it is fine. Rejects anything that could resolve outside the
 * root (absolute paths, ..-traversal), so pin and check only ever touch the
 * directories they were given.
 */
function relPathProblem(path: string): string | null {
  if (path === "") return "is empty";
  if (isAbsolute(path)) return "is absolute, it must be relative to the root";
  if (path.includes("\\")) return "holds a backslash, use / separators";
  // Windows drive-relative form: not absolute, no backslash, no "..", yet
  // resolve() sends it to the drive's working directory outside the root.
  if (/^[A-Za-z]:/.test(path)) return "is drive-prefixed, it must be relative to the root";
  if (path.split("/").includes("..")) return "holds a .. segment";
  return null;
}

interface DiffResult {
  readonly identical: boolean;
  readonly diff: string;
}

// git's own text-or-binary rule (buffer_is_binary): a NUL within the first 8000 bytes, never decoding validity, so a Latin-1 file still renders as a patch.
const BINARY_PROBE_BYTES = 8000;

// ignoreBOM keeps a leading U+FEFF in the string: with the default strip, a pair differing only by its BOM would render as a drift with an empty diff.
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);
}

/**
 * Both sides fall back to latin1 together, never one each: a file re-encoded
 * from Latin-1 to UTF-8 would otherwise decode to equal strings and render
 * a drift with an empty diff.
 */
function decodeTexts(pinned: Buffer, current: Buffer): [string, string] {
  try {
    return [UTF8.decode(pinned), UTF8.decode(current)];
  } catch {
    return [pinned.toString("latin1"), current.toString("latin1")];
  }
}

function compareFiles(baselineFile: string, treeFile: string): DiffResult {
  const pinned = readFileSync(baselineFile);
  const current = readFileSync(treeFile);
  if (pinned.equals(current)) return { identical: true, diff: "" };
  if (isBinary(pinned) || isBinary(current)) {
    return {
      identical: false,
      diff: `binary files differ, ${count(pinned.length, "byte")} pinned, ${count(current.length, "byte")} in the tree`,
    };
  }
  const [pinnedText, currentText] = decodeTexts(pinned, current);
  const patch = createTwoFilesPatch(
    baselineFile,
    treeFile,
    pinnedText,
    currentText,
    undefined,
    undefined,
    { context: 3, timeout: DIFF_TIMEOUT_MS, headerOptions: FILE_HEADERS_ONLY },
  );
  return {
    identical: false,
    diff:
      patch ??
      [
        `files differ, ${count(pinned.length, "byte")} pinned, ${count(current.length, "byte")} in the tree`,
        `the unified diff was abandoned after ${DIFF_TIMEOUT_MS} ms`,
      ].join("\n"),
  };
}

interface PinReport {
  readonly path: string;
  readonly pinned: boolean;
  readonly reason: string;
}

function failedPin(
  baselineDir: string,
  treeRoot: string,
  failure: Closing,
  reports: readonly PinReport[],
): number {
  for (const report of reports) note(`${report.path}: not pinned, ${report.reason}`);
  noteClosing(failure);
  emitSummary({
    ok: false,
    action: "pin",
    baselineDir,
    treeRoot,
    error: errorText(failure),
    files: reports,
  });
  return 1;
}

/**
 * Canonicalize the deepest existing ancestor of a path (resolving symlinks
 * and on-disk casing), then re-append the not-yet-existing tail. Purely
 * lexical comparison would let a casing variant on a case-insensitive
 * filesystem (or a symlink) dodge the pin containment guard.
 */
function canonicalize(path: string): string {
  let prefix = path;
  let suffix = "";
  for (;;) {
    try {
      return join(realpathSync.native(prefix), suffix);
    } catch {
      const parent = dirname(prefix);
      if (parent === prefix) return path;
      suffix = suffix === "" ? basename(prefix) : join(basename(prefix), suffix);
      prefix = parent;
    }
  }
}

/**
 * True when a path.relative(base, target) result means target sits at or
 * below base. relative() emits ".." segments with the host separator, so
 * both "../" and "..\\" parent prefixes must be recognized as escapes.
 */
export function relativeStaysWithin(relPath: string): boolean {
  return (
    relPath === "" ||
    (!isAbsolute(relPath) &&
      relPath !== ".." &&
      !relPath.startsWith("../") &&
      !relPath.startsWith("..\\"))
  );
}

/**
 * Refuse a tree root at or under the baseline dir before doing anything:
 * pin's install step would delete the very tree being pinned, and check
 * would compare pinned files with themselves and report a false clean.
 */
function refuseOverlappingRoots(baselineDir: string, treeRoot: string): void {
  if (relativeStaysWithin(relative(canonicalize(baselineDir), canonicalize(treeRoot)))) {
    usageError(`tree-root ${treeRoot} must not be inside baseline-dir ${baselineDir}`);
  }
}

/** Why each source cannot be pinned, keyed by path; empty when every source is a readable regular file. */
function sourceProblems(treeRoot: string, paths: readonly string[]): Map<string, string> {
  const problems = new Map<string, string>();
  for (const path of paths) {
    const source = resolve(treeRoot, path);
    try {
      if (!statSync(source, { throwIfNoEntry: false })?.isFile()) {
        problems.set(path, `source missing at ${source}`);
      }
    } catch (error) {
      problems.set(path, `source unreadable at ${source}, ${errorMessage(error)}`);
    }
  }
  return problems;
}

/** What a failed install must undo: the baseline being replaced, the staging dir, and the moved-aside previous baseline. */
interface InstallPaths {
  readonly baselineDir: string;
  readonly staging: string | undefined;
  readonly backup: string | undefined;
}

/** The install error followed by any problem putting the previous baseline back or removing the staging dir. */
function rollbackInstall({ baselineDir, staging, backup }: InstallPaths, error: unknown): Closing {
  const detail = [errorMessage(error)];
  if (backup) {
    try {
      renameSync(backup, baselineDir);
    } catch (restoreError) {
      detail.push(
        `restoring the previous baseline failed, ${errorMessage(restoreError)}`,
        `it is preserved at ${backup}`,
      );
    }
  }
  if (staging) {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch (cleanupError) {
      detail.push(`staging dir ${staging} was left behind, ${errorMessage(cleanupError)}`);
    }
  }
  return {
    verdict: "broken",
    fact: "staging failed, nothing was pinned",
    detail,
    next: "fix what the error names, then pin again",
  };
}

/**
 * Stage the whole new baseline in a sibling temp directory and swap it in
 * only once every copy and the manifest have been written. The previous
 * baseline is moved aside (never deleted first), so any failure restores
 * it instead of leaving it half-updated or gone.
 *
 * @returns how a failed install ended, or null once the new baseline is in place
 */
function installBaseline(
  baselineDir: string,
  treeRoot: string,
  paths: readonly string[],
): Closing | null {
  let staging: string | undefined;
  let backup: string | undefined;
  try {
    mkdirSync(dirname(baselineDir), { recursive: true });
    staging = mkdtempSync(`${baselineDir}.pin-staging-`);
    for (const path of paths) {
      const destination = join(staging, CONTENT_DIR, path);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(resolve(treeRoot, path), destination);
    }
    writeFileSync(join(staging, MANIFEST_NAME), `${JSON.stringify({ files: paths }, null, 2)}\n`);
    if (statSync(baselineDir, { throwIfNoEntry: false })) {
      const backupPath = `${staging}.previous`;
      renameSync(baselineDir, backupPath);
      backup = backupPath;
    }
    renameSync(staging, baselineDir);
    staging = undefined;
  } catch (error) {
    return rollbackInstall({ baselineDir, staging, backup }, error);
  }
  if (backup) {
    try {
      rmSync(backup, { recursive: true, force: true });
    } catch (cleanupError) {
      // The new baseline is fully installed; a stuck backup is only litter.
      note(
        `warning: the old baseline backup ${backup} was not removed, ${errorMessage(cleanupError)}`,
      );
    }
  }
  return null;
}

function pin(baselineDir: string, treeRoot: string, files: readonly string[]): number {
  refuseOverlappingRoots(baselineDir, treeRoot);
  const paths = [...new Set(files)].sort();
  for (const path of paths) {
    const problem = relPathProblem(path);
    if (problem) usageError(`file argument ${JSON.stringify(path)} ${problem}`);
  }

  // Validate every source before copying anything: a missing or unreadable
  // file must never leave a silently partial baseline behind, and every
  // preflight problem is reported per file.
  const problems = sourceProblems(treeRoot, paths);
  if (problems.size > 0) {
    const reports = paths.map((path) => ({
      path,
      pinned: false,
      reason: problems.get(path) ?? "another source file is missing or unreadable",
    }));
    const n = problems.size;
    return failedPin(
      baselineDir,
      treeRoot,
      {
        verdict: "refused",
        fact: `${count(n, "source file")} ${n === 1 ? "is" : "are"} unusable, nothing was pinned`,
        detail: [],
        next:
          n === 1
            ? "restore or unlock the file, or drop it from the list"
            : "restore or unlock the files, or drop them from the list",
      },
      reports,
    );
  }

  const failure = installBaseline(baselineDir, treeRoot, paths);
  if (failure !== null) {
    const reports = paths.map((path) => ({
      path,
      pinned: false,
      reason: "pin aborted before the new baseline was installed",
    }));
    return failedPin(baselineDir, treeRoot, failure, reports);
  }

  const reports = paths.map((path) => ({
    path,
    pinned: true,
    reason: `copied from ${resolve(treeRoot, path)}`,
  }));
  const manifestPath = join(baselineDir, MANIFEST_NAME);
  note(`ok: ${count(reports.length, "file")} pinned, manifest at ${manifestPath}`);
  emitSummary({
    ok: true,
    action: "pin",
    baselineDir,
    treeRoot,
    manifest: manifestPath,
    files: reports,
  });
  return 0;
}

type CheckStatus = "identical" | "drifted" | "missing-in-tree" | "missing-baseline";

interface CheckFinding {
  readonly path: string;
  readonly status: CheckStatus;
  readonly detail: string;
}

/** The manifest's file list, or why it is unusable, as the refusal the check ends on. */
function readManifest(baselineDir: string): string[] | Closing {
  const manifestPath = join(baselineDir, MANIFEST_NAME);
  const refused = (fact: string, detail: string[] = []): Closing => ({
    verdict: "refused",
    fact: `manifest at ${manifestPath} ${fact}`,
    detail,
    next: "pin the set again to rewrite it",
  });
  let raw: string;
  try {
    raw = readFileSync(manifestPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        verdict: "refused",
        fact: `no manifest at ${manifestPath}`,
        detail: [],
        next: "run baseline.mts pin first",
      };
    }
    return {
      verdict: "refused",
      fact: `manifest at ${manifestPath} could not be read`,
      detail: [errorMessage(error)],
      next: "fix its permissions, then check again",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return refused("is not valid JSON", [errorMessage(error)]);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return refused("is not a JSON object");
  }
  const files = (parsed as { files?: unknown }).files;
  if (!Array.isArray(files) || !files.every((entry) => typeof entry === "string")) {
    return refused('has no "files" array of strings');
  }
  if (files.length === 0) {
    return refused("lists no files", [
      "an empty baseline can never prove a tree clean",
      "pin writes at least one file",
    ]);
  }
  for (const entry of files) {
    const problem = relPathProblem(entry);
    if (problem) return refused(`lists ${JSON.stringify(entry)}, which ${problem}`);
  }
  return files;
}

function entryFinding(baselineDir: string, treeRoot: string, path: string): CheckFinding {
  const baselineFile = join(baselineDir, CONTENT_DIR, path);
  const treeFile = resolve(treeRoot, path);
  if (!isFile(baselineFile)) {
    return {
      path,
      status: "missing-baseline",
      detail:
        `listed in the manifest but the pinned copy at ${baselineFile} is gone` +
        `${isFile(treeFile) ? "" : `\nthe tree file at ${treeFile} is gone too`}`,
    };
  }
  if (!isFile(treeFile)) {
    return {
      path,
      status: "missing-in-tree",
      detail: `pinned at ${baselineFile} but absent from the tree at ${treeFile}`,
    };
  }
  // readFileSync follows a symlinked tree file to its target, so the
  // comparison is of the content pin copied, never of the link value.
  const result = compareFiles(baselineFile, treeFile);
  if (result.identical) {
    return { path, status: "identical", detail: `matches pinned copy at ${baselineFile}` };
  }
  return { path, status: "drifted", detail: result.diff };
}

function check(baselineDir: string, treeRoot: string): number {
  refuseOverlappingRoots(baselineDir, treeRoot);
  const manifest = readManifest(baselineDir);
  if (!Array.isArray(manifest)) {
    noteClosing(manifest);
    emitSummary({
      ok: false,
      action: "check",
      baselineDir,
      treeRoot,
      error: errorText(manifest),
      files: [],
    });
    return 1;
  }
  const findings = manifest.map((path) => entryFinding(baselineDir, treeRoot, path));
  const differing = findings.filter((finding) => finding.status !== "identical");
  for (const finding of differing) {
    note(`${finding.path}: ${finding.status.replaceAll("-", " ")}`);
    // A unified diff keeps its own shape; any other detail is a line under the finding.
    const unified = finding.status === "drifted" && finding.detail.startsWith("--- ");
    note(unified ? finding.detail : indent(finding.detail));
  }
  const ok = differing.length === 0;
  const total = findings.length;
  noteClosing(
    ok
      ? {
          verdict: "ok",
          fact: `${count(total, "file")} ${total === 1 ? "matches" : "match"} the baseline`,
          detail: [],
        }
      : {
          verdict: "refused",
          fact: `${count(differing.length, "file")} of ${total} ${differing.length === 1 ? "differs" : "differ"} from the baseline`,
          detail: [],
          next: `restore ${differing.length === 1 ? "the file" : "the files"}, or pin the set again`,
        },
  );
  emitSummary({ ok, action: "check", baselineDir, treeRoot, files: findings });
  return ok ? 0 : 1;
}

function main(): number {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "pin") {
    const [baselineDir, treeRoot, ...files] = rest;
    if (!baselineDir || !treeRoot || files.length === 0) {
      usageError("pin requires <baseline-dir> <tree-root> <file...>");
    }
    return pin(resolve(baselineDir), resolve(treeRoot), files);
  }
  if (command === "check") {
    const [baselineDir, treeRoot] = rest;
    if (!baselineDir || !treeRoot || rest.length !== 2) {
      usageError("check requires <baseline-dir> <tree-root>");
    }
    return check(resolve(baselineDir), resolve(treeRoot));
  }
  usageError(command ? `unknown subcommand: ${command}` : "missing subcommand");
}

// Set exitCode instead of calling process.exit() so stdout/stderr always
// drain fully before the process ends, even for very large diffs. Guarded so
// importing the exported helpers (unit tests) runs nothing.
if (import.meta.main) {
  try {
    process.exitCode = main();
  } catch (error) {
    if (error instanceof UsageError) {
      note(`usage: ${error.message}`);
      for (const form of SYNOPSIS) note(`  ${form}`);
      note("next: rerun with --help");
      emitSummary({ ok: false, error: error.message });
      process.exitCode = 2;
    } else {
      const failure: Closing = {
        verdict: "broken",
        fact: `unexpected failure, ${errorMessage(error)}`,
        detail: [],
        next: "rerun it, then report the failure if it repeats",
      };
      noteClosing(failure);
      emitSummary({ ok: false, error: errorText(failure) });
      process.exitCode = 1;
    }
  }
}
