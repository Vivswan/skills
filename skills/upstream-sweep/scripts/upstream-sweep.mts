#!/usr/bin/env bun
// What changed upstream since we last looked, as facts for the agent to judge. Two commands,
// one run: `upstream` reads the account's pull requests and issues closed in repositories it does
// not own since the watermark, up to --until when one bounds the window, with where each fix ships
// and where our code names it, and the account's forks branch by branch; `repo` reads what the
// repository at --root pins, each against the latest, and every upstream item a comment names.
// `mark` saves the watermark once the owner accepts a report, with the items whose fix has not
// shipped, read again next run. The script collects and prints; the skill page holds the judgment.

import { statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ghRunner, loginOf, Stop, SystemFailure } from "./sweep/gh.mts";
import { renderRepo, renderUpstream, shownIso } from "./sweep/lines.mts";
import { sweepRepo } from "./sweep/repo.mts";
import {
  isIsoDate,
  isItemKey,
  readWatermark,
  type Watermark,
  WatermarkShape,
  watermarkPath,
  writeWatermark,
} from "./sweep/state.mts";
import { type Closing, closing, listed, plural } from "./sweep/text.mts";
import { sweepUpstream } from "./sweep/upstream.mts";

/** The exit of a wrong invocation: a flag, value, path, or window, or no watermark and no --since. */
const EXIT_USAGE = 2;

/** The exit of a run that cannot go on: refused with no reading, or broken on gh or the system. */
const EXIT_BLIND = 3;

/** The command forms; upstream's breaks before its last flags, the rest aligned under the first. */
const SYNOPSIS = {
  upstream: [
    "upstream-sweep.mts upstream [--since <iso>] [--until <iso>] [--trace <dir>]...",
    "                            [--pre-release] [--json]",
  ].join("\n"),
  repo: "upstream-sweep.mts repo [--root <dir>] [--pre-release] [--json]",
  mark: "upstream-sweep.mts mark <iso> [--waiting <owner/repo#N>]...",
} as const;

/** Every form under one `usage:`, each line after the first aligned under the first form. */
const FORMS = Object.values(SYNOPSIS).join("\n").replaceAll("\n", "\n       ");

/** The --help block: the forms, the flag table, then prints: and exits:, one item per line. */
const USAGE = [
  `usage: ${FORMS}`,
  "  upstream         our items closed upstream since the watermark, then our forks branch by branch",
  "  repo             what the repository pins against the latest, and every upstream item it names",
  "  mark             save <iso>, the time an upstream run's mark line named, as the next watermark",
  "  --since <iso>    the window's start (default: the saved watermark)",
  "  --until <iso>    the window's end, which the mark then takes (default: the run's start)",
  "  --trace <dir>    a local tree to grep for each item, repeatable",
  "  --pre-release    a pre-release counts as shipping a fix, or as the latest",
  "  --root <dir>     the repository (default: the current directory)",
  "  --waiting <key>  an item whose fix has not shipped or was not judged, as owner/repo#N, repeatable",
  "  --json           the document instead of the lines, for upstream and repo",
  "  PYPI_URL=<url>   a PyPI mirror's JSON API (default: https://pypi.org/pypi)",
  "  --help, -h       print this block",
  "prints: upstream: the window and its control, a block per item and per fork, then the closing block",
  "        repo: each pin listed with its latest, each upstream item checked, then the closing block",
  "        mark: the closing block, with the watermark's path",
  "        upstream's and repo's closing block: ok with the counts, then the blind lines",
  "        upstream's closing block ends on the mark command, or on the two halves of a cut window",
  "exits:  0  ok, a reading taken or the watermark saved",
  "        2  usage, a wrong flag, value, path, or window, or no watermark saved and no --since",
  "        3  refused, no reading can be taken from what was read",
  "        3  broken, gh could not run or answer a needed call, or the system refused a read or write",
].join("\n");

