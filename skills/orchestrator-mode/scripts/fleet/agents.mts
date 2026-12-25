// The agents half of a fleet reading: every transcript under the session's subagents directory, read
// onto its entry, and what stands for each agent now, judged against the bounds and said as an alert,
// a note, or nothing. fleet-events.mts reads them each poll and asks each agent's transition.

import { closeSync, constants, fstatSync, openSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { EventInput, Io, Level } from "../../../session-events/scripts/session-events.mts";
import type { AgentEntry, Target } from "./target.mts";
import { readTail } from "./transcript-tail.mts";
import {
  type Activity,
  type Child,
  displayName,
  initialTranscript,
  isStopped,
  type PendingCall,
  readSidecar,
  readTranscript,
  type Sidecar,
} from "./transcripts.mts";
import {
  byTime,
  FleetReadError,
  fileUrl,
  MINUTE_MS,
  minutesBetween,
  oneLine,
  reasonOf,
  restate,
  type Trouble,
} from "./util.mts";

// A pending call that names its own timeout is stuck this long past it.
const TOOL_GRACE_MINUTES = 10;

// A pending call that names no timeout is stuck past this plain bound.
const TOOL_STUCK_MINUTES = 30;

// A child whose own transcript has not moved for this long is stuck; a moving child never is.
const CHILD_STILL_MINUTES = 30;

// An ended turn is said once this old: its signal takes a moment to reach the one waiting on it.
const ENDED_GRACE_MINUTES = 5;

// A stillness already older than this when first judged is history, one note and never an alert; one that crosses it under the watch stays an alert.
const STALE_HOURS = 24;

// The harness closes a background job's output file with this line.
const EXIT_LINE = /^\[exited with code \d+\]$/;

// Bytes read off the end of a job's output file for its exit line, which is under thirty bytes.
const OUTPUT_TAIL_BYTES = 256;

// Claude Code names a subagent's transcript by its agentId; the sidecar beside it is `agent-<agentId>.meta.json`.
export const TRANSCRIPT_NAME = /^agent-([^/]+)\.jsonl$/;

type Situation =
  | { kind: "fine" }
  | { kind: "unread" }
  | { kind: "stopped" }
  | { kind: "shutdown" }
  | { kind: "tool"; id: string; tool: string; since: string }
  | { kind: "child"; id: string; name: string; moved: string; since: string }
  | { kind: "stranded"; job: string }
  | { kind: "stall"; since: string }
  | { kind: "ended"; since: string; signalled: boolean };

/** One agent's read this poll: the entry read onto a copy, or the file that failed with the sidecar the poll holds for the agent. */
type AgentRead =
  | { ok: true; entry: AgentEntry; moved: boolean }
  | { ok: false; file: string; reason: string; sidecar: Sidecar | null };

export function agentName(agentId: string, entry: AgentEntry | undefined): string {
  return oneLine(displayName(agentId, entry?.sidecar ?? null));
}

/** The fleet agent a pending Agent call spawned, joined through the child's sidecar `toolUseId`: one read, or one listed whose read failed this poll. */
function childOfCall(
  target: Target,
  toolUseId: string,
  failed: ReadonlyMap<string, Sidecar | null>,
): string | undefined {
  const known = Object.keys(target.agents).find(
    (agentId) => target.agents[agentId]?.sidecar?.toolUseId === toolUseId,
  );
  if (known !== undefined) return known;
  for (const [agentId, sidecar] of failed) {
    if (sidecar?.toolUseId === toolUseId) return agentId;
  }
  return undefined;
}

/**
 * The activity of whoever spawned this agent and waits on its signal: the lead's for a sidecar
 * naming no parent or the lead's session, else the fleet agent named, undefined when the fleet
 * never read it.
 */
function parentState(target: Target, entry: AgentEntry): Activity | undefined {
  const parent = entry.sidecar?.parentAgentId ?? null;
  if (parent === null || parent === basename(target.sessionFile, ".jsonl")) {
    return target.lead.state;
  }
  return target.agents[parent]?.state;
}

/**
 * When a child last moved, if its transcript has been still past the bound; null for a moving
 * child or one the fleet has no reading of. A child whose read failed this poll is `unread`: its
 * cached activity is stale, so the parent is not judged from it.
 */
function stillChild(
  target: Target,
  childId: string,
  nowMs: number,
  failed: ReadonlyMap<string, Sidecar | null>,
): string | null | "unread" {
  if (failed.has(childId)) return "unread";
  const moved = target.agents[childId]?.state.lastMovedAt ?? null;
  if (moved === null || nowMs - Date.parse(moved) < CHILD_STILL_MINUTES * MINUTE_MS) return null;
  return moved;
}

/**
 * Whether the harness has closed the job's output file: its last line is the exit line. A file
 * not there yet is a job still running; one that cannot be read is logged and read as running. A
 * job whose own last line spells that footer reads as ended too: the bytes alone say who wrote them.
 */
function jobEnded(path: string, io: Io): boolean {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      io.log(`${path}: ${reasonOf(error)}`);
    }
    return false;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return false;
    const last = readTail(fd, stat.size, OUTPUT_TAIL_BYTES).trimEnd().split("\n").at(-1) ?? "";
    return EXIT_LINE.test(last);
  } finally {
    closeSync(fd);
  }
}

