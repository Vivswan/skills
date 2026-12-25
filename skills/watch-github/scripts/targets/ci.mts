// The CI judgment over one head, shared by the PR and branch targets: the verdict kinds, the
// green, red, missing, and none rules over a rollup and the runs read for the head
// (../github/check-suites.mts), and the verdict as the event line a target delivers. Pure over read
// data, except the reads judgeCi makes: the whole run list of a head past one page of suites, and
// the failed jobs a red names once.

import {
  discoverRuns,
  type FailedJob,
  type Run,
  readFailedJobs,
  type Suites,
} from "../github/check-suites.mts";
import { GhError } from "../github/gh.mts";

// GitHub's settled rollup states; EXPECTED and PENDING are still moving, and null is no checks at all.
const TERMINAL_ROLLUPS = new Set(["SUCCESS", "FAILURE", "ERROR"]);

/** Polls a head may show no checks at all (no rollup) before a named gate is called missing; a run can register seconds after a push. */
export const NO_RUN_POLLS = 2;

// --- judgment ----------------------------------------------------------------

/**
 * The unit of judgment is the workflow: re-triggers stack several runs of one workflow on one SHA,
 * and a concurrency group cancels all but the newest, so judging every run would report a green
 * pipeline as red. Grouped by workflow id, not name, since two workflow files can share a name.
 * Run ids are monotonic, so the highest id is the newest.
 */
export function selectLatest(runs: Run[]): Run[] {
  const sorted = [...runs].sort((a, b) => b.id - a.id);
  const seen = new Set<number>();
  const latest: Run[] = [];
  for (const run of sorted) {
    if (run.workflowId !== null) {
      if (seen.has(run.workflowId)) continue;
      seen.add(run.workflowId);
    }
    latest.push(run);
  }
  return latest;
}

/** A completed run that did not pass: cancelled with no newer run to supersede it counts, since no verdict was delivered. */
export function isFailed(run: Run): boolean {
  return (
    run.status === "completed" &&
    run.conclusion !== null &&
    run.conclusion !== "success" &&
    run.conclusion !== "skipped"
  );
}

export type Verdict =
  /** `bystanders`: with gates named, the latest runs outside them that failed, named on the green line so the gates' green does not hide a red the landing rules count. */
  | { kind: "green"; latest: Run[]; bystanders: Run[] }
  /** `missing`: gates with no run although the rollup settled, named on the red line so the red does not hide them. */
  | { kind: "red"; latest: Run[]; failed: Run[]; missing: string[] }
  | { kind: "pending" }
  /** A named gate has no run once CI settled, or after two polls on a head with no checks at all: a typo in the name, or a workflow that does not trigger here. */
  | { kind: "missing"; gates: string[]; settled: boolean }
  /** No checks at all and no gate named: a head nothing runs on, with nothing to judge and nothing to say. */
  | { kind: "none" };

function judgeRollup(rollup: string | null, latest: Run[]): Verdict {
  if (rollup === "SUCCESS") return { kind: "green", latest, bystanders: [] };
  if (TERMINAL_ROLLUPS.has(rollup ?? "")) {
    return { kind: "red", latest, failed: latest.filter(isFailed), missing: [] };
  }
  if (rollup === null) return { kind: "none" };
  return { kind: "pending" };
}

/**
 * Green is every named gate's latest run passed, or, with no gate named, the aggregate rollup
 * SUCCESS. Red is any named gate's latest run failed, or the rollup FAILURE or ERROR with no gate.
 * A named gate with no run is pending until the rollup settles, then missing; `waited` says the
 * head has had no checks at all for long enough (two polls) to call the gate missing without a
 * rollup, since a head nothing runs on never settles. With no gate, a head with no rollup has no
 * CI, whatever suites it lists (a run with no job yet makes none): read as pending it would hold
 * the busy interval and a suites read every poll for good.
 */
export function judgeHead(
  rollup: string | null,
  runs: Run[],
  gates: string[],
  waited = false,
): Verdict {
  const latest = selectLatest(runs);
  if (gates.length === 0) return judgeRollup(rollup, latest);

  const settled = TERMINAL_ROLLUPS.has(rollup ?? "");
  // Two workflow files can share a name: every latest run under a gate's name is that gate's.
  const gateRuns = latest.filter((run) => gates.includes(run.name));
  const failed = gateRuns.filter(isFailed);
  const absent = gates.filter((gate) => !gateRuns.some((run) => run.name === gate));
  if (failed.length > 0) return { kind: "red", latest, failed, missing: settled ? absent : [] };
  if (absent.length > 0) {
    if (settled) return { kind: "missing", gates: absent, settled: true };
    return waited ? { kind: "missing", gates: absent, settled: false } : { kind: "pending" };
  }
  if (gateRuns.some((run) => run.status !== "completed" || run.conclusion === null)) {
    return { kind: "pending" };
  }
  return {
    kind: "green",
    latest,
    bystanders: latest.filter((run) => !gates.includes(run.name) && isFailed(run)),
  };
}

// --- the verdict as an event -----------------------------------------------------

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const names = (runs: Run[]): string => [...new Set(runs.map((run) => run.name))].sort().join(", ");

export type CiState = Verdict["kind"];

/** A head's CI is still moving: pending or expected, not settled and not absent. */
export function rollupPending(rollup: string | null): boolean {
  return rollup !== null && !TERMINAL_ROLLUPS.has(rollup);
}

export type CiEvent = {
  kind: "ci" | "trouble";
  text: string;
  url: string;
  state: Exclude<CiState, "pending" | "none">;
};

/**
 * What a settled verdict says, as one string a target keeps to tell the same verdict from a new
 * one: the kind, and the gates it found absent. Null while pending, and for a head with no CI.
 */
