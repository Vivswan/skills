// The architecture page as Markdown reads it: every fence, the GENERATED region
// markers, the headings, and the "Demonstrated by:" lines. check-page.mts tests
// the page through it; render-map.mts finds the region to splice through it.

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
import { basename, dirname, join, relative } from "node:path";
import type { Nodes, Paragraph, Root } from "mdast";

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

const { fromMarkdown } = await import("mdast-util-from-markdown");
const { gfmFromMarkdown } = await import("mdast-util-gfm");
const { toString: plainText } = await import("mdast-util-to-string");
const { gfm } = await import("micromark-extension-gfm");
const { visit } = await import("unist-util-visit");

export const DEMONSTRATED = "Demonstrated by:";

export interface Fence {
  /** One-based line of the opening fence. */
  line: number;

  /** One-based line of the closing fence (or the last line when the fence never closes). */
  end: number;

  /** The info string names mermaid; other fences are text the page quotes. */
  mermaid: boolean;

  /** The lines between the fence markers; a mermaid fence's body is what check-page.mts reads nodes from. */
  body: string;

  /** Between a BEGIN and an END GENERATED marker: the declaration's diagram, not the author's. */
  generated: boolean;
}

export interface Marker {
  /** BEGIN opens a region, END closes it; every fence between a BEGIN and the next END is generated, whatever its name. */
  kind: "BEGIN" | "END";

  /** The region name the marker carries, one token; render-map.mts splices the region of the name it is given. */
  name: string;

  /** One-based line of the marker. */
  line: number;

  /** Offset in the page text of the marker line's first character, indent included. */
  start: number;

  /** Offset in the page text just past the marker's last character. */
  end: number;
}

export interface Page {
  /** Every fence, whatever its language, at any depth. */
  fences: readonly Fence[];

  /** The region markers, in page order: a top-level HTML block that is one marker line. */
  markers: readonly Marker[];

  /** One-based lines of the top-level headings, ATX and Setext alike. */
  headings: readonly number[];

  /** Top-level paragraphs opening with "Demonstrated by:", each with the destinations it links. */
  demonstrations: readonly { line: number; links: string[] }[];
}

// A marker line as the renderer reads it: up to three spaces in, the name, an optional hint on BEGIN.
const MARKER = /^ {0,3}<!-- (BEGIN|END) GENERATED: (\S+?)(?: \([^)\r\n]*\))? -->[ \t]*$/;

/** A node's extent, with the offsets a splice needs. */
interface Span {
  start: { line: number; offset: number };
  end: { line: number; offset: number };
}

/** fromMarkdown positions every node, offsets included; the types leave both optional for trees built by hand. */
function positionOf(node: Nodes): Span {
  const { position } = node;
  if (position?.start.offset === undefined || position.end.offset === undefined) {
    throw new Error(`${node.type} node without a position`);
  }
  return {
    start: { line: position.start.line, offset: position.start.offset },
    end: { line: position.end.line, offset: position.end.offset },
  };
}

/** The destinations a paragraph links, a reference link through its definition. */
function linkTargets(paragraph: Paragraph, definitions: ReadonlyMap<string, string>): string[] {
  const links: string[] = [];
  visit(paragraph, (node) => {
    if (node.type === "link") links.push(node.url);
    else if (node.type === "linkReference") {
      const url = definitions.get(node.identifier);
      if (url !== undefined) links.push(url);
    }
  });
  return links;
}

/**
 * The page as Markdown reads it: a marker quoted in a fence is code, one under `> ` is quoted
 * text, and a heading or fence inside a longer fence is that fence's text, so none of them steers
 * the walk. Only a top-level marker opens or closes a region, as the renderer splices it.
 */
export function readPage(markdown: string): Page {
  const root: Root = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const definitions = new Map<string, string>();
  visit(root, "definition", (node) => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
  });
  const fences: Fence[] = [];
  const markers: Marker[] = [];
  const headings: number[] = [];
  const demonstrations: { line: number; links: string[] }[] = [];
  let generated = false;
  for (const block of root.children) {
    const { start, end } = positionOf(block);
    const marker = block.type === "html" ? MARKER.exec(block.value) : null;
    if (marker) {
      const kind = marker[1] === "BEGIN" ? "BEGIN" : "END";
      markers.push({
        kind,
        name: marker[2] ?? "",
        line: start.line,
        start: start.offset,
        end: end.offset,
      });
      generated = kind === "BEGIN";
      continue;
    }
    if (block.type === "heading") headings.push(start.line);
    if (block.type === "paragraph" && plainText(block).startsWith(DEMONSTRATED)) {
      demonstrations.push({ line: start.line, links: linkTargets(block, definitions) });
    }
    visit(block, "code", (node) => {
      const at = positionOf(node);
      fences.push({
        line: at.start.line,
        end: at.end.line,
        mermaid: node.lang === "mermaid",
        body: node.value,
        generated,
      });
    });
  }
  return { fences, markers, headings, demonstrations };
}
