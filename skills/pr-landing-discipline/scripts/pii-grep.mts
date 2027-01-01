#!/usr/bin/env bun
// The READY PII grep of /pr-landing-discipline: what a change publishes, read whole, against the
// typed needle file, one hit per line naming the needle's kind and id. Three forms read, one
// reading judges: a PR through gh (--pr), the local commits since a base (--range), the index
// (--staged). A hit is never dismissed here. The page keeps that reading (a year, a sha fragment,
// a port, a login that is an ordinary word).

import { createHash } from "node:crypto";
import { readFlags, type Values } from "./flags.mts";
import {
  entryKey,
  entryOf,
  IDENTIFIER_KINDS,
  isKind,
  KINDS,
  type Kind,
  type NeedleEntry,
  parseEntries,
} from "./needle-entries.mts";
import {
  ESCAPES,
  GIT_ENV_CLEARED,
  isControl,
  quoted,
  readInput,
  shown,
  textOf,
  UTF8,
  UTF8_ENCODER,
} from "./util.mts";

/** No hit. */
const EXIT_CLEAN = 0;

/** At least one hit. */
const EXIT_HITS = 1;

/** A flag or a file argument was wrong. */
const EXIT_USAGE = 2;

/** A read failed, so nothing was judged. */
const EXIT_BROKEN = 3;

/** The figures a real-data fixture carries: a ratio of three or more decimals, an integer of four or more digits. */
const FIGURE = /[0-9]+\.[0-9]{3,}|[0-9]{4,}/g;

/** How text splits into lines, CRLF, a bare CR, or LF alike, in the scanned text and in the needle file. */
const LINE_BREAK = /\r\n|\r|\n/;

/** The patch headers that publish a path: the new side's file line, a rename's or copy's destination. */
const HEADERS = ["+++ ", "rename to ", "copy to "] as const;

/** How far into a blob git looks for a NUL before calling the file binary. */
const TEXT_PROBE = 8000;

/** The byte orders every published file and text is read in as UTF-16, besides its own: a needle in BOM-less UTF-16, which no byte rule tells from a binary file or from UTF-8 text, is met there. */
const UTF16 = ["utf-16le", "utf-16be"] as const;

/** The form a hit names: the needle met in the line's own text, or in bytes read as UTF-16 one way round. */
const UTF16_FORM: Readonly<Record<(typeof UTF16)[number], "UTF-16LE" | "UTF-16BE">> = {
  "utf-16le": "UTF-16LE",
  "utf-16be": "UTF-16BE",
};

/** The replies to object reads, by endpoint: a commit or a tree never changes under its sha, so forty files under one directory cost one read of each tree, not forty. */
const objects = new Map<string, string>();

/** The largest page the API serves. The PR commit listing stops at 250 whatever the page size. */
const PAGE = "per_page=100";

/** A read cut at this size is a failed read, never a shorter text to grep. */
const MAX_OUTPUT = 512 * 1024 * 1024;

/** One pattern holds at most this many escaped characters: the engine caps a pattern near a megabyte, and a large old fixture can add that many figures. */
const PATTERN_CHARS = 64 * 1024;

/** The media type that serves a commit's or a compare's patch. */
const DIFF = "Accept: application/vnd.github.diff";

/** The media type that serves a blob's bytes, up to 100 MB. */
const RAW = "Accept: application/vnd.github.raw+json";

/** A raw read through gh: gh (2.97 and later) refuses a raw text body holding an escape byte, even to a pipe, unless asked, and a text file may hold ESC (an ISO-2022-JP page, an ANSI log). JSON replies gh sanitizes itself. */
const GH_RAW = ["gh", "api", "--allow-escape-sequences"];

/** The tree entry modes of a regular file. A symlink (120000), a tree (040000), or a submodule (160000) is no file to grep. */
const FILE_MODES = new Set(["100644", "100755"]);

/** The modes a file of the patch may have: a regular file, or a symlink, whose blob is its target, the published text, read without being followed. */
const PATCH_MODES = new Set([...FILE_MODES, "120000"]);

/** The raw patch: every file as text (no threshold or -diff attribute hides a line), no external diff or textconv, root a/ and b/ paths, a submodule as a path, renames found and copies shown whole whatever diff.renames says, full index shas. */
const PATCH_FLAGS = [
  "--text",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--default-prefix",
  "--ignore-submodules=none",
  "--submodule=short",
  "--full-index",
  "--find-renames",
];

/** The pointer every holder reaches the needle file through when --needles is not given. */
const NEEDLE_FILE = "NEEDLE_FILE";

/** A Latin letter or a digit at an identifier's edge bounds it as a whole token; a CJK edge has no word boundary to hold it to. */
const LATIN_WORD = /^[\p{Script=Latin}\p{N}]$/u;

/** A combining mark belongs to the letter before it: no edge of its own, so a decomposed accent is read through to that letter. */
const MARK = /^\p{M}$/u;

/** The m ending an ANSI colour code behind its ESC, the raw byte or gh's `^[`, parameters split by `;` or `:`; a source's spelling of ESC arrives here through the decoded reading. A bare `[m` is none. Case-exact. */
const ANSI_BEFORE = "(?<=(?-i:(?:\\x1b|\\^\\[)\\[[0-9;:]*m))";

/** Before an identifier's Latin edge: no Latin letter or digit, marks on it or not, where a CJK neighbour is no glue, unless the letter is the m ending an ANSI colour code. */
const BEFORE = `(?:(?<![\\p{Script=Latin}\\p{N}]\\p{M}*)|${ANSI_BEFORE})`;

/** A run of percent-encoded bytes in a URL. */
const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g;

/** The reader of a percent run's bytes: a byte no UTF-8 holds becomes the replacement character, and a byte order mark at the run's start stays, since it is a character there, not a file's preamble. */
const PERCENT_DECODER = new TextDecoder("utf-8", { ignoreBOM: true });

