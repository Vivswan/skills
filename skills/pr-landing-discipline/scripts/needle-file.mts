#!/usr/bin/env bun
// The session's typed needle file, written from the machine's own sources, so nobody types an
// identifier into a file and every machine gets its own list. A value never prints: the step
// lines carry counts by kind, the closing block the path and the file's sha256.

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readFlags, type Values } from "./flags.mts";
import {
  compareEntries,
  entryKey,
  entryLine,
  entryOf,
  KINDS,
  type Kind,
  type NeedleEntry,
  parseEntries,
} from "./needle-entries.mts";
import { GIT_ENV_CLEARED, quoted, readInput, shown } from "./util.mts";

/** Written. */
const EXIT_OK = 0;

/** A flag or a file argument was wrong. */
const EXIT_USAGE = 2;

/** A source could not be read, so nothing was written. */
const EXIT_BROKEN = 3;

/** The pointer every holder reaches the file through, and where it is written when --out is not given. */
const NEEDLE_FILE = "NEEDLE_FILE";

/** The phrases a real-data fixture or an attribution trailer carries, the same for every user. */
const PHRASES = ["measured from", "real logs", "Co-Authored-By:", "Generated with"];

/** A login as a forge spells it: one word, so a CLI's "Not logged in" is never taken for one. */
const HANDLE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The user line the Hugging Face CLI prints: `user: <name>` for a person, `user=<name> orgs=...` on one line when it detects a coding agent. */
const HF_USER = /^user[:=]\s*(\S+)/;

/** The step label column: the longest label, huggingface, plus two spaces. */
const LABEL_WIDTH = 13;

/** How text splits into lines, CRLF, a bare CR, or LF alike. */
const LINE_BREAK = /\r\n|\r|\n/;

/** The noun a count takes, by kind. */
const NOUNS: Readonly<Record<Kind, string>> = {
  name: "name",
  email: "email",
  handle: "handle",
  path: "path",
  host: "host",
  provenance: "phrase",
  figure: "figure",
};

/** The flags parseArgs reads. */
const FLAGS = { out: { type: "string" }, extras: { type: "string" } } as const;

/** The one form, as the help and the usage block print it. */
const SYNOPSIS = "needle-file.mts [--out <file>] [--extras <file>]";

/** What --help prints; the sources, the entry, and the extras file are on the skill's needle-file page. */
const USAGE = [
  `usage: ${SYNOPSIS}`,
  `  --out <file>      where the file is written, outside the repository (default: $${NEEDLE_FILE})`,
  "  --extras <file>   entries the machine cannot know, one JSON object per line: kind and value",
  "  --help, -h        this help, from any position on the line",
  "prints: one line per source with its counts by kind, never a value",
  "        a closing block: ok with the count, the path, and the file's sha256",
  "exits:  0  written",
  "        2  usage: a flag, no output path, one inside the repository, or a bad extras line",
  "        3  a source could not be read, nothing was written",
].join("\n");

type Flags = Values<typeof FLAGS>;

interface Options {
  /** Where the file is written, resolved. */
  readonly out: string;

  /** The extras file, when one is given. */
  readonly extras: string | null;
}

/** What one source gave: its entries, or the reason it gave none. */
interface Gathered {
  readonly label: string;
  readonly entries: readonly NeedleEntry[];
  readonly none?: string;
}

