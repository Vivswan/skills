#!/usr/bin/env bun
// The link audit of /writing-loop: where a page names a concept another page owns, or a source,
// and the link is missing, late, doubled, or in the wrong place. A hit is a place to look.
//   missing    a concept another page owns, named in the body with no body link to its owner on
//              the page (one link per owner page: concepts sharing an owner share the obligation)
//   late       the owner linked after an earlier mention of the concept; a source linked in a later
//              block than the concept's first naming
//   duplicate  a second body link to the same owner or the same URL on one page
//   heading    a link inside a heading
//   section    a heading naming a links, references, citations, sources, navigation, or
//              further-reading section
//   citation   an author-year citation whose own text carries no link
// The owner map is a Markdown table with columns named Concept, Aliases, and Owner; an owner is a page
// path (relative to the map) or a URL, and every term of the map is a trigger. A mention is text
// outside headings, code, and generated regions, the text of a link to another destination
// included, matched whole-word, case-insensitively except for an all-caps acronym, with a hyphen
// and a space interchangeable, and read whole across bold or italics. The map itself is never
// audited.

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
  rmSync,
  type Stats,
  statSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs as readArgv } from "node:util";
import type { FootnoteDefinition, Nodes, Root, RootContent } from "mdast";
import type { Position } from "unist";

// The bundle <name>.<fingerprint>.js prints <name>.mts, and a vendored copy prints its own name.
const SELF = basename(import.meta.path).replace(/\.[0-9a-f]{12}\.js$/, ".mts");

// The command form, as the help and every usage block print it.
const SYNOPSIS = `${SELF} --owners <map.md> [--root <dir>] <page.md | dir>...`;

// The usage block `--help` prints.
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  a directory names every .md under it, less hidden entries, node_modules, and the map",
  "  --owners <map.md>  the owner map: a table with Concept, Aliases, and Owner columns",
  "  --root <dir>       the root for page labels, owner paths, and leading-slash links (default: cwd)",
  "  --help, -h         as the first argument",
  "prints: ok: <n> pages clean",
  "        a hit per line as page:line: kind: fact, then refused: <n> hits",
  '        warning: "<concept>" in <map> has no term long enough to match, on stderr',
  "exits:  0  every page is clean",
  "        1  hits",
  "        2  usage, an unreadable page, or a map that names no owner",
].join("\n");

/** How a run ends, as the closing block prints it. */
interface Closing {
  /** The verdict word that opens the block. */
  readonly verdict: "ok" | "refused" | "broken" | "usage";

  /** The one fact after the verdict. */
  readonly fact: string;

  /** The reasons, one per line, indented under the fact. */
  readonly detail?: readonly string[];

  /** The one next step, on the block's last line. */
  readonly next?: string;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The parser's own words for a bad option, cut to the fact: its first line, without the positional-argument advice or the trailing period. */
function firstSentence(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const first = message.split("\n")[0] ?? "";
  return first
    .replace(/\. To specify a positional argument starting with a '-'.*$/, "")
    .replace(/\.$/, "");
}

/** The closing block: `<verdict>: <fact>`, the detail indented, `next:` last. */
function closingText({ verdict, fact, detail = [], next }: Closing): string {
  const lines = [`${verdict}: ${fact}`, ...detail.map((line) => `  ${line}`)];
  if (next !== undefined) lines.push(`next: ${next}`);
  return lines.join("\n");
}

/** A run that ends before the audit: the catch prints the message as it is and exits 2. */
class ClosedError extends Error {
  constructor(closing: Closing) {
    super(closingText(closing));
  }
}

/** A wrong invocation: the fact, any detail, the synopsis, and the way to the help. */
function usageError(fact: string, detail: readonly string[] = []): ClosedError {
  return new ClosedError({
    verdict: "usage",
    fact,
    detail: [...detail, SYNOPSIS],
    next: "rerun with --help",
  });
}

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

// The parser keeps source positions, which every hit's line comes from.
const { fromMarkdown } = await import("mdast-util-from-markdown");

// GFM in the tree, so tables, footnotes, and autolink literals are nodes rather than text.
const { gfmFromMarkdown } = await import("mdast-util-gfm");

// The text of a node, which visibleText reads without its HTML.
const { toString: plainText } = await import("mdast-util-to-string");

// GFM in the tokenizer, paired with the tree extension above.
const { gfm } = await import("micromark-extension-gfm");

// A walk over the tree, and the stop that ends it at the first owner map.
const { EXIT, visit } = await import("unist-util-visit");

// Any URL scheme: such a link names no file of the repository.
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// A web address, the form an owner outside the page set or a source takes, a protocol-relative one (`//host/path`) included.
const URL_OWNER = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;

// All caps and digits, two characters or more: matched in its own case, since `ppl` is a word and `PPL` a metric.
const ACRONYM = /^[A-Z][A-Z0-9]+$/;

// A term shorter than this matches nothing unless it is an acronym: `d` is a letter before it is a dimension.
const MIN_TERM = 3;

// A heading that opens the section no page may have, with or without a number (`8.`, `8.2`, `A.`, `IV)`) before the name or a colon after it.
const LINKS_SECTION =
  /^(?:(?:\d+(?:\.\d+)*[.)]?|[A-Z][.)]|[IVX]+[.)])\s+)?(links?|references?|citations?|sources?|navigation|bibliography|further[ -]reading|see[ -]also|read(ing)?[ -]more|related[ -](links|reading))\s*:?$/i;

