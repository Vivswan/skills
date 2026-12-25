#!/usr/bin/env bun
// Structured probe tool for fleet monitoring. Every result is either
// evidence-bearing or a loud error - never a bare number. A broken
// measurement (missing file, vanished worktree, bad table) must be
// impossible to mistake for a genuine pass, so probed paths are
// existence-validated before any zero is trusted, counts always carry
// the matched lines, and change sets union committed and dirty paths.
//
// Run with bun; node builtins only, no npm dependencies. The subcommands and the exit codes are
// USAGE below; `--help` prints it.

import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, sep } from "node:path";

const SYNOPSIS = [
  "probe.mts count <file> <literal>",
  "probe.mts json-keys <file> [<other-file>]",
  "probe.mts set <repo-root> <base-ref>",
  "probe.mts tokens <table.json> <tree-root>",
];
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  ...SYNOPSIS.slice(1).map((form) => `       ${form}`),
  "  count       count whitespace-normalized matches, with evidence",
  "  json-keys   the parsed key paths, or with two files the key-set diff",
  "  set         the changed files: committed since base-ref, plus the dirty ones",
  "  tokens      run a token table against a tree",
  '              the table maps tree-relative files to [{"text": ..., "expect": <n> | ">=1"}, ...]',
  "  --help, -h  as the first argument",
  "prints: one JSON object",
  "        a match carries its start line's text and line, plus endLine when it spans lines",
  "exits:  0  ok, a measurement succeeded or a check passed",
  "        1  a failed check, or a broken probe",
  "        2  usage",
].join("\n");

const COMMAND_TIMEOUT_MS = 15_000;

function emit(result: Record<string, unknown>, code: number): never {
  // process.stdout.write buffers asynchronously to pipes and process.exit
  // can truncate it mid-flush, mangling large evidence payloads into invalid
  // JSON. writeFileSync to fd 1 flushes fully before the exit.
  writeFileSync(1, `${JSON.stringify(result, null, 2)}\n`);
  process.exit(code);
}

function fail(error: string): never {
  emit({ ok: false, error }, 1);
}

/** A wrong invocation: the usage block on stderr, the fact as the JSON error on stdout, exit 2. */
function usage(error: string): never {
  const forms = SYNOPSIS.map((form) => `  ${form}`).join("\n");
  writeFileSync(2, `usage: ${error}\n${forms}\nnext: rerun with --help\n`);
  emit({ ok: false, error }, 2);
}

// Only a genuinely absent path may read as missing. Permission errors,
// symlink loops, and broken parent components are broken measurements, not
// absent files - the errno must survive into the report so the two states
// stay distinguishable. The return type is Stats, not
// ReturnType<typeof statSync>: the latter includes undefined via the
// throwIfNoEntry overload and fails strict checks at every caller.
function statOrFail(path: string, missingMessage: string): Stats {
  try {
    return statSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      fail(`${path}: ${missingMessage}`);
    }
    fail(`${path}: stat failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Read a path that must be a regular file without ever blocking: a FIFO at
// the path would hang readFileSync forever, and a probe that never returns
// is as silent as one that reads 0. O_NONBLOCK makes the open itself
// non-blocking, and fstat on the fd classifies what was ACTUALLY opened,
// closing the stat-then-open race (O_NONBLOCK is a no-op for regular
// files, so the read is unaffected). Throws on open failure; `label` names
// the path in the not-a-regular-file report.
function readRegularFile(path: string, label: string): string {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) {
      fail(`${label}: not a regular file`);
    }
    return readFileSync(fd, "utf-8");
  } finally {
    closeSync(fd);
  }
}

function readRequiredFile(path: string): string {
  try {
    return readRegularFile(path, path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      fail(`${path}: no such file`);
    }
    fail(`${path}: unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// --- fixed-string matching with token boundaries ---------------------------
//
// Two inputs shaped the matcher; each would otherwise read as drift on a correct landing.
//   "release.yml" inside "update-release.yml"  -> a raw substring hit, so a match embedded in a longer token does not count
//   a paragraph rewrapped across lines         -> a per-line count of 0, so literal and text both collapse whitespace runs first
// A dot embeds only when it joins the match to another word character (".yml"), so a sentence-final dot stays a boundary.

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_-]/.test(c);
}

