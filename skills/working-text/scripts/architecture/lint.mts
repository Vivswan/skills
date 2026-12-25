#!/usr/bin/env bun
// One layering declaration (architecture.yml), two readers: this lint and the
// module map. The lint fails in both directions so the declaration cannot rot:
//   import between layers with no declared edge  -> "forbidden import", exit 1
//   declared edge no file draws                  -> "stale allowance", exit 1
//   computed import() or require()               -> exit 2, never a silently dropped edge
//
// An edge is any way one file names another: runtime imports, type-only
// imports, re-exports, `import("./x").T` in a type position, and
// `import X = require("./x")`. Only relative specifiers are edges; a path
// alias is invisible here, so the declaration names the tree, not the alias.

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
import type { Architecture } from "./declaration.mts";

const SYNOPSIS = "lint.mts [--config <architecture.yml>] [--root <dir>] [--mermaid]";
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  --config <file>  the layering declaration (default: <root>/architecture.yml)",
  "  --root <dir>     the repository root the paths are relative to (default: cwd)",
  "  --mermaid        print the module map instead of linting",
  "  --help, -h       as the first argument",
  "prints: ok: imports under <roots> match <declaration>",
  "        a problem per line, any detail under it, then refused: <n> problems",
  "exits:  0  the tree matches the declaration",
  "        1  problems: forbidden or stale edges, a file in no layer, a missing or unslashed path",
  "        2  usage, or an unreadable graph or declaration",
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

const { DEFAULT_CONFIG, layerOf, readArchitecture, renderArchitectureMermaid } = await import(
  "./declaration.mts"
);
const { isFile, pathLabel, statIfPresent, toPosix } = await import("./paths.mts");
const { importSpecifiers, resolveImport, SOURCE_EXTENSIONS } = await import("./sources.mts");

interface Edge {
  from: string;
  to: string;
}

interface DrawnEdge extends Edge {
  sites: string[];
}

/** The top-level directories the layers live in, so a file beside them outside every layer is seen. */
function scanRoots(arch: Architecture): string[] {
  const roots = new Set<string>();
  for (const paths of Object.values(arch.layers)) {
    for (const path of paths) {
      const [head] = path.split("/");
      if (head !== undefined && head !== "" && path.includes("/")) roots.add(head);
    }
  }
  return [...roots].sort();
}

function layerPathProblems(root: string, arch: Architecture): string[] {
  const problems: string[] = [];
  for (const [layer, paths] of Object.entries(arch.layers)) {
    for (const path of paths) {
      const stat = statIfPresent(join(root, path));
      if (stat === undefined) {
        problems.push(`layer ${layer} names ${path}, which does not exist`);
      } else if (!path.endsWith("/") && stat.isDirectory()) {
        // Without the slash no scan root reaches the directory, and the layer would lint as empty.
        problems.push(
          `layer ${layer} names ${path}, a directory\n  write it as ${path}/ so its files are scanned`,
        );
      }
    }
  }
  return problems;
}

function sourceFiles(root: string, arch: Architecture): string[] {
  const excluded = arch.exclude.map((pattern) => new Bun.Glob(pattern));
  const isSource = (file: string): boolean =>
    SOURCE_EXTENSIONS.some((ext) => file.endsWith(ext)) &&
    isFile(join(root, file)) &&
    !excluded.some((glob) => glob.match(file));
  const files: string[] = [];
  // A layer may own a root-level file (main.ts); no scan root reaches it, so it is seeded by name.
  for (const path of Object.values(arch.layers).flat()) {
    if (!path.includes("/") && isSource(path)) files.push(path);
  }
  for (const scanRoot of scanRoots(arch)) {
    if (statIfPresent(join(root, scanRoot)) === undefined) continue;
    for (const entry of readdirSync(join(root, scanRoot), { recursive: true, encoding: "utf8" })) {
      const file = toPosix(join(scanRoot, entry));
      if (isSource(file)) files.push(file);
    }
  }
  return files.sort();
}

function edgeName(edge: Edge): string {
  return `from ${edge.from} to ${edge.to}`;
}

/** The pair as JSON: two layer names cannot run together into another pair's key. */
function edgeKey(edge: Edge): string {
  return JSON.stringify([edge.from, edge.to]);
}

