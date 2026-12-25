// Contract tests for the fleet source's agent lines through the daemon: a stuck call, a still child, a
// stranded job, a stall, an ended turn, a stop, a shutdown, history, and the trouble of a read that
// fails. The harness is tests/helpers/fleet-events-scenario.ts, shared with fleet-events.test.ts and
// fleet-events-worktrees.test.ts.

import { describe, expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  A,
  ago,
  appendLines,
  attachment,
  B,
  C,
  claudeTmp,
  D,
  delivered,
  E,
  exchange,
  F,
  FOUR_DAYS_MINUTES,
  fileUrl,
  fleetEventsHarness,
  G,
  H,
  HOUR_MS,
  I,
  idle,
  J,
  K,
  type Line,
  notice,
  type PersistedTarget,
  PROGRAM,
  pendingBash,
  persistedTarget,
  polled,
  rewriteState,
  rows,
  SESSION,
  said,
  sessionDir,
  spawnLines,
  standing,
  TWO_MINUTES_MS,
  toolResult,
  toolUse,
  USER_TMP,
  userText,
  watch,
  writeAgent,
} from "../../helpers/fleet-events-scenario";
import { Scenario } from "../../helpers/session-events-scenario";
import { shutdownRequest, shutdownResponse } from "../../helpers/teammate-shutdown";

const { temp } = fleetEventsHarness();

