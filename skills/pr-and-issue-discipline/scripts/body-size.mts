#!/usr/bin/env bun
// The size check of /pr-and-issue-discipline: the words of a PR body's part one,
// the prose a human reads above the <details> tag, against the shape's cap.
// Fenced blocks and HTML comments are not prose, and a word is a token between
// blanks with a letter or digit, so `##`, `-`, and `|` are not words. A body that
// cannot be read exits 3: a gate chained on this command never counts a missing
// body as 0.
//
// The scanner is the awk block this script replaced, line by line: a fence marker
// is three or more backticks or tildes at the line's start, a closer is the marker
// alone, and a comment runs from `<!--` to the next `-->`, found by position, never
// by a pattern over the comment's text.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";

const CAP_WORDS = 150;
const CAP_WORDS_MEASURED = 200;

const EXIT_OVER = 1;
const EXIT_USAGE = 2;
const EXIT_UNREADABLE = 3;

const SELF = basename(import.meta.path);

const SYNOPSIS = `${SELF} [--pr <n> [--repo <[host/]owner/repo>] | --file <path>] [--measured]`;
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  counts the words of a PR body's part one, the prose above the line that opens with <details>",
  "  a fenced block or an HTML comment is not prose",
  "  a word is a token between spaces or tabs with a letter or digit",
  "  --pr <n>                    read the body of pull request n through gh pr view",
  "  --repo <[host/]owner/repo>  the repository of --pr (default: gh's own selection)",
  "  --file <path>               read the body from a file",
  "  neither                     read the body from stdin",
  `  --measured                  the measured shape's cap, ${CAP_WORDS_MEASURED} words (default: ${CAP_WORDS})`,
  "  --help, -h                  print this block",
  "prints: the count against the cap",
  "        where part one ends",
  "        the next step, when over the cap",
  "exits:  0  at or under the cap",
  "        1  over the cap",
  "        2  usage",
  "        3  the body could not be read: a missing file, a failed gh read, a reply with no body",
].join("\n");

const FLAGS = {
  pr: { type: "string" },
  repo: { type: "string" },
  file: { type: "string" },
  measured: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const PR_NUMBER = /^[1-9][0-9]*$/;
const REPO_SLUG = /^[^\s/]+\/[^\s/]+(?:\/[^\s/]+)?$/;

const FENCE_MARKER = /^(`{3,}|~{3,})/;
const FENCE_ONLY = /^(`+|~+) *$/;
const COMMENT_OPEN = "<!--";
const COMMENT_CLOSE = "-->";
const BLANKS = /[ \t]+/;
const WORD = /[\p{Letter}\p{Decimal_Number}]/u;

type Flags = ReturnType<typeof parseArgs<{ options: typeof FLAGS }>>["values"];

type Source =
  | { readonly kind: "pr"; readonly number: number; readonly repo: string | undefined }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "stdin" };

interface Options {
  readonly source: Source;
  readonly cap: number;
}

type Mode =
  | { readonly kind: "prose" }
  | { readonly kind: "comment" }
  | { readonly kind: "fence"; readonly char: string; readonly length: number };

interface Prose {
  readonly text: string;
  readonly opensComment: boolean;
}

/** What a run ends on. */
interface Verdict {
  readonly fact: string;
  readonly detail?: string[];
  readonly next?: string;
}

/**
 * What the count read: the words of part one, and the line it ended on, which is the
 * `<details>` tag's line or the body's last line when it has none.
 */
export interface Measure {
  readonly words: number;
  readonly endLine: number;
  readonly boundary: "details" | "end";
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function closing(word: "ok" | "refused" | "broken" | "usage", verdict: Verdict): string {
  const lines = [`${word}: ${verdict.fact}`];
  for (const line of verdict.detail ?? []) lines.push(`  ${line}`);
  if (verdict.next !== undefined) lines.push(`next: ${verdict.next}`);
  return lines.join("\n");
}

function usage(message: string, next = "rerun with --help"): never {
  console.error(closing("usage", { fact: message, detail: [SYNOPSIS], next }));
  process.exit(EXIT_USAGE);
}

function unreadable(fact: string, detail: string[] = [], next?: string): never {
  console.error(closing("broken", { fact, detail, next }));
  process.exit(EXIT_UNREADABLE);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A filesystem error without the syscall tail that repeats the path the verdict already names. */
function fsReason(error: unknown): string {
  return describe(error).replace(/, [a-z]+ '.*'$/, "");
}

/**
 * What parseArgs said without the explanation its error code appends: that text is fixed, so
 * cutting by it keeps a token holding any punctuation whole. Positionals are refused here, so an
 * unknown option carries no advice to cut.
 */
function firstSentence(error: unknown): string {
  const message = describe(error);
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    return (message.split("\n")[0] ?? message).replace(/\.$/, "");
  }
  if (code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") {
    return message.replace(/\. This command does not take positional arguments$/, "");
  }
  return message;
}

function readFlags(argv: readonly string[]): Flags {
  try {
    return parseArgs({ args: [...argv], options: FLAGS, allowPositionals: false, strict: true })
      .values;
  } catch (error) {
    usage(firstSentence(error));
  }
}

function optionsOf(flags: Flags): Options {
  const { pr, repo, file, measured } = flags;

  if (pr !== undefined && file !== undefined) {
    usage("--pr and --file are two input forms", "give one");
  }

  if (file === "") usage("--file needs a path");

  if (pr !== undefined && !PR_NUMBER.test(pr)) {
    usage(`--pr needs a pull request number, got '${pr}'`);
  }

  if (repo !== undefined && pr === undefined) usage("--repo goes with --pr");

  if (repo !== undefined && !REPO_SLUG.test(repo)) {
    usage(`--repo needs [host/]owner/repo, got '${repo}'`);
  }

  const cap = measured === true ? CAP_WORDS_MEASURED : CAP_WORDS;
  if (file !== undefined) return { source: { kind: "file", path: file }, cap };
  if (pr !== undefined) return { source: { kind: "pr", number: Number(pr), repo }, cap };
  return { source: { kind: "stdin" }, cap };
}

function bodyOf(reply: string, pr: number): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply);
  } catch (error) {
    unreadable(`gh pr view ${pr} printed no JSON`, [describe(error)]);
  }

  const body =
    typeof parsed === "object" && parsed !== null && "body" in parsed ? parsed.body : undefined;
  if (typeof body !== "string") unreadable(`gh pr view ${pr} returned no body field`);
  return body;
}