export function verdictKey(verdict: Verdict): string | null {
  switch (verdict.kind) {
    case "pending":
    case "none":
      return null;
    case "green":
      return verdict.bystanders.length > 0 ? `green; red: ${names(verdict.bystanders)}` : "green";
    case "red":
      return verdict.missing.length > 0 ? `red; no run of ${verdict.missing.join(", ")}` : "red";
    case "missing":
      return `missing ${verdict.gates.join(", ")}`;
  }
}

function failedJobsOf(failed: Run[], short: string, log: (line: string) => void): FailedJob[] {
  if (failed.length === 0) return [];

  try {
    return readFailedJobs(failed);
  } catch (error) {
    if (!(error instanceof GhError)) throw error;
    log(`failed jobs of ${short}: ${error.message}`);
    return [];
  }
}

function describeRed(
  label: string,
  short: string,
  verdict: Extract<Verdict, { kind: "red" }>,
  checksUrl: string,
  log: (line: string) => void,
): CiEvent {
  const jobs = failedJobsOf(verdict.failed, short, log);
  // A failed run the read returned no job for (a failure outside a job, or a read that failed)
  // is still named, after the jobs, so one workflow's job rows never hide another's failure.
  const parts = jobs.map(
    (job) => `${job.workflow} / ${job.job}${job.step === null ? "" : ` / ${job.step}`}`,
  );
  for (const run of verdict.failed) {
    if (!jobs.some((job) => job.suiteId === run.suiteId)) parts.push(run.name);
  }
  if (parts.length === 0) parts.push("a check outside Actions");
  if (verdict.missing.length > 0) parts.push(`no run of ${verdict.missing.join(", ")}`);
  return {
    kind: "ci",
    state: "red",
    text: [`${label}: CI red on ${short}`, ...parts.map((part) => `  ${part}`)].join("\n"),
    url: verdict.failed[0]?.url ?? checksUrl,
  };
}

/**
 * The verdict as the event says it, for a head labelled `label`: one line, with a list under it
 * indented. A red lists each failed job's workflow, job, and first failed step from one more read;
 * when that read fails, the workflows alone, and the verdict stands. Null while pending, and for a
 * head with no CI.
 */
export function describeVerdict(
  label: string,
  sha: string,
  verdict: Verdict,
  checksUrl: string,
  log: (line: string) => void,
): CiEvent | null {
  const short = sha.slice(0, 7);
  switch (verdict.kind) {
    case "pending":
    case "none":
      return null;
    case "green": {
      const lines = [
        `${label}: CI green on ${short}: ${plural(verdict.latest.length, "workflow")}`,
      ];
      if (verdict.bystanders.length > 0) {
        lines.push(`  other checks red: ${names(verdict.bystanders)}`);
      }
      return { kind: "ci", state: "green", text: lines.join("\n"), url: checksUrl };
    }
    case "missing":
      return {
        kind: "trouble",
        state: "missing",
        text: verdict.settled
          ? `${label}: CI settled on ${short} with no run of ${verdict.gates.join(", ")}, check the workflow name`
          : `${label}: no checks on ${short} after ${NO_RUN_POLLS} polls and no run of ${verdict.gates.join(", ")}, check the workflow name`,
        url: checksUrl,
      };
    case "red":
      return describeRed(label, short, verdict, checksUrl, log);
  }
}

/** What a target keeps of a head's CI between polls: where the judgment stands, the verdict last delivered (verdictKey), and the polls the head showed no checks at all. */
export interface CiCursor {
  ci: CiState;
  verdict: string | null;
  noRuns: number;
}

/** One head as a poll judges it: the suites page the repository read embedded (null while its CI is not read), the gates named on it, and what the verdict line needs. */
export interface CiHead {
  label: string;
  repo: string;
  sha: string;
  rollupState: string | null;
  suites: Suites | null;
  gates: string[];
  checksUrl: string;
}

/**
 * The CI cursor a poll starts from. A new head has no verdict, so its first verdict is news; a
 * rollup that moves after a verdict is judged again, and the same verdict stays silent.
 */
export function carriedCi(
  previous: CiCursor | null,
  headMoved: boolean,
  rollupMoved: boolean,
): CiCursor {
  if (previous === null || headMoved) return { ci: "pending", verdict: null, noRuns: 0 };

  const ci = rollupMoved ? "pending" : previous.ci;
  return { ci, verdict: previous.verdict, noRuns: previous.noRuns };
}

/**
 * The cursor after judging a head's suites this poll, and the verdict as an event when it is news:
 * a verdict is described (a red reads its failed jobs) only when its key differs from the last
 * delivered. A head whose suites were not read keeps its cursor; one past a page of suites is
 * read whole first.
 */
export function judgeCi(
  cursor: CiCursor,
  head: CiHead,
  log: (line: string) => void,
): { cursor: CiCursor; event: CiEvent | null } {
  if (head.suites === null) return { cursor, event: null };

  const runs = head.suites.complete ? head.suites.runs : discoverRuns(head.repo, head.sha);
  const noRuns = head.rollupState === null ? cursor.noRuns + 1 : 0;
  const judged = judgeHead(head.rollupState, runs, head.gates, noRuns >= NO_RUN_POLLS);
  const key = verdictKey(judged);
  if (key === null || key === cursor.verdict) {
    return { cursor: { ci: judged.kind, verdict: cursor.verdict, noRuns }, event: null };
  }

  const event = describeVerdict(head.label, head.sha, judged, head.checksUrl, log);
  return { cursor: { ci: judged.kind, verdict: key, noRuns }, event };
}
