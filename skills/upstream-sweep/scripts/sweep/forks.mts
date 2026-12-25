// The account's forks, branch by branch, against their upstreams. A branch at 0 ahead holds nothing
// the upstream lacks: it is compared against the upstream branch of the same name where one exists
// (a fork made with every branch carries the upstream's own branches), else against the upstream's
// default branch. Before any zero is trusted, one compare that must read ahead runs through the same
// endpoint: the upstream's last two commits on its default branch.

import {
  arrayOf,
  type Failed,
  failureOf,
  type Gh,
  isRecord,
  numberField,
  recordOf,
  refPath,
  stringField,
} from "./gh.mts";
import type { ForkBranch, ForkReport } from "./records.mts";
import { plural } from "./text.mts";

/** The most branches one read lists; a fork with more is said to be read in part. */
const BRANCHES_PAGE = 100;

interface ForkRow {
  readonly fork: string;
  readonly archived: boolean;
}

/** A fork report before any branch was read: the parent and the two default branches. */
interface ForkHead {
  readonly upstream: string;
  readonly upstreamDefault: string;
  readonly forkDefault: string;
}

/** The account's forks, or gh's words for the list that could not be read. */
function forkRows(gh: Gh, login: string): ForkRow[] | Failed {
  const reply = gh([
    "repo",
    "list",
    login,
    "--fork",
    "--limit",
    "1000",
    "--json",
    "nameWithOwner,isArchived",
  ]);
  const rows = arrayOf(reply);
  if (rows === undefined) return { failed: failureOf(reply) };

  const forks: ForkRow[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;

    const fork = stringField(row, "nameWithOwner");
    if (fork !== null) forks.push({ fork, archived: row.isArchived === true });
  }
  return forks;
}

/** The fork's branch names, or gh's words for the list that could not be read. */
function branchNames(gh: Gh, fork: string): string[] | Failed {
  const reply = gh(["api", `repos/${fork}/branches?per_page=${BRANCHES_PAGE}`, "--jq", ".[].name"]);
  if (reply.status !== 0) return { failed: failureOf(reply) };
  return reply.stdout.split("\n").filter((name) => name !== "");
}

/** The compare's `ahead_by`, or the reason it could not be read, with gh's HTTP status. */
function aheadBy(
  gh: Gh,
  upstream: string,
  base: string,
  head: string,
): { ahead: number } | { note: string; http: number | undefined } {
  const reply = gh(["api", `repos/${upstream}/compare/${refPath(base)}...${refPath(head)}`]);
  const ahead = numberField(recordOf(reply), "ahead_by");
  if (ahead === null) return { note: failureOf(reply), http: reply.http };
  return { ahead };
}

/**
 * The control for one upstream: its default branch's last two commits must compare as ahead
 * through the same endpoint every branch is read with. The word for the report, "passed" or
 * "failed" with why.
 */
function controlOf(gh: Gh, upstream: string, defaultBranch: string): string {
  const reply = gh([
    "api",
    `repos/${upstream}/commits?per_page=2&sha=${encodeURIComponent(defaultBranch)}`,
    "--jq",
    ".[].sha",
  ]);
  const [newer, older] = reply.stdout.split("\n").filter((sha) => sha !== "");
  if (reply.status !== 0 || newer === undefined || older === undefined) {
    const commits = `the last two commits of ${upstream}:${defaultBranch}`;
    return `failed, ${commits} were not readable, ${failureOf(reply)}`;
  }

  const read = aheadBy(gh, upstream, older, newer);
  if ("note" in read) return `failed, the control compare was not readable, ${read.note}`;
  if (read.ahead < 1) {
    return `failed, the control compare read ${read.ahead} ahead, so zeros are not evidence`;
  }
  return "passed";
}

/** One branch against the upstream's branch of the same name, else against its default branch. */
function branchReport(gh: Gh, login: string, head: ForkHead, name: string): ForkBranch {
  const { upstream, upstreamDefault } = head;
  const ref = `${login}:${name}`;
  const sameName = name === upstreamDefault ? undefined : aheadBy(gh, upstream, name, ref);
  if (sameName !== undefined && "ahead" in sameName) {
    return { name, aheadBy: sameName.ahead, note: `against ${name}` };
  }
  if (sameName !== undefined && sameName.http !== 404) {
    return { name, aheadBy: null, note: sameName.note };
  }

  const read = aheadBy(gh, upstream, upstreamDefault, ref);
  if ("note" in read) return { name, aheadBy: null, note: read.note };
  return { name, aheadBy: read.ahead, note: `against ${upstreamDefault}` };
}

function unread(fork: string, head: Partial<ForkHead>, control: string): ForkReport {
  return {
    fork,
    upstream: head.upstream ?? null,
    upstreamDefault: head.upstreamDefault ?? null,
    forkDefault: head.forkDefault ?? null,
    control,
    branchesRead: "unread",
    branches: [],
  };
}

function forkReport(gh: Gh, login: string, fork: string): ForkReport {
  const reply = gh(["api", `repos/${fork}`]);
  const repository = recordOf(reply);
  if (repository === undefined) {
    return unread(fork, {}, `failed, the fork could not be read, ${failureOf(reply)}`);
  }

  const parent = isRecord(repository.parent) ? repository.parent : undefined;
  const upstream = stringField(parent, "full_name");
  const upstreamDefault = stringField(parent, "default_branch");
  const forkDefault = stringField(repository, "default_branch");
  if (upstream === null || upstreamDefault === null) {
    return unread(
      fork,
      { forkDefault: forkDefault ?? undefined },
      "failed, the parent was not readable",
    );
  }
  if (forkDefault === null) {
    const why =
      "failed, the fork's default branch was not readable, so no zero can be told from it";
    return unread(fork, { upstream, upstreamDefault }, why);
  }

  const head: ForkHead = { upstream, upstreamDefault, forkDefault };
  const names = branchNames(gh, fork);
  if ("failed" in names) {
    return unread(fork, head, `failed, the branches were not readable, ${names.failed}`);
  }

  const control = controlOf(gh, upstream, upstreamDefault);
  const branches: ForkBranch[] = names.map((name) => {
    if (control !== "passed") return { name, aheadBy: null, note: "control failed" };
    return branchReport(gh, login, head, name);
  });
  const branchesRead = names.length >= BRANCHES_PAGE ? `first ${BRANCHES_PAGE}` : "all";
  return { fork, ...head, control, branchesRead, branches };
}

/** What a fork's reading left unread, as one blind line: a failed control, or a count of the branches whose compare failed. */
function forkBlind(report: ForkReport, blind: string[]): void {
  if (report.control !== "passed") {
    blind.push(`${report.fork}: control ${report.control}`);
    return;
  }
  const unread = report.branches.filter((branch) => branch.aheadBy === null).length;
  if (unread === 0) return;

  blind.push(`${report.fork}: ${plural(unread, "branch", "branches")} not compared`);
}

/** Every live fork of the account, read against its upstream, each failed read a blind line; undefined when the list itself failed. */
export function forkReports(gh: Gh, login: string, blind: string[]): ForkReport[] | undefined {
  const rows = forkRows(gh, login);
  if ("failed" in rows) {
    blind.push(`the fork list could not be read, ${rows.failed}`);
    return undefined;
  }

  const reports = rows.filter((row) => !row.archived).map((row) => forkReport(gh, login, row.fork));
  for (const report of reports) forkBlind(report, blind);
  return reports;
}
