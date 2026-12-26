// The table of registries check-name.mts reads. Adding a registry is adding one entry to
// REGISTRIES: its column, its control row, the TSV header, and `--list-registries` follow from
// the table. The readers live in readers.mts; the gaps between requests to one registry are here.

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
import type { Cell, Claimed, Io } from "../../core/cells.mts";
import type { Note } from "../say.mts";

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

const { sayAsSpelled } = await import("../say.mts");
const { cratesQueue, typosquat } = await import("../typosquat.mts");
const {
  arxiv,
  bluesky,
  DNS_TAKEN_CONTROL,
  dockerHub,
  domain,
  GITHUB_STARS_TAKEN_DEFAULT,
  githubRepo,
  githubUser,
  homebrew,
  huggingFace,
  lookup404,
  mavenCentral,
  urban,
  WIKTIONARY_FLAG,
  wiktionary,
} = await import("./readers.mts");

export type Registry = {
  /** check-name.mts runs the taken control on every column of this kind. */
  kind: "registry";

  /** The column name, and the id `--registries` selects by. */
  id: string;

  /** The human name, shown by `--list-registries` alone; the TSV header and the JSON use the id. */
  label: string;

  /** A name known to be taken there: the row that proves the column reads before a free is trusted. */
  takenControl: string;

  /** What the taken control must read when the column exists to see something finer than any taken cell: the predicate, and what it asks for in the words the closing block prints. */
  finerControl?: { readonly holds: (cell: Cell) => boolean; readonly requires: string };

  /** Runs on every name whatever `--registries` selects: the page's gates read these columns. */
  gate?: true;

  /** The reader; `claimed` is the typosquat column's, and every other reader ignores it. */
  lookup: (io: Io, name: string, claimed: Claimed) => Promise<Cell>;
};

/** One column per top-level domain the run asks for, each its own registry; `id` is the pattern `--list-registries` shows, and each generated column is `dns-<tld>`. */
export type DomainFamily = {
  kind: "domains";
  id: string;
  label: string;
  takenControl: string;
  forTld: (tld: string) => Registry;
};

/** A column that reads the name itself and answers a note: no registry, so no control. */
export type NoteColumn = {
  kind: "note";
  id: string;
  label: string;
  gate?: true;
  lookup: (io: Io, name: string) => Promise<Note>;
};

export type Column = Registry | NoteColumn;

export type RegistryEntry = Registry | DomainFamily | NoteColumn;

/** arXiv's export API asks for one request every three seconds. */
export const ARXIV_GAP_MS = 3_000;

/** GitHub's search limit is 30 a minute with a token. */
export const GITHUB_SEARCH_GAP_MS = 2_000;

/** GitHub's search limit is 10 a minute without a token. */
export const GITHUB_SEARCH_GAP_ANONYMOUS_MS = 6_000;

/** crates.io's crawler policy: one request a second. */
export const CRATES_GAP_MS = 1_000;

function packageRegistry(
  id: string,
  label: string,
  takenControl: string,
  detail: string,
  url: (lower: string) => string,
): Registry {
  return {
    kind: "registry",
    id,
    label,
    takenControl,
    lookup: (io, name) => lookup404(io, url(name.toLowerCase()), detail),
  };
}

