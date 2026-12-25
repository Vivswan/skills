#!/usr/bin/env bun
// The page test: every box that names a file names one that exists, every
// symbol after the path is exported by that file, every concept diagram has a
// "Demonstrated by:" line whose links resolve, and the number of concept
// diagrams is pinned. Existence only: a caption-only box passes untouched, and
// a demonstration link is checked to resolve, not to test its diagram's claim.
//
// Label grammar, per <br> segment:
//   starts with a path (top-level directory, slash, segments)  -> binds that path; the rest are its exported symbols
//   no path, a path bound earlier in the label                 -> more symbols of the bound path
//   no path, nothing bound yet                                 -> a caption; a slash or `()` inside it is reported
// Diagrams inside a generated region are the declaration's, not the author's,
// and need no demonstration line.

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
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Fence, Marker, Page } from "./page.mts";
import type { ExportEntry } from "./sources.mts";

const SYNOPSIS =
  "check-page.mts --page <path> [--root <dir>] [--repo-url <prefix>] [--expect-diagrams <n>]";
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  --page <path>          the architecture page to check",
  "  --root <dir>           the repository root the label paths are relative to (default: cwd)",
  "  --repo-url <prefix>    the URL prefix an absolute demonstration link maps onto the root with",
  "                         for example https://github.com/owner/repo/blob/main/",
  "                         a relative link resolves from the page",
  "  --expect-diagrams <n>  the number of concept diagrams the page must carry",
  "  --help, -h             as the first argument",
  "prints: ok: <page> names real code, with the concept diagram count under it",
  "        a problem per line, any remedy under it, then refused: <n> problems in <page>",
  "exits:  0  the page names real code",
  "        1  problems",
  "        2  usage, or an unreadable page",
].join("\n");

