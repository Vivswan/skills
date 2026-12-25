#!/usr/bin/env bun
// A fork made for one PR upstream starts with settings that serve a project, not a PR: Actions ready
// to run once enabled, a wiki, projects, discussions, issues split from upstream's, Dependabot alerts
// for a copy nobody maintains. This command forks with the default branch only, or finds the fork
// that exists, switches each off, and reads each back. `--all` does the same for every fork of the
// account and creates none. Pages is reported and left alone: a site on a fork was a choice.

import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";

/** A setting the command leaves alone stays on. */
const EXIT_NOT_HARDENED = 1;

/** The flags or the arguments were wrong. */
const EXIT_USAGE = 2;

/** gh failed, a read failed, a write did not take on read-back, or an archived fork was asked for a clone. */
const EXIT_BROKEN = 3;

/** The command's own name, for its messages. */
const SELF = basename(import.meta.path);

/** The help text, printed whole on --help and after a usage error. */
const USAGE = [
  `usage: ${SELF} <owner/repo> [--clone <dir>] [--json]`,
  `       ${SELF} --all [--json]`,
  "forks owner/repo into the signed-in account with the default branch only, or finds the fork that",
  "exists, switches off what a fork for a PR never needs, and reads each setting back before it",
  "reports the fork hardened. --all hardens every fork of the account and creates none.",
  "",
  "  switched off: Actions, issues, wiki, projects, discussions, Dependabot alerts (the dependency",
  "                graph goes with them) and Dependabot security updates",
  "  reported:     Pages, left alone, with the command that turns it off",
  "",
  "  --clone <dir>  clone the fork into <dir> with owner/repo as gh's default repository there,",
  "                 so gh pr create targets the upstream",
  "  --all          every fork of the account; an archived fork is named and left alone",
  "  --json         the document instead of the lines",
  "prints: one line per setting with what was read, written, and read back, then HARDENED <fork>,",
  "        NOT HARDENED <fork>: <what stays on>, or BROKEN <fork>: <what could not be read or written>",
  "exits: 0 every fork hardened and read back",
  "       1 a setting the command leaves alone stays on (Pages)",
  "       2 usage",
  "       3 gh failed, a read failed, a write did not take on read-back, or an archived fork was asked for a clone",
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

/** One reading for every setting that is off, since off needs no words on the line. */
const OFF: Reading = { off: true };

/** The reading of a setting that is on with nothing more to say than the word. */
const ON: Reading = { off: false, on: "on" };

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

/** What became of one setting: its state after the command, and how it got there. */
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
    }
  | {
      readonly name: string;
      readonly state: "broken";
      readonly how: "unreadable" | "write failed" | "did not take" | "read back unreadable";
      readonly line: string;
    };

type Verdict = "hardened" | "not hardened" | "broken";

/** What became of `--clone`: none (not asked, or the fork stopped at preflight), skipped until every setting is confirmed off, a clone with the upstream as gh's default, or why it failed. */
type Clone =
  | { readonly kind: "none" }
  | { readonly kind: "skipped"; readonly dir: string; readonly why: string }
  | { readonly kind: "cloned"; readonly dir: string; readonly defaultRepository: string }
  | { readonly kind: "broken"; readonly dir: string; readonly why: string };

interface ForkReport {
  readonly upstream: string | null;
  readonly fork: string;
  readonly created: boolean | null;
  readonly note: string | null;
  readonly settings: readonly SettingReport[];
  readonly clone: Clone;
  readonly verdict: Verdict | "archived";
  readonly lines: readonly string[];
}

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

function usage(message: string): never {
  console.error(`${SELF}: ${message}\n\n${USAGE}`);
  process.exit(EXIT_USAGE);
}

function broken(message: string): never {
  console.error(`${SELF}: ${message}`);
  process.exit(EXIT_BROKEN);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    usage(describe(error));
  }
}