/** The taken controls were taken on the day each entry was written; a registry that drops one shows up as a failed instrument, and the entry gets a new control. */
export const REGISTRIES: readonly RegistryEntry[] = [
  packageRegistry(
    "pypi",
    "PyPI package",
    "requests",
    "pypi package",
    (lower) => `https://pypi.org/pypi/${lower}/json`,
  ),
  packageRegistry(
    "npm",
    "npm package",
    "react",
    "npm package",
    (lower) => `https://registry.npmjs.org/${lower}`,
  ),
  {
    kind: "registry",
    id: "crates",
    label: "crates.io crate",
    takenControl: "serde",
    // One request a second to crates.io, the typosquat ranking's pages in the same line.
    lookup: (io, name) =>
      cratesQueue(io.cratesGapMs, () =>
        lookup404(
          io,
          `https://crates.io/api/v1/crates/${name.toLowerCase()}`,
          "crate",
          io.cratesGapMs,
        ),
      ),
  },
  {
    kind: "registry",
    id: "homebrew",
    label: "Homebrew formula or cask, aliases and old names included",
    // wget: a formula in the index on 2026-10-12.
    takenControl: "wget",
    lookup: homebrew,
  },
  {
    kind: "registry",
    id: "docker",
    label: "Docker Hub user or organization",
    // library: the official images organization, read 308 on 2026-10-12.
    takenControl: "library",
    lookup: dockerHub,
  },
  {
    kind: "registry",
    id: "maven",
    label: "Maven Central artifact id",
    // junit: 31 artifacts on 2026-10-12.
    takenControl: "junit",
    lookup: mavenCentral,
  },
  {
    kind: "registry",
    id: "hf",
    label: "Hugging Face user or organization",
    takenControl: "google",
    lookup: huggingFace,
  },
  {
    kind: "registry",
    id: "github-user",
    label: "GitHub handle",
    takenControl: "torvalds",
    lookup: githubUser,
  },
  {
    kind: "registry",
    id: "github-repo",
    label: `GitHub repository with --github-stars or more (default: ${GITHUB_STARS_TAKEN_DEFAULT})`,
    takenControl: "linux",
    lookup: githubRepo,
    // A bar set above the control's own stars must not fail the instrument: a free cell naming
    // the repository proves the column saw it.
    finerControl: {
      holds: (cell) =>
        cell.status === "taken" || (cell.status === "free" && cell.detail !== undefined),
      requires: "the repository seen",
    },
  },
  {
    kind: "registry",
    id: "bluesky",
    label: "Bluesky handle under bsky.social",
    // jay.bsky.social: resolved on 2026-10-12.
    takenControl: "jay",
    lookup: bluesky,
  },
  {
    kind: "registry",
    id: "arxiv",
    label: "arXiv paper title",
    takenControl: "transformer",
    lookup: arxiv,
  },
  {
    kind: "domains",
    id: "dns-<tld>",
    label: "domain that resolves",
    takenControl: DNS_TAKEN_CONTROL,
    forTld: (tld) => ({
      kind: "registry",
      id: `dns-${tld}`,
      label: `${tld} domain that resolves`,
      takenControl: DNS_TAKEN_CONTROL,
      lookup: (io, name) => domain(io, name, tld),
    }),
  },
  {
    kind: "registry",
    id: "wiktionary",
    gate: true,
    label: "Wiktionary word, any language, offensive senses flagged",
    // The control word's offensive senses are what the column exists to see, so a label-less
    // reading of it is a failed instrument too.
    takenControl: "pajero",
    finerControl: {
      holds: (cell) => cell.status === "taken" && cell.detail.startsWith(WIKTIONARY_FLAG),
      requires: "a flagged sense",
    },
    lookup: wiktionary,
  },
  {
    kind: "registry",
    id: "urban",
    gate: true,
    label: "Urban Dictionary exact entry",
    takenControl: "yeet",
    lookup: urban,
  },
  {
    kind: "registry",
    id: "typosquat",
    gate: true,
    label: "one edit from a popular package on PyPI, npm, or crates",
    // regex, popular on all three registries, with its last letter changed: a list that misses
    // it is a failed instrument, where a control on one list would pass with the other two blind.
    takenControl: "regez",
    finerControl: {
      holds: (cell) =>
        cell.status === "taken" &&
        ["pypi", "npm", "crates"].every((registry) =>
          new RegExp(` on (?:un)?claimed ${registry} \\(`).test(cell.detail),
        ),
      requires: "a hit on all three ranking lists",
    },
    lookup: typosquat,
  },
  {
    kind: "note",
    id: "say",
    gate: true,
    label: "syllables, hard or doubled letters, clusters, two readings, spoken digits",
    lookup: async (_io, name) => sayAsSpelled(name),
  },
];
