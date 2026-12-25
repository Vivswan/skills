#!/usr/bin/env bun
// The second reader of architecture.yml: the module map, spliced between the
// page's `<!-- BEGIN GENERATED: <name> (hint) -->` and `<!-- END GENERATED: <name> -->`
// markers. The agent calls it at its installed path before a change lands, and --check reports whether the map is stale.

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
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

export const DEFAULT_REGION = "architecture-map";

const SYNOPSIS = [
  "render-map.mts --page <path> [--config <architecture.yml>] [--root <dir>]",
  "  [--region <name>] [--check]",
];
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  `       ${SYNOPSIS[1]}`,
  "  --page <path>    the markdown page carrying the generated region",
  "  --config <file>  the layering declaration (default: <root>/architecture.yml)",
  "  --root <dir>     the repository root (default: cwd)",
  `  --region <name>  the generated region's name (default: ${DEFAULT_REGION})`,
  "  --check          exit 1 when the committed region differs, instead of rewriting it",
  "  --help, -h       as the first argument",
  "prints: ok: wrote <page> region <name>",
  "        ok: <page> region <name> is current",
  "        refused: <page> region <name> differs from <declaration>, under --check",
  "exits:  0  written or already current",
  "        1  drift under --check",
  "        2  usage, a missing page, no region, or an unreadable declaration",
].join("\n");

/** A wrong invocation: the catch prints the message as it is and exits 2, never as a broken block. */
class UsageError extends Error {
  constructor(fact: string) {
    super(
      [`usage: ${fact}`, ...SYNOPSIS.map((line) => `  ${line}`), "next: rerun with --help"].join(
        "\n",
      ),
    );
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

const { DEFAULT_CONFIG, readArchitecture, renderArchitectureMermaid } = await import(
  "./declaration.mts"
);
const { readPage } = await import("./page.mts");
const { pathLabel, statIfPresent } = await import("./paths.mts");

const REGION_NAME = /^[a-z0-9-]+$/;

/** A region name parsed once, by `regionName`. */
export type RegionName = string & { readonly RegionName: unique symbol };

/** The name as a RegionName, lowercase letters, digits, and dashes, or a throw naming that alphabet: a marker name is one token to the page reader, so a name with whitespace could never be found. */
export function regionName(name: string): RegionName {
  if (!REGION_NAME.test(name)) {
    throw new Error(`a region name is lowercase letters, digits, and dashes, not "${name}"`);
  }
  return name as RegionName;
}

/** Exactly one BEGIN then one END for `name`, else a throw naming the counts: a second marker pair would splice into the wrong one silently. */
export function regionBounds(
  text: string,
  name: RegionName,
): { bodyStart: number; bodyEnd: number } {
  // Only a top-level marker is a region's: one quoted in a fence or under `> ` is page text about markers.
  const markers = readPage(text).markers.filter((marker) => marker.name === name);
  const begins = markers.filter((marker) => marker.kind === "BEGIN");
  const ends = markers.filter((marker) => marker.kind === "END");
  const [begin] = begins;
  const [end] = ends;
  if (begin === undefined || end === undefined || begins.length !== 1 || ends.length !== 1) {
    throw new Error(
      `region "${name}" needs exactly one BEGIN and one END marker, found ${begins.length} and ${ends.length}`,
    );
  }
  if (end.start < begin.end) {
    throw new Error(`region "${name}" has its END marker before its BEGIN marker`);
  }
  // The body runs from the BEGIN marker's line end, before whichever line ending CommonMark allows, to the END marker's line start (its indent stays).
  const lineEnd = text.slice(begin.end).search(/\r|\n/);
  return { bodyStart: lineEnd === -1 ? text.length : begin.end + lineEnd, bodyEnd: end.start };
}

export function spliceMap(text: string, name: RegionName, map: string): string {
  const { bodyStart, bodyEnd } = regionBounds(text, name);
  return `${text.slice(0, bodyStart)}\n\`\`\`mermaid\n${map}\n\`\`\`\n${text.slice(bodyEnd)}`;
}

interface CliOptions {
  page: string;
  root: string;
  config: string;
  region: RegionName;
  check: boolean;
}

/** The region name from the command line, refused as a usage block when it is not one. */
function usageRegion(name: string): RegionName {
  try {
    return regionName(name);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

function parseArgs(argv: readonly string[]): CliOptions {
  let root = process.cwd();
  let page: string | undefined;
  let config: string | undefined;
  let region = DEFAULT_REGION;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string => {
      const next = argv[++i];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      return next;
    };
    if (arg === "--root") root = resolve(value());
    else if (arg === "--page") page = resolve(value());
    else if (arg === "--config") config = resolve(value());
    else if (arg === "--region") region = value();
    else if (arg === "--check") check = true;
    else throw new UsageError(`unknown argument: ${arg}`);
  }
  if (page === undefined) throw new UsageError("--page is required");
  return {
    page,
    root,
    config: config ?? join(root, DEFAULT_CONFIG),
    region: usageRegion(region),
    check,
  };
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
    const pageLabel = pathLabel(options.root, options.page);
    const configLabel = pathLabel(options.root, options.config);
    if (statIfPresent(options.page) === undefined) {
      console.error(`broken: ${pageLabel} does not exist`);
      process.exit(2);
    }
    const current = readFileSync(options.page, "utf8");
    const map = renderArchitectureMermaid(readArchitecture(options.config, configLabel));
    const next = spliceMap(current, options.region, map);
    if (next === current) {
      console.log(`ok: ${pageLabel} region ${options.region} is current`);
    } else if (options.check) {
      console.error(
        `refused: ${pageLabel} region ${options.region} differs from ${configLabel}\nnext: run without --check to rewrite it`,
      );
      process.exit(1);
    } else {
      writeFileSync(options.page, next);
      console.log(`ok: wrote ${pageLabel} region ${options.region}`);
    }
  } catch (error) {
    console.error(`broken: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