describe("fleet-events.mts", () => {
  test("a pending call is stuck past its own timeout plus ten minutes, and past thirty with no timeout of its own; the result landing is fine again, a note that sends no message", async () => {
    const s = new Scenario(PROGRAM, "stuck");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      ...exchange(ago(20), "toolu_a0"),
      pendingBash(ago(13), "toolu_a1", A, TWO_MINUTES_MS),
    ]);
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(20), "toolu_b0", B),
      pendingBash(ago(13), "toolu_b1", B),
    ]);
    const pathC = writeAgent(session, C, { name: "builder-c", description: "build" }, [
      ...exchange(ago(40), "toolu_c0", C),
      pendingBash(ago(31), "toolu_c1", C),
    ]);
    const pathD = writeAgent(session, D, { name: "builder-d", description: "build" }, [
      ...exchange(ago(20), "toolu_d0", D),
      pendingBash(ago(11), "toolu_d1", D, TWO_MINUTES_MS),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      ["alert", "agent builder-a: stuck 13 min on Bash", fileUrl(pathA)],
      ["alert", "agent builder-c: stuck 31 min on Bash", fileUrl(pathC)],
    ]);
    expect(await delivered(box, 1)).toEqual([
      ["agent builder-a: stuck 13 min on Bash", "agent builder-c: stuck 31 min on Bash"],
    ]);

    appendLines(pathA, [toolResult(ago(0), "toolu_a1")]);
    appendLines(pathB, [toolResult(ago(0), "toolu_b1", { agentId: B })]);
    appendLines(pathD, [toolResult(ago(0), "toolu_d1", { agentId: D })]);
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s).slice(2)).toEqual([["note", "agent builder-a: fine again", fileUrl(pathA)]]);
    // The control: the frames are still the first alone; the note sent nothing (the poll's reply came after its delivery).
    expect(await delivered(box, 1)).toHaveLength(1);
    expect(s.state().targets[session.dir]).toMatchObject({
      form: "dir",
      quietAfterMinutes: 10,
      polls: 3,
      agents: {
        [A]: { said: null },
        [C]: { said: { level: "alert", key: "tool:toolu_c1", duration: 31, repeats: 0 } },
      },
    });
    s.stop({ inbox: box.path });
  }, 30000);
  test("a teammate that approved a shutdown request is shut down on request, a note said once: Claude Code ends its process inside that call, " +
    "and the approval read as a pending call was said stuck on SendMessage at 30 minutes, then again at 60, 120, and 240; " +
    "it waits on nothing, so a job its transcript left open is no trouble; a plain SendMessage past the bound is stuck as before", async () => {
    const s = new Scenario(PROGRAM, "shutdown");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const approval = shutdownResponse("builder-a", true);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      toolUse(ago(45), "toolu_bg", "Bash", { command: "bun run check", run_in_background: true }),
      toolResult(ago(45), "toolu_bg", { toolUseResult: { backgroundTaskId: "b1a2b3c4d" } }),
      said(ago(40), "end_turn"),
      userText(ago(35), shutdownRequest("builder-a")),
      toolUse(ago(35), "toolu_a1", "SendMessage", { to: "team-lead", message: approval }),
      attachment(ago(35), {
        type: "hook_success",
        hookEvent: "PreToolUse",
        hookName: "PreToolUse:SendMessage",
        toolUseID: "toolu_a1",
      }),
    ]);
    const report = { to: "team-lead", message: "the report: three findings" };
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(40), "toolu_b0", B),
      toolUse(ago(35), "toolu_b1", "SendMessage", report, B),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      ["note", "agent builder-a: shut down on request", fileUrl(pathA)],
      ["alert", "agent builder-b: stuck 35 min on SendMessage", fileUrl(pathB)],
    ]);
    expect(await delivered(box, 1)).toEqual([["agent builder-b: stuck 35 min on SendMessage"]]);
    expect(standing(s, box.path)).toEqual(["agent builder-b: stuck 35 min on SendMessage"]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a background job is a wait while it runs; one whose output file ends with the harness's exit line and has no notice in the transcript is stranded, at once; " +
    "the notice is fine again, as a user string in one agent and as a queued_command attachment in another", async () => {
    const s = new Scenario(PROGRAM, "jobs");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const { tasks } = claudeTmp(s);
    const launched = (agentId: string, taskId: string): Line[] => [
      toolUse(
        ago(6),
        "toolu_bg",
        "Bash",
        { command: "bun run check", run_in_background: true },
        agentId,
      ),
      toolResult(ago(6), "toolu_bg", { toolUseResult: { backgroundTaskId: taskId }, agentId }),
      said(ago(6), "end_turn", agentId),
    ];
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      ...exchange(ago(9), "toolu_a0", A),
      ...launched(A, "b1a2b3c4d"),
    ]);
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(9), "toolu_b0", B),
      ...launched(B, "b9z8y7x6w"),
    ]);
    await s.start({ inbox: box.path });
    // Jobs wait and the tasks directory is not there: no job can be read, which is trouble, never a running job.
    watch(s, box.path, session, "--quiet-after", "1");
    const unreadable = `fleet: cannot read job output: ${tasks} is not a directory`;
    expect(rows(s)).toEqual([["alert", unreadable, fileUrl(tasks)]]);
    expect(persistedTarget(s).tasksDir).toBe(tasks);
    mkdirSync(tasks, { recursive: true });
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s).slice(1)).toEqual([["note", "fleet: reading restored", fileUrl(tasks)]]);

    // A's output ended; B's is still being written (no exit line yet).
    writeFileSync(
      join(tasks, "b1a2b3c4d.output"),
      "checking...\nall green\n[exited with code 0]\n",
    );
    writeFileSync(join(tasks, "b9z8y7x6w.output"), "checking...\n");
    expect(polled(s, box.path)).toBe(1);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s).slice(2)).toEqual([
      ["alert", "agent builder-a: stranded, job b1a2b3c4d ended with no notice", fileUrl(pathA)],
    ]);

    // The directory gone again: the stranded alert holds, never fine again off a job nobody can read.
    renameSync(tasks, `${tasks}.away`);
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s).slice(3)).toEqual([["alert", unreadable, fileUrl(tasks)]]);
    expect(standing(s, box.path)).toEqual([
      "agent builder-a: stranded, job b1a2b3c4d ended with no notice",
      unreadable,
    ]);
    renameSync(`${tasks}.away`, tasks);
    expect(polled(s, box.path)).toBe(1);

    appendLines(pathA, [userText(ago(0), notice("b1a2b3c4d"))]);
    writeFileSync(join(tasks, "b9z8y7x6w.output"), "checking...\n[exited with code 1]\n");
    appendLines(pathB, [
      attachment(
        ago(0),
        {
          type: "queued_command",
          commandMode: "task-notification",
          prompt: notice("b9z8y7x6w", "failed"),
        },
        B,
      ),
    ]);
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s).slice(5)).toEqual([["note", "agent builder-a: fine again", fileUrl(pathA)]]);
    expect(await delivered(box, 3)).toEqual([
      [unreadable],
      ["agent builder-a: stranded, job b1a2b3c4d ended with no notice"],
      [unreadable],
    ]);

    // A stopped agent waits on nothing: the job its transcript left open is no trouble once the directory is swept.
    appendLines(pathB, launched(B, "b5t4s3r2q"));
    appendLines(session.sessionFile, [
      toolUse(ago(0), "toolu_stop", "TaskStop", { task_id: B }, null),
      toolResult(ago(0), "toolu_stop", { agentId: null }),
    ]);
    renameSync(tasks, `${tasks}.away`);
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s).slice(6)).toEqual([
      ["note", "agent builder-b: stopped by the lead", fileUrl(pathB)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("with no CLAUDE_CODE_TMPDIR a job's output is read under /tmp/claude-<uid>, wherever the OS temp dir points: " +
    "an agent whose turn ended beside an ended job is stranded", async () => {
    const s = new Scenario(PROGRAM, "tmp-root");
    const box = await s.inbox("a");
    // The project directory's name is the slug under the harness root: a fresh one, so the tasks directory is this test's alone.
    const project = temp.dir("fleet-events-project-");
    const session = sessionDir(project);
    const slugDir = join("/tmp", USER_TMP, basename(project));
    const tasks = join(slugDir, SESSION, "tasks");
    const made = mkdirSync(tasks, { recursive: true }) ?? slugDir;
    try {
      writeFileSync(join(tasks, "b1a2b3c4d.output"), "all green\n[exited with code 0]\n");
      const path = writeAgent(session, A, { name: "builder-a", description: "build" }, [
        ...exchange(ago(9), "toolu_a0", A),
        toolUse(
          ago(6),
          "toolu_bg",
          "Bash",
          { command: "bun run check", run_in_background: true },
          A,
        ),
        toolResult(ago(6), "toolu_bg", {
          toolUseResult: { backgroundTaskId: "b1a2b3c4d" },
          agentId: A,
        }),
        said(ago(6), "end_turn", A),
      ]);
      await s.start({ inbox: box.path });
      const watched = s.run(["watch", session.dir], {
        inbox: box.path,
        env: { CLAUDE_CODE_TMPDIR: "", TMPDIR: join(s.fixtureDir, "os-tmp") },
      });
      expect(watched.code).toBe(0);
      expect(rows(s)).toEqual([
        ["alert", "agent builder-a: stranded, job b1a2b3c4d ended with no notice", fileUrl(path)],
      ]);
      s.stop({ inbox: box.path });
    } finally {
      rmSync(made, { recursive: true, force: true });
    }
  }, 30000);
  test("an ended job is stranded only once its agent is idle: on a running agent, whose notice the harness queues until its next tool round, " +
    "it is no alert, and the notice landing says nothing; an open turn still past the --quiet-after the watch names is stranded, " +
    "and running again under the alert is fine again, even with the tasks directory gone", async () => {
    const s = new Scenario(PROGRAM, "stranded-idle");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const { tasks } = claudeTmp(s);
    mkdirSync(tasks, { recursive: true });
    const working = (agentId: string, taskId: string, launched: number, moved: number): Line[] => [
      toolUse(
        ago(launched),
        "toolu_bg",
        "Bash",
        { command: "bun run check", run_in_background: true },
        agentId,
      ),
      toolResult(ago(launched), "toolu_bg", {
        toolUseResult: { backgroundTaskId: taskId },
        agentId,
      }),
      said(ago(moved), null, agentId),
    ];
    const pathA = writeAgent(
      session,
      A,
      { name: "builder-a", description: "build" },
      working(A, "b1a2b3c4d", 3, 1),
    );
    const pathB = writeAgent(
      session,
      B,
      { name: "builder-b", description: "build" },
      working(B, "b9z8y7x6w", 8, 6),
    );
    for (const taskId of ["b1a2b3c4d", "b9z8y7x6w"]) {
      writeFileSync(join(tasks, `${taskId}.output`), "all green\n[exited with code 0]\n");
    }
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "4");
    const stranded: [string, string, string] = [
      "alert",
      "agent builder-b: stranded, job b9z8y7x6w ended with no notice",
      fileUrl(pathB),
    ];
    expect(rows(s)).toEqual([stranded]);

    appendLines(pathA, [
      attachment(
        ago(0),
        { type: "queued_command", commandMode: "task-notification", prompt: notice("b1a2b3c4d") },
        A,
      ),
    ]);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([stranded]);
    expect(await delivered(box, 1)).toEqual([[stranded[1]]]);

    renameSync(tasks, `${tasks}.away`);
    appendLines(pathB, [said(ago(0), null, B)]);
    expect(polled(s, box.path)).toBe(2);
    expect(rows(s).slice(1)).toEqual([
      ["alert", `fleet: cannot read job output: ${tasks} is not a directory`, fileUrl(tasks)],
      ["note", "agent builder-b: fine again", fileUrl(pathB)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a child still for thirty minutes is stuck on agent, a foreground one joined through its sidecar toolUseId and a background one through its agentId, " +
    "naming the child and its last move; a moving child is never stuck, and the child moving again is fine again", async () => {
    const s = new Scenario(PROGRAM, "kids");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      ...exchange(ago(50), "toolu_a0", A),
      toolUse(ago(45), "toolu_fg", "Agent", {
        description: "scout the repo",
        subagent_type: "Explore",
        prompt: "look",
      }),
    ]);
    const pathC = writeAgent(
      session,
      C,
      {
        description: "scout the repo",
        agentType: "Explore",
        toolUseId: "toolu_fg",
        parentAgentId: A,
      },
      [pendingBash(ago(35), "toolu_c1", C, HOUR_MS)],
    );
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(50), "toolu_b0", B),
      toolUse(
        ago(45),
        "toolu_bg",
        "Agent",
        {
          name: "runner",
          description: "run it",
          subagent_type: "general-purpose",
          prompt: "run",
          run_in_background: true,
        },
        B,
      ),
      toolResult(ago(45), "toolu_bg", {
        toolUseResult: { status: "async_launched", agentId: D },
        agentId: B,
      }),
      said(ago(45), "end_turn", B),
    ]);
    writeAgent(
      session,
      D,
      { name: "runner", description: "run it", parentAgentId: B },
      exchange(ago(0), "toolu_d1", D),
    );
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      [
        "alert",
        "agent builder-a: stuck on agent scout the repo, scout the repo last moved 35 min ago",
        fileUrl(pathA),
      ],
    ]);

    // D goes still, C moves: B is stuck on its runner, A is fine again.
    const stillD = join(session.subagents, `agent-${D}.jsonl`);
    writeFileSync(stillD, "");
    appendLines(stillD, [pendingBash(ago(40), "toolu_d0", D, HOUR_MS)]);
    appendLines(pathC, [toolResult(ago(0), "toolu_c1", { agentId: C })]);
    expect(polled(s, box.path)).toBe(2);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s).slice(1)).toEqual([
      ["note", "agent builder-a: fine again", fileUrl(pathA)],
      [
        "alert",
        "agent builder-b: stuck on agent runner, runner last moved 40 min ago",
        fileUrl(pathB),
      ],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a judgment that rests on an agent whose read failed this poll is held: a parent whose call lands while its still child's sidecar is unreadable " +
    "says nothing from the child's stale reading, and a child whose turn ends while its parent's read fails says nothing of it; the next readable poll judges both afresh", async () => {
    const s = new Scenario(PROGRAM, "unread");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    // B waits on a long command while its background child D stands still past the bound.
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(60), "toolu_b0", B),
      toolUse(
        ago(50),
        "toolu_bg",
        "Agent",
        {
          name: "runner",
          description: "run it",
          subagent_type: "general-purpose",
          prompt: "run",
          run_in_background: true,
        },
        B,
      ),
      toolResult(ago(50), "toolu_bg", {
        toolUseResult: { status: "async_launched", agentId: D },
        agentId: B,
      }),
      pendingBash(ago(5), "toolu_b1", B, HOUR_MS),
    ]);
    const pathD = writeAgent(
      session,
      D,
      { name: "runner", description: "run it", parentAgentId: B },
      [pendingBash(ago(40), "toolu_d0", D, HOUR_MS)],
    );
    const sidecarD = join(session.subagents, `agent-${D}.meta.json`);
    // A spawned E, which waits on a long command; A's map keeps it running.
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      ...exchange(ago(30), "toolu_a0", A),
      toolUse(
        ago(20),
        "toolu_spawn_e",
        "Agent",
        { description: "scout", subagent_type: "Explore", prompt: "look", run_in_background: true },
        A,
      ),
      toolResult(ago(20), "toolu_spawn_e", {
        toolUseResult: { status: "async_launched", agentId: E },
        agentId: A,
      }),
      pendingBash(ago(10), "toolu_a1", A, HOUR_MS),
    ]);
    const pathE = writeAgent(session, E, { description: "scout", parentAgentId: A }, [
      ...exchange(ago(20), "toolu_e0", E),
      pendingBash(ago(20), "toolu_e1", E, HOUR_MS),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(s.events()).toEqual([]);

    // B's call lands while D's sidecar is unreadable, and E's turn ends while A's transcript is
    // unreadable: a daemon judging from the stale cache would say B stuck on D (still 40 min) and
    // E ended with no signal; both are held.
    appendLines(pathB, [toolResult(ago(0), "toolu_b1", { agentId: B })]);
    appendLines(pathE, [
      toolResult(ago(6), "toolu_e1", { agentId: E }),
      said(ago(6), "end_turn", E),
    ]);
    writeFileSync(sidecarD, "{");
    rmSync(pathA);
    mkdirSync(pathA);
    expect(polled(s, box.path)).toBe(2);
    expect(rows(s).map((row) => [row[0], row[1]])).toEqual([
      ["alert", `fleet: cannot read agent-${A}.jsonl: ${pathA} is not a regular file`],
      ["alert", `fleet: cannot read agent-${D}.meta.json: ${sidecarD} is not a JSON object`],
    ]);
    expect(s.state().targets[session.dir]).toMatchObject({
      agents: { [B]: { said: null }, [E]: { said: null } },
    });

    // Both readable again, D having moved: B is fine with nothing to retract, E's ended turn is
    // judged against A's map and alerts.
    writeFileSync(
      sidecarD,
      JSON.stringify({ name: "runner", description: "run it", parentAgentId: B }),
    );
    appendLines(pathD, [toolResult(ago(0), "toolu_d0", { agentId: D })]);
    rmSync(pathA, { recursive: true });
    writeFileSync(pathA, "");
    appendLines(pathA, [
      ...exchange(ago(30), "toolu_a0", A),
      pendingBash(ago(10), "toolu_a1", A, HOUR_MS),
    ]);
    expect(polled(s, box.path)).toBe(3);
    expect(rows(s).slice(2)).toEqual([
      ["note", "fleet: reading restored", fileUrl(pathA)],
      ["note", "fleet: reading restored", fileUrl(sidecarD)],
      ["alert", "agent scout: ended 6 min ago, no signal reached the lead", fileUrl(pathE)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("an ended turn past the grace is a note when the one waiting on the agent has its signal (a teammate's idle notification, a one-shot child's notice, a foreground child's result closing the parent's call) " +
    "and an alert when it does not, or when nobody the fleet read spawned it; a stop is a note; a stall past --quiet-after is an alert; " +
    "each note once, and status lists the alerts; the first poll says what stands at any age under a day, and an agent that moves after says nothing more", async () => {
    const s = new Scenario(PROGRAM, "ends");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const ended = (agentId: string, at = ago(7), worked = ago(20)): Line[] => [
      ...exchange(worked, `toolu_${agentId.slice(0, 4)}`, agentId),
      said(at, "end_turn", agentId),
    ];
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, ended(A));
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(20), "toolu_b0", B),
      said(ago(5), null, B),
    ]);
    const pathC = writeAgent(session, C, { name: "builder-c", description: "build" }, [
      ...exchange(ago(20), "toolu_c0", C),
      said(ago(5), null, C),
    ]);
    const pathD = writeAgent(
      session,
      D,
      { description: "run it", parentAgentId: SESSION },
      ended(D),
    );
    const pathE = writeAgent(
      session,
      E,
      { description: "review it", parentAgentId: "0000000000000000" },
      ended(E),
    );
    // Two foreground children: G's result closed F's call before F ended, H's call still waits on I.
    const spawnCall = (id: string, agentId: string): Line =>
      toolUse(
        ago(20),
        id,
        "Agent",
        { description: "scout", subagent_type: "Explore", prompt: "look" },
        agentId,
      );
    const pathF = writeAgent(session, F, { name: "builder-f", description: "build" }, [
      ...exchange(ago(30), "toolu_f0", F),
      spawnCall("toolu_fg1", F),
      toolResult(ago(6), "toolu_fg1", { agentId: F }),
      said(ago(6), "end_turn", F),
    ]);
    const pathG = writeAgent(
      session,
      G,
      { description: "scout one", agentType: "Explore", toolUseId: "toolu_fg1", parentAgentId: F },
      ended(G),
    );
    writeAgent(session, H, { name: "builder-h", description: "build" }, [
      ...exchange(ago(30), "toolu_h0", H),
      spawnCall("toolu_fg2", H),
    ]);
    const pathI = writeAgent(
      session,
      I,
      { description: "scout two", agentType: "Explore", toolUseId: "toolu_fg2", parentAgentId: H },
      ended(I),
    );
    // Two scouts that finished long before the watch, one with its idle notification held by the lead.
    const endedAt = ago(1222);
    const pathJ = writeAgent(
      session,
      J,
      { name: "scout-j", description: "explore" },
      ended(J, endedAt, endedAt),
    );
    const pathK = writeAgent(
      session,
      K,
      { name: "scout-k", description: "explore" },
      ended(K, endedAt, endedAt),
    );
    // The lead's own file: builder-a, builder-f, and scout-j spawned and idle, builder-b spawned and
    // stopped, builder-h and scout-k spawned, D launched in the background with no notice yet.
    appendLines(session.sessionFile, [
      ...spawnLines("toolu_spawn_j", "scout-j", J, ago(1300)),
      ...spawnLines("toolu_spawn_k", "scout-k", K, ago(1300)),
      userText(ago(1220), idle("scout-j"), null),
      ...spawnLines("toolu_spawn_a", "builder-a", A),
      ...spawnLines("toolu_spawn_b", "builder-b", B),
      ...spawnLines("toolu_spawn_f", "builder-f", F),
      ...spawnLines("toolu_spawn_h", "builder-h", H),
      toolUse(
        ago(30),
        "toolu_spawn_d",
        "Agent",
        {
          description: "run it",
          subagent_type: "general-purpose",
          prompt: "run",
          run_in_background: true,
        },
        null,
      ),
      toolResult(ago(30), "toolu_spawn_d", {
        toolUseResult: { status: "async_launched", agentId: D },
        agentId: null,
      }),
      userText(ago(6), idle("builder-a"), null),
      userText(ago(5), idle("builder-f"), null),
      toolUse(ago(2), "toolu_stop", "TaskStop", { task_id: "builder-b" }, null),
      toolResult(ago(2), "toolu_stop", { agentId: null }),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(polled(s, box.path)).toBe(0);
    const alerts = [
      "agent builder-c: stuck 5 min mid-turn, nothing pending",
      "agent run it: ended 7 min ago, no signal reached the lead",
      "agent review it: ended 7 min ago, no signal reached the lead",
      "agent scout two: ended 7 min ago, no signal reached the lead",
      "agent scout-k: ended 1222 min ago, no signal reached the lead",
    ] as const;
    // The rows follow id order: the daemon sorts the listing, and the ids A to K sort as named.
    expect(rows(s)).toEqual([
      ["note", "agent builder-a: ended 7 min ago, report received", fileUrl(pathA)],
      ["note", "agent builder-b: stopped by the lead", fileUrl(pathB)],
      ["alert", alerts[0], fileUrl(pathC)],
      ["alert", alerts[1], fileUrl(pathD)],
      ["alert", alerts[2], fileUrl(pathE)],
      ["note", "agent builder-f: ended 6 min ago, report received", fileUrl(pathF)],
      ["note", "agent scout one: ended 7 min ago, report received", fileUrl(pathG)],
      ["alert", alerts[3], fileUrl(pathI)],
      ["note", "agent scout-j: ended 1222 min ago, report received", fileUrl(pathJ)],
      ["alert", alerts[4], fileUrl(pathK)],
    ]);
    expect(await delivered(box, 1)).toEqual([[...alerts]]);
    expect(standing(s, box.path)).toEqual([...alerts]);
    expect(s.state().targets[session.dir]).toMatchObject({
      agents: {
        [J]: { said: { level: "note", key: `ended:${endedAt}` } },
        [K]: { said: { level: "alert", key: `ended:${endedAt}`, duration: null, repeats: 0 } },
      },
    });
    // D's notice reaches the lead: fine again is not said for an ended turn, the note is. scout-j
    // moves after its old ending: nothing more is said of it, and its note is forgotten.
    appendLines(session.sessionFile, [userText(ago(0), notice(D), null)]);
    appendLines(pathJ, exchange(ago(0), "toolu_j9", J));
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s).slice(10)).toEqual([
      ["note", "agent run it: ended 7 min ago, report received", fileUrl(pathD)],
    ]);
    expect(s.state().targets[session.dir]).toMatchObject({
      agents: { [J]: { said: null } },
    });
    expect(polled(s, box.path)).toBe(0);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a fork whose transcript leaves its last turn open while the lead holds its notice is ended, report received, never stuck: " +
    "the harness omits the final stop reason when a hook closes the turn; the same shape with no notice is the stall it reads as, " +
    "and so is a finished fork a sibling's message resumed, since the finish closed the run before that input", async () => {
    const s = new Scenario(PROGRAM, "finished-open");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    // Both forks end on a text block the harness never closed (stop_reason null), twelve minutes ago.
    const openEnd = (agentId: string): Line[] => [
      ...exchange(ago(20), `toolu_${agentId.slice(0, 4)}`, agentId),
      said(ago(12), null, agentId),
    ];
    const pathA = writeAgent(
      session,
      A,
      { description: "audit it", agentType: "fork" },
      openEnd(A),
    );
    const pathB = writeAgent(
      session,
      B,
      { description: "build it", agentType: "fork" },
      openEnd(B),
    );
    // C finished an hour ago and the lead holds that notice; a sibling's message then resumed it in
    // its own transcript alone, and its new turn has been quiet since.
    const pathC = writeAgent(session, C, { description: "check it", agentType: "fork" }, [
      ...exchange(ago(70), "toolu_c0", C),
      said(ago(61), "end_turn", C),
      userText(ago(14), "also check the footer", C),
      ...exchange(ago(13), "toolu_c1", C),
      said(ago(13), null, C),
    ]);
    // D the same, then a second message with no line after it: the run that began after the finish stands.
    const pathD = writeAgent(session, D, { description: "read it", agentType: "fork" }, [
      ...exchange(ago(70), "toolu_d0", D),
      said(ago(61), "end_turn", D),
      userText(ago(20), "also read the header", D),
      ...exchange(ago(20), "toolu_d1", D),
      userText(ago(15), "and the footer", D),
    ]);
    const launched = (id: string, agentId: string, description: string): Line[] => [
      toolUse(ago(30), id, "Agent", { description, subagent_type: "fork", prompt: "go" }, null),
      toolResult(ago(30), id, {
        toolUseResult: { status: "async_launched", agentId },
        agentId: null,
      }),
    ];
    // The lead holds A's notice and C's, and nothing of B's.
    appendLines(session.sessionFile, [
      ...launched("toolu_spawn_a", A, "audit it"),
      ...launched("toolu_spawn_b", B, "build it"),
      ...launched("toolu_spawn_c", C, "check it"),
      ...launched("toolu_spawn_d", D, "read it"),
      userText(ago(60), `${notice(C)}\n${notice(D)}`, null),
      userText(ago(11), notice(A), null),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "10");
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      ["note", "agent audit it: ended 12 min ago, report received", fileUrl(pathA)],
      ["alert", "agent build it: stuck 12 min mid-turn, nothing pending", fileUrl(pathB)],
      ["alert", "agent check it: stuck 13 min mid-turn, nothing pending", fileUrl(pathC)],
      ["alert", "agent read it: stuck 15 min mid-turn, nothing pending", fileUrl(pathD)],
    ]);
    expect(standing(s, box.path)).toEqual([
      "agent build it: stuck 12 min mid-turn, nothing pending",
      "agent check it: stuck 13 min mid-turn, nothing pending",
      "agent read it: stuck 15 min mid-turn, nothing pending",
    ]);
    // Nothing more is said of the finished fork as it ages: no 20-minute repeat.
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toHaveLength(4);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a new child whose sidecar reads but whose transcript does not is found by the parent's Agent call through the poll's failed reads, and the parent is held: " +
    "the trouble alert is the poll's only line, and the next readable poll says the child started and judges the parent afresh; a parent already stuck on a childless call " +
    "keeps its alert while the child it gains reads badly, and is fine again once it reads; the control child reads at once and its parent is never stuck", async () => {
    const s = new Scenario(PROGRAM, "firstread");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const call = (agentId: string, id: string): Line[] => [
      ...exchange(ago(50), `toolu_${agentId.slice(0, 4)}`, agentId),
      toolUse(
        ago(45),
        id,
        "Agent",
        { description: "scout", subagent_type: "Explore", prompt: "look" },
        agentId,
      ),
    ];
    writeAgent(session, A, { name: "builder-a", description: "build" }, call(A, "toolu_fg1"));
    writeAgent(session, B, { name: "builder-b", description: "build" }, call(B, "toolu_fg2"));
    // E's call has no child listed yet: stuck on Agent, rightly, until a child appears.
    const pathE = writeAgent(
      session,
      E,
      { name: "builder-e", description: "build" },
      call(E, "toolu_fg3"),
    );
    // C: sidecar readable, transcript a directory. D: the control, readable and moving.
    const pathC = writeAgent(
      session,
      C,
      { description: "scout one", agentType: "Explore", toolUseId: "toolu_fg1", parentAgentId: A },
      exchange(ago(0), "toolu_c0", C),
    );
    rmSync(pathC);
    mkdirSync(pathC);
    writeAgent(
      session,
      D,
      { description: "scout two", agentType: "Explore", toolUseId: "toolu_fg2", parentAgentId: B },
      exchange(ago(0), "toolu_d0", D),
    );
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(rows(s)).toEqual([
      [
        "alert",
        `fleet: cannot read agent-${C}.jsonl: ${pathC} is not a regular file`,
        fileUrl(pathC),
      ],
      ["alert", "agent builder-e: stuck 45 min on Agent", fileUrl(pathE)],
    ]);
    // Nothing is saved for the unread child: the failed read stays no observation.
    const saved = s.state().targets[session.dir] as { agents: Record<string, { said: unknown }> };
    expect(Object.keys(saved.agents).sort()).toEqual([A, B, D, E].sort());
    expect([saved.agents[A]?.said, saved.agents[B]?.said]).toEqual([null, null]);

    // C reads; E gains a child F whose transcript reads badly: E's alert is held, not retracted.
    rmSync(pathC, { recursive: true });
    writeFileSync(pathC, "");
    appendLines(pathC, exchange(ago(0), "toolu_c1", C));
    const pathF = writeAgent(
      session,
      F,
      {
        description: "scout three",
        agentType: "Explore",
        toolUseId: "toolu_fg3",
        parentAgentId: E,
      },
      exchange(ago(0), "toolu_f0", F),
    );
    rmSync(pathF);
    mkdirSync(pathF);
    expect(polled(s, box.path)).toBe(3);
    expect(rows(s).slice(2)).toEqual([
      [
        "alert",
        `fleet: cannot read agent-${F}.jsonl: ${pathF} is not a regular file`,
        fileUrl(pathF),
      ],
      ["note", "fleet: reading restored", fileUrl(pathC)],
      ["note", "agent scout one: started", fileUrl(pathC)],
    ]);
    expect(s.state().targets[session.dir]).toMatchObject({
      agents: { [A]: { said: null }, [E]: { said: { level: "alert", key: "tool:toolu_fg3" } } },
    });

    // F reads and moves: E is fine again.
    rmSync(pathF, { recursive: true });
    writeFileSync(pathF, "");
    appendLines(pathF, exchange(ago(0), "toolu_f1", F));
    expect(polled(s, box.path)).toBe(3);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s).slice(5)).toEqual([
      ["note", "fleet: reading restored", fileUrl(pathF)],
      ["note", "agent scout three: started", fileUrl(pathF)],
      ["note", "agent builder-e: fine again", fileUrl(pathE)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a stillness already older than a day when first judged is history: on a watch started over an old session, a stall and an unsignalled ended turn four days old are one note each, never an alert, " +
    "while a stall of twenty minutes alerts as before; a transcript first seen later and four days old is started and history in one poll; a history agent moving is no retraction, " +
    "its next stillness is judged fresh, and a restart over the saved state repeats no note", async () => {
    const s = new Scenario(PROGRAM, "history");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const stilled = (agentId: string, at: string): Line[] => [
      ...exchange(at, `toolu_${agentId.slice(0, 4)}`, agentId),
      said(at, null, agentId),
    ];
    const pathA = writeAgent(
      session,
      A,
      { name: "builder-a", description: "build" },
      stilled(A, ago(FOUR_DAYS_MINUTES)),
    );
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(FOUR_DAYS_MINUTES), "toolu_b0", B),
      said(ago(FOUR_DAYS_MINUTES), "end_turn", B),
    ]);
    const pathC = writeAgent(
      session,
      C,
      { name: "builder-c", description: "build" },
      stilled(C, ago(20)),
    );
    await s.start({ inbox: box.path });
    watch(s, box.path, session);
    expect(rows(s)).toEqual([
      ["note", "agent builder-a: still 5760 min, long before this watch", fileUrl(pathA)],
      ["note", "agent builder-b: ended 5760 min ago, long before this watch", fileUrl(pathB)],
      ["alert", "agent builder-c: stuck 20 min mid-turn, nothing pending", fileUrl(pathC)],
    ]);
    expect(polled(s, box.path)).toBe(0);
    expect(await delivered(box, 1)).toEqual([
      ["agent builder-c: stuck 20 min mid-turn, nothing pending"],
    ]);
    expect(standing(s, box.path)).toEqual([
      "agent builder-c: stuck 20 min mid-turn, nothing pending",
    ]);

    // A transcript first seen on a later poll, four days old: started, and history, in one poll.
    const pathD = writeAgent(
      session,
      D,
      { name: "builder-d", description: "build" },
      stilled(D, ago(FOUR_DAYS_MINUTES)),
    );
    expect(polled(s, box.path)).toBe(2);
    expect(rows(s).slice(3)).toEqual([
      ["note", "agent builder-d: started", fileUrl(pathD)],
      ["note", "agent builder-d: still 5760 min, long before this watch", fileUrl(pathD)],
    ]);

    // B moves: nothing alerted, so nothing retracts. A moves and is quiet again past
    // --quiet-after: a new stillness, judged fresh, so an alert.
    const movedA = ago(15);
    appendLines(pathB, exchange(ago(0), "toolu_b9", B));
    appendLines(pathA, exchange(movedA, "toolu_a9", A));
    expect(polled(s, box.path)).toBe(1);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s).slice(5)).toEqual([
      ["alert", "agent builder-a: stuck 15 min mid-turn, nothing pending", fileUrl(pathA)],
    ]);
    expect(s.state().targets[session.dir]).toMatchObject({
      agents: {
        [A]: { said: { level: "alert", key: `stall:${movedA}`, duration: 15 } },
        [B]: { said: null },
        [D]: { said: { level: "note" } },
      },
    });

    // The restart's own poll reads the saved notes back: nothing is said again.
    s.stop({ inbox: box.path });
    await s.start({ inbox: box.path });
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toHaveLength(6);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a stillness that crosses the day under the watch stays an alert: with its repeats spent it is held in silence and still listed by status, " +
    "and after a day with no poll it repeats once more; history is only what was already old when first judged", async () => {
    const s = new Scenario(PROGRAM, "crossing");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const began = ago(1500);
    const stilled = (agentId: string): Line[] => [
      ...exchange(began, `toolu_${agentId.slice(0, 4)}`, agentId),
      said(began, null, agentId),
    ];
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, stilled(A));
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, stilled(B));
    // Both files were last written twenty minutes ago, so each stall is judged at twenty minutes.
    const written = ago(20);
    for (const path of [pathA, pathB]) utimesSync(path, new Date(written), new Date(written));
    await s.start({ inbox: box.path });
    watch(s, box.path, session);
    expect(rows(s)).toEqual([
      ["alert", "agent builder-a: stuck 20 min mid-turn, nothing pending", fileUrl(pathA)],
      ["alert", "agent builder-b: stuck 20 min mid-turn, nothing pending", fileUrl(pathB)],
    ]);
    s.stop({ inbox: box.path });

    // Twenty-five hours on by the transcript's clock, each stall's start as its file's last line
    // says it. A's saved alert is what a day of polling leaves: said when the stall was twenty
    // minutes old, repeated at 40, 80, and 160, its repeats spent. B's is what a daemon stopped
    // since the first alert left: said once at twenty minutes.
    const spent = {
      text: "agent builder-a: stuck 160 min mid-turn, nothing pending",
      since: ago(1480),
      duration: 160,
      repeats: 3,
    };
    rewriteState(s, (target) => {
      for (const [agentId, alert] of [
        [A, spent],
        [B, { since: ago(1480) }],
      ] as const) {
        const entry = target.agents[agentId] as PersistedTarget["agents"][string];
        entry.state.lastMovedAt = began;
        Object.assign(entry.said as Record<string, unknown>, { key: `stall:${began}`, ...alert });
      }
    });
    for (const path of [pathA, pathB]) utimesSync(path, new Date(began), new Date(began));
    await s.start({ inbox: box.path });
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s).slice(2)).toEqual([
      ["alert", "agent builder-b: stuck 1500 min mid-turn, nothing pending", fileUrl(pathB)],
    ]);
    expect(standing(s, box.path)).toEqual([
      "agent builder-a: stuck 160 min mid-turn, nothing pending",
      "agent builder-b: stuck 1500 min mid-turn, nothing pending",
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("an alert that changes kind is said anew without a retraction between: a stuck call, then once its result lands a child still past the bound, then fine again once the child's notice arrives", async () => {
    const s = new Scenario(PROGRAM, "again");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      toolUse(ago(50), "toolu_bg", "Agent", {
        name: "runner",
        description: "run it",
        subagent_type: "general-purpose",
        prompt: "run",
        run_in_background: true,
      }),
      toolResult(ago(50), "toolu_bg", {
        toolUseResult: { status: "async_launched", agentId: C },
      }),
      pendingBash(ago(14), "toolu_b", A, TWO_MINUTES_MS),
    ]);
    writeAgent(session, C, { name: "runner", description: "run it", parentAgentId: A }, [
      pendingBash(ago(35), "toolu_c1", C, HOUR_MS),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    appendLines(pathA, [toolResult(ago(0), "toolu_b")]);
    expect(polled(s, box.path)).toBe(1);
    appendLines(pathA, [userText(ago(0), notice(C))]);
    expect(polled(s, box.path)).toBe(1);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      ["alert", "agent builder-a: stuck 14 min on Bash", fileUrl(pathA)],
      [
        "alert",
        "agent builder-a: stuck on agent runner, runner last moved 35 min ago",
        fileUrl(pathA),
      ],
      ["note", "agent builder-a: fine again", fileUrl(pathA)],
    ]);
    expect(s.state().targets[session.dir]).toMatchObject({
      agents: { [A]: { said: null } },
    });
    s.stop({ inbox: box.path });
  }, 30000);
  test("a subagents directory that does not exist yet is an empty fleet: the first poll happens with no agents, and the first transcript is started and stuck in one poll", async () => {
    const s = new Scenario(PROGRAM, "none");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    rmSync(session.subagents, { recursive: true });
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(s.events()).toEqual([]);
    expect(polled(s, box.path)).toBe(0);

    mkdirSync(session.subagents);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      pendingBash(ago(35), "toolu_01", A),
    ]);
    expect(polled(s, box.path)).toBe(2);
    expect(rows(s)).toEqual([
      ["note", "agent builder-a: started", fileUrl(pathA)],
      ["alert", "agent builder-a: stuck 35 min on Bash", fileUrl(pathA)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a child finished and resumed between two polls is a new wait: stuck on it is said anew, with the run in its key, and the child moving at last is fine again", async () => {
    const s = new Scenario(PROGRAM, "rerun");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(60), "toolu_b0", B),
      toolUse(
        ago(50),
        "toolu_spawn",
        "Agent",
        {
          name: "reviewer",
          description: "review",
          subagent_type: "general-purpose",
          prompt: "review",
          run_in_background: true,
        },
        B,
      ),
      toolResult(ago(50), "toolu_spawn", {
        toolUseResult: { status: "async_launched", agentId: C },
        agentId: B,
      }),
    ]);
    const pathC = writeAgent(
      session,
      C,
      { name: "reviewer", description: "review", parentAgentId: B },
      [pendingBash(ago(45), "toolu_c1", C, HOUR_MS)],
    );
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(polled(s, box.path)).toBe(0);
    // Between two polls the reviewer finishes and the parent's message resumes it: a new run.
    appendLines(pathB, [
      userText(ago(0), notice(C), B),
      toolUse(ago(0), "toolu_msg", "SendMessage", { to: C, message: "once more", summary: "s" }, B),
      toolResult(ago(0), "toolu_msg", { agentId: B }),
    ]);
    expect(polled(s, box.path)).toBe(1);
    expect(polled(s, box.path)).toBe(0);
    appendLines(pathC, [toolResult(ago(0), "toolu_c1", { agentId: C })]);
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s)).toEqual([
      [
        "alert",
        "agent builder-b: stuck on agent reviewer, reviewer last moved 45 min ago",
        fileUrl(pathB),
      ],
      [
        "alert",
        "agent builder-b: stuck on agent reviewer, reviewer last moved 45 min ago",
        fileUrl(pathB),
      ],
      ["note", "agent builder-b: fine again", fileUrl(pathB)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("with two children still past the bound, the one named is the oldest current run: a finished elder resumed by message counts from the message, so the child spawned meanwhile is named", async () => {
    const s = new Scenario(PROGRAM, "elder");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const spawn = (id: string, name: string, agentId: string, timestamp: string): Line[] => [
      toolUse(
        timestamp,
        id,
        "Agent",
        {
          name,
          description: "run",
          subagent_type: "general-purpose",
          prompt: "run",
          run_in_background: true,
        },
        B,
      ),
      toolResult(timestamp, id, {
        toolUseResult: { status: "async_launched", agentId },
        agentId: B,
      }),
    ];
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      ...exchange(ago(70), "toolu_b0", B),
      ...spawn("toolu_elder", "elder", D, ago(69)),
      userText(ago(65), notice(D), B),
      ...spawn("toolu_ongoing", "ongoing", E, ago(60)),
      toolUse(ago(50), "toolu_msg", "SendMessage", { to: D, message: "carry on", summary: "s" }, B),
      toolResult(ago(50), "toolu_msg", { agentId: B }),
    ]);
    writeAgent(session, D, { name: "elder", description: "run", parentAgentId: B }, [
      pendingBash(ago(40), "toolu_d1", D, HOUR_MS),
    ]);
    writeAgent(session, E, { name: "ongoing", description: "run", parentAgentId: B }, [
      pendingBash(ago(40), "toolu_e1", E, HOUR_MS),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      [
        "alert",
        "agent builder-b: stuck on agent ongoing, ongoing last moved 40 min ago",
        fileUrl(pathB),
      ],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a TaskStop by exact id stops a nested worker the lead never spawned, a note once with nothing further from it, its stuck call included", async () => {
    const s = new Scenario(PROGRAM, "exact");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    appendLines(session.sessionFile, [...spawnLines("toolu_spawn_b", "builder-b", B)]);
    writeAgent(
      session,
      B,
      { name: "builder-b", description: "build" },
      exchange(ago(0), "toolu_b1", B),
    );
    const pathC = writeAgent(
      session,
      C,
      { name: "reviewer", description: "review B's patch", parentAgentId: B },
      [...exchange(ago(45), "toolu_c0", C), pendingBash(ago(45), "toolu_c1", C, HOUR_MS)],
    );
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(polled(s, box.path)).toBe(0);

    // C's long command returns and a call past the plain bound stands; the lead stops C by its id.
    appendLines(pathC, [
      toolResult(ago(40), "toolu_c1", { agentId: C }),
      pendingBash(ago(40), "toolu_c2", C),
    ]);
    appendLines(session.sessionFile, [
      toolUse(ago(2), "toolu_stop_c", "TaskStop", { task_id: C }, null),
      toolResult(ago(2), "toolu_stop_c", { agentId: null }),
    ]);
    expect(polled(s, box.path)).toBe(1);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([["note", "agent reviewer: stopped by the lead", fileUrl(pathC)]]);
    expect(await delivered(box, 0)).toEqual([]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("the lead's stop by name reaches only its own children: a nested agent under a name the lead once stopped is started and its stuck call alerted, whether its parent is a fleet agent or one the fleet never read", async () => {
    const s = new Scenario(PROGRAM, "nest");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    // The lead spawned A as "reviewer" and stopped it; B is a builder that will spawn its own reviewer.
    appendLines(session.sessionFile, [
      ...spawnLines("toolu_spawn_a", "reviewer", A),
      toolUse(ago(20), "toolu_stop_a", "TaskStop", { task_id: "reviewer" }, null),
      toolResult(ago(20), "toolu_stop_a", { agentId: null }),
    ]);
    const pathA = writeAgent(
      session,
      A,
      { name: "reviewer", description: "review" },
      exchange(ago(25), "toolu_a1"),
    );
    writeAgent(
      session,
      B,
      { name: "builder-b", description: "build" },
      exchange(ago(0), "toolu_b1", B),
    );
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    expect(rows(s)).toEqual([["note", "agent reviewer: stopped by the lead", fileUrl(pathA)]]);
    expect(polled(s, box.path)).toBe(0);

    const pathC = writeAgent(
      session,
      C,
      { name: "reviewer", description: "review B's patch", parentAgentId: B },
      [pendingBash(ago(35), "toolu_c1", C)],
    );
    // E's parent D has no entry: never listed, or its first read failed. Not the lead's child either way.
    const pathE = writeAgent(
      session,
      E,
      { name: "reviewer", description: "review D's patch", parentAgentId: D },
      [pendingBash(ago(35), "toolu_e1", E)],
    );
    expect(polled(s, box.path)).toBe(4);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s).slice(1)).toEqual([
      ["note", "agent reviewer: started", fileUrl(pathC)],
      ["note", "agent reviewer: started", fileUrl(pathE)],
      ["alert", "agent reviewer: stuck 35 min on Bash", fileUrl(pathC)],
      ["alert", "agent reviewer: stuck 35 min on Bash", fileUrl(pathE)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a FIFO transcript, a directory or FIFO sidecar, and a vanished subagents dir are trouble alerts, said once and restored once; " +
    "a per-agent failure leaves the others' transitions flowing, a fleet-wide failure is a non-observation that keeps every continuity", async () => {
    const s = new Scenario(PROGRAM, "fifo");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const metaA = { name: "builder-a", description: "build" };
    const baseA = [...exchange(ago(40), "toolu_a0", A), pendingBash(ago(35), "toolu_a1", A)];
    const pathA = writeAgent(session, A, metaA, baseA);
    const fifo = join(session.subagents, `agent-${B}.jsonl`);
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    writeAgent(
      session,
      C,
      { name: "builder-c", description: "build" },
      exchange(ago(0), "toolu_c1", C),
    );
    const sidecarC = join(session.subagents, `agent-${C}.meta.json`);
    rmSync(sidecarC);
    mkdirSync(sidecarC);
    writeAgent(
      session,
      D,
      { name: "builder-d", description: "build" },
      exchange(ago(0), "toolu_d1", D),
    );
    const sidecarD = join(session.subagents, `agent-${D}.meta.json`);
    rmSync(sidecarD);
    expect(Bun.spawnSync(["mkfifo", sidecarD]).exitCode).toBe(0);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    // The three failures are said beside agent A's stuck call: a per-agent failure is that agent's alone.
    expect(polled(s, box.path)).toBe(0);

    const metaE = { name: "builder-e", description: "build" };
    const pathE = writeAgent(session, E, metaE, [pendingBash(ago(35), "toolu_e1", E)]);
    expect(polled(s, box.path)).toBe(2);
    // The listing fails: a non-observation, said once; the fleet comes back with the same failures.
    rmSync(session.subagents, { recursive: true });
    expect(polled(s, box.path)).toBe(1);
    expect(polled(s, box.path)).toBe(0);
    mkdirSync(session.subagents);
    writeAgent(session, A, metaA, baseA);
    writeAgent(session, E, metaE, [pendingBash(ago(35), "toolu_e1", E)]);
    expect(polled(s, box.path)).toBe(4);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      [
        "alert",
        `fleet: cannot read agent-${B}.jsonl: ${fifo} is not a regular file`,
        fileUrl(fifo),
      ],
      [
        "alert",
        `fleet: cannot read agent-${C}.meta.json: ${sidecarC} is not a regular file`,
        fileUrl(sidecarC),
      ],
      [
        "alert",
        `fleet: cannot read agent-${D}.meta.json: ${sidecarD} is not a regular file`,
        fileUrl(sidecarD),
      ],
      ["alert", "agent builder-a: stuck 35 min on Bash", fileUrl(pathA)],
      ["note", "agent builder-e: started", fileUrl(pathE)],
      ["alert", "agent builder-e: stuck 35 min on Bash", fileUrl(pathE)],
      ["alert", `fleet: cannot list ${session.subagents}: ENOENT`, fileUrl(session.subagents)],
      ["note", "fleet: reading restored", fileUrl(fifo)],
      ["note", "fleet: reading restored", fileUrl(sidecarC)],
      ["note", "fleet: reading restored", fileUrl(sidecarD)],
      ["note", "fleet: reading restored", fileUrl(session.subagents)],
    ]);
    expect(s.log()).toContain(`${B}: ${fifo} is not a regular file`);
    expect(standing(s, box.path)).toEqual([
      "agent builder-a: stuck 35 min on Bash",
      "agent builder-e: stuck 35 min on Bash",
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("a session transcript that cannot be read makes the whole poll a non-observation: one trouble alert, no transition from the stale lead state; the next readable poll restores the reading and says the stop", async () => {
    const s = new Scenario(PROGRAM, "lead");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      pendingBash(ago(9), "toolu_01", A),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    appendLines(pathA, [toolResult(ago(5), "toolu_01"), said(ago(5), null)]);

    // The lead's file becomes unreadable on the poll that would have said the stall.
    rmSync(session.sessionFile);
    mkdirSync(session.sessionFile);
    expect(polled(s, box.path)).toBe(1);
    expect(polled(s, box.path)).toBe(0);

    rmSync(session.sessionFile, { recursive: true });
    writeFileSync(session.sessionFile, "");
    appendLines(session.sessionFile, [
      ...spawnLines("toolu_spawn", "builder-a", A, ago(8)),
      toolUse(ago(2), "toolu_stop", "TaskStop", { task_id: "builder-a" }, null),
      toolResult(ago(2), "toolu_stop", { agentId: null }),
    ]);
    expect(polled(s, box.path)).toBe(2);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      [
        "alert",
        `fleet: cannot read the session transcript: ${session.sessionFile} is not a regular file`,
        fileUrl(session.sessionFile),
      ],
      ["note", "fleet: reading restored", fileUrl(session.sessionFile)],
      ["note", "agent builder-a: stopped by the lead", fileUrl(pathA)],
    ]);
    s.stop({ inbox: box.path });
  }, 30000);
});
