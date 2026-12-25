import { describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import pRetry from "p-retry";
import { ROOT } from "../../../scripts/lib.mts";
import type { Level } from "../../../skills/session-events/scripts/session-events.mts";
import {
  closingLine,
  deadSocketFile,
  digest,
  digestHeadlines,
  type Program,
  parseFrame,
  type RunOptions,
  Scenario,
  sessionEventsHarness,
} from "../../helpers/session-events-scenario";

// Contract tests for the session-events daemon on the fake source (./fixtures/fake-source.mts):
// the frame and its envelope, the CLI and its exit codes, the owner whose life the daemon
// follows, the control socket, the events log and the saved state, `wait`, the failure counting,
// and the two intervals. What a poll reads and says is a source's business and is tested with
// the source.

const FAKE_SOURCE = join(ROOT, "tests", "fixtures", "fake-source.mts");
const LOG_SOURCE = join(ROOT, "skills", "session-events", "scripts", "examples", "log-source.mts");
const NAME = "fake-events";
const CLOSING = closingLine(NAME);
const START = `bun "${FAKE_SOURCE}" daemon`;

type FixtureEvent = { target: string; kind: string; text: string; url: string; level?: Level };
type Fixture = {
  events?: FixtureEvent[];
  busy?: boolean;
  sleepMs?: number;
  holdFor?: string;
  fail?: string;
};

const changed = (target: string, text: string): FixtureEvent => ({
  target,
  kind: "changed",
  text,
  url: `https://example.com/${target}`,
});

const FAKE: Program = {
  script: FAKE_SOURCE,
  source: NAME,
  env: (scenario) => ({ FAKE_SOURCE_DIR: scenario.fixtureDir }),
};

class Fake extends Scenario {
  constructor(name: string) {
    super(FAKE, name);
  }

  /** Retries `check` until it passes, 20 ms doubling to 200 ms between tries, for about five seconds. */
  until(check: () => void): Promise<void> {
    return pRetry(check, { retries: 30, factor: 2, minTimeout: 20, maxTimeout: 200 });
  }

  /** The fixtures polls 1..n read, in order. */
  polls(...fixtures: Fixture[]): void {
    const files: Record<string, string> = {};
    fixtures.forEach((fixture, i) => {
      files[`poll-${i + 1}`] = JSON.stringify(fixture);
    });
    this.fixtures(files);
  }

  /** `[poll number, when it ran, the watched keys]` per poll, as the fake records them. */
  pollLog(): Array<[number, number, string]> {
    const path = join(this.fixtureDir, "polls.log");
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf-8")
      .trim()
      .split("\n")
      .map((line) => {
        const [n, at, keys] = line.split(" ");
        return [Number(n), Number(at), keys ?? ""];
      });
  }
}

const text = (raw: string) => digest(raw, NAME);
const headlines = (frames: string[]) => digestHeadlines(frames, NAME);

const { temp } = sessionEventsHarness();

describe("session-events.mts", () => {
  test("the frame on the wire: one line in the peer envelope naming the socket, the source, and the mode; the text goes out as written, with no fence or escaping; the log line carries the source's fields", async () => {
    // A child of the session is delivered without a hold, but a bare frame renders as the owner's
    // own typing; the envelope is what names the sender. The text is the source's own words,
    // never quoted from the polled system, so the daemon has nothing to fence or escape.
    const s = new Fake("frame");
    const box = await s.inbox("a");
    s.polls(
      { events: [changed("t1", "t1: hello"), changed("t2", "t2: 3 new rows & <b>")] },
      // A source field named id or at does not renumber the log: the daemon's own win.
      { events: [{ ...changed("t1", "t1: plain"), id: 0, at: "source-time" } as FixtureEvent] },
    );
    await s.start({ inbox: box.path });
    const r = s.run(["watch", "t1"], { inbox: box.path });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`ok: watching t1 for session ${process.pid}\n  1 target watched\n`);
    const frames = await box.frames(1);
    expect(frames).toHaveLength(1);
    const frame = parseFrame(frames[0] as string);
    expect(frame.type).toBe("user");
    expect(frame.message.role).toBe("user");
    expect(frame.message.content.split("\n")).toEqual([
      `<cross-session-message from="uds:${s.socketPath()}" from-name="${NAME}" from-mode="bypass">`,
      "t1: hello",
      "https://example.com/t1",
      "",
      "t2: 3 new rows & <b>",
      "https://example.com/t2",
      CLOSING,
      "</cross-session-message>",
    ]);
    expect(frame.from).toBe(`uds:${s.socketPath()}`);
    expect(frame.from_name).toBe(NAME);
    expect(Object.keys(frame).sort()).toEqual([
      "from",
      "from_mode",
      "from_name",
      "message",
      "msg_id",
      "type",
    ]);
    expect(frame.from_mode).toBe("bypass");
    expect(frame.msg_id).toMatch(new RegExp(`^${NAME}-1-`));
    const [event] = s.events();
    expect(Object.keys(event as object)).toEqual(["id", "at", "target", "kind", "text", "url"]);
    expect(event).toMatchObject({ id: 1, target: "t1", kind: "changed", text: "t1: hello" });
    expect(s.run(["poll"], { inbox: box.path }).stdout).toBe("ok: polled, 1 event\n");
    expect(text((await box.frames(2))[1] as string)).toBe(
      ["t1: plain", "https://example.com/t1", CLOSING].join("\n"),
    );
    expect(s.events()[2]).toMatchObject({ id: 3, kind: "changed", text: "t1: plain" });
    expect(s.events()[2]?.at).not.toBe("source-time");
    s.stop({ inbox: box.path });
  }, 30000);

  test("an event marked level note is numbered, logged, counted, and shown by wait and status, and never delivered: a poll of notes alone sends no message, a poll of both sends the alerts, and an event with no level is an alert", async () => {
    // A monitor speaks to the owner only when something is wrong. Without a level a source could
    // only deliver an observation or lose it; a note keeps it readable in the log and out of the
    // owner's inbox.
    const s = new Fake("levels");
    const box = await s.inbox("a");
    s.polls(
      {
        events: [
          { ...changed("t1", "t1: all quiet"), level: "note" },
          { ...changed("t2", "t2: broken"), level: "alert" },
        ],
      },
      { events: [{ ...changed("t1", "t1: still quiet"), level: "note" }] },
      { events: [changed("t2", "t2: fixed")] },
    );
    await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    expect(text((await box.frames(1))[0] as string)).toBe(
      ["t2: broken", "https://example.com/t2", CLOSING].join("\n"),
    );
    expect(s.events().map((e) => [e.id, e.level, e.text])).toEqual([
      [1, "note", "t1: all quiet"],
      [2, "alert", "t2: broken"],
    ]);
    expect(s.run(["poll"], { inbox: box.path }).stdout).toBe("ok: polled, 1 event\n");
    expect(s.log()).toContain("poll: 1 event, quiet");
    expect(s.log()).toContain("event #3 changed: t1: still quiet");
    const status = s.run(["status"], { inbox: box.path }).stdout.trim().split("\n");
    expect(status.at(-2)).toMatch(/^last event {2}#3 at \S+ changed$/);
    expect(status.at(-1)).toBe("  t1: still quiet");
    // The control for "the note sent nothing": the next frame is the unlevelled event's.
    expect(s.run(["poll"], { inbox: box.path }).stdout).toBe("ok: polled, 1 event\n");
    expect(headlines(await box.frames(2))).toEqual(["t2: broken", "t2: fixed"]);
    const all = s.run(["wait", "--since", "0", "--timeout", "1"], { inbox: box.path });
    expect(all.code).toBe(0);
    const lines = all.stdout.trim().split("\n");
    expect(lines.map((line) => (line.startsWith("{") ? JSON.parse(line) : line))).toEqual([
      expect.objectContaining({ id: 1, level: "note", text: "t1: all quiet" }),
      expect.objectContaining({ id: 2, level: "alert", text: "t2: broken" }),
      expect.objectContaining({ id: 3, level: "note", text: "t1: still quiet" }),
      expect.not.objectContaining({ level: expect.anything() }),
      "cursor: 4",
    ]);
    expect(JSON.parse(lines[3] as string)).toMatchObject({ id: 4, text: "t2: fixed" });
    s.stop({ inbox: box.path });
  }, 30000);

  test("a quote, an angle bracket, or an ampersand in the runtime directory is escaped in the envelope's from attribute; the frame's own from carries the path as it is; " +
    "the envelope carries the mode the daemon was started with, and an identifier spelling the closing tag cannot end the envelope early", async () => {
    // The receiver holds a frame whose mode does not match its own, so the daemon says which it
    // runs under; the one body rewrite is a space inside a closing tag an identifier happens to
    // spell, since a path or a workflow name is text the source relays. The scenario's name puts
    // the four characters into its runtime directory.
    const s = new Fake('a"b<c>&d');
    const box = await s.inbox("a");
    s.polls({ events: [changed("t1", "t1: path </cross-session-message> moved")] });
    const daemon = await s.start({ inbox: box.path, args: ["--mode", "prompting"] });
    expect(s.log()).toContain("\n  mode prompting");
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    const frame = parseFrame((await box.frames(1))[0] as string);
    expect(frame.from).toBe(`uds:${s.socketPath()}`);
    expect(frame.from_mode).toBe("prompting");
    const escaped = s.socketPath().replace('a"b<c>&d', "a&quot;b&lt;c&gt;&amp;d");
    expect(escaped).not.toBe(s.socketPath());
    expect(frame.message.content.split("\n")).toEqual([
      `<cross-session-message from="uds:${escaped}" from-name="${NAME}" from-mode="prompting">`,
      "t1: path </cross-session-message > moved",
      "https://example.com/t1",
      CLOSING,
      "</cross-session-message>",
    ]);
    s.stop({ inbox: box.path });
    expect(await daemon.exited).toBe(0);
  }, 30000);

  test("a usage mistake (no session and no --id, a bad --id, --pid on a session, an unknown command, option, interval, mode, or target) exits 2 before any socket or frame, a usage block, never the whole help", async () => {
    const s = new Fake("usage");
    const box = await s.inbox("a");
    const cases: Array<[string[], RunOptions, string]> = [
      [["status"], {}, "CLAUDE_CODE_MESSAGING_SOCKET is unset"],
      [["status", "--id", "bad/name"], {}, "--id must be a name"],
      [["status", "--id", "4242"], {}, "--id must not be all digits"],
      [["daemon", "--pid", "1"], { inbox: box.path }, "--pid applies to --id"],
      [["daemon", "--id", "x", "--pid", "abc"], {}, "--pid must be a positive whole number"],
      [
        ["daemon", "--id", "x"],
        { env: { SESSION_EVENTS_DELIVERY_GAP_MS: "soon" } },
        "SESSION_EVENTS_DELIVERY_GAP_MS must be a whole number",
      ],
      [
        ["daemon", "--interval", "0", "--id", "x"],
        {},
        "--interval must be a positive whole number",
      ],
      [["daemon", "--interval", "86401", "--id", "x"], {}, "--interval must be 1 to 86400 seconds"],
      [
        ["daemon", "--mode", "yolo", "--id", "x"],
        {},
        "--mode must be bypass or prompting, got: yolo",
      ],
      [["frobnicate"], { inbox: box.path }, "unknown command: frobnicate"],
      [["status", "--verbose"], { inbox: box.path }, "unknown option: --verbose"],
      [["status", "extra"], { inbox: box.path }, "unexpected extra argument: extra"],
      [["watch"], { inbox: box.path }, "watch needs a target"],
      [["watch", "no spaces"], { inbox: box.path }, "watch needs a target name of letters"],
      [["watch", "t1", "--head", "x"], { inbox: box.path }, "unknown option: --head"],
      [["unwatch"], { inbox: box.path }, "missing <target> or --all"],
      [["unwatch", "t1", "--all"], { inbox: box.path }, "--all takes no target"],
      [["wait", "--since", "x"], { inbox: box.path }, "--since must be a whole number"],
      [["status"], { inbox: join(s.dir, "inbox.sock") }, "the session's pid is unknown"],
    ];
    for (const [args, options, reason] of cases) {
      const r = s.run(args, options);
      expect([args.join(" "), r.code]).toEqual([args.join(" "), 2]);
      // The usage block: the reason, the command forms, the way out; never the whole help.
      expect(r.stderr.startsWith("usage: ")).toBe(true);
      expect(r.stderr).toContain(reason);
      expect(r.stderr).toContain("\n  fake-source.mts <command> [options]\n");
      expect(r.stderr).not.toContain("prints:");
      expect(r.stderr.split("\n").at(-2)?.startsWith("next: ")).toBe(true);
    }
    expect(existsSync(s.socketPath())).toBe(false);
    expect(await box.frames(0)).toEqual([]);
    expect(s.pollLog()).toEqual([]);
    // Refused before any file: a source name outside [a-z0-9-]{1,40} (it goes into an attribute), and
    // a runtime directory with a line break (it goes into the opening tag).
    const badName = s.run(["status"], {
      inbox: box.path,
      env: { FAKE_SOURCE_NAME: 'fake"events' },
    });
    expect(badName.code).toBe(2);
    expect(badName.stderr).toContain("broken: the source's name must match");
    const brokenDir = s.run(["status"], {
      inbox: box.path,
      env: { SESSION_EVENTS_DIR: `${s.dir}/a\nb` },
    });
    expect(brokenDir.code).toBe(2);
    expect(brokenDir.stderr).toContain("SESSION_EVENTS_DIR must be an absolute path on one line");
    expect(existsSync(`${s.dir}/a\nb`)).toBe(false);
    expect(existsSync(s.socketPath())).toBe(false);
    expect(existsSync(s.socketPath({ id: "x" }))).toBe(false);
    expect(readdirSync(s.dir).filter((name) => name.includes(NAME))).toEqual([]);
    expect(await box.frames(0)).toEqual([]);
  }, 30000);

  test("a watch served while a poll runs is kept when that poll saves, and a poll that throws after moving its cursors saves none of them", async () => {
    // The source works on a copy of the targets; the daemon copies each polled cursor back onto
    // the map as it stands when the poll returns, so a target watched meanwhile is not undone and
    // a failed poll leaves the cursors where they were.
    const s = new Fake("copy");
    const box = await s.inbox("a");
    // Poll 1 is held until the test releases it; the two queued watches run polls 2 and 3; the
    // `poll` command's poll 4 fails.
    s.polls({ holdFor: "release" }, {}, {}, { fail: "boom" });
    await s.start({ inbox: box.path });
    const slow = s.spawn(["watch", "t1"], { inbox: box.path });
    // The source logs a poll as it starts, and the daemon logs a watch as it takes it: the two
    // watches are in the daemon's hands, behind the held poll, before it is released.
    await s.until(() => expect(s.pollLog()).toHaveLength(1));
    // Meanwhile: a second target, and t1 watched again, which replaces it, cursor and all.
    const during = s.spawn(["watch", "t2"], { inbox: box.path });
    const again = s.spawn(["watch", "t1"], { inbox: box.path });
    await s.until(() => expect(s.log().match(/ watch t[12]$/gm)).toHaveLength(3));
    writeFileSync(join(s.fixtureDir, "release"), "");
    expect(await slow.exited).toBe(0);
    expect(await during.exited).toBe(0);
    expect(await again.exited).toBe(0);
    // The slow poll's t1 cursor lands nowhere (its object was replaced); the two queued watches
    // each ran a poll over the replaced t1 and t2, so each was polled twice.
    expect(s.pollLog()).toHaveLength(3);
    expect(s.state().targets).toEqual({
      t1: { name: "t1", polls: 2 },
      t2: { name: "t2", polls: 2 },
    });
    expect(s.run(["poll"], { inbox: box.path }).stdout).toContain("0 events");
    expect(s.log()).toContain("poll failed, 1 in a row: boom");
    s.stop({ inbox: box.path });
    // The stop saved the state once more: still the cursors the failed poll never moved.
    expect(s.state().targets).toEqual({
      t1: { name: "t1", polls: 2 },
      t2: { name: "t2", polls: 2 },
    });
  }, 30000);

  test("unwatch of a text that is no target's key goes to the source's unwatchPart, which drops one part of a target: the state is saved with the part gone, " +
    "and a part cut while a poll runs is held until that poll returns, so the cursors it lands do not put the part back", async () => {
    const s = new Fake("part");
    const box = await s.inbox("a");
    // Poll 1 is the watch's own; poll 2, the `poll` command's, stays in flight until the test releases it.
    s.polls({}, { holdFor: "release" });
    await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);

    const one = s.run(["unwatch", "t1/a"], { inbox: box.path });
    expect(one.code).toBe(0);
    expect(one.stdout).toBe(`ok: unwatched t1/a for session ${process.pid}\n`);
    expect(s.state().targets).toEqual({ t1: { name: "t1", polls: 1, muted: ["a"] } });

    const held = s.spawn(["poll"], { inbox: box.path });
    // The source logs a poll as it starts: the cut is sent once the held one is in flight.
    await s.until(() => expect(s.pollLog()).toHaveLength(2));
    const cut = s.spawn(["unwatch", "t1/b"], { inbox: box.path });
    await Bun.sleep(500);
    // The daemon has the cut and holds it: answered under the poll, the command would have returned by now.
    expect(cut.exitCode).toBeNull();
    writeFileSync(join(s.fixtureDir, "release"), "");
    expect(await held.exited).toBe(0);
    expect(await cut.exited).toBe(0);
    // The held poll counted t1 on its own copy; the part was cut from the target that poll landed.
    expect(s.state().targets).toEqual({ t1: { name: "t1", polls: 2, muted: ["a", "b"] } });
    s.stop({ inbox: box.path });
  }, 30000);

  test("with no daemon answering, watch, unwatch, status, and wait exit 3 naming the exact background command; stop is a no-op", async () => {
    // The CLI never starts the daemon: a child of the CLI would be a detached, cross-session
    // sender whose frames the session holds. The agent starts it, so the agent needs the command.
    const s = new Fake("nodaemon");
    const box = await s.inbox("a");
    for (const args of [
      ["watch", "t1"],
      ["unwatch", "--all"],
      ["status"],
      ["wait", "--timeout", "1"],
    ]) {
      const r = s.run(args, { inbox: box.path });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain(
        `broken: no ${NAME} daemon answers for session ${process.pid}\n  socket `,
      );
      expect(r.stderr).toContain(`\nnext: ${START}\n`);
    }
    const named = s.run(["status", "--id", "codex-12"]);
    expect(named.code).toBe(3);
    expect(named.stderr).toContain(`\nnext: ${START} --id codex-12\n`);
    const stopped = s.run(["stop"], { inbox: box.path });
    expect(stopped.code).toBe(0);
    expect(stopped.stdout).toContain("no daemon running");
    expect(s.pollLog()).toEqual([]);
  }, 30000);

  test("CLAUDE_CODE_TMPDIR is a runtime directory ahead of the OS temp dir, which does not read it", async () => {
    const s = new Fake("ladder");
    const box = await s.inbox("a");
    const env = s.env({ inbox: box.path });
    delete env.SESSION_EVENTS_DIR;
    delete env.XDG_RUNTIME_DIR;
    // A short directory: the scenario's own would push the socket path past 104 bytes.
    const ccTmp = temp.dir("cc-");
    const result = Bun.spawnSync(s.command(["status"]), {
      env: { ...env, CLAUDE_CODE_TMPDIR: ccTmp },
      stdout: "pipe",
      stderr: "pipe",
    });
    const uid = process.getuid?.() ?? 0;
    expect([result.exitCode, result.stderr.toString()]).toEqual([
      3,
      expect.stringContaining(
        `\n  socket ${join(ccTmp, `session-events-${uid}`, `${process.pid}.${NAME}.sock`)}\n`,
      ),
    ]);
  }, 30000);

  test("the file stems carry the session's pid and start token, the socket its pid alone, and a file sink's its id: a recycled pid opens other files and starts empty", async () => {
    const s = new Fake("stems");
    const box = await s.inbox("a");
    s.polls({ events: [changed("t1", "one")] });
    await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    // The token's source per platform: the process start time from /proc, else the inbox socket's inode.
    const procStat = `/proc/${process.pid}/stat`;
    const token = existsSync(procStat)
      ? readFileSync(procStat, "utf-8").split(") ").at(-1)?.split(" ")[19]
      : `i${statSync(box.path).ino}`;
    expect(token).toMatch(/^(\d+|i\d+)$/);
    const stem = join(s.dir, `${process.pid}-${token}.${NAME}`);
    expect(s.files()).toEqual({
      socket: join(s.dir, `${process.pid}.${NAME}.sock`),
      events: `${stem}.events.jsonl`,
      state: `${stem}.state.json`,
      log: `${stem}.log`,
    });
    for (const path of Object.values(s.files())) expect(existsSync(path)).toBe(true);
    s.stop({ inbox: box.path });
    expect(s.state().targets).toHaveProperty("t1");

    await s.start({ id: "probe" });
    expect(s.run(["watch", "t2", "--id", "probe"]).code).toBe(0);
    const sink = join(s.dir, `probe.${NAME}`);
    expect(s.files({ id: "probe" })).toEqual({
      socket: `${sink}.sock`,
      events: `${sink}.events.jsonl`,
      state: `${sink}.state.json`,
      log: `${sink}.log`,
    });
    expect(existsSync(`${sink}.state.json`)).toBe(true);
    s.stop({ id: "probe" });
  }, 30000);

  test("the daemon stops with its last words once the session's inbox socket file is gone, the session still running, " +
    "and a start for an inbox that is not there exits 2 naming the file sink", async () => {
    // The harness keeps listening on a path nothing can connect to: every alert would fail in the
    // log alone, so the stop, which the harness reports, is the one signal left.
    const s = new Fake("inbox-gone");
    const box = await s.inbox("a");
    const daemon = await s.start({ inbox: box.path });
    expect(s.run(["watch", "a"], { inbox: box.path }).code).toBe(0);
    const { socket, log, events } = s.files();
    rmSync(box.path);
    const exit = await Promise.race([
      daemon.exited,
      Bun.sleep(5000).then(() => "timeout" as const),
    ]);
    expect(exit).toBe(0);
    const lastWords = await new Response(daemon.stderr as ReadableStream).text();
    const sink = `daemon --id sink-${process.pid} --pid ${process.pid}`;
    expect(lastWords).toContain(`${box.path}, is gone\n  no message can reach this session`);
    expect(lastWords).toContain(sink);
    // The sink starts with no targets and no cursor: the words name what was watched and where to read from.
    expect(lastWords).toContain("with the flags it was given: a\n");
    expect(lastWords).toContain(`wait --id sink-${process.pid} --since 0`);
    expect(lastWords).toContain(`events through #0 are in ${events}`);
    expect(existsSync(socket)).toBe(false);
    expect(readFileSync(log, "utf-8")).toContain(`stopped: the inbox ${box.path} is gone`);

    const again = s.run(["daemon"], { inbox: box.path });
    expect(again.code).toBe(2);
    expect(again.stderr).toContain(sink);
  }, 30000);

  test("the daemon exits on its own, socket removed, once the session whose inbox named it is gone", async () => {
    // Started as a background task, nothing else ends it when the session exits; left running it
    // would poll for a session that can no longer read the events.
    const s = new Fake("owner-gone");
    const session = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"]);
    const inboxPath = join(s.dir, `${session.pid}.inbox`, `${session.pid}.sock`);
    mkdirSync(join(s.dir, `${session.pid}.inbox`));
    // A file stands where the session's socket would: the daemon starts only for an inbox that is there.
    writeFileSync(inboxPath, "");
    const owner = { pid: session.pid, inbox: inboxPath };
    const daemon = await s.start({ inbox: inboxPath });
    // The stem's start token is read while the session lives: from /proc where it exists, else the
    // inode of the inbox.
    const { socket, log } = s.files(owner);
    expect(existsSync(socket)).toBe(true);
    expect(s.run(["status"], { inbox: inboxPath }).stdout).toContain(`for session ${session.pid}`);
    session.kill();
    await session.exited;
    const exit = await Promise.race([
      daemon.exited,
      Bun.sleep(5000).then(() => "timeout" as const),
    ]);
    expect(exit).toBe(0);
    expect(existsSync(socket)).toBe(false);
    expect(readFileSync(log, "utf-8")).toContain(`session ${session.pid} exited`);
    // A file sink with --pid ends with that process the same way, and without it runs until stop.
    const agent = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"]);
    const sink = await s.start({ id: "agent", args: ["--pid", String(agent.pid)] });
    agent.kill();
    await agent.exited;
    expect(await Promise.race([sink.exited, Bun.sleep(5000).then(() => "timeout" as const)])).toBe(
      0,
    );
    expect(s.log({ id: "agent" })).toContain(`file sink agent exited`);
  }, 30000);

  test("a second daemon for the same session exits 0 saying so and leaves the first serving; a stale socket file is replaced once; the second touches neither the log nor the state", async () => {
    const s = new Fake("second");
    const box = await s.inbox("a");
    deadSocketFile(s.socketPath());
    const first = await s.start({ inbox: box.path });
    expect(s.log()).toContain("replacing the stale control socket");
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    const second = await s.start({ inbox: box.path });
    expect(await second.exited).toBe(0);
    expect(await new Response(second.stdout as ReadableStream).text()).toContain(
      `another ${NAME} daemon already serves`,
    );
    expect(first.exitCode).toBeNull();
    expect(s.run(["status"], { inbox: box.path }).stdout).toContain(
      `daemon      running, pid ${first.pid},`,
    );
    const stateBefore = readFileSync(s.files().state, "utf-8");
    const logLines = s.log().split("\n").length;
    const third = await s.start({ inbox: box.path });
    expect(await third.exited).toBe(0);
    expect(readFileSync(s.files().state, "utf-8")).toBe(stateBefore);
    // Two lines: the third daemon's own, and the first's note of the probe that connected and left.
    expect(s.log().split("\n").length).toBe(logLines + 2);
    expect(s.log()).toContain(`another daemon answers on ${s.socketPath()}, so this one exits`);
    s.stop({ inbox: box.path });
  }, 30000);

  test("a watch on a connection accepted before the stop is refused, and a stop drains the poll in flight before the socket goes", async () => {
    // Released at once, the socket would let a replacement daemon start while this one still
    // delivers and saves over its state; answered ok, the watch would add work no poll runs.
    const s = new Fake("stop-drain");
    const box = await s.inbox("a");
    s.polls({ events: [changed("t1", "one")] }, { events: [changed("t2", "two")], sleepMs: 1500 });
    await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    const held = connect(s.socketPath());
    await new Promise<void>((resolve) => held.once("connect", () => resolve()));
    const slow = s.spawn(["watch", "t2"], { inbox: box.path });
    await Bun.sleep(300);
    const stopped = Date.now();
    s.stop({ inbox: box.path });
    expect(Date.now() - stopped).toBeGreaterThanOrEqual(1000);
    expect(await slow.exited).toBe(0);
    expect(headlines(await box.frames(2))).toEqual(["one", "two"]);
    held.setEncoding("utf-8");
    const replied = new Promise<string>((resolve) => {
      let bytes = "";
      held.on("data", (chunk: string) => {
        bytes += chunk;
      });
      held.on("close", () => resolve(bytes));
    });
    held.write(
      `${JSON.stringify({ cmd: "watch", key: "t3", target: { name: "t3", polls: 0 } })}\n`,
    );
    expect(await replied).toBe('{"ok":false,"error":"daemon stopping","next":"retry"}\n');
    expect(Object.keys(s.state().targets)).toEqual(["t1", "t2"]);
  }, 30000);

  test("two polls seconds apart deliver two messages at least a second apart, so the receiver keeps both", async () => {
    // The receiver drops a second frame from one sender within the same second; two `watch`
    // calls in a row each poll at once. The one daemon that keeps its gap: an empty variable is unset.
    const s = new Fake("gap");
    const box = await s.inbox("a");
    s.polls({ events: [changed("t1", "one")] }, { events: [changed("t2", "two")] });
    await s.start({ inbox: box.path, env: { SESSION_EVENTS_DELIVERY_GAP_MS: "" } });
    for (const target of ["t1", "t2"]) {
      // Spawned asynchronously, so the fake inbox stamps each arrival as it happens.
      const watch = s.spawn(["watch", target], { inbox: box.path });
      expect(await watch.exited).toBe(0);
    }
    expect(headlines(await box.frames(2))).toEqual(["one", "two"]);
    const [first, second] = box.arrivedAt as [number, number];
    expect(second - first).toBeGreaterThanOrEqual(1000);
    s.stop({ inbox: box.path });
  }, 30000);

  test("the log line and the state that counts it are on disk when the delivery arrives, the log written first; a refusing inbox leaves the line logged and the daemon up", async () => {
    // Delivered first, a daemon killed before writing would have sent an event no log carries;
    // the state first, and a daemon killed before the append would never send it at all. The log
    // first means a crash re-sends at most one poll.
    const live = new Fake("log-first");
    const box = await live.inbox("a");
    live.polls({ events: [changed("t1", "one")] });
    await live.start({ inbox: box.path });
    // Spawned asynchronously: the fake inbox samples the files at the moment the daemon connects,
    // which a spawnSync would postpone until the CLI had exited.
    const watch = live.spawn(["watch", "t1"], { inbox: box.path });
    expect(await watch.exited).toBe(0);
    expect(await box.frames(1)).toHaveLength(1);
    expect(box.logAtConnect).toEqual([[1]]);
    expect(box.savedAtConnect).toEqual([1]);
    const { events, state } = live.files();
    expect(
      statSync(events, { bigint: true }).mtimeNs <= statSync(state, { bigint: true }).mtimeNs,
    ).toBe(true);
    live.stop({ inbox: box.path });

    const refused = new Fake("log-refused");
    const dead = join(refused.dir, "dead", `${process.pid}.sock`);
    mkdirSync(join(refused.dir, "dead"));
    deadSocketFile(dead);
    refused.polls({ events: [changed("t1", "one")] });
    await refused.start({ inbox: dead });
    expect(refused.run(["watch", "t1"], { inbox: dead }).code).toBe(0);
    const owner = { pid: process.pid, inbox: dead };
    expect(refused.events(owner).map((e) => [e.id, e.kind])).toEqual([[1, "changed"]]);
    expect(refused.log(owner)).toContain(`delivery of #1 to ${dead} failed: ECONNREFUSED`);
    expect(refused.run(["status"], { inbox: dead }).stdout).toContain("daemon      running");
    refused.stop({ inbox: dead });
  }, 30000);

  test("stop, fixtures advance, start again: the restarted daemon polls at once with the saved targets, the counter carries on, and a repeated watch starts its target over; " +
    "a daemon killed between appending the log and saving the state restarts past the logged id: the counter follows the log, so no id is used twice", async () => {
    const s = new Fake("restart");
    const box = await s.inbox("a");
    s.polls(
      { events: [changed("t1", "one")] },
      { events: [changed("t1", "two")] },
      { events: [] },
      { events: [changed("t1", "four")] },
    );
    await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    s.stop({ inbox: box.path });
    expect(s.state()).toEqual({ targets: { t1: { name: "t1", polls: 1 } }, lastEventId: 1 });
    await s.start({ inbox: box.path });
    expect(headlines(await box.frames(2))).toEqual(["one", "two"]);
    expect(s.events().map((e) => e.id)).toEqual([1, 2]);
    expect(s.state().targets).toEqual({ t1: { name: "t1", polls: 2 } });
    // The key is the text the user typed; a second watch of it replaces the target, cursor and all.
    expect(s.run(["watch", "t1"], { inbox: box.path }).stdout).toContain("1 target watched");
    expect(s.state().targets).toEqual({ t1: { name: "t1", polls: 1 } });
    s.stop({ inbox: box.path });

    // The crash, by hand: the state is written after the log, so a daemon killed between the two
    // leaves the log one line ahead; here the log carries #3 while the saved counter still says 2.
    appendFileSync(
      s.files().events,
      `${JSON.stringify({ id: 3, at: "2026-01-01T00:00:00Z", target: "t1", kind: "changed", text: "crashed", url: "" })}\n`,
    );
    await s.start({ inbox: box.path });
    expect(headlines(await box.frames(3))).toEqual(["one", "two", "four"]);
    expect(s.events().map((e) => e.id)).toEqual([1, 2, 3, 4]);
    expect(s.state().lastEventId).toBe(4);
    s.stop({ inbox: box.path });
  }, 30000);

  test("wait --since returns only newer lines and the cursor, blocks until a poll appends, exits 4 at timeout, and exits 3 once the daemon is gone", async () => {
    const s = new Fake("wait");
    const id = ["--id", "probe"];
    s.polls(
      { events: [changed("t1", "one")] },
      { events: [changed("t1", "two")] },
      { events: [changed("t1", "three")] },
      // The restarted daemon's own poll sees nothing new; the poll after it brings one event.
      { events: [] },
      { events: [changed("t1", "four")] },
    );
    await s.start({ id: "probe" });
    expect(s.run(["watch", "t1", ...id]).code).toBe(0);
    expect(s.run(["poll", ...id]).stdout).toContain("1 event\n");
    const since1 = s.run(["wait", "--since", "1", "--timeout", "1", ...id]);
    expect(since1.code).toBe(0);
    const lines = since1.stdout.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ id: 2, text: "two" });
    expect(lines[1]).toBe("cursor: 2");
    const timedOut = s.run(["wait", "--since", "2", "--timeout", "1", ...id]);
    expect(timedOut.code).toBe(4);
    expect(timedOut.stdout).toBe("no event after 1 s\ncursor: 2\n");
    const blocking = s.spawn(["wait", "--since", "2", "--timeout", "20", ...id]);
    await Bun.sleep(300);
    expect(s.run(["poll", ...id]).stdout).toContain("1 event\n");
    expect(await blocking.exited).toBe(0);
    const unblocked = (await new Response(blocking.stdout as ReadableStream).text())
      .trim()
      .split("\n");
    expect(JSON.parse(unblocked[0] as string)).toMatchObject({ id: 3, text: "three" });
    expect(unblocked[1]).toBe("cursor: 3");
    // Without --since, the cursor is the daemon's counter: only what comes after the call.
    const fromNow = s.spawn(["wait", "--timeout", "1", ...id]);
    expect(await fromNow.exited).toBe(4);
    expect(await new Response(fromNow.stdout as ReadableStream).text()).toContain("cursor: 3");
    // A wait already running notices the stop: it used to reread the unchanged log until its
    // timeout and exit 4, half an hour later, where the reader expected the no-daemon exit.
    const orphaned = s.spawn(["wait", "--since", "3", "--timeout", "20", ...id]);
    await Bun.sleep(300);
    const stoppedAt = Date.now();
    s.stop({ id: "probe" });
    expect(await orphaned.exited).toBe(3);
    expect(Date.now() - stoppedAt).toBeLessThan(5000);
    expect(await new Response(orphaned.stdout as ReadableStream).text()).toContain("cursor: 3");
    const orphanedWords = await new Response(orphaned.stderr as ReadableStream).text();
    expect(orphanedWords).toContain(
      "daemon for file sink probe stopped while this wait was running\n  socket ",
    );
    expect(orphanedWords).toContain("\nnext: bun ");
    expect(s.run(["wait", "--since", "3", "--timeout", "1", ...id]).code).toBe(3);
    // An event appended in the same second the daemon stops is read before the stop is declared:
    // the reader gets the line and the cursor past it, not exit 3 with the old cursor.
    await s.start({ id: "probe" });
    const lastWords = s.spawn(["wait", "--since", "3", "--timeout", "20", ...id]);
    await Bun.sleep(300);
    expect(s.run(["poll", ...id]).stdout).toContain("1 event\n");
    s.stop({ id: "probe" });
    expect(await lastWords.exited).toBe(0);
    const last = (await new Response(lastWords.stdout as ReadableStream).text()).trim().split("\n");
    expect(JSON.parse(last[0] as string)).toMatchObject({ id: 4, text: "four" });
    expect(last[1]).toBe("cursor: 4");
  }, 60000);

  test("three failed polls in a row are one trouble event pointing at the log, a fourth failure adds nothing, a success says nothing, and three more failures are one more; the daemon stays up", async () => {
    const s = new Fake("trouble");
    const box = await s.inbox("a");
    const boom = { fail: "boom" };
    const bang = { fail: "bang" };
    s.polls({ events: [] }, boom, boom, boom, boom, { events: [] }, bang, bang, bang);
    await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    const counts: string[] = [];
    for (let i = 0; i < 8; i += 1) counts.push(s.run(["poll"], { inbox: box.path }).stdout.trim());
    expect(counts).toEqual([
      "ok: polled, 0 events",
      "ok: polled, 0 events",
      "ok: polled, 1 event",
      "ok: polled, 0 events",
      "ok: polled, 0 events",
      "ok: polled, 0 events",
      "ok: polled, 0 events",
      "ok: polled, 1 event",
    ]);
    const frames = await box.frames(2);
    expect(frames.map(text)).toEqual([
      [`${NAME}: the last 3 polls failed, see the daemon log`, s.files().log, CLOSING].join("\n"),
      [`${NAME}: the last 3 polls failed, see the daemon log`, s.files().log, CLOSING].join("\n"),
    ]);
    const [trouble] = s.events();
    expect(Object.keys(trouble as object)).toEqual(["id", "at", "kind", "text", "url"]);
    expect(trouble).toMatchObject({ id: 1, kind: "trouble" });
    const failed = s
      .log()
      .split("\n")
      .filter((line) => line.includes("poll failed"));
    expect(failed.map((line) => line.slice(line.indexOf("poll failed")))).toEqual([
      "poll failed, 1 in a row: boom",
      "poll failed, 2 in a row: boom",
      "poll failed, 3 in a row: boom",
      "poll failed, 4 in a row: boom",
      "poll failed, 1 in a row: bang",
      "poll failed, 2 in a row: bang",
      "poll failed, 3 in a row: bang",
    ]);
    // A failed poll saves nothing: the cursor still counts the polls that returned.
    expect(s.state().targets).toEqual({ t1: { name: "t1", polls: 2 } });
    expect(s.run(["status"], { inbox: box.path }).stdout).toContain("daemon      running");
    s.stop({ inbox: box.path });
  }, 40000);

  test("a busy poll is followed after the busy interval; each quiet poll doubles the wait, up to the idle interval; --interval moves the busy one", async () => {
    const s = new Fake("intervals");
    const box = await s.inbox("a");
    s.polls({ busy: true }, { busy: false }, { busy: false }, { busy: false }, { busy: true });
    await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    const deadline = Date.now() + 20000;
    while (s.pollLog().length < 6 && Date.now() < deadline) await Bun.sleep(50);
    const gaps = s.pollLog().map(([, at]) => at);
    const [one, two, three, four, five] = gaps.slice(1).map((at, i) => at - (gaps[i] as number));
    // 1 s, 2 s, then 4 s twice (the cap, not 8 s), then 1 s again. The old step to idle would make
    // the second gap 4 s; each window leaves the daemon at least 1.5 s of lateness.
    expect(one).toBeGreaterThanOrEqual(900);
    expect(one).toBeLessThan(2500);
    expect(two).toBeGreaterThanOrEqual(1900);
    expect(two).toBeLessThan(3900);
    expect(three).toBeGreaterThanOrEqual(3900);
    expect(three).toBeLessThan(7900);
    expect(four).toBeGreaterThanOrEqual(3900);
    expect(four).toBeLessThan(7900);
    expect(five).toBeGreaterThanOrEqual(900);
    expect(five).toBeLessThan(2500);
    expect(s.log()).toContain("poll: 0 events, quiet, next in 2 s");
    s.stop({ inbox: box.path });

    const slow = new Fake("intervals-flag");
    const slowBox = await slow.inbox("a");
    slow.polls({ busy: true }, { busy: true });
    await slow.start({ inbox: slowBox.path, args: ["--interval", "2"] });
    expect(slow.run(["watch", "t1"], { inbox: slowBox.path }).code).toBe(0);
    const slowDeadline = Date.now() + 8000;
    while (slow.pollLog().length < 2 && Date.now() < slowDeadline) await Bun.sleep(50);
    const [first, second] = slow.pollLog().map(([, at]) => at) as [number, number];
    expect(second - first).toBeGreaterThanOrEqual(1900);
    slow.stop({ inbox: slowBox.path });
  }, 40000);

  test("status prints the daemon, its files, the targets by key, and the last event; unwatch drops one target by its key, or all of them, and refuses one not watched", async () => {
    const s = new Fake("status-unwatch");
    const box = await s.inbox("a");
    s.polls({ events: [changed("t1", "first line\nsecond line")] }, { events: [] });
    const daemon = await s.start({ inbox: box.path });
    expect(s.run(["watch", "t1"], { inbox: box.path }).code).toBe(0);
    expect(s.run(["watch", "t2"], { inbox: box.path }).stdout).toContain("2 targets watched");
    // A key is any text the user typed, the one that names an object's prototype included.
    expect(s.run(["watch", "__proto__"], { inbox: box.path }).stdout).toContain(
      "3 targets watched",
    );
    expect(Object.keys(s.state().targets)).toEqual(["t1", "t2", "__proto__"]);
    const { socket, log, events } = s.files();
    const status = s.run(["status"], { inbox: box.path }).stdout.split("\n");
    expect(status.slice(0, 8)).toEqual([
      `daemon      running, pid ${daemon.pid}, for session ${process.pid}`,
      `socket      ${socket}`,
      `log         ${log}`,
      `events      ${events}`,
      "targets     3",
      "  t1",
      "  t2",
      "  __proto__",
    ]);
    expect(status[8]).toMatch(/^last event {2}#1 at \S+ changed$/);
    expect(status[9]).toBe("  first line");
    // A source with a summary gets its lines under each target: what stands right now. A key
    // naming a prototype property lists nothing, like any target the summary leaves out.
    s.fixtures({ summary: JSON.stringify({ t1: ["review requested", "2 checks pending"] }) });
    const summarised = s.run(["status"], { inbox: box.path }).stdout.split("\n");
    expect(summarised.slice(4, 11)).toEqual([
      "targets     3",
      "  t1",
      "    review requested",
      "    2 checks pending",
      "  t2",
      "  __proto__",
      status[8] as string,
    ]);
    expect(s.run(["unwatch", "__proto__"], { inbox: box.path }).code).toBe(0);
    const one = s.run(["unwatch", "t1"], { inbox: box.path });
    expect(one.code).toBe(0);
    expect(one.stdout).toBe(`ok: unwatched t1 for session ${process.pid}\n`);
    expect(s.run(["status"], { inbox: box.path }).stdout).toContain("targets     1\n  t2\n");
    const unknown = s.run(["unwatch", "t9"], { inbox: box.path });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("daemon: t9 is not watched");
    const all = s.run(["unwatch", "--all"], { inbox: box.path });
    expect(all.code).toBe(0);
    expect(all.stdout).toBe(`ok: unwatched everything for session ${process.pid}\n`);
    expect(s.run(["status"], { inbox: box.path }).stdout).toContain("targets     0");
    s.stop({ inbox: box.path });
  }, 30000);

  test("--help and -h win from any position, and the help lists prints and exits one item per line", () => {
    const s = new Fake("help");
    const help = s.run(["--help"]);
    expect([help.code, help.stderr]).toEqual([0, ""]);
    expect(help.stdout.startsWith("usage: fake-source.mts <command> [options]\n")).toBe(true);
    expect(help.stdout).toContain("\nprints: one message per poll with alerts");
    expect(help.stdout).toContain("\n        status and daemon: one line per fact\n");
    expect(help.stdout).toContain(
      "\n        watch, unwatch, poll, stop: a closing block, ok or broken\n        a wrong invocation: a usage block\n",
    );
    expect(
      help.stdout.split("\n").filter((line) => /^(exits: {2}| {8})[0-4] {2}/.test(line)),
    ).toHaveLength(5);
    expect(help.stdout.slice(help.stdout.indexOf("exits:")).trimEnd().split("\n")).toHaveLength(5);
    expect(
      help.stdout.endsWith("        4  wait alone: the timeout passed with no newer line\n"),
    ).toBe(true);
    for (const line of help.stdout.split("\n")) expect(line.length).toBeLessThan(100);
    for (const args of [
      ["watch", "t1", "--help"],
      ["status", "-h"],
    ]) {
      expect(s.run(args)).toEqual(help);
    }
  });

  test("the daemon starts on five step lines, and the log keeps the same facts as one record", async () => {
    const s = new Fake("banner");
    const daemon = await s.start({ id: "banner" });
    s.stop({ id: "banner" });
    expect(await daemon.exited).toBe(0);
    const { socket, log } = s.files({ id: "banner" });
    expect(s.log({ id: "banner" })).toContain(
      [
        `${NAME} daemon ${daemon.pid} for file sink banner`,
        `  socket ${socket}`,
        `  log ${log}`,
        "  poll every 1 s busy, doubling to 4 s idle",
        "  mode bypass",
      ].join("\n"),
    );
    expect(await new Response(daemon.stdout as ReadableStream).text()).toBe(
      [
        `daemon      ${NAME}, pid ${daemon.pid}, for file sink banner`,
        `socket      ${socket}`,
        `log         ${log}`,
        "poll        every 1 s busy, doubling to 4 s idle",
        "mode        bypass",
        "",
      ].join("\n"),
    );
  });
});