/** By the name the problems print, then by the pair, so two edges that print alike keep one order. */
function byName(a: Edge, b: Edge): number {
  const [x, y] = [edgeName(a), edgeName(b)];
  if (x !== y) return x < y ? -1 : 1;
  const [p, q] = [edgeKey(a), edgeKey(b)];
  if (p === q) return 0;
  return p < q ? -1 : 1;
}

function edgeProblems(
  arch: Architecture,
  drawn: ReadonlyMap<string, DrawnEdge>,
  configLabel: string,
): string[] {
  // An allowance written twice is one edge, so it is one finding when stale.
  const declared = new Map<string, Edge>();
  for (const [from, targets] of Object.entries(arch.edges)) {
    for (const to of targets) declared.set(edgeKey({ from, to }), { from, to });
  }
  const problems: string[] = [];
  for (const edge of [...drawn.values()].sort(byName)) {
    if (declared.has(edgeKey(edge))) continue;
    const detail = [...edge.sites, "move it or declare the edge"].map((line) => `  ${line}`);
    problems.push([`forbidden import ${edgeName(edge)}`, ...detail].join("\n"));
  }
  for (const edge of [...declared.values()].sort(byName)) {
    if (drawn.has(edgeKey(edge))) continue;
    problems.push(
      `stale allowance ${edgeName(edge)}: no file draws it\n  remove it from ${configLabel}`,
    );
  }
  return problems;
}

/**
 * The lint verdict for the tree at `root`. Empty means the declaration is
 * exactly the tree. `configLabel` is how the messages name the declaration file.
 */
export function lintArchitecture(
  root: string,
  arch: Architecture,
  configLabel = DEFAULT_CONFIG,
): string[] {
  const problems = layerPathProblems(root, arch);
  const drawn = new Map<string, DrawnEdge>();
  for (const file of sourceFiles(root, arch)) {
    const from = layerOf(arch, file);
    if (from === undefined) {
      problems.push(`${file} belongs to no layer in ${configLabel}`);
      continue;
    }
    const absolute = join(root, file);
    for (const specifier of importSpecifiers(readFileSync(absolute, "utf8"), file)) {
      const target = toPosix(relative(root, resolveImport(absolute, specifier)));
      const to = layerOf(arch, target);
      if (to === undefined) {
        problems.push(`${target} belongs to no layer in ${configLabel}\n  imported by ${file}`);
      } else if (to !== from) {
        const edge = drawn.get(edgeKey({ from, to })) ?? { from, to, sites: [] };
        edge.sites.push(`${file} imports ${target}`);
        drawn.set(edgeKey(edge), edge);
      }
    }
  }
  problems.push(...edgeProblems(arch, drawn, configLabel));
  return problems;
}

// --- CLI ---------------------------------------------------------------------

export interface CliOptions {
  root: string;
  config: string;
  mermaid: boolean;
}

export function parseArgs(argv: readonly string[]): CliOptions {
  let root = process.cwd();
  let config: string | undefined;
  let mermaid = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string => {
      const next = argv[++i];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      return next;
    };
    if (arg === "--root") root = resolve(value());
    else if (arg === "--config") config = resolve(value());
    else if (arg === "--mermaid") mermaid = true;
    else throw new UsageError(`unknown argument: ${arg}`);
  }
  return { root, config: config ?? join(root, DEFAULT_CONFIG), mermaid };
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
    const configLabel = pathLabel(options.root, options.config);
    const arch = readArchitecture(options.config, configLabel);
    if (options.mermaid) {
      console.log(renderArchitectureMermaid(arch));
      process.exit(0);
    }
    const problems = lintArchitecture(options.root, arch, configLabel);
    if (problems.length > 0) {
      const count = `${problems.length} problem${problems.length === 1 ? "" : "s"}`;
      console.error(`${problems.join("\n")}\nrefused: ${count}`);
      process.exit(1);
    }
    const roots = scanRoots(arch);
    const where =
      roots.length > 0 ? `under ${roots.join(", ")}` : "in the declared root-level files";
    console.log(`ok: imports ${where} match ${configLabel}`);
  } catch (error) {
    console.error(`broken: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