// A month, full or abbreviated, which is a date when it stands alone after the bracket before a bare year, `(June 2021)`, and may be a surname anywhere else, `(May, 1976)`, `(Anderson and May 1991)`.
const MONTH =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

// One surname, or two joined by "and" or "&" across whitespace, a line wrap included.
const NAME = String.raw`[A-Z][A-Za-z'-]+(?:\s+(?:and|&)\s+[A-Z][A-Za-z'-]+)?`;

// A year of the 1900s or 2000s, with the letter a list of one author's works adds (2021a) and never a decade's "s".
const YEAR = String.raw`(?:19|20)\d{2}(?:(?!s\b)[a-z])?\b`;

// A year and nothing else, the text of a link that carries a citation's year: `(Smith et al., [2021](url))`.
const YEAR_ALONE = new RegExp(String.raw`^${YEAR}$`);

// What parts a name from its year inside parentheses: a comma, or whitespace unless one test says a month alone after the bracket opens a plain date that the bracket closes.
const SEP = String.raw`(?:,\s+|(?!(?<=\(\s*${MONTH})\s+(?:19|20)\d{2}\s*\))\s+)`;

// A citation: `Smith et al.` (year optional), `(Smith and Lee, 2019; Jones, 2022)`, `Smith (2021)`, or a `Jones, 2022` left in a group after a linked neighbour.
const CITATION = new RegExp(
  [
    String.raw`\b${NAME}\s+et\s+al\.(?:,?\s+\(?${YEAR}\)?)?`,
    String.raw`\((?:${NAME}(?:\s+et\s+al\.)?${SEP}${YEAR}(?:;\s+)?)+\)`,
    String.raw`\b${NAME}\s+\(${YEAR}\)`,
    String.raw`(?<=[(;]\s*)${NAME}${SEP}${YEAR}(?=[;)])`,
  ].join("|"),
  "g",
);

// A marker line as the renderer that splices regions reads it: up to three spaces in, the name, an optional hint on BEGIN.
const MARKER = /^ {0,3}<!-- (BEGIN|END) GENERATED: (\S+?)(?: \([^)\r\n]*\))? -->[ \t]*$/;

// An inline HTML line break, which renders as a line end; any other inline tag or comment renders as nothing.
const HTML_BREAK = /^<br\s*\/?>$/i;

// Stands in for a code span, an image, or an excluded link's text: no word character and no space, so the words around it neither fuse nor match across it.
const GAP = "\u0000";

/** A concept of the owner map, with the owner its first body mention should link. */
export interface Owner {
  /** The canonical name, the first column of the map. */
  readonly concept: string;

  /** The canonical name and every alias, as the page may spell the concept; empty when none is long enough to match. */
  readonly terms: readonly string[];

  /** An absolute page path, or a normalized URL for an owner outside the page set. */
  readonly target: string;
}

/** The six readings, as the CLI prints them. */
export type HitKind = "missing" | "late" | "duplicate" | "heading" | "section" | "citation";

/** One place to look, as the CLI prints it: `file:line: kind: detail`. */
export interface Hit {
  /** The page's path under the root, as the CLI prints it. */
  readonly file: string;

  /** One-based line of the mention, link, heading, or citation. */
  readonly line: number;

  /** Which reading fired, as the CLI prints it between the line and the detail. */
  readonly kind: HitKind;

  /** What to look at, without the location; the CLI prints it after `file:line: kind: `. */
  readonly detail: string;
}

interface Link {
  /** The link's own words: its text nodes, with a GAP where an image or a code span sat, never their text; empty in a heading, where nothing reads it. */
  text: string;

  /** The destination as written. */
  readonly url: string;

  /** One-based line the link starts on. */
  readonly line: number;

  /** Whether the link sits in a heading, where no link belongs. */
  readonly inHeading: boolean;

  /** The link's place in reading order. */
  readonly seq: number;

  /** The block the link sits in, or -1 in a heading. */
  readonly block: number;
}

interface Part {
  /** A text node's words, a line break, or a GAP. */
  readonly text: string;

  /** One-based line the node starts on. */
  readonly line: number;

  /** The node's place in reading order. */
  readonly seq: number;

  /** The index of the link whose text this is, or undefined outside any link. */
  readonly link?: number;
}

interface Run {
  /** The block's index in reading order. */
  readonly block: number;

  /** The block's text in pieces, so a mention split by bold or italics still reads whole. */
  readonly parts: Part[];
}

interface Scan {
  /** The blocks that carry text, in reading order. */
  readonly runs: Run[];

  /** Every link, in reading order. */
  readonly links: Link[];

  /** Every heading's words and line. */
  readonly headings: { readonly text: string; readonly line: number }[];
}

interface Page {
  /** The label the CLI prints: the path under the root. */
  readonly file: string;

  /** The absolute, canonical path, which an owner path is compared against. */
  readonly path: string;

  /** What the page renders, in reading order. */
  readonly scan: Scan;
}