/** A source or JSON escape, each consumed from its own backslash, so an escaped backslash is one escape and the letter after it none: `\u{X}`, `\uXXXX`, `\xXX`, an octal `\NNN` up to `\377`, or a one-letter escape. */
const ESCAPE =
  /\\(?:u\{([0-9A-Fa-f]{1,6})\}|u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|([0-3][0-7]{2}|[0-7]{1,2})|([nrtfbvae\\"'/]))/g;

/** The character each one-letter escape spells. */
const LETTER_ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
  f: "\f",
  b: "\b",
  v: "\v",
  a: "\x07",
  e: "\x1b",
  "\\": "\\",
  '"': '"',
  "'": "'",
  "/": "/",
};

/** After an identifier's Latin edge: no Latin letter or digit, and no combining mark, which would change the needle's last letter. */
const AFTER = "(?![\\p{Script=Latin}\\p{N}\\p{M}])";

/** The flags parseArgs reads. Which go together is checked once the values are in. */
const FLAGS = {
  pr: { type: "string" },
  repo: { type: "string" },
  range: { type: "string" },
  staged: { type: "boolean" },
  needles: { type: "string" },
  kinds: { type: "string" },
  fixture: { type: "string", multiple: true },
  message: { type: "string" },
} as const;

/** The three forms, of which exactly one is given. */
const FORMS = ["pr", "range", "staged"] as const;

/** The three forms, as the help and every usage block print them. */
const SYNOPSIS = [
  "pii-grep.mts --pr <n> [--repo <owner/repo>] [--needles <file>] [--fixture <path>]...",
  "pii-grep.mts --range <base>...<head> [--needles <file>] [--fixture <path>]...",
  "pii-grep.mts --staged [--message <file>] [--needles <file>] [--fixture <path>]...",
  "every form also takes --kinds <list>",
];

/** What --help prints; what each form reads and every stop are on the skill's pii-grep page. */
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  `       ${SYNOPSIS[1]}`,
  `       ${SYNOPSIS[2]}`,
  `       ${SYNOPSIS[3]}`,
  "  --pr <n>           a pull request through gh: title, body, commits, diffs, reviews, comments",
  "  --repo <o/r>       the repository of --pr (default: what gh resolves)",
  "  --range <b>...<h>  the local commits of <base>..<head>: each message and its added lines",
  "  --staged           the index: the added lines of git diff --cached",
  "  --message <file>   with --staged, the proposed commit message, read whole",
  `  --needles <file>   the typed needle file, one JSON entry per line (default: $${NEEDLE_FILE})`,
  "  --kinds <list>     the kinds read, comma-separated (default: every kind)",
  "  --fixture <path>   a replaced real-data fixture, a path from the repository root, one flag each",
  "  --help, -h         this help, from any position on the line",
  "prints: one line per hit, <where>:<line>: <kind> <id>: <text>",
  "        a closing block: ok, or refused on hits, with what was read under it",
  "exits:  0  no hit",
  "        1  hits",
  "        2  usage: a flag, a needle or message file missing or malformed, a needle past the cap",
  "        3  a read failed, nothing was judged",
].join("\n");

type Form =
  | {
      readonly kind: "pr";
      readonly number: number;
      readonly repo: string | null;
      readonly fixtures: readonly string[];
    }
  | {
      readonly kind: "range";
      readonly base: string;
      readonly head: string;
      readonly fixtures: readonly string[];
    }
  | {
      readonly kind: "staged";
      readonly message: string | null;
      readonly fixtures: readonly string[];
    };

type Flags = Values<typeof FLAGS>;

/** What the API's schema says of an object's `body`: required (a review, a review comment, a commit comment), nullable (the pull request), or optional (an issue comment). */
type BodyRule = "required" | "nullable" | "optional";

interface Options {
  /** Which publication to read, with its own flags. */
  readonly form: Form;

  /** The needle file's path. */
  readonly needles: string;

  /** The kinds this run reads, the holder's declaration. */
  readonly kinds: ReadonlySet<Kind>;
}

/** The needle file as a run read it: how many needles it took, the kinds it read, and the file's digest. */
interface NeedlesRead {
  readonly needles: number;
  readonly kinds: ReadonlySet<Kind>;
  readonly sha256: string;
}

/** One line of a source as read: its number within that source's text, and the text. */
interface Line {
  readonly n: number;
  readonly text: string;
  readonly at?: string;
}

/** The whole bytes of one published thing, read as UTF-16 besides its own reading: a file's post-image blob, text or binary, or a title, body, comment, message, or fixture, with the label a hit on it carries in place of a line. */
interface Whole {
  readonly bytes: Uint8Array;
  readonly label: string;
}

/** One thing a change publishes. */
interface Source {
  /** How a hit names it: title, body, commit <sha>, diff <sha>, review <id>, comment <id>, fixture <path>, index, message. */
  readonly where: string;

  /** Its lines, matched as text. */
  readonly lines: readonly Line[];

  /** Its wholes, read as UTF-16. */
  readonly wholes: readonly Whole[];

  /** Content (a diff, a fixture, the index) or a commit message, where a provenance phrase is the finding itself; false for the PR-side text that quotes the rule. */
  readonly content: boolean;
}

/** A binary file not read as text: its path at the commit that published it, the index when the sha is empty, so a later commit's replacement hides no earlier revision from the read by eye. */
interface Unread {
  readonly sha: string;
  readonly path: string;
}

/** Everything a form read: the sources, the figures the old fixtures added to the needles, the replaced fixtures whose old file held no figure (the page's read by eye), and the binary files not read. */
interface Reading {
  readonly sources: readonly Source[];
  readonly figures: readonly string[];
  readonly figureless: readonly string[];
  readonly unread: readonly Unread[];
}

/** One file's section of a patch, or the text ahead of the first: its first line's number in the patch, its header lines decoded, and its hunks as the bytes git printed, read line by line. */
interface Section {
  readonly start: number;
  readonly header: string;
  readonly hunks: Uint8Array;
}

/** A file's post-image blob, by path on the API (the commit's trees) or by the index line's sha locally, read for every file the patch shows: it classes the file and is read whole as UTF-16. Null for a submodule moved alone, which has no blob. */
type PostImage = (path: string, sha: string) => Uint8Array | null;

/** What a file's new content is, by three exact readings: UTF-16 with a byte order mark, text (UTF-8 or not, its added lines say), or a binary file by git's rule, where BOM-less UTF-16 lands too. */
type Content = "utf-16" | "text" | "binary";

/** What a patch publishes: its lines, the wholes read as UTF-16, and the paths of the binary files whose content no line shows. */
interface Published {
  readonly lines: readonly Line[];
  readonly wholes: readonly Whole[];
  readonly unread: readonly string[];
}

/** The sources a form gathered and the binary files it could not read, before the fixtures join. */
interface Collected {
  readonly sources: readonly Source[];
  readonly unread: readonly Unread[];
}

/** A replaced fixture at both ends: the old text whose figures join the needles, the new text read whole. */
interface FixtureFile {
  readonly path: string;
  readonly oldText: string;
  readonly newText: string;
}

/** A needle with its own pattern, for naming each needle a line or a whole meets. */
interface Needle extends NeedleEntry {
  /** The needle's own pattern, for naming it once its batch's pattern met a line or a whole. */
  readonly alone: RegExp;

  /** The needle's place in the file, so a hit names its needles in the file's order whatever batch met them. */
  readonly order: number;
}

/** An entry with its escaped alternative and its place in the file, the cap already checked. */
interface Escaped {
  readonly entry: NeedleEntry;
  readonly escaped: string;
  readonly order: number;
}

/** A batch of needles under one pattern: the pattern says whether any is met, and only then are the batch's needles tested one by one. */
interface Batch {
  readonly pattern: RegExp;
  readonly needles: readonly Needle[];
}

/** The needles a source is read against, in batches. */
interface Matcher {
  readonly batches: readonly Batch[];
}

/** The two matchers a run holds: every needle, and the same less the provenance phrases, for the sources those are never read in. */
interface Matchers {
  readonly all: Matcher;
  readonly plain: Matcher;
}

/** A matched line of a source read as text: its number, its text, the needles it meets in the file's order, and for a file read whole the file's path. */
interface TextHit {
  readonly where: string;
  readonly n: number;
  readonly text: string;
  readonly at?: string;
  readonly met: readonly Needle[];
  readonly form: "UTF-8";
}

/** A whole met in its UTF-16 reading: line 0, the whole's label, the needle met, and the first byte order that met it. */
interface WholeHit {
  readonly where: string;
  readonly n: 0;
  readonly text: string;
  readonly needle: Needle;
  readonly form: "UTF-16LE" | "UTF-16BE";
}

type Hit = TextHit | WholeHit;

interface Run {
  readonly status: number;
  readonly stdout: Uint8Array;
  readonly stderr: string;
}

/** A commit as a listing names it: its sha, its message, and its parents, first parent first. */
interface Commit {
  readonly sha: string;
  readonly message: string;
  readonly parents: readonly string[];
}

/** A tree entry: its mode and the sha of what sits there. */
interface Entry {
  readonly mode: string;
  readonly sha: string;
}

type Api = (path: string) => string;

/** What a run ends on. */
interface Verdict {
  readonly fact: string;
  readonly detail?: readonly string[];
  readonly next?: string;
}

// A block may quote a published path or a child's stderr, so every line prints through the same rendering as a hit's text.
function closing(word: "ok" | "refused" | "broken" | "usage", verdict: Verdict): string {
  const lines = [`${word}: ${shown(verdict.fact)}`];
  for (const line of verdict.detail ?? []) lines.push(`  ${shown(line)}`);
  if (verdict.next !== undefined) lines.push(`next: ${shown(verdict.next)}`);
  return lines.join("\n");
}

/** The usage block: what is wrong, the three forms, and the way to the help; exit 2. */
function usage(fact: string): never {
  console.error(closing("usage", { fact, detail: SYNOPSIS, next: "rerun with --help" }));
  process.exit(EXIT_USAGE);
}

/** Exit 3 as the help promises: nothing was judged, so neither verdict follows. */
function broken(fact: string, detail: readonly string[] = [], next?: string): never {
  console.error(closing("broken", { fact, detail, next }));
  process.exit(EXIT_BROKEN);
}

/** A child that exited non-zero: the program, its exit code, then the command and what it said. */
function exited(argv: readonly string[], status: number | null, stderr: string): never {
  const said = stderr === "" ? [] : stderr.split(LINE_BREAK);
  broken(`${argv[0]} exited ${status}`, [argv.join(" "), ...said]);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** A sha in prose at seven hex digits; a hit's label, a command, and a binary revision keep all forty. */
function brief(text: string): string {
  return text.replace(/\b[0-9a-f]{40}\b/g, (sha) => sha.slice(0, 7));
}

/** A child process, git or gh: the inherited environment less the repository locators, no optional locks, replacement refs and grafts off, colors off (gh colors a piped reply under forced colors, and colored JSON parses as nothing), then `env`. */
function run(argv: readonly string[], env: Record<string, string> = {}): Run {
  const child: Record<string, string | undefined> = { ...process.env };
  for (const key of [...GIT_ENV_CLEARED, "GH_FORCE_TTY"]) delete child[key];
  Object.assign(child, {
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_GRAFT_FILE: "/dev/null",
    NO_COLOR: "1",
    CLICOLOR_FORCE: "0",
  });
  Object.assign(child, env);
  let result: ReturnType<typeof Bun.spawnSync>;
  try {
    result = Bun.spawnSync([...argv], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      maxBuffer: MAX_OUTPUT,
      env: child,
    });
  } catch (error) {
    broken(`${argv[0]} could not run`, [argv.join(" "), reason(error)]);
  }
  // Bun cuts the output at maxBuffer, by a signal or not: a cut read is no read, and the cut is the diagnosis.
  if (result.exitedDueToMaxBuffer) {
    broken(`${argv[0]} printed more than ${MAX_OUTPUT} bytes, so the read was cut`, [
      argv.join(" "),
    ]);
  }
  if (result.exitCode === null) {
    const signal = result.signalCode ?? "an unknown signal";
    broken(`${argv[0]} was killed by ${signal}`, [argv.join(" ")]);
  }
  return {
    status: result.exitCode,
    stdout: result.stdout ?? new Uint8Array(),
    stderr: result.stderr?.toString().trim() ?? "",
  };
}

function decoded(bytes: Uint8Array, what: string): string {
  try {
    return UTF8.decode(bytes);
  } catch {
    broken(`${what} is not valid UTF-8`);
  }
}

function utf8OrNull(bytes: Uint8Array): string | null {
  try {
    return UTF8.decode(bytes);
  } catch {
    return null;
  }
}

/** The command's stdout, or the stop: a failed read answers nothing, so no verdict may follow it. */
function readBytes(argv: readonly string[]): Uint8Array {
  const result = run(argv);
  if (result.status !== 0) exited(argv, result.status, result.stderr);
  return result.stdout;
}

function read(argv: readonly string[]): string {
  return decoded(readBytes(argv), argv.join(" "));
}

function newlines(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if (byte === 0x0a) count += 1;
  return count;
}

/**
 * A patch's bytes split at its file headers: each file's header lines decoded, its hunks kept as
 * bytes, since only the added lines are read and the file is classed on its post-image blob. The
 * text ahead of the first header, when any, is a section of its own.
 */
function sections(bytes: Uint8Array, what: string): Section[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const starts = buffer.indexOf("diff --git ", 0, "latin1") === 0 ? [0] : [];
  for (let at = buffer.indexOf("\ndiff --git ", 0, "latin1"); at !== -1; ) {
    starts.push(at + 1);
    at = buffer.indexOf("\ndiff --git ", at + 1, "latin1");
  }
  const preamble = buffer.subarray(0, starts[0] ?? buffer.length);
  const result: Section[] = [];
  if (preamble.length > 0)
    result.push({ start: 1, header: decoded(preamble, what), hunks: new Uint8Array() });
  let line = 1 + newlines(preamble);
  starts.forEach((from, index) => {
    const chunk = buffer.subarray(from, starts[index + 1] ?? buffer.length);
    const hunkAt = chunk.indexOf("\n@@", 0, "latin1");
    const headerEnd = hunkAt === -1 ? chunk.length : hunkAt + 1;
    const header = decoded(chunk.subarray(0, headerEnd), `${what}, a file header`);
    result.push({ start: line, header, hunks: chunk.subarray(headerEnd) });
    line += newlines(chunk);
  });
  return result;
}

function readPatch(argv: readonly string[]): Section[] {
  return sections(readBytes(argv), argv.join(" "));
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    broken("a reply is not JSON", [`from ${what}`, reason(error)]);
  }
}

