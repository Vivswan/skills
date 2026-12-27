#!/usr/bin/env bun
// One lock per suite a machine cannot run twice at once, held for the length of the command that
// runs it. The lock is a directory under the fleet directory with the holder's name and pid inside,
// so a holder that died is told from a live one by its pid and taken over, never removed by hand.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

// The exit of a gate that refused on the evidence.
const EXIT_REFUSED = 1;

// The exit of a wrong invocation.
const EXIT_USAGE = 2;

// The exit of a question never answered: a read or a write that failed, or no holder process found.
const EXIT_BROKEN = 3;

// A shell the command runs in ends with the command, so it is never the holder.
const SHELLS = new Set(["sh", "bash", "rbash", "zsh", "dash", "fish", "ksh", "csh", "tcsh"]);

// How far up the default holder is looked for.
const ANCESTORS_WALKED = 32;

// The largest pid kill(2) takes through the runtime.
const PID_MAX = 2_147_483_647;

// A lock name is one path segment, so the lock lives at <fleet-dir>/locks/<name>.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// The token minted for one acquisition, six random bytes: it names the tombstone and the release.
const TOKEN = /^[0-9a-f]{12}$/;

// The record inside a lock directory.
const HOLDER_FILE = "holder.json";

// The unit the held-for line counts in.
const MINUTE_MS = 60_000;

// A name that changes hands between two reads is read again, this often, the pause doubling.
const TAKE_ATTEMPTS = 3;

// The first of those pauses.
const RETRY_PAUSE_MS = 20;

// A test seam: where a run notes each pause point and waits for the test's go file.
const PAUSE_DIR = process.env.SUITE_LOCK_PAUSE_DIR ?? "";

// How long a paused run waits for the test's go file before going on.
const PAUSE_CAP_MS = 10_000;

// The next step after a read or a write that failed.
const FIX_NEXT = "fix what is named, then rerun";

// The next step after a lock path with no readable record.
const BY_HAND_NEXT = "remove it by hand once no suite runs";

// The flags, parsed strictly.
const OPTIONS = {
  dir: { type: "string" },
  owner: { type: "string" },
  pid: { type: "string" },
  token: { type: "string" },
} as const;

// The three forms: the head of --help, and the lines of a usage block before its next step.
const SYNOPSIS = [
  "suite-lock.mts acquire <name> --dir <fleet-dir> --owner <who> [--pid <pid>]",
  "suite-lock.mts release <name> --dir <fleet-dir> --owner <who> [--token <token>]",
  "suite-lock.mts status --dir <fleet-dir>",
];

// The whole of --help.
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  ...SYNOPSIS.slice(1).map((form) => `       ${form}`),
  "  acquire <name>     take the lock, or take over one whose holder's pid is dead",
  "  release <name>     free the lock, the caller's own only",
  "  status             every lock under the fleet directory, with its holder's liveness",
  "  --dir <fleet-dir>  the fleet directory, the lock lives at <fleet-dir>/locks/<name>",
  "  --owner <who>      the holder's name, the builder's",
  "  --pid <pid>        the process that lives for the whole run (default: the nearest ancestor",
  "                     of this command outside a shell)",
  "  --token <token>    the token acquire printed: release frees that acquisition alone, and a",
  "                     newer lock of the same owner stays",
  "  --help, -h         this help, as the first argument",
  "prints: one lock line per fact, then a closing block: ok, refused, broken, or usage",
  "        acquire's ok line ends on the acquisition's token",
  "exits:  0  acquired, released or already free, or the status read",
  "        1  refused: a live holder, a release by another owner, or a token naming no acquisition",
  "        2  usage",
  "        3  broken: no holder process found, or the fleet directory cannot be read or written",
].join("\n");

interface Holder {
  readonly owner: string;
  readonly pid: number;
  readonly command: string;
  readonly at: string;
  readonly token: string;
}

type Command =
  | {
      readonly kind: "acquire";
      readonly name: string;
      readonly owner: string;
      readonly pid: number | null;
    }
  | {
      readonly kind: "release";
      readonly name: string;
      readonly owner: string;
      readonly token: string | null;
    }
  | { readonly kind: "status" };

interface Options {
  readonly dir: string;
  readonly command: Command;
}

type Read =
  | { readonly kind: "held"; readonly holder: Holder; readonly live: boolean }
  | { readonly kind: "free" }
  | { readonly kind: "unreadable"; readonly reason: string };