/** The flags upstream takes, in parseArgs's shape. */
const UPSTREAM_FLAGS = {
  since: { type: "string" },
  until: { type: "string" },
  trace: { type: "string", multiple: true },
  "pre-release": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** The flags repo takes. */
const REPO_FLAGS = {
  root: { type: "string" },
  "pre-release": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** The flags mark takes. */
const MARK_FLAGS = {
  waiting: { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
} as const;

type Command = keyof typeof SYNOPSIS;

/** The step after a watermark that cannot be used: mark writes the file whole without reading it. */
const MARK_REWRITES = "rewrite it with upstream-sweep.mts mark <iso>, or delete it";

/** The fact a run ends on when a read or write it did not name failed on the system. */
const REFUSED_RUN = "the run stopped on a read or write the system refused";

/** The stat errors that mean a flag's path names no directory: nothing there, a file in the way, a link that loops. */
const NO_DIRECTORY = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/** The advice parseArgs appends to an unknown option: no positional here starts with a dash, so it never applies. */
const POSITIONAL_ADVICE = /\. To specify a positional argument starting with a '-'.*$/s;

/** The flags a command declares: parseArgs's option shape, with the short alias and the repeat allowed. */
type FlagTable = Readonly<
  Record<
    string,
    { readonly type: "string" | "boolean"; readonly multiple?: boolean; readonly short?: string }
  >
>;

/** What a usage block carries beyond its fact: the command's form alone, reasons, and a next step of its own. */
interface Wrong {
  readonly form?: Command;
  readonly detail?: readonly string[];
  readonly next?: string;
}

/** A wrong invocation: the fact, its reasons, the command forms, and the next step on stderr, exit 2. */
function usage(fact: string, wrong: Wrong = {}): never {
  const forms = wrong.form === undefined ? Object.values(SYNOPSIS) : [SYNOPSIS[wrong.form]];
  const detail = [...(wrong.detail ?? []), ...forms];
  console.error(
    closing({ verdict: "usage", fact, detail, next: wrong.next ?? "rerun with --help" }),
  );
  process.exit(EXIT_USAGE);
}

/** A run that cannot go on: its closing block on stderr, exit 3. */
function stop(end: Closing): never {
  console.error(closing(end));
  process.exit(EXIT_BLIND);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether the system refused a read or write: an error that names its syscall, as EACCES on a manifest does. */
function isSystemError(error: unknown): error is NodeJS.ErrnoException {
  const named = error as NodeJS.ErrnoException;
  return (
    error instanceof Error && typeof named.code === "string" && typeof named.syscall === "string"
  );
}

/** The parser's own words for a bad option: its first line is the fact, the lines after it the reasons. */
function parserWords(error: unknown): { fact: string; detail: string[] } {
  const [first = "", ...rest] = describe(error).replace(POSITIONAL_ADVICE, "").split(/\r?\n/);
  return { fact: first.replace(/\.$/, ""), detail: rest.filter((line) => line !== "") };
}

function parsed<T extends FlagTable>(
  argv: string[],
  options: T,
  command: Command,
): ReturnType<typeof parseArgs<{ options: T; allowPositionals: true }>> {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    const words = parserWords(error);
    return usage(words.fact, { form: command, detail: words.detail });
  }
}

/** The value as an ISO date GitHub's search reads, else a usage error; a parseable date in another shape is refused too. */
function isoOrUsage(value: string, what: string, command: Command): string {
  if (!isIsoDate(value)) usage(`${what} needs an ISO date, got '${value}'`, { form: command });
  return value;
}

function help(): number {
  console.log(USAGE);
  return 0;
}

/** A directory a flag names: nothing there, a file in the way, or a looping link is usage, a look the system refused is broken. */
function directoryOf(flag: string, path: string, command: Command): void {
  try {
    if (statSync(path).isDirectory()) return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === undefined || !NO_DIRECTORY.has(code)) {
      throw new SystemFailure(`${flag} ${path} could not be read`, error);
    }
  }
  usage(`${flag} ${path} is not a directory`, { form: command });
}

/** A positional a command refuses: the first named, the rest counted, so the fact stays one line. */
function noArgument(command: Command, positionals: readonly string[]): never {
  const [first = "", ...rest] = positionals;
  const detail = rest.length === 0 ? [] : [`and ${plural(rest.length, "more argument")}`];
  usage(`${command} takes no argument, got '${first}'`, { form: command, detail });
}

/** The saved watermark, or undefined when none was saved; a file of another shape is usage, one the system refused is broken. */
function savedWatermark(): Watermark | undefined {
  try {
    return readWatermark();
  } catch (error) {
    if (error instanceof WatermarkShape) {
      usage(error.message, { form: "upstream", detail: error.detail, next: MARK_REWRITES });
    }
    throw new SystemFailure(`the watermark at ${watermarkPath()} could not be read`, error);
  }
}

/** The window's start and the waiting list: the flag, else the saved watermark. */
function watermarkOf(flag: string | undefined): Watermark {
  const saved = savedWatermark();
  if (flag !== undefined) {
    return { since: isoOrUsage(flag, "--since", "upstream"), waiting: saved?.waiting ?? [] };
  }
  if (saved === undefined) {
    usage(`no watermark saved at ${watermarkPath()}`, {
      form: "upstream",
      next: "give --since <iso> for this run, then mark the time its mark line names",
    });
  }
  return saved;
}

/**
 * The window's end: --until as an ISO date with its time, after the window's start and not in the
 * future, or null for a window that runs to the run's start. GitHub reads a day alone as the whole
 * day, so a day alone names no instant to split the window at and is refused.
 */
function untilOf(flag: string | undefined, since: string, start: string): string | null {
  if (flag === undefined) return null;

  if (!isIsoDate(flag) || !flag.includes("T")) {
    usage(`--until needs an ISO date with a time, got '${flag}'`, { form: "upstream" });
  }
  if (Date.parse(flag) <= Date.parse(since)) {
    usage(`--until ${flag} is not after the window's start`, {
      form: "upstream",
      detail: [`the window starts at ${since}`],
    });
  }
  if (Date.parse(flag) > Date.parse(start)) {
    usage(`--until ${flag} is in the future`, { form: "upstream" });
  }
  return flag;
}

function runUpstream(argv: string[]): number {
  const { values: flags, positionals } = parsed(argv, UPSTREAM_FLAGS, "upstream");
  if (flags.help === true) return help();
  if (positionals.length > 0) noArgument("upstream", positionals);

  const { since, waiting } = watermarkOf(flags.since);
  const start = new Date().toISOString();
  const until = untilOf(flags.until, since, start);
  const trace = (flags.trace ?? []).map((dir) => resolve(dir));
  for (const dir of trace) directoryOf("--trace", dir, "upstream");
  const gh = ghRunner();
  const document = sweepUpstream(gh, loginOf(gh), {
    since,
    until,
    start,
    preRelease: flags["pre-release"] === true,
    trace,
    waiting,
  });
  console.log(flags.json === true ? JSON.stringify(document, null, 2) : renderUpstream(document));
  return 0;
}

async function runRepo(argv: string[]): Promise<number> {
  const { values: flags, positionals } = parsed(argv, REPO_FLAGS, "repo");
  if (flags.help === true) return help();
  if (positionals.length > 0) noArgument("repo", positionals);

  const root = resolve(flags.root ?? ".");
  directoryOf("--root", root, "repo");
  const document = await sweepRepo(ghRunner(), { root, preRelease: flags["pre-release"] === true });
  console.log(flags.json === true ? JSON.stringify(document, null, 2) : renderRepo(document));
  return 0;
}

function runMark(argv: string[]): number {
  const { values: flags, positionals } = parsed(argv, MARK_FLAGS, "mark");
  if (flags.help === true) return help();

  const [iso, ...rest] = positionals;
  if (iso === undefined || rest.length > 0) {
    usage("mark takes one ISO date, the time an upstream run's mark line named", { form: "mark" });
  }

  const since = isoOrUsage(iso, "mark", "mark");
  const waiting: string[] = [];
  for (const key of flags.waiting ?? []) {
    if (!isItemKey(key)) usage(`--waiting needs owner/repo#N, got '${key}'`, { form: "mark" });
    if (!waiting.some((kept) => kept.toLowerCase() === key.toLowerCase())) waiting.push(key);
  }
  try {
    writeWatermark({ since, waiting });
  } catch (error) {
    stop({
      verdict: "broken",
      fact: `the watermark could not be saved at ${watermarkPath()}`,
      detail: [describe(error)],
      next: "fix what the error names, then mark again",
    });
  }
  const detail = [`since ${shownIso(since)}`];
  if (waiting.length > 0) detail.push(`waiting on ${listed(waiting)}`);
  console.log(closing({ verdict: "ok", fact: `watermark saved at ${watermarkPath()}`, detail }));
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined) usage("no command given");
  if (command === "--help" || command === "-h") return help();

  try {
    if (command === "upstream") return runUpstream(rest);
    if (command === "repo") return await runRepo(rest);
    if (command === "mark") return runMark(rest);
  } catch (error) {
    if (error instanceof Stop) stop(error.closing);
    if (isSystemError(error)) stop(new SystemFailure(REFUSED_RUN, error).closing);
    throw error;
  }
  return usage(`unknown command '${command}'`);
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