// A finish closes the run it reached the parent in. A message from a sibling resumes the agent in
// its own transcript alone (the sender's map moves, the parent's does not), so a run begun after
// the finish is judged on its own. The run's start is its first assistant line, stamped when
// written; an input's own stamp can be its enqueue time, well behind, and an input still waiting
// for its first line leaves the known start in place.
function finishHolds(child: Child, state: Activity): boolean {
  if (child.outcome !== "finished") return false;
  if (child.finishedAt === null || state.runSince === null) return true;
  return Date.parse(state.runSince) <= Date.parse(child.finishedAt);
}

/**
 * Whether the agent's finish reached the one waiting on it: a spawned child is finished in its
 * parent's child map (an idle notification, a task notice) with no newer input of its own; a
 * foreground child's result closed the parent's call that spawned it. Nothing read of the parent
 * is no signal.
 */
function signalReached(target: Target, agentId: string, entry: AgentEntry): boolean {
  const waiting = parentState(target, entry);
  if (waiting === undefined) return false;
  const child = waiting.children[agentId];
  if (child !== undefined) return finishHolds(child, entry.state);
  const call = entry.sidecar?.toolUseId ?? null;
  return call !== null && !Object.hasOwn(waiting.pending, call);
}

/** The stuck bound of a pending call: its own timeout plus the grace, or the plain bound when it names none. */
function callBoundMs(call: PendingCall): number {
  if (call.timeoutMs === null) return TOOL_STUCK_MINUTES * MINUTE_MS;
  return call.timeoutMs + TOOL_GRACE_MINUTES * MINUTE_MS;
}

/** What a child the agent waits on says: still past the bound, unread when its read failed this poll, null while it moves. */
function childSituation(
  target: Target,
  childId: string,
  since: string,
  nowMs: number,
  failed: ReadonlyMap<string, Sidecar | null>,
): Situation | null {
  const moved = stillChild(target, childId, nowMs, failed);
  if (moved === "unread") return { kind: "unread" };
  if (moved === null) return null;
  return {
    kind: "child",
    id: childId,
    name: agentName(childId, target.agents[childId]),
    moved,
    since,
  };
}

/** What the pending calls say, oldest first: a call on a fleet child still past the bound, or any other call past its bound; fine while every call is within bounds; null with none pending. */
function pendingSituation(
  target: Target,
  state: Activity,
  nowMs: number,
  failed: ReadonlyMap<string, Sidecar | null>,
): Situation | null {
  const pending = Object.entries(state.pending).sort(byTime(([, call]) => call.at));
  for (const [id, call] of pending) {
    const childId = call.tool === "Agent" ? childOfCall(target, id, failed) : undefined;
    if (childId !== undefined) {
      const child = childSituation(target, childId, call.at, nowMs, failed);
      if (child !== null) return child;
      continue;
    }
    if (nowMs - Date.parse(call.at) >= callBoundMs(call)) {
      return { kind: "tool", id, tool: call.tool, since: call.at };
    }
  }
  return pending.length > 0 ? { kind: "fine" } : null;
}