function readPr(pr: number, repo: string | undefined): string {
  const args = ["pr", "view", String(pr), "--json", "body"];
  if (repo !== undefined) args.push("--repo", repo);

  const run = spawnSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (run.error !== undefined) {
    unreadable("gh could not run", [run.error.message], "install gh, or pass --file <path>");
  }
  if (run.status !== 0) {
    const ended = run.status === null ? `signal ${run.signal}` : `exit ${run.status}`;
    const detail = run.stderr.trim();
    unreadable(`gh pr view ${pr} failed, ${ended}`, detail === "" ? [] : detail.split("\n"));
  }
  return bodyOf(run.stdout, pr);
}

function readBody(source: Source): string {
  if (source.kind === "pr") return readPr(source.number, source.repo);

  const path = source.kind === "file" ? source.path : 0;
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const name = source.kind === "file" ? source.path : "stdin";
    unreadable(`${name} could not be read`, [fsReason(error)]);
  }
}

function splitLines(body: string): string[] {
  const lines = body.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The line's text once a comment opened earlier closes on it, or undefined while it stays open. */
function closeComment(line: string): string | undefined {
  const close = line.indexOf(COMMENT_CLOSE);
  if (close === -1) return undefined;
  return line.slice(close + COMMENT_CLOSE.length);
}

/** The mode after a marker line: a fence opens, closes on its own marker, or stays open. */
function fenceAfter(marker: string, line: string, mode: Mode): Mode {
  const char = marker.charAt(0);
  if (mode.kind !== "fence") return { kind: "fence", char, length: marker.length };

  const closes = char === mode.char && marker.length >= mode.length && FENCE_ONLY.test(line);
  return closes ? { kind: "prose" } : mode;
}

/** The prose of a line outside fences: its comments cut, and whether one stays open past it. */
function stripComments(line: string): Prose {
  let text = "";
  let at = 0;
  for (;;) {
    const open = line.indexOf(COMMENT_OPEN, at);
    if (open === -1) return { text: text + line.slice(at), opensComment: false };

    const close = line.indexOf(COMMENT_CLOSE, open + COMMENT_OPEN.length);
    if (close === -1) return { text: text + line.slice(at, open), opensComment: true };

    text += line.slice(at, open);
    at = close + COMMENT_CLOSE.length;
  }
}

function countWords(line: string): number {
  return line.split(BLANKS).filter((token) => WORD.test(token)).length;
}

/** Count the words of a body's part one, by the rules the help text and the patterns above state. */
export function measurePartOne(body: string): Measure {
  const lines = splitLines(body);
  let words = 0;
  let mode: Mode = { kind: "prose" };

  for (const [index, raw] of lines.entries()) {
    const line = mode.kind === "comment" ? closeComment(raw) : raw;
    if (line === undefined) continue;
    if (mode.kind === "comment") mode = { kind: "prose" };

    const marker = FENCE_MARKER.exec(line)?.[1];
    if (marker !== undefined) {
      mode = fenceAfter(marker, line, mode);
      continue;
    }
    if (mode.kind === "fence") continue;

    const prose = stripComments(line);
    if (prose.opensComment) mode = { kind: "comment" };
    if (prose.text.startsWith("<details>")) {
      return { words, endLine: index + 1, boundary: "details" };
    }
    words += countWords(prose.text);
  }

  return { words, endLine: lines.length, boundary: "end" };
}

function report(measure: Measure, cap: number): string {
  const fact = `part one is ${plural(measure.words, "word")}, cap ${cap}`;
  const where =
    measure.boundary === "details" ? "where <details> opens" : "no prose line opens with <details>";
  const end = `part one ends at line ${measure.endLine}, ${where}`;

  const over = measure.words - cap;
  if (over <= 0) return closing("ok", { fact, detail: [end] });

  return closing("refused", {
    fact,
    detail: [`over by ${plural(over, "word")}`, end],
    next: `cut ${plural(over, "word")}, or move detail under a <details> line`,
  });
}

if (import.meta.main) {
  const flags = readFlags(process.argv.slice(2));
  if (flags.help === true) {
    console.log(USAGE);
    process.exit(0);
  }

  const options = optionsOf(flags);
  const measure = measurePartOne(readBody(options.source));
  console.log(report(measure, options.cap));
  process.exit(measure.words > options.cap ? EXIT_OVER : 0);
}