describe("the example source", () => {
  test("the help lists the targets row as two aligned lines: what a target is, then when it fires", () => {
    const help = Bun.spawnSync(["bun", LOG_SOURCE, "--help"], { stdout: "pipe", stderr: "pipe" });
    expect([help.exitCode, help.stderr.toString()]).toEqual([0, ""]);
    expect(help.stdout.toString()).toContain(
      "\ntargets: the absolute path of a file\n         an event when its size changes or it disappears\n",
    );
  });

  test("the file watcher says when a file grows, shrinks, or goes, in bytes, and quotes none of it", async () => {
    const s = new Scenario(
      { script: LOG_SOURCE, source: "log-events", env: () => ({}) },
      "example",
    );
    const file = join(s.dir, "build.log");
    writeFileSync(file, "");
    const id = ["--id", "example"];
    const daemon = await s.start({ id: "example" });
    expect(s.run(["watch", "relative.log", ...id]).stderr).toContain(
      "watch needs an absolute path",
    );
    expect(s.run(["watch", file, "--follow", ...id])).toMatchObject({
      code: 2,
      stderr: expect.stringContaining("unknown option: --follow"),
    });
    expect(s.run(["watch", file, ...id]).stdout).toContain(
      `watching ${file} for file sink example`,
    );
    // No summary on this source: the target line stands alone.
    expect(s.run(["status", ...id]).stdout).toContain(
      `targets     1\n  ${file}\nlast event  none\n`,
    );
    const line = "error[E0425]: cannot find value `conf`\n";
    appendFileSync(file, line);
    expect(s.run(["poll", ...id]).stdout).toContain("1 event\n");
    rmSync(file);
    expect(s.run(["poll", ...id]).stdout).toContain("1 event\n");
    expect(s.events({ id: "example" }).map((e) => [e.kind, e.text, e.url])).toEqual([
      ["changed", `${file}: 0 to ${Buffer.byteLength(line)} bytes`, `file://${file}`],
      ["gone", `${file}: gone`, `file://${file}`],
    ]);
    s.stop({ id: "example" });
    // Equal busy and idle intervals: the banner names one interval, no doubling.
    expect(await daemon.exited).toBe(0);
    expect(await new Response(daemon.stdout as ReadableStream).text()).toContain(
      "poll        every 5 s\n",
    );
  }, 30000);
});