/** What the running children say, oldest first: one still past the bound; fine while every one moves; null with none running. */
function childrenSituation(
  target: Target,
  state: Activity,
  nowMs: number,
  failed: ReadonlyMap<string, Sidecar | null>,
): Situation | null {
  const running = Object.entries(state.children)
    .filter(([, child]) => child.outcome === "running")
    .sort(byTime(([, child]) => child.since));
  for (const [id, child] of running) {
    const situation = childSituation(target, id, child.since, nowMs, failed);
    if (situation !== null) return situation;
  }
  return running.length > 0 ? { kind: "fine" } : null;
}

/** Whether `path` is a directory this process can reach: one under a parent it cannot search is not. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Whether the transcript has been still past `--quiet-after`, the bound an open turn is given; false for one never read. */
function quiet(target: Target, state: Activity, nowMs: number): boolean {
  if (state.lastMovedAt === null) return false;
  return nowMs - Date.parse(state.lastMovedAt) >= target.quietAfterMinutes * MINUTE_MS;
}

/** Whether the agent is idle: its turn ended, or an open turn is quiet. */
function agentIdle(target: Target, state: Activity, nowMs: number): boolean {
  return state.turn === "ended" || quiet(target, state, nowMs);
}

/**
 * What the background jobs say, oldest first: fine while the agent runs; for an idle agent,
 * stranded once one's output ended with no notice, fine while every one runs, and unread while the
 * tasks directory is not there, since no job can be read; null with none.
 */
function jobsSituation(target: Target, state: Activity, nowMs: number, io: Io): Situation | null {
  const jobs = Object.entries(state.jobs).sort(byTime(([, job]) => job.at));
  if (jobs.length === 0) return null;

  // The harness hands a running agent a job's notice at its next tool round and holds an idle agent's until its next input.
  if (!agentIdle(target, state, nowMs)) return { kind: "fine" };

  if (!isDirectory(target.tasksDir)) return { kind: "unread" };

  for (const [job] of jobs) {
    if (jobEnded(join(target.tasksDir, `${job}.output`), io)) return { kind: "stranded", job };
  }
  return { kind: "fine" };
}

/**
 * The trouble of a tasks directory that is not there while a listed agent waits on a job: every
 * such job would read as running for good, and an ended one would never be stranded. The harness
 * makes the directory with the session's first job, so its absence before any job is no trouble,
 * and a stopped or shut-down agent waits on nothing, whatever jobs its transcript left open.
 */
export function jobsOutputTrouble(target: Target, listed: string[]): Trouble | null {
  const waiting = listed.some((agentId) => {
    const entry = target.agents[agentId];
    if (entry === undefined || Object.keys(entry.state.jobs).length === 0) return false;
    return stopOf(target, agentId, entry) === null;
  });
  if (!waiting || isDirectory(target.tasksDir)) return null;
  return {
    text: `fleet: cannot read job output: ${target.tasksDir} is not a directory`,
    url: fileUrl(target.tasksDir),
  };
}

/** What a transcript with nothing pending says by its stillness: a stall past `--quiet-after` while the turn is open and no signal reached the one waiting, an ended turn past the grace, else fine. */
function stillnessSituation(
  target: Target,
  agentId: string,
  entry: AgentEntry,
  nowMs: number,
): Situation {
  const movedAt = entry.state.lastMovedAt;
  if (movedAt === null) return { kind: "fine" };

  const signalled = signalReached(target, agentId, entry);
  if (entry.state.turn === "open" && !signalled) {
    if (!quiet(target, entry.state, nowMs)) return { kind: "fine" };
    return { kind: "stall", since: movedAt };
  }

  const stillMs = nowMs - Date.parse(movedAt);
  if (stillMs < ENDED_GRACE_MINUTES * MINUTE_MS) return { kind: "fine" };
  return { kind: "ended", since: movedAt, signalled };
}

