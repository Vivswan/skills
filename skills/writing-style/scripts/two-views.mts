#!/usr/bin/env bun
// The two views of /writing-style: a Markdown page rendered as a terminal shows it and as a browser
// shows it, and the places where the rendering changed the text:
//   eaten        a bare tag-shaped placeholder such as <n>, no HTML element, read as a tag and dropped
//   mermaid      a mermaid fence the diagram renderer cannot draw
//   math         a $...$ or $$...$$ span KaTeX cannot typeset, or one a reference label keeps as typed
//   fenced-list  a list inside a text fence, which renders as code and not as a list
// A finding is a place to look, never a verdict. The page is read with the mdast parser, so a code
// span, an escape, a link destination, or an image's alt text is never mistaken for one of these,
// and a single dollar that opens no formula, a price's or one a code span holds the closer of, is text.

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs as readArgv } from "node:util";
import type { Code, Html, Nodes, Root } from "mdast";
import type { InlineMath, Math as MathBlock } from "mdast-util-math";
import type { Code as Char, Construct, State, TokenizeContext } from "micromark-util-types";

// The bundle <name>.<fingerprint>.js prints <name>.mts, and a vendored copy prints its own name.
const SELF = basename(import.meta.path).replace(/\.[0-9a-f]{12}\.js$/, ".mts");

// The command form, as the help and every usage block print it.
const SYNOPSIS = `${SELF} [--out <dir>] [--show] <page.md>...`;

// The usage block `--help` prints.
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  renders each page twice: <out>/<page>.html as a browser shows it, with mermaid drawn and math",
  "  typeset, and <out>/<page>.txt as a terminal shows it, with mermaid drawn in text",
  "  a page below the working directory keeps its path under <out>, any other its absolute path",
  "  under <out>/_outside",
  "  --out <dir>   where the two views are written, a new directory under the OS tmp dir by default",
  "  --show        print the terminal view to stdout as well",
  "  --help, -h    as the first argument",
  "prints: html and terminal lines naming the files, then ok: <n> pages rendered",
  "        a finding per line as page:line: kind: fact, then refused: <n> findings",
  "exits:  0  every page renders as written",
  "        1  findings",
  "        2  usage, or the skill's bundle did not build",
  "        3  a page that cannot be read, or a view that cannot be written",
].join("\n");

// Above the self-build: a cold install with no network still answers --help.
if (import.meta.main && (process.argv[2] === "--help" || process.argv[2] === "-h")) {
  console.log(USAGE);
  process.exit(0);
}

// BEGIN self-build block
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
// END self-build block

// The HTML and MathML elements, with SVG's desc and foreignObject, which the HTML parser reads as HTML inside <svg>: typed on purpose, no placeholder. Any other SVG element counts inside <svg> alone, so a bare <path> outside is a placeholder.
const HTML_ELEMENTS = new Set(
  (
    "a abbr acronym address area article aside audio b base bdi bdo big blockquote body br button canvas " +
    "caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em embed " +
    "fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html " +
    "i iframe img input ins kbd label legend li link main map mark marquee math menu meta meter nav nobr " +
    "noembed noframes noscript object ol optgroup option output p param picture pre progress q rb rp rt rtc " +
    "ruby s samp script search section select slot small source span strike strong style sub summary sup svg " +
    "table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr xmp " +
    "desc foreignobject " +
    "annotation annotation-xml maction menclose merror mfenced mfrac mi mmultiscripts mn mo mover mpadded " +
    "mphantom mprescripts mroot mrow ms mspace msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder " +
    "munderover semantics"
  ).split(" "),
);

// The namespace the HTML parser gives an element inside <svg>, where an SVG element is one.
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