/** Where a term is found on a page. */
interface Named {
  /** The term as the map spells it. */
  readonly term: string;

  /** One-based line of the match. */
  readonly line: number;

  /** The place in reading order of the node holding the match. */
  readonly seq: number;

  /** The block holding the match. */
  readonly block: number;
}

/** A link with its destination resolved, comparable to an owner's target. */
type Targeted = readonly [Link, string];

interface WalkState {
  /** Inside a heading: text is not a mention and a link is misplaced. */
  readonly inHeading: boolean;

  /** The index of the enclosing link, or null outside any. */
  readonly inLink: number | null;
}

interface WalkContext {
  /** The page's link definitions, for reference-style links. */
  readonly definitions: ReadonlyMap<string, string>;

  /** The next reading-order number; a text node and a link each take one, so "earlier" is a comparison. */
  seq: number;

  /** The block whose text is being read, or null between blocks. */
  run: Run | null;

  /** The last line a positioned node started on, for a node without a position. */
  line: number;

  /** The column count of the table being read, or null outside one: a row's cells past it render nothing. */
  columns: number | null;

  /** The footnotes the body refers to, in the order of their first references: the order the renderer lists them in at the foot. */
  readonly footnotes: string[];
}

interface Columns {
  /** The Concept column's index. */
  readonly concept: number;

  /** The Aliases column's index, or -1. */
  readonly aliases: number;

  /** The Owner column's index. */
  readonly owner: number;
}

interface CliOptions {
  /** The repository root that labels, owner paths, and a leading-slash link resolve against. */
  readonly root: string;

  /** The owner map's canonical path. */
  readonly owners: string;

  /** The pages to audit, as named on the command line, a directory expanded to its pages. */
  readonly pages: readonly string[];
}

/** The page with front matter blanked, line for line, so line numbers still match the file. */
function blankFrontMatter(text: string): string[] {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const out = [...lines];
  // Only a closed block is front matter; a lone --- is a thematic break and the page is prose.
  if (lines[0] === "---") {
    const close = lines.indexOf("---", 1);
    if (close !== -1) for (let i = 0; i <= close; i++) out[i] = "";
  }
  return out;
}

function parse(text: string): Root {
  return fromMarkdown(blankFrontMatter(text).join("\n"), {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
}

/** The region name a top-level HTML block opens or closes; a comment that only begins like a marker is not one. */
function markerName(node: RootContent, kind: "BEGIN" | "END"): string | undefined {
  const marker = node.type === "html" ? MARKER.exec(node.value) : null;
  return marker?.[1] === kind ? marker[2] : undefined;
}

/** `blocks` without each BEGIN region through the END marker of the same name. A BEGIN with no matching END, or a stray END, hides nothing. */
function withoutGenerated(blocks: readonly RootContent[]): RootContent[] {
  const kept: RootContent[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i] as RootContent;
    const name = markerName(block, "BEGIN");
    const close =
      name === undefined ? -1 : blocks.findIndex((n, j) => j > i && markerName(n, "END") === name);
    if (close === -1) kept.push(block);
    else i = close;
  }
  return kept;
}

/** The line a node starts on, or undefined for one GFM's autolink transform made without a position, which the caller places on the last line seen. */
function startLine(node: Nodes): number | undefined {
  const position: Position | undefined = node.position;
  return position?.start.line;
}

/** The words a node renders, with inline HTML (a comment, a tag) left out as the renderer leaves it out. */
function visibleText(node: Nodes): string {
  return plainText(node, { includeHtml: false });
}

/** A definition resolves references anywhere on the page, a generated region included. The first of a name wins, as it renders. */
function definitionsOf(tree: Root): Map<string, string> {
  const definitions = new Map<string, string>();
  visit(tree, "definition", (node) => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
  });
  return definitions;
}

/** The destination a link or a resolved reference renders; undefined for any other node or an unresolved reference. */
function linkUrl(node: RootContent, definitions: ReadonlyMap<string, string>): string | undefined {
  if (node.type === "link") return node.url;
  if (node.type === "linkReference") return definitions.get(node.identifier);
  return undefined;
}

/** The line the node after this one sits on when it has no position of its own: past a hard break, past the line breaks of unpositioned text, and past a positioned leaf's last line. */
function nextLine(node: RootContent, line: number, unpositioned: boolean): number {
  if (node.type === "break") return line + 1;
  if (unpositioned)
    return node.type === "text" ? line + (node.value.match(/\n/g)?.length ?? 0) : line;
  if ("children" in node) return line;
  return node.position?.end.line ?? line;
}

/** The children the renderer shows: a table's rows read only as many cells as its header has columns. */
function childrenRead(
  node: RootContent & { children: RootContent[] },
  ctx: WalkContext,
): RootContent[] {
  if (node.type === "table") ctx.columns = node.children[0]?.children.length ?? null;
  if (node.type === "tableRow" && ctx.columns !== null) return node.children.slice(0, ctx.columns);
  return node.children;
}

/** The run a node joins: the open block's, or a block of its own for text outside any. */
function runFor(scan: Scan, ctx: WalkContext): Run {
  if (ctx.run !== null) return ctx.run;
  const run: Run = { block: scan.runs.length, parts: [] };
  scan.runs.push(run);
  ctx.run = run;
  return run;
}