function embedsBefore(text: string, start: number, literal: string): boolean {
  const edge = literal[0];
  const prev = text[start - 1];
  if (isWordChar(edge)) {
    return isWordChar(prev) || (prev === "." && isWordChar(text[start - 2]));
  }
  if (edge === ".") {
    return isWordChar(prev);
  }
  return false;
}

function embedsAfter(text: string, end: number, literal: string): boolean {
  const edge = literal[literal.length - 1];
  const next = text[end];
  if (isWordChar(edge)) {
    return isWordChar(next) || (next === "." && isWordChar(text[end + 1]));
  }
  if (edge === ".") {
    return isWordChar(next);
  }
  return false;
}

// Next anchored (non-embedded) occurrence of the literal at or after `from`,
// or -1. Boundary checks look at the characters adjacent to the candidate;
// in normalized text a collapsed space is still a non-word character, so
// the anchoring that keeps "release.yml" out of "update-release.yml"
// survives normalization unchanged.
function anchoredIndexOf(text: string, literal: string, from: number): number {
  let cursor = from;
  while (true) {
    const at = text.indexOf(literal, cursor);
    if (at === -1) {
      return -1;
    }
    if (!embedsBefore(text, at, literal) && !embedsAfter(text, at + literal.length, literal)) {
      return at;
    }
    cursor = at + 1;
  }
}

interface Evidence {
  // The 1-based original line the match starts on.
  line: number;

  // That original line's text, before whitespace normalization.
  text: string;

  // Present only when the match spans a wrapped line boundary; `line` is then the span's first original line and endLine its last.
  endLine?: number;
}

interface Normalized {
  // The haystack side of the shared normalization policy; normalizeLiteral is the needle side.
  text: string;

  // For every character of `text`, the 1-based original line it came from.
  lineOf: number[];
}

// The evidence split's line-break set; isLineBreak counts the same set, and the two diverging would let a spanning match report the wrong line or drop its endLine.
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;

function isLineBreak(c: string, next: string | undefined): boolean {
  // A CR followed by LF is one CRLF break; count it once, at the LF.
  if (c === "\r") {
    return next !== "\n";
  }
  return c === "\n" || c === "\u2028" || c === "\u2029";
}

// Collapse every whitespace run to a single space while recording, per
// normalized character, the original line it belongs to. Only INTERIOR runs
// become spaces - leading and trailing runs vanish, matching the trimmed
// needle. The collapsed space carries the line of the character FOLLOWING
// the run, so evidence points at the line holding the matched content, not
// at the previous line's tail.
function normalizeWhitespace(content: string): Normalized {
  const chars: string[] = [];
  const lineOf: number[] = [];
  let line = 1;
  let inRun = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i] as string;
    if (/\s/.test(c)) {
      inRun = true;
      if (isLineBreak(c, content[i + 1])) {
        line += 1;
      }
      continue;
    }
    if (inRun && chars.length > 0) {
      chars.push(" ");
      lineOf.push(line);
    }
    inRun = false;
    chars.push(c);
    lineOf.push(line);
  }
  return { text: chars.join(""), lineOf };
}

// The needle side of the shared normalization policy: collapse runs, trim
// edges. Returns null for a whitespace-only literal so each entry point can
// refuse it loudly instead of measuring whitespace.
function normalizeLiteral(literal: string): string | null {
  const needle = literal.replace(/\s+/g, " ").trim();
  return needle.length === 0 ? null : needle;
}

function countMatches(content: string, needle: string): { value: number; evidence: Evidence[] } {
  const { text, lineOf } = normalizeWhitespace(content);
  const originalLines = content.split(LINE_BREAK);
  const evidence: Evidence[] = [];
  let from = 0;
  while (true) {
    const at = anchoredIndexOf(text, needle, from);
    if (at === -1) {
      break;
    }
    const startLine = lineOf[at] ?? 1;
    const endLine = lineOf[at + needle.length - 1] ?? startLine;
    const entry: Evidence = { line: startLine, text: originalLines[startLine - 1] ?? "" };
    if (endLine !== startLine) {
      entry.endLine = endLine;
    }
    evidence.push(entry);
    // Non-overlapping: resume past the whole match, so one occurrence can
    // never be double-counted through its own interior.
    from = at + needle.length;
  }
  // The count IS the evidence: value === evidence.length by construction,
  // so a number can never travel without the lines that back it.
  return { value: evidence.length, evidence };
}

// --- count ------------------------------------------------------------------

