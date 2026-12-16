// The table of registries check-name.mts reads. Adding a registry is adding one entry to
// REGISTRIES: its column, its control row, the TSV header, and `--list-registries` follow from
// the table. The readers live in readers.mts; the gaps between requests to one registry are here.

import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { Cell, Claimed, Io } from "../../core/cells.mts";
import type { Note } from "../say.mts";

// --- Self-build: as source, bundle into <skill>/.build/ and run it; as the bundle, do nothing.
// template/scripts/self-build.mts owns this block; the smoke test keeps every copy identical.

function buildPaths(source: string) {
  // An entry may sit below scripts/: the skill root is the parent of the scripts/ with the
  // manifest beside it.
  let scripts = dirname(source);
  while (basename(scripts) !== "scripts" || !existsSync(join(dirname(scripts), "package.json"))) {
    if (dirname(scripts) === scripts) {
      console.error(
        `${source}: no scripts/ directory with a package.json beside it above the script`,
      );
      process.exit(2);
    }
    scripts = dirname(scripts);
  }
  const skill = dirname(scripts);
  const built = join(skill, ".build", relative(scripts, source).replace(/\.mts$/, ".js"));
  return { scripts, skill, built };
}

function buildIsStale(scripts: string, skill: string, built: string): boolean {
  if (!existsSync(built)) return true;
  // An entry imports its siblings, and a pin bump changes the bundle, so every script and the
  // manifest count.
  const inputs = readdirSync(scripts, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".mts"))
    .map((name) => join(scripts, name));
  inputs.push(join(skill, "package.json"));
  const newest = Math.max(...inputs.map((path) => statSync(path).mtimeMs));
  return statSync(built).mtimeMs < newest;
}

function runBun(args: string[]): boolean {
  const step = spawnSync("bun", args, { stdio: ["ignore", "ignore", "pipe"] });
  if (step.status !== 0) process.stderr.write(step.stderr);
  return step.status === 0;
}

function build(source: string, scripts: string, skill: string, built: string): boolean {
  // bun build resolves installed packages only, from a node_modules beside the entry, and two
  // first runs at once must never share one: each build gets its own scratch under .build/ and
  // publishes by one rename.
  mkdirSync(join(skill, ".build"), { recursive: true });
  const scratch = mkdtempSync(join(skill, ".build", "scratch-"));
  try {
    cpSync(scripts, join(scratch, "scripts"), { recursive: true });
    copyFileSync(join(skill, "package.json"), join(scratch, "package.json"));
    const entry = join(scratch, "scripts", relative(scripts, source));
    const bundle = join(scratch, "bundle.js");
    const ok =
      runBun(["install", "--production", "--no-save", "--cwd", scratch]) &&
      runBun(["build", entry, "--target", "bun", "--outfile", bundle]);
    if (!ok) return false;
    mkdirSync(dirname(built), { recursive: true });
    renameSync(bundle, built);
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function ensureBuilt(source: string): Promise<boolean> {
  if (!source.endsWith(".mts")) return Promise.resolve(false);
  const { scripts, skill, built } = buildPaths(source);
  if (buildIsStale(scripts, skill, built) && !build(source, scripts, skill, built)) process.exit(2);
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

  /** What the control must read; any taken cell unless the column exists to see something finer. */
  controlHolds?: (cell: Cell) => boolean;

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
    label: `GitHub repository with --github-stars or more (default ${GITHUB_STARS_TAKEN_DEFAULT})`,
    takenControl: "linux",
    lookup: githubRepo,
    // A bar set above the control's own stars must not fail the instrument: a free cell naming
    // the repository proves the column saw it.
    controlHolds: (cell) =>
      cell.status === "taken" || (cell.status === "free" && cell.detail !== undefined),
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
    controlHolds: (cell) => cell.status === "taken" && cell.detail.startsWith(WIKTIONARY_FLAG),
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
    controlHolds: (cell) =>
      cell.status === "taken" &&
      ["pypi", "npm", "crates"].every((registry) =>
        new RegExp(` on (?:un)?claimed ${registry} \\(`).test(cell.detail),
      ),
    lookup: typosquat,
  },
  {
    kind: "note",
    id: "say",
    gate: true,
    label:
      "said as spelled: syllables, hard letters, doubled letters, clusters, two readings, spoken digits",
    lookup: async (_io, name) => sayAsSpelled(name),
  },
];
