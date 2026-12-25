// A gh stub for tests that drive a command through its real entry point. The test plans the whole
// conversation, call by call with gh's reply, so an unplanned call fails the case (exit 64) and a
// test asserts every call made, never a sample. The same arguments may be planned twice: a setting
// read before and after a write.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One call the stub expects, and the reply it serves. */
export interface PlannedCall {
  /** The arguments after `gh`, matched whole. */
  readonly args: readonly string[];

  /** The working directory the call must run in, when the command names one. */
  readonly cwd?: string;

  /** What gh prints on stdout. */
  readonly stdout?: string;

  /** What gh prints on stderr. */
  readonly stderr?: string;

  /** gh's exit status (default: 0). */
  readonly status?: number;

  /** A directory the stub creates before replying, as `gh repo clone` would. */
  readonly mkdir?: string;
}

/** The stub as a test sees it: the environment that selects it, and the calls it served. */
export interface FakeGh {
  /** The environment that puts the stub first on PATH and names its files. */
  readonly env: Record<string, string>;

  /** Every call made so far, in order. */
  calls(): string[][];
}

const STUB = `#!/usr/bin/env bun
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";

const plan = JSON.parse(readFileSync(process.env.FAKE_GH_PLAN, "utf8"));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + "\\n");

const usedFile = process.env.FAKE_GH_USED;
const used = new Set(readFileSync(usedFile, "utf8").split("\\n").filter(Boolean).map(Number));
const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const index = plan.findIndex(
  (call, i) => !used.has(i) && same(call.args, args) && (call.cwd === undefined || call.cwd === process.cwd()),
);
if (index === -1) {
  console.error("fake gh: unplanned call in " + process.cwd() + ": gh " + args.join(" "));
  process.exit(64);
}
appendFileSync(usedFile, index + "\\n");

const call = plan[index];
if (call.mkdir !== undefined) mkdirSync(call.mkdir, { recursive: true });
process.stdout.write(call.stdout ?? "");
process.stderr.write(call.stderr ?? "");
process.exit(call.status ?? 0);
`;

/** Writes the stub and its plan under `dir` and returns the environment that selects it. */
export function fakeGh(dir: string, plan: readonly PlannedCall[]): FakeGh {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "calls.log");
  const used = join(dir, "used.log");
  const planFile = join(dir, "plan.json");
  writeFileSync(planFile, JSON.stringify(plan));
  writeFileSync(log, "");
  writeFileSync(used, "");
  const stub = join(bin, "gh");
  writeFileSync(stub, STUB, { mode: 0o755 });
  chmodSync(stub, 0o755);
  return {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      FAKE_GH_PLAN: planFile,
      FAKE_GH_LOG: log,
      FAKE_GH_USED: used,
    },
    calls(): string[][] {
      return readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
    },
  };
}
