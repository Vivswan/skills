#!/usr/bin/env bun
// A fork made for one PR upstream starts with settings that serve a project, not a PR: Actions ready
// to run once enabled, a wiki, projects, discussions, issues split from upstream's, Dependabot alerts
// for a copy nobody maintains. This command forks with the default branch only, or finds the fork
// that exists, switches each off, and reads each back. `--all` does the same for every fork of the
// account and creates none. Pages is reported and left alone, since a site on a fork was a choice:
// the closing block's next step names the command that turns it off.

import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

/** A setting the command leaves alone stays on. */
const EXIT_NOT_HARDENED = 1;

/** The flags or the arguments were wrong. */
const EXIT_USAGE = 2;

/** gh failed, a read failed, a write did not take on read-back, or an archived fork was asked for a clone. */
const EXIT_BROKEN = 3;

/** The command's own name, for its synopsis. */
const SELF = basename(import.meta.path);

/** The command forms, as the help and every usage block print them. */
const SYNOPSIS = [`${SELF} <owner/repo> [--clone <dir>] [--json]`, `${SELF} --all [--json]`];

/** The usage block `--help` prints. */
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  `       ${SYNOPSIS[1]}`,
  "  --clone <dir>  clone the fork into <dir>, with owner/repo as gh's default repository there",
  "  --all          every fork of the account, creating none",
  "  --json         the document instead of the lines",
  "  --help, -h     print this block",
  "prints: fork: <fork>, then a line per setting with what was read, written, and read back",
  "        ok: <fork> hardened, or under --all the count of forks hardened",
  "        refused: <fork> not hardened, with what stays on and the command that turns it off",
  "        broken: <fork> not hardened, with what failed under it",
  "        broken: <fork> hardened, and what went wrong with the clone",
  "exits:  0  every fork hardened and read back, or archived and left alone",
  "        1  Pages stays on, the one setting the command leaves alone",
  "        2  usage",
  "        3  gh failed, a read failed, a write did not take, or --clone on an archived fork",
].join("\n");

