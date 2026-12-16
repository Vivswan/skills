#!/usr/bin/env bun
// One pending review per PR, through gh. stage POSTs the comments under the head commit with no
// event, so nothing publishes until the user does. revise saves the pending review's comments,
// deletes it, and confirms none remains. It deletes only a review stage can rebuild from the
// saved file: no review body, no reply, every comment on a current line, at least one comment.

import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;
const EXIT_BROKEN = 3;
const GH_TIMEOUT_MS = 60_000;
const PR_NUMBER = /^[1-9][0-9]*$/;
const SLUG_PART = /^[A-Za-z0-9_.-]+$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const SIDES = ["LEFT", "RIGHT"] as const;
const COMMENT_KEYS = ["path", "line", "side", "body", "start_line", "start_side"];
const STRING_OPTION = { type: "string" } as const;
const HELP_OPTION = { type: "boolean", short: "h" } as const;
const OPTIONS = {
  stage: { pr: STRING_OPTION, repo: STRING_OPTION, comments: STRING_OPTION, help: HELP_OPTION },
  revise: { pr: STRING_OPTION, repo: STRING_OPTION, out: STRING_OPTION, help: HELP_OPTION },
} as const;
const CHECKOUT_FIELDS = "nameWithOwner,url";
const REVIEW_LINES = ".[] | {id, state, body} | tojson";
const COMMENT_LINES =
  ".[] | {path, start_line, start_side, line, side, body, in_reply_to_id} | tojson";
const GH_ENV: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
delete GH_ENV.CLICOLOR_FORCE;

const USAGE = [
  "usage: pending-review.mts stage --pr <n> [--repo <[host/]owner/repo>] --comments <file>",
  "       pending-review.mts revise --pr <n> [--repo <[host/]owner/repo>] --out <file>",
  "",
  "One pending review per pull request, under the account gh is logged in as.",
  "",
  "  stage    POST the comments as one pending review on the PR's head commit: no event, so",
  "           nothing publishes until the user does. A second stage while one is pending fails",
  "           (GitHub keeps one pending review per author per PR): revise first.",
  "  revise   save the pending review's comments as they are now (the user's web edits",
  "           included, each anchor's range kept) to --out, in the shape --comments takes, then",
  "           delete the review and confirm none remains. A review stage could not rebuild is",
  "           refused and left in place: one with a review body, a reply, a comment a later",
  "           push left without a line, or no comment at all.",
  "",
  "  --pr <n>                    the pull request number (required)",
  "  --repo <[host/]owner/repo>  the repository; a host sends every call there (default: the",
  "                              checkout's repository and host, GH_REPO honored, read once",
  "                              through gh repo view)",
  "  --comments <file>           stage: a JSON array of comments, each {path, line, side, body},",
  "                              plus start_line and start_side for a ranged anchor; side is",
  "                              LEFT or RIGHT",
  "  --out <file>                revise: the comments' new file, in an existing writable directory",
  "  --help, -h                  this text",
  "",
  "prints: one line on stdout: the review id and the comment count, with the commit for stage",
  "        and the saved path for revise",
  "exits:  0 done",
  "        1 refused on the evidence: no pending review, or one stage could not rebuild",
  "        2 usage: a flag, a comments file that is not that shape, an --out that cannot be new",
  "        3 a gh call failed or answered unusably (the repository read, the head SHA, the POST,",
  "          the listing, the comment read, the delete, or the confirmation), or the saved copy",
  "          could not be written or read back; after the delete the review may still be pending",
].join("\n");

type Side = (typeof SIDES)[number];
type Verb = keyof typeof OPTIONS;
type Flags = Partial<Record<"pr" | "repo" | "comments" | "out", string>> & { help?: boolean };

interface Anchor {
  readonly path: string;
  readonly line: number;
  readonly side: Side;
  readonly body: string;
}

/** A ranged anchor carries both start fields; a single-line one carries neither. */
type Range =
  | { readonly start_line: number; readonly start_side: Side }
  | { readonly start_line?: undefined; readonly start_side?: undefined };