/** Records a link's entry in reading order and returns its index. */
function noteLink(
  scan: Scan,
  state: WalkState,
  ctx: WalkContext,
  url: string,
  line: number,
): number {
  const block = state.inHeading ? -1 : runFor(scan, ctx).block;
  // The words are gathered from the link's own parts once the walk is done.
  scan.links.push({
    text: "",
    url,
    line,
    inHeading: state.inHeading,
    seq: ctx.seq++,
    block,
  });
  return scan.links.length - 1;
}

/** A piece of a block's text: the node's words, a line end for a hard break or a `<br>`, nothing for another inline tag, or a GAP for code and images, inline or by reference. */
function partText(node: RootContent): string | undefined {
  if (node.type === "text") return node.value;
  if (node.type === "break") return "\n";
  if (node.type === "html") return HTML_BREAK.test(node.value.trim()) ? "\n" : "";
  if (node.type === "inlineCode" || node.type === "image" || node.type === "imageReference") {
    return GAP;
  }
  return undefined;
}

/** Records what one node contributes to the scan, and returns the state its children are read in, or null when they are not read. */
function noteNode(
  scan: Scan,
  node: RootContent,
  state: WalkState,
  ctx: WalkContext,
): WalkState | null {
  // A footnote's definition is read at the foot of the page, by scanPage, wherever it sits.
  if (node.type === "code" || node.type === "footnoteDefinition") return null;

  const positioned = startLine(node);
  const line = positioned ?? ctx.line;
  ctx.line = nextLine(node, line, positioned === undefined);
  const text = partText(node);
  if (text !== undefined) {
    if (!state.inHeading) {
      const part: Part = { text, line, seq: ctx.seq++ };
      runFor(scan, ctx).parts.push(state.inLink === null ? part : { ...part, link: state.inLink });
    }
    return null;
  }

  if (node.type === "heading") scan.headings.push({ text: visibleText(node), line });
  if (node.type === "footnoteReference" && !ctx.footnotes.includes(node.identifier)) {
    ctx.footnotes.push(node.identifier);
  }
  if (node.type === "paragraph" || node.type === "tableCell") {
    const run: Run = { block: scan.runs.length, parts: [] };
    scan.runs.push(run);
    ctx.run = run;
  }

  const url = linkUrl(node, ctx.definitions);
  const inLink = url === undefined ? state.inLink : noteLink(scan, state, ctx, url, line);
  return { inHeading: state.inHeading || node.type === "heading", inLink };
}

/** The page's runs, links, and headings in reading order, each numbered so "earlier" is a comparison. */
export function scanPage(text: string): Scan {
  const tree = parse(text);
  const scan: Scan = { runs: [], links: [], headings: [] };
  const ctx: WalkContext = {
    definitions: definitionsOf(tree),
    seq: 0,
    run: null,
    line: 1,
    columns: null,
    footnotes: [],
  };
  const walk = (nodes: readonly RootContent[], state: WalkState) => {
    for (const node of nodes) {
      const open = ctx.run;
      const inner = noteNode(scan, node, state, ctx);
      if (inner !== null && "children" in node) {
        walk(childrenRead(node, ctx), inner);
        // A container's children may end before it does (a link's destination on its own line); the next node sits after it.
        if (node.position !== undefined) ctx.line = node.position.end.line;
      }
      ctx.run = open;
    }
  };
  // Only a top-level pair is a region, as the renderer splices it; one under > or in a list is quoted text.
  // A footnote's definition renders at the foot of the page, in the order of the first references; the first
  // definition of a name is the one shown, wherever it sits, and one nothing refers to renders nowhere.
  const blocks = withoutGenerated(tree.children);
  const notes = new Map<string, FootnoteDefinition>();
  for (const block of blocks) {
    visit(block, "footnoteDefinition", (node) => {
      if (!notes.has(node.identifier)) notes.set(node.identifier, node);
    });
  }
  walk(blocks, { inHeading: false, inLink: null });
  for (const identifier of ctx.footnotes) {
    const note = notes.get(identifier);
    if (note !== undefined) walk(note.children, { inHeading: false, inLink: null });
  }
  // A body link's words are its own text nodes, GAPs kept, so a code span inside it still parts the words around it.
  const words = new Map<number, string[]>();
  for (const run of scan.runs) {
    for (const part of run.parts) {
      if (part.link === undefined) continue;
      const own = words.get(part.link);
      if (own === undefined) words.set(part.link, [part.text]);
      else own.push(part.text);
    }
  }
  for (const [index, link] of scan.links.entries()) link.text = (words.get(index) ?? []).join("");
  return scan;
}

/** Whole-word, a hyphen and a space interchangeable, exact case for an acronym and any case otherwise. */
export function termPattern(term: string): RegExp {
  const body = term
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => RegExp.escape(part))
    .join("[\\s-]+");
  return new RegExp(`(?<![\\w-])${body}(?![\\w-])`, ACRONYM.test(term) ? "g" : "gi");
}