/** The flags in parseArgs's form, each explained by the usage block above. */
const FLAGS = {
  clone: { type: "string" },
  all: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** An upstream as `owner/repo`. */
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** gh ends a failed request's stderr line with `(HTTP 404)` after its message, or `gh: HTTP 404` alone. */
const HTTP_STATUS = /(?:\(HTTP (\d{3})\)|^gh: HTTP (\d{3}))\s*$/m;

/** Piped, gh repo fork prints a new fork's URL on stdout, on github.com or the GH_HOST. */
const FORK_URL = /^https?:\/\/[^/\s]+\/([^/\s]+\/[^/\s]+)\s*$/m;

/** Piped, gh repo fork names an old fork on stderr. */
const FORK_EXISTS = /^(\S+\/\S+) already exists$/m;

/** The most forks this command reads in one list; a list that long may be cut, so the run stops. */
const FORK_LIST_LIMIT = 1000;

/** Attempts to clone a fork created this run, whose git objects arrive after the fork does. */
const CLONE_ATTEMPTS = 5;

/** The wait before the second clone attempt. */
const CLONE_FIRST_WAIT_MS = 1000;

/** The wait doubles after each attempt, up to this. */
const CLONE_WAIT_CAP_MS = 16_000;

/** The next step when gh's own words on the line above say what went wrong. */
const FIX_GH = "fix what gh reports above, then rerun";

/** The next step when the causes above each ask for a different one. */
const FIX_ABOVE = "fix what the lines above report, then rerun";

/** One reading for every setting that is off, since off needs no words on the line. */
const OFF: Reading = { off: true };

/** The reading of a setting that is on with nothing more to say than the word. */
const ON: Reading = { off: false, on: "on" };

/** The word each verdict closes on, and the exit it ends with. */
const CLOSE: Record<Verdict, { readonly word: Closing["verdict"]; readonly exit: number }> = {
  hardened: { word: "ok", exit: 0 },
  "not hardened": { word: "refused", exit: EXIT_NOT_HARDENED },
  broken: { word: "broken", exit: EXIT_BROKEN },
};

type Flags = ReturnType<typeof parseArgs<{ options: typeof FLAGS }>>["values"];

interface GhReply {
  /** The exit status, or null when a signal ended gh. */
  readonly status: number | null;

  /** What gh printed on stdout. */
  readonly stdout: string;

  /** What gh printed on stderr. */
  readonly stderr: string;

  /** The HTTP status gh names on a failed request, or undefined. */
  readonly http: number | undefined;
}

type Gh = (args: readonly string[], cwd?: string) => GhReply;

/** What one read of a setting says: off, or on in the words the line prints. */
type Reading = { readonly off: true } | { readonly off: false; readonly on: string };

interface SettingBase {
  /** The word on the line. */
  readonly name: string;

  /** The gh read; reads are memoized per fork until a write of the same endpoint. */
  readonly read: (fork: string) => readonly string[];

  /** The reading of a reply, or undefined when the reply does not answer. */
  readonly judge: (reply: GhReply) => Reading | undefined;

  /** The line's tail when the first read says off (default: `already off`). */
  readonly offLine?: string;
}

/** A setting the command switches off itself. */
interface Automatic extends SettingBase {
  /** The gh writes that switch it off, followed by a fresh read. */
  readonly writes: (fork: string) => readonly (readonly string[])[];
}

/** A setting the command reports and leaves alone. */
interface Manual extends SettingBase {
  /** The command the owner runs to switch it off. */
  readonly byHand: (fork: string) => string;
}

type Setting = Automatic | Manual;

/** Why a fork is not hardened, and the one step toward hardening it. */
interface Cause {
  /** The reason, as the closing block lists it under the verdict. */
  readonly reason: string;

  /** The step the closing block ends on. */
  readonly next: string;
}

/** What became of one setting: its state after the command, how it got there, and the line that says so. */
type SettingReport =
  | {
      readonly name: string;
      readonly state: "off";
      readonly how: "already off" | "switched off";
      readonly line: string;
    }
  | {
      readonly name: string;
      readonly state: "on";
      readonly how: "left alone";
      readonly line: string;
      readonly cause: Cause;
    }
  | {
      readonly name: string;
      readonly state: "broken";
      readonly how: "unreadable" | "write failed" | "did not take" | "read back unreadable";
      readonly line: string;
      readonly detail: readonly string[];
      readonly cause: Cause;
    };

type Verdict = "hardened" | "not hardened" | "broken";

/** How a run ends: the verdict and its fact, the reasons under it, and the one next step. */
interface Closing {
  readonly verdict: "ok" | "refused" | "broken" | "usage";
  readonly fact: string;
  readonly detail: readonly string[];
  readonly next?: string;
}

/**
 * What became of `--clone`: none (not asked, or the fork stopped at preflight), skipped until every
 * setting is confirmed off, a clone with the upstream as gh's default, or broken. A broken clone
 * `failed` with nothing left at `dir`, is `unfinished` when gh cloned the fork and then failed on
 * the upstream step, or is `unverified` when gh's default repository there did not read back as
 * the upstream.
 */
type Clone =
  | { readonly kind: "none" }
  | { readonly kind: "skipped"; readonly dir: string; readonly why: string }
  | { readonly kind: "cloned"; readonly dir: string; readonly defaultRepository: string }
  | {
      readonly kind: "broken";
      readonly dir: string;
      readonly why: string;
      readonly how: "failed" | "unfinished" | "unverified";
      readonly cause: Cause;
    };

interface ForkReport {
  readonly upstream: string | null;
  readonly fork: string;
  readonly created: boolean | null;
  readonly note: string | null;
  readonly settings: readonly SettingReport[];
  readonly clone: Clone;
  readonly verdict: Verdict | "archived";
  readonly lines: readonly string[];
  readonly causes: readonly Cause[];
}

/** Why a fork was left untouched: archived and left alone, or broken for a reason with its next step. */
type Untouched =
  | { readonly verdict: "archived" }
  | { readonly verdict: "broken"; readonly cause: Cause; readonly detail: readonly string[] };

/**
 * Where a fork came from: the account's list, or the upstream the command was asked to fork, whose
 * parent the fork must match. `created` is gh repo fork's reading: a fork under a minute old is
 * created, an older one exists. `clone` is the directory to clone into, when asked.
 */
type Origin =
  | { readonly kind: "listed" }
  | {
      readonly kind: "asked";
      readonly upstream: string;
      readonly created: boolean;
      readonly clone: string | undefined;
    };

type Options =
  | {
      readonly kind: "one";
      readonly upstream: string;
      readonly clone: string | undefined;
      readonly json: boolean;
    }
  | { readonly kind: "all"; readonly json: boolean };

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** A line under its parent: two spaces per level. */
function indent(line: string, levels = 1): string {
  return `${"  ".repeat(levels)}${line}`;
}

/** The closing block: `<verdict>: <fact>`, the detail indented, `next:` last. */
function closing({ verdict, fact, detail, next }: Closing): string {
  const lines = [`${verdict}: ${fact}`, ...detail.map((line) => indent(line))];
  if (next !== undefined) lines.push(`next: ${next}`);
  return lines.join("\n");
}

function usage(fact: string, detail: readonly string[] = []): never {
  const next = "rerun with --help";
  console.error(closing({ verdict: "usage", fact, detail: [...detail, ...SYNOPSIS], next }));
  process.exit(EXIT_USAGE);
}

function broken(fact: string, detail: readonly string[], next: string): never {
  console.error(closing({ verdict: "broken", fact, detail, next }));
  process.exit(EXIT_BROKEN);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The parser's own words for a bad option, cut to the fact: its first line, without the positional-argument advice or the trailing period. */
function firstSentence(error: unknown): string {
  const first = describe(error).split("\n")[0] ?? "";
  return first
    .replace(/\. To specify a positional argument starting with a '-'.*$/, "")
    .replace(/\.$/, "");
}

/** What a tool printed, as detail lines: one per line, blank ones dropped. */
function linesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function readFlags(argv: readonly string[]): { flags: Flags; positionals: string[] } {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: FLAGS,
      allowPositionals: true,
      strict: true,
    });
    return { flags: values, positionals };
  } catch (error) {
    usage(firstSentence(error));
  }
}

