// Contract tests for the fleet source's command through the daemon: the usage block a wrong `watch`
// gets, `watch session` under Claude Code's config dir, `unwatch agent:<x>`, the saved target a
// restart reads back, the --pid guard, the words that never leave a transcript, and the install layout
// beside the session-events skill. The harness is tests/helpers/fleet-events-scenario.ts, shared with
// fleet-events-agents.test.ts and fleet-events-worktrees.test.ts.

import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  A,
  ago,
  appendLines,
  attachment,
  B,
  claudeTmp,
  delivered,
  exchange,
  fileUrl,
  fleetEventsHarness,
  MARKER,
  notice,
  type PersistedTarget,
  PROGRAM,
  pendingBash,
  persistedTarget,
  polled,
  rewriteState,
  rows,
  SCRIPT,
  SESSION,
  sessionDir,
  standing,
  statusLines,
  TWO_MINUTES_MS,
  toolResult,
  toolUse,
  USER_TMP,
  userText,
  watch,
  writeAgent,
} from "../../helpers/fleet-events-scenario";
import { Scenario } from "../../helpers/session-events-scenario";
import { sideBySide } from "../../helpers/skill-layout";
import { shutdownRequest, shutdownResponse } from "../../helpers/teammate-shutdown";

const { temp } = fleetEventsHarness();

