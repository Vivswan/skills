// The harness the fleet-events suites share: a session directory laid out the way Claude Code writes
// one, hand-written transcript lines with timestamps in the past so a wait ages without sleeping, and
// the daemon driven by `watch` and `poll`. An alert reaches the inbox as a message; a note reaches the
// events log alone, where `wait` and the rows below read it. A factory over the session-events harness,
// as that harness is over tempDirs: each suite calls fleetEventsHarness() at its top level, so the hooks
// bind to that file.

import { beforeAll, expect } from "bun:test";
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "../../scripts/lib.mts";
import {
  digest,
  type Harness,
  type Program,
  type Scenario,
  sessionEventsHarness,
} from "./session-events-scenario";

export const SCRIPT = join(ROOT, "skills", "orchestrator-mode", "scripts", "fleet-events.mts");
export const PROGRAM: Program = { script: SCRIPT, source: "fleet-events", env: () => ({}) };
const SOURCE = "fleet-events";
export const SESSION = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
export const A = "a1b2c3d4e5f60718";
export const B = "b2c3d4e5f6071829";
export const C = "c3d4e5f607182930";
export const D = "d4e5f60718293041";
export const E = "e5f6071829304152";
export const F = "f60718293041526a";
export const G = "f718293041526a7b";
export const H = "f8293041526a7b8c";
export const I = "f93041526a7b8c9d";
export const J = "fa41526a7b8c9d0e";
export const K = "fb526a7b8c9d0e1f";

export const MARKER = "MARKER-sunflower-9c1d";
export const GIT_TIMEOUT = 60_000;
export const TRACKS = { "wt-a": "track-a", "wt-b": "track-b" };
export const USER_TMP = `claude-${process.getuid?.() ?? 0}`;
export const TWO_MINUTES_MS = 120_000;
export const HOUR_MS = 3_600_000;
export const FOUR_DAYS_MINUTES = 4 * 24 * 60;

export type Line = Record<string, unknown>;

let uuid = 0;

/** One suite's harness: the session-events harness, with the script built before its first scenario. */
export function fleetEventsHarness(): Harness {
  const made = sessionEventsHarness();
  // The first run of a cold checkout installs and bundles the script, which outlasts a scenario's wait for the daemon's banner.
  beforeAll(() => {
    const help = Bun.spawnSync([process.execPath, SCRIPT, "--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toMatch(/^usage: fleet-events\.mts/);
    for (const line of help.stdout.toString().split("\n")) expect(line.length).toBeLessThan(100);
  }, 120_000);
  return made;
}

export function ago(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function envelope(type: string, timestamp: string, agentId: string | null): Line {
  uuid += 1;
  const line: Line = {
    type,
    uuid: `u${uuid}`,
    parentUuid: uuid > 1 ? `u${uuid - 1}` : null,
    timestamp,
    sessionId: SESSION,
    cwd: "/home/user/repo",
    gitBranch: "feat/example",
  };
  if (agentId !== null) {
    line.agentId = agentId;
    line.isSidechain = true;
  }
  return line;
}

export function toolUse(
  timestamp: string,
  id: string,
  name: string,
  input: Line,
  agentId: string | null = A,
): Line {
  return {
    ...envelope("assistant", timestamp, agentId),
    message: {
      id: `msg_${id}`,
      role: "assistant",
      content: [{ type: "tool_use", id, name, input }],
      stop_reason: "tool_use",
    },
    apiBlockIndex: 0,
  };
}

export function said(
  timestamp: string,
  stopReason: string | null,
  agentId: string | null = A,
): Line {
  return {
    ...envelope("assistant", timestamp, agentId),
    message: {
      id: "msg_text",
      role: "assistant",
      content: [{ type: stopReason === null ? "thinking" : "text", text: "done" }],
      stop_reason: stopReason,
    },
    apiBlockIndex: 0,
  };
}

export function toolResult(
  timestamp: string,
  toolUseId: string,
  options: { content?: unknown; toolUseResult?: unknown; agentId?: string | null } = {},
): Line {
  return {
    ...envelope("user", timestamp, options.agentId === undefined ? A : options.agentId),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: options.content ?? "ok" }],
    },
    toolUseResult: options.toolUseResult ?? { stdout: "ok", stderr: "" },
  };
}

export function userText(timestamp: string, text: string, agentId: string | null = A): Line {
  return { ...envelope("user", timestamp, agentId), message: { role: "user", content: text } };
}

export function attachment(timestamp: string, body: Line, agentId: string | null = A): Line {
  return { ...envelope("attachment", timestamp, agentId), attachment: body };
}

export function notice(taskId: string, status = "completed"): string {
  return `<task-notification>\n<task-id>${taskId}</task-id>\n<status>${status}</status>\n<summary>the task finished</summary>\n</task-notification>`;
}

/** A teammate's idle notification as the lead's transcript carries it. */
export function idle(name: string): string {
  return `<teammate-message teammate_id="${name}" summary="idle">\n{"type":"idle_notification","agent":"${name}"}\n</teammate-message>`;
}

/** A finished exchange: a Bash call and its result, both at `timestamp`. */
export function exchange(timestamp: string, id: string, agentId: string = A): Line[] {
  return [
    toolUse(timestamp, id, "Bash", { command: "bun test" }, agentId),
    toolResult(timestamp, id, { agentId }),
  ];
}

