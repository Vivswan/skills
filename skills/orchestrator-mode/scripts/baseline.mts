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

const USAGE = [
  "usage: baseline.mts pin <baseline-dir> <tree-root> <file...>",
  "       baseline.mts check <baseline-dir> <tree-root>",
  "  pin    copy the exact current content of each file (paths relative to tree-root) into baseline-dir, keeping",
  "         the relative paths, and write a manifest.json listing the pinned set; if anything fails, the previous",
  "         baseline is left untouched and every file is reported as pinned or not",
  "  check  compare every manifest entry against the tree byte for byte; per file: identical | drifted (with the",
  "         unified diff) | missing-in-tree | missing-baseline",
  "prints: one JSON summary object on stdout; findings and unified diffs on stderr",
  "exits: 0 clean; 1 drift found or ok:false; 2 usage error",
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
      console.error(
        `${source}: no scripts/ directory with a package.json beside it above the script`,
      );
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

function runBun(args: string[]): boolean {
  const step = spawnSync("bun", args, { stdio: ["ignore", "ignore", "pipe"] });
  if (step.status !== 0) process.stderr.write(step.stderr);
  return step.status === 0;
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
    const ok =
      runBun(["install", "--production", "--no-save", "--cwd", scratch]) &&
      runBun(["build", entry, "--target", "bun", "--outfile", bundle]);
    if (!ok) return null;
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
      console.error(String(error));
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
 * Why a path cannot be used relative to a root, or null if it is fine.
 * Rejects anything that could resolve outside the root (absolute paths,
 * ..-traversal), so pin and check only ever touch the directories they
 * were given.
 */
function relPathProblem(path: string): string | null {
  if (path === "") return "empty path";
  if (isAbsolute(path)) return "absolute path (must be relative to the root)";
  if (path.includes("\\")) return "backslash in path (use '/' separators)";
  // Windows drive-relative form: not absolute, no backslash, no "..", yet
  // resolve() sends it to the drive's working directory outside the root.
  if (/^[A-Za-z]:/.test(path)) return "drive-prefixed path (must be relative to the root)";
  if (path.split("/").includes("..")) return "path traversal via '..'";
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
      diff: `binary files differ: ${pinned.length} bytes pinned, ${current.length} bytes in the tree`,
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
      `files differ (${pinned.length} bytes pinned, ${current.length} bytes in the tree); ` +
        `the unified diff was abandoned after ${DIFF_TIMEOUT_MS}ms`,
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
  error: string,
  reports: readonly PinReport[],
): number {
  for (const report of reports) note(`not pinned: ${report.path} (${report.reason})`);
  note(`pin failed: ${error}`);
  emitSummary({ ok: false, action: "pin", baselineDir, treeRoot, error, files: reports });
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
        problems.set(path, `source missing: ${source}`);
      }
    } catch (error) {
      problems.set(path, `source unreadable: ${source} (${errorMessage(error)})`);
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
function rollbackInstall({ baselineDir, staging, backup }: InstallPaths, error: unknown): string[] {
  const problems = [`staging failed, nothing was pinned: ${errorMessage(error)}`];
  if (backup) {
    try {
      renameSync(backup, baselineDir);
    } catch (restoreError) {
      problems.push(
        `restoring the previous baseline failed (${errorMessage(restoreError)}); ` +
          `it is preserved at ${backup}`,
      );
    }
  }
  if (staging) {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch (cleanupError) {
      problems.push(`staging dir ${staging} was left behind (${errorMessage(cleanupError)})`);
    }
  }
  return problems;
}

/**
 * Stage the whole new baseline in a sibling temp directory and swap it in
 * only once every copy and the manifest have been written. The previous
 * baseline is moved aside (never deleted first), so any failure restores
 * it instead of leaving it half-updated or gone.
 *
 * @returns the problems of a failed install, empty once the new baseline is in place
 */
function installBaseline(
  baselineDir: string,
  treeRoot: string,
  paths: readonly string[],
): string[] {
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
        `warning: could not remove old baseline backup ${backup}: ${errorMessage(cleanupError)}`,
      );
    }
  }
  return [];
}

