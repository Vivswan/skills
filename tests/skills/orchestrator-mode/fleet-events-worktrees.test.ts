// Contract tests for the fleet source's worktree lines through the daemon, under --repo over a scratch
// git repository with two worktrees: idle after work and its repeats, a head move, a wipe, a gone, the
// claims that keep a worktree unread, and the process attribution behind the idle count. The harness is
// tests/helpers/fleet-events-scenario.ts, shared with fleet-events.test.ts and fleet-events-agents.test.ts.

import { describe, expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  A,
  ago,
  appendLines,
  B,
  C,
  delivered,
  exchange,
  fileUrl,
  fleetEventsHarness,
  GIT_TIMEOUT,
  type Line,
  PROGRAM,
  polled,
  rows,
  sessionDir,
  standing,
  TRACKS,
  toolResult,
  toolUse,
  watch,
  writeAgent,
} from "../../helpers/fleet-events-scenario";
import { fakeLsof, git, park, scratchRepo } from "../../helpers/scratch-repo";
import { Scenario } from "../../helpers/session-events-scenario";

fleetEventsHarness();

describe("fleet-events.mts", () => {
  test(
    "an unclaimed worktree goes idle only after work was seen in it: a worker that came and went makes it idle two polls later, a worktree where nothing ever worked never does, and the instrument excludes itself from the worktree it was started in",
    async () => {
      const s = new Scenario(PROGRAM, "own");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      const parked = park(repo);
      let worker: ReturnType<typeof park> | null = null;
      const cwd = process.cwd();
      try {
        // The daemon inherits the test process's cwd at spawn: park it in wt-b for the start only.
        process.chdir(wtB);
        try {
          await s.start({ inbox: box.path });
        } finally {
          process.chdir(cwd);
        }
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(0);

        worker = park(wtA);
        expect(polled(s, box.path)).toBe(0);
        worker.kill();
        await worker.exited;
        worker = null;
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s)).toEqual([
          ["alert", "worktree track-a: idle 2 polls after work", fileUrl(wtA)],
        ]);
        expect(s.state().targets[session.dir]).toMatchObject({
          worktrees: {
            [wtA]: {
              workSeen: true,
              idlePolls: 3,
              said: { level: "alert", key: "idle", duration: 2, repeats: 0 },
            },
            [wtB]: { workSeen: false, processes: { workers: 0, shells: 0 }, said: null },
          },
        });
      } finally {
        worker?.kill();
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "an idle alert repeats as its count doubles, three times, then holds in silence; a worker arriving is active again, a note, and the next idle starts the count afresh",
    async () => {
      const s = new Scenario(PROGRAM, "repeat");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA },
      } = scratchRepo(s.fixtureDir, TRACKS);
      const parked = park(repo);
      let worker: ReturnType<typeof park> | null = null;
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        worker = park(wtA);
        expect(polled(s, box.path)).toBe(0);
        worker.kill();
        await worker.exited;
        worker = null;
        const counts: number[] = [];
        for (let i = 0; i < 33; i += 1) counts.push(polled(s, box.path));
        const saidAt = counts.flatMap((count, i) => (count === 1 ? [i + 1] : []));
        expect(saidAt).toEqual([2, 4, 8, 16]);
        expect(counts.filter((count) => count > 1)).toEqual([]);
        expect(rows(s).map((row) => [row[0], row[1]])).toEqual([
          ["alert", "worktree track-a: idle 2 polls after work"],
          ["alert", "worktree track-a: idle 4 polls after work"],
          ["alert", "worktree track-a: idle 8 polls after work"],
          ["alert", "worktree track-a: idle 16 polls after work"],
        ]);
        expect(standing(s, box.path)).toEqual(["worktree track-a: idle 16 polls after work"]);

        worker = park(wtA);
        expect(polled(s, box.path)).toBe(1);
        worker.kill();
        await worker.exited;
        worker = null;
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(1);
        expect(rows(s).slice(4)).toEqual([
          ["note", "worktree track-a: active again", fileUrl(wtA)],
          ["alert", "worktree track-a: idle 2 polls after work", fileUrl(wtA)],
        ]);
      } finally {
        worker?.kill();
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "a worktree an agent's sidecar claims is not read: a commit there is no event while the claim holds, a listed agent whose sidecar read fails keeps its claim, " +
      "and an agent gone from a successful listing loses it, so the next commit there is a head note; a failed per-agent read is no observation for that agent: " +
      "its sidecar removed and its transcript unreadable in one poll keep the claim, while a removed sidecar beside a readable transcript drops it",
    async () => {
      const s = new Scenario(PROGRAM, "claim");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      const pathA = writeAgent(
        session,
        A,
        { name: "builder-a", description: "build", worktreePath: wtA, worktreeBranch: "track-a" },
        exchange(ago(0), "toolu_01"),
      );
      const pathB = writeAgent(
        session,
        B,
        { name: "builder-b", description: "build", worktreePath: wtB, worktreeBranch: "track-b" },
        exchange(ago(0), "toolu_02", B),
      );
      const sidecarA = join(session.subagents, `agent-${A}.meta.json`);
      const sidecarB = join(session.subagents, `agent-${B}.meta.json`);
      const parked = park(repo);
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        expect(polled(s, box.path)).toBe(0);
        git(wtA, "commit", "--allow-empty", "-m", "claimed work");
        git(wtB, "commit", "--allow-empty", "-m", "claimed work");
        expect(polled(s, box.path)).toBe(0);
        expect(s.state().targets[session.dir]).not.toMatchObject({ worktrees: { [wtA]: {} } });
        expect(s.state().targets[session.dir]).not.toMatchObject({ worktrees: { [wtB]: {} } });

        // A still listed, sidecar unreadable: that agent's trouble, its claim kept.
        rmSync(sidecarA);
        mkdirSync(sidecarA);
        git(wtA, "commit", "--allow-empty", "-m", "still claimed");
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);

        // B's sidecar gone AND transcript unreadable: the agent's poll failed as a whole, its claim holds.
        rmSync(sidecarB);
        rmSync(pathB);
        mkdirSync(pathB);
        git(wtB, "commit", "--allow-empty", "-m", "still claimed");
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);

        // A gone from the listing: the claim goes with it, and the worktree enters the reading fresh.
        rmSync(sidecarA, { recursive: true });
        rmSync(pathA);
        expect(polled(s, box.path)).toBe(1);
        git(wtA, "commit", "--allow-empty", "-m", "unclaimed");
        const headA = git(wtA, "rev-parse", "HEAD").trim();
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);

        // B's transcript readable again with no sidecar: the claim is gone and the worktree is read,
        // so the next commit is a head note.
        rmSync(pathB, { recursive: true });
        writeFileSync(pathB, "");
        appendLines(pathB, exchange(ago(0), "toolu_03", B));
        expect(polled(s, box.path)).toBe(1);
        git(wtB, "commit", "--allow-empty", "-m", "unclaimed");
        const headB = git(wtB, "rev-parse", "HEAD").trim();
        expect(polled(s, box.path)).toBe(1);
        expect(rows(s)).toEqual([
          [
            "alert",
            `fleet: cannot read agent-${A}.meta.json: ${sidecarA} is not a regular file`,
            fileUrl(sidecarA),
          ],
          [
            "alert",
            `fleet: cannot read agent-${B}.jsonl: ${pathB} is not a regular file`,
            fileUrl(pathB),
          ],
          ["note", "fleet: reading restored", fileUrl(sidecarA)],
          ["note", `worktree track-a: head moved to ${headA.slice(0, 7)}`, fileUrl(wtA)],
          ["note", "fleet: reading restored", fileUrl(pathB)],
          ["note", `worktree track-b: head moved to ${headB.slice(0, 7)}`, fileUrl(wtB)],
        ]);
      } finally {
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "a bare head move keeps an idle worktree idle: a commit from outside with a clean tree and no process is a head note and no retraction, while a head move with a worker in the tree is active again and idle re-fires once the worker leaves; " +
      "a dirty file landing in an idle worktree is active again by the tree reading alone, and a worktree whose worker never left never goes idle",
    async () => {
      const s = new Scenario(PROGRAM, "rest");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      const parked = park(repo);
      // wt-b's worker stays the whole test: nothing is ever said of wt-b.
      const staying = park(wtB);
      let worker: ReturnType<typeof Bun.spawn> | null = null;
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        worker = park(wtA);
        expect(polled(s, box.path)).toBe(0);
        worker.kill();
        await worker.exited;
        worker = null;
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(1);

        // The lead restacks from outside: the tree is clean before and after, nobody is in it.
        git(wtA, "commit", "--allow-empty", "-m", "restack");
        const restacked = git(wtA, "rev-parse", "HEAD").trim();
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);

        // A worker in the tree while the head moves: active again, and idle re-fires once it leaves.
        worker = park(wtA);
        git(wtA, "commit", "--allow-empty", "-m", "worked");
        const worked = git(wtA, "rev-parse", "HEAD").trim();
        expect(polled(s, box.path)).toBe(2);
        expect(polled(s, box.path)).toBe(0);
        worker.kill();
        await worker.exited;
        worker = null;
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(1);

        expect(polled(s, box.path)).toBe(0);

        // A dirty file with nobody in the tree: active again by the tree reading alone.
        writeFileSync(join(wtA, "scratch.txt"), "notes\n");
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s)).toEqual([
          ["alert", "worktree track-a: idle 2 polls after work", fileUrl(wtA)],
          ["note", `worktree track-a: head moved to ${restacked.slice(0, 7)}`, fileUrl(wtA)],
          ["alert", "worktree track-a: idle 4 polls after work", fileUrl(wtA)],
          ["note", `worktree track-a: head moved to ${worked.slice(0, 7)}`, fileUrl(wtA)],
          ["note", "worktree track-a: active again", fileUrl(wtA)],
          ["alert", "worktree track-a: idle 2 polls after work", fileUrl(wtA)],
          ["note", "worktree track-a: active again", fileUrl(wtA)],
        ]);
        expect(s.events()[1]).toMatchObject({ kind: "head", worktree: wtA, sha: restacked });
        expect(s.events()[1]).not.toHaveProperty("ahead");
      } finally {
        worker?.kill();
        staying.kill();
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "a worktree a successful discovery no longer lists is gone, a note once with its last head as a field, and its row is dropped; " +
      "one claimed since its last reading, by sidecar or by a command, and removed is its agent's, no note",
    async () => {
      const s = new Scenario(PROGRAM, "gone");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      // Both worktrees sit on the same initial commit, so one sha is every head.
      const head = git(wtB, "rev-parse", "HEAD").trim();
      const parked = park(repo);
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        // Both were read unclaimed; before the next poll a sidecar claims wt-a, a command names
        // wt-b, and wt-b is removed.
        const pathA = writeAgent(
          session,
          A,
          { name: "builder-a", description: "build", worktreePath: wtA, worktreeBranch: "track-a" },
          exchange(ago(0), "toolu_01"),
        );
        const pathC = writeAgent(session, C, { name: "builder-c", description: "build" }, [
          toolUse(ago(0), "toolu_c1", "Bash", { command: `git -C ${wtB} log --oneline -1` }, C),
          toolResult(ago(0), "toolu_c1", { agentId: C }),
        ]);
        git(repo, "worktree", "remove", "--force", wtB);
        expect(polled(s, box.path)).toBe(2);
        expect(rows(s)).toEqual([
          ["note", "agent builder-a: started", fileUrl(pathA)],
          ["note", "agent builder-c: started", fileUrl(pathC)],
        ]);
        // wt-a's claim ends with a sidecar that drops the path: read again, then removed, it is gone.
        writeFileSync(
          join(session.subagents, `agent-${A}.meta.json`),
          JSON.stringify({ name: "builder-a", description: "build" }),
        );
        expect(polled(s, box.path)).toBe(0);
        git(repo, "worktree", "remove", "--force", wtA);
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s).slice(2)).toEqual([["note", "worktree track-a: gone", fileUrl(wtA)]]);
        expect(s.events()[2]).toMatchObject({ kind: "gone", worktree: wtA, sha: head });
        expect(await delivered(box, 0)).toEqual([]);
        const target = s.state().targets[session.dir] as { worktrees: Record<string, unknown> };
        expect(Object.keys(target.worktrees)).toEqual([repo]);
      } finally {
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "process attribution down, then degraded, is one trouble alert each, and each is followed by one reading-restored note when attribution works again; the idle count holds at zero while attribution is off; " +
      "an lsof that exits 1 after printing its rows answered for every process it printed: the idle count runs as under a clean lsof and no trouble line is said " +
      "(the restack scenario once saw a degraded alert beside its head note under a parallel hook run, while another builder's sandbox held a cwd lsof could not read)",
    async () => {
      const s = new Scenario(PROGRAM, "lsof");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      // A stand-in lsof, rewritten between polls: down (exit 2, no output), degraded (exit 1, no
      // output: it answered for no process), partial (its rows, then exit 1: one process it could
      // not read), and clean (its rows, exit 0).
      const bin = join(s.fixtureDir, "bin");
      const cleanLsof = { exit: 0, rows: true };
      fakeLsof(bin, cleanLsof);
      const parked = park(repo);
      let worker: ReturnType<typeof park> | null = null;
      let fresh: ReturnType<typeof park> | null = null;
      try {
        await s.start({ inbox: box.path, env: { PATH: `${bin}:${process.env.PATH ?? ""}` } });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        worker = park(wtA);
        expect(polled(s, box.path)).toBe(0);
        worker.kill();
        await worker.exited;
        worker = null;
        fakeLsof(bin, { exit: 2, rows: false });
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        fakeLsof(bin, cleanLsof);
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(1);
        fakeLsof(bin, { exit: 1, rows: false });
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        fakeLsof(bin, cleanLsof);
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        expect(await delivered(box, 3)).toHaveLength(3);

        // Under a partial lsof its rows still attribute, with no trouble line: a worker back in wt-a
        // is active again, a first worker in wt-b is work seen and nothing said, and its leaving
        // idles as under a clean one.
        fakeLsof(bin, { exit: 1, rows: true });
        worker = park(wtA);
        expect(polled(s, box.path)).toBe(1);
        fresh = park(wtB);
        expect(polled(s, box.path)).toBe(0);
        fresh.kill();
        await fresh.exited;
        fresh = null;
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(1);
        expect(rows(s).map((row) => [row[0], row[1]])).toEqual([
          ["alert", expect.stringMatching(/^fleet: process attribution is down: /)],
          ["note", "fleet: reading restored"],
          ["alert", "worktree track-a: idle 2 polls after work"],
          ["alert", expect.stringMatching(/^fleet: process attribution degraded: /)],
          ["note", "fleet: reading restored"],
          ["note", "worktree track-a: active again"],
          ["alert", "worktree track-b: idle 2 polls after work"],
        ]);
        expect(rows(s)[2]?.[2]).toBe(fileUrl(wtA));
        expect(rows(s)[5]?.[2]).toBe(fileUrl(wtA));
        expect(rows(s).at(-1)?.[2]).toBe(fileUrl(wtB));
        expect(await delivered(box, 4)).toHaveLength(4);
      } finally {
        worker?.kill();
        fresh?.kill();
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "an agent claims a worktree by naming its path in a tool call's input, through a symlink to its path too (the agent's command names the alias, git lists the real path): " +
      "a worker seen there and gone brings no idle line ever, while the same path in a tool result's body claims nothing and that worktree idles after work; the main checkout is never claimed by a command",
    async () => {
      const s = new Scenario(PROGRAM, "commands");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        base,
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      // A third worktree nested inside the main checkout, as this repository lays its own out.
      const nested = join(repo, ".worktrees", "nested");
      git(repo, "worktree", "add", nested, "-b", "track-n");
      // As macOS hands an agent /tmp for git's /private/tmp.
      const alias = join(s.fixtureDir, "alias");
      symlinkSync(base, alias);
      writeAgent(session, A, { name: "builder-a", description: "build" }, [
        toolUse(ago(0), "toolu_01", "Bash", {
          command: `git -C ${join(alias, "wt-a")} status --short`,
        }),
        toolResult(ago(0), "toolu_01", { content: [{ type: "text", text: `${wtB} is clean` }] }),
        toolUse(ago(0), "toolu_02", "Read", { file_path: join(repo, "README.md") }),
        toolResult(ago(0), "toolu_02"),
        toolUse(ago(0), "toolu_03", "Bash", { command: `/usr/bin/git -C ${nested} status` }),
        toolResult(ago(0), "toolu_03"),
      ]);
      const workers = [park(wtA), park(wtB), park(nested)];
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        expect(polled(s, box.path)).toBe(0);
        // The claimed nested worktree's worker lands nowhere else: its ancestor, the main checkout,
        // saw no work (the main checkout holds no worker of its own in this scenario).
        expect(s.state().targets[session.dir]).toMatchObject({
          worktrees: { [repo]: { processes: { workers: 0 }, workSeen: false } },
        });
        const read = s.state().targets[session.dir] as { worktrees: Record<string, unknown> };
        expect(Object.keys(read.worktrees).sort()).toEqual([repo, wtB].sort());
        for (const worker of workers.splice(0)) {
          worker.kill();
          await worker.exited;
        }
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s)).toEqual([
          ["alert", "worktree track-b: idle 2 polls after work", fileUrl(wtB)],
        ]);
        const target = s.state().targets[session.dir] as { worktrees: Record<string, unknown> };
        expect(Object.keys(target.worktrees).sort()).toEqual([repo, wtB].sort());
        // The claim ends with the listing: the agent's transcript gone, the worktree is read again
        // (the one event is wt-b's idle alert doubling to 4 polls).
        rmSync(join(session.subagents, `agent-${A}.jsonl`));
        rmSync(join(session.subagents, `agent-${A}.meta.json`));
        expect(polled(s, box.path)).toBe(1);
        expect(rows(s).at(-1)).toEqual([
          "alert",
          "worktree track-b: idle 4 polls after work",
          fileUrl(wtB),
        ]);
        const after = s.state().targets[session.dir] as { worktrees: Record<string, unknown> };
        expect(Object.keys(after.worktrees).sort()).toEqual([repo, wtA, wtB, nested].sort());
      } finally {
        for (const worker of workers) worker.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "the lead's claim is transient: a worktree the lead named is unread while that command is under 30 minutes old, and read again as unclaimed after, " +
      "with no work remembered from the claimed period, so a worker that then comes and goes yields the idle line; a lead command naming it again at 20 minutes keeps it claimed, " +
      "and an agent's command of any age keeps its claim",
    async () => {
      const s = new Scenario(PROGRAM, "leadlapse");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      const leadCommand = (id: string, at: string, path: string): Line[] => [
        toolUse(at, id, "Bash", { command: `git -C ${path} status --short` }, null),
        toolResult(at, id, { agentId: null }),
      ];
      appendLines(session.sessionFile, [
        ...leadCommand("toolu_l1", ago(5), wtA),
        ...leadCommand("toolu_l2", ago(5), wtB),
      ]);
      // The agent control: a third worktree named by an agent 40 minutes ago, claimed for good.
      const nested = join(repo, ".worktrees", "nested");
      git(repo, "worktree", "add", nested, "-b", "track-n");
      writeAgent(session, A, { name: "builder-a", description: "build" }, [
        toolUse(ago(40), "toolu_a1", "Bash", { command: `git -C ${nested} status --short` }),
        toolResult(ago(40), "toolu_a1"),
        ...exchange(ago(0), "toolu_a2"),
      ]);
      const parked = park(repo);
      const workers: Array<ReturnType<typeof park>> = [park(wtA), park(wtB), park(nested)];
      const leave = async () => {
        for (const worker of workers.splice(0)) {
          worker.kill();
          await worker.exited;
        }
      };
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        expect(polled(s, box.path)).toBe(0);
        await leave();
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(0);
        expect(s.events()).toEqual([]);

        // 31 minutes on, by the transcript's clock: the session file shrinks to nothing (so the
        // daemon reads it from its start) and then carries wt-a's command 31 minutes old and wt-b
        // named again at 20.
        writeFileSync(session.sessionFile, "");
        expect(polled(s, box.path)).toBe(0);
        appendLines(session.sessionFile, [
          ...leadCommand("toolu_l1", ago(31), wtA),
          ...leadCommand("toolu_l2", ago(31), wtB),
          ...leadCommand("toolu_l3", ago(20), wtB),
        ]);
        expect(polled(s, box.path)).toBe(0);
        workers.push(park(wtA), park(wtB), park(nested));
        expect(polled(s, box.path)).toBe(0);
        await leave();
        expect(polled(s, box.path)).toBe(0);
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s)).toEqual([
          ["alert", "worktree track-a: idle 2 polls after work", fileUrl(wtA)],
        ]);
        const target = s.state().targets[session.dir] as { worktrees: Record<string, unknown> };
        expect(Object.keys(target.worktrees).sort()).toEqual([repo, wtA].sort());
      } finally {
        for (const worker of workers) worker.kill();
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "with every worktree claimed, the poll runs no process reading: a downed lsof is no trouble until an unclaimed worktree needs it",
    async () => {
      const s = new Scenario(PROGRAM, "allclaimed");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      const bin = fakeLsof(join(s.fixtureDir, "bin"), { exit: 2, rows: false });
      const claim = (agentId: string, name: string, worktreePath: string) =>
        writeAgent(
          session,
          agentId,
          { name, description: "build", worktreePath },
          exchange(ago(0), `toolu_${agentId.slice(0, 4)}`, agentId),
        );
      claim(A, "builder-a", wtA);
      claim(B, "builder-b", wtB);
      claim(C, "lead-twin", repo);
      await s.start({ inbox: box.path, env: { PATH: `${bin}:${process.env.PATH ?? ""}` } });
      watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
      expect(polled(s, box.path)).toBe(0);
      expect(s.events()).toEqual([]);
      // The control: one claim ends, the reading needs lsof, and lsof is down.
      writeFileSync(
        join(session.subagents, `agent-${C}.meta.json`),
        JSON.stringify({ name: "lead-twin", description: "build" }),
      );
      expect(polled(s, box.path)).toBe(1);
      expect(rows(s).map((row) => [row[0], row[1]])).toEqual([
        ["alert", expect.stringMatching(/^fleet: process attribution is down: /)],
      ]);
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "with --repo, a head move is a note and a tree collapse an alert, both only for a worktree no agent claims; a claimed worktree's commits say nothing, a sidecar malformed for a poll keeps the claim, and the claim ending starts the reading afresh",
    async () => {
      const s = new Scenario(PROGRAM, "tree");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      writeAgent(
        session,
        A,
        { name: "builder-a", description: "build", worktreePath: wtA, worktreeBranch: "track-a" },
        [...exchange(ago(0), "toolu_01")],
      );
      const parked = park(repo);
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        expect(s.events()).toEqual([]);

        writeFileSync(join(wtA, "built.txt"), "output\n");
        git(wtA, "add", "built.txt");
        git(wtA, "commit", "-m", "track work");
        expect(polled(s, box.path)).toBe(0);

        git(wtB, "rm", "-r", "-q", "lib");
        git(wtB, "commit", "-m", "wipe");
        const headB = git(wtB, "rev-parse", "HEAD").trim();
        expect(polled(s, box.path)).toBe(2);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s)).toEqual([
          ["note", `worktree track-b: head moved to ${headB.slice(0, 7)}`, fileUrl(wtB)],
          ["alert", "worktree track-b: tree at HEAD shrank from 6 files to 1", fileUrl(wtB)],
        ]);
        expect(await delivered(box, 1)).toEqual([
          ["worktree track-b: tree at HEAD shrank from 6 files to 1"],
        ]);
        expect(s.state().targets[session.dir]).toMatchObject({
          worktrees: {
            [repo]: { branch: "main", processes: { workers: 1, shells: 0 }, idlePolls: 0 },
            [wtB]: { branch: "track-b", headSha: headB, treeFileCount: 1, workSeen: false },
          },
        });
        expect(
          Object.keys((s.state().targets[session.dir] as { worktrees: object }).worktrees).sort(),
        ).toEqual([repo, wtB].sort());
        // A sidecar malformed for a poll is that agent's trouble; its last good reading keeps the claim.
        const sidecarA = join(session.subagents, `agent-${A}.meta.json`);
        writeFileSync(sidecarA, "{");
        git(wtA, "commit", "--allow-empty", "-m", "still claimed");
        expect(polled(s, box.path)).toBe(1);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s).at(-1)).toEqual([
          "alert",
          `fleet: cannot read agent-${A}.meta.json: ${sidecarA} is not a JSON object`,
          fileUrl(sidecarA),
        ]);
        // The claim ends: the worktree is read from this poll, so the next commit is a head note.
        writeFileSync(sidecarA, JSON.stringify({ name: "builder-a", description: "build" }));
        expect(polled(s, box.path)).toBe(1);
        expect(rows(s).at(-1)).toEqual(["note", "fleet: reading restored", fileUrl(sidecarA)]);
        git(wtA, "commit", "--allow-empty", "-m", "unclaimed");
        const headA = git(wtA, "rev-parse", "HEAD").trim();
        expect(polled(s, box.path)).toBe(1);
        expect(rows(s).at(-1)).toEqual([
          "note",
          `worktree track-a: head moved to ${headA.slice(0, 7)}`,
          fileUrl(wtA),
        ]);
      } finally {
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
  test(
    "a subagents listing that fails under --repo is a non-observation for the worktrees too: no idle count advances and nothing is said; the next readable poll honours the claim the unread sidecar carried",
    async () => {
      const s = new Scenario(PROGRAM, "wide");
      const box = await s.inbox("a");
      const session = sessionDir(s.fixtureDir);
      const {
        repo,
        worktrees: { "wt-a": wtA, "wt-b": wtB },
      } = scratchRepo(s.fixtureDir, TRACKS);
      writeAgent(
        session,
        A,
        { name: "builder-a", description: "build" },
        exchange(ago(0), "toolu_01"),
      );
      const parked = park(repo);
      let worker: ReturnType<typeof park> | null = null;
      try {
        await s.start({ inbox: box.path });
        watch(s, box.path, session, "--repo", repo, "--quiet-after", "1");
        worker = park(wtB);
        expect(polled(s, box.path)).toBe(0);
        worker.kill();
        await worker.exited;
        worker = null;
        expect(polled(s, box.path)).toBe(0);

        const pathB = writeAgent(
          session,
          B,
          { name: "builder-b", description: "build", worktreePath: wtA, worktreeBranch: "track-a" },
          exchange(ago(0), "toolu_02", B),
        );
        renameSync(session.subagents, `${session.subagents}.aside`);
        writeFileSync(session.subagents, "");
        expect(polled(s, box.path)).toBe(1);
        expect(s.state().targets[session.dir]).toMatchObject({
          worktrees: { [wtB]: { idlePolls: 1 } },
        });

        rmSync(session.subagents);
        renameSync(`${session.subagents}.aside`, session.subagents);
        expect(polled(s, box.path)).toBe(3);
        expect(polled(s, box.path)).toBe(0);
        expect(rows(s)).toEqual([
          ["alert", `fleet: cannot list ${session.subagents}: ENOTDIR`, fileUrl(session.subagents)],
          ["note", "fleet: reading restored", fileUrl(session.subagents)],
          ["note", "agent builder-b: started", fileUrl(pathB)],
          ["alert", "worktree track-b: idle 2 polls after work", fileUrl(wtB)],
        ]);
        const target = s.state().targets[session.dir] as { worktrees: Record<string, unknown> };
        expect(Object.keys(target.worktrees).sort()).toEqual([repo, wtB].sort());
      } finally {
        worker?.kill();
        parked.kill();
      }
      s.stop({ inbox: box.path });
    },
    GIT_TIMEOUT,
  );
});