/** Whether the lead stopped the agent: by its id, or, for the lead's own child, by the name its sidecar gives it. */
function stoppedByLead(target: Target, agentId: string, entry: AgentEntry): boolean {
  const ownChild = parentState(target, entry) === target.lead.state;
  return isStopped(target.lead.state, agentId, ownChild ? (entry.sidecar?.name ?? null) : null);
}

/**
 * What ended the agent, null while it runs: the lead's stop, or a shutdown request it approved,
 * whose call stays pending for good since its process ended inside it.
 */
function stopOf(target: Target, agentId: string, entry: AgentEntry): "stopped" | "shutdown" | null {
  if (stoppedByLead(target, agentId, entry)) return "stopped";
  if (Object.values(entry.state.pending).some((call) => call.shutdown)) return "shutdown";
  return null;
}

/**
 * What stands for one agent now, read off its transcript against the bounds: a stop, a shutdown
 * it approved, a stuck call (past its own timeout plus the grace, or the plain bound), a child
 * still past the bound, an idle agent's job whose output ended with no notice, a stall past
 * `--quiet-after`, an ended turn past the grace; else fine, which is moving or waiting within
 * bounds. A turn the transcript leaves open is over once the one waiting on the agent holds its
 * finish: the harness omits the final stop reason when a hook closes the turn, and a completed
 * fork is never a stall.
 */
function situationOf(
  target: Target,
  agentId: string,
  entry: AgentEntry,
  nowMs: number,
  io: Io,
  failed: ReadonlyMap<string, Sidecar | null>,
): Situation {
  // A parent whose read failed this poll is stale: nothing read of it judges this agent.
  const parent = entry.sidecar?.parentAgentId ?? null;
  if (parent !== null && failed.has(parent)) return { kind: "unread" };

  const stop = stopOf(target, agentId, entry);
  if (stop !== null) return { kind: stop };

  const pending = pendingSituation(target, entry.state, nowMs, failed);
  if (pending !== null) return pending;

  const children = childrenSituation(target, entry.state, nowMs, failed);
  if (children !== null) return children;

  const jobs = jobsSituation(target, entry.state, nowMs, io);
  if (jobs !== null) return jobs;

  return stillnessSituation(target, agentId, entry, nowMs);
}

function situationKey(situation: Situation): string {
  switch (situation.kind) {
    case "fine":
    case "unread":
    case "stopped":
    case "shutdown":
      return situation.kind;
    case "tool":
      return `tool:${situation.id}`;
    case "child":
      // The run too: a child finished and resumed between two polls is a new wait, not the old one.
      return `child:${situation.id}:${situation.since}`;
    case "stranded":
      return `stranded:${situation.job}`;
    case "stall":
    case "ended":
      return `${situation.kind}:${situation.since}`;
  }
}

function situationText(name: string, situation: Situation, nowMs: number): string {
  switch (situation.kind) {
    case "fine":
      return `agent ${name}: fine again`;
    case "unread":
      return `agent ${name}: a read its judgment rests on failed`;
    case "stopped":
      return `agent ${name}: stopped by the lead`;
    case "shutdown":
      return `agent ${name}: shut down on request`;
    case "tool":
      return `agent ${name}: stuck ${minutesBetween(nowMs, situation.since)} min on ${situation.tool}`;
    case "child":
      return `agent ${name}: stuck on agent ${situation.name}, ${situation.name} last moved ${minutesBetween(nowMs, situation.moved)} min ago`;
    case "stranded":
      return `agent ${name}: stranded, job ${situation.job} ended with no notice`;
    case "stall":
      return `agent ${name}: stuck ${minutesBetween(nowMs, situation.since)} min mid-turn, nothing pending`;
    case "ended": {
      const head = `agent ${name}: ended ${minutesBetween(nowMs, situation.since)} min ago`;
      return situation.signalled
        ? `${head}, report received`
        : `${head}, no signal reached the lead`;
    }
  }
}