/** The value at `path` inside a reply, or the stop: a reply missing the field answered nothing. */
function at(value: unknown, path: readonly string[], what: string): unknown {
  let cursor = value;
  for (const key of path) {
    if (typeof cursor !== "object" || cursor === null || !(key in cursor))
      broken(`no ${path.join(".")} in the reply`, [`from ${what}`]);
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
}

function stringAt(value: unknown, path: readonly string[], what: string): string {
  const found = at(value, path, what);
  if (typeof found !== "string")
    broken(`${path.join(".")} in the reply is not a string`, [`from ${what}`]);
  return found;
}

function numberAt(value: unknown, path: readonly string[], what: string): number {
  const found = at(value, path, what);
  if (typeof found !== "number")
    broken(`${path.join(".")} in the reply is not a number`, [`from ${what}`]);
  return found;
}

function listAt(value: unknown, path: readonly string[], what: string): unknown[] {
  const found = at(value, path, what);
  if (!Array.isArray(found))
    broken(`${path.join(".")} in the reply is not a list`, [`from ${what}`]);
  return found;
}

/** An object's `body` by its schema rule: an optional field may be absent and a nullable one null, each reading as empty, and anything else the schema forbids is a failed read. */
function bodyOf(record: unknown, rule: BodyRule, what: string): string {
  const present = typeof record === "object" && record !== null && "body" in record;
  if (!present) {
    if (rule === "optional") return "";
    broken("no body in the reply", [`from ${what}`]);
  }
  const value = (record as Record<string, unknown>).body;
  if (value === null) {
    if (rule === "nullable") return "";
    broken("body is null in the reply", [`from ${what}`]);
  }
  return stringAt(record, ["body"], what);
}

/** Every page of a list endpoint, flattened: --slurp wraps the pages in one array. */
function ghPages(endpoint: string): unknown[] {
  const pages = parseJson(read(["gh", "api", "--paginate", "--slurp", endpoint]), endpoint);
  if (!Array.isArray(pages) || !pages.every((page) => Array.isArray(page)))
    broken("a reply is not an array of pages", [`from ${endpoint}`]);
  return pages.flat();
}

/** A listing the PR object counts, held to that count: a listing that disagrees with it was cut or moved, and is a stop, not a sample. */
function countedPages(
  api: Api,
  path: string,
  pr: unknown,
  field: string,
  noun: string,
  what: string,
): unknown[] {
  const endpoint = api(`${path}?${PAGE}`);
  const listed = ghPages(endpoint);
  const expected = numberAt(pr, [field], what);
  if (listed.length !== expected)
    broken(`${what} lists ${listed.length} of its ${plural(expected, noun)}`, [
      `from ${endpoint}`,
      "a listing that disagrees with the count is a stop, not a sample",
    ]);
  return listed;
}

function allLines(text: string): Line[] {
  const lines = text.split(LINE_BREAK);
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line, index) => ({ n: index + 1, text: line }));
}

/** A source read whole as text: its lines for the text reading, its bytes for the UTF-16 one. */
function textSource(where: string, text: string, content: boolean): Source {
  return {
    where,
    lines: allLines(text),
    wholes: [{ bytes: Buffer.from(text, "utf8"), label: "read whole as UTF-16" }],
    content,
  };
}

/** The added lines of a file's hunks as bytes, each with its line number in the patch: the lines that open with +, so the removed side is never read, whatever bytes it holds. */
function addedBytes(hunks: Uint8Array, first: number): { n: number; bytes: Uint8Array }[] {
  const added: { n: number; bytes: Uint8Array }[] = [];
  let from = 0;
  for (let n = first; from < hunks.length; n += 1) {
    const end = hunks.indexOf(0x0a, from);
    const to = end === -1 ? hunks.length : end;
    if (hunks[from] === 0x2b) added.push({ n, bytes: hunks.subarray(from, to) });
    from = to + 1;
  }
  return added;
}

/**
 * A path token of a patch header: a git C-quoted token ("..." with octal bytes and backslash
 * escapes, literal characters kept as their own UTF-8 bytes) decoded, or the bare text to the end
 * of the line, less the tab git appends after a path with a space.
 */
function headerPath(line: string, start: number): string {
  if (line[start] !== '"') return line.slice(start).replace(/\t$/, "");
  const bytes: number[] = [];
  let i = start + 1;
  while (i < line.length && line[i] !== '"') {
    if (line[i] !== "\\") {
      const char = String.fromCodePoint(line.codePointAt(i) ?? 0);
      bytes.push(...UTF8_ENCODER.encode(char));
      i += char.length;
      continue;
    }
    const octal = /^[0-7]{1,3}/.exec(line.slice(i + 1))?.[0];
    if (octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8));
      i += 1 + octal.length;
      continue;
    }
    const next = line[i + 1] ?? "";
    bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
    i += 2;
  }
  return decoded(Uint8Array.from(bytes), "a quoted path in the patch");
}