/** One review comment in GitHub's own field names: the comments file's shape, and what revise saves. */
type Comment = Anchor & Range;

type Parsed = { ok: true; comment: Comment } | { ok: false; problem: string };

type ParsedRange = { ok: true; range: Range } | { ok: false; problem: string };

/** A repository as `owner/repo` and the host its API calls go to; null host: gh's default host. */
interface Repository {
  readonly repo: string;
  readonly host: string | null;
}

/** The PR and where it lives. A host, given with `--repo` or read from the checkout, goes on every gh api call. */
interface Target extends Repository {
  readonly pr: number;
}

interface Review {
  readonly id: number;
  readonly state: string;
  readonly body: string;
}

/** What `--repo` named; null when the checkout's repository and host are to be read from gh. */
type RepoFlag = Repository | null;

type Command =
  | { kind: "stage"; pr: number; repoFlag: RepoFlag; commentsPath: string }
  | { kind: "revise"; pr: number; repoFlag: RepoFlag; outPath: string };

function exitWith(code: number, message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function usage(message: string): never {
  return exitWith(EXIT_USAGE, `${message}\n\n${USAGE}`);
}

function refuse(message: string): never {
  return exitWith(EXIT_REFUSED, message);
}

function broken(message: string): never {
  return exitWith(EXIT_BROKEN, `BROKEN: ${message}`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSide(value: unknown): value is Side {
  return SIDES.includes(value as Side);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** A line number and a review id are both positive integers; GitHub issues neither as 0. */
function isPositiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

/** `owner/repo`, neither part `.` or `..`, which would walk the API path instead of naming a repository. */
function isRepoSlug(value: string): boolean {
  const parts = value.split("/");
  return (
    parts.length === 2 &&
    parts.every((part) => SLUG_PART.test(part) && part !== "." && part !== "..")
  );
}

/**
 * Why a path is no directory to write a new file into, or null when it is one: it must exist, be
 * a directory, and grant write and search permission; a stat the filesystem refuses counts.
 */
function directoryProblem(path: string): string | null {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path, { throwIfNoEntry: false });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOTDIR" ? "does not exist" : `cannot be used: ${errorMessage(error)}`;
  }
  if (stat === undefined) return "does not exist";
  if (!stat.isDirectory()) return "is not a directory";

  try {
    accessSync(path, constants.W_OK | constants.X_OK);
  } catch (error) {
    return `cannot be written into: ${errorMessage(error)}`;
  }
  return null;
}

/** JSON gh printed, or exit 3: a reply this program cannot read answered nothing. */
function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    broken(`${what}: not JSON: ${text.trim()}`);
  }
}

/**
 * The start fields of a ranged anchor, both or neither. LEFT and RIGHT number their lines
 * independently, so a range is ordered only when both ends sit on one side.
 */
function parseRange(value: Record<string, unknown>, anchor: Anchor): ParsedRange {
  const startLine = value.start_line ?? undefined;
  const startSide = value.start_side ?? undefined;
  if (startLine === undefined && startSide === undefined) return { ok: true, range: {} };

  if (!isPositiveInteger(startLine)) {
    return { ok: false, problem: "start_line is not a positive integer" };
  }
  if (!isSide(startSide)) {
    return { ok: false, problem: "start_side is not LEFT or RIGHT (it goes with start_line)" };
  }
  if (startSide === anchor.side && startLine >= anchor.line) {
    return { ok: false, problem: "start_line is not below line on the same side" };
  }
  return { ok: true, range: { start_line: startLine, start_side: startSide } };
}

/** The one reading of a comment, for the file stage sends and for what revise reads back from GitHub. */
function parseComment(value: unknown): Parsed {
  if (!isRecord(value)) return { ok: false, problem: "not an object" };

  const unknown = Object.keys(value).filter((key) => !COMMENT_KEYS.includes(key));
  if (unknown.length > 0) return { ok: false, problem: `unknown key ${unknown.join(", ")}` };

  const { path, line, side, body } = value;
  if (!isText(path)) return { ok: false, problem: "path is not a non-empty string" };
  if (!isPositiveInteger(line)) return { ok: false, problem: "line is not a positive integer" };
  if (!isSide(side)) return { ok: false, problem: "side is not LEFT or RIGHT" };
  if (!isText(body)) return { ok: false, problem: "body is not a non-empty string" };

  const anchor: Anchor = { path, line, side, body };
  const range = parseRange(value, anchor);
  if (!range.ok) return range;
  return { ok: true, comment: { ...anchor, ...range.range } };
}