/** What a command that ran answered: its status, stdout, and stderr. */
interface Answer {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** A command's outcome: `missing` for a program not on PATH, else its answer. A child a signal killed is a stop inside `run`, never an outcome. */
type Run = { readonly missing: true } | ({ readonly missing: false } & Answer);

function closing(
  word: "ok" | "broken" | "usage",
  fact: string,
  detail: readonly string[] = [],
  next?: string,
): string {
  const lines = [`${word}: ${shown(fact)}`, ...detail.map((line) => `  ${shown(line)}`)];
  if (next !== undefined) lines.push(`next: ${shown(next)}`);
  return lines.join("\n");
}

/** The usage block: what is wrong, the form, and the way to the help; exit 2. */
function usage(fact: string): never {
  console.error(closing("usage", fact, [SYNOPSIS], "rerun with --help"));
  process.exit(EXIT_USAGE);
}

/** Exit 3 as the help promises: a source was not read, so nothing was written. */
function broken(fact: string, detail: readonly string[] = [], next?: string): never {
  console.error(closing("broken", fact, detail, next));
  process.exit(EXIT_BROKEN);
}

/** The stop for a tool that failed on a read it had to answer: its words are never echoed, since they can name the account or the checkout. */
function unanswered(argv: readonly string[], status: number, what: string): never {
  broken(
    `${argv[0]} exited ${status}, so ${what} could not be read`,
    [argv.join(" ")],
    "run it by hand and read what it says",
  );
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function linesOf(text: string): string[] {
  return text
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** A child's answer, run without git's repository and config locators, then `overlay`. Its stderr is read, never printed: a CLI's complaint can name the account or the checkout. */
function run(argv: readonly string[], overlay: Record<string, string> = {}): Run {
  const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1" };
  for (const key of GIT_ENV_CLEARED) delete env[key];
  Object.assign(env, overlay);
  let result: ReturnType<typeof Bun.spawnSync>;
  try {
    result = Bun.spawnSync([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { missing: true };
    broken(`${argv[0]} could not run`, [argv.join(" "), reason(error)]);
  }
  if (result.exitCode === null) {
    const signal = result.signalCode ?? "an unknown signal";
    broken(`${argv[0]} was killed by ${signal}`, [argv.join(" ")]);
  }
  return {
    missing: false,
    status: result.exitCode,
    stdout: result.stdout?.toString() ?? "",
    stderr: result.stderr?.toString() ?? "",
  };
}

/** The first line a command printed when it is a handle, else null. */
function handleOf(result: Answer): string | null {
  const [first] = linesOf(result.stdout);
  return first !== undefined && HANDLE.test(first) ? first : null;
}

/** git config's values for a key, once each, across every config git reads here: the system, the global and what it includes, the repository's. Exit 1 is the key unset. */
/** git's answer, git being the one program the command cannot do without. */
function gitRun(argv: readonly string[], overlay: Record<string, string> = {}): Answer {
  const result = run(argv, overlay);
  if (result.missing) broken("git is not on PATH", [argv.join(" ")]);
  return result;
}

function gitValues(key: string): string[] {
  const argv = ["git", "config", "--get-all", key];
  const result = gitRun(argv);
  if (result.status === 1) return [];
  if (result.status !== 0) broken(`git exited ${result.status}`, [argv.join(" ")]);
  return [...new Set(linesOf(result.stdout))];
}

function gitSource(): Gathered {
  const entries = [
    ...gitValues("user.name").map((value) => entryOf("name", value)),
    ...gitValues("user.email").map((value) => entryOf("email", value)),
  ];
  if (entries.length === 0)
    return { label: "git", entries, none: "no user.name and no user.email set" };
  return { label: "git", entries };
}

/** The home path and the host name. The login name is left out: on a shared or container machine it is an ordinary word (ubuntu, runner, root), and the home path carries it. */
function machineSource(): Gathered {
  const entries: NeedleEntry[] = [];
  const home = process.env.HOME ?? "";
  if (home !== "") entries.push(entryOf("path", home));
  const argv = ["uname", "-n"];
  const result = run(argv);
  if (result.missing || result.status !== 0) broken(`${argv.join(" ")} did not answer`);
  const [host] = linesOf(result.stdout);
  if (host !== undefined) entries.push(entryOf("host", host));
  return { label: "machine", entries };
}

/** The GitHub login. gh exits 4 when no one is logged in, an absence; any other failure is a read that did not happen, so the file is not rebuilt without the handle. */
function githubSource(): Gathered {
  const label = "github";
  const argv = ["gh", "api", "user", "--jq", ".login"];
  const result = run(argv);
  if (result.missing) return { label, entries: [], none: "gh is not installed" };
  if (result.status === 4) return { label, entries: [], none: "gh is not authenticated" };
  if (result.status !== 0) unanswered(argv, result.status, "the GitHub login");
  const login = handleOf(result);
  if (login === null) return { label, entries: [], none: "gh named no login" };
  return { label, entries: [entryOf("handle", login)] };
}

/** The user the Hugging Face CLI names: its user line in either form, else the bare first line of the older form and of huggingface-cli. */
function huggingFaceUser(result: Answer): string | null {
  const lines = linesOf(result.stdout);
  const named = lines.map((line) => HF_USER.exec(line)?.[1]).find((user) => user !== undefined);
  if (named !== undefined) return HANDLE.test(named) ? named : null;
  return handleOf(result);
}

/** The Hugging Face login, by the CLI, which owns where a token lives: "Not logged in" is an absence, any other failure a read that did not happen. */
function huggingFaceSource(): Gathered {
  const label = "huggingface";
  let argv = ["hf", "auth", "whoami"];
  let result = run(argv);
  if (result.missing) {
    argv = ["huggingface-cli", "whoami"];
    result = run(argv);
  }
  if (result.missing) return { label, entries: [], none: "hf is not installed" };
  if (result.status !== 0) {
    if (/not logged in/i.test(`${result.stdout}\n${result.stderr}`))
      return { label, entries: [], none: "hf is not logged in" };
    unanswered(argv, result.status, "the Hugging Face login");
  }
  const user = huggingFaceUser(result);
  if (user === null) return { label, entries: [], none: "hf named no user" };
  return { label, entries: [entryOf("handle", user)] };
}

function skillSource(): Gathered {
  return { label: "skill", entries: PHRASES.map((phrase) => entryOf("provenance", phrase)) };
}

function extrasSource(path: string | null): Gathered {
  const label = "extras";
  if (path === null) return { label, entries: [], none: "no --extras given" };
  const parsed = parseEntries(readInput("--extras", path, usage, broken), false);
  if ("fault" in parsed) usage(`--extras ${quoted(path)} ${parsed.fault}`);
  if (parsed.entries.length === 0) return { label, entries: [], none: "the file holds no entry" };
  return { label, entries: parsed.entries };
}

/** The counts by kind, in kind order: "2 names, 1 email". */
function counted(entries: readonly NeedleEntry[]): string {
  const counts = new Map<Kind, number>();
  for (const entry of entries) counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
  return KINDS.filter((kind) => counts.has(kind))
    .map((kind) => plural(counts.get(kind) ?? 0, NOUNS[kind]))
    .join(", ");
}

function stepLine(gathered: Gathered): string {
  const fact = gathered.none === undefined ? counted(gathered.entries) : `none, ${gathered.none}`;
  return `${gathered.label.padEnd(LABEL_WIDTH)}${fact}`;
}

/** The sources less every value holding a line break, which no line can match and the file may not carry, with a notice counting what went, so each step line counts what the file holds. */
function sound(sources: readonly Gathered[]): Gathered[] {
  let dropped = 0;
  const kept = sources.map((source) => {
    const entries = source.entries.filter((entry) => !LINE_BREAK.test(entry.value));
    dropped += source.entries.length - entries.length;
    if (entries.length === source.entries.length || entries.length > 0)
      return { ...source, entries };
    return { ...source, entries, none: "every value held a line break" };
  });
  if (dropped > 0)
    console.error(
      `warning: ${plural(dropped, "value")} holding a line break left out, none can match a line`,
    );
  return kept;
}

/** Every source's entries once each, in the file's order. */
function gathered(sources: readonly Gathered[]): NeedleEntry[] {
  const once = new Map<string, NeedleEntry>();
  for (const source of sources)
    for (const entry of source.entries) once.set(entryKey(entry), entry);
  return [...once.values()].sort(compareEntries);
}

/**
 * Every checkout of the repository the command runs in, the linked worktrees included, or none
 * outside one, git's words read in C. A repository git refuses to read (dubious ownership) is a
 * stop, since the guard below cannot be judged and the identity read would be short.
 */
function repositoryRoots(): string[] {
  const argv = ["git", "rev-parse", "--show-toplevel"];
  const result = gitRun(argv, { LC_ALL: "C" });
  if (result.status !== 0 && /not a git repository/.test(result.stderr)) return [];
  if (result.status !== 0) unanswered(argv, result.status, "the repository");

  const listing = ["git", "worktree", "list", "--porcelain", "-z"];
  const listed = gitRun(listing, { LC_ALL: "C" });
  if (listed.status !== 0) unanswered(listing, listed.status, "the repository's checkouts");
  const roots = listed.stdout
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  return [result.stdout.replace(/\n$/, ""), ...roots];
}

/** The real path of `path`, or null when nothing is there; a path that cannot be read is a stop. */
function realpathOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    broken(`${quoted(path)} could not be resolved`, [reason(error)]);
  }
}

/** The real path of `path` through its nearest ancestor that exists, so a link into the repository is seen before anything is made. */
function realPathOf(path: string): string {
  const missing: string[] = [];
  let present = path;
  let real = realpathOrNull(present);
  while (real === null) {
    const parent = dirname(present);
    if (parent === present) broken(`${quoted(path)} could not be resolved`);
    missing.unshift(basename(present));
    present = parent;
    real = realpathOrNull(present);
  }
  return join(real, ...missing);
}

/** Whether a symbolic link sits at `path`, dangling or not; a path that cannot be read is a stop. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    broken(`${quoted(path)} could not be read`, [reason(error)]);
  }
}

/** Whether `path` sits under `root`. The three-way test is deliberate, since a bare startsWith("..") would pass `/repo/..needles.jsonl`. */
function under(path: string, root: string): boolean {
  const rel = relative(root, path);
  return !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/**
 * The output path with its directory resolved, refused as a symbolic link (the file is named by
 * its own path, never through another), refused inside any checkout of the repository the command
 * runs in, and refused as the extras file, before the directory is made: the file holds what no
 * commit may carry, and a refused run leaves nothing behind.
 */
function outsideRepository(out: string, extras: string | null): string {
  const real = join(realPathOf(dirname(out)), basename(out));
  if (isLink(real)) usage(`--out ${quoted(out)} is a symbolic link, so name the file itself`);
  if (extras !== null && realpathOrNull(extras) === real)
    usage(`--out ${quoted(out)} is the --extras file, which the write would replace`);
  if (repositoryRoots().some((root) => under(real, root)))
    usage(`--out ${quoted(out)} is inside the repository this command runs in`);
  try {
    mkdirSync(dirname(real), { recursive: true, mode: 0o700 });
  } catch (error) {
    broken(`the directory of --out ${quoted(out)} could not be made`, [reason(error)]);
  }
  return real;
}

/** The file written whole under its own name by a rename, readable by its owner alone. A failed rename takes the partial file with it, so no copy of the identifiers stays behind. */
function writeNeedleFile(out: string, text: string): void {
  const partial = `${out}.${process.pid}.tmp`;
  try {
    writeFileSync(partial, text, { mode: 0o600 });
    renameSync(partial, out);
  } catch (error) {
    rmSync(partial, { force: true });
    broken(`${quoted(out)} could not be written`, [reason(error)]);
  }
}

function parseOptions(argv: readonly string[]): Options {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    process.exit(EXIT_OK);
  }

  const flags: Flags = readFlags(argv, FLAGS, [], usage);
  const out = flags.out ?? process.env[NEEDLE_FILE];
  if (out === undefined || out === "") usage(`--out is required when ${NEEDLE_FILE} is not set`);
  return { out: resolve(out), extras: flags.extras ?? null };
}

function main(argv: readonly string[]): number {
  const options = parseOptions(argv);
  const out = outsideRepository(options.out, options.extras);
  const sources = sound([
    gitSource(),
    machineSource(),
    githubSource(),
    huggingFaceSource(),
    skillSource(),
    extrasSource(options.extras),
  ]);
  const entries = gathered(sources);
  const text = `${entries.map(entryLine).join("\n")}\n`;
  writeNeedleFile(out, text);

  for (const source of sources) console.log(stepLine(source));
  const sha256 = createHash("sha256").update(text).digest("hex");
  console.log(
    closing("ok", `${plural(entries.length, "needle")} written to ${quoted(out)}`, [
      `sha256 ${sha256}`,
    ]),
  );
  return EXIT_OK;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  broken("the run stopped on an error nothing above names", [reason(error)]);
}