/** The path a `diff --git a/<p> b/<p>` header names for a file the patch creates: both halves name the same path, quoted or not. */
function createdPath(header: string): string {
  const rest = header.slice("diff --git ".length);
  if (rest.startsWith('"')) return headerPath(rest, 0).replace(/^a\//, "");
  const half = (rest.length - 1) / 2;
  return rest.slice(0, half).replace(/^a\//, "");
}

/** One published line, split further on a line break inside it (a bare CR in a hunk line, a newline in a quoted path) under the same number. */
function pushPieces(lines: Line[], n: number, text: string): void {
  const pieces = text.split(LINE_BREAK);
  if (pieces.at(-1) === "") pieces.pop();
  for (const piece of pieces) lines.push({ n, text: piece });
}

/** Whether gh may respell a name in a JSON reply: gh turns a C0 or C1 control character, or the six-character JSON escape of one, into caret notation (the tab, newline, vertical tab, return, and DEL kept), and nothing turns that off. */
function ghRespells(name: string): boolean {
  const kept = new Set([0x09, 0x0a, 0x0b, 0x0d, 0x7f]);
  const respelled = (code: number) => isControl(String.fromCharCode(code), code) && !kept.has(code);
  const escapes = [...name.matchAll(/\\u00([0-9a-fA-F]{2})/g)];
  if (escapes.some((match) => respelled(Number.parseInt(match[1] ?? "", 16)))) return true;
  return [...name].some((char) => respelled(char.codePointAt(0) ?? 0));
}

/** Whether an entry's name as gh delivered it may be the respelling of another name: a caret pair, `^@` through `^_` (`^[` for ESC), the only form gh emits. */
function readsLikeRespelling(name: string): boolean {
  return /\^[@-_]/.test(name);
}

/** A file header that publishes a path: the new side's file line, a rename's or copy's destination, with git's quoting undone. The absent side of a deletion, /dev/null, names no file. */
function publishHeader(raw: string, n: number, lines: Line[]): void {
  const header = HEADERS.find((prefix) => raw.startsWith(prefix));
  if (header === undefined) return;
  const path = headerPath(raw, header.length);
  if (path !== "/dev/null") pushPieces(lines, n, `${header}${path}`);
}

/** The new side's path of a file section, for the count of binary files not read: a rename's or copy's destination, else the +++ line's path under its b/ prefix, else the diff --git line's, which names one path twice for a file that is not renamed. */
function sectionPath(headers: readonly string[]): string {
  for (const prefix of ["rename to ", "copy to "]) {
    const line = headers.find((raw) => raw.startsWith(prefix));
    if (line !== undefined) return headerPath(line, prefix.length);
  }
  const added = headers.find((raw) => raw.startsWith("+++ "));
  if (added !== undefined) return headerPath(added, "+++ ".length).replace(/^b\//, "");
  const first = headers[0] ?? "";
  return first.startsWith("diff --git ") ? createdPath(first) : first;
}

/** A submodule entry: its one hunk line names a commit, and there is no blob to read. */
function isGitlink(headers: readonly string[]): boolean {
  return headers.some((raw) =>
    /^(new file mode|new mode|index [0-9a-f]+\.\.[0-9a-f]+) 160000$/.test(raw),
  );
}

/** The sha the index line names for the new side, in full under --full-index. The API's is abbreviated and goes unused, since the API reads by path. */
function indexSha(headers: readonly string[]): string {
  const line = headers.find((raw) => raw.startsWith("index "));
  return /^index [0-9a-f]+\.\.([0-9a-f]+)/.exec(line ?? "")?.[1] ?? "";
}

function hasBom(blob: Uint8Array): boolean {
  const [first, second] = blob;
  return (first === 0xff && second === 0xfe) || (first === 0xfe && second === 0xff);
}

/**
 * What a file's new content is, read on its post-image blob by three exact rules: a UTF-16 byte
 * order mark, else a NUL in the first bytes git probes (a binary file, BOM-less UTF-16 included,
 * since no byte rule tells them apart), else text, whose added lines say whether UTF-8.
 */
function classify(blob: Uint8Array): Content {
  if (hasBom(blob)) return "utf-16";
  return blob.subarray(0, TEXT_PROBE).includes(0) ? "binary" : "text";
}

/** The stop for a file whose text this grep cannot read: UTF-16, or another encoding that is not UTF-8. */
function unreadable(where: string, path: string, what: string): never {
  broken(`${brief(where)}: ${quoted(path)} is ${what}`, [
    "this grep cannot read it, so its lines were not read",
  ]);
}

/** A file the diff shows no line of, read whole from its post-image: every line numbered by the file and carrying the file's path, since the patch's numbering says nothing of it, the stop when it is not UTF-8 text. */
function publishWhole(blob: Uint8Array, lines: Line[], where: string, path: string): void {
  const text = utf8OrNull(blob);
  if (text === null) unreadable(where, path, "text in an encoding that is not UTF-8");
  for (const line of allLines(text)) lines.push({ ...line, at: path });
}

/** The added lines of a file's hunks, each decoded on its own, the stop when one is not UTF-8 text. */
function publishAdded(
  section: Section,
  headerCount: number,
  lines: Line[],
  where: string,
  path: string,
): void {
  const texts: Line[] = [];
  for (const line of addedBytes(section.hunks, section.start + headerCount)) {
    const text = utf8OrNull(line.bytes);
    if (text === null || text.includes("\0"))
      unreadable(where, path, "text in an encoding that is not UTF-8");
    texts.push({ n: line.n, text });
  }
  for (const line of texts) pushPieces(lines, line.n, line.text);
}

/**
 * The header lines of a section, each published as it goes: a path, or the name of a created file,
 * decoded only once `new file mode` says the name is new, since a removed file's name may be no
 * UTF-8 and is never read. Also git's Binary files line when the section carries one.
 */
function publishHeaders(
  section: Section,
  lines: Line[],
): { headers: string[]; marker: string | null } {
  const headers = section.header.split("\n");
  if (headers.at(-1) === "") headers.pop();
  let created: Line | null = null;
  let marker: string | null = null;
  for (const [index, raw] of headers.entries()) {
    const n = section.start + index;
    if (raw.startsWith("diff --git ")) created = { n, text: raw };
    else if (raw.startsWith("new file mode ") && created !== null)
      pushPieces(lines, created.n, `new file ${createdPath(created.text)}`);
    else if (raw.startsWith("Binary files ")) marker = raw;
    else publishHeader(raw, n, lines);
  }
  return { headers, marker };
}

/**
 * One section's published lines, numbered by the patch: the header paths ahead of the first hunk
 * and the added lines inside it, never the removed lines of a redaction. The file is classed on
 * its post-image blob, read for a rename or copy with no hunk too, since its path is published and
 * its content may be UTF-16, and the helpers carry each rule.
 */
function publishSection(
  section: Section,
  lines: Line[],
  wholes: Whole[],
  where: string,
  postImage: PostImage,
): string | null {
  const { headers, marker } = publishHeaders(section, lines);
  if (headers.some((raw) => raw.startsWith("deleted file mode "))) return null;
  const marked = marker !== null;
  const renamed = headers.some((raw) => raw.startsWith("rename to ") || raw.startsWith("copy to "));
  if (!marked && !renamed && section.hunks.length === 0) return null;
  const path = sectionPath(headers);
  const blob = isGitlink(headers) ? null : postImage(path, indexSha(headers));
  if (blob === null) {
    publishAdded(section, headers.length, lines, where, path);
    return null;
  }
  const kind = classify(blob);
  if (kind === "utf-16") unreadable(where, path, "UTF-16 text");
  if (kind === "binary") {
    wholes.push({ bytes: blob, label: `${quoted(path)}, a binary file not read as text` });
    return path;
  }
  if (marked) publishWhole(blob, lines, where, path);
  else publishAdded(section, headers.length, lines, where, path);
  wholes.push({ bytes: blob, label: `${quoted(path)} read whole as UTF-16` });
  return null;
}

/** Everything a patch publishes, the wholes to read as UTF-16, and the binary files it could not show. */
function addedLines(patch: readonly Section[], where: string, postImage: PostImage): Published {
  const lines: Line[] = [];
  const wholes: Whole[] = [];
  const unread: string[] = [];
  for (const section of patch) {
    const binary = publishSection(section, lines, wholes, where, postImage);
    if (binary !== null) unread.push(binary);
  }
  return { lines, wholes, unread };
}

/** The post-image blobs of local files under `ref` (the index when empty): by the index line's sha, else by the entry at the path looked up literally, never as `:<path>`, which reads `0:notes` as stage 0 of `notes`. A submodule's entry has no blob. */
function localBlobs(ref: string): PostImage {
  const entryAt = ref === "" ? indexEntry : (path: string) => treeEntry(ref, path);
  return (path, sha) => {
    if (sha !== "") return readBytes(["git", "cat-file", "blob", sha]);
    const entry = entryAt(path);
    return entry.mode === "160000" ? null : readBytes(["git", "cat-file", "blob", entry.sha]);
  };
}

function figuresOf(text: string): string[] {
  return [...new Set(text.match(FIGURE) ?? [])];
}

function bodySource(kind: "review" | "comment", entry: unknown, rule: BodyRule): Source {
  const id = numberAt(entry, ["id"], kind);
  const where = `${kind} ${id}`;
  return textSource(where, bodyOf(entry, rule, where), false);
}

/** Each commit's message and own published lines, the patch and the post-image blobs read by the form's readers. */
function commitSources(
  commits: readonly Commit[],
  patchOf: (commit: Commit) => readonly Section[],
  postImage: (commit: Commit) => PostImage,
): Collected {
  const sources: Source[] = [];
  const unread: Unread[] = [];
  for (const commit of commits) {
    sources.push(textSource(`commit ${commit.sha}`, commit.message, true));
    const published = addedLines(patchOf(commit), `diff ${commit.sha}`, postImage(commit));
    sources.push({
      where: `diff ${commit.sha}`,
      lines: published.lines,
      wholes: published.wholes,
      content: true,
    });
    unread.push(...published.unread.map((path) => ({ sha: commit.sha, path })));
  }
  return { sources, unread };
}

/** Each old file's figures join the needles, and each new file is read whole: a retained figure sits on an unchanged line no patch shows. */
function withFixtures(collected: Collected, files: readonly FixtureFile[]): Reading {
  const figures = files.map((file) => figuresOf(file.oldText));
  return {
    sources: [
      ...collected.sources,
      ...files.map((file) => textSource(`fixture ${quoted(file.path)}`, file.newText, true)),
    ],
    unread: collected.unread,
    figures: [...new Set(figures.flat())],
    figureless: files
      .filter((_file, index) => figures[index]?.length === 0)
      .map((file) => quoted(file.path)),
  };
}

/** The stop for a path whose tree entry is no regular file: a symlink's blob is its target's name, a tree's a listing. */
function requireFile(path: string, where: string, entry: Entry): Entry {
  if (!FILE_MODES.has(entry.mode))
    broken(`${quoted(path)} at ${brief(where)} is a mode ${entry.mode} entry, not a regular file`);
  return entry;
}

function listPrCommits(api: Api, pr: unknown, what: string, n: number): Commit[] {
  const listed = countedPages(api, `pulls/${n}/commits`, pr, "commits", "commit", what);
  const commits = listed.map((entry, index) => {
    const sha = stringAt(entry, ["sha"], `commit ${index + 1} of the listing`);
    const where = `commit ${brief(sha)}`;
    return {
      sha,
      message: stringAt(entry, ["commit", "message"], where),
      parents: listAt(entry, ["parents"], where).map((parent, i) =>
        stringAt(parent, ["sha"], `parent ${i + 1} of ${where}`),
      ),
    };
  });
  // A repeated sha fills the count while another commit goes unread.
  if (new Set(commits.map((commit) => commit.sha)).size !== commits.length)
    broken(`the commit listing of ${what} repeats a sha`, [
      "a repeated entry is a stop, not a sample",
    ]);
  return commits;
}

/** A merge's diff is asked for against its first parent by name, the one the listing names first as git does: the commit endpoint's choice of parent is not documented. */
function prPatch(api: Api, commit: Commit): Section[] {
  const [first] = commit.parents;
  const endpoint =
    commit.parents.length > 1 && first !== undefined
      ? api(`compare/${first}...${commit.sha}`)
      : api(`commits/${commit.sha}`);
  return readPatch([...GH_RAW, "-H", DIFF, endpoint]);
}

/**
 * Every comment kind, CI comments included: a figure posted by a check is published all the same.
 * The PR object counts issue and review comments, so those listings are held to it. It counts no
 * reviews and no commit comments, so a listing silently short there goes unnoticed, though a page
 * that fails still stops the run.
 */
function prConversation(
  api: Api,
  pr: unknown,
  what: string,
  n: number,
  shas: readonly string[],
): Source[] {
  const sources: Source[] = [];
  for (const review of ghPages(api(`pulls/${n}/reviews?${PAGE}`)))
    sources.push(bodySource("review", review, "required"));
  for (const comment of countedPages(
    api,
    `pulls/${n}/comments`,
    pr,
    "review_comments",
    "review comment",
    what,
  ))
    sources.push(bodySource("comment", comment, "required"));
  for (const comment of countedPages(
    api,
    `issues/${n}/comments`,
    pr,
    "comments",
    "issue comment",
    what,
  ))
    sources.push(bodySource("comment", comment, "optional"));
  for (const sha of shas)
    for (const comment of ghPages(api(`commits/${sha}/comments?${PAGE}`)))
      sources.push(bodySource("comment", comment, "required"));
  return sources;
}

function readObject(endpoint: string): string {
  const cached = objects.get(endpoint);
  if (cached !== undefined) return cached;
  const reply = read(["gh", "api", endpoint]);
  objects.set(endpoint, reply);
  return reply;
}

/** The tree entry at `path` under `ref`: the tree says what sits there, where the contents endpoint would follow a symlink. A name gh may respell, or an entry reading like one, is a stop, never a guess, since gh's transport loses the identity. */
function prEntry(api: Api, path: string, ref: string): Entry {
  const commit = api(`git/commits/${ref}`);
  let entry: Entry = {
    mode: "040000",
    sha: stringAt(parseJson(readObject(commit), commit), ["tree", "sha"], commit),
  };
  for (const segment of path.split("/")) {
    if (ghRespells(segment))
      broken(
        `${quoted(path)}: ${quoted(segment)} holds a character gh may respell`,
        [
          "a control character, or its JSON escape, may come back respelled in a JSON reply",
          "so the entry cannot be identified through gh",
        ],
        "read the change locally with --range",
      );
    if (readsLikeRespelling(segment))
      broken(
        `${quoted(path)}: ${quoted(segment)} may be gh's respelling of another name`,
        ["the entry cannot be identified through gh"],
        "read the change locally with --range",
      );
    const endpoint = api(`git/trees/${entry.sha}`);
    const tree = listAt(parseJson(readObject(endpoint), endpoint), ["tree"], endpoint);
    const matches = tree.filter((item) => stringAt(item, ["path"], endpoint) === segment);
    const found = matches[0];
    if (found === undefined) broken(`${quoted(path)}: no ${quoted(segment)} at ${brief(ref)}`);
    if (matches.length > 1)
      broken(
        `${quoted(path)}: ${quoted(segment)} names ${matches.length} entries at ${brief(ref)}`,
        ["only gh's respelling of other names makes entries alike"],
        "read the change locally with --range",
      );
    entry = { mode: stringAt(found, ["mode"], endpoint), sha: stringAt(found, ["sha"], endpoint) };
  }
  return entry;
}

/** The file at `path` under `ref`, from the API: the tree entry for the mode, the blob for the bytes (up to 100 MB raw). */
function prBytes(api: Api, path: string, ref: string): Uint8Array {
  const entry = requireFile(path, ref, prEntry(api, path, ref));
  return readBytes([...GH_RAW, "-H", RAW, api(`git/blobs/${entry.sha}`)]);
}

function prFile(api: Api, path: string, ref: string): string {
  return textOf(prBytes(api, path, ref), `--fixture ${quoted(path)} at ${brief(ref)}`, broken);
}

/** A file of the patch at `path` under the commit `ref`, from the API, its post-image whole: a regular file or a symlink, null for a submodule moved alone (the tree names it, and it has no blob), a stop for a tree, which the patch never names. */
function prPostImage(api: Api, path: string, ref: string): Uint8Array | null {
  const entry = prEntry(api, path, ref);
  if (entry.mode === "160000") return null;
  if (!PATCH_MODES.has(entry.mode))
    broken(
      `${quoted(path)} at ${brief(ref)} is a mode ${entry.mode} entry, not a file or a symlink`,
    );
  return readBytes([...GH_RAW, "-H", RAW, api(`git/blobs/${entry.sha}`)]);
}

/** Each old file at the merge base and new file at the head, both from the API: nothing local is trusted for a PR. */
function prFixtures(
  api: Api,
  pr: unknown,
  what: string,
  fixtures: readonly string[],
): FixtureFile[] {
  if (fixtures.length === 0) return [];
  const head = stringAt(pr, ["head", "sha"], what);
  const base = stringAt(pr, ["base", "sha"], what);
  const compare = parseJson(read(["gh", "api", api(`compare/${base}...${head}`)]), "the compare");
  const mergeBase = stringAt(compare, ["merge_base_commit", "sha"], "the compare");
  return fixtures.map((path) => ({
    path,
    oldText: prFile(api, path, mergeBase),
    newText: prFile(api, path, head),
  }));
}

function readPr(form: Extract<Form, { kind: "pr" }>): Reading {
  const api: Api = (path) => `repos/${form.repo ?? "{owner}/{repo}"}/${path}`;
  const what = `pull request ${form.number}`;
  const pr = parseJson(read(["gh", "api", api(`pulls/${form.number}`)]), what);
  const commits = listPrCommits(api, pr, what, form.number);

  const diffs = commitSources(
    commits,
    (commit) => prPatch(api, commit),
    (commit) => (path) => prPostImage(api, path, commit.sha),
  );
  const sources: Source[] = [
    textSource("title", stringAt(pr, ["title"], what), false),
    textSource("body", bodyOf(pr, "nullable", what), false),
    ...diffs.sources,
    ...prConversation(
      api,
      pr,
      what,
      form.number,
      commits.map((commit) => commit.sha),
    ),
  ];

  return withFixtures({ sources, unread: diffs.unread }, prFixtures(api, pr, what, form.fixtures));
}

/** A range endpoint as a commit sha, git's ambiguity warning forced on and read in C: rev-parse resolves a name two refs carry (a local branch origin/main beside the remote-tracking one) by precedence, with only that warning, and the run never guesses. */
function commitOf(ref: string): string {
  const argv = [
    "git",
    "-c",
    "core.warnAmbiguousRefs=true",
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ];
  const result = run(argv, { LC_ALL: "C" });
  if (result.status !== 0) exited(argv, result.status, result.stderr);
  if (result.stderr.includes("is ambiguous")) {
    broken(`${ref} is ambiguous, more than one ref carries the name`, [], "give the ref in full");
  }
  return decoded(result.stdout, argv.join(" ")).trim();
}

/** A merge commit shows what it added against its first parent (a needle typed in while resolving a conflict is published by it), and a root commit shows everything it created whatever log.showRoot says. */
function patchOf(sha: string): Section[] {
  return readPatch([
    "git",
    "-c",
    "core.quotePath=true",
    "show",
    ...PATCH_FLAGS,
    "--root",
    "--no-notes",
    "--no-show-signature",
    "--diff-merges=first-parent",
    "--format=",
    sha,
  ]);
}

/** A NUL-separated listing's records, each split into its metadata and its path at the first tab: a path may carry a tab of its own. */
function listingRecords(listing: string): { meta: string; path: string }[] {
  return listing
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const tab = record.indexOf("\t");
      return { meta: record.slice(0, tab), path: record.slice(tab + 1) };
    });
}

/** The tree entry at `path` under `ref`, the path taken from the repository root and literally, never as a glob or pathspec magic. */
function treeEntry(ref: string, path: string): Entry {
  const listing = read([
    "git",
    "--literal-pathspecs",
    "ls-tree",
    "--full-tree",
    "-z",
    ref,
    "--",
    path,
  ]);
  const record = listingRecords(listing).find((entry) => entry.path === path);
  if (record === undefined) broken(`no ${quoted(path)} at ${brief(ref)}`);
  const [mode = "", , sha = ""] = record.meta.split(" ");
  return { mode, sha };
}

/** The repository root as git prints it, less the newline alone, so a root whose name ends in a space is kept. */
function topLevel(): string {
  return read(["git", "rev-parse", "--show-toplevel"]).replace(/\n$/, "");
}

/** The unmerged paths of the index, listed from the repository root: the index diff shows no hunk of one, so any is a stop naming them, before anything else is read. */
function requireMerged(): void {
  const listing = read(["git", "-C", topLevel(), "ls-files", "--unmerged", "--full-name", "-z"]);
  const paths = [...new Set(listingRecords(listing).map((record) => record.path))];
  if (paths.length > 0)
    broken("the index is unmerged, so nothing of it was read", paths.map(quoted));
}

/** The index entry at `path`, listed from the repository root and literally: the resolved entry (stage 0), the only one there is once the index is known merged. */
function indexEntry(path: string): Entry {
  const listing = read([
    "git",
    "-C",
    topLevel(),
    "--literal-pathspecs",
    "ls-files",
    "--stage",
    "--full-name",
    "-z",
    "--",
    path,
  ]);
  // A directory given to ls-files lists the files under it, so the entry's own path must be the one asked for.
  const entries = listingRecords(listing)
    .filter((record) => record.path === path)
    .map((record) => {
      const [mode = "", sha = "", stage = ""] = record.meta.split(" ");
      return { mode, sha, stage };
    });
  const resolved = entries.find((entry) => entry.stage === "0");
  if (resolved === undefined) broken(`no ${quoted(path)} in the index`);
  return { mode: resolved.mode, sha: resolved.sha };
}

/** The file at `path`: the tree's under `ref`, the index's when `ref` is empty. */
function localFile(ref: string, path: string): string {
  const where = ref === "" ? "the index" : ref;
  const entry = requireFile(path, where, ref === "" ? indexEntry(path) : treeEntry(ref, path));
  return textOf(
    readBytes(["git", "cat-file", "blob", entry.sha]),
    `--fixture ${quoted(path)} at ${brief(where)}`,
    broken,
  );
}

function localFixtures(oldRef: string, newRef: string, fixtures: readonly string[]): FixtureFile[] {
  return fixtures.map((path) => ({
    path,
    oldText: localFile(oldRef, path),
    newText: localFile(newRef, path),
  }));
}

/** The commits of `base..head`, oldest first, with their parents: every message re-encoded to UTF-8 whatever the user's log encoding, and no signature line ahead of %H. */
function logOf(base: string, head: string): Commit[] {
  const log = read([
    "git",
    "-c",
    "i18n.logOutputEncoding=UTF-8",
    "log",
    "-z",
    "--reverse",
    "--no-color",
    "--no-show-signature",
    "--format=%H %P%n%B",
    `${base}..${head}`,
  ]);
  const commits: Commit[] = [];
  for (const record of log.split("\0")) {
    if (record === "") continue;
    const [header = "", ...message] = record.split("\n");
    const [sha = "", ...parents] = header.split(" ").filter((part) => part !== "");
    commits.push({ sha, message: message.join("\n"), parents });
  }
  return commits;
}

/** The stop for a history the log cannot have read whole: a shallow repository ends its history at a cut with exit 0, and a parent neither listed nor behind the base means the range is not what `base..head` says. */
function requireWholeHistory(base: string, commits: readonly Commit[]): void {
  if (read(["git", "rev-parse", "--is-shallow-repository"]).trim() === "true")
    broken(
      "the repository is shallow, so the range cannot be read whole",
      [],
      "unshallow it first",
    );
  const listed = new Set(commits.map((commit) => commit.sha));
  for (const commit of commits) {
    for (const parent of commit.parents) {
      if (listed.has(parent)) continue;
      if (run(["git", "merge-base", "--is-ancestor", parent, base]).status !== 0)
        broken(
          `${brief(parent)}, a parent of ${brief(commit.sha)}, is neither in the range nor behind ${brief(base)}`,
          ["the history is not whole"],
        );
    }
  }
}

function readRange(form: Extract<Form, { kind: "range" }>): Reading {
  const base = commitOf(form.base);
  const head = commitOf(form.head);
  const commits = logOf(base, head);
  requireWholeHistory(base, commits);

  const diffs = commitSources(
    commits,
    (commit) => patchOf(commit.sha),
    (commit) => localBlobs(commit.sha),
  );
  const files =
    form.fixtures.length === 0
      ? []
      : localFixtures(read(["git", "merge-base", base, head]).trim(), head, form.fixtures);
  return withFixtures(diffs, files);
}

function readStaged(form: Extract<Form, { kind: "staged" }>): Reading {
  const message =
    form.message === null ? null : readInput("--message", form.message, usage, broken);
  requireMerged();
  const index = addedLines(
    readPatch(["git", "-c", "core.quotePath=true", "diff", "--cached", ...PATCH_FLAGS]),
    "index",
    localBlobs(""),
  );
  const sources: Source[] = [
    { where: "index", lines: index.lines, wholes: index.wholes, content: true },
  ];
  if (message !== null) sources.push(textSource("message", message, true));

  return withFixtures(
    { sources, unread: index.unread.map((path) => ({ sha: "", path })) },
    localFixtures("HEAD", "", form.fixtures),
  );
}

function readForm(form: Form): Reading {
  switch (form.kind) {
    case "pr":
      return readPr(form);
    case "range":
      return readRange(form);
    case "staged":
      return readStaged(form);
  }
}

/**
 * The typed needle file's entries of the kinds read, and the sha256 of its bytes, so the closing
 * block names the file of record the verdict stands on. A file with no such entry asks no
 * question, and is a usage error, unless a replaced fixture is about to add its figures.
 */
function readNeedleFile(
  path: string,
  kinds: ReadonlySet<Kind>,
  fixtures: number,
): NeedlesRead & { entries: NeedleEntry[] } {
  const text = readInput("--needles", path, usage, broken);
  const parsed = parseEntries(text, true);
  if ("fault" in parsed) usage(`--needles ${quoted(path)} ${parsed.fault}`);
  if (parsed.entries.length === 0) usage(`--needles ${quoted(path)} holds no entry`);

  const entries = parsed.entries.filter((entry) => kinds.has(entry.kind));
  if (entries.length === 0 && fixtures === 0)
    usage(`--needles ${quoted(path)} holds no entry of the kinds read, ${[...kinds].join(", ")}`);
  return {
    entries,
    needles: entries.length,
    kinds,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
}

/** An entry as a pattern alternative: its value in NFC, as every text is read, escaped, and for an identifier kind bounded at each Latin edge past any combining mark, so a login is never met inside a longer word and a name meets both its spellings. */
function alternative(entry: NeedleEntry): string {
  const value = entry.value.normalize("NFC");
  const escaped = RegExp.escape(value);
  if (!IDENTIFIER_KINDS.has(entry.kind)) return escaped;
  const chars = [...value];
  const first = chars.find((char) => !MARK.test(char)) ?? "";
  const last = chars.findLast((char) => !MARK.test(char)) ?? "";
  const before = LATIN_WORD.test(first) ? BEFORE : "";
  const after = LATIN_WORD.test(last) ? AFTER : "";
  return `${before}${escaped}${after}`;
}

/**
 * Every entry's escaped alternative, under the Unicode case-insensitive flags (a lowercased line
 * and needle would fold a final sigma apart), each held to the pattern cap before any pattern is
 * built, so a needle too large for the engine is this usage error and never the engine's.
 */
function escapedOf(entries: readonly NeedleEntry[]): Escaped[] {
  return entries.map((entry, order) => {
    const escaped = alternative(entry);
    if (escaped.length > PATTERN_CHARS)
      usage(
        `a needle of ${escaped.length} characters escaped is past the pattern cap of ${PATTERN_CHARS}`,
      );
    return { entry, escaped, order };
  });
}

/** The items as batches of at most the cap's characters each, every pattern and every needle's own pattern built only now, after the cap held for every needle. */
function batchesOf(items: readonly Escaped[], flags: string): Batch[] {
  const groups: Escaped[][] = [];
  let batch: Escaped[] = [];
  let size = 0;
  for (const item of items) {
    if (batch.length > 0 && size + item.escaped.length > PATTERN_CHARS) {
      groups.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(item);
    size += item.escaped.length + 1;
  }
  if (batch.length > 0) groups.push(batch);
  return groups.map((group) => ({
    pattern: new RegExp(group.map((item) => item.escaped).join("|"), flags),
    needles: group.map((item) => ({
      ...item.entry,
      alone: new RegExp(item.escaped, flags),
      order: item.order,
    })),
  }));
}

/** The text some bytes make read as UTF-16 one way round from one alignment, replacement characters for what is not UTF-16. */
function asUtf16(bytes: Uint8Array, label: (typeof UTF16)[number], align: number): string {
  return new TextDecoder(label, { ignoreBOM: true }).decode(bytes.subarray(align));
}

/** The needles one UTF-16 reading of a whole meets, each tested on its own (an alternation would let `2026` consume `20261234`), each added to `met` under its byte order unless an earlier reading met it first. */
function meet(
  text: string,
  form: "UTF-16LE" | "UTF-16BE",
  needles: readonly Needle[],
  met: Map<Needle, "UTF-16LE" | "UTF-16BE">,
): void {
  for (const needle of needles) {
    if (!met.has(needle) && needle.alone.test(text)) met.set(needle, form);
  }
}

/** The needles of every batch whose pattern meets `text`, each tested on its own, added to `met` under `form` unless an earlier reading met it first. */
function meetBatches(
  text: string,
  form: "UTF-16LE" | "UTF-16BE",
  batches: readonly Batch[],
  met: Map<Needle, "UTF-16LE" | "UTF-16BE">,
): void {
  for (const batch of batches) if (batch.pattern.test(text)) meet(text, form, batch.needles, met);
}

/** The text with its percent-encoded runs decoded as UTF-8, a byte no UTF-8 holds becoming the replacement character, no letter, so a separator beside a stray byte is still read. */
function percentDecoded(text: string): string {
  return text.replace(PERCENT_RUN, (run) => {
    const hexes = run.match(/[0-9A-Fa-f]{2}/g) ?? [];
    return PERCENT_DECODER.decode(Uint8Array.from(hexes, (hex) => Number.parseInt(hex, 16)));
  });
}

/** The text with its source and JSON escapes decoded, an escape no rule names left as written. */
function escapeDecoded(text: string): string {
  return text.replace(ESCAPE, (whole, braced, four, hex, octal, letter) => {
    const point = braced ?? four ?? hex;
    if (point !== undefined) {
      const code = Number.parseInt(point, 16);
      return code > 0x10ffff ? whole : String.fromCodePoint(code);
    }
    if (octal !== undefined) return String.fromCharCode(Number.parseInt(octal, 8));
    return LETTER_ESCAPES[letter] ?? whole;
  });
}

/** A text as written and, when it holds percent-encoding or escapes, as decoded, each in NFC: a separator, a CJK letter, or an identifier spelled that way is read as the character it spells, and an encoded Latin letter is glue as a plain one is. */
function readings(text: string): string[] {
  const texts = [text];
  if (text.includes("%")) texts.push(percentDecoded(text));
  if (text.includes("\\")) texts.push(escapeDecoded(text));
  return [...new Set(texts.map((reading) => reading.normalize("NFC")))];
}

/** Needles in the file's order, whatever batch met them. */
function inFileOrder<T extends { readonly order: number }>(needles: T[]): T[] {
  return needles.sort((a, b) => a.order - b.order);
}

/**
 * The hits of one whole read as UTF-16: both byte orders from both alignments, the batched
 * patterns saying whether any needle is met at all and each needle then tested on its own, one
 * hit per needle met, at line 0 with the whole's label and the needle by kind and id, so
 * dismissing one coincidence never clears another. The order named is the first reading that
 * met the needle, a fact about the match and not about the bytes' own encoding: ASCII in one
 * order reads the same in the other, shifted.
 */
function wholeHits(source: Source, whole: Whole, matcher: Matcher): Hit[] {
  const met = new Map<Needle, "UTF-16LE" | "UTF-16BE">();
  for (const align of [0, 1]) {
    for (const label of UTF16) {
      if (whole.bytes.length <= align) continue;
      for (const text of readings(asUtf16(whole.bytes, label, align)))
        meetBatches(text, UTF16_FORM[label], matcher.batches, met);
    }
  }
  return inFileOrder([...met].map(([needle, form]) => ({ needle, form, order: needle.order }))).map(
    ({ needle, form }) => ({ where: source.where, n: 0, text: whole.label, needle, form }),
  );
}

/** A NUL byte in a line of a source read as text, a title, body, comment, or message: no text to grep (UTF-16 without a BOM reads as UTF-8 with a NUL between every character, and a needle never meets it), so a clean verdict would be a guess. */
function requireText(sources: readonly Source[]): void {
  for (const source of sources) {
    const line = source.lines.find((line) => line.text.includes("\0"));
    if (line !== undefined)
      broken(
        `${brief(source.where)}:${line.n} holds a NUL byte, so it is not UTF-8 text and was never read`,
      );
  }
}

/** Every needle with its own pattern, once, and the two matchers over them: every needle for content, the same less the provenance phrases for the PR-side text. */
function matchersOf(entries: readonly NeedleEntry[]): Matchers {
  const items = escapedOf(entries);
  const plain = batchesOf(
    items.filter((item) => item.entry.kind !== "provenance"),
    "iu",
  );
  const provenance = batchesOf(
    items.filter((item) => item.entry.kind === "provenance"),
    "iu",
  );
  return { all: { batches: [...plain, ...provenance] }, plain: { batches: plain } };
}

/**
 * Every line against every needle by its text, then every whole read as UTF-16: BOM-less UTF-16
 * reads as a binary file, or as UTF-8 text when no byte is a NUL, and only a reading of the whole
 * bytes in both byte orders meets a needle there, line splits and diff context being no guide.
 * Every piece of a line and every whole is its own hit, so a permitted coincidence on one never
 * hides another.
 */
function scan(sources: readonly Source[], entries: readonly NeedleEntry[]): Hit[] {
  const matchers = matchersOf(entries);
  const hits: Hit[] = [];
  for (const source of sources) {
    const matcher = source.content ? matchers.all : matchers.plain;
    for (const line of source.lines) {
      // Every reading of the line is searched; the hit still prints the line as it was.
      const texts = readings(line.text);
      const met = inFileOrder(
        matcher.batches
          .filter((batch) => texts.some((text) => batch.pattern.test(text)))
          .flatMap((batch) =>
            batch.needles.filter((needle) => texts.some((text) => needle.alone.test(text))),
          ),
      );
      if (met.length > 0) hits.push({ where: source.where, ...line, met, form: "UTF-8" });
    }
    for (const whole of source.wholes) hits.push(...wholeHits(source, whole, matcher));
  }
  return hits;
}

/** The sources by kind, in the order read: "1 title", "1 body", "4 commits", "4 diffs", ... */
function census(sources: readonly Source[]): string[] {
  const counts = new Map<string, number>();
  for (const source of sources) {
    const kind = source.where.split(" ")[0] ?? source.where;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, n]) => plural(n, kind));
}

/** The items after the lead, comma-separated, broken into lines of at most 96 columns, continued lines indented. */
function wrapped(lead: string, items: readonly string[]): string[] {
  const lines: string[] = [];
  let line = lead;
  for (const [i, item] of items.entries()) {
    const word = i === items.length - 1 ? ` ${item}` : ` ${item},`;
    if (line.length + word.length > 96) {
      lines.push(line);
      line = `  ${word.trimStart()}`;
    } else {
      line += word;
    }
  }
  lines.push(line);
  return lines;
}

/** A binary file not read, for the read by eye: `<sha>:<path>` at the commit that published it, the path alone in the index, quoted as git quotes it. */
function revision(file: Unread): string {
  return file.sha === "" ? quoted(file.path) : `${file.sha}:${quoted(file.path)}`;
}

/** The block a run ends on: ok with no hit, refused with hits, and under either what was read, so the reader knows what the verdict covers and which file of record it stands on. */
function verdict(
  reading: Reading,
  hits: readonly Hit[],
  needles: NeedlesRead,
  fixtures: number,
): string {
  const lines = reading.sources.reduce((sum, source) => sum + source.lines.length, 0);
  const read = `${plural(lines, "line")} from ${plural(reading.sources.length, "source")}`;
  const detail =
    reading.sources.length === 0 ? [read] : wrapped(`${read}:`, census(reading.sources));
  const figures =
    fixtures === 0 ? "" : `, ${reading.figures.length} from ${plural(fixtures, "old fixture")}`;
  detail.push(`${plural(needles.needles, "needle")}${figures}`);
  detail.push(`kinds read: ${KINDS.filter((kind) => needles.kinds.has(kind)).join(", ")}`);
  detail.push(`needle file sha256 ${needles.sha256}`);
  for (const path of reading.figureless) detail.push(`no figure in ${path}`);
  for (const file of reading.unread) detail.push(`binary file not read: ${revision(file)}`);
  if (hits.length === 0) return closing("ok", { fact: "no hits", detail });
  return closing("refused", {
    fact: plural(hits.length, "hit"),
    detail,
    next: "judge each hit by the page's dismissals",
  });
}

function prNumber(text: string): number {
  if (!/^[1-9][0-9]*$/.test(text)) usage(`--pr needs a pull request number, got ${quoted(text)}`);
  return Number(text);
}

function repoSlug(text: string | undefined): string | null {
  if (text === undefined) return null;
  if (!/^[^/\s]+\/[^/\s]+$/.test(text)) usage(`--repo needs <owner>/<repo>, got ${quoted(text)}`);
  return text;
}

function rangeEnds(text: string): { base: string; head: string } {
  const [base = "", head = "", ...rest] = text.split("...");
  if (rest.length > 0 || base === "" || head === "")
    usage(`--range needs <base>...<head>, got ${quoted(text)}`);
  return { base, head };
}

/** Paths from the repository root, as every form resolves them: git reads `:./x` from the working directory, the API from the root. One flag per replaced fixture, each once. */
function fixturePaths(texts: readonly string[] | undefined): readonly string[] {
  const paths = texts ?? [];
  for (const text of paths) {
    const segments = text.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === ".."))
      usage(`--fixture needs a path from the repository root, got ${quoted(text)}`);
  }
  if (new Set(paths).size !== paths.length) usage("--fixture names one path twice");
  return paths;
}

