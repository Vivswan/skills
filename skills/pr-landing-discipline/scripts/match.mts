// The matcher of the PII grep: the typed needle file read, every needle as one pattern, an identifier
// or a phrase bounded at its Latin edges and a figure as typed, and the hits of what a form read, each line in its
// readings as written and as decoded, each whole in both UTF-16 byte orders. The stops it ends a run
// with are the command's own, passed in.

import { createHash } from "node:crypto";
import { type Kind, type NeedleEntry, parseEntries } from "./needle-entries.mts";
import { quoted, readInput, type Stop } from "./util.mts";

/** The byte orders every published file and text is read in as UTF-16, besides its own: a needle in BOM-less UTF-16, which no byte rule tells from a binary file or from UTF-8 text, is met there. */
const UTF16 = ["utf-16le", "utf-16be"] as const;

/** The form a hit names: the needle met in the line's own text, or in bytes read as UTF-16 one way round. */
const UTF16_FORM: Readonly<Record<(typeof UTF16)[number], "UTF-16LE" | "UTF-16BE">> = {
  "utf-16le": "UTF-16LE",
  "utf-16be": "UTF-16BE",
};

/** One pattern holds at most this many escaped characters: the engine caps a pattern near a megabyte, and a large old fixture can add that many figures. */
const PATTERN_CHARS = 64 * 1024;

/** A Latin letter or a digit at a needle's edge bounds it as a whole token; a CJK edge has no word boundary to hold it to. */
const LATIN_WORD = /^[\p{Script=Latin}\p{N}]$/u;

/** A combining mark belongs to the letter before it: no edge of its own, so a decomposed accent is read through to that letter. */
const MARK = /^\p{M}$/u;

/** An ANSI colour code: its ESC, the raw byte or gh's `^[`, parameters split by `;` or `:`, and the m that ends it; a source's spelling of ESC arrives here through the decoded reading. A bare `[m` is none. Case-exact. */
const ANSI_CODE = "(?-i:(?:\\x1b|\\^\\[)\\[[0-9;:]*m)";

/** Before a needle's Latin edge, the m ending an ANSI colour code is no glue. */
const ANSI_BEFORE = `(?<=${ANSI_CODE})`;

/** Before a needle's Latin edge: no Latin letter or digit, marks on it or not, where a CJK neighbour is no glue, unless the letter is the m ending an ANSI colour code. */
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

/** After a needle's Latin edge: no Latin letter or digit, and no combining mark, which would change the needle's last letter. */
const AFTER = "(?![\\p{Script=Latin}\\p{N}\\p{M}])";

/** A token's start: a line's start (a diff's `+` there too), whitespace, a double or single quote, a backtick, `(`, `[`, `=`, `:`, or `,`. */
const TOKEN_START = "(?:^\\+?|[\\s\"'`(\\[=:,])";

/** What precedes an `@` that opens an npm scope: a token's start, then an ANSI colour code or a `/` or neither, or a lock file's `node_modules/`; a URL path's `/` is no opener, so a profile URL `host/@<handle>/<page>` stays a hit. */
const SCOPE_OPEN = `(?:${TOKEN_START}(?:${ANSI_CODE})?\\/?|(?-i:node_modules\\/))`;

/** What follows a handle when it is an npm scope: a slash and a package name's first character, the ASCII set npm allows and no case-folded look-alike. */
const SCOPE_TAIL = "\\/(?-i:[A-Za-z0-9._~-])";

/** What follows a scope's package in a registry's tarball path, `@<handle>/<package>/-/<file>`: the one `/-/` npm puts there; it exempts an `@` after a URL path's slash only, never a `user@host` authority's. */
const REGISTRY_TAIL = "\\/[^/\\s]+\\/-\\/";

/** A coordinate's token start: a token's start, or `<`, an autolink's. */
const COORDINATE_START = `(?:${TOKEN_START}|<)`;