function emit(stream: 1 | 2, message: string): void {
  writeFileSync(stream, `${message}\n`);
}

function step(fact: string): void {
  emit(1, `lock      ${fact}`);
}

// A closing block: `<verdict>: <fact>`, the detail indented, and the one next step last.
function closing(verdict: string, fact: string, detail: readonly string[], next?: string): string {
  const lines = [`${verdict}: ${fact}`, ...detail.map((line) => `  ${line}`)];
  if (next !== undefined) lines.push(`next: ${next}`);
  return lines.join("\n");
}

function exitWith(code: number, message: string): never {
  emit(2, message);
  process.exit(code);
}

function usage(fact: string, next = "rerun with --help"): never {
  return exitWith(EXIT_USAGE, closing("usage", fact, SYNOPSIS, next));
}

function refuse(fact: string, next: string): never {
  return exitWith(EXIT_REFUSED, closing("refused", fact, [], next));
}

function broken(fact: string, detail: readonly string[], next: string): never {
  return exitWith(EXIT_BROKEN, closing("broken", fact, detail, next));
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const errorCode = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// The pause before the next read of a name that changed hands: 20 ms, then 40.
function pauseBefore(attempt: number): void {
  sleep(RETRY_PAUSE_MS * 2 ** (attempt - 1));
}

// Before a record's read, and before its rename: the run writes `<point>.paused` and waits for
// `<point>.go`, the test's signal that it has acted in between.
function testPause(point: "read" | "rename"): void {
  if (PAUSE_DIR === "") return;
  writeFileSync(join(PAUSE_DIR, `${point}.paused`), "");
  const go = join(PAUSE_DIR, `${point}.go`);
  for (let waited = 0; waited < PAUSE_CAP_MS; waited += RETRY_PAUSE_MS) {
    try {
      statSync(go);
      return;
    } catch {
      sleep(RETRY_PAUSE_MS);
    }
  }
}

// Strict: an unknown option and a missing value are parseArgs's own usage errors.
function parsed(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: true });
  } catch (error) {
    // The first sentence: parseArgs's ambiguous-value message runs to three lines.
    const fact = reasonOf(error).split(/\.\s/)[0]?.replace(/\.$/, "") ?? reasonOf(error);
    return usage(fact.charAt(0).toLowerCase() + fact.slice(1));
  }
}

type Values = ReturnType<typeof parsed>["values"];

// Decimal digits only: Number() would read a hex, an exponent, or padding as a pid.
function parsePid(given: string | undefined): number | null {
  if (given === undefined) return null;
  const pid = /^[1-9][0-9]*$/.test(given) ? Number(given) : Number.NaN;
  if (!(pid <= PID_MAX)) usage(`--pid ${given} is not a process id`);
  return pid;
}

function statusCommand(name: string | undefined, values: Values): Command {
  if (name !== undefined) usage(`unexpected argument: ${name}`);
  if (values.owner !== undefined) usage("--owner applies to acquire and release only");
  if (values.pid !== undefined) usage("--pid applies to acquire only");
  if (values.token !== undefined) usage("--token applies to release only");
  return { kind: "status" };
}

function parseToken(given: string | undefined): string | null {
  if (given === undefined) return null;
  if (!TOKEN.test(given)) usage(`--token ${given} is not a token acquire printed`);
  return given;
}

function parseCommand(kind: string | undefined, name: string | undefined, values: Values): Command {
  if (kind === undefined) usage("a command is required");
  if (kind === "status") return statusCommand(name, values);
  if (kind !== "acquire" && kind !== "release") usage(`unknown command: ${kind}`);
  if (name === undefined) usage(`${kind} needs a lock name`);
  if (!NAME.test(name))
    usage(`${name} is not a lock name`, "use letters, digits, dots, dashes, and underscores");
  if (values.owner === undefined || values.owner === "") usage("--owner <who> is required");
  const owner = values.owner;
  if (kind === "acquire") {
    if (values.token !== undefined) usage("--token applies to release only");
    return { kind, name, owner, pid: parsePid(values.pid) };
  }
  if (values.pid !== undefined) usage("--pid applies to acquire only");
  return { kind, name, owner, token: parseToken(values.token) };
}

function parseOptions(argv: string[]): Options {
  if (argv[0] === "--help" || argv[0] === "-h") {
    emit(1, USAGE);
    process.exit(0);
  }
  const { values, positionals } = parsed(argv);
  const [kind, name, ...rest] = positionals;
  if (rest.length > 0) usage(`unexpected argument: ${rest[0]}`);
  if (values.dir === undefined || values.dir === "") usage("--dir <fleet-dir> is required");
  return { dir: values.dir, command: parseCommand(kind, name, values) };
}

