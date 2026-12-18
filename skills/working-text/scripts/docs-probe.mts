#!/usr/bin/env bun
// The page probe of /working-text: the three readings a reviewer otherwise
// takes by eye, made exact.
//   a paragraph or list item over the word cap (default 70)  -> finding, exit 1
//   a list nested past one level                             -> finding, exit 1
//   a repository path the prose names that does not exist    -> finding, exit 1
// Block structure is the page's Markdown tree (CommonMark plus GFM tables), so
// what counts as prose is what Markdown makes a paragraph or a tight list item:
// headings, code (fenced or indented), tables, raw HTML, and images contribute
// nothing, and a list is nested by the list nodes above it, never by indentation; a list under > is quoted text.
// Front matter is blanked before parsing; a BEGIN/END GENERATED region
// is dropped where its markers are top-level HTML blocks, so a marker quoted
// inside a fence, under >, or mid-paragraph is text and changes nothing.
// A path is a backticked token with a slash and an extension (or ./, ../, a
// trailing slash), or a relative link destination; placeholders (<...>),
// globs, owner/repo slugs, and bare file names are left alone, since a page
// may name files the reader will create.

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
  statSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { List, Nodes, RootContent } from "mdast";
import type { Position } from "unist";

// The bundle <name>.<fingerprint>.js prints <name>.mts, and a vendored copy prints its own name.
const SELF = basename(import.meta.path).replace(/\.[0-9a-f]{12}\.js$/, ".mts");

