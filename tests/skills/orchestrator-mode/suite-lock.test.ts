import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// Contract tests for the suite lock. Each case drives the real script as a child against a
// throwaway fleet directory, pinning the whole transcript and the exit matrix: the command's own
// exit with the lock released, 1 refused before the command ran, 2 usage, 3 broken. Liveness is
// the run's own pid, so a run killed outright leaves a lock the next run takes over, and one that
// runs holds it against every other owner, its own included.

const temp = tempDirs();
const SCRIPT = join(ROOT, "skills", "orchestrator-mode", "scripts", "suite-lock.mts");
const SYNOPSIS = [
  "  suite-lock.mts run <name> --dir <fleet-dir> --owner <who> -- <command> [args...]",
  "  suite-lock.mts status --dir <fleet-dir>",
];

interface Outcome {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

const scrub = (fleet: string, text: string): string => text.replaceAll(fleet, "<fleet>").trimEnd();

function run(fleet: string, ...args: string[]): Outcome {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], { stdout: "pipe", stderr: "pipe" });
  return {
    code: result.exitCode,
    signal:
      result.signalCode === null || result.signalCode === undefined
        ? null
        : String(result.signalCode),
    stdout: scrub(fleet, result.stdout.toString()),
    stderr: scrub(fleet, result.stderr.toString()),
  };
}

// The runs line, printed once the lock is held and before the command starts.
const RUNS = /lock {6}\S+ runs /;

interface Running {
  readonly pid: number;
  readonly taken: Promise<void>;
  readonly kill: (signal: NodeJS.Signals) => void;
  readonly outcome: Promise<Outcome>;
}