function cmdCount(file: string, literal: string): never {
  const needle = normalizeLiteral(literal);
  if (needle === null) {
    usage("count: literal must contain a non-whitespace character");
  }
  const content = readRequiredFile(file);
  const { value, evidence } = countMatches(content, needle);
  emit({ ok: true, file, literal, value, evidence }, 0);
}

// --- json-keys ----------------------------------------------------------------

// Only a JS-identifier key renders with a bare dot; any other ("1st", "foo-bar", "a[0]", "a.b") bracket-quotes, so a rendered path can never collide with a real index or nested key.
const PLAIN_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function childPath(prefix: string, key: string): string {
  if (PLAIN_KEY.test(key)) {
    return prefix === "" ? key : `${prefix}.${key}`;
  }
  return `${prefix}[${JSON.stringify(key)}]`;
}

function collectKeyPaths(node: unknown, prefix: string, out: string[]): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const path = `${prefix}[${i}]`;
      out.push(path);
      collectKeyPaths(node[i], path, out);
    }
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [key, child] of Object.entries(node)) {
      const path = childPath(prefix, key);
      out.push(path);
      collectKeyPaths(child, path, out);
    }
  }
}

function parseKeyPaths(file: string): string[] {
  const raw = readRequiredFile(file);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const paths: string[] = [];
  collectKeyPaths(parsed, "", paths);
  return paths.sort();
}

function cmdJsonKeys(file: string, other: string | undefined): never {
  const first = parseKeyPaths(file);
  if (other === undefined) {
    emit({ ok: true, file, value: first }, 0);
  }
  const second = parseKeyPaths(other);
  const firstSet = new Set(first);
  const secondSet = new Set(second);
  const onlyInFirst = first.filter((k) => !secondSet.has(k));
  const onlyInSecond = second.filter((k) => !firstSet.has(k));
  const ok = onlyInFirst.length === 0 && onlyInSecond.length === 0;
  emit(
    {
      ok,
      value: {
        first: { file, keyCount: first.length },
        second: { file: other, keyCount: second.length },
        onlyInFirst,
        onlyInSecond,
      },
    },
    ok ? 0 : 1,
  );
}

// --- set ---------------------------------------------------------------------