/** A repository URL up to its path: a scheme, an authority, and GitHub's API `repos/` or not (an enterprise `api/v3/` before it or not); `file://` is none, so a local path never reads as the coordinate. */
const REPO_URL =
  "(?-i:(?:git\\+)?(?:https?|ssh|git)):\\/\\/[^/\\s]+\\/(?:(?-i:api\\/v3\\/)?(?-i:repos)\\/)?";

/** A bare coordinate's opener, `<owner>/<repo>` as the whole token: a coordinate's token start, then an ANSI colour code or not. */
const COORDINATE_BARE = `${COORDINATE_START}(?:${ANSI_CODE})?`;

/** A hosted coordinate's opener, a URL's path may follow it: a coordinate's token start, then a bare host `github.com/`, `repos/`, or a repository URL; then an ANSI colour code or not. */
const COORDINATE_HOSTED = `${COORDINATE_START}(?:(?-i:(?:[A-Za-z0-9-]+\\.)+[A-Za-z]{2,})(?::[0-9]+)?\\/|(?-i:repos)\\/|${REPO_URL})(?:${ANSI_CODE})?`;

/** What follows the owner when it is `<owner>/<repo>`: the slash, the repository's name, `.git` or not, then no Latin letter, digit, mark, `_`, `-`, or `.` one of those follows; `owner/repo.` ends a sentence, `owner/repo-fork` is another repository. */
function coordinateTail(repo: string): string {
  const escaped = RegExp.escape(repo.normalize("NFC"));
  return `\\/${escaped}(?:(?-i:\\.git))?(?![\\p{Script=Latin}\\p{N}\\p{M}_-]|\\.(?=[\\p{Script=Latin}\\p{N}\\p{M}._-]))`;
}

/** Whether a handle is the repository's owner, under the Unicode case-insensitive reading every text gets. */
export function ownsCoordinate(entry: NeedleEntry, coordinate: Coordinate | null): boolean {
  if (entry.kind !== "handle" || coordinate === null) return false;
  const owner = RegExp.escape(coordinate.owner.normalize("NFC"));
  return new RegExp(`^${owner}$`, "iu").test(entry.value.normalize("NFC"));
}

/** The repository a run reads, whose own `owner/repo` coordinate is no hit on the owner's handle; a run that knows none exempts nothing. */
export interface Coordinate {
  readonly owner: string;
  readonly repo: string;
}

/** The needle file as a run read it: how many needles it took, the kinds it read, and the file's digest. */
export interface NeedlesRead {
  readonly needles: number;
  readonly kinds: ReadonlySet<Kind>;
  readonly sha256: string;
}

/** One line of a source as read: its number within that source's text, and the text. */
export interface Line {
  readonly n: number;
  readonly text: string;
  readonly at?: string;
}

/** The whole bytes of one published thing, read as UTF-16 besides its own reading: a file's post-image blob, text or binary, or a title, body, comment, message, or fixture, with the label a hit on it carries in place of a line. */
export interface Whole {
  readonly bytes: Uint8Array;
  readonly label: string;
}

/** One thing a change publishes. */
export interface Source {
  /** How a hit names it: title, body, commit <sha>, diff <sha>, review <id>, comment <id>, fixture <path>, index, message. */
  readonly where: string;

  /** Its lines, matched as text. */
  readonly lines: readonly Line[];

  /** Its wholes, read as UTF-16. */
  readonly wholes: readonly Whole[];