/** A wrong invocation: the catch prints the message as it is and exits 2, never as a broken block. */
class UsageError extends Error {
  constructor(fact: string) {
    super([`usage: ${fact}`, `  ${SYNOPSIS}`, "next: rerun with --help"].join("\n"));
  }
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

const { DEMONSTRATED, readPage } = await import("./page.mts");
const { pathLabel, statIfPresent, withinRoot } = await import("./paths.mts");
const { parseModule, resolveImport, SOURCE_EXTENSIONS } = await import("./sources.mts");

const exportOriginsByFile = new Map<string, ReadonlyMap<string, string>>();

function isRelative(request: string): boolean {
  return /^\.\.?\//.test(request);
}

/**
 * The binding behind one export, through exportOrigins below when it is another module's:
 * `export { x as y } from "./m"`, and `import { x } from "./m"; export { x as y }`, keep the binding
 * of ./m, not a new one here; a name bound in this file, a default export included, is this file's.
 */
function originOf(file: string, entry: ExportEntry, visiting: ReadonlySet<string>): string {
  if (entry.from === undefined || !isRelative(entry.from.request)) return `${file}#${entry.name}`;
  const target = resolveImport(file, entry.from.request);
  return (
    exportOrigins(target, visiting).get(entry.from.imported) ?? `${target}#${entry.from.imported}`
  );
}

/** The names the star re-exports bring, each with every binding it reaches; `default` stays behind, as in the language. */
function starredOrigins(
  file: string,
  stars: readonly string[],
  visiting: ReadonlySet<string>,
): Map<string, Set<string>> {
  const starred = new Map<string, Set<string>>();
  for (const request of stars) {
    if (!isRelative(request)) continue;
    for (const [name, origin] of exportOrigins(resolveImport(file, request), visiting)) {
      if (name === "default") continue;
      const origins = starred.get(name) ?? new Set<string>();
      origins.add(origin);
      starred.set(name, origins);
    }
  }
  return starred;
}

/**
 * The names `file` exports, each with the module that declares its binding: `export { a as b }`
 * exports b, a default export is `default`, `export * from` brings the target's names (its default
 * stays behind, as in the language), `export * as ns` is `ns`. A name reached through two star
 * paths is one export when both paths end at the same binding and no export at all when they do
 * not, as ECMAScript resolves it. A star cycle contributes nothing on the second visit; only a
 * top-level result is cached.
 */
export function exportOrigins(
  file: string,
  visiting: ReadonlySet<string> = new Set(),
): ReadonlyMap<string, string> {
  const cached = exportOriginsByFile.get(file);
  if (cached) return cached;
  if (visiting.has(file)) return new Map();
  const inner = new Set([...visiting, file]);
  const { exports, stars } = parseModule(file, readFileSync(file, "utf8"));
  const names = new Map<string, string>();
  for (const entry of exports) names.set(entry.name, originOf(file, entry, inner));
  for (const [name, origins] of starredOrigins(file, stars, inner)) {
    if (!names.has(name) && origins.size === 1) names.set(name, [...origins][0] as string);
  }
  if (visiting.size === 0) exportOriginsByFile.set(file, names);
  return names;
}

export function exportedNames(file: string): ReadonlySet<string> {
  return new Set(exportOrigins(file).keys());
}

// An ECMAScript identifier name, so `$run` and a Unicode-letter export are symbols too.
const SYMBOL_TOKEN = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*(?:\(\))?$/u;

// A node definition wherever it sits: an id, an opening shape run (`[`, `((`, `{{`, `[/`, `[\`, `>` ...), and what follows it.
const NODE_DEFINITION = /(?<![\w"-])([A-Za-z_][\w-]*)([[({>]+[/\\]?)(?![-|])/g;

// The quoted label after a node's opening shape run, with the run that closes it; an unquoted one is the problem nodeLabels reports.
const QUOTED_LABEL = /^"([^"]*)"[/\\]?[\])}]+/;

// Edge-label text is not a node: `-->|"run()"|`, `-- "run()" -->`, `== "run()" ==>`, `-. "run()" .->`. Text-form label text holds no node or arrow character, so `a --- b["x"] --> c` is two bare links, not one label.
const EDGE_LABEL = /\|[^|\n]*\||(?:--|==|-\.)\s[^\n[\](){}|>=.-]+\s(?:-->|---|==>|===|\.->|\.-)/g;

// The flowchart header alone is dropped, not its whole line: `flowchart LR; a["x"]` defines a node.
const FLOWCHART_HEADER = /^\s*(?:flowchart|graph)(?:\s+(?:TB|TD|BT|LR|RL))?\b\s*;?/;

/**
 * `text` with every edge-label span blanked to spaces, offsets kept. A `|` or
 * arrow inside a quoted label is label text, so the spans are found on a copy
 * whose quoted contents are masked, then blanked in the original.
 */
function blankEdgeLabels(text: string): string {
  // Regex offsets are UTF-16 indices; slicing the string keeps that unit, where a
  // code-point array would shift every span after an astral character.
  const masked = text.replace(/"[^"\n]*"/g, (quoted) => `"${"_".repeat(quoted.length - 2)}"`);
  let blanked = text;
  for (const match of masked.matchAll(EDGE_LABEL)) {
    const end = match.index + match[0].length;
    blanked = `${blanked.slice(0, match.index)}${" ".repeat(match[0].length)}${blanked.slice(end)}`;
  }
  return blanked;
}

/** The quoted labels of a mermaid block's nodes; an unquoted label is reported, since the pins cannot read it. */
export function nodeLabels(mermaid: string): { labels: string[]; problems: string[] } {
  const labels: string[] = [];
  const problems: string[] = [];
  const reportedLines = new Set<number>();
  const headed = FLOWCHART_HEADER.test(mermaid)
    ? mermaid.replace(FLOWCHART_HEADER, "")
    : mermaid.split("\n").slice(1).join("\n");
  // A `%%` line is a Mermaid comment: a node written there is not drawn, so it is not checked.
  // Blanking keeps every offset, so a reported line is read back from `drawn` as written.
  const drawn = headed
    .split("\n")
    .map((line) => (line.trimStart().startsWith("%%") ? "" : line))
    .join("\n");
  const body = blankEdgeLabels(drawn);
  const quotedSpans = [...body.matchAll(/"[^"]*"/g)].map(
    (span) => [span.index, span.index + span[0].length] as const,
  );
  for (const match of body.matchAll(NODE_DEFINITION)) {
    if (quotedSpans.some(([start, end]) => match.index > start && match.index < end)) continue;
    const rest = body.slice(match.index + match[0].length);
    const quoted = rest.match(QUOTED_LABEL);
    if (quoted === null) {
      const lineStart = body.lastIndexOf("\n", match.index) + 1;
      if (!reportedLines.has(lineStart)) {
        reportedLines.add(lineStart);
        const line = drawn.slice(lineStart).split("\n")[0] ?? "";
        problems.push(
          `node "${line.trim()}" has an unquoted label\n  quote it so the pins can read it`,
        );
      }
      continue;
    }
    labels.push(quoted[1] ?? "");
  }
  return { labels, problems };
}

export interface PageCheckOptions {
  /** The repository root the label paths are relative to. */
  root: string;