/** The minutes a situation's stillness has held: a stuck call or a stall since it began, a still child since it last moved, an ended turn since it ended; null for one with no duration. */
function heldMinutes(situation: Situation, nowMs: number): number | null {
  switch (situation.kind) {
    case "tool":
    case "stall":
    case "ended":
      return minutesBetween(nowMs, situation.since);
    case "child":
      return minutesBetween(nowMs, situation.moved);
    default:
      return null;
  }
}

/** The minutes a stuck situation has held, the duration its repeats double on; null for an alert said once (an ended turn, a stranded job). */
function stuckMinutes(situation: Situation, nowMs: number): number | null {
  return situation.kind === "ended" ? null : heldMinutes(situation, nowMs);
}

/** The one note for a stillness judged history: how long it has held, and that it predates the watch. */
function historyText(name: string, situation: Situation, held: number): string {
  const head = situation.kind === "ended" ? `ended ${held} min ago` : `still ${held} min`;
  return `agent ${name}: ${head}, long before this watch`;
}

/**
 * The event for one agent this poll, or null. A stop, a shutdown, and an ended turn whose signal
 * arrived are notes, said once while they hold; a return to fine retracts a standing alert with a
 * note; an alert is said on entering and repeated as its duration doubles. A stillness already
 * past the horizon when first judged is history: a note, said once, with nothing to retract. A
 * judgment that rests on a read that failed this poll (a parent, a child, a job's output) is held:
 * nothing said, nothing changed.
 */
export function agentTransition(
  target: Target,
  agentId: string,
  entry: AgentEntry,
  nowMs: number,
  io: Io,
  failed: ReadonlyMap<string, Sidecar | null>,
): EventInput | null {
  const situation = situationOf(target, agentId, entry, nowMs, io, failed);
  if (situation.kind === "unread") return null;
  const name = agentName(agentId, entry);
  const key = situationKey(situation);
  const event = (level: Level, text: string): EventInput => ({
    kind: "agent",
    level,
    text,
    url: fileUrl(entry.path),
    agentId,
  });
  const note = (text: string): EventInput | null => {
    if (entry.said?.level === "note" && entry.said.key === key) return null;
    entry.said = { level: "note", key };
    return event("note", text);
  };

  const over =
    situation.kind === "stopped" ||
    situation.kind === "shutdown" ||
    (situation.kind === "ended" && situation.signalled);
  if (over) return note(situationText(name, situation, nowMs));

  if (situation.kind === "fine") {
    const retract = entry.said?.level === "alert";
    entry.said = null;
    return retract ? event("note", situationText(name, situation, nowMs)) : null;
  }

  // History is a stillness first judged (no alert stands on it) already past the horizon: the
  // lead has nothing left to act on, and a watch started over an old session finds many.
  const standing = entry.said?.level === "alert" ? entry.said : null;
  const held = heldMinutes(situation, nowMs);
  if (standing?.key !== key && held !== null && held >= STALE_HOURS * 60) {
    return note(historyText(name, situation, held));
  }

  const next = restate(
    standing,
    key,
    situationText(name, situation, nowMs),
    stuckMinutes(situation, nowMs),
    nowMs,
  );
  entry.said = next.said;
  return next.announce ? event("alert", next.said.text) : null;
}

/** The subagents directory's entries, null while it has never existed; its absence after a listing is a failed read. */
function listSubagents(target: Target): string[] | null {
  try {
    return readdirSync(target.subagentsDir);
  } catch (error) {
    // The lead may watch before spawning anyone: a directory that has never existed is an empty
    // fleet, so the first poll happens with no agents. Once listed, its absence is a failed read.
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !target.subagentsListed) return null;
    throw new FleetReadError(
      "subagents",
      `fleet: cannot list ${target.subagentsDir}: ${(error as NodeJS.ErrnoException).code ?? "error"}`,
      fileUrl(target.subagentsDir),
    );
  }
}

