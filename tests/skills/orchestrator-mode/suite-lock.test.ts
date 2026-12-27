import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// Contract tests for the suite lock. Each case drives the real script as a child against a
// throwaway fleet directory, pinning the whole transcript and the exit matrix: 0 acquired,
// released, or read; 1 refused; 2 usage. Liveness is the holder pid's, so a lock held by a
// process that has exited is taken over, and one held by a live process is refused.

const temp = tempDirs();
const SCRIPT = join(ROOT, "skills", "orchestrator-mode", "scripts", "suite-lock.mts");
const SYNOPSIS = [
  "  suite-lock.mts acquire <name> --dir <fleet-dir> --owner <who> [--pid <pid>]",
  "  suite-lock.mts release <name> --dir <fleet-dir> --owner <who> [--token <token>]",
  "  suite-lock.mts status --dir <fleet-dir>",
];

interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const scrub = (fleet: string, text: string): string =>
  text
    .replaceAll(fleet, "<fleet>")
    .replace(/token [0-9a-f]{12}$/gm, "token <token>")
    .trimEnd();

function run(fleet: string, ...args: string[]): Outcome {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
  return {
    code: result.exitCode,
    stdout: scrub(fleet, result.stdout.toString()),
    stderr: scrub(fleet, result.stderr.toString()),
  };
}

/**
 * A run that pauses at `point`, before a record's read or before its rename, until the test says go.
 * The run notes the point it reached in a directory of its own, and the other point is let through.
 */
function runPaused(
  fleet: string,
  point: "read" | "rename",
  ...args: string[]
): { paused: Promise<void>; go: () => void; outcome: Promise<Outcome> } {
  const dir = temp.dir("suite-lock-pause-");
  writeFileSync(join(dir, `${point === "read" ? "rename" : "read"}.go`), "");
  const child = Bun.spawn(["bun", SCRIPT, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, SUITE_LOCK_PAUSE_DIR: dir },
  });
  const paused = (async () => {
    for (let polls = 0; polls < 1000; polls += 1) {
      try {
        statSync(join(dir, `${point}.paused`));
        return;
      } catch {
        await Bun.sleep(10);
      }
    }
    throw new Error(`the run never reached its ${point} pause`);
  })();
  const outcome = Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]).then(([code, stdout, stderr]) => ({
    code,
    stdout: scrub(fleet, stdout),
    stderr: scrub(fleet, stderr),
  }));
  return { paused, go: () => writeFileSync(join(dir, `${point}.go`), ""), outcome };
}

/** The token of the record standing at a lock, as acquire printed it. */
function tokenAt(fleet: string, name: string): string {
  return JSON.parse(readFileSync(join(fleet, "locks", name, "holder.json"), "utf8")).token;
}

const lines = (...text: string[]): string => text.join("\n");
const held = (name: string, owner: string, pid: number, command: string, state: string): string =>
  `lock      ${name} held by ${owner} for less than a minute, pid ${pid} ${command} is ${state}`;
const acquired = (name: string, owner: string, pid: number, command: string): string =>
  `ok: ${name} acquired by ${owner}, pid ${pid} ${command} holds it, token <token>`;
const usage = (fact: string, next = "rerun with --help"): Outcome => ({
  code: 2,
  stdout: "",
  stderr: lines(`usage: ${fact}`, ...SYNOPSIS, `next: ${next}`),
});

/** A process that has exited, so its pid names no live process (reuse within a test is negligible). */
async function deadPid(): Promise<number> {
  const child = Bun.spawn(["true"], { stdout: "ignore", stderr: "ignore" });
  await child.exited;
  return child.pid;
}

/** A process alive until `stop` is called, so a lock pinned to it is live, then dead. */
function liveChild(): { pid: number; stop: () => Promise<void> } {
  const child = Bun.spawn(["sleep", "300"], { stdout: "ignore", stderr: "ignore" });
  return {
    pid: child.pid,
    stop: async () => {
      child.kill("SIGKILL");
      await child.exited;
    },
  };
}

// The suite's own process is the live holder of record: `ps` names it bun.
const ME = process.pid;