/** The file a link addresses: no fragment, no query, percent-escapes decoded when they are valid. */
function linkPath(href: string): string {
  const bare = href.split("#")[0]?.split("?")[0] ?? "";
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

function normalizeUrl(url: string): string {
  return url.split("#")[0]?.replace(/\/+$/, "") ?? url;
}

/** ENOENT and ENOTDIR: nothing is at the path. */
function isAbsence(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The canonical absolute path, links followed, so two names for one file compare equal. A path with nothing at it stays as resolved. */
function realpath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    if (isAbsence(error)) return absolute;
    throw error;
  }
}

/** The stat of a flag's path, or undefined when nothing is at it: ENOENT, or ENOTDIR for a path through a file. A page keeps the runtime's ENOTDIR, so `kv.md/` is never read as `kv.md`. */
function statOrAbsent(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch (error) {
    if (isAbsence(error)) return undefined;
    throw error;
  }
}

/** An owner cell's destination, comparable to a body link's: a URL normalized, a page path resolved from the map's directory, then from the root, a leading slash naming the root itself. */
function resolveOwner(target: string, mapDir: string, root: string): string {
  if (URL_OWNER.test(target)) return normalizeUrl(target);
  const path = linkPath(target);
  if (path.startsWith("/")) return realpath(resolve(root, path.replace(/^\/+/, "")));
  const fromMap = resolve(mapDir, path);
  if (statSync(fromMap, { throwIfNoEntry: false }) !== undefined) return realpath(fromMap);
  return realpath(resolve(root, path));
}

/** The column index whose header matches, or -1. */
function column(headers: readonly string[], pattern: RegExp): number {
  return headers.findIndex((header) => pattern.test(header.trim()));
}

/** The owner a cell names: the first link's destination when the cell links, a reference resolved through the map's definitions, else its text. */
function cellTarget(cell: Nodes, definitions: ReadonlyMap<string, string>): string {
  let href: string | undefined;
  visit(cell, (node) => {
    if (href === undefined && (node.type === "link" || node.type === "linkReference")) {
      href = linkUrl(node, definitions);
    }
  });
  return (href ?? visibleText(cell)).trim();
}

/** A cell of nothing, or of dashes alone (`-`, `---`), as a table writes "none". */
function blankCell(text: string): boolean {
  return !/[^\s-]/.test(text);
}

/** The canonical name and the aliases a page may spell it by: no blank term, none under MIN_TERM characters unless an acronym. */
function rowTerms(name: string, aliasText: string): string[] {
  return [name, ...aliasText.split(",")]
    .map((term) => term.trim())
    .filter((term) => !blankCell(term))
    .filter((term) => term.length >= MIN_TERM || ACRONYM.test(term));
}

/** One row of the map as an owner, or undefined for a row whose name or owner cell is blank. */
function rowOwner(
  cells: readonly Nodes[],
  columns: Columns,
  definitions: ReadonlyMap<string, string>,
  mapDir: string,
  root: string,
): Owner | undefined {
  const nameCell = cells[columns.concept];
  const ownerCell = cells[columns.owner];
  if (nameCell === undefined || ownerCell === undefined) return undefined;

  const name = visibleText(nameCell).trim();
  const target = cellTarget(ownerCell, definitions);
  if (blankCell(name) || blankCell(target)) return undefined;

  const aliasCell = cells[columns.aliases];
  const aliasText = aliasCell === undefined ? "" : visibleText(aliasCell);
  return {
    concept: name,
    terms: rowTerms(name, aliasText),
    target: resolveOwner(target, mapDir, root),
  };
}

/**
 * The owner map's rows, from the first table with a Concept and an Owner column. An owner path
 * resolves from the map's directory, then from the root; a row with no owner is not a trigger.
 */
export function readOwners(text: string, mapDir: string, root: string): Owner[] {
  const owners: Owner[] = [];
  const tree = parse(text);
  const definitions = definitionsOf(tree);
  visit(tree, "table", (table) => {
    const [header, ...rows] = table.children;
    if (header === undefined) return;

    const headers = header.children.map((cell) => visibleText(cell));
    const columns: Columns = {
      concept: column(headers, /^concepts?$/i),
      aliases: column(headers, /^(aliases?|also called|other names?)$/i),
      owner: column(headers, /^owners?(?: pages?)?$/i),
    };
    if (columns.concept === -1 || columns.owner === -1) return;

    for (const row of rows) {
      const owner = rowOwner(row.children, columns, definitions, mapDir, root);
      if (owner !== undefined) owners.push(owner);
    }
    return EXIT;
  });
  return owners;
}

/** What a link points at, comparable to an owner's target: a canonical path for a page link (a leading slash is the root), a normalized URL otherwise; "" for an anchor alone. */
function linkTarget(link: Link, pageDir: string, root: string): string {
  if (URL_OWNER.test(link.url)) return normalizeUrl(link.url);
  if (SCHEME.test(link.url)) return "";
  const path = linkPath(link.url);
  if (path === "") return "";
  // Every leading slash goes, so a percent-escaped second slash (`/%2Fetc`) stays under the root.
  return realpath(
    path.startsWith("/") ? resolve(root, path.replace(/^\/+/, "")) : resolve(pageDir, path),
  );
}