function pin(baselineDir: string, treeRoot: string, files: readonly string[]): number {
  refuseOverlappingRoots(baselineDir, treeRoot);
  const paths = [...new Set(files)].sort();
  for (const path of paths) {
    const problem = relPathProblem(path);
    if (problem) usageError(`invalid file argument ${JSON.stringify(path)}: ${problem}`);
  }

  // Validate every source before copying anything: a missing or unreadable
  // file must never leave a silently partial baseline behind, and every
  // preflight problem is reported per file.
  const problems = sourceProblems(treeRoot, paths);
  if (problems.size > 0) {
    const reports = paths.map((path) => ({
      path,
      pinned: false,
      reason: problems.get(path) ?? "aborted because another source file is missing or unreadable",
    }));
    return failedPin(
      baselineDir,
      treeRoot,
      `unusable source file(s): ${[...problems.keys()].join(", ")}; nothing was pinned`,
      reports,
    );
  }

  const installProblems = installBaseline(baselineDir, treeRoot, paths);
  if (installProblems.length > 0) {
    const reports = paths.map((path) => ({
      path,
      pinned: false,
      reason: "pin aborted before installing the new baseline; see error",
    }));
    return failedPin(baselineDir, treeRoot, installProblems.join("; "), reports);
  }

  const reports = paths.map((path) => ({
    path,
    pinned: true,
    reason: `copied from ${resolve(treeRoot, path)}`,
  }));
  for (const report of reports) note(`pinned: ${report.path}`);
  const manifestPath = join(baselineDir, MANIFEST_NAME);
  note(`manifest written: ${manifestPath}`);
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

/** The manifest's file list, or a string describing why it is unusable. */
function readManifest(baselineDir: string): string[] | string {
  const manifestPath = join(baselineDir, MANIFEST_NAME);
  if (!isFile(manifestPath)) {
    return `no manifest at ${manifestPath}; run \`baseline pin\` first`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf-8"));
  } catch (error) {
    return `unreadable manifest at ${manifestPath}: ${errorMessage(error)}`;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return `invalid manifest at ${manifestPath}: root must be an object`;
  }
  const files = (parsed as { files?: unknown }).files;
  if (!Array.isArray(files) || !files.every((entry) => typeof entry === "string")) {
    return `invalid manifest at ${manifestPath}: "files" must be an array of strings`;
  }
  if (files.length === 0) {
    return (
      `invalid manifest at ${manifestPath}: "files" is empty; ` +
      "an empty baseline can never prove a tree clean (pin writes at least one file)"
    );
  }
  for (const entry of files) {
    const problem = relPathProblem(entry);
    if (problem) {
      return `invalid manifest at ${manifestPath}: entry ${JSON.stringify(entry)}: ${problem}`;
    }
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
        `${isFile(treeFile) ? "" : " (and the tree file is also missing)"}`,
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
  if (typeof manifest === "string") {
    note(`check failed: ${manifest}`);
    emitSummary({ ok: false, action: "check", baselineDir, treeRoot, error: manifest, files: [] });
    return 1;
  }
  const findings = manifest.map((path) => entryFinding(baselineDir, treeRoot, path));
  for (const finding of findings) {
    if (finding.status === "drifted") {
      note(`drifted: ${finding.path}`);
      note(finding.detail);
    } else {
      note(`${finding.status}: ${finding.path} (${finding.detail})`);
    }
  }
  const ok = findings.every((finding) => finding.status === "identical");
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
      note(`error: ${error.message}`);
      note(USAGE);
      emitSummary({ ok: false, error: `usage error: ${error.message}` });
      process.exitCode = 2;
    } else {
      const message = errorMessage(error);
      note(`baseline: unexpected failure: ${message}`);
      emitSummary({ ok: false, error: `unexpected failure: ${message}` });
      process.exitCode = 1;
    }
  }
}