// A run left to its command: `taken` resolves once stdout matches `until`, `kill` signals the
// run itself, and `outcome` is the whole transcript once it ends. Detached, the run has no
// controlling terminal whatever the test's own.
function launch(fleet: string, until: RegExp, args: string[], detached: boolean): Running {
  const child = spawn("bun", [SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"], detached });
  let stdout = "";
  let stderr = "";
  let sawTaken: () => void = () => {};
  const taken = new Promise<void>((resolve) => {
    sawTaken = resolve;
  });
  const drained = (async () => {
    for await (const chunk of child.stdout) {
      stdout += String(chunk);
      if (until.test(stdout)) sawTaken();
    }
  })();
  const errored = (async () => {
    for await (const chunk of child.stderr) stderr += String(chunk);
  })();
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const outcome = Promise.all([exited, drained, errored]).then(([{ code, signal }]) => {
    sawTaken();
    return {
      code: signal === null ? code : null,
      signal,
      stdout: scrub(fleet, stdout),
      stderr: scrub(fleet, stderr),
    };
  });
  return { pid: child.pid ?? -1, taken, kill: (signal) => child.kill(signal), outcome };
}

const runAsync = (fleet: string, until: RegExp, ...args: string[]): Running =>
  launch(fleet, until, args, false);
const runDetached = (fleet: string, until: RegExp, ...args: string[]): Running =>
  launch(fleet, until, args, true);

// A command that runs until the test lets it end: it waits for a file the test writes, so no
// assertion races a sleep, and gives up with 97 after thirty seconds, so a test that died first
// leaves no shell behind. `script` is the wait alone, for a command that does more; `line` is
// the command as the run's transcript shows it.
function barrier(
  fleet: string,
  name: string,
): {
  readonly command: string[];
  readonly script: string;
  readonly line: string;
  readonly release: () => void;
} {
  const path = join(fleet, `${name}.go`);
  const body = (dir: string): string =>
    `n=600; while [ ! -e "${dir}/${name}.go" ]; do n=$((n-1)); [ $n -gt 0 ] || exit 97; sleep 0.05; done`;
  return {
    command: ["sh", "-c", body(fleet)],
    script: body(fleet),
    line: `sh -c ${body("<fleet>")}`,
    release: () => writeFileSync(path, ""),
  };
}

// A run under a pseudo-terminal of its own, its session leader, so it has a controlling terminal
// whatever the test's own: `kill` signals the run alone, `killGroup` its whole foreground group,
// as the terminal does on Ctrl+C. The transcript is the terminal's, both streams in one.
function runInTerminal(
  fleet: string,
  until: RegExp,
  ...args: string[]
): Running & { readonly killGroup: (signal: NodeJS.Signals) => void } {
  let out = "";
  let sawTaken: () => void = () => {};
  const taken = new Promise<void>((resolve) => {
    sawTaken = resolve;
  });
  const proc = Bun.spawn(["bun", SCRIPT, ...args], {
    terminal: {
      cols: 120,
      rows: 40,
      data(_terminal, chunk) {
        out += new TextDecoder().decode(chunk);
        if (until.test(out.replace(/\r/g, ""))) sawTaken();
      },
    },
  });
  const outcome = proc.exited.then(async (code) => {
    sawTaken();
    // The terminal's last bytes arrive after the exit; a closing block ends the transcript with
    // its verdict line or its next line.
    for (let i = 0; i < 40 && !/\n(ok|next): [^\n]*\r?\n$/.test(out); i += 1) await Bun.sleep(50);
    proc.terminal?.close();
    const raw = proc.signalCode;
    const signal = raw === null || raw === undefined ? null : String(raw);
    return {
      code: signal === null ? code : null,
      signal,
      stdout: scrub(fleet, out.replace(/\r/g, "")),
      stderr: "",
    };
  });
  return {
    pid: proc.pid,
    taken,
    kill: (signal) => proc.kill(signal),
    killGroup: (signal) => process.kill(-proc.pid, signal),
    outcome,
  };
}

const lines = (...text: string[]): string => text.join("\n");
const held = (name: string, owner: string, pid: number, state: string, command: string): string =>
  `lock      ${name} held by ${owner} for less than a minute, pid ${pid} is ${state}, running ${command}`;
const runs = (name: string, command: string): string => `lock      ${name} runs ${command}`;
const ran = (name: string, owner: string, exit: number): string =>
  lines(`lock      the command exited ${exit}`, `ok: ${name} released by ${owner}`);
const usage = (fact: string, next = "rerun with --help"): Outcome => ({
  code: 2,
  signal: null,
  stdout: "",
  stderr: lines(`usage: ${fact}`, ...SYNOPSIS, `next: ${next}`),
});

describe("suite-lock.mts", () => {
  test("run holds the lock for its command's life, refuses every other run meanwhile, its own owner's with the way out, and frees it after", async () => {
    const fleet = temp.dir("suite-lock-");
    const gate = barrier(fleet, "first");
    const first = runAsync(
      fleet,
      RUNS,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      ...gate.command,
    );
    await first.taken;
    const other = run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-b", "--", "true");
    const own = run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-a", "--", "true");
    gate.release();
    const firstOutcome = await first.outcome;
    const after = run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-b", "--", "true");
    expect({ other, own, first: firstOutcome, after }).toEqual({
      other: {
        code: 1,
        signal: null,
        stdout: held("e2e", "builder-a", first.pid, "live", gate.line),
        stderr: lines("refused: e2e is held by builder-a", "next: wait, then rerun"),
      },
      own: {
        code: 1,
        signal: null,
        stdout: held("e2e", "builder-a", first.pid, "live", gate.line),
        stderr: lines(
          "refused: e2e is held by builder-a already",
          "next: wait for that run to end, then rerun",
        ),
      },
      first: {
        code: 0,
        signal: null,
        stdout: lines("lock      e2e is free", runs("e2e", gate.line), ran("e2e", "builder-a", 0)),
        stderr: "",
      },
      after: {
        code: 0,
        signal: null,
        stdout: lines("lock      e2e is free", runs("e2e", "true"), ran("e2e", "builder-b", 0)),
        stderr: "",
      },
    });
  });

  test("the command's exit is the run's exit, SIGTERM and, with no terminal, SIGINT reach the command and end the run the same way, and a signal the runtime ignores ends it by the shell's number, the lock released each way", async () => {
    const fleet = temp.dir("suite-lock-");
    const piped = run(
      fleet,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      "sh",
      "-c",
      "kill -PIPE $$",
    );
    const failing = run(
      fleet,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      "sh",
      "-c",
      "exit 19",
    );
    const long = runAsync(
      fleet,
      /^started$/m,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      "sh",
      "-c",
      "echo started; exec sleep 30",
    );
    await long.taken;
    long.kill("SIGTERM");
    const longOutcome = await long.outcome;
    const interrupted = runDetached(
      fleet,
      /^started$/m,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      "sh",
      "-c",
      "echo started; exec sleep 30",
    );
    await interrupted.taken;
    interrupted.kill("SIGINT");
    const interruptedOutcome = await interrupted.outcome;
    const after = run(fleet, "status", "--dir", fleet);
    expect({ piped, failing, long: longOutcome, interrupted: interruptedOutcome, after }).toEqual({
      piped: {
        code: 141,
        signal: null,
        stdout: lines(
          "lock      e2e is free",
          runs("e2e", "sh -c kill -PIPE $$"),
          "lock      the command ended by SIGPIPE",
          "ok: e2e released by builder-a",
        ),
        stderr: "",
      },
      failing: {
        code: 19,
        signal: null,
        stdout: lines(
          "lock      e2e is free",
          runs("e2e", "sh -c exit 19"),
          ran("e2e", "builder-a", 19),
        ),
        stderr: "",
      },
      long: {
        code: null,
        signal: "SIGTERM",
        stdout: lines(
          "lock      e2e is free",
          runs("e2e", "sh -c echo started; exec sleep 30"),
          "started",
          "lock      the command ended by SIGTERM",
          "ok: e2e released by builder-a",
        ),
        stderr: "",
      },
      interrupted: {
        code: null,
        signal: "SIGINT",
        stdout: lines(
          "lock      e2e is free",
          runs("e2e", "sh -c echo started; exec sleep 30"),
          "started",
          "lock      the command ended by SIGINT",
          "ok: e2e released by builder-a",
        ),
        stderr: "",
      },
      after: { code: 0, signal: null, stdout: "ok: no locks under <fleet>/locks", stderr: "" },
    });
  });

  test("with a controlling terminal, SIGINT to the run alone is not forwarded, SIGINT to its group, as Ctrl+C sends it, reaches the command once, and SIGHUP is forwarded", async () => {
    // The command says so at each SIGINT and goes on waiting for the test, so a forwarded copy
    // would count as a line of its own: none when the run alone was signalled, one for the group.
    const fleet = temp.dir("suite-lock-");
    const trapping = (gate: ReturnType<typeof barrier>): string[] => [
      "sh",
      "-c",
      `trap "echo got INT" INT; echo started; ${gate.script}`,
    ];
    const gotLines = (outcome: Outcome): number =>
      outcome.stdout.split("\n").filter((line) => line === "got INT").length;
    const aloneGate = barrier(fleet, "alone");
    const alone = runInTerminal(
      fleet,
      /^started$/m,
      "run",
      "alone",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      ...trapping(aloneGate),
    );
    await alone.taken;
    alone.kill("SIGINT");
    await Bun.sleep(300);
    aloneGate.release();
    const aloneOutcome = await alone.outcome;
    const groupGate = barrier(fleet, "group");
    const group = runInTerminal(
      fleet,
      /^started$/m,
      "run",
      "group",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      ...trapping(groupGate),
    );
    await group.taken;
    group.killGroup("SIGINT");
    await Bun.sleep(300);
    groupGate.release();
    const groupOutcome = await group.outcome;
    const hung = runInTerminal(
      fleet,
      /^started$/m,
      "run",
      "hung",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      "sh",
      "-c",
      "echo started; exec sleep 30",
    );
    await hung.taken;
    hung.kill("SIGHUP");
    const hungOutcome = await hung.outcome;
    const after = run(fleet, "status", "--dir", fleet);
    expect({
      alone: { code: aloneOutcome.code, signal: aloneOutcome.signal, got: gotLines(aloneOutcome) },
      aloneEnd: aloneOutcome.stdout.split("\n").slice(-2),
      group: { code: groupOutcome.code, signal: groupOutcome.signal, got: gotLines(groupOutcome) },
      groupEnd: groupOutcome.stdout.split("\n").slice(-2),
      hung: { code: hungOutcome.code, signal: hungOutcome.signal },
      hungEnd: hungOutcome.stdout.split("\n").slice(-2),
      after,
    }).toEqual({
      alone: { code: 0, signal: null, got: 0 },
      aloneEnd: ["lock      the command exited 0", "ok: alone released by builder-a"],
      group: { code: 0, signal: null, got: 1 },
      groupEnd: ["lock      the command exited 0", "ok: group released by builder-a"],
      hung: { code: null, signal: "SIGHUP" },
      hungEnd: ["lock      the command ended by SIGHUP", "ok: hung released by builder-a"],
      after: { code: 0, signal: null, stdout: "ok: no locks under <fleet>/locks", stderr: "" },
    });
  });

  test("a run killed outright leaves a record with a dead pid, which the next run takes over and says so", async () => {
    // The command is left to end by itself, as the killed run's child, so nothing outlives the test.
    const fleet = temp.dir("suite-lock-");
    const killed = runAsync(
      fleet,
      RUNS,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      "sleep",
      "2",
    );
    await killed.taken;
    killed.kill("SIGKILL");
    await killed.outcome;
    const stale = run(fleet, "status", "--dir", fleet);
    const next = run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-b", "--", "true");
    expect({ stale, next }).toEqual({
      stale: {
        code: 0,
        signal: null,
        stdout: lines(
          held("e2e", "builder-a", killed.pid, "dead", "sleep 2"),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
      next: {
        code: 0,
        signal: null,
        stdout: lines(
          held("e2e", "builder-a", killed.pid, "dead", "sleep 2"),
          "lock      e2e taken over from builder-a",
          runs("e2e", "true"),
          ran("e2e", "builder-b", 0),
        ),
        stderr: "",
      },
    });
  });

  test("of eight runs started at once over a dead holder's lock, exactly one holds it and runs its command, the rest are refused naming it, and only the holder may say it took over", async () => {
    // One rename takes the lock, and a record leaves the name only by the unlink of its own file,
    // so however the runs interleave no run moves the holder aside. The run that took the name may
    // have met the dead record or the emptied directory a loser left, so the take-over line is at
    // most one, the holder's. The holder's command waits for a barrier file, written once the
    // other seven have been refused, so a contender scheduled late still meets the lock held.
    const fleet = temp.dir("suite-lock-");
    const gate = barrier(fleet, "winner");
    const ghost = Bun.spawn(["true"]);
    await ghost.exited;
    const locks = join(fleet, "locks");
    mkdirSync(join(locks, "e2e"), { recursive: true });
    writeFileSync(
      join(locks, "e2e", "holder.f0f0f0f0f0f0.json"),
      JSON.stringify({
        owner: "ghost",
        pid: ghost.pid,
        command: "sleep 30",
        at: new Date().toISOString(),
      }),
    );
    const owners = ["b", "c", "d", "e", "f", "g", "h", "i"].map((letter) => `builder-${letter}`);
    const contenders = owners.map((owner) =>
      runAsync(fleet, RUNS, "run", "e2e", "--dir", fleet, "--owner", owner, "--", ...gate.command),
    );
    // Seven refusals, or three seconds if a second holder is waiting too, then the barrier.
    let ended = 0;
    await Promise.race([
      new Promise<void>((resolve) => {
        for (const each of contenders)
          each.outcome.then(() => {
            ended += 1;
            if (ended === owners.length - 1) resolve();
          });
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 3_000)),
    ]);
    gate.release();
    const outcomes = await Promise.all(contenders.map((each) => each.outcome));
    const winners = owners.filter((_, i) => outcomes[i]?.code === 0);
    const refusals = outcomes.filter(
      (each) => each.code === 1 && each.stderr.includes(`refused: e2e is held by ${winners[0]}`),
    );
    const takeOverLines = outcomes.map(
      (each) =>
        each.stdout.split("\n").filter((line) => line === "lock      e2e taken over from ghost")
          .length,
    );
    const tookOverByHolderOnly =
      takeOverLines.reduce((sum, count) => sum + count, 0) <= 1 &&
      takeOverLines.every((count, i) => count === 0 || outcomes[i]?.code === 0);
    const after = run(fleet, "status", "--dir", fleet);
    expect({
      winners: winners.length,
      refused: refusals.length,
      tookOverByHolderOnly,
      after,
      left: readdirSync(locks),
      inside: readdirSync(join(locks, "e2e")),
    }).toEqual({
      winners: 1,
      refused: 7,
      tookOverByHolderOnly: true,
      after: { code: 0, signal: null, stdout: "ok: no locks under <fleet>/locks", stderr: "" },
      left: ["e2e"],
      inside: [],
    });
  });

  test("a directory this script never wrote is no lock: an empty one is free, and one with a record naming no process is left by hand", () => {
    const fleet = temp.dir("suite-lock-");
    mkdirSync(join(fleet, "locks", "empty"), { recursive: true });
    mkdirSync(join(fleet, "locks", "odd"), { recursive: true });
    writeFileSync(
      join(fleet, "locks", "odd", "holder.0d0d0d0d0d0d.json"),
      JSON.stringify({
        owner: "builder-a",
        pid: 0,
        command: "sleep 1",
        at: new Date().toISOString(),
      }),
    );
    const before = run(fleet, "status", "--dir", fleet);
    const empty = run(fleet, "run", "empty", "--dir", fleet, "--owner", "builder-a", "--", "true");
    const odd = run(fleet, "run", "odd", "--dir", fleet, "--owner", "builder-a", "--", "true");
    expect({ before, empty, odd }).toEqual({
      before: {
        code: 0,
        signal: null,
        stdout: lines(
          "lock      odd stands with no readable holder, the record names pid 0, which is no process id",
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
      empty: {
        code: 0,
        signal: null,
        stdout: lines(
          "lock      empty is free",
          runs("empty", "true"),
          ran("empty", "builder-a", 0),
        ),
        stderr: "",
      },
      odd: {
        code: 3,
        signal: null,
        stdout: "",
        stderr: lines(
          "broken: <fleet>/locks/odd stands with no readable holder",
          "  the record names pid 0, which is no process id",
          "next: remove it by hand once no suite runs",
        ),
      },
    });
  });

  test("a command that does not start is broken with the lock released first, and a lock removed by hand under a run is broken at the run's end whatever the command's exit, a successor's lock untouched", async () => {
    const fleet = temp.dir("suite-lock-");
    const missing = run(
      fleet,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      "no-such-program-here",
    );
    const afterMissing = run(fleet, "status", "--dir", fleet);
    const first = barrier(fleet, "undercut");
    const second = barrier(fleet, "successor");
    const undercut = runAsync(
      fleet,
      RUNS,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      ...first.command,
    );
    await undercut.taken;
    rmSync(join(fleet, "locks", "e2e"), { recursive: true });
    const successor = runAsync(
      fleet,
      RUNS,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--",
      ...second.command,
    );
    await successor.taken;
    first.release();
    const undercutOutcome = await undercut.outcome;
    const during = run(fleet, "status", "--dir", fleet);
    second.release();
    const successorOutcome = await successor.outcome;
    expect({
      code: missing.code,
      stdout: missing.stdout,
      broken: missing.stderr.split("\n")[0],
      next: missing.stderr.split("\n").at(-1),
      afterMissing,
      undercut: undercutOutcome,
      during,
      successor: successorOutcome,
    }).toEqual({
      code: 3,
      stdout: lines(
        "lock      e2e is free",
        runs("e2e", "no-such-program-here"),
        "lock      e2e released",
      ),
      broken: "broken: no-such-program-here did not start",
      next: "next: fix what is named, then rerun",
      afterMissing: {
        code: 0,
        signal: null,
        stdout: "ok: no locks under <fleet>/locks",
        stderr: "",
      },
      undercut: {
        code: 3,
        signal: null,
        stdout: lines(
          "lock      e2e is free",
          runs("e2e", first.line),
          "lock      the command exited 0",
        ),
        stderr: lines(
          "broken: e2e did not hold for builder-a's run",
          "  the record this run wrote no longer stands at <fleet>/locks/e2e, taken over or removed by hand",
          "next: rerun once status shows it free",
        ),
      },
      during: {
        code: 0,
        signal: null,
        stdout: lines(
          held("e2e", "builder-b", successor.pid, "live", second.line),
          "ok: 1 lock under <fleet>/locks",
        ),
        stderr: "",
      },
      successor: {
        code: 0,
        signal: null,
        stdout: lines(
          "lock      e2e is free",
          runs("e2e", second.line),
          ran("e2e", "builder-b", 0),
        ),
        stderr: "",
      },
    });
  });

  test("status lists every lock with its holder's liveness and command, and reads an absent locks directory as none", async () => {
    const fleet = temp.dir("suite-lock-");
    const before = run(fleet, "status", "--dir", fleet);
    const gate = barrier(fleet, "live");
    const live = runAsync(
      fleet,
      RUNS,
      "run",
      "worker-tests",
      "--dir",
      fleet,
      "--owner",
      "builder-a",
      "--",
      ...gate.command,
    );
    const dead = runAsync(
      fleet,
      RUNS,
      "run",
      "e2e",
      "--dir",
      fleet,
      "--owner",
      "builder-b",
      "--",
      "sleep",
      "2",
    );
    await Promise.all([live.taken, dead.taken]);
    dead.kill("SIGKILL");
    await dead.outcome;
    const two = run(fleet, "status", "--dir", fleet);
    gate.release();
    await live.outcome;
    expect({ before, two }).toEqual({
      before: { code: 0, signal: null, stdout: "ok: no locks under <fleet>/locks", stderr: "" },
      two: {
        code: 0,
        signal: null,
        stdout: lines(
          held("e2e", "builder-b", dead.pid, "dead", "sleep 2"),
          held("worker-tests", "builder-a", live.pid, "live", gate.line),
          "ok: 2 locks under <fleet>/locks",
        ),
        stderr: "",
      },
    });
  });

  test("usage: the command, the name, --dir, --owner, the command after --, its program, and a stray flag are each checked, with the synopsis under the fact", () => {
    const fleet = temp.dir("suite-lock-");
    expect({
      noCommand: run(fleet, "--dir", fleet),
      unknown: run(fleet, "frob", "x", "--dir", fleet),
      noName: run(fleet, "run", "--dir", fleet, "--owner", "builder-a", "--", "true"),
      badName: run(fleet, "run", "a/b", "--dir", fleet, "--owner", "builder-a", "--", "true"),
      noDir: run(fleet, "run", "e2e", "--owner", "builder-a", "--", "true"),
      noOwner: run(fleet, "run", "e2e", "--dir", fleet, "--", "true"),
      noProgram: run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-a"),
      emptyProgram: run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-a", "--"),
      blankProgram: run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-a", "--", ""),
      spaceProgram: run(fleet, "run", "e2e", "--dir", fleet, "--owner", "builder-a", "--", "  "),
      ownerOnStatus: run(fleet, "status", "--dir", fleet, "--owner", "builder-a"),
      commandOnStatus: run(fleet, "status", "--dir", fleet, "--", "ls"),
      stray: run(fleet, "status", "extra", "--dir", fleet),
      oldFlag: run(
        fleet,
        "run",
        "e2e",
        "--dir",
        fleet,
        "--owner",
        "builder-a",
        "--pid",
        "1",
        "--",
        "true",
      ),
    }).toEqual({
      noCommand: usage("a command is required"),
      unknown: usage("unknown command: frob"),
      noName: usage("run needs a lock name"),
      badName: usage(
        "a/b is not a lock name",
        "use letters, digits, dots, dashes, and underscores",
      ),
      noDir: usage("--dir <fleet-dir> is required"),
      noOwner: usage("--owner <who> is required"),
      noProgram: usage("run needs the command after --"),
      emptyProgram: usage("run needs the command after --"),
      blankProgram: usage("the command after -- names no program"),
      spaceProgram: usage("the command after -- names no program"),
      ownerOnStatus: usage("--owner applies to run only"),
      commandOnStatus: usage("status runs no command"),
      stray: usage("unexpected argument: extra"),
      oldFlag: usage("unknown option '--pid'"),
    });
  });
});
