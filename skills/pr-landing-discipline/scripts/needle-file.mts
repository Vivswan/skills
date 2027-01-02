#!/usr/bin/env bun
// The session's typed needle file, written from the machine's own sources, so nobody types an
// identifier into a file and every machine gets its own list. A value never prints: the step
// lines carry counts by kind, the closing block the count and the file's sha256.

import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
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
import { GIT_ENV_CLEARED, quoted, readInput, shown, UTF8 } from "./util.mts";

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

/** A label of letters alone, in any script, each letter with the marks it carries: an ordinary word as often as not, so no host needle. */
const WORD = /^(?:\p{L}\p{M}*)+$/u;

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
  "        a closing block: ok with the count and the file's sha256",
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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // ENOENT is also what a program on PATH whose interpreter is gone raises: absent is only what PATH has not got.
      if (Bun.which(argv[0] ?? "") === null) return { missing: true };
      broken(`${argv[0]} is on PATH and did not start`, [argv.join(" ")], "run it by hand");
    }
    broken(`${argv[0]} could not run`, [argv.join(" "), reason(error)]);
  }
  if (result.exitCode === null) {
    const signal = result.signalCode ?? "an unknown signal";
    broken(`${argv[0]} was killed by ${signal}`, [argv.join(" ")]);
  }
  return {
    missing: false,
    status: result.exitCode,
    stdout: spoken(result.stdout, argv),
    stderr: spoken(result.stderr, argv),
  };
}

/** A child's output as UTF-8 text. Bytes no UTF-8 holds are a stop, never an identity respelled with a replacement character into a needle that matches nothing. */
function spoken(bytes: Uint8Array | undefined, argv: readonly string[]): string {
  if (bytes === undefined) return "";
  try {
    return UTF8.decode(bytes);
  } catch {
    broken(`${argv[0]} printed bytes that are not UTF-8`, [argv.join(" ")]);
  }
}

/** The values of environment variables that are set and not blank, trimmed as git trims its own. */
function envValues(...keys: readonly string[]): string[] {
  return keys.map((key) => (process.env[key] ?? "").trim()).filter((value) => value !== "");
}

/** The first line a command printed when it is a handle, else null. */
function handleOf(result: Answer): string | null {
  const [first] = linesOf(result.stdout);
  return first !== undefined && HANDLE.test(first) ? first : null;
}

/** git's answer, git being the one program the command cannot do without. */
function gitRun(argv: readonly string[], overlay: Record<string, string> = {}): Answer {
  const result = run(argv, overlay);
  if (result.missing) broken("git is not on PATH", [argv.join(" ")]);
  return result;
}

/** git config's values for a key, once each, across every config git reads here: the system, the global and what it includes, the repository's. Exit 1 is the key unset. */
function gitValues(key: string): string[] {
  const argv = ["git", "config", "--get-all", key];
  const result = gitRun(argv);
  if (result.status === 1) return [];
  if (result.status !== 0) broken(`git exited ${result.status}`, [argv.join(" ")]);
  return [...new Set(linesOf(result.stdout))];
}

/** git's identity: every configured user, author, and committer name and email, and the identities the environment sets, which git uses ahead of the config, EMAIL being its last fallback for the address. */
function gitSource(): Gathered {
  const names = new Set([
    ...gitValues("user.name"),
    ...gitValues("author.name"),
    ...gitValues("committer.name"),
    ...envValues("GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"),
  ]);
  const emails = new Set([
    ...gitValues("user.email"),
    ...gitValues("author.email"),
    ...gitValues("committer.email"),
    ...envValues("GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL", "EMAIL"),
  ]);
  const entries = [
    ...[...names].map((value) => entryOf("name", value)),
    ...[...emails].map((value) => entryOf("email", value)),
  ];
  if (entries.length === 0) return { label: "git", entries, none: "no identity set" };
  return { label: "git", entries };
}