/**
 * One agent's sidecar and transcript, read onto a copy of its known entry and kept only when both
 * succeed: a sidecar read that returned (null for a removed one) before the transcript read failed
 * must not reach the known entry. A failure carries the sidecar the poll holds for the agent: the
 * one just read, else the known one, else null.
 */
function readAgent(target: Target, agentId: string, name: string): AgentRead {
  const path = join(target.subagentsDir, name);
  const known = target.agents[agentId];
  const entry: AgentEntry =
    known === undefined
      ? { ...initialTranscript(), path, sidecar: null, said: null }
      : structuredClone(known);
  const sidecarName = `agent-${agentId}.meta.json`;

  try {
    entry.sidecar = readSidecar(join(target.subagentsDir, sidecarName));
  } catch (error) {
    return { ok: false, file: sidecarName, reason: reasonOf(error), sidecar: entry.sidecar };
  }

  try {
    return { ok: true, entry, moved: readTranscript(entry, path) };
  } catch (error) {
    return { ok: false, file: name, reason: reasonOf(error), sidecar: entry.sidecar };
  }
}

// The listing is the truth: an agent it no longer shows is gone, with its worktree claims (by
// sidecar and by its commands) and its standing alert; one it still shows whose read failed
// keeps its last good sidecar (the per-agent trouble).
function forgetUnlisted(target: Target, listed: ReadonlySet<string>): void {
  for (const [agentId, entry] of Object.entries(target.agents)) {
    if (listed.has(agentId)) continue;
    entry.sidecar = null;
    entry.said = null;
    entry.state.named = {};
  }
}

/**
 * Reads every transcript under the subagents dir into `target.agents` and returns the ids read
 * this poll. A read that failed is no observation: that agent is not judged from a reading nobody
 * refreshed.
 */
export function readAgents(
  target: Target,
  trouble: Map<string, Trouble>,
  io: Io,
): {
  events: EventInput[];
  busy: boolean;
  refreshed: string[];
  failed: Map<string, Sidecar | null>;
} {
  const events: EventInput[] = [];
  const refreshed: string[] = [];
  // The agents whose read failed this poll, each with the sidecar the poll holds for it (the one
  // just read, else a known agent's saved one, else null): a parent's call finds a child the fleet
  // has not read yet, and holds with it.
  const failed = new Map<string, Sidecar | null>();
  let busy = false;

  const names = listSubagents(target);
  if (names === null) return { events, busy, refreshed, failed };
  target.subagentsListed = true;

  const listed = new Set<string>();
  for (const name of names.sort()) {
    const agentId = TRANSCRIPT_NAME.exec(name)?.[1];
    if (agentId === undefined) continue;
    listed.add(agentId);
    const fresh = target.agents[agentId] === undefined;
    const read = readAgent(target, agentId, name);
    if (!read.ok) {
      // A read that fails is this one agent's trouble, never the poll's: the rest of the fleet is still read.
      io.log(`${agentId}: ${read.reason}`);
      failed.set(agentId, read.sidecar);
      trouble.set(`agent:${agentId}`, {
        text: `fleet: cannot read ${read.file}: ${read.reason}`,
        url: fileUrl(join(target.subagentsDir, read.file)),
      });
      continue;
    }

    // An agent joins the fleet on its first readable poll, so its start is never lost to a failed one.
    target.agents[agentId] = read.entry;
    refreshed.push(agentId);
    busy ||= read.moved;
    if (fresh && target.polls > 0) {
      events.push({
        kind: "agent",
        level: "note",
        text: `agent ${agentName(agentId, read.entry)}: started`,
        url: fileUrl(read.entry.path),
        agentId,
      });
    }
  }

  forgetUnlisted(target, listed);
  return { events, busy, refreshed, failed };
}
