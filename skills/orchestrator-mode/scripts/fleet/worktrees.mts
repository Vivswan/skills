// The worktrees half of a fleet reading: the repository's worktrees no agent claims, each read against
// its last reading for a head move, a wipe, an idle after work, and a gone. fleet-events.mts reads them
// each poll under --repo.

import { basename, resolve } from "node:path";
import type { EventInput } from "../../../session-events/scripts/session-events.mts";
import { discoverWorktrees, type WorktreeRow, worktreeRow } from "./git.mts";
import { attributeProcesses, type ProcessRow } from "./processes.mts";
import type { Target, WorktreeEntry } from "./target.mts";
import { realPath } from "./transcripts.mts";
import {
  FleetReadError,
  fileUrl,
  MINUTE_MS,
  plural,
  restate,
  type Trouble,
  WRAPPER_PID,
} from "./util.mts";

// An unclaimed worktree that worked is idle after this many polls with no worker and no change.
const IDLE_POLLS = 2;

// A worktree the lead's own command named stays the lead's this long after the newest such command.
const LEAD_CLAIM_MINUTES = 30;

// A lone shell parked on a worktree is presence, not work; anything else beside it (a sleep too) is alive.
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh"]);

// Sha characters an event text shows for a head; git resolves the prefix.
const SHORT_SHA = 7;

interface WorktreeActivity {
  working: boolean;
  workSeen: boolean;
  idle: boolean;
  idlePolls: number;
}

/** The process reading over the discovered worktrees; `attributionOk` is false under a degraded or downed lsof, when no process list is verified. */
interface ProcessReading {
  processesByWorktree: Map<string, ProcessRow[]>;
  attributionOk: boolean;
}

function treeOf(row: WorktreeRow & { ok: true }): string {
  return `${row.newestDirtyMtime ?? "-"} ${row.statusHash}`;
}

function fingerprintOf(row: WorktreeRow & { ok: true }): string {
  return `${row.headSha} ${treeOf(row)}`;
}

// The daemon's own rows, itself and the process that wraps it, are never workers, wherever they stand.
function countProcesses(processes: ProcessRow[]): { workers: number; shells: number } {
  let workers = 0;
  let shells = 0;
  for (const row of processes) {
    if (row.pid === process.pid || row.pid === WRAPPER_PID) continue;
    if (SHELLS.has(basename(row.command))) shells += 1;
    else workers += 1;
  }
  return { workers, shells };
}

/**
 * The worktrees agents claim, by a sidecar's path or by naming the path (or one under it) in a
 * tool call's input at any time in the watch. The lead's own tool calls claim the same way, for
 * LEAD_CLAIM_MINUTES after the newest one naming the worktree: a gate or a restack names every
 * builder's worktree in passing, and a permanent claim would hide a worker's idle line. The
 * repository's main checkout is never claimed by a command: every agent reads files there.
 */
function claimedWorktrees(
  target: Target,
  paths: string[],
  repo: string,
  nowMs: number,
): Set<string> {
  const claimed = new Set<string>();
  const checkout = realPath(resolve(repo));
  const roots = paths.map((path) => realPath(resolve(path))).filter((root) => root !== checkout);
  const claim = (named: string): void => {
    for (const root of roots) {
      if (named === root || named.startsWith(`${root}/`)) claimed.add(root);
    }
  };
  for (const entry of Object.values(target.agents)) {
    if (entry.sidecar?.worktreePath) claimed.add(realPath(resolve(entry.sidecar.worktreePath)));
    for (const named of Object.keys(entry.state.named)) claim(named);
  }
  for (const [named, at] of Object.entries(target.lead.state.named)) {
    if (nowMs - Date.parse(at) < LEAD_CLAIM_MINUTES * MINUTE_MS) claim(named);
  }
  return claimed;
}

/** The head and wipe transitions against the last reading: a head that moved is a note, a tree with under half its files at HEAD is an alert. */
function headTransitions(
  previous: WorktreeEntry | undefined,
  row: WorktreeRow & { ok: true },
  label: string,
  url: string,
): EventInput[] {
  const events: EventInput[] = [];
  if (previous?.headSha != null && previous.headSha !== row.headSha) {
    events.push({
      kind: "head",
      level: "note",
      text: `${label}: head moved to ${row.headSha.slice(0, SHORT_SHA)}`,
      url,
      worktree: row.worktree,
      sha: row.headSha,
    });
  }
  if (previous?.treeFileCount != null && row.treeFileCount < previous.treeFileCount / 2) {
    events.push({
      kind: "wipe",
      level: "alert",
      text: `${label}: tree at HEAD shrank from ${plural(previous.treeFileCount, "file")} to ${row.treeFileCount}`,
      url,
      worktree: row.worktree,
      sha: row.headSha,
    });
  }
  return events;
}

// Work is a worker in the row or a dirty-tree change; a bare head move with a clean tree and no
// process (the lead restacking from outside) is not. Under a downed or degraded lsof an empty
// process list is not verified inactivity, so the idle count holds at zero.
function activityOf(
  previous: WorktreeEntry | undefined,
  workers: number,
  tree: string,
  attributionOk: boolean,
): WorktreeActivity {
  const working = workers > 0 || (previous !== undefined && previous.tree !== tree);
  const workSeen = (previous?.workSeen ?? false) || working;
  const idle = attributionOk && !working && previous !== undefined;
  const idlePolls = idle ? previous.idlePolls + 1 : 0;
  return { working, workSeen, idle, idlePolls };
}