/** The run's parts with the text of the excluded links replaced by a GAP each. */
function without(run: Run, excluded: ReadonlySet<number>): Part[] {
  return run.parts.map((part) =>
    part.link !== undefined && excluded.has(part.link) ? { ...part, text: GAP } : part,
  );
}

function joined(parts: readonly Part[]): string {
  return parts.map((part) => part.text).join("");
}

/** The part of the joined text that holds a character offset, its place in `parts`, and the offset it starts at; undefined past the end. */
function partAt(
  parts: readonly Part[],
  index: number,
): { part: Part; at: number; start: number } | undefined {
  let start = 0;
  for (const [at, part] of parts.entries()) {
    if (index < start + part.text.length) return { part, at, start };
    start += part.text.length;
  }
  return undefined;
}

/** The link whose text is a year alone at a character offset of the joined text, with the offset after its last part; undefined for anything else there. */
function yearLinkAt(
  page: Page,
  parts: readonly Part[],
  offset: number,
): { link: number; end: number } | undefined {
  const found = partAt(parts, offset);
  const link = found?.part.link;
  if (found === undefined || link === undefined) return undefined;
  if (!YEAR_ALONE.test(page.scan.links[link]?.text ?? "")) return undefined;
  // The link may span several parts when markup splits its text.
  let end = found.start;
  for (const part of parts.slice(found.at)) {
    if (part.link !== link) break;
    end += part.text.length;
  }
  return { link, end };
}

/** Whether a citation with no year of its own, `Smith et al.`, is followed by a link that is its year: `(Smith et al., [2021](url))`. */
function yearLinked(
  page: Page,
  parts: readonly Part[],
  text: string,
  match: RegExpExecArray,
): boolean {
  if (/\d{4}/.test(match[0])) return false;
  const after = match.index + match[0].length;
  const lead = /^,?\s*\(?/.exec(text.slice(after))?.[0] ?? "";
  const year = yearLinkAt(page, parts, after + lead.length);
  if (year === undefined) return false;
  const rest = text.slice(year.end);
  const before = text.slice(0, match.index);
  const linkAfter = (skip: string | undefined) =>
    skip === undefined ? undefined : yearLinkAt(page, parts, year.end + skip.length);

  // A bracket the lead opened closes, continues, or takes a locator after the year, `([2021](url), p. 4)`, or
  // after a second linked year, `([2021](a) and [2022](b))`; never a note, `([2021](url) data only)`.
  if (lead.endsWith("(")) {
    const second = linkAfter(/^\s+(?:and|&)\s+/.exec(rest)?.[0]);
    return /^\s*[;,)]/.test(second === undefined ? rest : text.slice(second.end));
  }

  // A comma then another year link is a list of years, not a locator: `[2021](a), [2022](b) were hot`.
  const comma = /^\s*,\s*/.exec(rest)?.[0];
  const listed = linkAfter(comma) !== undefined;

  // After a comma, the group closes or continues. Right after the bracket a comma is a locator or a second year;
  // deeper inside an open bracket, `(see Smith et al., [2021](url), p. 4)`, only when no list follows.
  if (lead.startsWith(",")) {
    if (/^\s*[;)]/.test(rest)) return true;
    if (comma === undefined) return false;
    return /\(\s*$/.test(before) || (/\([^()]*$/.test(before) && !listed);
  }

  // Bare, sentence punctuation or the end follows; a comma counts unless it starts a list.
  if (comma !== undefined) return !listed;
  return /^\s*(?:[.;:?!)\]]|$)/.test(rest);
}

/** The line a character offset of the joined text falls on, and the reading-order place of the part holding it. */
function locate(parts: readonly Part[], index: number): { line: number; seq: number } {
  const found = partAt(parts, index);
  if (found === undefined) {
    const last = parts[parts.length - 1] as Part;
    return { line: last.line, seq: last.seq };
  }
  const newlines = found.part.text.slice(0, index - found.start).match(/\n/g)?.length ?? 0;
  return { line: found.part.line + newlines, seq: found.part.seq };
}

/** The term whose match starts earliest in `text`, or undefined. */
function earliestTerm(
  text: string,
  terms: readonly string[],
): { term: string; index: number } | undefined {
  let best: { term: string; index: number } | undefined;
  for (const term of terms) {
    const match = termPattern(term).exec(text);
    if (match !== null && (best === undefined || match.index < best.index)) {
      best = { term, index: match.index };
    }
  }
  return best;
}

/** The earliest mention of any of the terms in reading order, the text of the excluded links not counting. */
function firstMention(
  runs: readonly Run[],
  terms: readonly string[],
  excluded: ReadonlySet<number>,
): Named | undefined {
  for (const run of runs) {
    const parts = without(run, excluded);
    const best = earliestTerm(joined(parts), terms);
    if (best === undefined) continue;
    return { term: best.term, ...locate(parts, best.index), block: run.block };
  }
  return undefined;
}

function label(target: string, root: string): string {
  return URL_OWNER.test(target) ? target : relative(root, target) || target;
}

/** How a hit says what was named: the canonical name is the concept, said once, and an alias says which concept it names. */
function naming(term: string, concept: string): string {
  return term === concept ? `"${term}" is named` : `"${term}" names ${concept}`;
}