function optionsOf(flags: Flags, positionals: readonly string[]): Options {
  const json = flags.json === true;
  const upstream = positionals[0];

  if (positionals.length > 1) {
    usage(`one owner/repo at a time, got ${plural(positionals.length, "argument")}`, positionals);
  }

  if (flags.all === true && upstream !== undefined) usage("--all takes no owner/repo");

  if (flags.all === true && flags.clone !== undefined) {
    usage("--clone goes with one owner/repo, not --all");
  }

  if (flags.all === true) return { kind: "all", json };

  if (upstream === undefined) usage("give owner/repo, or --all for every fork");

  if (!REPO_SLUG.test(upstream)) usage(`the upstream is owner/repo, got '${upstream}'`);

  if (flags.clone === "") usage("--clone needs a directory");

  return { kind: "one", upstream, clone: flags.clone, json };
}

/** gh with colors off: under forced colors gh colors a piped reply, and colored JSON parses as nothing. */
function ghRunner(): Gh {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.GH_FORCE_TTY;
  env.NO_COLOR = "1";
  env.CLICOLOR_FORCE = "0";
  return (args, cwd) => {
    const run = spawnSync("gh", [...args], {
      encoding: "utf8",
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (run.error !== undefined) {
      broken("gh could not run", [run.error.message], "install gh, then rerun");
    }

    const status = run.status === 0 ? undefined : HTTP_STATUS.exec(run.stderr);
    const http = status?.[1] ?? status?.[2];
    return {
      status: run.status,
      stdout: run.stdout,
      stderr: run.stderr,
      http: http === undefined ? undefined : Number(http),
    };
  };
}

/** gh's own words for a reply that did not answer: its stderr lines, or the exit with nothing said. */
function failureLines(reply: GhReply): string[] {
  const lines = linesOf(reply.stderr);
  return lines.length === 0 ? [`exit ${reply.status}, nothing on stderr`] : lines;
}

/** The first of gh's words for a reply that did not answer. */
function failureOf(reply: GhReply): string {
  return failureLines(reply)[0] ?? "";
}

/** git's own words for a failed clone: its last line before gh's `failed to run git` wrapper line. */
function lastLineOf(reply: GhReply): string {
  const lines = reply.stderr
    .trim()
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("failed to run git"));
  return lines.at(-1) ?? `exit ${reply.status}`;
}

function jsonOf(reply: GhReply): Record<string, unknown> | undefined {
  if (reply.status !== 0) return undefined;

  try {
    const parsed: unknown = JSON.parse(reply.stdout);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** What is at the clone's destination: nothing, something, or a path this process cannot read. */
function destination(path: string): "absent" | "present" | "unreadable" {
  try {
    lstatSync(path);
    return "present";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "unreadable";
  }
}

/** A boolean field of a JSON reply read as off when it equals `offValue`; undefined when absent. */
function booleanField(reply: GhReply, field: string, offValue: boolean): Reading | undefined {
  const value = jsonOf(reply)?.[field];
  if (typeof value !== "boolean") return undefined;
  return value === offValue ? OFF : ON;
}

/** A repository feature flag (`has_wiki` and its siblings), written through one PATCH field. */
function feature(name: string, field: string): Setting {
  return {
    name,
    read: (fork) => ["api", `repos/${fork}`],
    judge: (reply) => booleanField(reply, field, false),
    writes: (fork) => [["api", "-X", "PATCH", `repos/${fork}`, "-F", `${field}=false`]],
  };
}

/** A GET whose 404 is the off state and whose success is the on state. */
function absence(reply: GhReply, on: Reading): Reading | undefined {
  if (reply.http === 404) return OFF;
  if (reply.status === 0) return on;
  return undefined;
}

function pagesReading(reply: GhReply): Reading | undefined {
  if (reply.http === 404) return OFF;

  const url = jsonOf(reply)?.html_url;
  if (typeof url !== "string") return undefined;

  return { off: false, on: `on at ${url}` };
}

/** The settings, in the order the lines print. */
function settings(): readonly Setting[] {
  return [
    {
      name: "actions",
      read: (fork) => ["api", `repos/${fork}/actions/permissions`],
      judge: (reply) => booleanField(reply, "enabled", false),
      writes: (fork) => [
        ["api", "-X", "PUT", `repos/${fork}/actions/permissions`, "-F", "enabled=false"],
      ],
    },
    feature("issues", "has_issues"),
    feature("wiki", "has_wiki"),
    feature("projects", "has_projects"),
    feature("discussions", "has_discussions"),
    {
      name: "dependabot alerts",
      read: (fork) => ["api", `repos/${fork}/vulnerability-alerts`],
      judge: (reply) => absence(reply, ON),
      writes: (fork) => [["api", "-X", "DELETE", `repos/${fork}/vulnerability-alerts`]],
    },
    {
      name: "dependabot security updates",
      read: (fork) => ["api", `repos/${fork}/automated-security-fixes`],
      judge: (reply) => (reply.http === 404 ? OFF : booleanField(reply, "enabled", false)),
      writes: (fork) => [["api", "-X", "DELETE", `repos/${fork}/automated-security-fixes`]],
    },
    {
      name: "pages",
      read: (fork) => ["api", `repos/${fork}/pages`],
      judge: pagesReading,
      byHand: (fork) => `gh api -X DELETE repos/${fork}/pages`,
      offLine: "none",
    },
  ];
}

/** The reads of one fork, memoized per endpoint until that endpoint is written, since four settings share one GET. */
class ForkReads {
  private readonly memo = new Map<string, GhReply>();

  constructor(
    private readonly gh: Gh,
    readonly fork: string,
  ) {}

  read(setting: Setting): GhReply {
    const args = setting.read(this.fork);
    const key = args.join("\u0000");
    const cached = this.memo.get(key);
    if (cached !== undefined) return cached;

    const reply = this.gh(args);
    this.memo.set(key, reply);
    return reply;
  }

  seed(args: readonly string[], reply: GhReply): void {
    this.memo.set(args.join("\u0000"), reply);
  }

  forget(setting: Setting): void {
    this.memo.delete(setting.read(this.fork).join("\u0000"));
  }
}

function unreadable(name: string, reply: GhReply, when: "before" | "after"): SettingReport {
  const [why, ...detail] = failureLines(reply);
  if (when === "before") {
    const line = `${name}: unreadable, ${why}`;
    const cause = { reason: `${name} unreadable`, next: FIX_GH };
    return { name, state: "broken", how: "unreadable", line, detail, cause };
  }
  return {
    name,
    state: "broken",
    how: "read back unreadable",
    line: `${name}: switched off, read back unreadable, ${why}`,
    detail,
    cause: { reason: `${name} read back unreadable`, next: FIX_GH },
  };
}

function readBack(name: string, after: Reading): SettingReport {
  if (after.off) {
    const line = `${name}: switched off, read back off`;
    return { name, state: "off", how: "switched off", line };
  }
  return {
    name,
    state: "broken",
    how: "did not take",
    line: `${name}: switched off, read back ${after.on}`,
    detail: [],
    cause: { reason: `${name} write did not take`, next: "rerun, or switch it off on github.com" },
  };
}

/** The step that switches a setting the command leaves alone off: the command for this fork, or under --all for each. */
function byHandNext(setting: Manual, fork: string, origin: Origin): string {
  if (origin.kind === "listed") {
    return `${setting.byHand("<fork>")} for each fork above, then rerun`;
  }
  return `${setting.byHand(fork)}, then rerun`;
}

function settle(setting: Setting, reads: ForkReads, origin: Origin, gh: Gh): SettingReport {
  const { name } = setting;
  const { fork } = reads;
  const first = reads.read(setting);
  const before = setting.judge(first);
  if (before === undefined) return unreadable(name, first, "before");

  if (before.off) {
    const line = `${name}: ${setting.offLine ?? "already off"}`;
    return { name, state: "off", how: "already off", line };
  }

  if (!("writes" in setting)) {
    const line = `${name}: ${before.on}, left alone`;
    const cause = { reason: `${name} stays on`, next: byHandNext(setting, fork, origin) };
    return { name, state: "on", how: "left alone", line, cause };
  }

  for (const write of setting.writes(fork)) {
    const reply = gh(write);
    if (reply.status !== 0) {
      const [why, ...detail] = failureLines(reply);
      const line = `${name}: write failed, ${why}`;
      const cause = { reason: `${name} write failed`, next: FIX_GH };
      return { name, state: "broken", how: "write failed", line, detail, cause };
    }
  }
  reads.forget(setting);

  const second = reads.read(setting);
  const after = setting.judge(second);
  if (after === undefined) return unreadable(name, second, "after");

  return readBack(name, after);
}

function verdictOf(reports: readonly SettingReport[], clone: Clone): Verdict {
  if (clone.kind === "broken" || reports.some((report) => report.state === "broken")) {
    return "broken";
  }
  if (reports.some((report) => report.state === "on")) return "not hardened";
  return "hardened";
}

function parentOf(repository: Record<string, unknown>): string | null {
  const parent = repository.parent;
  if (typeof parent !== "object" || parent === null) return null;

  const fullName = (parent as Record<string, unknown>).full_name;
  return typeof fullName === "string" ? fullName : null;
}

/** A fork report that touched nothing: the note is the fact of its one line, and `why` is its verdict with the cause when broken. */
function untouched(
  fork: string,
  upstream: string | null,
  note: string,
  why: Untouched,
): ForkReport {
  return {
    upstream,
    fork,
    created: null,
    note,
    settings: [],
    clone: { kind: "none" },
    verdict: why.verdict,
    lines: [
      `fork: ${fork} ${note}`,
      ...(why.verdict === "broken" ? why.detail : []).map((line) => indent(line)),
    ],
    causes: why.verdict === "broken" ? [why.cause] : [],
  };
}

/**
 * The clone, retried with a doubling wait while the fork is new and nothing is at `dir` yet. A clone
 * that fetched the fork and then failed on the upstream remote left the directory in place, and a
 * further attempt would only report that directory, so the first failure is the one returned.
 */
function cloneWithRetry(gh: Gh, fork: string, dir: string, created: boolean): GhReply {
  let wait = CLONE_FIRST_WAIT_MS;
  for (let attempt = 1; ; attempt += 1) {
    const clone = gh(["repo", "clone", fork, dir]);
    const retry =
      clone.status !== 0 && created && attempt < CLONE_ATTEMPTS && destination(dir) === "absent";
    if (!retry) return clone;

    Bun.sleepSync(wait);
    wait = Math.min(wait * 2, CLONE_WAIT_CAP_MS);
  }
}

/**
 * The clone, then the read-back of gh's default repository there, which gh set to the parent as it
 * cloned the fork. gh clones the fork before it adds the upstream and sets the default, so a `.git`
 * that appeared under `dir` during a failed call is a clone gh did not finish: the step is whatever
 * the failure reports, then the set-default command. git refuses a directory that already holds
 * one, so a `.git` there before is not ours.
 */
function cloneFork(gh: Gh, fork: string, upstream: string, dir: string, created: boolean): Clone {
  const setDefault = `run gh repo set-default ${upstream} inside ${dir}`;
  const finishClone = `fix what the clone reports above, then ${setDefault}`;
  const gitDir = join(dir, ".git");
  const gitBefore = destination(gitDir) === "present";
  const clone = cloneWithRetry(gh, fork, dir, created);
  if (clone.status !== 0 && !gitBefore && destination(gitDir) === "present") {
    const cause = { reason: "clone unfinished", next: finishClone };
    return { kind: "broken", dir, why: lastLineOf(clone), how: "unfinished", cause };
  }

  if (clone.status !== 0) {
    const cause = { reason: "not cloned", next: "fix what git reports above, then rerun" };
    return { kind: "broken", dir, why: lastLineOf(clone), how: "failed", cause };
  }

  const view = gh(["repo", "set-default", "--view"], dir);
  if (view.status !== 0) {
    const why = `gh repo set-default --view failed, ${failureOf(view)}`;
    const cause = { reason: "gh default repository unread", next: setDefault };
    return { kind: "broken", dir, why, how: "unverified", cause };
  }

  const defaultRepository = view.stdout.trim();
  if (defaultRepository.toLowerCase() !== upstream.toLowerCase()) {
    const why = `gh default repository read back '${defaultRepository}', not ${upstream}`;
    const cause = { reason: "gh default repository wrong", next: setDefault };
    return { kind: "broken", dir, why, how: "unverified", cause };
  }

  return { kind: "cloned", dir, defaultRepository };
}

function cloneLine(clone: Clone): string | undefined {
  if (clone.kind === "cloned") {
    return `  clone: ${clone.dir}, gh default repository read back ${clone.defaultRepository}`;
  }
  if (clone.kind === "broken" && clone.how === "unverified") {
    return `  clone: ${clone.dir}, ${clone.why}`;
  }
  if (clone.kind === "broken") return `  clone: ${clone.dir} ${clone.how}, ${clone.why}`;
  if (clone.kind === "skipped") return `  clone: ${clone.dir} skipped, ${clone.why}`;
  return undefined;
}

/** The fork's first line: created from the upstream, or found, with its parent when known. */
function headerLine(fork: string, upstream: string | null, created: boolean | null): string {
  if (created === true) return `fork: ${fork} created from ${upstream}`;
  if (upstream === null) return `fork: ${fork} exists`;
  return `fork: ${fork} exists, a fork of ${upstream}`;
}

/** The fork's parent, or the report that ends the fork untouched. */
function preflight(
  gh: Gh,
  fork: string,
  asked: string | null,
  clone: string | undefined,
  reads: ForkReads,
): { readonly parent: string | null } | ForkReport {
  const args = ["api", `repos/${fork}`];
  const reply = gh(args);
  const repository = jsonOf(reply);
  if (repository === undefined) {
    const [why, ...detail] = failureLines(reply);
    const cause = { reason: "unreadable", next: FIX_GH };
    return untouched(fork, asked, `unreadable, ${why}`, { verdict: "broken", cause, detail });
  }
  reads.seed(args, reply);

  const parent = parentOf(repository);
  const isAsked = asked !== null;
  if (isAsked && (repository.fork !== true || parent?.toLowerCase() !== asked.toLowerCase())) {
    const parentage = parent === null ? "it has no parent" : `its parent is ${parent}`;
    const cause = { reason: `not a fork of ${asked}`, next: `rename ${fork}, then rerun` };
    const note = `is not a fork of ${asked}, ${parentage}`;
    return untouched(fork, asked, note, { verdict: "broken", cause, detail: [] });
  }

  if (repository.archived === true && clone !== undefined) {
    const cause = { reason: "archived, not cloned", next: `gh repo unarchive ${fork}, then rerun` };
    const note = `archived, not cloned into ${clone}`;
    return untouched(fork, asked ?? parent, note, { verdict: "broken", cause, detail: [] });
  }

  if (repository.archived === true) {
    return untouched(fork, asked ?? parent, "archived, left alone", { verdict: "archived" });
  }

  return { parent };
}

/** The clone, once every setting is off: a clone made beside a setting that stays on would block the retry, since the destination then exists. */
function cloneAfter(
  gh: Gh,
  fork: string,
  origin: Origin,
  reports: readonly SettingReport[],
): Clone {
  if (origin.kind !== "asked" || origin.clone === undefined) return { kind: "none" };

  const notOff = reports.filter((report) => report.state !== "off").length;
  if (notOff > 0) {
    const why = `${plural(notOff, "setting")} not confirmed off`;
    return { kind: "skipped", dir: origin.clone, why };
  }
  return cloneFork(gh, fork, origin.upstream, origin.clone, origin.created);
}

function harden(gh: Gh, fork: string, origin: Origin): ForkReport {
  const reads = new ForkReads(gh, fork);
  const asked = origin.kind === "asked" ? origin.upstream : null;
  const wanted = origin.kind === "asked" ? origin.clone : undefined;
  const checked = preflight(gh, fork, asked, wanted, reads);
  if ("fork" in checked) return checked;

  const upstream = asked ?? checked.parent;
  const reports = settings().map((setting) => settle(setting, reads, origin, gh));
  const clone = cloneAfter(gh, fork, origin, reports);

  const created = origin.kind === "asked" ? origin.created : null;
  const lines = [headerLine(fork, upstream, created)];
  for (const report of reports) {
    lines.push(indent(report.line));
    if (report.state === "broken") lines.push(...report.detail.map((line) => indent(line, 2)));
  }
  const cloned = cloneLine(clone);
  if (cloned !== undefined) lines.push(cloned);

  const causes = reports.flatMap((report) => (report.state === "off" ? [] : [report.cause]));
  if (clone.kind === "broken") causes.push(clone.cause);

  const verdict = verdictOf(reports, clone);
  return { upstream, fork, created, note: null, settings: reports, clone, verdict, lines, causes };
}

/** Fork the upstream, or find the fork, by the name gh prints; harden() proves it is the upstream's. */
function forkOf(gh: Gh, upstream: string): { fork: string; created: boolean } {
  const made = gh(["repo", "fork", upstream, "--default-branch-only", "--clone=false"]);
  const said = linesOf(`${made.stdout}\n${made.stderr}`);
  if (said.length === 0) said.push(`exit ${made.status}, nothing said`);
  if (made.status !== 0) broken(`gh repo fork ${upstream} failed`, said, FIX_GH);

  const created = FORK_URL.exec(made.stdout)?.[1];
  if (created !== undefined) return { fork: created, created: true };

  const exists = FORK_EXISTS.exec(made.stderr)?.[1];
  if (exists !== undefined) return { fork: exists, created: false };

  broken(
    `gh repo fork ${upstream} named no fork`,
    said,
    `fork ${upstream} on github.com, then rerun`,
  );
}

function forksOf(gh: Gh, login: string): { fork: string; archived: boolean }[] {
  const list = `gh repo list ${login} --fork`;
  const reply = gh([
    "repo",
    "list",
    login,
    "--fork",
    "--limit",
    String(FORK_LIST_LIMIT),
    "--json",
    "nameWithOwner,isArchived",
  ]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.stdout);
  } catch {
    parsed = undefined;
  }
  if (reply.status !== 0 || !Array.isArray(parsed)) {
    broken(`${list} failed`, failureLines(reply), FIX_GH);
  }
  if (parsed.length >= FORK_LIST_LIMIT) {
    broken(
      `${list} returned ${plural(FORK_LIST_LIMIT, "fork")}`,
      [
        `${plural(FORK_LIST_LIMIT, "fork")} is the most this command reads at once`,
        "the account may have more",
        "nothing was changed",
      ],
      "harden the forks one owner/repo at a time",
    );
  }

  const forks: { fork: string; archived: boolean }[] = [];
  for (const entry of parsed) {
    const row =
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    const { nameWithOwner, isArchived } = row;
    if (typeof nameWithOwner !== "string") {
      broken(
        `${list} printed an entry without nameWithOwner`,
        [JSON.stringify(entry)],
        "run the same gh repo list by hand and check its JSON",
      );
    }
    forks.push({ fork: nameWithOwner, archived: isArchived === true });
  }
  return forks;
}

/** The step after a login read gh refused: gh names a missing login itself, a silent failure leaves
 * only the command to ask, and anything else is read from gh's own lines. */
function loginNext(said: string[]): string {
  if (said.some((line) => /auth login/i.test(line))) return "gh auth login, then rerun";
  if (said.length === 0) return "run gh api user --jq .login to see why, then rerun";
  return FIX_GH;
}

function loginOf(gh: Gh): string {
  const reply = gh(["api", "user", "--jq", ".login"]);
  const login = reply.stdout.trim();
  if (reply.status !== 0 || login === "")
    broken(
      "gh cannot name the signed-in account",
      failureLines(reply),
      loginNext(linesOf(reply.stderr)),
    );
  return login;
}

/** The worst verdict among the live forks; an archived fork, left alone, counts for nothing. */
function worst(reports: readonly ForkReport[]): Verdict {
  if (reports.some((report) => report.verdict === "broken")) return "broken";
  if (reports.some((report) => report.verdict === "not hardened")) return "not hardened";
  return "hardened";
}

/** The clone as the JSON document carries it: what became of it, without the closing block's words. */
function documentClone(clone: Clone): Record<string, unknown> | null {
  if (clone.kind === "none") return null;
  if (clone.kind === "broken") return { kind: clone.kind, dir: clone.dir, why: clone.why };
  return clone;
}

/** The report as the JSON document carries it: the readings without their printed lines. */
function document(report: ForkReport): Record<string, unknown> {
  return {
    upstream: report.upstream,
    fork: report.fork,
    created: report.created,
    note: report.note,
    settings: report.settings.map(({ name, state, how }) => ({ name, state, how })),
    clone: documentClone(report.clone),
    verdict: report.verdict,
  };
}

/** The one next step: the step every cause shares, or a pointer at the lines above when they differ. */
function nextOf(causes: readonly Cause[]): string | undefined {
  const nexts = [...new Set(causes.map((cause) => cause.next))];
  if (nexts.length === 0) return undefined;
  return nexts.length === 1 ? nexts[0] : FIX_ABOVE;
}

/** The fact of a run on one fork: hardened, archived, or not hardened. */
function oneFact(report: ForkReport): string {
  if (report.verdict === "hardened") return `${report.fork} hardened`;
  if (report.verdict === "archived") return `${report.fork} archived, nothing to harden`;
  return `${report.fork} not hardened`;
}

/** The closing block of a run on one fork: its causes are the reasons, each without the fork's name. A clone only runs once every setting is off, so a broken clone is the one cause and the fact names it. */
function oneClosing(report: ForkReport): Closing {
  const { clone } = report;
  if (clone.kind === "broken") {
    const fact = `${report.fork} hardened, ${clone.cause.reason}`;
    return { verdict: "broken", fact, detail: [], next: clone.cause.next };
  }

  return {
    verdict: CLOSE[worst([report])].word,
    fact: oneFact(report),
    detail: report.causes.map((cause) => cause.reason),
    next: nextOf(report.causes),
  };
}

/** The closing block of `--all`: the live forks counted, and the causes of each fork that fell short under its name. */
function allClosing(reports: readonly ForkReport[]): Closing {
  const verdict = worst(reports);
  const live = reports.filter((report) => report.verdict !== "archived");
  const short = live.filter((report) => report.verdict !== "hardened");
  const fact =
    verdict === "hardened"
      ? `${plural(live.length, "fork")} hardened`
      : `${short.length} of ${plural(live.length, "fork")} not hardened`;
  return {
    verdict: CLOSE[verdict].word,
    fact,
    detail: short.flatMap((report) =>
      report.causes.map((cause) => `${report.fork}: ${cause.reason}`),
    ),
    next: nextOf(short.flatMap((report) => report.causes)),
  };
}

function run(options: Options, gh: Gh): number {
  let reports: ForkReport[];
  let end: Closing;
  if (options.kind === "all") {
    const login = loginOf(gh);
    reports = forksOf(gh, login).map(({ fork, archived }) =>
      archived
        ? untouched(fork, null, "archived, left alone", { verdict: "archived" })
        : harden(gh, fork, { kind: "listed" }),
    );
    end = allClosing(reports);
  } else {
    const { fork, created } = forkOf(gh, options.upstream);
    const origin: Origin = {
      kind: "asked",
      upstream: options.upstream,
      created,
      clone: options.clone,
    };
    const report = harden(gh, fork, origin);
    reports = [report];
    end = oneClosing(report);
  }

  const exit = CLOSE[worst(reports)].exit;
  if (options.json) {
    console.log(JSON.stringify({ forks: reports.map(document), verdict: worst(reports) }, null, 2));
    return exit;
  }

  for (const report of reports) console.log(report.lines.join("\n"));
  console.log(closing(end));
  return exit;
}

if (import.meta.main) {
  const { flags, positionals } = readFlags(process.argv.slice(2));
  if (flags.help === true) {
    console.log(USAGE);
    process.exit(0);
  }

  process.exit(run(optionsOf(flags, positionals), ghRunner()));
}
