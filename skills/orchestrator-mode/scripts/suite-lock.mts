#!/usr/bin/env bun
// One lock per suite a machine cannot run twice at once, held by the run that wraps the suite's
// command for as long as it runs. The lock is a directory under the fleet directory holding one
// record, the holder's name and pid, so a holder that died is told from a live one by its pid and
// taken over.

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

// The exit of a gate that refused on the evidence, before the suite ran.
const EXIT_REFUSED = 1;

// The exit of a wrong invocation.
const EXIT_USAGE = 2;

// The exit of a question never answered: a read or a write that failed.
const EXIT_BROKEN = 3;

// The largest pid kill(2) takes through the runtime.
const PID_MAX = 2_147_483_647;

// A lock name is one path segment, so the lock lives at <fleet-dir>/locks/<name>.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// A record file in a lock directory, holder.<token>.json, the token minted for its run.
const RECORD = /^holder\.([0-9a-f]{12})\.json$/;

// The unit the held-for line counts in.
const MINUTE_MS = 60_000;

// How often a take is tried: at once after moving a dead holder aside, after a pause otherwise.
const TAKE_ATTEMPTS = 3;

// The first pause, doubling, while a name is changing hands between two reads.
const RETRY_PAUSE_MS = 20;

// The signals a run listens for, and ends by once the suite ended by one.
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// The signal a terminal delivers to its whole foreground group on Ctrl+C, the suite included.
const TERMINAL_SIGNAL = "SIGINT";

// The next step after a read or a write that failed.
const FIX_NEXT = "fix what is named, then rerun";

// The next step after a lock path with no readable record.
const BY_HAND_NEXT = "remove it by hand once no suite runs";

// The flags, parsed strictly.
const OPTIONS = {
  dir: { type: "string" },
  owner: { type: "string" },
} as const;

// The two forms: the head of --help, and the lines of a usage block before its next step.
const SYNOPSIS = [
  "suite-lock.mts run <name> --dir <fleet-dir> --owner <who> -- <command> [args...]",
  "suite-lock.mts status --dir <fleet-dir>",
];

// The whole of --help.
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  ...SYNOPSIS.slice(1).map((form) => `       ${form}`),
  "  run <name> -- ...  take the lock, run the command with the terminal's streams, release it",
  "                     the lock of a holder whose pid is dead is taken over first",
  "  status             every lock under the fleet directory, with its holder's liveness",
  "  --dir <fleet-dir>  the fleet directory, the lock lives at <fleet-dir>/locks/<name>",
  "  --owner <who>      the holder's name, the builder's",
  "  --help, -h         this help, as the first argument",
  "prints: one lock line per fact around the command's own output, then a closing block: ok,",
  "        refused, broken, or usage",
  "exits:  the command's own exit or signal, the lock released, or the status read, 0",
  "        1  refused: a live holder, before the command ran",
  "        2  usage",
  "        3  broken: the fleet directory cannot be read or written, the command did not start,",
  "           or the lock did not hold while the command ran",
].join("\n");

interface Holder {
  readonly owner: string;
  readonly pid: number;
  readonly command: string;
  readonly at: string;
  readonly token: string;
}

interface Run {
  readonly kind: "run";
  readonly name: string;
  readonly owner: string;
  readonly program: string;
  readonly args: string[];
}

type Command = Run | { readonly kind: "status" };

interface Options {
  readonly dir: string;
  readonly command: Command;
}

type Read =
  | { readonly kind: "held"; readonly holder: Holder; readonly live: boolean }
  | { readonly kind: "free" }
  | { readonly kind: "unreadable"; readonly reason: string };

// An error's message, or the thrown value as text.
const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// An error's code, or nothing when it carries none.
const errorCode = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";