function parseForm(flags: Flags): Form {
  const given = FORMS.filter((flag) => flags[flag] !== undefined);
  const form = given[0];
  if (form === undefined) usage("one of --pr, --range, --staged is required");
  if (given.length > 1)
    usage(`one form at a time, got ${given.map((flag) => `--${flag}`).join(", ")}`);
  if (flags.repo !== undefined && form !== "pr") usage("--repo goes with --pr");
  if (flags.message !== undefined && form !== "staged") usage("--message goes with --staged");

  const fixtures = fixturePaths(flags.fixture);
  switch (form) {
    case "pr":
      return { kind: "pr", number: prNumber(flags.pr ?? ""), repo: repoSlug(flags.repo), fixtures };
    case "range":
      return { kind: "range", ...rangeEnds(flags.range ?? ""), fixtures };
    case "staged":
      return { kind: "staged", message: flags.message ?? null, fixtures };
  }
}

/** The kinds --kinds names, every kind when it is not given; a name that is no kind is a usage error, the seven being the needle-file page's. */
function kindsOf(text: string | undefined): ReadonlySet<Kind> {
  if (text === undefined) return new Set(KINDS);
  const kinds = new Set<Kind>();
  for (const name of text.split(",").map((part) => part.trim())) {
    if (!isKind(name)) usage(`--kinds names ${quoted(name)}, which is none of the seven kinds`);
    kinds.add(name);
  }
  return kinds;
}