/** The missing or late hit for an owner page's first mention outside its own links (a mention inside another link's text counts), or undefined when a body link to the owner comes first. */
function ownerHit(
  page: Page,
  concept: string,
  target: string,
  mention: Named,
  ownerLinks: readonly Link[],
  root: string,
): Hit | undefined {
  const first = ownerLinks[0];
  const owner = label(target, root);
  const named = naming(mention.term, concept);
  if (first === undefined) {
    return {
      file: page.file,
      line: mention.line,
      kind: "missing",
      detail: `${named} with no link on the page to its owner ${owner}`,
    };
  }
  if (mention.seq < first.seq) {
    return {
      file: page.file,
      line: mention.line,
      kind: "late",
      detail: `${named} before its owner ${owner} is linked at line ${first.line}`,
    };
  }
  return undefined;
}

/** Every source link whose text names the concept, placed in a later block than the concept's first naming: each is late. One beside it is not. */
function lateSourceHits(
  page: Page,
  owner: Owner,
  named: Named,
  targets: readonly Targeted[],
): Hit[] {
  const hits: Hit[] = [];
  for (const [link, target] of targets) {
    if (target === owner.target || !URL_OWNER.test(target)) continue;
    if (link.inHeading || link.block === named.block || named.seq >= link.seq) continue;
    if (!owner.terms.some((term) => termPattern(term).test(link.text))) continue;
    hits.push({
      file: page.file,
      line: named.line,
      kind: "late",
      detail: `${naming(named.term, owner.concept)} before its source is linked at line ${link.line}, ${target}`,
    });
  }
  return hits;
}

/** The owners grouped by destination: one link per owner page, so concepts sharing an owner share the obligation. */
function byTarget(owners: readonly Owner[]): Map<string, Owner[]> {
  const groups = new Map<string, Owner[]>();
  for (const owner of owners) {
    if (owner.terms.length === 0) continue;
    const group = groups.get(owner.target);
    if (group === undefined) groups.set(owner.target, [owner]);
    else group.push(owner);
  }
  return groups;
}

/** The hits for one owner page: its shared missing-or-late reading, then each concept's source reading. */
function targetHits(
  page: Page,
  target: string,
  group: readonly Owner[],
  targets: readonly Targeted[],
  root: string,
): Hit[] {
  const hits: Hit[] = [];
  // A heading never carries the owner link, so one there satisfies nothing.
  const ownerLinks = targets
    .filter(([link, t]) => t === target && !link.inHeading)
    .map(([link]) => link);
  const excluded = new Set(ownerLinks.map((link) => targets.findIndex(([l]) => l === link)));
  const terms = group.flatMap((owner) => owner.terms);
  const mention = firstMention(page.scan.runs, terms, excluded);

  // The owner page needs no link to itself; its sources are read like any page's.
  if (target !== page.path && mention !== undefined) {
    const concept =
      group.find((owner) => owner.terms.includes(mention.term))?.concept ?? mention.term;
    const hit = ownerHit(page, concept, target, mention, ownerLinks, root);
    if (hit !== undefined) hits.push(hit);
  }

  for (const owner of group) {
    const named = firstMention(page.scan.runs, owner.terms, new Set());
    if (named !== undefined) hits.push(...lateSourceHits(page, owner, named, targets));
  }
  return hits;
}

function conceptHits(
  page: Page,
  owners: readonly Owner[],
  targets: readonly Targeted[],
  root: string,
): Hit[] {
  const hits: Hit[] = [];
  for (const [target, group] of byTarget(owners)) {
    hits.push(...targetHits(page, target, group, targets, root));
  }
  return hits;
}

/** A link in a heading, and a second body link to one destination. */
function placementHits(page: Page, targets: readonly Targeted[], root: string): Hit[] {
  const hits: Hit[] = [];
  const seen = new Map<string, number>();
  for (const [link, target] of targets) {
    if (link.inHeading) {
      hits.push({
        file: page.file,
        line: link.line,
        kind: "heading",
        detail: "a link in a heading",
      });
      continue;
    }
    if (target === "") continue;

    const first = seen.get(target);
    if (first === undefined) {
      seen.set(target, link.line);
      continue;
    }
    hits.push({
      file: page.file,
      line: link.line,
      kind: "duplicate",
      detail: `a second link to ${label(target, root)}, after the first at line ${first}`,
    });
  }
  return hits;
}

function sectionHits(page: Page): Hit[] {
  return page.scan.headings
    .filter((heading) => LINKS_SECTION.test(heading.text.trim()))
    .map((heading) => ({
      file: page.file,
      line: heading.line,
      kind: "section" as const,
      detail: `a "${heading.text.trim()}" section`,
    }));
}

/** Every author-year citation whose own text carries no link, each at its line. A parenthesis the match did not open is not printed. */
function citationHits(page: Page): Hit[] {
  const hits: Hit[] = [];
  const everyLink = new Set(page.scan.links.map((_, index) => index));
  for (const run of page.scan.runs) {
    const parts = without(run, everyLink);
    const text = joined(parts);
    for (const match of text.matchAll(CITATION)) {
      if (yearLinked(page, parts, text, match)) continue;
      // One line per hit: a wrap inside the citation prints as a space.
      const found = match[0].replace(/\s+/g, " ");
      const shown = found.endsWith(")") && !found.includes("(") ? found.slice(0, -1) : found;
      hits.push({
        file: page.file,
        line: locate(parts, match.index).line,
        kind: "citation",
        detail: `"${shown}" has no link of its own`,
      });
    }
  }
  return hits;
}