function git(root: string, args: string[]): { stdout: string; stderr: string } {
  // The probe targets exactly the repo named by <repo-root> and must measure
  // it identically regardless of the caller's git context. Hooks and nested
  // git operations export repo-local GIT_* vars - including internal ones
  // outside the documented `git rev-parse --local-env-vars` set, such as
  // GIT_INTERNAL_SUPER_PREFIX - that would redirect or break the
  // measurement, and user/system config can reshape output. Strip ALL GIT_*
  // (case-insensitively: Windows environment names are) and pin config to
  // /dev/null; every behavior the probe depends on is requested by explicit
  // flags instead.
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.toUpperCase().startsWith("GIT_")) {
      env[key] = value;
    }
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_SYSTEM = "/dev/null";
  // A probe must not take index.lock or refresh worktree indexes - that
  // contends with the very workers being observed.
  env.GIT_OPTIONAL_LOCKS = "0";
  // Explicit timeout: a stalled mount would otherwise hang the spawn forever,
  // and a probe that never returns is as silent as one that reads 0. Expiry
  // sets result.error, which fails loudly as {ok:false,error} below.
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf-8",
    env,
    timeout: COMMAND_TIMEOUT_MS,
  });
  if (result.error) {
    fail(`git ${args.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`git ${args.join(" ")} failed in ${root}: ${result.stderr.trim()}`);
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

function splitNul(raw: string): string[] {
  return raw.split("\0").filter((entry) => entry.length > 0);
}

// `git status --porcelain -z` emits `XY <path>` records; rename/copy records
// (index-side "R "/"C " or worktree-side " R"/" C") carry the origin path as
// an extra NUL-terminated field, which must be consumed as part of the same
// record or every following path is misread.
function parsePorcelain(raw: string): string[] {
  const records = raw.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record === undefined || record.length === 0) {
      continue;
    }
    const xy = record.slice(0, 2);
    paths.push(record.slice(3));
    if (/[RC]/.test(xy)) {
      i += 1;
      const origin = records[i];
      if (origin !== undefined && origin.length > 0) {
        paths.push(origin);
      }
    }
  }
  return paths;
}

function cmdSet(root: string, baseRef: string): never {
  const stats = statOrFail(root, "no such directory");
  if (!stats.isDirectory()) {
    fail(`${root}: not a directory`);
  }
  // A check reading only one of these goes blind: committed files leave the
  // dirty set, dirty files are invisible to the diff. The value is the union.
  // --no-renames keeps BOTH endpoints of a committed rename in the set (with
  // rename detection the origin path silently disappears), and pinning HEAD
  // before the diff and re-reading it after the status makes a commit landing
  // mid-measurement a loud error instead of a silently incomplete set.
  const headBefore = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const committed = splitNul(
    git(root, ["diff", "--name-only", "--no-renames", "-z", `${baseRef}..${headBefore}`]).stdout,
  );
  // status flags keep the dirty set complete and configuration-independent:
  // --untracked-files=all stops git from collapsing nested untracked files
  // to "dir/" (or omitting them under status.showUntrackedFiles=no), and
  // --no-renames stops copy/rename detection from listing an UNCHANGED
  // source file as dirty; raw add/delete pairs keep both endpoints anyway.
  const dirty = parsePorcelain(
    git(root, ["status", "--porcelain", "--untracked-files=all", "--no-renames", "-z"]).stdout,
  );
  const headAfter = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  if (headBefore !== headAfter) {
    fail(
      `${root}: HEAD moved during measurement from ${headBefore} to ${headAfter}, rerun the probe`,
    );
  }
  const union = [...new Set([...committed, ...dirty])].sort();
  emit(
    {
      ok: true,
      value: union,
      sources: { committed: [...new Set(committed)].sort(), dirty: [...new Set(dirty)].sort() },
    },
    0,
  );
}

// --- tokens --------------------------------------------------------------------

type Expectation = ">=1" | number;

// A validated token carries its normalized needle from the moment the table
// is parsed, so no downstream consumer can match on an unnormalized (or
// whitespace-only) text by mistake.
interface TokenSpec {
  text: string;
  needle: string;
  expect: Expectation;
}

interface TokenResult {
  file: string;
  token: string;
  expected: Expectation;
  actual: number | null;
  pass: boolean;
  evidence: Evidence[];
  error?: string;
}

/** The tree root as given and as canonicalized, so an entry's realpath can be checked against it. */
interface TreeRoot {
  path: string;
  real: string;
  prefix: string;
}

/** A table entry's content, or why it could not be read. */
type TreeFile = { content: string } | { error: string };

function validateToken(tablePath: string, file: string, spec: unknown): TokenSpec {
  if (
    spec === null ||
    typeof spec !== "object" ||
    !("text" in spec) ||
    typeof spec.text !== "string"
  ) {
    fail(`${tablePath}: every token for "${file}" needs a non-empty "text"`);
  }
  const needle = normalizeLiteral(spec.text);
  if (needle === null) {
    // Under whitespace normalization a whitespace-only token could only
    // ever measure whitespace - exactly what a reflow changes.
    fail(`${tablePath}: every token for "${file}" needs a "text" with a non-whitespace character`);
  }
  const expect: unknown = "expect" in spec ? spec.expect : undefined;
  const valid =
    expect === ">=1" || (typeof expect === "number" && Number.isInteger(expect) && expect >= 0);
  if (!valid) {
    fail(
      `${tablePath}: token "${spec.text}" in "${file}" needs "expect" of ">=1" or a non-negative integer`,
    );
  }
  return { text: spec.text, needle, expect: expect as Expectation };
}

function validateTable(tablePath: string, parsed: unknown): Record<string, TokenSpec[]> {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail(`${tablePath}: table must be an object mapping relative files to token lists`);
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    // An empty table produces zero checks and zero evidence; letting it
    // report ok:true would let a damaged table masquerade as a pass.
    fail(`${tablePath}: table is empty - a probe with no tokens cannot pass`);
  }
  // Null prototype: "__proto__" is a valid relative file name, and on a
  // default object it would invoke the prototype setter instead of creating
  // an own entry - the table would validate but Object.entries would omit
  // it, letting tokens report ok:true with zero checks.
  const table: Record<string, TokenSpec[]> = Object.create(null);
  for (const [file, specs] of entries) {
    if (isAbsolute(file) || file.split(/[\\/]/).includes("..")) {
      fail(`${tablePath}: entry "${file}" must be a relative path inside the tree root`);
    }
    if (!Array.isArray(specs) || specs.length === 0) {
      fail(`${tablePath}: entry for "${file}" must be a non-empty array of tokens`);
    }
    table[file] = specs.map((spec) => validateToken(tablePath, file, spec));
  }
  return table;
}

function readTreeFile(tree: TreeRoot, file: string): TreeFile {
  try {
    const real = realpathSync(join(tree.path, file));
    if (real !== tree.real && !real.startsWith(tree.prefix)) {
      fail(`${file}: resolves outside tree root`);
    }
    return { content: readRegularFile(real, file) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return { error: `${file}: no such file under ${tree.path}` };
    }
    return {
      error: `${file}: unreadable under ${tree.path}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function tokenResult(file: string, spec: TokenSpec, read: TreeFile): TokenResult {
  if ("error" in read) {
    // A vanished file fails EVERY token loudly. A negative token must
    // never read the missing file as 0 occurrences and silently pass.
    return {
      file,
      token: spec.text,
      expected: spec.expect,
      actual: null,
      pass: false,
      evidence: [],
      error: read.error,
    };
  }
  const { value, evidence } = countMatches(read.content, spec.needle);
  const pass = spec.expect === ">=1" ? value >= 1 : value === spec.expect;
  return { file, token: spec.text, expected: spec.expect, actual: value, pass, evidence };
}

function cmdTokens(tablePath: string, treeRoot: string): never {
  const raw = readRequiredFile(tablePath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`${tablePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const table = validateTable(tablePath, parsed);
  const rootStats = statOrFail(treeRoot, "no such directory");
  if (!rootStats.isDirectory()) {
    fail(`${treeRoot}: not a directory`);
  }

  // Canonicalize both sides: the lexical ".." check in validateTable cannot
  // see symlinks, so a link.md entry could resolve outside the tree and the
  // probe would read external (possibly stale) content as if it were the
  // tree's. realpath the root once and require every entry's realpath to
  // stay inside it.
  const rootReal = realpathSync(treeRoot);
  // A tree root that canonicalizes to the filesystem root already ends with
  // the separator; naively appending sep would demand a "//" prefix and
  // reject every valid descendant.
  const rootPrefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  const tree: TreeRoot = { path: treeRoot, real: rootReal, prefix: rootPrefix };

  const results: TokenResult[] = [];
  for (const [file, specs] of Object.entries(table)) {
    const read = readTreeFile(tree, file);
    for (const spec of specs) {
      results.push(tokenResult(file, spec, read));
    }
  }
  const failures = results.filter((result) => !result.pass).length;
  emit({ ok: failures === 0, failures, value: results }, failures === 0 ? 0 : 1);
}

// --- dispatch --------------------------------------------------------------------

function requireTwo(rest: string[], message: string): [string, string] {
  const [first, second] = rest;
  if (rest.length !== 2 || first === undefined || second === undefined) {
    usage(message);
  }
  return [first, second];
}

function main(argv: string[]): void {
  const [subcommand, ...rest] = argv;
  if (subcommand === "--help" || subcommand === "-h") {
    writeFileSync(1, `${USAGE}\n`);
    return;
  }
  switch (subcommand) {
    case "count": {
      const [file, literal] = requireTwo(rest, "count needs <file> <literal>");
      cmdCount(file, literal);
      break;
    }
    case "json-keys": {
      const [file, other] = rest;
      if (rest.length < 1 || rest.length > 2 || file === undefined) {
        usage("json-keys needs <file> [<other-file>]");
      }
      cmdJsonKeys(file, other);
      break;
    }
    case "set": {
      const [root, baseRef] = requireTwo(rest, "set needs <repo-root> <base-ref>");
      cmdSet(root, baseRef);
      break;
    }
    case "tokens": {
      const [tablePath, treeRoot] = requireTwo(rest, "tokens needs <table.json> <tree-root>");
      cmdTokens(tablePath, treeRoot);
      break;
    }
    default:
      usage(subcommand === undefined ? "missing subcommand" : `unknown subcommand: ${subcommand}`);
  }
}

// The one-JSON-object contract must hold even for surprises (permission
// errors, races between stat and read): anything uncaught becomes a loud
// structured error, never a stack trace where a parser expects JSON.
try {
  main(process.argv.slice(2));
} catch (error) {
  fail(`unexpected: ${error instanceof Error ? error.message : String(error)}`);
}