function parseOptions(argv: readonly string[]): Options {
  // Help wins over whatever else is on the line, a bad flag included.
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    process.exit(EXIT_CLEAN);
  }

  const flags: Flags = readFlags(argv, FLAGS, ["fixture"], usage);
  const needles = flags.needles ?? process.env[NEEDLE_FILE];
  if (needles === undefined || needles === "")
    usage(`--needles is required when ${NEEDLE_FILE} is not set`);
  const kinds = kindsOf(flags.kinds);
  const form = parseForm(flags);
  if (form.fixtures.length > 0 && !kinds.has("figure"))
    usage("--fixture adds figures, so --kinds must include figure");
  return { form, needles, kinds };
}

/** A hit's needles as its line names them: kind and id, never the value, and the byte order for a whole met as UTF-16. */
function named(hit: Hit): string {
  if (hit.form !== "UTF-8") return `${hit.needle.kind} ${hit.needle.id} in ${hit.form} bytes`;
  return hit.met.map((needle) => `${needle.kind} ${needle.id}`).join(", ");
}

function main(argv: readonly string[]): number {
  const options = parseOptions(argv);
  const file = readNeedleFile(options.needles, options.kinds, options.form.fixtures.length);
  const reading = readForm(options.form);
  requireText(reading.sources);
  const figures = reading.figures.map((figure) => entryOf("figure", figure));
  const once = new Map([...file.entries, ...figures].map((entry) => [entryKey(entry), entry]));
  const needles = [...once.values()];
  if (needles.length === 0)
    usage(
      `--needles ${quoted(options.needles)} holds no entry of the kinds read, and the replaced fixture adds no figure`,
    );
  const hits = scan(reading.sources, needles);

  for (const hit of hits) {
    const at = hit.form === "UTF-8" && hit.at !== undefined ? `:${quoted(hit.at)}` : "";
    console.log(`${hit.where}${at}:${hit.n}: ${named(hit)}: ${shown(hit.text)}`);
  }
  const read = { ...file, needles: needles.length };
  console.log(verdict(reading, hits, read, options.form.fixtures.length));
  return hits.length === 0 ? EXIT_CLEAN : EXIT_HITS;
}

// An error nothing above named is still no answer: it must never leave with the hits code.
try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  broken("the run stopped on an error nothing above names", [reason(error)]);
}