// Alive, as `kill -0` answers: a process this user may not signal is alive all the same.
function isLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    return broken(`pid ${pid} could not be signalled`, [reasonOf(error)], FIX_NEXT);
  }
}

// Two -o flags: POSIX reads one `ppid=,comm=` as a single column with a header of `,comm=`.
function processRow(pid: number): { ppid: number; command: string } | null {
  const args = ["-o", "ppid=", "-o", "comm=", "-p", String(pid)];
  const run = spawnSync("ps", args, { encoding: "utf8" });
  if (run.status !== 0) return null;
  const [first = "", ...rest] = run.stdout.trim().split(/\s+/);
  const ppid = Number(first);
  if (!Number.isInteger(ppid) || rest.length === 0) return null;
  // A login shell reports itself with a leading dash.
  return { ppid, command: basename(rest.join(" ")).replace(/^-/, "") };
}

// The holder: the pid given, or the nearest ancestor outside a shell, which may be the agent
// itself or a wrapper that ends with the command, the page saying which needs --pid.
function holderProcess(given: number | null): { pid: number; command: string } {
  if (given !== null) {
    if (!isLive(given)) usage(`--pid ${given} names no live process`);
    return { pid: given, command: processRow(given)?.command ?? "unknown" };
  }
  let pid = process.ppid;
  for (let walked = 0; walked < ANCESTORS_WALKED; walked += 1) {
    const row = processRow(pid);
    if (row === null) break;
    if (!SHELLS.has(row.command)) return { pid, command: row.command };
    if (row.ppid <= 1) break;
    pid = row.ppid;
  }
  return broken(
    "no process outside a shell stands above this command",
    ["the lock would read stale the moment this command's shell ends"],
    "pass --pid <pid> of the process that lives for the whole run",
  );
}

function locksDir(dir: string): string {
  return join(dir, "locks");
}

// Where a record's directory goes when it leaves the lock's name, by take-over or by release:
// one tombstone per record, named by the token minted for it, never removed, so a mover that read
// the record late finds the tombstone standing and its rename fails instead of moving the
// record's successor.
function tombstoneOf(locks: string, name: string, token: string): string {
  return join(locks, `.${name}.gone-${token}`);
}

// The record, or why the text is none: a pid outside kill(2)'s range is never signalled, since 0
// and a negative one name process groups.
function parseHolder(text: string): Holder | string {
  const record = JSON.parse(text) as Partial<Holder> | null;
  if (record === null || typeof record !== "object") return `${HOLDER_FILE} is not a record`;
  const { owner, pid, command, at, token } = record;
  if (typeof owner !== "string" || typeof command !== "string" || typeof at !== "string")
    return `${HOLDER_FILE} lacks owner, command, or at`;
  if (owner === "" || command === "") return `${HOLDER_FILE} names no owner or no command`;
  if (!Number.isFinite(Date.parse(at))) return `${HOLDER_FILE} carries no time in at`;
  if (typeof token !== "string" || !TOKEN.test(token))
    return `${HOLDER_FILE} lacks the record's token`;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || pid > PID_MAX)
    return `${HOLDER_FILE} names pid ${String(pid)}, which is no process id`;
  return { owner, pid, command, at, token };
}

// No record at the name: free when nothing stands there, or an empty directory, which the take's
// rename replaces; unreadable when a directory holds anything else, when a file stands there, or
// when the path cannot be read (EACCES, ELOOP), none of which is an absence.
function readRecordless(lockDir: string): Read {
  try {
    const entries = readdirSync(lockDir);
    if (entries.length === 0) return { kind: "free" };
    return { kind: "unreadable", reason: `no ${HOLDER_FILE}` };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "free" };
    return { kind: "unreadable", reason: reasonOf(error) };
  }
}

// Held, with the holder's liveness, when a record this command wrote stands at the name; else
// what readRecordless makes of the path.
function readHolder(lockDir: string): Read {
  let text: string;
  try {
    text = readFileSync(join(lockDir, HOLDER_FILE), "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") return { kind: "unreadable", reason: reasonOf(error) };
    return readRecordless(lockDir);
  }
  let holder: Holder | string;
  try {
    holder = parseHolder(text);
  } catch (error) {
    return { kind: "unreadable", reason: `${HOLDER_FILE} is not JSON, ${reasonOf(error)}` };
  }
  if (typeof holder === "string") return { kind: "unreadable", reason: holder };
  return { kind: "held", holder, live: isLive(holder.pid) };
}