/** The comments file, refused with the first problem named rather than left for GitHub's 422. */
function readCommentsFile(path: string): Comment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    usage(`${path}: ${errorMessage(error)}`);
  }
  if (!Array.isArray(parsed)) usage(`${path}: not a JSON array`);
  if (parsed.length === 0) usage(`${path}: holds no comment`);

  return parsed.map((entry, index) => {
    const read = parseComment(entry);
    if (!read.ok) usage(`${path}: comment ${index + 1}: ${read.problem}`);
    return read.comment;
  });
}

/**
 * gh's stdout, or exit 3 naming `what` failed: every gh failure here is a question left
 * unanswered. gh runs with NO_COLOR set and CLICOLOR_FORCE removed, since under the latter it
 * colors a JSON reply even into a pipe. On a failed request gh prints the reply on stdout, where
 * GitHub's validation details sit, so the diagnostic carries it.
 */
function gh(args: string[], what: string, input?: string): string {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    env: GH_ENV,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    input,
    timeout: GH_TIMEOUT_MS,
    maxBuffer: Number.POSITIVE_INFINITY,
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") broken(`${what}: gh not found on PATH`);
    broken(`${what}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const status =
      result.status === null ? `killed by ${result.signal}` : `exited ${result.status}`;
    const reply = result.stdout.trim();
    const details = reply === "" ? "" : `; reply: ${reply}`;
    broken(`${what}: gh ${status}: ${result.stderr.trim()}${details}`);
  }
  return result.stdout;
}

/** One `gh api` call against the target's host. */
function api(target: Target, args: string[], what: string, input?: string): string {
  const hostArgs = target.host === null ? [] : ["--hostname", target.host];
  return gh(["api", ...hostArgs, ...args], what, input);
}

/**
 * One JSON value per non-empty line of gh's output: what `| tojson` at the end of a --jq filter
 * prints, whatever gh's own object formatting is, and with `--paginate` over every page.
 */
function jsonLines(text: string, what: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => parseJson(line, what));
}

function pullPath(target: Target): string {
  return `repos/${target.repo}/pulls/${target.pr}`;
}

/** The checkout's repository and host, read once, so inference never falls back to gh's default host. */
function checkoutRepository(): Repository {
  const what = "the repository read";
  const reply = parseJson(gh(["repo", "view", "--json", CHECKOUT_FIELDS], what), what);
  if (!isRecord(reply) || !isText(reply.nameWithOwner) || !isText(reply.url)) {
    broken(`${what}: answered without nameWithOwner and url: ${JSON.stringify(reply)}`);
  }
  if (!isRepoSlug(reply.nameWithOwner)) {
    broken(`${what}: nameWithOwner ${reply.nameWithOwner} is not owner/repo`);
  }

  let host: string;
  try {
    host = new URL(reply.url).hostname;
  } catch {
    broken(`${what}: url ${reply.url} is not a URL`);
  }
  if (!isText(host)) broken(`${what}: url ${reply.url} names no host`);
  return { repo: reply.nameWithOwner, host };
}

/**
 * Every review on the PR, with its state and body (GitHub sends a string or null). `--paginate`:
 * a busy PR spreads its reviews over pages, and the pending one can sit on a later page.
 */
function reviews(target: Target, what: string): Review[] {
  const path = `${pullPath(target)}/reviews`;
  const lines = jsonLines(api(target, ["--paginate", path, "--jq", REVIEW_LINES], what), what);
  return lines.map((record) => {
    if (!isRecord(record) || !isPositiveInteger(record.id) || typeof record.state !== "string") {
      broken(`${what}: printed ${JSON.stringify(record)}, not a review`);
    }
    const body = record.body ?? "";
    if (typeof body !== "string") {
      broken(`${what}: review ${record.id} has a body that is not text: ${JSON.stringify(body)}`);
    }
    return { id: record.id, state: record.state, body };
  });
}

/** The caller's pending reviews: GitHub lists a pending review for its author alone. */
function pendingReviews(target: Target, what: string): Review[] {
  return reviews(target, what).filter((review) => review.state === "PENDING");
}

/**
 * The pending review's comments as GitHub holds them now, each anchor's range kept: position
 * alone would collapse a ranged comment to one line. A reply, or a comment a later push left
 * without a current line, is refused, since stage can post neither.
 */
function readPendingComments(target: Target, id: number): Comment[] {
  const what = `the comment read of pending review ${id}`;
  const path = `${pullPath(target)}/reviews/${id}/comments`;
  const lines = jsonLines(api(target, ["--paginate", path, "--jq", COMMENT_LINES], what), what);
  return lines.map((record, index) => {
    if (!isRecord(record)) broken(`${what}: line ${index + 1} is not an object`);

    const { in_reply_to_id: replyTo, ...fields } = record;
    const refused = `which stage cannot rebuild; nothing was deleted`;
    if (replyTo !== null && replyTo !== undefined) {
      refuse(
        `pending review ${id}: comment ${index + 1} replies to comment ${replyTo}, ${refused}`,
      );
    }
    if (fields.line === null || fields.line === undefined) {
      refuse(`pending review ${id}: comment ${index + 1} has no current line, ${refused}`);
    }

    const read = parseComment(fields);
    if (!read.ok) broken(`${what}: comment ${index + 1}: ${read.problem}`);
    return read.comment;
  });
}

/** The saved file is the only copy once the review is gone, so it is written and read back first; mode 0600 keeps unpublished comments from other local users. */
function saveComments(outPath: string, comments: Comment[]): void {
  const text = `${JSON.stringify(comments, null, 2)}\n`;
  try {
    writeFileSync(outPath, text, { flag: "wx", mode: 0o600 });
  } catch (error) {
    broken(`the saved copy could not be written to ${outPath}: ${errorMessage(error)}`);
  }

  let readBack: string;
  try {
    readBack = readFileSync(outPath, "utf8");
  } catch (error) {
    broken(`the saved copy at ${outPath} could not be read back: ${errorMessage(error)}`);
  }
  if (readBack !== text) broken(`the saved copy at ${outPath} does not read back as written`);
}

function stage(target: Target, comments: Comment[]): void {
  const sha = api(target, [pullPath(target), "--jq", ".head.sha"], "the head SHA read").trim();
  if (!COMMIT_SHA.test(sha)) broken(`the head SHA read printed ${JSON.stringify(sha)}`);

  // No event: the review stays pending. commit_id rides in the body, since a -f field would go
  // to the URL query string beside --input.
  const what = "the POST of the pending review";
  const review = JSON.stringify({ commit_id: sha, comments });
  const postArgs = ["-X", "POST", `${pullPath(target)}/reviews`, "--input", "-"];
  const reply = api(target, postArgs, what, review);
  const staged = parseJson(reply, what);
  if (!isRecord(staged) || !isPositiveInteger(staged.id) || typeof staged.state !== "string") {
    broken(`${what}: answered without a review id and state: ${reply.trim()}`);
  }

  if (staged.state !== "PENDING") {
    broken(`review ${staged.id} is ${staged.state}, not PENDING: it published`);
  }

  console.log(
    `staged pending review ${staged.id} with ${count(comments.length, "comment")} at ${sha}`,
  );
}

function revise(target: Target, outPath: string): void {
  const pending = pendingReviews(target, "the review listing");
  if (pending.length === 0) refuse(`no pending review on PR #${target.pr}`);

  if (pending.length > 1) {
    const ids = pending.map((review) => review.id).join(", ");
    broken(`${pending.length} pending reviews on PR #${target.pr} (${ids}); expected one`);
  }

  const review = pending[0] as Review;
  if (review.body !== "") {
    refuse(
      `pending review ${review.id} carries a review body, which stage cannot rebuild; nothing was deleted`,
    );
  }

  const comments = readPendingComments(target, review.id);
  if (comments.length === 0) {
    refuse(`pending review ${review.id} has no comment for stage to rebuild; nothing was deleted`);
  }

  saveComments(outPath, comments);
  api(
    target,
    ["-X", "DELETE", `${pullPath(target)}/reviews/${review.id}`],
    `the delete of review ${review.id}`,
  );

  const left = pendingReviews(target, `the confirmation read after deleting review ${review.id}`);
  if (left.length > 0) {
    const ids = left.map((entry) => entry.id).join(", ");
    broken(`${left.length} pending review(s) remain after deleting ${review.id}: ${ids}`);
  }

  console.log(
    `saved ${count(comments.length, "comment")} of pending review ${review.id} to ${outPath} and deleted it; 0 pending reviews remain`,
  );
}

/** The verb's own `--flag value` pairs; anything else is a usage error in parseArgs's words. */
function parseFlags(verb: Verb, rest: string[]): Flags {
  try {
    return parseArgs({ args: rest, options: OPTIONS[verb] }).values as Flags;
  } catch (error) {
    usage(`${verb}: ${errorMessage(error)}`);
  }
}

function parsePr(flags: Flags): number {
  if (flags.pr === undefined) usage("--pr is required");
  if (!PR_NUMBER.test(flags.pr)) usage(`--pr ${flags.pr}: not a pull request number`);
  return Number(flags.pr);
}

/** `--repo` as `[host/]owner/repo`; the host is taken as given, the slug checked. */
function parseRepoFlag(flags: Flags): RepoFlag {
  if (flags.repo === undefined) return null;

  const parts = flags.repo.split("/");
  const host = parts.length === 3 ? (parts[0] as string) : null;
  const slug = parts.slice(-2).join("/");
  if (parts.length < 2 || parts.length > 3 || host === "" || !isRepoSlug(slug)) {
    usage(`--repo ${flags.repo}: not [host/]owner/repo`);
  }
  return { repo: slug, host };
}

/** The path revise saves to: named, a file, new, and in an existing writable directory, all before any gh call. */
function parseOutPath(flags: Flags): string {
  if (flags.out === undefined || flags.out === "") usage("--out is required for revise");
  if (flags.out.endsWith("/")) usage(`--out ${flags.out}: names a directory, not a file`);
  if (existsSync(flags.out)) usage(`--out ${flags.out}: exists; revise writes a new file`);

  const problem = directoryProblem(dirname(flags.out));
  if (problem !== null) usage(`--out ${flags.out}: its directory ${problem}`);

  return flags.out;
}

function printHelp(): never {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

function parseCommand(argv: string[]): Command {
  const [verb, ...rest] = argv;
  if (verb === "--help" || verb === "-h") printHelp();
  if (verb !== "stage" && verb !== "revise") {
    usage(`expected stage or revise, got ${verb === undefined ? "nothing" : verb}`);
  }

  const flags = parseFlags(verb, rest);
  if (flags.help) printHelp();

  const pr = parsePr(flags);
  const repoFlag = parseRepoFlag(flags);
  if (verb === "revise") return { kind: "revise", pr, repoFlag, outPath: parseOutPath(flags) };

  if (flags.comments === undefined || flags.comments === "") {
    usage("--comments is required for stage");
  }
  return { kind: "stage", pr, repoFlag, commentsPath: flags.comments };
}

/** The target, with the checkout's repository and host read from gh when `--repo` named none. */
function resolveTarget(command: Command): Target {
  const repository = command.repoFlag ?? checkoutRepository();
  return { pr: command.pr, ...repository };
}

/** Every usage check, the comments file included, runs before the first gh call. */
function main(argv: string[]): void {
  const command = parseCommand(argv);
  if (command.kind === "stage") {
    const comments = readCommentsFile(command.commentsPath);
    stage(resolveTarget(command), comments);
  } else {
    revise(resolveTarget(command), command.outPath);
  }
}

if (import.meta.main) main(process.argv.slice(2));