function optionsOf(flags: Flags, positionals: readonly string[]): Options {
  const json = flags.json === true;
  const upstream = positionals[0];

  if (positionals.length > 1) usage(`one owner/repo at a time, got '${positionals.join(" ")}'`);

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
    if (run.error !== undefined) broken(`gh: ${run.error.message}`);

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

/** gh's own words for a failed call, one line. */
function failureOf(reply: GhReply): string {
  const line = reply.stderr.trim().split("\n")[0] ?? "";
  return line === "" ? `exit ${reply.status}` : line;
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
    private readonly fork: string,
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
  const why = reply.stderr.trim() || `exit ${reply.status}, no readable reply`;
  if (when === "before") {
    return { name, state: "broken", how: "unreadable", line: `${name}: unreadable (${why})` };
  }
  return {
    name,
    state: "broken",
    how: "read back unreadable",
    line: `${name}: switched off, read back unreadable (${why})`,
  };
}

function readBack(name: string, before: string, after: Reading): SettingReport {
  if (after.off) {
    const line = `${name}: ${before}, switched off, read back off`;
    return { name, state: "off", how: "switched off", line };
  }
  const line = `${name}: ${before}, switched off, read back ${after.on}: the write did not take`;
  return { name, state: "broken", how: "did not take", line };
}

function settle(setting: Setting, fork: string, reads: ForkReads, gh: Gh): SettingReport {
  const { name } = setting;
  const first = reads.read(setting);
  const before = setting.judge(first);
  if (before === undefined) return unreadable(name, first, "before");

  if (before.off) {
    const line = `${name}: ${setting.offLine ?? "already off"}`;
    return { name, state: "off", how: "already off", line };
  }

  if (!("writes" in setting)) {
    const line = `${name}: ${before.on}, left alone; turn it off: ${setting.byHand(fork)}`;
    return { name, state: "on", how: "left alone", line };
  }

  for (const write of setting.writes(fork)) {
    const reply = gh(write);
    if (reply.status !== 0) {
      const line = `${name}: ${before.on}, write failed (exit ${reply.status}: ${reply.stderr.trim()})`;
      return { name, state: "broken", how: "write failed", line };
    }
  }
  reads.forget(setting);

  const second = reads.read(setting);
  const after = setting.judge(second);
  if (after === undefined) return unreadable(name, second, "after");

  return readBack(name, before.on, after);
}

function verdictOf(reports: readonly SettingReport[], clone: Clone): Verdict {
  if (clone.kind === "broken" || reports.some((report) => report.state === "broken")) {
    return "broken";
  }
  if (reports.some((report) => report.state === "on")) return "not hardened";
  return "hardened";
}

/** The verdict line, naming what stays on or what broke, the clone included. */
function verdictLine(
  fork: string,
  verdict: Verdict,
  reports: readonly SettingReport[],
  clone: Clone,
): string {
  if (verdict === "hardened") return `HARDENED ${fork}`;

  const state = verdict === "broken" ? "broken" : "on";
  const names = reports.filter((report) => report.state === state).map((report) => report.name);
  if (clone.kind === "broken") names.push("clone");
  return `${verdict === "broken" ? "BROKEN" : "NOT HARDENED"} ${fork}: ${names.join(", ")}`;
}

function parentOf(repository: Record<string, unknown>): string | null {
  const parent = repository.parent;
  if (typeof parent !== "object" || parent === null) return null;

  const fullName = (parent as Record<string, unknown>).full_name;
  return typeof fullName === "string" ? fullName : null;
}

/** A fork report that touched nothing, with the reason as its one line and its note. */
function untouched(
  fork: string,
  upstream: string | null,
  reason: string,
  verdict: Verdict | "archived",
): ForkReport {
  return {
    upstream,
    fork,
    created: null,
    note: reason,
    settings: [],
    clone: { kind: "none" },
    verdict,
    lines: [`fork ${fork}: ${reason}`],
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

/** The clone, then the read-back of gh's default repository there, which gh set to the parent as it cloned the fork. */
function cloneFork(gh: Gh, fork: string, upstream: string, dir: string, created: boolean): Clone {
  const clone = cloneWithRetry(gh, fork, dir, created);
  if (clone.status !== 0) return { kind: "broken", dir, why: lastLineOf(clone) };

  const view = gh(["repo", "set-default", "--view"], dir);
  if (view.status !== 0) {
    return { kind: "broken", dir, why: `gh repo set-default --view failed: ${failureOf(view)}` };
  }

  const defaultRepository = view.stdout.trim();
  if (defaultRepository.toLowerCase() !== upstream.toLowerCase()) {
    const why = `gh default repository reads back '${defaultRepository}', not ${upstream}; run: gh repo set-default ${upstream}`;
    return { kind: "broken", dir, why };
  }

  return { kind: "cloned", dir, defaultRepository };
}

function cloneLine(clone: Clone): string | undefined {
  if (clone.kind === "cloned") {
    return `  clone: ${clone.dir}, gh default repository read back ${clone.defaultRepository}`;
  }
  if (clone.kind === "broken") return `  clone: ${clone.dir} failed: ${clone.why}`;
  if (clone.kind === "skipped") return `  clone: ${clone.dir} skipped: ${clone.why}`;
  return undefined;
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
    return untouched(fork, asked, `repository unreadable (${failureOf(reply)})`, "broken");
  }
  reads.seed(args, reply);

  const parent = parentOf(repository);
  const isAsked = asked !== null;
  if (isAsked && (repository.fork !== true || parent?.toLowerCase() !== asked.toLowerCase())) {
    const reason = `not a fork of ${asked} (parent: ${parent ?? "none"})`;
    return untouched(fork, asked, reason, "broken");
  }

  if (repository.archived === true && clone !== undefined) {
    const reason = `archived, so it cannot be hardened and ${clone} was not cloned; run: gh repo unarchive ${fork}`;
    return untouched(fork, asked ?? parent, reason, "broken");
  }

  if (repository.archived === true) {
    return untouched(fork, asked ?? parent, "archived, left alone", "archived");
  }

  return { parent };
}

function harden(gh: Gh, fork: string, origin: Origin): ForkReport {
  const reads = new ForkReads(gh, fork);
  const asked = origin.kind === "asked" ? origin.upstream : null;
  const wanted = origin.kind === "asked" ? origin.clone : undefined;
  const checked = preflight(gh, fork, asked, wanted, reads);
  if ("fork" in checked) return checked;

  const upstream = asked ?? checked.parent;
  const reports = settings().map((setting) => settle(setting, fork, reads, gh));

  // The clone waits until every setting is off: a clone made beside a setting that stays on would
  // block the retry, since the destination then exists.
  let clone: Clone = { kind: "none" };
  if (origin.kind === "asked" && origin.clone !== undefined) {
    const notOff = reports.filter((report) => report.state !== "off").map((report) => report.name);
    clone =
      notOff.length === 0
        ? cloneFork(gh, fork, origin.upstream, origin.clone, origin.created)
        : { kind: "skipped", dir: origin.clone, why: `${notOff.join(", ")} not confirmed off` };
  }

  const verdict = verdictOf(reports, clone);
  const created = origin.kind === "asked" ? origin.created : null;
  const lines = [`fork ${upstream ?? "?"} -> ${fork}: ${created === true ? "created" : "exists"}`];
  for (const report of reports) lines.push(`  ${report.line}`);
  const cloned = cloneLine(clone);
  if (cloned !== undefined) lines.push(cloned);
  lines.push(verdictLine(fork, verdict, reports, clone));

  return { upstream, fork, created, note: null, settings: reports, clone, verdict, lines };
}

/** Fork the upstream, or find the fork, by the name gh prints; harden() proves it is the upstream's. */
function forkOf(gh: Gh, upstream: string): { fork: string; created: boolean } {
  const made = gh(["repo", "fork", upstream, "--default-branch-only", "--clone=false"]);
  const said = `${made.stdout}${made.stderr}`.trim();
  if (made.status !== 0) broken(`gh repo fork ${upstream} failed: ${said}`);

  const created = FORK_URL.exec(made.stdout)?.[1];
  if (created !== undefined) return { fork: created, created: true };

  const exists = FORK_EXISTS.exec(made.stderr)?.[1];
  if (exists !== undefined) return { fork: exists, created: false };

  broken(`gh repo fork ${upstream} named no fork: ${said}`);
}

function forksOf(gh: Gh, login: string): { fork: string; archived: boolean }[] {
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
    broken(`gh repo list ${login} --fork failed: ${failureOf(reply)}`);
  }
  if (parsed.length >= FORK_LIST_LIMIT) {
    broken(
      `gh repo list ${login} --fork returned ${FORK_LIST_LIMIT} forks, the most this command reads in one list, so the account may have more; nothing was changed`,
    );
  }

  const forks: { fork: string; archived: boolean }[] = [];
  for (const entry of parsed) {
    const row =
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    const { nameWithOwner, isArchived } = row;
    if (typeof nameWithOwner !== "string") {
      broken(
        `gh repo list ${login} --fork printed an entry without nameWithOwner: ${JSON.stringify(entry)}`,
      );
    }
    forks.push({ fork: nameWithOwner, archived: isArchived === true });
  }
  return forks;
}

function loginOf(gh: Gh): string {
  const reply = gh(["api", "user", "--jq", ".login"]);
  const login = reply.stdout.trim();
  if (reply.status !== 0 || login === "") {
    broken(`gh cannot name the signed-in account: ${failureOf(reply)}`);
  }
  return login;
}

function exitOf(verdict: Verdict): number {
  if (verdict === "broken") return EXIT_BROKEN;
  if (verdict === "not hardened") return EXIT_NOT_HARDENED;
  return 0;
}

/** The worst verdict among the live forks; an archived fork, left alone, counts for nothing. */
function worst(reports: readonly ForkReport[]): Verdict {
  if (reports.some((report) => report.verdict === "broken")) return "broken";
  if (reports.some((report) => report.verdict === "not hardened")) return "not hardened";
  return "hardened";
}

/** The report as the JSON document carries it: the readings without their printed lines. */
function document(report: ForkReport): Record<string, unknown> {
  const { clone } = report;
  return {
    upstream: report.upstream,
    fork: report.fork,
    created: report.created,
    note: report.note,
    settings: report.settings.map(({ name, state, how }) => ({ name, state, how })),
    clone: clone.kind === "none" ? null : clone,
    verdict: report.verdict,
  };
}

function summaryLine(reports: readonly ForkReport[]): string {
  const live = reports.filter((report) => report.verdict !== "archived");
  const hardened = live.filter((report) => report.verdict === "hardened").length;
  const rest = live
    .filter((report) => report.verdict !== "hardened")
    .map((report) => `${report.fork} ${report.verdict}`);
  const tail = rest.length === 0 ? "" : `; ${rest.join(", ")}`;
  return `HARDENED ${hardened} of ${live.length} forks${tail}`;
}

function run(options: Options, gh: Gh): number {
  let reports: ForkReport[];
  if (options.kind === "all") {
    const login = loginOf(gh);
    reports = forksOf(gh, login).map(({ fork, archived }) =>
      archived
        ? untouched(fork, null, "archived, left alone", "archived")
        : harden(gh, fork, { kind: "listed" }),
    );
  } else {
    const { fork, created } = forkOf(gh, options.upstream);
    const origin: Origin = {
      kind: "asked",
      upstream: options.upstream,
      created,
      clone: options.clone,
    };
    reports = [harden(gh, fork, origin)];
  }

  const verdict = worst(reports);
  if (options.json) {
    console.log(JSON.stringify({ forks: reports.map(document), verdict }, null, 2));
    return exitOf(verdict);
  }

  for (const report of reports) console.log(report.lines.join("\n"));
  if (options.kind === "all") console.log(summaryLine(reports));
  return exitOf(verdict);
}

if (import.meta.main) {
  const { flags, positionals } = readFlags(process.argv.slice(2));
  if (flags.help === true) {
    console.log(USAGE);
    process.exit(0);
  }

  process.exit(run(optionsOf(flags, positionals), ghRunner()));
}