/** A Bash call still pending since `timestamp`, with the call's own timeout when given. */
export function pendingBash(
  timestamp: string,
  id: string,
  agentId: string,
  timeout?: number,
): Line {
  const input: Line = { command: "bun run check" };
  if (timeout !== undefined) input.timeout = timeout;
  return toolUse(timestamp, id, "Bash", input, agentId);
}

interface SessionDir {
  dir: string;
  subagents: string;
  sessionFile: string;
}

/** A session directory as Claude Code lays one out: <root>/<sessionId>/subagents/ and <root>/<sessionId>.jsonl beside it. */
export function sessionDir(root: string): SessionDir {
  const dir = join(root, SESSION);
  const subagents = join(dir, "subagents");
  mkdirSync(subagents, { recursive: true });
  const sessionFile = join(root, `${SESSION}.jsonl`);
  writeFileSync(sessionFile, "");
  return { dir, subagents, sessionFile };
}

/** Appends the lines and sets the file's mtime to the newest of them, as a file last written then would carry. */
export function appendLines(path: string, lines: Line[]): void {
  appendFileSync(path, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  const newest = Math.max(...lines.map((line) => Date.parse(line.timestamp as string)));
  utimesSync(path, new Date(newest), new Date(newest));
}

export function writeAgent(
  session: SessionDir,
  agentId: string,
  meta: Line,
  lines: Line[],
): string {
  writeFileSync(join(session.subagents, `agent-${agentId}.meta.json`), JSON.stringify(meta));
  const path = join(session.subagents, `agent-${agentId}.jsonl`);
  writeFileSync(path, "");
  appendLines(path, lines);
  return path;
}

export function fileUrl(path: string): string {
  return pathToFileURL(path).href;
}

/** The lead's transcript lines spawning a named teammate whose result carries the agent id. */
export function spawnLines(id: string, name: string, agentId: string, timestamp = ago(30)): Line[] {
  return [
    toolUse(
      timestamp,
      id,
      "Agent",
      { name, description: "build", subagent_type: "general-purpose", prompt: "build" },
      null,
    ),
    toolResult(timestamp, id, {
      toolUseResult: { status: "teammate_spawned", agentId, name },
      agentId: null,
    }),
  ];
}

/** The harness's temp root the watch is told about, and the tasks directory it lays out under it for this session. */
export function claudeTmp(s: Scenario): { root: string; tasks: string } {
  const root = join(s.fixtureDir, "claude-tmp");
  return { root, tasks: join(root, USER_TMP, basename(s.fixtureDir), SESSION, "tasks") };
}

/** `watch` of the session directory with the harness temp root set, so a job's output file is found under the fixture. */
export function watch(s: Scenario, inbox: string, session: SessionDir, ...flags: string[]): void {
  const result = s.run(["watch", session.dir, ...flags], {
    inbox,
    env: { CLAUDE_CODE_TMPDIR: claudeTmp(s).root },
  });
  expect(result.code).toBe(0);
}

/** The saved target as JSON holds it: the maps a test rewrites into an older version's shape. */
export interface PersistedTarget {
  polls: number;
  subagentsListed?: boolean;
  tasksDir?: string;
  lead: { cursor: Record<string, unknown>; state: Record<string, unknown> };
  agents: Record<string, Record<string, unknown> & { state: Record<string, unknown> }>;
  worktrees: Record<string, Record<string, unknown>>;
  trouble: Record<string, unknown>;
}

export function persistedTarget(s: Scenario): PersistedTarget {
  const targets = Object.values(s.state().targets);
  expect(targets).toHaveLength(1);
  return targets[0] as PersistedTarget;
}

/** Rewrites the one saved target in place while the daemon is stopped. */
export function rewriteState(s: Scenario, mutate: (target: PersistedTarget) => void): void {
  const state = s.state();
  for (const target of Object.values(state.targets as Record<string, PersistedTarget>))
    mutate(target);
  writeFileSync(s.files().state, JSON.stringify(state));
}

export function polled(s: Scenario, inbox: string): number {
  const result = s.run(["poll"], { inbox });
  expect(result.code).toBe(0);
  return Number(/ok: polled, (\d+) events?/.exec(result.stdout)?.[1]);
}

/** Every event as the log holds it: its level, its text, and its URL. */
export function rows(s: Scenario): Array<[string, string, string]> {
  return s.events().map((event) => [event.level as string, event.text, event.url as string]);
}

/** The texts the inbox received, one array per frame. */
export async function delivered(box: { frames: (n: number) => Promise<string[]> }, n: number) {
  const frames = await box.frames(n);
  return frames.map((frame) =>
    digest(frame, SOURCE)
      .split("\n")
      .filter(
        (line) =>
          line.startsWith("agent ") || line.startsWith("worktree ") || line.startsWith("fleet: "),
      ),
  );
}

/** The `summary` lines `status` prints under the one target: what it reads, then the alerts in force. */
export function statusLines(s: Scenario, inbox: string): string[] {
  const out = s.run(["status"], { inbox }).stdout.split("\n");
  return out.filter((line) => line.startsWith("    ")).map((line) => line.slice(4));
}

/** The alerts `status` lists as in force under the one target. */
export function standing(s: Scenario, inbox: string): string[] {
  const [reading, ...alerts] = statusLines(s, inbox);
  expect(reading).toMatch(/^reading: agents \d+/);
  return alerts;
}