describe("suite-lock.mts", () => {
  test("acquire takes a free lock, a second owner is refused while the holder's pid is live, the owner itself is told the way out, and the holder's release frees it", () => {
    const fleet = temp.dir("suite-lock-");
    const first = run(
      fleet,
      "acquire",
      "worker-tests",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(ME),
    );
    const refused = run(
      fleet,
      "acquire",
      "worker-tests",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--pid",
      String(ME),
    );
    const own = run(
      fleet,
      "acquire",
      "worker-tests",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(ME),
    );
    const released = run(fleet, "release", "worker-tests", "--dir", fleet, "--owner", "builder-a");
    const second = run(
      fleet,
      "acquire",
      "worker-tests",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--pid",
      String(ME),
    );
    expect({ first, refused, own, released, second }).toEqual({
      first: {
        code: 0,
        stdout: lines(
          "lock      worker-tests is free",
          acquired("worker-tests", "builder-a", ME, "bun"),
        ),
        stderr: "",
      },
      refused: {
        code: 1,
        stdout: held("worker-tests", "builder-a", ME, "bun", "live"),
        stderr: lines("refused: worker-tests is held by builder-a", "next: wait, then rerun"),
      },
      own: {
        code: 1,
        stdout: held("worker-tests", "builder-a", ME, "bun", "live"),
        stderr: lines(
          "refused: worker-tests is held by builder-a already",
          "next: release it with its token once its suite stopped, then rerun",
        ),
      },
      released: {
        code: 0,
        stdout: lines(
          held("worker-tests", "builder-a", ME, "bun", "live"),
          "ok: worker-tests released by builder-a",
        ),
        stderr: "",
      },
      second: {
        code: 0,
        stdout: lines(
          "lock      worker-tests is free",
          acquired("worker-tests", "builder-b", ME, "bun"),
        ),
        stderr: "",
      },
    });
  });

  test("a lock whose holder's pid is dead is taken over, the take-over is said, and the record names the new holder", async () => {
    const fleet = temp.dir("suite-lock-");
    const holder = liveChild();
    const first = run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(holder.pid),
    );
    await holder.stop();
    const stale = run(fleet, "status", "--dir", fleet);
    const taken = run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--pid",
      String(ME),
    );
    const record = JSON.parse(readFileSync(join(fleet, "locks", "e2e", "holder.json"), "utf8"));
    expect({ first, stale, taken, record: { owner: record.owner, pid: record.pid } }).toEqual({
      first: {
        code: 0,
        stdout: lines("lock      e2e is free", acquired("e2e", "builder-a", holder.pid, "sleep")),
        stderr: "",
      },
      stale: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-a", holder.pid, "sleep", "dead"),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
      taken: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-a", holder.pid, "sleep", "dead"),
          "lock      e2e taken over from builder-a",
          acquired("e2e", "builder-b", ME, "bun"),
        ),
        stderr: "",
      },
      record: { owner: "builder-b", pid: ME },
    });
  });

  test("a taker that read the dead record before another took over cannot move the new holder aside", async () => {
    // Taker B reads the dead record and pauses before its rename; C takes over meanwhile. B's rename
    // targets the dead record's tombstone, which C's take-over created, so it fails and B reads C.
    const fleet = temp.dir("suite-lock-");
    const holder = liveChild();
    run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(holder.pid),
    );
    await holder.stop();
    const late = runPaused(
      fleet,
      "rename",
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--pid",
      String(ME),
    );
    await late.paused;
    const quick = run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-c",
      "--pid",
      String(ME),
    );
    late.go();
    const lateOutcome = await late.outcome;
    const record = JSON.parse(readFileSync(join(fleet, "locks", "e2e", "holder.json"), "utf8"));
    expect({ quick, late: lateOutcome, owner: record.owner }).toEqual({
      quick: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-a", holder.pid, "sleep", "dead"),
          "lock      e2e taken over from builder-a",
          acquired("e2e", "builder-c", ME, "bun"),
        ),
        stderr: "",
      },
      late: {
        code: 1,
        stdout: lines(
          held("e2e", "builder-a", holder.pid, "sleep", "dead"),
          held("e2e", "builder-c", ME, "bun", "live"),
        ),
        stderr: lines("refused: e2e is held by builder-c", "next: wait, then rerun"),
      },
      owner: "builder-c",
    });
  });
  test("a release that read its record before a take-over and a re-acquire by the same owner leaves the new lock alone", async () => {
    // A's release pauses after reading A's dead record; B takes over and releases, and A acquires
    // again. The paused release's rename fails against the old record's tombstone, and A's new
    // record, the same owner's, stays where it is: the release reports the old record gone.
    const fleet = temp.dir("suite-lock-");
    const holder = liveChild();
    run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(holder.pid),
    );
    await holder.stop();
    const late = runPaused(
      fleet,
      "rename",
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
    );
    await late.paused;
    run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-b", "--pid", String(ME));
    run(fleet, "release", "e2e", "--dir", fleet, "--owner", "builder-b");
    const again = run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(ME),
    );
    late.go();
    const lateOutcome = await late.outcome;
    const after = run(fleet, "status", "--dir", fleet);
    expect({ again, late: lateOutcome, after }).toEqual({
      again: {
        code: 0,
        stdout: lines("lock      e2e is free", acquired("e2e", "builder-a", ME, "bun")),
        stderr: "",
      },
      late: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-a", holder.pid, "sleep", "dead"),
          held("e2e", "builder-a", ME, "bun", "live"),
          "ok: e2e was released already",
        ),
        stderr: "",
      },
      after: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-a", ME, "bun", "live"),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
    });
  });
  test("a release names an acquisition by its token: an earlier one is gone whoever holds now, a mistyped one is refused, the current one frees it", () => {
    // The owner name is the builder's for the whole session, so the token acquire printed is what
    // tells one acquisition from the next, and a tombstone is what says an acquisition is gone.
    const fleet = temp.dir("suite-lock-");
    run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-a", "--pid", String(ME));
    const first = tokenAt(fleet, "e2e");
    run(fleet, "release", "e2e", "--dir", fleet, "--owner", "builder-a");
    run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-a", "--pid", String(ME));
    const late = run(
      fleet,
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--token",
      first,
    );
    const mistyped = run(
      fleet,
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--token",
      "0d0d0d0d0d0d",
    );
    const after = run(fleet, "status", "--dir", fleet);
    const current = tokenAt(fleet, "e2e");
    const matching = run(
      fleet,
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--token",
      current,
    );
    const next = run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--pid",
      String(ME),
    );
    const repeat = run(
      fleet,
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--token",
      first,
    );
    run(fleet, "release", "e2e", "--dir", fleet, "--owner", "builder-b");
    const unknownOnFree = run(
      fleet,
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--token",
      "0d0d0d0d0d0d",
    );
    expect({ late, mistyped, after, matching, next, repeat, unknownOnFree }).toEqual({
      late: { code: 0, stdout: "ok: e2e was released already", stderr: "" },
      mistyped: {
        code: 1,
        stdout: held("e2e", "builder-a", ME, "bun", "live"),
        stderr: lines(
          "refused: e2e holds no acquisition with token <token>",
          "next: pass the token acquire printed, or none for the owner's current lock",
        ),
      },
      after: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-a", ME, "bun", "live"),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
      matching: {
        code: 0,
        stdout: lines(held("e2e", "builder-a", ME, "bun", "live"), "ok: e2e released by builder-a"),
        stderr: "",
      },
      next: {
        code: 0,
        stdout: lines("lock      e2e is free", acquired("e2e", "builder-b", ME, "bun")),
        stderr: "",
      },
      repeat: { code: 0, stdout: "ok: e2e was released already", stderr: "" },
      unknownOnFree: {
        code: 1,
        stdout: "",
        stderr: lines(
          "refused: e2e holds no acquisition with token <token>",
          "next: pass the token acquire printed, or none for the owner's current lock",
        ),
      },
    });
  });

  test("a release that read its record before another owner took over reports the record gone and leaves the new holder standing", async () => {
    // A's release pauses after reading A's dead record; B takes over and keeps the lock. The paused
    // rename fails against the old record's tombstone, and the release says what holds the name now.
    const fleet = temp.dir("suite-lock-");
    const holder = liveChild();
    run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(holder.pid),
    );
    await holder.stop();
    const late = runPaused(
      fleet,
      "rename",
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
    );
    await late.paused;
    run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-b", "--pid", String(ME));
    late.go();
    const lateOutcome = await late.outcome;
    const after = run(fleet, "status", "--dir", fleet);
    expect({ late: lateOutcome, after }).toEqual({
      late: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-a", holder.pid, "sleep", "dead"),
          held("e2e", "builder-b", ME, "bun", "live"),
          "ok: e2e was released already",
        ),
        stderr: "",
      },
      after: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-b", ME, "bun", "live"),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
    });
  });
  test("a take-over between a token release's first look and its read still ends in released already, and the new holder stands", async () => {
    // A's release with its token finds no tombstone and pauses before reading the record; B takes
    // over meanwhile, which creates A's tombstone, so the owner mismatch A then reads is answered by it.
    const fleet = temp.dir("suite-lock-");
    const holder = liveChild();
    run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(holder.pid),
    );
    const token = tokenAt(fleet, "e2e");
    await holder.stop();
    const late = runPaused(
      fleet,
      "read",
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--token",
      token,
    );
    await late.paused;
    run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-b", "--pid", String(ME));
    late.go();
    const lateOutcome = await late.outcome;
    const after = run(fleet, "status", "--dir", fleet);
    expect({ late: lateOutcome, after }).toEqual({
      late: {
        code: 0,
        stdout: lines(held("e2e", "builder-b", ME, "bun", "live"), "ok: e2e was released already"),
        stderr: "",
      },
      after: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-b", ME, "bun", "live"),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
    });
  });
  test("a token release whose acquisition goes to its tombstone after its first look is released already even when what stands at the name is unreadable", async () => {
    // The release finds no tombstone and pauses before reading the record; a take-over meanwhile
    // retires the record to its tombstone and leaves something at the name a run of this command
    // never writes. The tombstone, read again, is what says the acquisition is gone.
    const fleet = temp.dir("suite-lock-");
    run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-a", "--pid", String(ME));
    const token = tokenAt(fleet, "e2e");
    const late = runPaused(
      fleet,
      "read",
      "release",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--token",
      token,
    );
    await late.paused;
    renameSync(join(fleet, "locks", "e2e"), join(fleet, "locks", `.e2e.gone-${token}`));
    mkdirSync(join(fleet, "locks", "e2e"));
    writeFileSync(join(fleet, "locks", "e2e", "junk"), "not a record\n");
    late.go();
    const lateOutcome = await late.outcome;
    const plain = run(fleet, "release", "e2e", "--dir", fleet, "--owner", "builder-a");
    expect({ late: lateOutcome, plain }).toEqual({
      late: { code: 0, stdout: "ok: e2e was released already", stderr: "" },
      plain: {
        code: 3,
        stdout: "",
        stderr: lines(
          "broken: <fleet>/locks/e2e stands with no readable holder",
          "  no holder.json",
          "next: remove it by hand once no suite runs",
        ),
      },
    });
  });
  test("of several takers of a dead holder's lock at once, exactly one acquires, and the record names it", async () => {
    // A record's directory moves only to its own tombstone, which the first mover creates and any
    // later mover finds standing, so however the takers interleave no taker moves the winner aside.
    const fleet = temp.dir("suite-lock-");
    const holder = liveChild();
    run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(holder.pid),
    );
    await holder.stop();
    const takers = ["b", "c", "d", "e", "f", "g", "h", "i"].map((letter) =>
      Bun.spawn(
        [
          "bun",
          SCRIPT,
          "acquire",
          "e2e",
          "--dir",
          fleet,
          "--owner",
          `builder-${letter}`,
          "--pid",
          String(ME),
        ],
        { stdout: "pipe", stderr: "pipe" },
      ),
    );
    const exits = await Promise.all(takers.map((child) => child.exited));
    const stderrs = await Promise.all(takers.map((child) => new Response(child.stderr).text()));
    const record = JSON.parse(readFileSync(join(fleet, "locks", "e2e", "holder.json"), "utf8"));
    const winners = exits.flatMap((code, i) => (code === 0 ? [`builder-${"bcdefghi"[i]}`] : []));
    const refusals = stderrs.filter((text) =>
      text.includes(`refused: e2e is held by ${winners[0]}`),
    );
    expect({
      winners: winners.length,
      exits: exits.filter((code) => code === 1).length,
      refusals: refusals.length,
      owner: record.owner,
    }).toEqual({
      winners: 1,
      exits: 7,
      refusals: 7,
      owner: winners[0],
    });
  });

  test("a release by the old owner after a take-over leaves the new holder's lock standing", async () => {
    // The old owner's record moved to its tombstone at the take-over, so its release has nothing to
    // move and reads the successor instead of removing it.
    const fleet = temp.dir("suite-lock-");
    const holder = liveChild();
    run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(holder.pid),
    );
    await holder.stop();
    run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-b", "--pid", String(ME));
    const late = run(fleet, "release", "e2e", "--dir", fleet, "--owner", "builder-a");
    const after = run(fleet, "status", "--dir", fleet);
    expect({ late, after }).toEqual({
      late: {
        code: 1,
        stdout: held("e2e", "builder-b", ME, "bun", "live"),
        stderr: lines(
          "refused: e2e is held by builder-b, not builder-a",
          "next: leave it to builder-b, or acquire it once builder-b is dead",
        ),
      },
      after: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-b", ME, "bun", "live"),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
    });
  });

  test("a directory this script never wrote is no lock: an empty one is free, and one with a record naming no process is left by hand", () => {
    const fleet = temp.dir("suite-lock-");
    mkdirSync(join(fleet, "locks", "empty"), { recursive: true });
    mkdirSync(join(fleet, "locks", "odd"), { recursive: true });
    writeFileSync(
      join(fleet, "locks", "odd", "holder.json"),
      JSON.stringify({
        owner: "builder-a",
        pid: 0,
        command: "bash",
        at: new Date().toISOString(),
        token: "0d0d0d0d0d0d",
      }),
    );
    const before = run(fleet, "status", "--dir", fleet);
    const empty = run(
      fleet,
      "acquire",
      "empty",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(ME),
    );
    const odd = run(
      fleet,
      "acquire",
      "odd",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(ME),
    );
    expect({ before, empty, odd }).toEqual({
      before: {
        code: 0,
        stdout: lines(
          "lock      odd stands with no readable holder, holder.json names pid 0, which is no process id",
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
      empty: {
        code: 0,
        stdout: lines("lock      empty is free", acquired("empty", "builder-a", ME, "bun")),
        stderr: "",
      },
      odd: {
        code: 3,
        stdout: "",
        stderr: lines(
          "broken: <fleet>/locks/odd stands with no readable holder",
          "  holder.json names pid 0, which is no process id",
          "next: remove it by hand once no suite runs",
        ),
      },
    });
  });

  test("release by another owner is refused, and a release of a free lock is ok", () => {
    const fleet = temp.dir("suite-lock-");
    run(
      fleet,
      "acquire",
      "worker-tests",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(ME),
    );
    const other = run(fleet, "release", "worker-tests", "--dir", fleet, "--owner", "builder-b");
    const own = run(fleet, "release", "worker-tests", "--dir", fleet, "--owner", "builder-a");
    const again = run(fleet, "release", "worker-tests", "--dir", fleet, "--owner", "builder-a");
    expect({ other, own, again }).toEqual({
      other: {
        code: 1,
        stdout: held("worker-tests", "builder-a", ME, "bun", "live"),
        stderr: lines(
          "refused: worker-tests is held by builder-a, not builder-b",
          "next: leave it to builder-a, or acquire it once builder-a is dead",
        ),
      },
      own: {
        code: 0,
        stdout: lines(
          held("worker-tests", "builder-a", ME, "bun", "live"),
          "ok: worker-tests released by builder-a",
        ),
        stderr: "",
      },
      again: { code: 0, stdout: "ok: worker-tests was not held", stderr: "" },
    });
  });

  test("status lists every lock with its holder's liveness, and an empty or absent locks directory reads as none", async () => {
    const fleet = temp.dir("suite-lock-");
    const before = run(fleet, "status", "--dir", fleet);
    const holder = liveChild();
    run(
      fleet,
      "acquire",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--pid",
      String(holder.pid),
    );
    run(
      fleet,
      "acquire",
      "worker-tests",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--pid",
      String(ME),
    );
    await holder.stop();
    const two = run(fleet, "status", "--dir", fleet);
    run(fleet, "release", "worker-tests", "--dir", fleet, "--owner", "builder-a");
    run(fleet, "release", "e2e", "--dir", fleet, "--owner", "builder-b");
    const after = run(fleet, "status", "--dir", fleet);
    expect({ before, two, after }).toEqual({
      before: { code: 0, stdout: "ok: no locks under <fleet>/locks", stderr: "" },
      two: {
        code: 0,
        stdout: lines(
          held("e2e", "builder-b", holder.pid, "sleep", "dead"),
          held("worker-tests", "builder-a", ME, "bun", "live"),
          "ok: 2 locks under <fleet>/locks",
        ),
        stderr: "",
      },
      after: { code: 0, stdout: "ok: no locks under <fleet>/locks", stderr: "" },
    });
  });

  test("the default holder is the nearest ancestor outside the command's own shell, this runner here, so the lock outlives the shell that ran acquire", () => {
    // A one-command shell ends with acquire; a holder pid read from it would be dead by the next check,
    // and a runtime above the shell is the agent itself, never one more thing to skip. The trailing
    // exit keeps bash as the parent, where a lone command would be exec'd in its place.
    const fleet = temp.dir("suite-lock-");
    const shell = Bun.spawnSync(
      [
        "bash",
        "-c",
        `bun "${SCRIPT}" acquire worker-tests --dir "${fleet}" --owner builder-a; exit $?`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const record = JSON.parse(
      readFileSync(join(fleet, "locks", "worker-tests", "holder.json"), "utf8"),
    );
    let live = true;
    try {
      process.kill(record.pid, 0);
    } catch {
      live = false;
    }
    expect({
      code: shell.exitCode,
      stderr: shell.stderr.toString(),
      holder: record.pid,
      command: record.command,
      live,
    }).toEqual({ code: 0, stderr: "", holder: ME, command: "bun", live: true });
  });

  test("usage: the command, the name, --dir, --owner, --pid, and --token are each checked, with the synopsis under the fact", async () => {
    const fleet = temp.dir("suite-lock-");
    const dead = await deadPid();
    expect({
      noCommand: run(fleet, "--dir", fleet),
      unknown: run(fleet, "frob", "x", "--dir", fleet),
      noName: run(fleet, "acquire", "--dir", fleet, "--owner", "builder-a"),
      badName: run(fleet, "acquire", "a/b", "--dir", fleet, "--owner", "builder-a"),
      noDir: run(fleet, "acquire", "e2e", "--owner", "builder-a"),
      noOwner: run(fleet, "acquire", "e2e", "--dir", fleet),
      badPid: run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-a", "--pid", "zero"),
      hugePid: run(
        fleet,
        "acquire",
        "e2e",
        "--dir",
        fleet,
        "--owner",
        "builder-a",
        "--pid",
        "2147483648",
      ),
      deadPid: run(
        fleet,
        "acquire",
        "e2e",
        "--dir",
        fleet,
        "--owner",
        "builder-a",
        "--pid",
        String(dead),
      ),
      hexPid: run(fleet, "acquire", "e2e", "--dir", fleet, "--owner", "builder-a", "--pid", "0x10"),
      pidOnRelease: run(
        fleet,
        "release",
        "e2e",
        "--dir",
        fleet,
        "--owner",
        "builder-a",
        "--pid",
        String(ME),
      ),
      ownerOnStatus: run(fleet, "status", "--dir", fleet, "--owner", "builder-a"),
      tokenOnAcquire: run(
        fleet,
        "acquire",
        "e2e",
        "--dir",
        fleet,
        "--owner",
        "builder-a",
        "--token",
        "0d0d0d0d0d0d",
      ),
      badToken: run(
        fleet,
        "release",
        "e2e",
        "--dir",
        fleet,
        "--owner",
        "builder-a",
        "--token",
        "nope",
      ),
      stray: run(fleet, "status", "extra", "--dir", fleet),
      unknownFlag: run(fleet, "status", "--dir", fleet, "--force"),
    }).toEqual({
      noCommand: usage("a command is required"),
      unknown: usage("unknown command: frob"),
      noName: usage("acquire needs a lock name"),
      badName: usage(
        "a/b is not a lock name",
        "use letters, digits, dots, dashes, and underscores",
      ),
      noDir: usage("--dir <fleet-dir> is required"),
      noOwner: usage("--owner <who> is required"),
      badPid: usage("--pid zero is not a process id"),
      hugePid: usage("--pid 2147483648 is not a process id"),
      deadPid: usage(`--pid ${dead} names no live process`),
      hexPid: usage("--pid 0x10 is not a process id"),
      pidOnRelease: usage("--pid applies to acquire only"),
      ownerOnStatus: usage("--owner applies to acquire and release only"),
      tokenOnAcquire: usage("--token applies to release only"),
      badToken: usage("--token nope is not a token acquire printed"),
      stray: usage("unexpected argument: extra"),
      unknownFlag: usage("unknown option '--force'"),
    });
  });
});