// Text as one transcript line: a whitespace run, line breaks included, becomes one space.
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// A line to a stream, lost when the stream's reader is gone (EPIPE) or its terminal hung up (EIO):
// the run's work, the lock and the command's exit, is not its transcript's.
function emit(stream: 1 | 2, message: string): void {
  try {
    writeFileSync(stream, `${message}\n`);
  } catch (error) {
    const code = errorCode(error);
    if (code !== "EPIPE" && code !== "EIO") throw error;
  }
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

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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

function statusCommand(name: string | undefined, values: Values, command: string[]): Command {
  if (name !== undefined) usage(`unexpected argument: ${name}`);
  if (values.owner !== undefined) usage("--owner applies to run only");
  if (command.length > 0) usage("status runs no command");
  return { kind: "status" };
}

function parseCommand(positionals: string[], values: Values, command: string[]): Command {
  const [kind, name, ...rest] = positionals;
  if (kind === undefined) usage("a command is required");
  if (rest.length > 0) usage(`unexpected argument: ${rest[0]}`);
  if (kind === "status") return statusCommand(name, values, command);
  if (kind !== "run") usage(`unknown command: ${kind}`);
  if (name === undefined) usage("run needs a lock name");
  if (!NAME.test(name))
    usage(`${name} is not a lock name`, "use letters, digits, dots, dashes, and underscores");
  if (values.owner === undefined || values.owner === "") usage("--owner <who> is required");
  const [program, ...args] = command;
  if (program === undefined) usage("run needs the command after --");
  if (oneLine(program) === "") usage("the command after -- names no program");
  return { kind, name, owner: values.owner, program, args };
}

// Everything after the first `--` is the command, untouched by the option parser.
function parseOptions(argv: string[]): Options {
  if (argv[0] === "--help" || argv[0] === "-h") {
    emit(1, USAGE);
    process.exit(0);
  }
  const dashes = argv.indexOf("--");
  const own = dashes === -1 ? argv : argv.slice(0, dashes);
  const command = dashes === -1 ? [] : argv.slice(dashes + 1);
  const { values, positionals } = parsed(own);
  if (values.dir === undefined || values.dir === "") usage("--dir <fleet-dir> is required");
  return { dir: values.dir, command: parseCommand(positionals, values, command) };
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

function locksDir(dir: string): string {
  return join(dir, "locks");
}

// The record's file, by its run's token, so a run unlinks its own record alone, never a
// successor's, at a take-over or at its run's end.
function recordFile(token: string): string {
  return `holder.${token}.json`;
}

// The record, or why the text is none: a pid outside kill(2)'s range is never signalled, since 0
// and a negative one name process groups.
function parseHolder(text: string, token: string): Holder | string {
  const record = JSON.parse(text) as Partial<Holder> | null;
  if (record === null || typeof record !== "object") return "the record is not an object";
  const { owner, pid, command, at } = record;
  if (typeof owner !== "string" || typeof command !== "string" || typeof at !== "string")
    return "the record lacks owner, command, or at";
  if (owner === "" || command === "") return "the record names no owner or no command";
  if (!Number.isFinite(Date.parse(at))) return "the record carries no time in at";
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || pid > PID_MAX)
    return `the record names pid ${String(pid)}, which is no process id`;
  return { owner, pid, command, at, token };
}

// Held, with the holder's liveness, when one record file stands in the lock's directory. Free when
// nothing stands at the name, or an empty directory, which the take's rename replaces. Unreadable
// when the directory holds anything else, when a file stands there, or when the path cannot be read
// (EACCES, ELOOP), none of which is an absence.
function readHolder(lockDir: string): Read {
  let entries: string[];
  try {
    entries = readdirSync(lockDir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { kind: "free" };
    return { kind: "unreadable", reason: reasonOf(error) };
  }
  if (entries.length === 0) return { kind: "free" };
  const [only, ...more] = entries;
  const token = more.length === 0 && only !== undefined ? RECORD.exec(only)?.[1] : undefined;
  if (token === undefined)
    return { kind: "unreadable", reason: `no record file alone, holds ${entries.join(" ")}` };
  let holder: Holder | string;
  try {
    holder = parseHolder(readFileSync(join(lockDir, recordFile(token)), "utf8"), token);
  } catch (error) {
    return { kind: "unreadable", reason: `the record cannot be read, ${reasonOf(error)}` };
  }
  if (typeof holder === "string") return { kind: "unreadable", reason: holder };
  return { kind: "held", holder, live: isLive(holder.pid) };
}

// The record read, and read once more after a pause when a directory stands with no record:
// a name changing hands between the two reads looks like that for a moment.
function readSettled(lockDir: string): Read {
  const first = readHolder(lockDir);
  if (first.kind !== "unreadable") return first;
  sleep(RETRY_PAUSE_MS);
  return readHolder(lockDir);
}

function heldFor(holder: Holder): string {
  const minutes = Math.floor((Date.now() - Date.parse(holder.at)) / MINUTE_MS);
  if (!Number.isFinite(minutes) || minutes < 1) return "for less than a minute";
  return `for ${minutes} min`;
}

function heldLine(name: string, holder: Holder, live: boolean): string {
  const { owner, pid, command } = holder;
  const state = live ? "live" : "dead";
  return `${name} held by ${owner} ${heldFor(holder)}, pid ${pid} is ${state}, running ${command}`;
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
    const { token, ...record } = holder;
    writeFileSync(join(staged, recordFile(token)), `${JSON.stringify(record, null, 2)}\n`);
    return staged;
  } catch (error) {
    return broken(`${locks} cannot be written`, [reasonOf(error)], FIX_NEXT);
  }
}

// One rename onto the lock's name: taken, or what stands there, which the rename failed against.
function tryTake(stagedDir: string, lockDir: string): "taken" | Read {
  try {
    renameSync(stagedDir, lockDir);
    return "taken";
  } catch (error) {
    const code = errorCode(error);
    if (code === "EEXIST" || code === "ENOTEMPTY") return readHolder(lockDir);
    return broken(`${lockDir} cannot be taken`, [reasonOf(error)], FIX_NEXT);
  }
}

// Unlinks the record file of the given token, the one file a run may remove: true, or false when
// it had gone already, by another mover or at its run's end.
function removeRecord(lockDir: string, token: string): boolean {
  try {
    unlinkSync(join(lockDir, recordFile(token)));
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    return broken(`the record at ${lockDir} cannot be removed`, [reasonOf(error)], FIX_NEXT);
  }
}

// What a failed take met: a live holder refuses the run, and a dead one's record is removed, its
// owner returned when this run's unlink was the one that removed it, for the take-over line of the
// take that follows at once. Another taker may still get the name first.
function contest(lockDir: string, name: string, read: Read, owner: string): string | null {
  if (read.kind !== "held") return null;
  step(heldLine(name, read.holder, read.live));
  if (read.live && read.holder.owner === owner)
    refuse(`${name} is held by ${owner} already`, "wait for that run to end, then rerun");
  if (read.live) refuse(`${name} is held by ${read.holder.owner}`, "wait, then rerun");
  return removeRecord(lockDir, read.holder.token) ? read.holder.owner : null;
}

// The lock, taken for this run: the record names this process, alive exactly as long as the run.
function acquire(dir: string, name: string, owner: string, command: string): Holder {
  const locks = locksDir(dir);
  const lockDir = join(locks, name);
  const token = randomBytes(6).toString("hex");
  const at = new Date().toISOString();
  const holder: Holder = { owner, pid: process.pid, command, at, token };
  const stagedDir = stageHolder(locks, name, holder);
  let takenOverFrom: string | null = null;
  let unreadable: string | null = null;
  let pause = RETRY_PAUSE_MS;
  for (let attempt = 0; attempt < TAKE_ATTEMPTS; attempt += 1) {
    const result = tryTake(stagedDir, lockDir);
    if (result === "taken") {
      staged = null;
      step(takenOverFrom === null ? `${name} is free` : `${name} taken over from ${takenOverFrom}`);
      return holder;
    }
    unreadable = result.kind === "unreadable" ? result.reason : null;
    const movedAside = contest(lockDir, name, result, owner);
    if (movedAside !== null) takenOverFrom = movedAside;
    if (result.kind !== "held" && attempt + 1 < TAKE_ATTEMPTS) {
      sleep(pause);
      pause *= 2;
    }
  }
  if (unreadable !== null)
    broken(`${lockDir} stands with no readable holder`, [unreadable], BY_HAND_NEXT);
  return refuse(`${name} changed hands ${TAKE_ATTEMPTS} times while this run tried`, "rerun");
}

// The lock, released by the unlink of this run's record alone: true, or false for a record already
// gone, by a take-over of a holder judged dead or a removal by hand.
function release(dir: string, name: string, holder: Holder): boolean {
  return removeRecord(join(locksDir(dir), name), holder.token);
}

// The closing block of a run that held the lock to its end: released, or gone meanwhile, which is
// broken whatever the command's exit, since the lock did not hold for the suite.
function closeRun(dir: string, name: string, holder: Holder): void {
  if (release(dir, name, holder)) {
    emit(1, closing("ok", `${name} released by ${holder.owner}`, []));
    return;
  }
  const lockDir = join(locksDir(dir), name);
  broken(
    `${name} did not hold for ${holder.owner}'s run`,
    [`the record this run wrote no longer stands at ${lockDir}, taken over or removed by hand`],
    "rerun once status shows it free",
  );
}

// This process ends by the command's signal: one listened for re-raised, now that the listening is
// off, so the sender sees the signal it sent; any other by the shell's exit for a signal, 128 and
// its number, since a re-raised SIGPIPE is ignored and a re-raised crash signal trips the runtime's
// own crash report.
function endBySignal(signal: NodeJS.Signals): never {
  if ((SIGNALS as readonly string[]).includes(signal)) process.kill(process.pid, signal);
  process.exit(128 + constants.signals[signal]);
}

// Whether this process has a controlling terminal: /dev/tty opens only then (ENXIO otherwise).
function hasTerminal(): boolean {
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
}

// The command runs on this process's streams, a signal to this process goes on to it, and this
// process ends as the command did. A listener is on from before the take until the record is
// released, since a signal arriving while this process listens for none ends it by the default
// action, the lock held. The take and the runs line are one synchronous stretch, so a signal
// during them is noted and served once the loop turns, before the command starts.
async function runLocked(dir: string, run: Run): Promise<void> {
  const { name, owner, program, args } = run;
  // A terminal delivers Ctrl+C's SIGINT to the foreground group the command shares with this
  // process, so a forwarded copy would reach it twice, which turns a test runner's graceful stop
  // into a forced one. Without a terminal the signal reached this process alone. SIGHUP goes on
  // all the same: a hangup reaches the session leader alone when this process is it.
  const terminal = hasTerminal();
  // The command as one line, for its record and the runs line. It runs as given.
  const commandLine = oneLine([program, ...args].join(" "));
  const noted: { signal: NodeJS.Signals | null } = { signal: null };
  const note = (signal: NodeJS.Signals): void => {
    noted.signal = signal;
  };
  for (const signal of SIGNALS) process.on(signal, note);
  const holder = acquire(dir, name, owner, commandLine);
  step(`${name} runs ${commandLine}`);
  await new Promise<void>((resolve) => setImmediate(resolve));
  if (noted.signal !== null) {
    step(`the run ended by ${noted.signal} before the command started`);
    closeRun(dir, name, holder);
    for (const signal of SIGNALS) process.off(signal, note);
    endBySignal(noted.signal);
  }
  const failedToStart = (error: unknown): never => {
    if (release(dir, name, holder)) step(`${name} released`);
    else emit(2, `warning: ${name}'s record was gone before this run released it`);
    return broken(`${oneLine(program)} did not start`, [oneLine(reasonOf(error))], FIX_NEXT);
  };
  let child: ChildProcess;
  try {
    child = spawn(program, args, { stdio: "inherit" });
  } catch (error) {
    return failedToStart(error);
  }
  const forward = (signal: NodeJS.Signals): void => {
    if (!terminal || signal !== TERMINAL_SIGNAL) child.kill(signal);
  };
  for (const signal of SIGNALS) process.on(signal, forward);
  for (const signal of SIGNALS) process.off(signal, note);
  child.on("error", failedToStart);
  child.on("exit", (status, signal) => {
    step(signal === null ? `the command exited ${status ?? 1}` : `the command ended by ${signal}`);
    closeRun(dir, name, holder);
    for (const each of SIGNALS) process.off(each, forward);
    if (signal !== null) endBySignal(signal);
    process.exit(status ?? 1);
  });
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

async function main(argv: string[]): Promise<void> {
  const options = parseOptions(argv);
  const { command } = options;
  if (command.kind === "run") await runLocked(options.dir, command);
  else status(options.dir);
}

await main(process.argv.slice(2));