/** The head, wipe, idle, and active transitions of one worktree against its last reading; the first reading says nothing. */
function worktreeTransitions(
  target: Target,
  row: WorktreeRow & { ok: true },
  attributionOk: boolean,
  nowMs: number,
): { events: EventInput[]; moved: boolean } {
  const label = `worktree ${row.branch ?? row.headSha.slice(0, SHORT_SHA)}`;
  const url = fileUrl(row.worktree);
  const fingerprint = fingerprintOf(row);
  const tree = treeOf(row);
  const processes = countProcesses(row.processes);
  const previous = target.worktrees[row.worktree];
  const moved = previous?.fingerprint !== fingerprint;
  const events = headTransitions(previous, row, label, url);
  const activity = activityOf(previous, processes.workers, tree, attributionOk);

  let said = previous?.said ?? null;
  if (said !== null && activity.working) {
    events.push({
      kind: "active",
      level: "note",
      text: `${label}: active again`,
      url,
      worktree: row.worktree,
    });
    said = null;
  }
  if (activity.idle && activity.workSeen && (said !== null || activity.idlePolls >= IDLE_POLLS)) {
    const next = restate(
      said,
      "idle",
      `${label}: idle ${plural(activity.idlePolls, "poll")} after work`,
      activity.idlePolls,
      nowMs,
    );
    said = next.said;
    if (next.announce) {
      events.push({ kind: "idle", level: "alert", text: said.text, url, worktree: row.worktree });
    }
  }

  target.worktrees[row.worktree] = {
    branch: row.branch,
    headSha: row.headSha,
    treeFileCount: row.treeFileCount,
    fingerprint,
    tree,
    processes,
    idlePolls: activity.idlePolls,
    workSeen: activity.workSeen,
    said,
  };
  return { events, moved };
}

/** The process reading for the unclaimed worktrees; a degraded or downed lsof is trouble, and no process list read under it is verified. */
async function processReading(
  paths: string[],
  trouble: Map<string, Trouble>,
  repo: string,
): Promise<ProcessReading> {
  const attributed = await attributeProcesses(paths);
  const lsof = attributed.lsofLine?.lsof ?? null;
  if (lsof?.ok === true) {
    trouble.set("lsof", {
      text: `fleet: process attribution degraded: ${lsof.note}`,
      url: fileUrl(repo),
    });
  }
  if (lsof?.ok === false) {
    trouble.set("lsof", {
      text: `fleet: process attribution is down: ${lsof.error}`,
      url: fileUrl(repo),
    });
  }
  return { processesByWorktree: attributed.processesByWorktree, attributionOk: lsof === null };
}

/** The `gone` note for each saved worktree the discovery no longer lists, dropped from the saved rows; one claimed since its last reading is its agent's, gone or not, and says nothing. */
function goneTransitions(
  target: Target,
  seen: ReadonlySet<string>,
  claimed: ReadonlySet<string>,
): EventInput[] {
  const events: EventInput[] = [];
  for (const [path, entry] of Object.entries(target.worktrees)) {
    if (seen.has(path)) continue;
    delete target.worktrees[path];
    if (claimed.has(resolve(path))) continue;
    events.push({
      kind: "gone",
      level: "note",
      text: `worktree ${entry.branch ?? path}: gone`,
      url: fileUrl(path),
      worktree: path,
      sha: entry.headSha,
    });
  }
  return events;
}

export async function readWorktrees(
  target: Target,
  repo: string,
  trouble: Map<string, Trouble>,
  nowMs: number,
): Promise<{ events: EventInput[]; busy: boolean }> {
  const events: EventInput[] = [];
  let busy = false;

  const discovered = await discoverWorktrees(repo);
  if (!discovered.ok) {
    throw new FleetReadError("worktrees", `fleet: ${discovered.reason}`, fileUrl(repo));
  }

  // A claimed worktree is its agent's: no reading while the claim holds, a fresh one after, and
  // no process reading at all when every worktree is claimed, so a downed lsof is trouble only
  // when an unclaimed worktree needs it. The claims are read against the rows saved too, so a
  // worktree claimed and removed between two polls says no `gone`. Attribution still runs over
  // every discovered path: a worker in a claimed nested worktree must not land on its ancestor.
  const claimed = claimedWorktrees(
    target,
    [...discovered.paths, ...Object.keys(target.worktrees)],
    repo,
    nowMs,
  );
  const unclaimed = discovered.paths.filter((path) => !claimed.has(resolve(path)));
  let reading: ProcessReading = { processesByWorktree: new Map(), attributionOk: true };
  if (unclaimed.length > 0) reading = await processReading(discovered.paths, trouble, repo);

  const seen = new Set<string>();
  for (const path of unclaimed) {
    seen.add(path);
    const row = await worktreeRow(path, null, reading.processesByWorktree.get(path) ?? []);
    if (!row.ok) {
      trouble.set(`worktree:${path}`, {
        text: `fleet: worktree ${path}: ${row.error}`,
        url: fileUrl(path),
      });
      const known = target.worktrees[path];
      if (known !== undefined) known.idlePolls = 0;
      continue;
    }
    const outcome = worktreeTransitions(target, row, reading.attributionOk, nowMs);
    events.push(...outcome.events);
    busy ||= outcome.moved;
  }

  // A successful discovery is the truth: a worktree it no longer lists is gone, said once, with
  // its last head so the lead can find the branch; a failed discovery threw above and says nothing.
  events.push(...goneTransitions(target, seen, claimed));
  return { events, busy };
}