describe("fleet-events.mts", () => {
  test("a usage mistake (a relative or missing target, an unknown flag, a bad --quiet-after, a bad --repo) exits 2 before any poll; " +
    "the first poll says nothing for an agent within every bound; an agent first seen later with a call past the bound is started and stuck in one poll, " +
    "the message carries the alert alone, and status lists the alert", async () => {
    const s = new Scenario(PROGRAM, "base");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    writeAgent(
      session,
      A,
      { name: "builder-a", description: "build it", agentType: "general-purpose" },
      [...exchange(ago(0), "toolu_01")],
    );
    await s.start({ inbox: box.path });
    for (const [args, reason] of [
      [["watch", "relative/dir"], "target must be session or an absolute path"],
      [["watch", join(s.fixtureDir, "missing")], "not a directory"],
      [["watch", session.dir, "--follow"], "unknown option: --follow"],
      [
        ["watch", session.dir, "--quiet-after", "0"],
        "--quiet-after must be a positive whole number",
      ],
      [
        ["watch", session.dir, "--quiet-after", "soon"],
        "--quiet-after must be a positive whole number",
      ],
      [
        ["watch", session.dir, "--quiet-after", "9".repeat(400)],
        "--quiet-after must be a positive whole number",
      ],
      [["watch", session.dir, "--repo", "repo"], "--repo must be an absolute path"],
      [["watch", session.dir, "--repo"], "--repo needs a value"],
    ] as Array<[string[], string]>) {
      const r = s.run(args, { inbox: box.path });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(reason);
    }
    expect(s.events()).toEqual([]);

    const watched = s.run(["watch", session.dir, "--quiet-after", "1"], { inbox: box.path });
    expect(watched.code).toBe(0);
    expect(watched.stdout).toContain(`watching ${session.dir} for session`);
    expect(polled(s, box.path)).toBe(0);
    expect(s.events()).toEqual([]);

    // The new agent arrives already stuck: one poll says it started (a note) and that it is stuck
    // (an alert); the next says nothing, since the alert holds and its duration has not doubled.
    const pathB = writeAgent(
      session,
      B,
      { description: "review the source", agentType: "Explore" },
      [pendingBash(ago(35), "toolu_02", B)],
    );
    expect(polled(s, box.path)).toBe(2);
    expect(polled(s, box.path)).toBe(0);
    expect(rows(s)).toEqual([
      ["note", "agent review the source: started", fileUrl(pathB)],
      ["alert", "agent review the source: stuck 35 min on Bash", fileUrl(pathB)],
    ]);
    expect(s.events().map((event) => [event.kind, event.agentId])).toEqual([
      ["agent", B],
      ["agent", B],
    ]);
    expect(await delivered(box, 1)).toEqual([["agent review the source: stuck 35 min on Bash"]]);
    expect(standing(s, box.path)).toEqual(["agent review the source: stuck 35 min on Bash"]);
    s.stop({ inbox: box.path });
  }, 30000);
  test("`--pid $$` from a shell that execs the script names the process that runs the bundle, and is refused as the daemon's own pid is: " +
    "that wrapper lives exactly as long as the daemon, which would then never end", () => {
    const s = new Scenario(PROGRAM, "self-owned");
    const selfOwned = Bun.spawnSync(
      ["sh", "-c", 'exec "$0" "$1" daemon --id sink --pid "$$"', process.execPath, SCRIPT],
      { env: s.env(), stdout: "pipe", stderr: "pipe", timeout: 20_000 },
    );
    expect(selfOwned.exitCode).toBe(2);
    expect(selfOwned.stderr.toString()).toContain("--pid names this very process");
  }, 30000);
  test("unwatch agent:<name> takes one agent off the watch: its alert leaves status, which lists it under removed, and polls say nothing of it while its transcript is still, " +
    "a line it wrote before the command included; once the transcript moves it is watched again and judged afresh; " +
    "an agentId names an agent as its name does, a name no fleet read is not watched, and a restart keeps the removal", async () => {
    const s = new Scenario(PROGRAM, "unwatch-agent");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      pendingBash(ago(35), "toolu_a1", A),
    ]);
    const pathB = writeAgent(session, B, { name: "builder-b", description: "build" }, [
      pendingBash(ago(40), "toolu_b1", B),
    ]);
    const stuckA = "agent builder-a: stuck 35 min on Bash";
    const stuckB = "agent builder-b: stuck 40 min on Bash";
    await s.start({ inbox: box.path });
    watch(s, box.path, session);
    expect(rows(s)).toEqual([
      ["alert", stuckA, fileUrl(pathA)],
      ["alert", stuckB, fileUrl(pathB)],
    ]);

    // A line the agent wrote after the last poll and before the command is no movement since the command.
    appendLines(pathA, [toolResult(ago(34), "toolu_a1"), pendingBash(ago(33), "toolu_a2", A)]);
    const removed = s.run(["unwatch", "agent:builder-a"], { inbox: box.path });
    expect(removed.code).toBe(0);
    expect(removed.stdout).toBe(`ok: unwatched agent:builder-a for session ${process.pid}\n`);
    expect(statusLines(s, box.path)).toEqual(["reading: agents 2", "removed: builder-a", stuckB]);
    expect(polled(s, box.path)).toBe(0);
    expect(polled(s, box.path)).toBe(0);

    // That call returns and the next one is already past the bound: the agent is watched again, and that call is its alert.
    appendLines(pathA, [toolResult(ago(32), "toolu_a2"), pendingBash(ago(31), "toolu_a3", A)]);
    expect(polled(s, box.path)).toBe(1);
    const stuckAgain = "agent builder-a: stuck 31 min on Bash";
    expect(rows(s).slice(2)).toEqual([["alert", stuckAgain, fileUrl(pathA)]]);
    expect(statusLines(s, box.path)).toEqual(["reading: agents 2", stuckB, stuckAgain]);
    expect(await delivered(box, 2)).toEqual([[stuckA, stuckB], [stuckAgain]]);

    const unknown = s.run(["unwatch", "agent:builder-z"], { inbox: box.path });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("daemon: agent:builder-z is not watched");
    expect(s.run(["unwatch", `agent:${B}`], { inbox: box.path }).code).toBe(0);
    const off = ["reading: agents 2", "removed: builder-b", stuckAgain];
    expect(statusLines(s, box.path)).toEqual(off);

    s.stop({ inbox: box.path });
    await s.start({ inbox: box.path });
    expect(polled(s, box.path)).toBe(0);
    expect(statusLines(s, box.path)).toEqual(off);
    expect(s.log()).not.toContain("the target starts over");
    s.stop({ inbox: box.path });
  }, 30000);
  test("a saved state in any shape but the one this daemon writes starts the target over under its own configuration, and the log says so: " +
    "a key this daemon does not write, and a pending call saved before `shutdown` beside the stuck alert said on it, " +
    "the state the daemon reads on its first restart after it learned of shutdowns; the fleet is read afresh each time, so the teammate is shut down on request, " +
    "and a restart over the state this daemon saved carries on in silence", async () => {
    const s = new Scenario(PROGRAM, "reshape");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    const pathA = writeAgent(session, A, { name: "builder-a", description: "build" }, [
      userText(ago(35), shutdownRequest("builder-a")),
      toolUse(ago(35), "toolu_a1", "SendMessage", {
        to: "team-lead",
        message: shutdownResponse("builder-a", true),
      }),
    ]);
    const shutDown: [string, string, string] = [
      "note",
      "agent builder-a: shut down on request",
      fileUrl(pathA),
    ];
    await s.start({ inbox: box.path });
    watch(s, box.path, session);
    expect(rows(s)).toEqual([shutDown]);
    s.stop({ inbox: box.path });

    const reshapes: Array<[string, (target: PersistedTarget) => void]> = [
      [
        "a key this daemon does not write",
        (target) => {
          (target.agents[A] as Record<string, unknown>).quietPolls = 0;
        },
      ],
      [
        "a pending call saved before `shutdown`",
        (target) => {
          const entry = target.agents[A] as PersistedTarget["agents"][string];
          const pending = entry.state.pending as Record<string, Record<string, unknown>>;
          delete pending.toolu_a1?.shutdown;
          entry.said = {
            level: "alert",
            key: "tool:toolu_a1",
            text: "agent builder-a: stuck 35 min on SendMessage",
            since: ago(5),
            duration: 35,
            repeats: 0,
          };
        },
      ],
    ];
    const startedOver =
      ": the saved state is in no shape this daemon writes, so the target starts over";
    const startsOver = () => s.log().split(startedOver).length - 1;
    for (const [index, [reason, reshape]] of reshapes.entries()) {
      rewriteState(s, reshape);
      // The restart's own poll is the first again; this one is the second.
      await s.start({ inbox: box.path });
      expect(polled(s, box.path), reason).toBe(0);
      expect(startsOver(), reason).toBe(index + 1);
      expect(persistedTarget(s).polls, reason).toBe(2);
      expect(standing(s, box.path), reason).toEqual([]);
      s.stop({ inbox: box.path });
    }
    expect(s.log()).not.toContain("poll failed");
    expect(rows(s)).toEqual([shutDown, shutDown, shutDown]);

    // The control: a restart over the state this daemon saved starts nothing over and says nothing.
    await s.start({ inbox: box.path });
    expect(polled(s, box.path)).toBe(0);
    expect(startsOver()).toBe(reshapes.length);
    expect(persistedTarget(s).polls).toBe(4);
    expect(rows(s)).toHaveLength(3);
    s.stop({ inbox: box.path });

    // A saved target that fails even the configuration's shape is a failed poll, and the log says so.
    rewriteState(s, (target) => {
      delete (target as unknown as Record<string, unknown>).sessionFile;
    });
    await s.start({ inbox: box.path });
    expect(polled(s, box.path)).toBe(0);
    expect(s.log()).toMatch(
      /poll failed, 1 in a row: .+: the saved target names nothing to watch, so watch it again\n/,
    );
    s.stop({ inbox: box.path });
  }, 60000);
  test("a marker planted in a tool_result body, in toolUseResult, and in a prompt_snapshot attachment reaches no frame, no log line, no event, and no state file", async () => {
    const s = new Scenario(PROGRAM, "mark");
    const box = await s.inbox("a");
    const session = sessionDir(s.fixtureDir);
    writeAgent(session, A, { name: "builder-a", description: "build" }, [
      toolUse(ago(20), "toolu_01", "Bash", { command: `echo ${MARKER}` }),
      toolResult(ago(20), "toolu_01", {
        content: [{ type: "text", text: MARKER }],
        toolUseResult: { stdout: MARKER, stderr: "" },
      }),
      attachment(ago(20), { type: "prompt_snapshot", prompt: `${MARKER} ${notice("b1a2b3c4d")}` }),
      toolUse(ago(15), "toolu_02", "Bash", { command: `grep ${MARKER}`, timeout: TWO_MINUTES_MS }),
    ]);
    await s.start({ inbox: box.path });
    watch(s, box.path, session, "--quiet-after", "1");
    const frames = await box.frames(1);
    expect(frames).toHaveLength(1);
    expect(rows(s).map((row) => row[1])).toEqual(["agent builder-a: stuck 15 min on Bash"]);
    for (const text of [
      frames.join("\n"),
      s.log(),
      readFileSync(s.files().events, "utf-8"),
      readFileSync(s.files().state, "utf-8"),
    ]) {
      expect(text).not.toContain(MARKER);
    }
    s.stop({ inbox: box.path });
  }, 30000);
  test("watch session finds the session directory by CLAUDE_CODE_SESSION_ID under Claude Code's config dir in the CLI process (CLAUDE_CONFIG_DIR, else .claude under HOME), under a project directory that is not the cwd's slug, " +
    "and lays the tasks directory out under the harness temp root by that slug; without the variable, or with an id no project holds, it exits 2 naming it", async () => {
    const s = new Scenario(PROGRAM, "self");
    const box = await s.inbox("a");
    const home = join(s.fixtureDir, "home");
    // The project directory is the session's launch cwd, which the CLI's cwd no longer matches.
    const session = sessionDir(join(home, ".claude", "projects", "-home-user-repo"));
    const env = {
      CLAUDE_CODE_SESSION_ID: SESSION,
      HOME: home,
      // Empty is unset: the test process may run under a CLAUDE_CONFIG_DIR of its own.
      CLAUDE_CONFIG_DIR: "",
      CLAUDE_CODE_TMPDIR: claudeTmp(s).root,
    };
    await s.start({ inbox: box.path });
    const unset = s.run(["watch", "session"], {
      inbox: box.path,
      env: { ...env, CLAUDE_CODE_SESSION_ID: "" },
    });
    expect(unset.code).toBe(2);
    const unsetLines = unset.stderr.trimEnd().split("\n");
    expect([unsetLines[0], unsetLines.at(-1)]).toEqual([
      "usage: CLAUDE_CODE_SESSION_ID is unset, so this is not a Claude Code session",
      "next: pass the session directory instead",
    ]);
    const lost = "00000000-0000-4000-8000-000000000000";
    const nowhere = s.run(["watch", "session"], {
      inbox: box.path,
      env: { ...env, CLAUDE_CODE_SESSION_ID: lost },
    });
    expect(nowhere.code).toBe(2);
    expect(nowhere.stderr.split("\n").slice(0, 2)).toEqual([
      `usage: no transcript ${lost}.jsonl under ${join(home, ".claude", "projects")}`,
      "  CLAUDE_CODE_SESSION_ID names a session this config dir has not written",
    ]);

    // A set CLAUDE_CONFIG_DIR wins over HOME: the session under it is found, the one under HOME is not read.
    const configDir = join(s.fixtureDir, "config");
    const configured = sessionDir(join(configDir, "projects", "-home-user-repo"));
    const underConfigDir = s.run(["watch", "session", "--quiet-after", "1"], {
      inbox: box.path,
      env: { ...env, CLAUDE_CONFIG_DIR: configDir },
    });
    expect(underConfigDir.code).toBe(0);
    expect(s.state().targets.session).toMatchObject({
      sessionFile: configured.sessionFile,
      subagentsDir: configured.subagents,
    });

    const watched = s.run(["watch", "session", "--quiet-after", "1"], { inbox: box.path, env });
    expect(watched.code).toBe(0);
    expect(watched.stdout).toContain("watching session for session");
    expect(s.state().targets.session).toMatchObject({
      form: "session",
      sessionFile: session.sessionFile,
      subagentsDir: session.subagents,
      tasksDir: join(claudeTmp(s).root, USER_TMP, "-home-user-repo", SESSION, "tasks"),
    });
    const path = writeAgent(
      session,
      A,
      { name: "builder-a", description: "build" },
      exchange(ago(0), "toolu_01"),
    );
    expect(polled(s, box.path)).toBe(1);
    expect(rows(s)).toEqual([["note", "agent builder-a: started", fileUrl(path)]]);
    expect(statusLines(s, box.path)).toEqual(["reading: agents 1"]);
    // An agent whose transcript is gone is no longer read, and the count says so.
    rmSync(path);
    expect(statusLines(s, box.path)).toEqual(["reading: agents 0"]);
    // A note alone: the log has it, and no message went out.
    expect(await delivered(box, 0)).toEqual([]);
    s.stop({ inbox: box.path });
  }, 30000);
});