  /** Content (a diff, a fixture, the index) or a commit message, where a provenance phrase is the finding itself; false for the PR-side text that quotes the rule. */
  readonly content: boolean;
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

export type Hit = TextHit | WholeHit;

/**
 * The typed needle file's entries of the kinds read, and the sha256 of its bytes, so the closing
 * block names the file of record the verdict stands on. A file with no such entry asks no
 * question, and is a usage error, unless a replaced fixture is about to add its figures.
 */
export function readNeedleFile(
  path: string,
  kinds: ReadonlySet<Kind>,
  fixtures: number,
  usage: Stop,
  broken: Stop,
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

/**
 * An entry as a pattern alternative: its value in NFC, as every text is read, escaped, and for every
 * kind but a figure bounded at each Latin edge past any combining mark, so a login or a phrase is
 * never met inside a longer word (`regenerated with` holds no `Generated with`) and a name meets
 * both its spellings; a figure is met wherever its digits run. A handle met as an npm scope,
 * `@<handle>/<package>` where a scope opens, or after a URL path's slash in a registry's tarball
 * path, is a product's coordinate and no hit; after any other `@`, or bare, it is one. The
 * repository's owner met as its own `<owner>/<repo>`, the whole token after a token's start or a
 * URL's path after a host, is the repository's coordinate and no hit; anywhere else, another
 * repository's or a path's segment included, it is one.
 */
function alternative(entry: NeedleEntry, coordinate: Coordinate | null): string {
  const value = entry.value.normalize("NFC");
  const escaped = RegExp.escape(value);
  if (entry.kind === "figure") return escaped;
  const chars = [...value];
  const first = chars.find((char) => !MARK.test(char)) ?? "";
  const last = chars.findLast((char) => !MARK.test(char)) ?? "";
  const before = LATIN_WORD.test(first) ? BEFORE : "";
  const after = LATIN_WORD.test(last) ? AFTER : "";
  if (entry.kind === "handle") {
    const tail =
      coordinate !== null && ownsCoordinate(entry, coordinate)
        ? coordinateTail(coordinate.repo)
        : null;
    const plain =
      tail === null
        ? [`(?<!@)${before}${escaped}${after}`]
        : [
            `(?<!@)${before}${escaped}${after}(?!${tail})`,
            `(?<!@)(?<!${COORDINATE_HOSTED})(?<!${COORDINATE_BARE})${before}${escaped}${after}(?=${tail})`,
            `(?<=${COORDINATE_BARE})${before}${escaped}${after}(?=${tail}\\/)`,
          ];
    const arms = [
      ...plain,
      `(?<=@)${escaped}${after}(?!${SCOPE_TAIL})`,
      `(?<=@)(?<!\\/@)(?<!${SCOPE_OPEN}@)${escaped}${after}(?=${SCOPE_TAIL})`,
      `(?<=\\/@)(?<!${SCOPE_OPEN}@)${escaped}${after}(?=${SCOPE_TAIL})(?!${REGISTRY_TAIL})`,
    ];
    return `(?:${arms.join("|")})`;
  }
  return `${before}${escaped}${after}`;
}

/**
 * Every entry's escaped alternative, under the Unicode case-insensitive flags (a lowercased line
 * and needle would fold a final sigma apart), each held to the pattern cap before any pattern is
 * built, so a needle too large for the engine is this usage error and never the engine's.
 */
function escapedOf(
  entries: readonly NeedleEntry[],
  usage: Stop,
  coordinate: Coordinate | null,
): Escaped[] {
  return entries.map((entry, order) => {
    const escaped = alternative(entry, coordinate);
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

/** A text as written and, when it holds percent-encoding or escapes, as decoded, each in NFC: a separator, a CJK letter, or a needle spelled that way is read as the character it spells, and an encoded Latin letter is glue as a plain one is. */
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

/** Every needle with its own pattern, once, and the two matchers over them: every needle for content, the same less the provenance phrases for the PR-side text. */
function matchersOf(
  entries: readonly NeedleEntry[],
  usage: Stop,
  coordinate: Coordinate | null,
): Matchers {
  const items = escapedOf(entries, usage, coordinate);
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
 * hides another. The repository's own coordinate is no hit on its owner's handle, null when the run
 * knows no repository.
 */
export function scan(
  sources: readonly Source[],
  entries: readonly NeedleEntry[],
  usage: Stop,
  coordinate: Coordinate | null,
): Hit[] {
  const matchers = matchersOf(entries, usage, coordinate);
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