// An opening tag as the HTML parser reads it: its name, its attributes, a quoted value followed by the next attribute with no space between, an unquoted value keeping its slashes, and the slash that makes it self-closing captured on its own.
const OPENING_TAG =
  /<([A-Za-z][\w.-]*)(?:(?:\s+|(?<=["']))[^\s"'<>=/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`]+))?)*\s*(\/?)>/g;

// The elements whose body the HTML parser reads as text, named in lowercase as OPENING_TAG reads a tag's name.
const RAW_TEXT_NAMES = new Set([
  "textarea",
  "script",
  "style",
  "title",
  "xmp",
  "iframe",
  "noscript",
  "noembed",
  "noframes",
]);

// An opening tag as OPENING_TAG reads it, found once from the start: it owns where a tag ends, quoted attribute values and a self-closing slash included.
const ONE_TAG = new RegExp(OPENING_TAG.source);

// What opens a comment.
const COMMENT_OPENER = /<!--/;

// What closes a comment, as the HTML parser reads it: `-->`, or `--!>` with a parse error.
const COMMENT_CLOSER = /--!?>/;

// A comment closed the moment it opens, `<!-->` or `<!--->`, which the HTML parser reads as an empty comment.
const ABRUPT_CLOSE = /^-?>/;

// A front matter fence: three dashes at the margin and nothing else on the line.
const FRONT_MATTER_LINE = /^---\s*$/;

// A list item's line: a bullet or an ordered marker, a space, then content.
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\S/;

// A list marker anywhere on a line, blanked to find a node's container prefix.
const LIST_MARKER = /[-*+]|\d+[.)]/g;

// A line holding a list marker alone, which opens an item whose content starts on the next line.
const BARE_MARKER = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s*$/;

// A line of a tree drawing, which a text fence holds on purpose.
const TREE_LINE = /^\s*(?:[|`]--|[├└│]|\+--|\\--)/;

// The fence languages that name plain text, where a list renders as code.
const TEXT_LANGUAGES = new Set(["text", "txt", "plain", "plaintext"]);

// A URL with no scheme and no leading slash or hash: a path relative to the page.
const RELATIVE_URL = /^(?![a-z][a-z0-9+.-]*:|[/#])/i;

// KaTeX's stylesheet, linked from a CDN: the bundle keeps no package files, so math is laid out online and shows unstyled offline.
const KATEX_CSS = "https://cdn.jsdelivr.net/npm/katex@0.19.8/dist/katex.min.css";

/** What the rendering changed. */
export type Kind = "eaten" | "mermaid" | "math" | "fenced-list";

/** One place to look on the page. */
export interface Finding {
  /** The 1-based source line. */
  line: number;

  /** What the rendering changed there. */
  kind: Kind;

  /** The fact, one line, as the finding prints it. */
  fact: string;
}

/** A source range by offset, with the line it starts on and that line's container. */
interface Span {
  /** The offset the node starts at. */
  start: number;

  /** The offset after the node's last character. */
  end: number;

  /** The 1-based line the node starts on. */
  line: number;

  /** What precedes the node on its first line, list markers blanked: the blockquote or indent to keep. */
  prefix: string;

  /** True when the node opens a list item, on the marker's line or the line after a bare marker: no blank line may come first. */
  opens: boolean;
}

/** A math span: typeset in the browser view, or kept as typed in both views where a heading's id is made from its text. */
export interface MathSpan extends Span {
  /** The TeX between the delimiters. */
  source: string;

  /** The delimiter as typed for an inline span, its run of dollars; `$$` for a display block. */
  delimiter: string;

  /** True for a `$$` block, set as a block of its own. */
  display: boolean;

  /** True when the browser view typesets it; false where a heading's id is made from its text. */
  typeset: boolean;
}

/** A page read once: the findings no renderer is needed for, and the spans the renderers draw or typeset. */
export interface Scan {
  findings: Finding[];
  diagrams: (Span & { source: string })[];
  maths: MathSpan[];
}

/** The renderers the command loads; a test passes its own. */
export interface Renderers {
  svg(source: string): Promise<string>;
  ascii(source: string): string;
  tex(source: string, display: boolean): string;
}

/** Both views of a page, and what the rendering changed. */
export interface Rendered {
  html: string;
  terminal: string;
  findings: Finding[];
}

/** Reads a page into its mdast tree, GitHub tables and dollar math included. */
export type Parser = (text: string) => Root;

/** True when a single-dollar span, `raw` as typed with `after` following its closer, is a formula: Pandoc's rules (pandoc.org/MANUAL.html#math) and a step further, as the body names them. */
function isFormula(raw: string, after: Char): boolean {
  if (raw.startsWith("$$")) return true;
  // No whitespace, double quote, or outward bracket beside a dollar, a square one only with whitespace
  // on its outer side; no digit after the closer, which is a price; no backtick between, which is a
  // code span the closer sits in.
  const first = raw[1] ?? "";
  const last = raw[raw.length - 2] ?? "";
  if (/[\s")}]/.test(first) || (first === "]" && /\s/.test(raw[2] ?? ""))) return false;
  if (/[\s"({]/.test(last) || (last === "[" && /\s/.test(raw[raw.length - 3] ?? ""))) return false;
  return !raw.includes("`") && !(after !== null && after >= 48 && after <= 57);
}

/** The inline math construct, accepting only what `isFormula` names: a literal dollar, a price's or a prose one, is text, so the page is read in one parse with its reference labels as typed. */
function formulaOnly(mathText: Construct): Construct {
  return {
    name: "mathText",
    previous: mathText.previous,
    tokenize(this: TokenizeContext, effects, ok, nok): State {
      return effects.attempt(
        mathText,
        (after) => {
          for (let index = this.events.length - 1; index >= 0; index--) {
            const [kind, token] = this.events[index] ?? [];
            if (kind === "exit" && token?.type === "mathText")
              return isFormula(this.sliceSerialize(token), after) ? ok(after) : nok(after);
          }
          return nok(after);
        },
        nok,
      );
    },
  };
}

/** The parser, loaded once: the packages are resolved below the self-build guard. */
export async function loadParser(): Promise<Parser> {
  const [{ fromMarkdown }, { gfm }, { gfmFromMarkdown }, { math }, { mathFromMarkdown }] =
    await Promise.all([
      import("mdast-util-from-markdown"),
      import("micromark-extension-gfm"),
      import("mdast-util-gfm"),
      import("micromark-extension-math"),
      import("mdast-util-math"),
    ]);
  const dollars = math({ singleDollarTextMath: true });
  const [mathText] = [dollars.text?.[36]].flat();
  if (mathText === undefined) throw new Error("the math extension has no inline construct");
  const formulas = { flow: dollars.flow, text: { 36: formulaOnly(mathText) } };
  return (text) =>
    fromMarkdown(text, {
      extensions: [gfm(), formulas],
      mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
    });
}

/** The index of the line closing a front matter block that opens on line 0, or -1: `---` at the margin on both sides, a YAML mapping or nothing between. */
function frontMatterClose(lines: string[]): number {
  if (!FRONT_MATTER_LINE.test(lines[0] ?? "")) return -1;
  const close = lines.findIndex((line, index) => index > 0 && FRONT_MATTER_LINE.test(line));
  if (close === -1) return -1;
  const content = lines.slice(1, close);
  if (content.every((line) => /^\s*(#.*)?$/.test(line))) return close;
  try {
    const parsed: unknown = Bun.YAML.parse(content.join("\n"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? close : -1;
  } catch {
    return -1;
  }
}

/** The page without a byte-order mark and with its front matter blanked, line for line, so line numbers hold. */
export function body(text: string): string {
  const unmarked = text.replace(/^\uFEFF/, "");
  const lines = unmarked.split("\n");
  const close = frontMatterClose(lines);
  if (close === -1) return unmarked;
  return [...Array<string>(close + 1).fill(""), ...lines.slice(close + 1)].join("\n");
}

/** A mermaid source without its leading front matter, the config block GitHub reads and a drawing ignores. */
export function diagramSource(value: string): string {
  const lines = value.split("\n");
  const close = frontMatterClose(lines);
  return close === -1 ? value : lines.slice(close + 1).join("\n");
}

/** True for a text fence whose body is a list: two or more list items and no tree drawing. */
export function isFencedList(code: Pick<Code, "lang" | "value">): boolean {
  if (code.lang !== null && code.lang !== undefined && !TEXT_LANGUAGES.has(code.lang.toLowerCase()))
    return false;
  const lines = code.value.split("\n");
  if (lines.some((line) => TREE_LINE.test(line))) return false;
  return lines.filter((line) => LIST_ITEM.test(line)).length >= 2;
}

/** The element names the HTML parser reads in a page's HTML that no element name matches, lowercased; an element inside <svg> matches by its namespace. */
async function unknownElements(html: string): Promise<Set<string>> {
  const names = new Set<string>();
  const rewriter = new HTMLRewriter().on("*", {
    element(element) {
      if (element.namespaceURI === SVG_NAMESPACE) return;
      const name = element.tagName.toLowerCase();
      if (!HTML_ELEMENTS.has(name)) names.add(name);
    },
  });
  await rewriter.transform(new Response(html)).text();
  return names;
}

/** Masks what the HTML parser reads as text in a page's html nodes, fed in page order: a comment's body and a raw-text element's; `open` says whether such a span is open where the last node ended. */
interface RawTextMasker {
  mask(markup: string): string;
  open(): boolean;
}

/** One html node's markup as the masker reads it: what it has read, blanked or as typed, and what is still ahead. */
interface Cursor {
  /** The markup read so far. */
  out: string;

  /** The markup still ahead. */
  rest: string;
}

function rawTextMasker(): RawTextMasker {
  // The closer an open span waits for, carried from one html node to the next: an element opened
  // inline closes in a later node, and the browser reads everything between as its text.
  let closer: RegExp | null = null;
  const blank = (part: string): string => part.replace(/[^\n]/g, " ");
  // Reads `through` characters of what is ahead, blanked or as typed.
  const take = (cursor: Cursor, through: number, masked: boolean): void => {
    const part = cursor.rest.slice(0, through);
    cursor.out += masked ? blank(part) : part;
    cursor.rest = cursor.rest.slice(through);
  };
  // Blanks through the open span's closer; false when the span runs past the node's end.
  const closeSpan = (cursor: Cursor): boolean => {
    if (closer === null) return true;
    const close = closer.exec(cursor.rest);
    if (close === null) {
      take(cursor, cursor.rest.length, true);
      return false;
    }
    take(cursor, close.index + close[0].length, true);
    closer = null;
    return true;
  };
  // Blanks a comment opener and waits for its closer, unless the comment ends on the > or -> right
  // after the opener, the abruptly closed comment.
  const openComment = (cursor: Cursor, comment: RegExpExecArray): void => {
    take(cursor, comment.index, false);
    take(cursor, comment[0].length, true);
    const abrupt = ABRUPT_CLOSE.exec(cursor.rest);
    if (abrupt === null) closer = COMMENT_CLOSER;
    else take(cursor, abrupt[0].length, true);
  };
  // Reads a tag through whole, blanked when it opens a raw-text element, whose closer then waits,
  // unless the tag is self-closing, <title/> inside a drawing, which opens nothing.
  const readTag = (cursor: Cursor, tag: RegExpExecArray): void => {
    const name = (tag[1] ?? "").toLowerCase();
    const raw = RAW_TEXT_NAMES.has(name);
    take(cursor, tag.index, false);
    take(cursor, tag[0].length, raw);
    if (raw && tag[2] !== "/") closer = new RegExp(`</${name}\\s*>`, "i");
  };
  const mask = (markup: string): string => {
    const cursor: Cursor = { out: "", rest: markup };
    while (closeSpan(cursor)) {
      // The next tag or comment opener, whichever comes first; the tag pattern owns where a tag
      // ends, so an opener inside an attribute value is read through with its tag.
      const tag = ONE_TAG.exec(cursor.rest);
      const comment = COMMENT_OPENER.exec(cursor.rest);
      if (tag === null && comment === null) return cursor.out + cursor.rest;
      if (comment !== null && (tag === null || comment.index < tag.index))
        openComment(cursor, comment);
      else if (tag !== null) readTag(cursor, tag);
    }
    return cursor.out;
  };
  return { mask, open: () => closer !== null };
}

/** The placeholders in `text`, an html node's markup with its comments and raw text masked, whose name the page's HTML parses as an unknown element. */
function eatenIn(text: string, firstLine: number, unknown: Set<string>): Finding[] {
  if (unknown.size === 0) return [];
  const out: Finding[] = [];
  for (const match of text.matchAll(OPENING_TAG)) {
    const name = match[1] ?? "";
    if (!unknown.has(name.toLowerCase())) continue;
    const line = firstLine + text.slice(0, match.index).split("\n").length - 1;
    out.push({ line, kind: "eaten", fact: `a bare <${name}> is read as an HTML tag and dropped` });
  }
  return out;
}

function span(page: string, node: Code | Html | InlineMath | MathBlock): Span {
  const position = node.position;
  if (position?.start.offset === undefined || position.end.offset === undefined) {
    throw new Error(`a ${node.type} node without a source position`);
  }
  const lineStart = page.lastIndexOf("\n", position.start.offset - 1) + 1;
  const before = page.slice(lineStart, position.start.offset);
  const prefix = before.replace(LIST_MARKER, (m) => " ".repeat(m.length));
  const previous =
    lineStart === 0 ? "" : page.slice(page.lastIndexOf("\n", lineStart - 2) + 1, lineStart - 1);
  const opens = prefix !== before || BARE_MARKER.test(previous);
  return {
    start: position.start.offset,
    end: position.end.offset,
    line: position.start.line,
    prefix,
    opens,
  };
}

/** True for a shortcut or collapsed reference, whose label must match its definition as typed. */
function isLabel(node: Nodes): boolean {
  return (
    (node.type === "linkReference" || node.type === "imageReference") &&
    node.referenceType !== "full"
  );
}

/** The page's findings that need no renderer, and the spans the renderers draw or typeset. */
export async function scan(page: string, parser: Parser): Promise<Scan> {
  const result: Scan = { findings: [], diagrams: [], maths: [] };
  // The elements the browser would see, read from the rendered page, so text inside a textarea or a
  // script is no tag wherever the parser split the source, and an SVG element is one where the HTML
  // parser put it inside <svg>; the html nodes are masked in page order, so a split-off node inside a
  // textarea is no tag either.
  const unknown = await unknownElements(Bun.markdown.html(page));
  const masker = rawTextMasker();
  const tree = parser(page);
  // A shortcut or collapsed reference's label must match its definition as typed, so math inside one is
  // left alone and named; a heading's id is made from its text, so math inside one stays as typed.
  const walk = (node: Nodes, inLabel: boolean, inHeading: boolean): void => {
    // Inside a raw-text element opened by an earlier html node, a fence or a formula is the
    // element's text to the browser: nothing to draw, typeset, or name.
    if (node.type !== "html" && masker.open() && "value" in node) return;
    switch (node.type) {
      case "html":
        result.findings.push(...eatenIn(masker.mask(node.value), span(page, node).line, unknown));
        break;
      case "code":
        if (node.lang?.toLowerCase() === "mermaid") {
          result.diagrams.push({ ...span(page, node), source: diagramSource(node.value) });
        } else if (isFencedList(node)) {
          result.findings.push({
            line: span(page, node).line,
            kind: "fenced-list",
            fact: "a list inside a text fence renders as code",
          });
        }
        break;
      case "math": {
        // Content on the opening $$ line is read from the source as typed: the node's meta has its escapes decoded.
        const at = span(page, node);
        const opener = (page.slice(at.start, at.end).split("\n")[0] ?? "")
          .replace(/^\$+/, "")
          .trim();
        const source = [opener, node.value].filter((part) => part !== "").join("\n");
        result.maths.push({ ...at, source, delimiter: "$$", display: true, typeset: true });
        break;
      }
      case "inlineMath": {
        const at = span(page, node);
        const raw = page.slice(at.start, at.end);
        if (inLabel) {
          result.findings.push({
            line: at.line,
            kind: "math",
            fact: "math not typeset inside a reference label, write the reference in full as [text][label]",
          });
        } else {
          const delimiter = /^\$+/.exec(raw)?.[0] ?? "$";
          result.maths.push({
            ...at,
            source: node.value,
            delimiter,
            display: false,
            typeset: !inHeading,
          });
        }
        break;
      }
      default:
        break;
    }
    const label = inLabel || isLabel(node);
    const heading = inHeading || node.type === "heading";
    if ("children" in node) for (const child of node.children) walk(child, label, heading);
  };
  walk(tree, false, false);
  return result;
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** `text` with each edit applied by offset, last first, so the earlier offsets hold. */
function edited(text: string, edits: Edit[]): string {
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

/** A block of its own inside the node's container: blank lines around it, each line under the container's prefix. */
function block(at: Span, lines: string[]): string {
  // A node that opens a list item gets no leading blank line: a second one would end the item.
  const opening = at.opens ? "" : `\n${at.prefix}\n`;
  const content = lines
    .map((line, index) => (index === 0 && at.opens ? line : at.prefix + line))
    .join("\n");
  // The source's own line break follows the node, so the closing blank line carries no break of its own.
  return `${opening}${content}\n${at.prefix}`;
}

/** A text fence around `lines`, longer than any backtick run inside them. */
export function fenced(lines: string[]): string[] {
  const longest = Math.max(
    2,
    ...lines.flatMap((line) => [...line.matchAll(/`+/g)].map((m) => m[0].length)),
  );
  const ticks = "`".repeat(longest + 1);
  return [`${ticks}text`, ...lines, ticks];
}

function escapeHtml(text: string): string {
  return text.replace(
    /[<>&"]/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c] ?? c,
  );
}

/** The source as typed, inside a code span the renderer leaves alone; a space keeps it apart from a neighbouring span. */
function verbatim(page: string, at: Span, source: string): string {
  const longest = Math.max(0, ...[...source.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = "`".repeat(longest + 1);
  const before = page[at.start - 1] === "`" ? " " : "";
  const after = page[at.end] === "`" ? " " : "";
  return `${before}${ticks} ${source} ${ticks}${after}`;
}

/** A token prefix the page does not contain, so a placeholder never collides with the page's own words. */
export function tokenPrefix(text: string): string {
  for (;;) {
    const prefix = `TV${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    if (!text.includes(prefix)) return prefix;
  }
}

/** A tool's message as one fact: its lines joined with spaces. */
function oneLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
}

/** The two views of one page and what the rendering changed. */
export async function render(
  text: string,
  parser: Parser,
  renderers: Renderers,
): Promise<Rendered> {
  const page = body(text);
  const { findings, diagrams, maths } = await scan(page, parser);
  const prefix = tokenPrefix(page);
  const browser: Edit[] = [];
  const terminal: Edit[] = [];
  const replacements = new Map<string, string>();
  const blocks = new Set<string>();
  for (const [index, diagram] of diagrams.entries()) {
    try {
      const svg = await renderers.svg(diagram.source);
      const ascii = renderers.ascii(diagram.source);
      const token = `${prefix}D${index}X`;
      replacements.set(token, svg);
      blocks.add(token);
      browser.push({ start: diagram.start, end: diagram.end, text: block(diagram, [token]) });
      terminal.push({
        start: diagram.start,
        end: diagram.end,
        text: block(diagram, fenced(ascii.split("\n"))),
      });
    } catch (error) {
      findings.push({
        line: diagram.line,
        kind: "mermaid",
        fact: `mermaid not drawn, ${oneLine(error)}`,
      });
    }
  }
  for (const [index, math] of maths.entries()) {
    const token = `${prefix}M${index}X`;
    // The raw slice of a multi-line span carries its container's continuation prefixes, so the parsed source stands for it.
    const typed = math.display
      ? `$$\n${math.source}\n$$`
      : `${math.delimiter}${math.source}${math.delimiter}`;
    if (math.display) {
      blocks.add(token);
      browser.push({ start: math.start, end: math.end, text: block(math, [token]) });
      terminal.push({
        start: math.start,
        end: math.end,
        text: block(math, fenced(typed.split("\n"))),
      });
    } else {
      const asTyped = verbatim(page, math, typed);
      browser.push({ start: math.start, end: math.end, text: math.typeset ? token : asTyped });
      terminal.push({ start: math.start, end: math.end, text: asTyped });
    }
    // A span kept as typed is checked all the same, so a formula KaTeX refuses in a heading is named.
    try {
      const typeset = renderers.tex(math.source, math.display);
      if (math.typeset) replacements.set(token, typeset);
    } catch (error) {
      findings.push({ line: math.line, kind: "math", fact: `math not typeset, ${oneLine(error)}` });
      if (math.typeset) replacements.set(token, escapeHtml(typed));
    }
  }
  // One pass over the HTML: a block token takes its paragraph with it, an inline one keeps the paragraph.
  const pattern = `${prefix}[DM]\\d+X`;
  const html = Bun.markdown
    .html(edited(page, browser), { headings: { ids: true } })
    .replace(
      new RegExp(`<p>(${pattern})</p>|(${pattern})`, "g"),
      (whole, paragraph: string | undefined, inline: string | undefined) => {
        const token = paragraph ?? inline ?? "";
        const replacement = replacements.get(token);
        if (replacement === undefined) return whole;
        return paragraph !== undefined && !blocks.has(token)
          ? `<p>${replacement}</p>`
          : replacement;
      },
    );
  findings.sort((a, b) => a.line - b.line || a.kind.localeCompare(b.kind));
  return { html, terminal: Bun.markdown.ansi(edited(page, terminal)), findings };
}

/** The HTML with each relative src and href resolved beside the source page; an empty one, a fragment, a root path, or a URL stays. */
export async function resolvedBeside(html: string, directory: string): Promise<string> {
  const base = `${pathToFileURL(directory).href.replace(/\/$/, "")}/`;
  const rewriter = new HTMLRewriter().on("[src], [href]", {
    element(element) {
      for (const attribute of ["src", "href"]) {
        const value = element.getAttribute(attribute);
        if (value !== null && value !== "" && RELATIVE_URL.test(value))
          element.setAttribute(attribute, `${base}${value}`);
      }
    },
  });
  return rewriter.transform(new Response(html)).text();
}

/** The page body wrapped as one standalone document a browser opens. */
export function document(title: string, html: string): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    `<link rel="stylesheet" href="${KATEX_CSS}">`,
    "<style>body{max-width:60em;margin:2em auto;padding:0 1em;font-family:system-ui,sans-serif;line-height:1.5}",
    "pre{overflow:auto;padding:.75em;background:#f6f8fa}table{border-collapse:collapse}",
    "td,th{border:1px solid #d0d7de;padding:.25em .6em}svg{max-width:100%}",
    // KaTeX 0.19.8's own rule for its MathML, as katex.min.css ships it: out of sight, in the accessibility tree, with or without the stylesheet.
    ".katex .katex-mathml{border:0;-webkit-clip-path:inset(50%);clip-path:inset(50%);height:1px;overflow:hidden;padding:0;position:absolute;width:1px}</style>",
    "</head><body>",
    html,
    "</body></html>",
    "",
  ].join("\n");
}

async function loadRenderers(): Promise<Renderers> {
  const mermaid = await import("beautiful-mermaid");
  const katex = (await import("katex")).default;
  return {
    svg: (source) => mermaid.renderMermaidSVGAsync(source),
    ascii: (source) => mermaid.renderMermaidASCII(source),
    // HTML for the eye and MathML for the accessibility tree, which the page's own style keeps out of
    // sight as KaTeX's stylesheet does; KaTeX's strict-mode notes would go to the console outside the
    // command's own lines.
    tex: (source, display) =>
      katex.renderToString(source, {
        displayMode: display,
        output: "htmlAndMathml",
        throwOnError: true,
        strict: "ignore",
      }),
  };
}

/** The parser's own words for a bad option, cut to the fact: its first line, without the positional-argument advice or the trailing period. */
function firstSentence(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.split("\n")[0] ?? "")
    .replace(/\. To specify a positional argument starting with a '-'.*$/, "")
    .replace(/\.$/, "");
}

function usageError(fact: string): never {
  console.error(`usage: ${fact}`);
  console.error(`  ${SYNOPSIS}`);
  console.error("next: rerun with --help");
  process.exit(2);
}

function broken(fact: string, next: string): 3 {
  console.error(`broken: ${fact}`);
  console.error(`next: ${next}`);
  return 3;
}

interface Command {
  pages: string[];
  out: string | undefined;
  show: boolean;
}

function parseCommand(argv: string[]): Command {
  try {
    const parsed = readArgv({
      args: argv,
      options: { out: { type: "string" }, show: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    });
    if (parsed.positionals.length === 0) usageError("no page to render");
    return { pages: parsed.positionals, out: parsed.values.out, show: parsed.values.show === true };
  } catch (error) {
    return usageError(firstSentence(error));
  }
}

/** Where a page's views go under `out`: its path below the working directory, or its absolute path under _outside. */
export function viewStem(page: string, out: string, cwd: string): string {
  const absolute = resolve(cwd, page);
  const below = relative(cwd, absolute);
  const inside = below !== "" && !below.startsWith("..") && !isAbsolute(below);
  return inside
    ? join(out, below)
    : join(out, "_outside", absolute.replace(/^[/\\]+|^[A-Za-z]:[/\\]+/, ""));
}

/** A page that could not be read or a view that could not be written: the broken block's fact and next step. */
class PageError extends Error {
  constructor(
    message: string,
    readonly next: string,
  ) {
    super(message);
  }
}

/** One page rendered to both files under `out`: its findings, printed, and their count. */
async function renderPage(
  page: string,
  out: string,
  show: boolean,
  parser: Parser,
  renderers: Renderers,
): Promise<number> {
  let text: string;
  try {
    text = readFileSync(page, "utf8");
  } catch (error) {
    throw new PageError(`cannot read ${page}, ${oneLine(error)}`, "pass a page that exists");
  }
  const rendered = await render(text, parser, renderers);
  const stem = viewStem(page, out, process.cwd());
  const views: [string, string][] = [
    [
      `${stem}.html`,
      document(basename(page), await resolvedBeside(rendered.html, dirname(resolve(page)))),
    ],
    [`${stem}.txt`, rendered.terminal],
  ];
  for (const [path, content] of views) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    } catch (error) {
      throw new PageError(`cannot write ${path}, ${oneLine(error)}`, "pass a writable --out <dir>");
    }
  }
  if (show) console.log(rendered.terminal);
  console.log(`html     ${stem}.html`);
  console.log(`terminal ${stem}.txt`);
  for (const finding of rendered.findings)
    console.log(`${page}:${finding.line}: ${finding.kind}: ${finding.fact}`);
  return rendered.findings.length;
}

async function main(argv: string[]): Promise<number> {
  const command = parseCommand(argv);
  // Two pages with one stem would write one pair of views: a page under a root folder named
  // _outside beside the same path outside the working directory, or one page named twice. Judged
  // before the out directory exists, so a refused run writes nothing; the default directory is
  // named as <out> until it is made.
  const stems = new Map<string, string>();
  const named = command.out === undefined ? "<out>" : resolve(command.out);
  for (const page of command.pages) {
    const stem = viewStem(page, named, process.cwd());
    const first = stems.get(stem);
    if (first !== undefined) usageError(`${first} and ${page} would both write ${stem}.html`);
    stems.set(stem, page);
  }
  let out: string;
  try {
    out =
      command.out === undefined ? mkdtempSync(join(tmpdir(), "two-views-")) : resolve(command.out);
    mkdirSync(out, { recursive: true });
  } catch (error) {
    return broken(
      `the out directory cannot be written, ${oneLine(error)}`,
      "pass a writable --out <dir>",
    );
  }
  const [parser, renderers] = await Promise.all([loadParser(), loadRenderers()]);
  let findings = 0;
  for (const page of command.pages) {
    try {
      findings += await renderPage(page, out, command.show, parser, renderers);
    } catch (error) {
      if (error instanceof PageError) return broken(error.message, error.next);
      throw error;
    }
  }
  const rendered = `${command.pages.length} page${command.pages.length === 1 ? "" : "s"} rendered`;
  if (findings === 0) {
    console.log(`ok: ${rendered}, nothing changed in the rendering`);
    return 0;
  }
  console.log(`refused: ${findings} finding${findings === 1 ? "" : "s"}`);
  console.log(`  ${rendered}`);
  console.log("next: judge each finding on its page");
  return 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