/** Every hit over the pages, in page order and then by line. */
export function audit(pages: readonly Page[], owners: readonly Owner[], root: string): Hit[] {
  return pages.flatMap((page) => {
    const pageDir = dirname(page.path);
    const targets: Targeted[] = page.scan.links.map((link) => [
      link,
      linkTarget(link, pageDir, root),
    ]);
    return [
      ...conceptHits(page, owners, targets, root),
      ...placementHits(page, targets, root),
      ...sectionHits(page),
      ...citationHits(page),
    ].sort((a, b) => a.line - b.line);
  });
}

function realDirectory(flag: string, path: string): string {
  const directory = realpath(path);
  if (!statOrAbsent(directory)?.isDirectory()) {
    throw usageError(`${flag} ${directory} is not a directory`);
  }
  return directory;
}

function realFile(flag: string, path: string): string {
  const file = realpath(path);
  if (!statOrAbsent(file)?.isFile()) {
    throw usageError(`${flag} ${file} is not a readable file`);
  }
  return file;
}

/** A page as named, or every `.md` file under a directory in path order, less hidden entries (a dot name at any level) and node_modules. */
function namedPages(positional: string): string[] {
  if (!statSync(positional, { throwIfNoEntry: false })?.isDirectory()) return [positional];
  return readdirSync(positional, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".md"))
    .filter(
      (entry) => !entry.split(sep).some((part) => part.startsWith(".") || part === "node_modules"),
    )
    .sort()
    .map((entry) => join(positional, entry))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true);
}

/** The command line as options: `--owners` and at least one page beyond it are required and named from the working directory, a directory naming every page under it, and `--root` defaults to it. */
export function parseArgs(argv: readonly string[]): CliOptions {
  const read = () =>
    readArgv({
      args: [...argv],
      options: { owners: { type: "string" }, root: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
  let parsed: ReturnType<typeof read>;
  try {
    parsed = read();
  } catch (error) {
    throw usageError(firstSentence(error));
  }
  const { values, positionals } = parsed;
  if (values.owners === undefined) throw usageError("--owners is required");
  if (positionals.length === 0) throw usageError("a page is required");

  const root =
    values.root === undefined ? realpath(process.cwd()) : realDirectory("--root", values.root);
  // The map and the pages are named from the working directory, as a shell expands them; --root governs labels and owner paths.
  const owners = realFile("--owners", values.owners);
  const pages = positionals.flatMap(namedPages).filter((page) => realpath(page) !== owners);
  if (pages.length === 0) {
    throw usageError("no page to audit", [
      "a directory names every .md under it, less hidden entries, node_modules, and the map",
    ]);
  }

  return { root, owners, pages };
}

/** The owner map's rows. A file that names no owner ends the run before any page is read. */
function readMap(options: CliOptions): Owner[] {
  const text = readFileSync(options.owners, "utf8");
  const owners = readOwners(text, dirname(options.owners), options.root);
  if (owners.length > 0) return owners;

  throw new ClosedError({
    verdict: "broken",
    fact: `${label(options.owners, options.root)} names no owner`,
    detail: [
      "an owner map is a table with Concept and Owner columns",
      "a row whose Owner cell is blank or dashes names none",
    ],
    next: "point --owners at the owner map",
  });
}

function readPage(path: string, root: string): Page {
  const absolute = realpath(path);
  if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) {
    throw new ClosedError({
      verdict: "broken",
      fact: `${path} is not a readable file`,
      next: "name a page that exists, or a directory of pages",
    });
  }
  const file = relative(root, absolute) || path;
  return { file, path: absolute, scan: scanPage(readFileSync(absolute, "utf8")) };
}

if (import.meta.main) {
  let options: CliOptions;
  let hits: Hit[];
  let pageCount = 0;
  try {
    options = parseArgs(process.argv.slice(2));
    const owners = readMap(options);
    const map = label(options.owners, options.root);
    for (const owner of owners) {
      if (owner.terms.length > 0) continue;
      console.error(`warning: "${owner.concept}" in ${map} has no term long enough to match`);
    }

    const pages = options.pages.map((page) => readPage(page, options.root));
    pageCount = pages.length;
    hits = audit(pages, owners, options.root);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const block: Closing = {
      verdict: "broken",
      fact: message,
      next: "fix what the error names, then rerun",
    };
    console.error(error instanceof ClosedError ? message : closingText(block));
    process.exit(2);
  }

  if (hits.length === 0) {
    console.log(closingText({ verdict: "ok", fact: `${plural(pageCount, "page")} clean` }));
    process.exit(0);
  }
  for (const hit of hits) console.error(`${hit.file}:${hit.line}: ${hit.kind}: ${hit.detail}`);
  console.error(
    closingText({
      verdict: "refused",
      fact: plural(hits.length, "hit"),
      next: "fix each hit, or note why it stays",
    }),
  );
  process.exit(1);
}