function heldFor(holder: Holder): string {
  const minutes = Math.floor((Date.now() - Date.parse(holder.at)) / MINUTE_MS);
  if (!Number.isFinite(minutes) || minutes < 1) return "for less than a minute";
  return `for ${minutes} min`;
}

function heldLine(name: string, holder: Holder, live: boolean): string {
  const { owner, pid, command } = holder;
  const state = live ? "live" : "dead";
  return `${name} held by ${owner} ${heldFor(holder)}, pid ${pid} ${command} is ${state}`;
}

// The staged record's directory, removed when this process ends unless it became the lock.
let staged: string | null = null;
process.on("exit", () => {
  if (staged !== null) rmSync(staged, { recursive: true, force: true });
});

// The record, staged in a directory of its own beside the lock, so one rename takes the lock
// with the record already inside it.
function stageHolder(locks: string, name: string, holder: Holder): string {
  try {
    mkdirSync(locks, { recursive: true });
    staged = mkdtempSync(join(locks, `.${name}.`));
    writeFileSync(join(staged, HOLDER_FILE), `${JSON.stringify(holder, null, 2)}\n`);
    return staged;
  } catch (error) {
    return broken(`${locks} cannot be written`, [reasonOf(error)], FIX_NEXT);
  }
}

// One rename onto the lock's name: taken, or what stands there, which the rename failed against.
function tryTake(staged: string, lockDir: string): "taken" | Read {
  try {
    renameSync(staged, lockDir);
    return "taken";
  } catch (error) {
    const code = errorCode(error);
    if (code === "EEXIST" || code === "ENOTEMPTY") return readHolder(lockDir);
    return broken(`${lockDir} cannot be taken`, [reasonOf(error)], FIX_NEXT);
  }
}

// Moves the directory at the lock's name to the record's tombstone: true when this run moved it,
// false when the record had left the name already, by another mover or a release.
function retire(locks: string, name: string, lockDir: string, holder: Holder): boolean {
  try {
    renameSync(lockDir, tombstoneOf(locks, name, holder.token));
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") return false;
    return broken(`${lockDir} cannot be moved aside`, [reasonOf(error)], FIX_NEXT);
  }
}

// What a failed take met: a live holder refuses the run, the acquirer's own with its way out, and
// a dead one is retired to its tombstone, said at the rename, since the name may still go to
// another taker before this run's.
function contest(locks: string, name: string, lockDir: string, read: Read, owner: string): boolean {
  if (read.kind !== "held") return false;
  step(heldLine(name, read.holder, read.live));
  if (read.live && read.holder.owner === owner)
    refuse(
      `${name} is held by ${owner} already`,
      "release it with its token once its suite stopped, then rerun",
    );
  if (read.live) refuse(`${name} is held by ${read.holder.owner}`, "wait, then rerun");
  testPause("rename");
  if (!retire(locks, name, lockDir, read.holder)) return false;
  step(`${name} taken over from ${read.holder.owner}`);
  return true;
}

function acquire(dir: string, name: string, owner: string, given: number | null): void {
  const locks = locksDir(dir);
  const lockDir = join(locks, name);
  const process_ = holderProcess(given);
  const token = randomBytes(6).toString("hex");
  const holder: Holder = { owner, ...process_, at: new Date().toISOString(), token };
  const stagedDir = stageHolder(locks, name, holder);
  let retired = false;
  let unreadable: string | null = null;
  for (let attempt = 0; attempt < TAKE_ATTEMPTS; attempt += 1) {
    if (attempt > 0) pauseBefore(attempt);
    const result = tryTake(stagedDir, lockDir);
    if (result === "taken") {
      staged = null;
      if (!retired) step(`${name} is free`);
      const { pid, command } = holder;
      const fact = `${name} acquired by ${owner}, pid ${pid} ${command} holds it, token ${token}`;
      emit(1, closing("ok", fact, []));
      return;
    }
    unreadable = result.kind === "unreadable" ? result.reason : null;
    retired = contest(locks, name, lockDir, result, owner) || retired;
  }
  if (unreadable !== null)
    broken(`${lockDir} stands with no readable holder`, [unreadable], BY_HAND_NEXT);
  refuse(`${name} changed hands ${TAKE_ATTEMPTS} times while this run tried`, "rerun");
}