describe("the two skills side by side", () => {
  test("installed as sibling folders, copied or symlinked, the fleet source finds the library; with the base removed it exits 2 naming the install command", () => {
    const layout = sideBySide(temp.dir("fleet-events-layout-"), [
      "session-events",
      "orchestrator-mode",
    ]);
    const run = (skillsDir: string) => {
      const result = Bun.spawnSync(
        [
          process.execPath,
          join(skillsDir, "orchestrator-mode", "scripts", "fleet-events.mts"),
          "status",
          "--id",
          "layout",
        ],
        {
          env: { ...process.env, SESSION_EVENTS_DIR: layout.runtime },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      return { code: result.exitCode, stderr: result.stderr.toString() };
    };
    for (const skillsDir of [layout.canon, layout.agent]) {
      const r = run(skillsDir);
      expect(r.code).toBe(3);
      expect(r.stderr).toContain(
        `bun "${join(layout.canon, "orchestrator-mode", "scripts", "fleet-events.mts")}" daemon --id layout`,
      );
    }
    layout.remove("session-events");
    for (const skillsDir of [layout.canon, layout.agent]) {
      const r = run(skillsDir);
      expect(r.code).toBe(2);
      expect(r.stderr).toBe(
        "broken: the session-events skill is not installed beside this one\n" +
          "next: npx skills add Vivswan/skills -g --skill session-events\n",
      );
    }
  }, 30000);
});