// The usage block `--help` prints.
const USAGE = [
  `usage: ${SELF} [--root <dir>] [--base <dir>]... [--max-words <n>] [--shape-only] <page.md>...`,
  "  --root        the repository root paths resolve against (default: cwd)",
  "  --base        a directory under the root that paths also resolve against (repeatable)",
  "  --max-words   the cap on a paragraph or list item (default: 70)",
  "  --shape-only  shape only (the word cap, list nesting); skip the check that named paths exist",
  "exits: 0 every page is clean; 1 findings, one per line as page:line: message; 2 usage or an unreadable page",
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

const { fromMarkdown } = await import("mdast-util-from-markdown");
const { gfmFromMarkdown } = await import("mdast-util-gfm");
const { gfm } = await import("micromark-extension-gfm");
const { visit } = await import("unist-util-visit");

export const DEFAULT_MAX_WORDS = 70;

export interface Finding {
  /** The page's path under the root: a finding prints it, and the page's directory is where its paths resolve from. */
  readonly file: string;

  /** One-based line where the unit or token starts. */
  readonly line: number;

  /** What is wrong, without the location; the CLI prints it after `file:line: `. */
  readonly message: string;
}

export interface ProbeOptions {
  /** Repository root every slash path resolves against. */
  readonly root: string;

  /** Words a paragraph or list item may reach; one more is a finding. */
  readonly maxWords: number;

  /** false: the shape checks only (the word cap, list nesting), for pages that describe another repository's files. */
  readonly paths: boolean;

  /** Extra directories a slash path also resolves against: a shipped tree that mirrors the layout the page describes. */
  readonly bases?: readonly string[];
}

export interface Unit {
  /** "item" for a tight list's item; a loose list's items render as paragraphs and are read as such. */
  readonly kind: "paragraph" | "item";

  /** One-based line where the unit starts. */
  readonly line: number;

  /** The prose as the reader sees it: link labels and code spans kept, markup gone. */
  readonly text: string;
}

export interface Scan {
  readonly units: Unit[];
  readonly nestedLists: { readonly line: number }[];
  readonly codespans: { readonly text: string; readonly line: number }[];
  readonly links: { readonly href: string; readonly line: number }[];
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

// A marker line as the renderer that splices regions reads it: up to three spaces in, the name, an optional hint on BEGIN.
const MARKER = /^ {0,3}<!-- (BEGIN|END) GENERATED: (\S+?)(?: \([^)\r\n]*\))? -->[ \t]*$/;

/** The region name a top-level HTML block opens or closes; a comment that only begins like a marker is not one. */
function markerName(node: RootContent, kind: "BEGIN" | "END"): string | undefined {
  const marker = node.type === "html" ? MARKER.exec(node.value) : null;
  return marker?.[1] === kind ? marker[2] : undefined;
}

/** `blocks` without each BEGIN region through the END marker of the same name; a BEGIN with no matching END, or a stray END, hides nothing. */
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

/** A tight list renders its items' text bare; one blank line anywhere in it makes every item a paragraph. */
function isTight(list: List): boolean {
  return !list.spread && !list.children.some((item) => item.spread);
}

/** fromMarkdown positions every node; the type leaves it optional for trees built by hand. */
function startLine(node: Nodes): number {
  const position: Position | undefined = node.position;
  if (position === undefined) throw new Error(`${node.type} node without a position`);
  return position.start.line;
}

/**
 * The text a reader sees: a comment is nothing (it joins what it sits between), any other inline
 * HTML is at most a break, a hard break is a line, an image is nothing.
 */
function visibleText(node: Nodes): string {
  if (node.type === "html") return node.value.startsWith("<!--") ? "" : " ";
  if (node.type === "break") return "\n";
  if ("value" in node) return node.value;
  return "children" in node ? node.children.map(visibleText).join("") : "";
}

function noteNode(
  scan: Scan,
  node: RootContent,
  itemText: boolean,
  definitions: ReadonlyMap<string, string>,
): void {
  const line = startLine(node);
  if (node.type === "paragraph") {
    const prose = visibleText(node);
    if (prose.trim() !== "") {
      scan.units.push({ kind: itemText ? "item" : "paragraph", line, text: prose });
    }
  } else if (node.type === "inlineCode") {
    scan.codespans.push({ text: node.value, line });
  } else if (node.type === "link") {
    scan.links.push({ href: node.url, line });
  } else if (node.type === "linkReference") {
    const href = definitions.get(node.identifier);
    if (href !== undefined) scan.links.push({ href, line });
  }
}

export function scanPage(text: string): Scan {
  const tree = fromMarkdown(blankFrontMatter(text).join("\n"), {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  // A definition resolves references anywhere on the page, a generated region included; one no reference uses renders no link.
  const definitions = new Map<string, string>();
  visit(tree, "definition", (node) => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
  });
  const scan: Scan = { units: [], nestedLists: [], codespans: [], links: [] };
  // depth counts the lists above a node: 0 at the top, 1 under a parent bullet, 2 is the third level.
  const walk = (
    nodes: readonly RootContent[],
    itemText: boolean,
    depth: number,
    quoted: boolean,
  ) => {
    for (const node of nodes) {
      noteNode(scan, node, itemText, definitions);
      if (!("children" in node)) continue;
      if (node.type === "list") {
        if (depth >= 2 && !quoted) scan.nestedLists.push({ line: startLine(node) });
        walk(node.children, isTight(node), depth + 1, quoted);
        continue;
      }
      walk(
        node.children,
        node.type === "listItem" && itemText,
        depth,
        quoted || node.type === "blockquote",
      );
    }
  };
  // Only a top-level pair is a region, as the renderer splices it; one under > or in a list is quoted text.
  walk(withoutGenerated(tree.children), false, 0, false);
  return scan;
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const EXTENSION = /\.[a-z0-9]{1,10}$/i;

/** The repository path a backticked token names, or null when the token is not one. */
export function pathCandidate(token: string): string | null {
  let path = token
    .trim()
    .replace(/[.,;:]+$/, "")
    .replace(/:\d+(?:-\d+)?$/, "")
    .replace(/[.,;:]+$/, "");
  if (path === "" || /[<>*?${}|\s~[\]]/.test(path) || SCHEME.test(path) || /^[-/]/.test(path))
    return null;
  if (path.startsWith("./") || path.startsWith("../") || path.endsWith("/")) {
    path = path.replace(/\/$/, "");
    return path === "" || path === "." || path === ".." ? null : path;
  }
  return path.includes("/") && EXTENSION.test(path) ? path : null;
}

/** ENOENT and ENOTDIR: nothing is at the path. Any other error (EACCES, ELOOP) is a path that could not be read, which no reading here takes as absent. */
function isAbsence(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Whether anything sits at `path`, following links. A path that cannot be read throws. */
function pathPresent(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (error) {
    if (isAbsence(error)) return false;
    throw error;
  }
}

/** True when `file` is `root` or sits under it, judged by the relative path so the host's separator does not matter. */
function withinRoot(root: string, file: string): boolean {
  const rel = relative(resolve(root), file);
  // A bare startsWith("..") would also reject a directory named `..vendor`.
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The page's directory, every directory up to the root, then the extra bases: a skill's reference
 * page names `scripts/x.mts` from the skill folder.
 */
function bases(root: string, pageDir: string, extra: readonly string[]): string[] {
  const out = [pageDir];
  for (let dir = pageDir; dir !== root && dir.startsWith(root); dir = dirname(dir))
    out.push(dirname(dir));
  return [...out, ...extra];
}

/**
 * A slash path is checked only when its first segment exists at one of the bases:
 * `agents/openai.yaml` in a page about some other layout names nothing here and is left alone,
 * while `skills/gone/SKILL.md` under a real `skills/` is the stale pointer the probe exists for.
 */
function verdict(
  root: string,
  pageDir: string,
  extra: readonly string[],
  path: string,
): "ok" | "missing" | "foreign" | "outside" {
  const dirs =
    path.startsWith("./") || path.startsWith("../") ? [pageDir] : bases(root, pageDir, extra);
  // A candidate under a base that cannot be read (EACCES on a sibling tree) is "not this base" while
  // another base may hold the file; those errors are thrown only when no readable base does, so a
  // failed reading is never a "missing" finding.
  const unreadable: string[] = [];
  const present = (file: string): boolean => {
    try {
      statSync(file);
      return true;
    } catch (error) {
      if (!isAbsence(error))
        unreadable.push(error instanceof Error ? error.message : String(error));
      return false;
    }
  };
  const hits = dirs.map((base) => resolve(base, path)).filter(present);
  if (hits.some((file) => withinRoot(root, file))) return "ok";
  if (hits.length > 0) return "outside";
  const first = path.split("/")[0] ?? "";
  const anchored =
    first === "." || first === ".." || dirs.some((base) => present(resolve(base, first)));
  if (unreadable.length > 0) {
    throw new Error(
      `${path}: under no readable base, and a candidate could not be read: ${unreadable.join(", ")}`,
    );
  }
  return anchored ? "missing" : "foreign";
}

/** The file a relative link addresses: no fragment, no query, percent-escapes decoded when they are valid. */
function linkPath(href: string): string {
  const bare = href.split("#")[0]?.split("?")[0] ?? "";
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

function overlongUnits(units: readonly Unit[], file: string, maxWords: number): Finding[] {
  const findings: Finding[] = [];
  for (const unit of units) {
    const words = wordCount(unit.text);
    if (words > maxWords) {
      const noun = unit.kind === "item" ? "list item" : "paragraph";
      findings.push({
        file,
        line: unit.line,
        message: `${noun} of ${words} words; the cap is ${maxWords}. Split it, or turn its facts into bullets, a table, or numbered steps`,
      });
    }
  }
  return findings;
}

function nestedListFindings(nestedLists: Scan["nestedLists"], file: string): Finding[] {
  return nestedLists.map(({ line }) => ({
    file,
    line,
    message:
      "list nested past one level; one level of nesting is structure, a second is another device (a table, a tree, a subsection)",
  }));
}

function pathFindings(
  codespans: Scan["codespans"],
  file: string,
  pageDir: string,
  options: ProbeOptions,
): Finding[] {
  const findings: Finding[] = [];
  for (const { text: code, line } of codespans) {
    const path = pathCandidate(code);
    const state = path ? verdict(options.root, pageDir, options.bases ?? [], path) : "foreign";
    if (state === "missing") findings.push({ file, line, message: `\`${path}\` does not exist` });
    if (state === "outside")
      findings.push({ file, line, message: `\`${path}\` escapes the repository` });
  }
  return findings;
}

function linkFindings(
  links: Scan["links"],
  file: string,
  pageDir: string,
  options: ProbeOptions,
): Finding[] {
  const findings: Finding[] = [];
  for (const { href, line } of links) {
    const target = linkPath(href);
    if (target === "" || SCHEME.test(target) || isAbsolute(target)) continue;
    const resolved = resolve(pageDir, target);
    if (!withinRoot(options.root, resolved)) {
      findings.push({ file, line, message: `link target ${target} escapes the repository` });
    } else if (!pathPresent(resolved)) {
      findings.push({ file, line, message: `link target ${target} does not exist` });
    }
  }
  return findings;
}

export function probePage(text: string, file: string, options: ProbeOptions): Finding[] {
  const pageDir = dirname(resolve(options.root, file));
  const scan = scanPage(text);
  const findings = overlongUnits(scan.units, file, options.maxWords);
  findings.push(...nestedListFindings(scan.nestedLists, file));
  if (options.paths) {
    findings.push(...pathFindings(scan.codespans, file, pageDir, options));
    findings.push(...linkFindings(scan.links, file, pageDir, options));
  }
  return findings.sort((a, b) => a.line - b.line);
}

interface CliOptions {
  readonly root: string;
  readonly bases: readonly string[];
  readonly maxWords: number;
  readonly paths: boolean;
  readonly pages: readonly string[];
}

/** Symlinked temp dirs (macOS /var -> /private/var) would otherwise make the page label a ../ chain. */
function realpath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    if (isAbsence(error)) return absolute;
    throw error;
  }
}

function realDirectory(flag: string, path: string): string {
  const directory = realpath(path);
  if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`${flag} ${directory} is not a directory`);
  }
  return directory;
}

function resolveBases(root: string, baseArgs: readonly string[]): string[] {
  return baseArgs.map((arg) => {
    const base = realDirectory("--base", resolve(root, arg));
    if (!withinRoot(root, base)) throw new Error(`--base ${base} is outside the root ${root}`);
    return base;
  });
}

function parseMaxWords(text: string): number {
  const maxWords = Number(text);
  if (!Number.isInteger(maxWords) || maxWords < 1) {
    throw new Error(`--max-words needs a positive integer\n${USAGE}`);
  }
  return maxWords;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  let root = realpath(process.cwd());
  let maxWords = DEFAULT_MAX_WORDS;
  let paths = true;
  const baseArgs: string[] = [];
  const pages: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    const value = () => {
      const next = argv[++index];
      if (next === undefined) throw new Error(`${arg} needs a value\n${USAGE}`);
      return next;
    };
    if (arg === "--root") {
      root = realDirectory("--root", value());
    } else if (arg === "--base") {
      baseArgs.push(value());
    } else if (arg === "--max-words") {
      maxWords = parseMaxWords(value());
    } else if (arg === "--shape-only") paths = false;
    else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}\n${USAGE}`);
    else pages.push(arg);
  }
  if (pages.length === 0) throw new Error(USAGE);
  // Resolved after the loop so a --root given later still governs every --base.
  const bases = resolveBases(root, baseArgs);
  return { root, bases, maxWords, paths, pages };
}

if (import.meta.main) {
  let options: CliOptions;
  const findings: Finding[] = [];
  try {
    options = parseArgs(process.argv.slice(2));
    for (const page of options.pages) {
      const absolute = realpath(page);
      if (!statSync(absolute, { throwIfNoEntry: false })?.isFile())
        throw new Error(`${page} is not a readable file`);
      const label = relative(options.root, absolute) || page;
      findings.push(...probePage(readFileSync(absolute, "utf8"), label, options));
    }
  } catch (error) {
    console.error(`docs-probe: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  if (findings.length === 0) {
    console.log(
      `docs-probe: ${options.pages.length} page(s) clean (cap ${options.maxWords} words)`,
    );
    process.exit(0);
  }
  console.error(`docs-probe: ${findings.length} finding(s)`);
  for (const finding of findings)
    console.error(`  ${finding.file}:${finding.line}: ${finding.message}`);
  process.exit(1);
}