// The record read, and read once more after a pause when a directory stands with no record:
// a name changing hands between the two reads looks like that for a moment.
function readSettled(lockDir: string): Read {
  const first = readHolder(lockDir);
  if (first.kind !== "unreadable") return first;
  sleep(RETRY_PAUSE_MS);
  return readHolder(lockDir);
}

// Whether the acquisition with this token has left the lock's name: its tombstone stands.
function tombstoneStands(locks: string, name: string, token: string): boolean {
  const tombstone = tombstoneOf(locks, name, token);
  try {
    lstatSync(tombstone);
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    return broken(`${tombstone} cannot be read`, [reasonOf(error)], FIX_NEXT);
  }
}

function releasedAlready(name: string): never {
  emit(1, closing("ok", `${name} was released already`, []));
  return process.exit(0);
}

// The record a release read left the name before its rename: a take-over of a dead holder, or a
// release that arrived twice. What holds the name now is said, and the record is gone either way.
function reportGone(name: string, lockDir: string): never {
  const now = readSettled(lockDir);
  if (now.kind === "held") step(heldLine(name, now.holder, now.live));
  return releasedAlready(name);
}

// A refusal of a token-bearing release, unless the acquisition it names went to its tombstone
// since the last look: a take-over between two reads moves the record, and the token still says
// which acquisition the release meant.
function refuseUnlessGone(gone: () => boolean, name: string, fact: string, next: string): never {
  if (gone()) return releasedAlready(name);
  return refuse(fact, next);
}

function release(dir: string, name: string, owner: string, token: string | null): void {
  const locks = locksDir(dir);
  const lockDir = join(locks, name);
  const gone = (): boolean => token !== null && tombstoneStands(locks, name, token);
  const unknown = `${name} holds no acquisition with token ${token}`;
  const unknownNext = "pass the token acquire printed, or none for the owner's current lock";
  // The acquisition named by its token is gone once its tombstone stands, whoever holds the name
  // now, so a release that arrives twice is ok after another owner acquired.
  if (gone()) releasedAlready(name);
  testPause("read");
  const read = readSettled(lockDir);
  if (read.kind === "free") {
    if (token === null) {
      emit(1, closing("ok", `${name} was not held`, []));
      return;
    }
    refuseUnlessGone(gone, name, unknown, unknownNext);
  }
  if (read.kind === "unreadable") {
    if (gone()) releasedAlready(name);
    broken(`${lockDir} stands with no readable holder`, [read.reason], BY_HAND_NEXT);
  }
  step(heldLine(name, read.holder, read.live));
  const { owner: holder } = read.holder;
  if (holder !== owner)
    refuseUnlessGone(
      gone,
      name,
      `${name} is held by ${holder}, not ${owner}`,
      `leave it to ${holder}, or acquire it once ${holder} is dead`,
    );
  if (token !== null && token !== read.holder.token)
    refuseUnlessGone(gone, name, unknown, unknownNext);
  testPause("rename");
  // The rename moves the record read and nothing newer: one taken over since has its tombstone
  // standing, and whatever holds the name now, the same owner's next lock included, stays.
  if (retire(locks, name, lockDir, read.holder)) {
    emit(1, closing("ok", `${name} released by ${owner}`, []));
    return;
  }
  reportGone(name, lockDir);
}

function lockNames(locks: string): string[] {
  try {
    return readdirSync(locks)
      .filter((entry) => !entry.startsWith("."))
      .sort();
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    return broken(`${locks} cannot be read`, [reasonOf(error)], FIX_NEXT);
  }
}

function status(dir: string): void {
  const locks = locksDir(dir);
  let listed = 0;
  for (const name of lockNames(locks)) {
    const read = readSettled(join(locks, name));
    if (read.kind === "free") continue;
    listed += 1;
    if (read.kind === "held") step(heldLine(name, read.holder, read.live));
    else step(`${name} stands with no readable holder, ${read.reason}`);
  }
  const count = listed === 1 ? "1 lock" : `${listed} locks`;
  emit(1, closing("ok", listed === 0 ? `no locks under ${locks}` : `${count} under ${locks}`, []));
}

function main(argv: string[]): void {
  const { dir, command } = parseOptions(argv);
  if (command.kind === "acquire") acquire(dir, command.name, command.owner, command.pid);
  else if (command.kind === "release") release(dir, command.name, command.owner, command.token);
  else status(dir);
}

main(process.argv.slice(2));