  /** The top-level directories a label path may start with (default: the directories under root). */
  pathRoots?: readonly string[];

  /** The URL prefix an absolute demonstration link must carry to map onto a repository file. */
  repoUrl?: string;

  /** The page's own path, for resolving relative demonstration links. */
  pagePath?: string;
}

interface CodeSegment {
  path: string;
  symbols: string[];
}

/** One `<br>` segment of a label as the grammar in the file header reads it. */
type LabelSegment = CodeSegment | { caption: string };

function defaultPathRoots(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A path starts under a top-level directory, or is a root-level file with a source or document extension (main.ts, README.md). */
function pathTokenPattern(pathRoots: readonly string[]): RegExp {
  const rootFile = `[\\w.-]+(?:${[...SOURCE_EXTENSIONS, ".md", ".yml", ".yaml", ".json"].map(escapeRe).join("|")})`;
  return new RegExp(`^(?:(?:${pathRoots.map(escapeRe).join("|")})/[\\w./-]*|${rootFile})$`);
}

function readLabel(label: string, pathToken: RegExp): LabelSegment[] {
  const segments: LabelSegment[] = [];
  let bound: string | undefined;
  for (const segment of label.split("<br>")) {
    const tokens = segment
      .trim()
      .split(/[\s,]+/)
      .filter((token) => token !== "");
    const [head] = tokens;
    if (head !== undefined && pathToken.test(head)) {
      bound = head;
      segments.push({ path: head, symbols: tokens.slice(1) });
    } else if (bound === undefined) {
      segments.push({ caption: segment });
    } else {
      segments.push({ path: bound, symbols: tokens });
    }
  }
  return segments;
}

/** A missing path is reported once per label, so the symbols listed after it in later segments add nothing. */
function codeProblems(
  label: string,
  segment: CodeSegment,
  root: string,
  missing: Set<string>,
): string[] {
  const file = resolve(root, segment.path);
  if (segment.path.split("/").includes("..") || !withinRoot(root, file)) {
    return [`"${label}": ${segment.path} escapes the repository`];
  }
  const stat = statIfPresent(file);
  if (stat === undefined) {
    if (missing.has(segment.path)) return [];
    missing.add(segment.path);
    return [`"${label}": ${segment.path} does not exist`];
  }
  const problems: string[] = [];
  for (const symbol of segment.symbols) {
    if (!SYMBOL_TOKEN.test(symbol)) {
      problems.push(
        `"${label}": "${symbol}" is neither a symbol nor a path\n  after a path, a label lists only exported symbols`,
      );
      continue;
    }
    const name = symbol.replace(/\(\)$/, "");
    if (segment.path.endsWith("/") || stat.isDirectory()) {
      problems.push(`"${label}": ${segment.path} is a directory, so it exports no ${name}`);
    } else if (!exportedNames(file).has(name)) {
      problems.push(`"${label}": ${segment.path} exports no ${name}`);
    }
  }
  return problems;
}

/** Problems with one label, as `"label": problem`. */
export function labelProblems(
  label: string,
  root: string,
  pathRoots: readonly string[] = defaultPathRoots(root),
): string[] {
  const pathToken = pathTokenPattern(pathRoots);
  const problems: string[] = [];
  const missing = new Set<string>();
  for (const segment of readLabel(label, pathToken)) {
    if ("caption" in segment) {
      if (segment.caption.includes("/") || segment.caption.includes("()")) {
        problems.push(
          `"${label}": "${segment.caption.trim()}" looks like code but reads as a caption\n  a code segment starts with a path under ${pathRoots.join(", ")}`,
        );
      }
      continue;
    }
    problems.push(...codeProblems(label, segment, root, missing));
  }
  return problems;
}

/** Every BEGIN GENERATED marker needs the END marker of the same name after it; an unmatched one would hide every later diagram. */
function regionProblems(markers: readonly Marker[]): string[] {
  const problems: string[] = [];
  let open: Marker | undefined;
  for (const marker of markers) {
    if (marker.kind === "BEGIN") {
      if (open)
        problems.push(
          `line ${marker.line}: BEGIN GENERATED: ${marker.name} opens inside the region ${open.name} opened at line ${open.line}`,
        );
      open = marker;
    } else {
      if (!open)
        problems.push(`line ${marker.line}: END GENERATED: ${marker.name} closes no open region`);
      else if (open.name !== marker.name)
        problems.push(
          `line ${marker.line}: END GENERATED: ${marker.name} closes the region ${open.name} opened at line ${open.line}`,
        );
      open = undefined;
    }
  }
  if (open) problems.push(`line ${open.line}: BEGIN GENERATED: ${open.name} is never closed`);
  return problems;
}

/** The file a link addresses: no fragment, no query, percent-escapes decoded when they are valid. */
function linkFile(link: string): string {
  const bare = link.split("#")[0]?.split("?")[0] ?? "";
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

/** The repository file a demonstration link names, or a problem string. */
function resolveLink(
  link: string,
  options: PageCheckOptions,
): { file: string } | { problem: string } {
  const target = linkFile(link);
  if (/^[a-z]+:\/\//.test(target)) {
    if (options.repoUrl === undefined) {
      return {
        problem: `"${link}" is an absolute link\n  pass --repo-url <prefix> so it can be resolved`,
      };
    }
    if (!target.startsWith(options.repoUrl)) {
      return { problem: `"${link}" is not a ${options.repoUrl} link` };
    }
    const file = resolve(options.root, target.slice(options.repoUrl.length));
    if (!withinRoot(options.root, file))
      return { problem: `"${link}" resolves outside the repository` };
    return { file };
  }
  if (options.pagePath === undefined) {
    return { problem: `"${link}" is a relative link, but the page's own path is unknown` };
  }
  const file = resolve(dirname(options.pagePath), target);
  if (!withinRoot(options.root, file)) {
    return { problem: `"${link}" resolves outside the repository` };
  }
  return { file };
}

/** The concept diagrams of a page: the mermaid fences outside generated regions. */
function conceptFences(page: Page): Fence[] {
  return page.fences.filter((fence) => fence.mermaid && !fence.generated);
}

function nodeProblems(page: Page, root: string, pathRoots: readonly string[]): string[] {
  const problems: string[] = [];
  for (const fence of page.fences) {
    if (!fence.mermaid) continue;
    const nodes = nodeLabels(fence.body);
    problems.push(...nodes.problems);
    for (const label of nodes.labels) {
      problems.push(...labelProblems(label, root, pathRoots));
    }
  }
  return problems;
}

function linkProblems(at: string, links: readonly string[], options: PageCheckOptions): string[] {
  const problems: string[] = [];
  for (const link of links) {
    const resolved = resolveLink(link, options);
    if ("problem" in resolved) {
      problems.push(`${at}: ${resolved.problem}`);
      continue;
    }
    const stat = statIfPresent(resolved.file);
    if (stat === undefined) {
      problems.push(`${at}: "${link}" names a file that does not exist`);
    } else if (stat.isDirectory()) {
      problems.push(`${at}: "${link}" names a directory, not a test or scenario file`);
    }
  }
  return problems;
}

function demonstrationProblems(page: Page, options: PageCheckOptions): string[] {
  const problems: string[] = [];
  // One demonstration line proves one diagram: two fences under one heading need two lines.
  const claimed = new Set<number>();
  for (const fence of conceptFences(page)) {
    const sectionEnd = page.headings.find((line) => line > fence.end) ?? Number.POSITIVE_INFINITY;
    const demo = page.demonstrations.find(
      ({ line }) => line > fence.end && line < sectionEnd && !claimed.has(line),
    );
    const at = `line ${fence.line}`;
    if (demo === undefined) {
      problems.push(`${at}: the diagram has no "${DEMONSTRATED}" line before the next heading`);
      continue;
    }
    claimed.add(demo.line);
    if (demo.links.length === 0) {
      problems.push(`${at}: the "${DEMONSTRATED}" line links nothing`);
    }
    problems.push(...linkProblems(at, demo.links, options));
  }
  return problems;
}

/**
 * Every problem in one page: a node naming a missing path or an unexported
 * symbol, a concept diagram without its "Demonstrated by:" line before the
 * next heading, or a demonstration link that does not resolve to a file.
 */
export function diagramProblems(markdown: string, options: PageCheckOptions): string[] {
  const pathRoots = options.pathRoots ?? defaultPathRoots(options.root);
  const page = readPage(markdown);
  return [
    ...regionProblems(page.markers),
    ...nodeProblems(page, options.root, pathRoots),
    ...demonstrationProblems(page, options),
  ];
}

/** The concept diagrams and demonstration lines a page carries. */
export function conceptCounts(markdown: string): { diagrams: number; demonstrations: number } {
  const page = readPage(markdown);
  return { diagrams: conceptFences(page).length, demonstrations: page.demonstrations.length };
}

interface CliOptions extends PageCheckOptions {
  pagePath: string;
  expectDiagrams?: number;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let root = process.cwd();
  let page: string | undefined;
  let repoUrl: string | undefined;
  let expectDiagrams: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string => {
      const next = argv[++i];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      return next;
    };
    if (arg === "--root") root = resolve(value());
    else if (arg === "--page") page = resolve(value());
    else if (arg === "--repo-url") repoUrl = value();
    else if (arg === "--expect-diagrams") {
      const count = value();
      if (!/^\d+$/.test(count)) throw new UsageError("--expect-diagrams needs a whole number");
      expectDiagrams = Number(count);
    } else throw new UsageError(`unknown argument: ${arg}`);
  }
  if (page === undefined) throw new UsageError("--page is required");
  return { root, pagePath: page, repoUrl, expectDiagrams };
}

if (import.meta.main) {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof UsageError ? error.message : `broken: ${String(error)}`);
    process.exit(2);
  }
  try {
    const pageLabel = pathLabel(options.root, options.pagePath);
    if (statIfPresent(options.pagePath) === undefined) {
      console.error(`broken: ${pageLabel} does not exist`);
      process.exit(2);
    }
    const markdown = readFileSync(options.pagePath, "utf8");
    const problems = diagramProblems(markdown, options);
    const counts = conceptCounts(markdown);
    if (options.expectDiagrams !== undefined && counts.diagrams !== options.expectDiagrams) {
      problems.push(
        `expected ${options.expectDiagrams} concept diagrams, found ${counts.diagrams}\n  change --expect-diagrams only when a diagram was added or removed on purpose`,
      );
    }
    if (counts.demonstrations !== counts.diagrams) {
      problems.push(
        `${counts.diagrams} concept diagrams but ${counts.demonstrations} "${DEMONSTRATED}" lines\n  one line per diagram`,
      );
    }
    if (problems.length > 0) {
      const count = `${problems.length} problem${problems.length === 1 ? "" : "s"}`;
      console.error(`${problems.join("\n")}\nrefused: ${count} in ${pageLabel}`);
      process.exit(1);
    }
    const diagrams = `${counts.diagrams} concept diagram${counts.diagrams === 1 ? "" : "s"}`;
    console.log(`ok: ${pageLabel} names real code\n  ${diagrams}`);
  } catch (error) {
    console.error(`broken: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
