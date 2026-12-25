#!/usr/bin/env bun
// What changed upstream since we last looked, as facts for the agent to judge. Two commands,
// one run: `upstream` reads the account's pull requests and issues closed in repositories it does
// not own since the watermark, with where each fix ships and where our code names it, and the
// account's forks branch by branch; `repo` reads what the repository at --root pins, each against
// the latest, and every upstream item a comment names. `mark` saves the watermark once the owner
// accepts a report, with the items whose fix has not shipped, read again next run. The script
// collects and prints; the skill page holds the judgment.

import { statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { BlindReading, GhFailure, ghRunner, loginOf } from "./sweep/gh.mts";
import { sweepRepo } from "./sweep/repo.mts";
import {
  isIsoDate,
  isItemKey,
  readWatermark,
  type Watermark,
  watermarkPath,
  writeWatermark,
} from "./sweep/state.mts";
import { renderRepo, renderUpstream } from "./sweep/table.mts";
import { sweepUpstream } from "./sweep/upstream.mts";

const EXIT_USAGE = 2;
const EXIT_BLIND = 3;

const USAGE = [
  "usage: upstream-sweep.mts upstream [--since <iso>] [--trace <dir>]... [--pre-release] [--json]",
  "       upstream-sweep.mts repo [--root <dir>] [--pre-release] [--json]",
  "       upstream-sweep.mts mark <iso> [--waiting <owner/repo#N>]...",
  "",
  "upstream  the account's pull requests and issues closed since the watermark in repositories it does",
  "          not own, plus the items the watermark carries as waiting: why each closed, where its fix",
  "          ships, where our own code names it; then every fork of the account, branch by branch,",
  "          against its upstream",
  "  --since <iso>     the window's start (default: the saved watermark; the first run gives one)",
  "  --trace <dir>     a local clone, skills folder, or dotfiles tree to grep for each item (repeatable)",
  "  --pre-release     a pre-release counts as shipping the fix",
  "repo      what the repository pins (package.json engines and dependencies through bun.lock,",
  "          pyproject.toml through uv.lock, flake.lock inputs, container image tags, hacs.json and a",
  "          Cockpit manifest.json, upstreams.yml), each against the latest, and every upstream item a",
  "          comment names, with its state today",
  "  --root <dir>      the repository (default: the current directory)",
  "  --pre-release     the latest may be a pre-release",
  "mark      save <iso> as the watermark the next upstream run starts from; the run prints the time to give",
  "  --waiting <key>   an item whose fix has not shipped, as owner/repo#N, read again next run (repeatable)",
  "  --json            the document instead of the table (upstream and repo)",
  "",
  "state: the watermark lives at $XDG_STATE_HOME/upstream-sweep/watermark.json, else under ~/.local/state",
  "       PYPI_URL names a PyPI mirror's JSON API in place of https://pypi.org/pypi",
  "exits: 0 a reading was taken",
  "       2 usage, or no watermark saved and no --since",
  "       3 blind: gh failed, a manifest does not parse, or the window or repository read nothing and the",
  "         control read nothing either",
].join("\n");

const UPSTREAM_FLAGS = {
  since: { type: "string" },
  trace: { type: "string", multiple: true },
  "pre-release": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const REPO_FLAGS = {
  root: { type: "string" },
  "pre-release": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const MARK_FLAGS = {
  waiting: { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
} as const;

/** The flags a command declares: parseArgs's option shape, with the short alias and the repeat allowed. */
type FlagTable = Readonly<
  Record<
    string,
    { readonly type: "string" | "boolean"; readonly multiple?: boolean; readonly short?: string }
  >
>;

function usage(message: string): never {
  console.error(`upstream-sweep.mts: ${message}\n\n${USAGE}`);
  process.exit(EXIT_USAGE);
}

function blind(message: string): never {
  console.error(`upstream-sweep.mts: ${message}`);
  process.exit(EXIT_BLIND);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parsed<T extends FlagTable>(
  argv: string[],
  options: T,
): ReturnType<typeof parseArgs<{ options: T; allowPositionals: true }>> {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    return usage(describe(error));
  }
}

/** The value as an ISO date GitHub's search reads, else a usage error; a parseable date in another shape is refused too. */
function isoOrUsage(value: string, what: string): string {
  if (!isIsoDate(value)) usage(`${what} needs an ISO date, got '${value}'`);
  return value;
}

function help(): number {
  console.log(USAGE);
  return 0;
}

/** The window's start and the waiting list: the flag, else the saved watermark. */
function watermarkOf(flag: string | undefined): Watermark {
  let saved: Watermark | undefined;
  try {
    saved = readWatermark();
  } catch (error) {
    usage(describe(error));
  }
  if (flag !== undefined)
    return { since: isoOrUsage(flag, "--since"), waiting: saved?.waiting ?? [] };
  if (saved === undefined) {
    usage(
      `no watermark saved at ${watermarkPath()}; give --since <iso> for this run, then save its start with: upstream-sweep.mts mark <start>`,
    );
  }
  return saved;
}

function runUpstream(argv: string[]): number {
  const { values: flags, positionals } = parsed(argv, UPSTREAM_FLAGS);
  if (flags.help === true) return help();
  if (positionals.length > 0) usage(`upstream takes no argument, got '${positionals.join(" ")}'`);

  const { since, waiting } = watermarkOf(flags.since);
  const start = new Date().toISOString();
  const trace = (flags.trace ?? []).map((dir) => resolve(dir));
  for (const dir of trace) {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      usage(`--trace ${dir}: not a directory`);
    }
  }
  const gh = ghRunner();
  const document = sweepUpstream(gh, loginOf(gh), {
    since,
    start,
    preRelease: flags["pre-release"] === true,
    trace,
    waiting,
  });
  console.log(flags.json === true ? JSON.stringify(document, null, 2) : renderUpstream(document));
  return 0;
}

async function runRepo(argv: string[]): Promise<number> {
  const { values: flags, positionals } = parsed(argv, REPO_FLAGS);
  if (flags.help === true) return help();
  if (positionals.length > 0) usage(`repo takes no argument, got '${positionals.join(" ")}'`);

  const root = resolve(flags.root ?? ".");
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    usage(`--root ${root}: not a directory`);
  }
  const document = await sweepRepo(ghRunner(), { root, preRelease: flags["pre-release"] === true });
  console.log(flags.json === true ? JSON.stringify(document, null, 2) : renderRepo(document));
  return 0;
}

function runMark(argv: string[]): number {
  const { values: flags, positionals } = parsed(argv, MARK_FLAGS);
  if (flags.help === true) return help();

  const [iso, ...rest] = positionals;
  if (iso === undefined || rest.length > 0)
    usage("mark takes one ISO date, the start an upstream run printed");

  const since = isoOrUsage(iso, "mark");
  const waiting: string[] = [];
  for (const key of flags.waiting ?? []) {
    if (!isItemKey(key)) usage(`--waiting needs owner/repo#N, got '${key}'`);
    if (!waiting.some((kept) => kept.toLowerCase() === key.toLowerCase())) waiting.push(key);
  }
  writeWatermark({ since, waiting });
  const carried = waiting.length === 0 ? "" : `, waiting on ${waiting.join(", ")}`;
  console.log(`watermark: ${since} saved at ${watermarkPath()}${carried}`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined) usage("give a command: upstream, repo, or mark");
  if (command === "--help" || command === "-h") return help();

  try {
    if (command === "upstream") return runUpstream(rest);
    if (command === "repo") return await runRepo(rest);
    if (command === "mark") return runMark(rest);
  } catch (error) {
    if (error instanceof GhFailure || error instanceof BlindReading) blind(error.message);
    throw error;
  }
  return usage(`unknown command '${command}'; give upstream, repo, or mark`);
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