/** The home path and the host name. The login name is left out: on a shared or container machine it is an ordinary word (ubuntu, runner, root), and the home path carries it. */
function machineSource(): Gathered {
  const entries: NeedleEntry[] = [];
  // A trailing slash is no part of the path, and would hide the bare path from the needle.
  const home = (process.env.HOME ?? "").replace(/\/+$/, "");
  // The filesystem root, left empty by that, is no home: as a needle it would meet every path.
  if (home !== "") entries.push(entryOf("path", home));
  const argv = ["uname", "-n"];
  const result = run(argv);
  if (result.missing || result.status !== 0) broken(`${argv.join(" ")} did not answer`);
  const [host] = linesOf(result.stdout);
  if (host !== undefined) {
    // A dotted name is a host needle whole. A label alone, the first of a dotted name or the whole
    // of a plain one, is a needle when a character that is no letter (a digit, a hyphen, an
    // underscore) makes it a machine's name. One of letters alone is an ordinary word as often as
    // not (main, dev, runner), met in prose, code, and other machines' prompts alike, and names
    // nobody, so it is no needle. A machine's own such name goes through --extras as typed.
    const [label = ""] = host.split(".");
    if (label !== host) entries.push(entryOf("host", host));
    if (label !== "" && !WORD.test(label.normalize("NFC"))) entries.push(entryOf("host", label));
  }
  if (entries.length === 0) {
    const reason = host === undefined ? "or host name" : "and the host name is letters alone";
    return { label: "machine", entries, none: `no home path, ${reason}` };
  }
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

/** Whether the directory `dir`, which exists, sits in a git repository, wherever the command runs: a work tree, a `.git` directory, or a bare repository, which `--git-dir` answers for alike. One git refuses to read (dubious ownership) is a stop. */
function insideRepository(dir: string, what: string): boolean {
  const argv = ["git", "-C", dir, "rev-parse", "--git-dir"];
  const result = gitRun(argv, { LC_ALL: "C" });
  if (result.status === 0) return true;
  // Anchored to git's first line: a dubious-ownership message names the path, which may itself hold these words, a line break before them included.
  if (/^fatal: not a git repository\b/.test(result.stderr)) return false;
  unanswered(argv, result.status, what);
}

/** Whether `path` is a directory; a path that cannot be read is a stop. */
function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch (error) {
    broken(`${quoted(path)} could not be read`, [reason(error)]);
  }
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

/** The nearest ancestor of `path` that exists, by its real path, and the segments below it, so a link into a repository is seen before anything is made. */
function existingAncestor(path: string): { anchor: string; below: string[] } {
  const below: string[] = [];
  let present = path;
  let anchor = realpathOrNull(present);
  while (anchor === null) {
    const parent = dirname(present);
    if (parent === present) broken(`${quoted(path)} could not be resolved`);
    below.unshift(basename(present));
    present = parent;
    anchor = realpathOrNull(present);
  }
  return { anchor, below };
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

/**
 * The output path with its directory resolved, refused as a symbolic link (the file is named by
 * its own path, never through another), refused as the extras file, and refused inside any git
 * repository, the one the command runs in or another, before the directory is made: the file
 * holds what no commit may carry, and a refused run leaves nothing behind. The path itself is
 * never printed on success, since it may sit under the home path the file holds. Both paths
 * arrive read as the OS opens them, so the extras file is compared by its real path alone.
 */
function outsideRepository(out: string, extras: string | null): string {
  const { anchor, below } = existingAncestor(dirname(out));
  if (!isDirectory(anchor)) usage(`--out ${quoted(out)} sits under a file, not a directory`);
  const real = join(anchor, ...below, basename(out));
  if (isLink(real)) usage(`--out ${quoted(out)} is a symbolic link, so name the file itself`);
  if (extras !== null && realpathOrNull(extras) === real)
    usage(`--out ${quoted(out)} is the --extras file, which the write would replace`);
  if (insideRepository(anchor, "the repository around --out"))
    usage(`--out ${quoted(out)} is inside a git repository`);
  try {
    mkdirSync(dirname(real), { recursive: true, mode: 0o700 });
  } catch (error) {
    broken(`the directory of --out ${quoted(out)} could not be made`, [reason(error)]);
  }
  return real;
}

/**
 * The file written whole inside a private directory made for this run alone, then put under its
 * own name by a rename, readable by its owner alone: no name beside the output is guessable, so
 * nothing planted there is followed. A failed write or rename takes the directory with it, so no
 * copy of the identifiers stays behind. Once the file is in place, the empty directory staying
 * behind is a warning and not a stop, since the run did what it says. The warning carries the
 * error's code alone, since its message names the path.
 */
function writeNeedleFile(out: string, text: string): void {
  let made: string | null = null;
  try {
    made = mkdtempSync(join(dirname(out), ".needle-file-"));
    const partial = join(made, basename(out));
    writeFileSync(partial, text, { mode: 0o600 });
    renameSync(partial, out);
  } catch (error) {
    if (made !== null) rmSync(made, { recursive: true, force: true });
    broken(`${quoted(out)} could not be written`, [reason(error)]);
  }
  try {
    rmSync(made, { recursive: true, force: true });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "no code";
    console.error(`warning: the run's directory beside the file could not be removed, ${code}`);
  }
}

/**
 * The path as the OS will open it, absolute, every directory on the way followed through its
 * link before a `..` climbs from it: a lexical `..` after a link names the link's own parent, and
 * the grep would then open a file the rebuild never wrote. The last segment is kept as named, so
 * a link there is still seen. A spelling that names a directory (`/`, a trailing `/` or `..`), or
 * that climbs with `..` from what is no directory (missing, a file, a dangling link), is usage,
 * since the OS would open no file by it and a lexical climb would name another file.
 */
function physical(flag: string, path: string): string {
  const given = path.startsWith("/") ? path : `${process.cwd()}/${path}`;
  const segments = given.split("/").filter((segment) => segment !== "" && segment !== ".");
  const last = segments.pop();
  if (last === undefined || last === ".." || /\/\.?$/.test(given))
    usage(`${flag} ${quoted(path)} names no file`);
  let current = "/";
  for (const segment of segments) {
    if (segment !== "..") {
      current = realpathOrNull(join(current, segment)) ?? join(current, segment);
      continue;
    }
    if (realpathOrNull(current) === null || !isDirectory(current))
      usage(`${flag} ${quoted(path)} climbs with .. from what is not a directory`);
    current = dirname(current);
  }
  return join(current, last);
}

function parseOptions(argv: readonly string[]): Options {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    process.exit(EXIT_OK);
  }

  const flags: Flags = readFlags(argv, FLAGS, [], usage);
  const out = flags.out ?? process.env[NEEDLE_FILE];
  if (out === undefined || out === "") usage(`--out is required when ${NEEDLE_FILE} is not set`);
  return {
    out: physical("--out", out),
    extras: flags.extras === undefined ? null : physical("--extras", flags.extras),
  };
}

/** The repository the command runs in, a work tree, a `.git` directory, or a bare one, is read once before anything else: one git refuses to read (dubious ownership) would leave the identity read short, so it is a stop. */
function requireReadableRepository(): void {
  insideRepository(".", "the repository");
}

function main(argv: readonly string[]): number {
  const options = parseOptions(argv);
  requireReadableRepository();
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
  console.log(closing("ok", `${plural(entries.length, "needle")} written`, [`sha256 ${sha256}`]));
  return EXIT_OK;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  broken("the run stopped on an error nothing above names", [reason(error)]);
}
