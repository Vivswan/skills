// One daemon per session, started by that session as a background task, polls a source for the
// targets the session watches, delivers each poll's alerts as one message where the session has
// an inbox, and keeps its notes in the events log. A source script imports `runEvents` and calls
// it at top level; this module is the whole CLI and the daemon for that source: the control
// socket, the delivery, the events log, the saved state, and the schedule. What a target is, how
// it is read, and what its events say is the source's.
//
// A child of the session is rendered as plain text; a detached process is a cross-session sender
// whose frames the session holds, which is why the CLI never starts the daemon.

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, chmodSync, rmSync, unlinkSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  deliver,
  envelope,
  type InboxFrame,
  isProcessAlive,
  type Mode,
  pidOf,
  startToken,
} from "./inbox.mts";
import {
  appendEvents,
  type Event,
  type Files,
  type Level,
  loadState,
  noTargets,
  type Owner,
  ownerFiles,
  pathPresent,
  RuntimeDirError,
  readEventsSince,
  runtimeDir,
  type State,
  StateFileError,
  saveState,
} from "./state.mts";

export type { Event, Level } from "./state.mts";

// --- the source contract -------------------------------------------------------

/** A command-line mistake, in the daemon's own arguments or in a target a source refuses, exit 2: the usage block names it, the command forms, and the way out, `rerun with --help` unless the error says another. */
export class UsageError extends Error {
  constructor(
    message: string,
    readonly next = "rerun with --help",
  ) {
    super(message);
  }
}

/**
 * What a source hands the daemon for one event; the daemon numbers and stamps it. The text is the
 * source's own words about the polled system (identifiers, counts, states, URLs), never text
 * quoted from it: a message is user-role text in the owner's session, with no data channel. The
 * level, `alert` unless the source says `note`, decides whether the event is delivered (`Level`).
 */
export type EventInput = { kind: string; text: string; url: string; level?: Level } & Record<
  string,
  unknown
>;

export interface Io {
  /** A line in the daemon's log, the first place to read when something is off. */
  log(line: string): void;
}

export interface PollResult {
  /** This poll's events, alerts and notes alike, in the order the daemon numbers them. */
  events: EventInput[];

  /** Something is still moving (CI pending, an event this poll): the next poll comes after `interval`. A quiet poll doubles the wait, up to `idleInterval`. */
  busy: boolean;
}

export interface Source<Target extends object> {
  /** `[a-z0-9-]{1,40}`: the file stems, the envelope's from-name, the msg_id prefix, the closing line. */
  name: string;

  /** Seconds between polls while busy, and the default of `--interval`; floor 1, cap 86400. */
  interval: number;

  /** The longest wait between polls: a quiet poll doubles the wait, up to this; defaults to `interval`. */
  idleInterval?: number;

  /** The source's own lines in `--help`, between the shared flags and the `serves:` and `files:` lines: the target's forms and the source's own flags after `watch`. */
  usage?: string[];

  /** The script a user runs for this source, when the running file is another (a bundle built from it): the usage line and the start command name it. Defaults to the running file. */
  entry?: string;

  /** The process that runs this source as a bundle and waits on it, when one does: a `--pid` naming it names the daemon itself. */
  wrapperPid?: number;

  /** The arguments after `watch`, the target text first and the source's own flags after it; throws UsageError. */
  parseTarget(args: string[]): Target;

  /**
   * One read of every target, keyed by the text the user typed. A source writes its cursor onto
   * each target object, on the way to returning: a poll that throws is a failed poll, and
   * nothing it changed is saved. Three failures in a row are one `trouble` event.
   */
  poll(targets: Record<string, Target>, io: Io): Promise<PollResult>;

  /** Lines `status` prints under a target, what stands right now (a standing alert each); without it the target line stands alone. */
  summary?(target: Target): string[];

  /**
   * `unwatch` of a text that is no target's key: the source's own narrower removal, for a source
   * whose target is a set (one agent of a fleet). Applies it in place to whatever the text matches,
   * in any target, and says whether it matched.
   */
  unwatchPart?(targets: Record<string, Target>, text: string): boolean;
}

/** Runs the CLI for `source` on this process's arguments; the source script's one call. */
export function runEvents<Target extends object>(source: Source<Target>): void {
  main(source, process.argv.slice(2), source.entry ?? process.argv[1] ?? "source.mts").then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(closing("broken", blockOf(errorText(error))));
      process.exitCode = 1;
    },
  );
}

// --- constants ---------------------------------------------------------------------

// A source's name goes into an envelope attribute and the file stems, so it is letters, digits, and dashes alone.
const NAME_PATTERN = /^[a-z0-9-]{1,40}$/;

// A file sink's --id is the stem of its files: one path segment, no leading dot, room left for the suffixes.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

// The floor of every poll interval, as `--help` prints it.
const MIN_INTERVAL_SECONDS = 1;

// The column a step line's fact starts in: the longest label, `last event`, and two spaces.
const LABEL_WIDTH = 12;

// A day: past that, the poll timer's milliseconds overflow the 32-bit timer and fire at once.
const MAX_INTERVAL_SECONDS = 86_400;

// What `wait` blocks for without --timeout; past it the reader gets exit 4 and the unchanged cursor.
const DEFAULT_WAIT_TIMEOUT_SECONDS = 1800;

// Failures in a row that make one `trouble` event; fewer are log lines alone.
const MAX_CONSECUTIVE_POLL_FAILURES = 3;

// Between a `wait`'s rereads of the log; each tick also notices a daemon that stopped.
const WAIT_TICK_MS = 1000;

// The owner's end is noticed between polls, so a finished session does not leave a poller behind for the rest of a long idle interval.
const OWNER_CHECK_MS = 1000;

// How long a stopping daemon waits for a connection accepted before the stop to say what it wants (it is refused), before the connection is cut so the process can end.
const SILENT_CLIENT_GRACE_MS = 1000;

// The receiver drops a second frame from one sender within the same second; a poll triggered by `watch` right after another waits this long before its message goes out.
const DEFAULT_DELIVERY_GAP_MS = 1100;

// A timer's delay is a 32-bit count of milliseconds; past it the timer fires at once.
const MAX_TIMER_MS = 2_147_483_647;

// Linux allows 108 bytes for a Unix socket path and macOS 104; a longer one fails at bind.
const SOCKET_PATH_MAX = 104;

// The reply to a command a stopping daemon refuses, and the error of the watch its stop cut short.
const STOPPING = { error: "daemon stopping", next: "retry" } as const;

/** A watch queued behind a poll the shutdown drained: it is answered with the stopping reply. */
class StoppingError extends Error {
  constructor() {
    super(STOPPING.error);
  }
}

// A daemon owned by its own process, or by the wrapper that lives as long as it does, would never end.
const SELF_OWNED = "--pid names this very process";

/** A read or a write the tool could not make: the block names it, and the way out when there is one; exit 2. */
class ToolingError extends Error {
  constructor(
    message: string,
    readonly next?: string,
  ) {
    super(message);
  }
}

/** What a run ends on. */
interface Verdict {
  readonly fact: string;
  readonly detail?: readonly string[];
  readonly next?: string;
}

/** No daemon answered: the block names the socket and the command that starts one; exit 3. */
class NoDaemonError extends Error {
  constructor(readonly verdict: Verdict) {
    super(verdict.fact);
  }
}

function usage(message: string, next?: string): never {
  throw new UsageError(message, next);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function closing(word: "ok" | "broken" | "usage", verdict: Verdict): string {
  const lines = [`${word}: ${verdict.fact}`];
  for (const line of verdict.detail ?? []) lines.push(`  ${line}`);
  if (verdict.next !== undefined) lines.push(`next: ${verdict.next}`);
  return lines.join("\n");
}

function stepLine(label: string, fact: string): string {
  return `${label.padEnd(LABEL_WIDTH)}${fact}`;
}

/** A message of several lines as a block: the first line is the fact, the rest the detail, their own indent dropped. */
function blockOf(message: string): Verdict {
  const [fact = "", ...rest] = message.split("\n");
  return { fact, detail: rest.map((line) => line.trimStart()) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

/** `pathPresent` for a command: a path it cannot read is this command's tooling error, named. */
function presentOrToolingError(path: string): boolean {
  try {
    return pathPresent(path);
  } catch (error) {
    throw new ToolingError(`${path}: ${errorText(error)}`);
  }
}

/**
 * How the inbox at `inbox` is unreachable, or null while a socket is there: "is gone", or "cannot
 * be read: <error>" for EACCES or ELOOP, which is never read as gone. Either way the session gets
 * the same recovery guidance, since no message reaches it until it is restarted.
 */
function howInboxUnreachable(inbox: string): string | null {
  try {
    return pathPresent(inbox) ? null : "is gone";
  } catch (error) {
    return `cannot be read: ${errorText(error)}`;
  }
}

/**
 * What every command works from. `entry` is the source script as the user runs it: the usage line
 * and the start command name it.
 */
interface Context<Target extends object> {
  source: Source<Target>;
  entry: string;
  dir: string;
}

// --- usage and arguments ----------------------------------------------------------

/** The command forms, as the help and every usage block print them. */
function synopsis(entry: string): string[] {
  return [
    `${entry} <command> [options]`,
    "  daemon [--interval <s>] [--mode bypass|prompting] [--id <name> [--pid <pid>]]",
    "  watch <target> [the source's flags] [--id <name>]",
    "  unwatch <target> | --all [--id <name>]",
    "  wait [--since <id>] [--timeout <s>] [--id <name>]",
    "  poll | status | stop [--id <name>]",
  ];
}

function usageText(entry: string, source: Source<object>): string {
  const [first = "", ...forms] = synopsis(entry);
  return [
    `usage: ${first}`,
    ...forms,
    "  --id <name>        a file-sink daemon for an agent without an inbox",
    "  --pid <pid>        daemon, with --id: the daemon ends with that process",
    "  --mode <mode>      daemon: the session's permission mode, in the envelope (default: bypass)",
    `  --interval <s>     daemon: the busy poll interval, ${MIN_INTERVAL_SECONDS} to ${MAX_INTERVAL_SECONDS} (default: ${source.interval})`,
    "  --since <id>       wait: the events after this id (default: the last one)",
    `  --timeout <s>      wait: gives up after this long, exit 4 (default: ${DEFAULT_WAIT_TIMEOUT_SECONDS})`,
    "  --help, -h         this help, from any position on the line",
    ...(source.usage ?? []),
    "serves: the Claude Code session named by CLAUDE_CODE_MESSAGING_SOCKET, and exits with it",
    `files:  <dir>/<pid>-<start>.${source.name}.{state.json,events.jsonl,log} for a session`,
    `        <dir>/<pid>.${source.name}.sock, its control socket`,
    `        <dir>/<id>.${source.name}.* for a file sink`,
    "        <dir> is $SESSION_EVENTS_DIR, else $XDG_RUNTIME_DIR/session-events,",
    "        else $CLAUDE_CODE_TMPDIR/session-events-<uid>, else <os tmpdir>/session-events-<uid>,",
    "        else /tmp/session-events-<uid>",
    "prints: one message per poll with alerts, in the envelope the skill page shows, from uds:<socket>",
    "        wait: the new events as JSON lines, then cursor: <id>",
    "        status and daemon: one line per fact",
    "        watch, unwatch, poll, stop: a closing block, ok or broken",
    "        a wrong invocation: a usage block",
    "exits:  0  ok, a stop with no daemon running and a second daemon start included",
    "        1  an error no other row names",
    "        2  usage, a daemon's refusal, an unsupported platform, or a bad source, state file, or dir",
    "        3  no daemon answers, or it stopped under wait: the socket and the start command follow",
    "        4  wait alone: the timeout passed with no newer line",
  ].join("\n");
}

function parsePositiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
    usage(`${flag} must be a positive whole number, got: ${value}`);
  }
  return Number(value);
}

/** A whole number, zero included; `what` names the flag or variable in the usage error. */
function parseWholeNumber(value: string, what: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    usage(`${what} must be a whole number, got: ${value}`);
  }
  return Number(value);
}

/** The gap between two messages to one inbox: the default, or SESSION_EVENTS_DELIVERY_GAP_MS, which a test harness whose fake inbox drops nothing sets to 0. */
function deliveryGapMs(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_DELIVERY_GAP_MS;
  const gap = parseWholeNumber(value, "SESSION_EVENTS_DELIVERY_GAP_MS");
  if (gap > MAX_TIMER_MS) {
    usage(`SESSION_EVENTS_DELIVERY_GAP_MS must be at most ${MAX_TIMER_MS} ms, got: ${value}`);
  }
  return gap;
}

/** Removes `--<name> <value>` from `args` and returns the value. */
function takeValue(args: string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined || value.startsWith("--")) usage(`--${name} needs a value`);
  args.splice(at, 2);
  return value;
}

function takeFlag(args: string[], name: string): boolean {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
}

/** What is left once a command's own options are taken: another flag is unknown, and so is an extra positional. */
function positionals(args: string[], allowed: number): string[] {
  const flag = args.find((arg) => arg.startsWith("--"));
  if (flag !== undefined) usage(`unknown option: ${flag}`);
  if (args.length > allowed) usage(`unexpected extra argument: ${args[allowed]}`);
  return args;
}

/**
 * The CLI and the daemon resolve the same owner from the same environment, so they name the same
 * files: the session whose inbox CLAUDE_CODE_MESSAGING_SOCKET names, or the `--id` of a file sink.
 */
function resolveOwner(
  id: string | undefined,
  pidValue: string | undefined,
  wrapperPid: number | undefined = undefined,
  env: NodeJS.ProcessEnv = process.env,
): Owner {
  const pid = parsePositiveInt(pidValue, "--pid") ?? null;
  // `--pid $$` from a shell that execs the daemon as its last command names the daemon itself, or the wrapper that runs it as a bundle.
  if (pid !== null && (pid === process.pid || pid === wrapperPid)) {
    usage(SELF_OWNED, "pass the agent's own pid");
  }
  if (id !== undefined) {
    if (!ID_PATTERN.test(id)) usage(`--id must be a name of letters, digits, . _ or -, not ${id}`);
    if (/^\d+$/.test(id))
      usage("--id must not be all digits: a session's files are keyed by its pid");
    return { id, inbox: null, pid, start: null };
  }
  const inbox = env.CLAUDE_CODE_MESSAGING_SOCKET;
  if (!inbox) {
    usage(
      "CLAUDE_CODE_MESSAGING_SOCKET is unset, so this session has no inbox to deliver to",
      "pass --id <name> to run a file-sink daemon instead",
    );
  }
  if (pid !== null) {
    usage(
      "--pid applies to --id\na session's daemon ends with the session",
      "drop --pid, or add --id <name> for a file sink",
    );
  }
  const sessionPid = parsePositiveInt(env.CLAUDE_PID, "CLAUDE_PID") ?? pidOf(inbox);
  if (sessionPid === null) {
    usage(
      "the session's pid is unknown: the inbox is not <pid>.sock and CLAUDE_PID is unset",
      "set CLAUDE_PID to the session's pid",
    );
  }
  return { id: null, inbox, pid: sessionPid, start: startToken(sessionPid, inbox) };
}

function describeOwner(owner: Owner): string {
  return owner.id === null ? `session ${owner.pid}` : `file sink ${owner.id}`;
}

function filesOf(ctx: Context<object>, owner: Owner): Files {
  const files = ownerFiles(ctx.dir, owner, ctx.source.name);
  if (Buffer.byteLength(files.socket) > SOCKET_PATH_MAX) {
    usage(
      `the socket path ${files.socket} is longer than the ${SOCKET_PATH_MAX} bytes this tool allows`,
      "use a shorter --id or SESSION_EVENTS_DIR",
    );
  }
  return files;
}

/** What a session whose inbox socket is unreachable (`state`: "is gone", or "cannot be read: <error>") is told: the harness listens on a path nothing can connect to, and a file sink, an owner with a state of its own, still reaches it. */
function inboxGoneText(
  ctx: Context<object>,
  owner: Owner,
  watched: string[],
  state: string,
): string {
  // The files carry the source name already, and a socket path has a length to keep.
  const sink = `sink-${owner.pid}`;
  const lines = [
    `the inbox of ${describeOwner(owner)}, ${owner.inbox}, ${state}`,
    "no message can reach this session until it is restarted",
    "until then run a file sink as a background task and watch each target again under it",
  ];
  if (watched.length > 0) lines.push(`with the flags it was given: ${watched.join(", ")}`);
  lines.push(
    "then read it with wait as a background task, each from the cursor the one before printed",
    `bun "${ctx.entry}" daemon --id ${sink} --pid ${owner.pid}`,
    `bun "${ctx.entry}" watch <target> --id ${sink}`,
    `bun "${ctx.entry}" wait --id ${sink} --since 0`,
  );
  return lines.join("\n");
}

function startCommand(ctx: Context<object>, owner: Owner): string {
  return `bun "${ctx.entry}" daemon${owner.id === null ? "" : ` --id ${owner.id}`}`;
}

/** The exit-3 verdict: the fact, the socket nothing answered on, and the command that starts a daemon. */
function noDaemon(ctx: Context<object>, owner: Owner, files: Files, fact: string): NoDaemonError {
  return new NoDaemonError({
    fact,
    detail: [`socket ${files.socket}`, "start one as a background task of this session"],
    next: startCommand(ctx, owner),
  });
}

// --- control protocol --------------------------------------------------------

type Command =
  | { cmd: "watch"; key: string; target: unknown }
  | { cmd: "unwatch"; key: string | null }
  | { cmd: "poll" }
  | { cmd: "status" }
  | { cmd: "stop" };

interface Status {
  pid: number;
  lastEventId: number;
  targets: Array<{ key: string; summary: string[] }>;
}

type Reply =
  | { ok: true; events?: number; watched?: number; status?: Status }
  | { ok: false; error: string; next?: string };

async function connectOnce(path: string): Promise<Socket> {
  const socket = connect(path);
  await once(socket, "connect");
  return socket;
}

// The first line a socket carries; the connection closing first is the error the message names.
// Framed by hand: node:readline on a bun client socket emits close before a reply that arrives
// after a delay, so it cannot read a daemon's answer.
function firstLine(socket: Socket, closedEarly: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    socket.setEncoding("utf-8");
    const onData = (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      socket.off("data", onData);
      resolve(buffer.slice(0, newline));
    };
    socket.on("data", onData);
    socket.once("close", () => reject(new ToolingError(closedEarly)));
    socket.once("error", reject);
  });
}

function isNobodyListening(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ECONNREFUSED";
}

/** The reply of the owner's daemon, or null when none answers on its socket. */
async function requestIfRunning(files: Files, command: Command): Promise<Reply | null> {
  let socket: Socket;
  try {
    socket = await connectOnce(files.socket);
  } catch (error) {
    if (isNobodyListening(error)) return null;
    throw error;
  }
  socket.write(`${JSON.stringify(command)}\n`);
  try {
    return JSON.parse(
      await firstLine(socket, "the daemon closed the connection without a reply"),
    ) as Reply;
  } finally {
    socket.destroy();
  }
}

function unwrap(reply: Reply): Reply & { ok: true } {
  if (!reply.ok) throw new ToolingError(`daemon: ${reply.error}`, reply.next);
  return reply;
}

// --- CLI commands -------------------------------------------------------------

// The CLI never starts the daemon: a child of the CLI would outlive it detached, and a detached
// process is a cross-session sender whose frames the session holds for approval.
async function request(ctx: Context<object>, owner: Owner, command: Command): Promise<Reply> {
  const files = filesOf(ctx, owner);
  const reply = await requestIfRunning(files, command);
  if (reply === null) {
    throw noDaemon(
      ctx,
      owner,
      files,
      `no ${ctx.source.name} daemon answers for ${describeOwner(owner)}`,
    );
  }
  return reply;
}

async function watch<Target extends object>(ctx: Context<Target>, args: string[]): Promise<number> {
  const owner = resolveOwner(takeValue(args, "id"), undefined);
  const key = args[0];
  if (key === undefined || key.startsWith("--")) usage("watch needs a target");
  const target = ctx.source.parseTarget(args);
  const reply = unwrap(await request(ctx, owner, { cmd: "watch", key, target }));
  console.log(
    closing("ok", {
      fact: `watching ${key} for ${describeOwner(owner)}`,
      detail: [`${plural(reply.watched ?? 0, "target")} watched`],
    }),
  );
  return 0;
}

async function unwatch(ctx: Context<object>, args: string[]): Promise<number> {
  const owner = resolveOwner(takeValue(args, "id"), undefined);
  const all = takeFlag(args, "all");
  const [key] = positionals(args, 1);
  if (all && key !== undefined) usage("--all takes no target");
  if (!all && key === undefined) usage("missing <target> or --all");
  unwrap(await request(ctx, owner, { cmd: "unwatch", key: all ? null : (key as string) }));
  console.log(
    closing("ok", { fact: `unwatched ${all ? "everything" : key} for ${describeOwner(owner)}` }),
  );
  return 0;
}

async function poll(ctx: Context<object>, args: string[]): Promise<number> {
  const owner = resolveOwner(takeValue(args, "id"), undefined);
  positionals(args, 0);
  const reply = unwrap(await request(ctx, owner, { cmd: "poll" }));
  console.log(closing("ok", { fact: `polled, ${plural(reply.events ?? 0, "event")}` }));
  return 0;
}

async function stop(ctx: Context<object>, args: string[]): Promise<number> {
  const owner = resolveOwner(takeValue(args, "id"), undefined);
  positionals(args, 0);
  const reply = await requestIfRunning(filesOf(ctx, owner), { cmd: "stop" });
  if (reply === null) {
    console.log(closing("ok", { fact: `no daemon running for ${describeOwner(owner)}` }));
    return 0;
  }
  unwrap(reply);
  console.log(closing("ok", { fact: "daemon stopped" }));
  return 0;
}

async function status(ctx: Context<object>, args: string[]): Promise<number> {
  const owner = resolveOwner(takeValue(args, "id"), undefined);
  positionals(args, 0);
  const files = filesOf(ctx, owner);
  const reply = unwrap(await request(ctx, owner, { cmd: "status" })).status as Status;
  const last = readEventsSince(files, reply.lastEventId - 1).at(-1);
  const lines = [
    stepLine("daemon", `running, pid ${reply.pid}, for ${describeOwner(owner)}`),
    stepLine("socket", files.socket),
    stepLine("log", files.log),
    stepLine("events", files.events),
    stepLine("targets", String(reply.targets.length)),
  ];
  for (const { key, summary } of reply.targets) {
    lines.push(`  ${key}`, ...summary.map((line) => `    ${line}`));
  }
  if (last) {
    lines.push(stepLine("last event", `#${last.id} at ${last.at} ${last.kind}`));
    lines.push(`  ${last.text.split("\n")[0]}`);
  } else {
    lines.push(stepLine("last event", "none"));
  }
  console.log(lines.join("\n"));
  return 0;
}

/** `--since` as a whole number, 0 included; undefined when absent. */
function parseSince(value: string | undefined): number | undefined {
  return value === undefined ? undefined : parseWholeNumber(value, "--since");
}

/**
 * The events past `since` once a poll appends them, or why none came: the daemon stopped, or the
 * deadline passed. A daemon stopped under a running wait: the log it was reading will never grow,
 * and the reader needs the no-daemon exit now, not at the timeout. The log is read once more
 * first: the daemon's last poll may have appended in the same second it stopped.
 */
async function followLog(
  files: Files,
  daemonPid: number,
  since: number,
  timeoutMs: number,
): Promise<Event[] | "stopped" | "timeout"> {
  const deadline = Date.now() + timeoutMs;
  let alive = true;

  for (;;) {
    const events = readEventsSince(files, since);
    if (events.length > 0) return events;
    if (!alive) return "stopped";

    const remaining = deadline - Date.now();
    if (remaining <= 0) return "timeout";

    await sleep(Math.min(WAIT_TICK_MS, remaining));
    alive = presentOrToolingError(files.socket) && isProcessAlive(daemonPid);
  }
}

async function wait(ctx: Context<object>, args: string[]): Promise<number> {
  const owner = resolveOwner(takeValue(args, "id"), undefined);
  const sinceValue = takeValue(args, "since");
  const timeoutSeconds =
    parsePositiveInt(takeValue(args, "timeout"), "--timeout") ?? DEFAULT_WAIT_TIMEOUT_SECONDS;
  positionals(args, 0);
  const sinceArg = parseSince(sinceValue);

  const files = filesOf(ctx, owner);
  // A wait with no daemon would block for its whole timeout on a log nothing appends to.
  const daemon = unwrap(await request(ctx, owner, { cmd: "status" })).status as Status;
  const since = sinceArg ?? daemon.lastEventId;
  const followed = await followLog(files, daemon.pid, since, timeoutSeconds * 1000);

  if (followed === "stopped") {
    console.log(`cursor: ${since}`);
    throw noDaemon(
      ctx,
      owner,
      files,
      `the ${ctx.source.name} daemon for ${describeOwner(owner)} stopped while this wait was running`,
    );
  }

  if (followed === "timeout") {
    console.log(`no event after ${timeoutSeconds} s`);
    console.log(`cursor: ${since}`);
    return 4;
  }

  for (const event of followed) console.log(JSON.stringify(event));
  console.log(`cursor: ${(followed.at(-1) as Event).id}`);
  return 0;
}

async function daemon<Target extends object>(
  ctx: Context<Target>,
  args: string[],
): Promise<number> {
  const wrapperPid = ctx.source.wrapperPid;
  const owner = resolveOwner(takeValue(args, "id"), takeValue(args, "pid"), wrapperPid);
  const interval = parsePositiveInt(takeValue(args, "interval"), "--interval");
  const mode = takeValue(args, "mode") ?? "bypass";
  positionals(args, 0);
  if (mode !== "bypass" && mode !== "prompting") {
    usage(`--mode must be bypass or prompting, got: ${mode}`);
  }
  if (
    interval !== undefined &&
    (interval < MIN_INTERVAL_SECONDS || interval > MAX_INTERVAL_SECONDS)
  ) {
    usage(
      `--interval must be ${MIN_INTERVAL_SECONDS} to ${MAX_INTERVAL_SECONDS} seconds, got: ${interval}`,
    );
  }
  const unreachable = owner.inbox === null ? null : howInboxUnreachable(owner.inbox);
  if (unreachable !== null) throw new ToolingError(inboxGoneText(ctx, owner, [], unreachable));
  const busy = interval ?? ctx.source.interval;
  const idle = Math.max(busy, ctx.source.idleInterval ?? busy);
  const schedule: Schedule = {
    busyInterval: busy,
    idleInterval: idle,
    deliveryGapMs: deliveryGapMs(process.env.SESSION_EVENTS_DELIVERY_GAP_MS),
  };
  return runDaemon(ctx, owner, filesOf(ctx, owner), schedule, mode);
}

// --- daemon -------------------------------------------------------------------

async function tryListen(path: string): Promise<Server | null> {
  const server = createServer();
  try {
    server.listen(path);
    await once(server, "listening");
    chmodSync(path, 0o600);
    return server;
  } catch (error) {
    if (errorCode(error) !== "EADDRINUSE") throw error;
    return null;
  }
}

/**
 * Binding the control socket is the single-instance rule for a session: a bind refused by a daemon
 * that answers means this one is the second, and it leaves; a socket file nobody answers on was
 * left by a daemon that died and is replaced, once. A second refusal after the replacement is
 * another start that bound first, and this one leaves too.
 */
async function bindControlSocket(
  path: string,
  log: (line: string) => void,
): Promise<Server | null> {
  const first = await tryListen(path);
  if (first !== null) return first;
  try {
    (await connectOnce(path)).destroy();
    log(`another daemon answers on ${path}, so this one exits`);
    return null;
  } catch (error) {
    if (!isNobodyListening(error)) {
      throw new ToolingError(`${path}: ${errorText(error)}`, "remove it");
    }
  }
  log(`replacing the stale control socket ${path}`);
  rmSync(path, { force: true });
  const second = await tryListen(path);
  if (second === null) log(`another start bound ${path} first, so this one exits`);
  return second;
}

function closingLine(name: string): string {
  return `automated notice from ${name}, no reply needed`;
}

/**
 * One poll's alerts as one message: the receiver drops a second frame from the same sender within
 * the same second, so a poll never sends two. Each alert is its text and its URL; a blank line
 * separates alerts, and the closing line comes once.
 */
function digest(name: string, events: Event[]): string {
  return `${events.map((event) => `${event.text}\n${event.url}`).join("\n\n")}\n${closingLine(name)}`;
}

/** The daemon's timing: seconds between polls while busy and at most while idle, and milliseconds between two messages to the inbox. */
interface Schedule {
  busyInterval: number;
  idleInterval: number;
  deliveryGapMs: number;
}

/** What a daemon runs with, fixed once its socket is bound and its state loaded. */
interface DaemonSetup<Target extends object> extends Schedule {
  source: Source<Target>;
  owner: Owner;
  files: Files;
  server: Server;
  state: State<Target>;
  mode: Mode;
  log: (line: string) => void;
  inboxGone: (watched: string[], state: string) => string;
}

/**
 * One daemon from its bound socket to its exit: the polls and their schedule, the delivery, the
 * control protocol, and the one shutdown.
 */
class Daemon<Target extends object> {
  private readonly source: Source<Target>;

  private readonly owner: Owner;

  private readonly files: Files;

  private readonly server: Server;

  private readonly state: State<Target>;

  private readonly busyInterval: number;

  private readonly idleInterval: number;

  private readonly deliveryGapMs: number;

  private readonly mode: Mode;

  private readonly log: (line: string) => void;

  private readonly inboxGoneText: (watched: string[], state: string) => string;

  private readonly silent = new Set<Socket>();

  private readonly ended = Promise.withResolvers<number>();

  private polling: Promise<number> | null = null;

  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  private ownerTimer: ReturnType<typeof setInterval> | null = null;

  private nextInterval: number;

  private failures = 0;

  private stopping = false;

  private inboxLost: string | null = null;

  private lastDeliveryAt = Date.now();

  private shuttingDown: Promise<void> | null = null;

  constructor(setup: DaemonSetup<Target>) {
    this.source = setup.source;
    this.owner = setup.owner;
    this.files = setup.files;
    this.server = setup.server;
    this.state = setup.state;
    this.busyInterval = setup.busyInterval;
    this.idleInterval = setup.idleInterval;
    this.deliveryGapMs = setup.deliveryGapMs;
    this.mode = setup.mode;
    this.log = setup.log;
    this.inboxGoneText = setup.inboxGone;
    this.nextInterval = setup.busyInterval;
  }

  private ownerGone(): boolean {
    return this.owner.pid !== null && !isProcessAlive(this.owner.pid);
  }

  /**
   * Why serving is over, or null: the owner's process ended, or its inbox socket is gone or cannot
   * be read. A daemon left polling for an inbox nothing can connect to would log every alert as
   * undelivered and reach nobody; stopping is the one signal left, since the harness reports a
   * background task that ended, with these last words.
   */
  private servingOver(): string | null {
    if (this.ownerGone()) return `${describeOwner(this.owner)} exited`;
    if (this.owner.inbox === null) return null;
    const unreachable = howInboxUnreachable(this.owner.inbox);
    if (unreachable === null) return null;
    this.inboxLost = unreachable;
    return `the inbox ${this.owner.inbox} ${unreachable}`;
  }

  /** The daemon's two fields win: a source field named id or at would renumber the log. */
  private number(inputs: EventInput[]): Event[] {
    return inputs.map(({ id: _id, at: _at, ...input }) => {
      this.state.lastEventId += 1;
      const event: Event = { id: this.state.lastEventId, at: new Date().toISOString(), ...input };
      this.log(`event #${event.id} ${event.kind}: ${event.text.split("\n")[0]}`);
      return event;
    });
  }

  /**
   * The log first, then the state: a daemon killed between the two restarts from a state whose
   * cursors predate the logged events and reads them again, so a crash re-sends at most one poll.
   * The other order would lose the events of that poll for good.
   */
  private commit(events: Event[]): void {
    appendEvents(this.files, events);
    saveState(this.files, this.state);
  }

  private async deliverDigest(events: Event[]): Promise<void> {
    const inbox = this.owner.inbox;
    if (inbox === null || events.length === 0) return;
    const gap = this.lastDeliveryAt + this.deliveryGapMs - Date.now();
    if (gap > 0) await sleep(gap);
    this.lastDeliveryAt = Date.now();
    const from = `uds:${this.files.socket}`;
    const frame: InboxFrame = {
      type: "user",
      message: {
        role: "user",
        content: envelope(from, this.source.name, this.mode, digest(this.source.name, events)),
      },
      from,
      from_name: this.source.name,
      from_mode: this.mode,
      msg_id: `${this.source.name}-${(events[0] as Event).id}-${randomUUID()}`,
    };
    try {
      await deliver(inbox, frame);
    } catch (error) {
      const ids = events.map((event) => `#${event.id}`).join(",");
      this.log(`delivery of ${ids} to ${inbox} failed: ${errorCode(error) ?? errorText(error)}`);
    }
  }

  /** A failed poll is a log line; the third in a row is one `trouble` event, delivered like an alert. */
  private async pollFailed(error: unknown): Promise<number> {
    this.failures += 1;
    this.log(`poll failed, ${this.failures} in a row: ${errorText(error)}`);
    if (this.failures !== MAX_CONSECUTIVE_POLL_FAILURES) return 0;
    const trouble = this.number([
      {
        kind: "trouble",
        text: `${this.source.name}: the last ${MAX_CONSECUTIVE_POLL_FAILURES} polls failed, see the daemon log`,
        url: this.files.log,
      },
    ]);
    this.commit(trouble);
    await this.deliverDigest(trouble);
    return trouble.length;
  }

  /**
   * Each polled target's cursor lands on the current map if the very object polled is still
   * there; one the source dropped (a merged PR) goes; one watched or replaced meanwhile stays as
   * the watch left it.
   */
  private landCursors(polled: Map<string, Target>, working: Record<string, Target>): void {
    for (const [key, original] of polled) {
      if (this.state.targets[key] !== original) continue;
      if (Object.hasOwn(working, key)) this.state.targets[key] = working[key] as Target;
      else delete this.state.targets[key];
    }
  }

  /**
   * The source works on a copy: a poll that throws has moved nothing, and a `watch` or `unwatch`
   * served while the poll ran is not undone when its cursors come back.
   */
  private async poll(): Promise<number> {
    let result: PollResult;
    const polled = new Map(Object.entries(this.state.targets));
    const working = structuredClone(this.state.targets);
    try {
      result = await this.source.poll(working, { log: this.log });
    } catch (error) {
      return this.pollFailed(error);
    }
    this.failures = 0;
    this.landCursors(polled, working);
    // A ramp, not a jump to idle: a merge or a review lands minutes after the last activity, with
    // nothing pending.
    this.nextInterval = result.busy
      ? this.busyInterval
      : Math.min(this.idleInterval, this.nextInterval * 2);
    const events = this.number(result.events);
    this.log(
      `poll: ${plural(events.length, "event")}, ${result.busy ? "busy" : "quiet"}, next in ${this.nextInterval} s`,
    );
    this.commit(events);
    // A note is in the log for `wait` and `status`; the owner's inbox hears only the alerts.
    await this.deliverDigest(events.filter((event) => event.level !== "note"));
    return events.length;
  }

  /**
   * close() refuses new connections and leaves accepted ones open; a client that connected and
   * never wrote would hold the process up past "daemon stopped" through its pending read.
   */
  private closeServer(): void {
    this.server.close();
    for (const client of this.silent) {
      client.setTimeout(SILENT_CLIENT_GRACE_MS, () => client.destroy());
    }
  }

  private removeSocket(): void {
    try {
      unlinkSync(this.files.socket);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        this.log(`could not remove ${this.files.socket}: ${errorText(error)}`);
      }
    }
  }

  /**
   * A poll in flight is drained first: released earlier, the socket would let a replacement daemon
   * start while this one still delivers and saves over the replacement's state.
   */
  private async endServing(reason: string): Promise<void> {
    this.stopping = true;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.ownerTimer) clearInterval(this.ownerTimer);
    if (this.polling) await this.polling.catch(() => {});

    saveState(this.files, this.state);
    // After the drain: the words name the targets and the last event as the final poll left them.
    if (this.inboxLost !== null) {
      const gone = blockOf(this.inboxGoneText(Object.keys(this.state.targets), this.inboxLost));
      console.error(
        closing("broken", {
          fact: gone.fact,
          detail: [
            ...(gone.detail ?? []),
            `events through #${this.state.lastEventId} are in ${this.files.events}`,
          ],
        }),
      );
    }
    this.closeServer();
    this.removeSocket();
    this.log(`daemon ${process.pid} stopped: ${reason}`);
    this.ended.resolve(0);
  }

  /** One shutdown, whoever asks first; a later stop waits for the same one. */
  private shutdown(reason: string): Promise<void> {
    this.shuttingDown ??= this.endServing(reason);
    return this.shuttingDown;
  }

  private schedulePoll(): void {
    if (this.stopping) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.runPoll().catch((error: unknown) => this.log(`poll crashed: ${errorText(error)}`));
    }, this.nextInterval * 1000);
  }

  /**
   * A poll asked for while one is in flight follows it: two watches queued behind one poll each
   * get their own read. Null: the daemon is stopping and nothing was read.
   */
  private runPoll(): Promise<number | null> {
    if (this.stopping) return Promise.resolve(null);
    if (this.polling) return this.polling.then(() => this.runPoll());
    const over = this.servingOver();
    if (over !== null) {
      void this.shutdown(over);
      return Promise.resolve(null);
    }
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.polling = this.poll().finally(() => {
      this.polling = null;
      this.schedulePoll();
    });
    return this.polling;
  }

  private async watchTarget(key: string, target: Target): Promise<Reply> {
    this.state.targets[key] = target;
    saveState(this.files, this.state);
    this.log(`watch ${key}`);
    if ((await this.runPoll()) === null) throw new StoppingError();
    return { ok: true, watched: Object.keys(this.state.targets).length };
  }

  /** A null key drops every target; a key that is no target's may name a part of one, which the source drops. */
  private async unwatchTarget(key: string | null): Promise<Reply> {
    if (key === null) {
      this.state.targets = noTargets();
    } else if (Object.hasOwn(this.state.targets, key)) {
      delete this.state.targets[key];
    } else if (this.source.unwatchPart === undefined) {
      throw new Error(`${key} is not watched`);
    } else {
      // A part is cut from a target a poll may be writing: once no poll is in flight, never under one.
      while (this.polling !== null) await this.polling.catch(() => null);
      if (!this.source.unwatchPart(this.state.targets, key)) {
        throw new Error(`${key} is not watched`);
      }
    }

    saveState(this.files, this.state);
    this.log(`unwatch ${key ?? "everything"}`);
    return { ok: true, watched: Object.keys(this.state.targets).length };
  }

  private currentStatus(): Status {
    return {
      pid: process.pid,
      lastEventId: this.state.lastEventId,
      targets: Object.entries(this.state.targets).map(([key, target]) => ({
        key,
        summary: this.source.summary?.(target) ?? [],
      })),
    };
  }

  /**
   * A connection accepted before the stop can still carry a command; work it would add has no
   * poll left to run it.
   */
  private async dispatch(command: Command): Promise<Reply> {
    if (this.stopping && command.cmd !== "status" && command.cmd !== "stop") {
      return { ok: false, ...STOPPING };
    }
    switch (command.cmd) {
      case "watch":
        return this.watchTarget(command.key, command.target as Target);
      case "unwatch":
        return this.unwatchTarget(command.key);
      case "poll":
        return { ok: true, events: (await this.runPoll()) ?? 0 };
      case "status":
        return { ok: true, status: this.currentStatus() };
      case "stop":
        await this.shutdown("stop command");
        return { ok: true };
    }
  }

  private async handleLine(line: string, socket: Socket): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.log("control: ignored a non-JSON frame");
      socket.end();
      return;
    }
    const frame = parsed as Partial<Command> & { type?: unknown };
    // The receiver of a delivery reports what became of it to the frame's `from`, this socket, as
    // a peer_message_status frame; the log is the one place it goes.
    if (typeof frame !== "object" || frame === null || typeof frame.cmd !== "string") {
      this.log(`control: ignored a frame of type ${String(frame?.type ?? "unknown")}`);
      socket.end();
      return;
    }
    let reply: Reply;
    try {
      reply = await this.dispatch(frame as Command);
    } catch (error) {
      reply =
        error instanceof StoppingError
          ? { ok: false, ...STOPPING }
          : { ok: false, error: errorText(error) };
      this.log(`control ${frame.cmd}: ${errorText(error)}`);
    }
    socket.end(`${JSON.stringify(reply)}\n`);
  }

  /** A connection is silent until its first line arrives; then it is answered and closes. */
  private accept(socket: Socket): void {
    this.silent.add(socket);
    socket.once("close", () => this.silent.delete(socket));
    firstLine(socket, "closed before a line").then(
      (line) => {
        this.silent.delete(socket);
        return this.handleLine(line, socket);
      },
      (error) => this.log(`control connection: ${errorText(error)}`),
    );
  }

  /** Serves until the shutdown, whoever asks for it; resolves with the exit code. */
  run(): Promise<number> {
    this.server.on("connection", (socket) => this.accept(socket));
    this.ownerTimer = setInterval(() => {
      if (this.stopping) return;
      const over = this.servingOver();
      if (over !== null) void this.shutdown(over);
    }, OWNER_CHECK_MS);
    process.on("SIGTERM", () => void this.shutdown("SIGTERM"));
    process.on("SIGINT", () => void this.shutdown("SIGINT"));
    // A restart with saved targets polls at once: what moved while the daemon was down is news.
    if (Object.keys(this.state.targets).length > 0) {
      this.runPoll().catch((error: unknown) => this.log(`poll crashed: ${errorText(error)}`));
    } else {
      this.schedulePoll();
    }
    return this.ended.promise;
  }
}

async function runDaemon<Target extends object>(
  ctx: Context<Target>,
  owner: Owner,
  files: Files,
  schedule: Schedule,
  mode: Mode,
): Promise<number> {
  const { source } = ctx;
  const { busyInterval, idleInterval } = schedule;
  const log = (line: string) => appendFileSync(files.log, `${new Date().toISOString()} ${line}\n`);
  const server = await bindControlSocket(files.socket, log);
  if (server === null) {
    console.log(
      closing("ok", {
        fact: `another ${source.name} daemon already serves ${describeOwner(owner)}`,
      }),
    );
    return 0;
  }
  let state: State<Target>;
  try {
    state = loadState<Target>(files);
  } catch (error) {
    server.close();
    rmSync(files.socket, { force: true });
    throw new ToolingError(
      errorText(error),
      error instanceof StateFileError ? error.next : undefined,
    );
  }
  const poll =
    busyInterval === idleInterval
      ? `every ${busyInterval} s`
      : `every ${busyInterval} s busy, doubling to ${idleInterval} s idle`;
  console.log(
    [
      stepLine("daemon", `${source.name}, pid ${process.pid}, for ${describeOwner(owner)}`),
      stepLine("socket", files.socket),
      stepLine("log", files.log),
      stepLine("poll", poll),
      stepLine("mode", mode),
    ].join("\n"),
  );
  log(
    [
      `${source.name} daemon ${process.pid} for ${describeOwner(owner)}`,
      `  socket ${files.socket}`,
      `  log ${files.log}`,
      `  poll ${poll}`,
      `  mode ${mode}`,
    ].join("\n"),
  );
  return new Daemon({
    ...schedule,
    source,
    owner,
    files,
    server,
    state,
    mode,
    log,
    inboxGone: (watched, state) => inboxGoneText(ctx, owner, watched, state),
  }).run();
}

// --- entry ---------------------------------------------------------------------

function checkSource(source: Source<object>): void {
  if (!NAME_PATTERN.test(source.name)) {
    throw new ToolingError(`the source's name must match ${NAME_PATTERN}, got: ${source.name}`);
  }
  for (const [field, value] of [
    ["interval", source.interval],
    ["idleInterval", source.idleInterval ?? source.interval],
  ] as const) {
    if (!Number.isInteger(value) || value < MIN_INTERVAL_SECONDS || value > MAX_INTERVAL_SECONDS) {
      throw new ToolingError(
        `the source's ${field} must be a whole number of seconds, ${MIN_INTERVAL_SECONDS} to ${MAX_INTERVAL_SECONDS}, got: ${value}`,
      );
    }
  }
}

export async function main<Target extends object>(
  source: Source<Target>,
  argv: string[],
  entry: string,
): Promise<number> {
  const [command, ...args] = argv;
  try {
    checkSource(source);
    if (process.platform === "win32") {
      throw new ToolingError(
        "Windows is not supported\nits inboxes require an auth token this tool does not send",
      );
    }
    if (argv.includes("--help") || argv.includes("-h")) {
      console.log(usageText(basename(entry), source));
      return 0;
    }
    if (command === undefined) usage("missing <command>");
    const ctx: Context<Target> = { source, entry, dir: runtimeDir() };
    switch (command) {
      case "daemon":
        return await daemon(ctx, args);
      case "watch":
        return await watch(ctx, args);
      case "unwatch":
        return await unwatch(ctx, args);
      case "wait":
        return await wait(ctx, args);
      case "poll":
        return await poll(ctx, args);
      case "status":
        return await status(ctx, args);
      case "stop":
        return await stop(ctx, args);
      default:
        usage(`unknown command: ${command}`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      const block = blockOf(error.message);
      console.error(
        closing("usage", {
          fact: block.fact,
          detail: [...(block.detail ?? []), ...synopsis(basename(entry))],
          next: error.next,
        }),
      );
      return 2;
    }
    if (error instanceof ToolingError || error instanceof RuntimeDirError) {
      console.error(closing("broken", { ...blockOf(error.message), next: error.next }));
      return 2;
    }
    if (error instanceof NoDaemonError) {
      console.error(closing("broken", error.verdict));
      return 3;
    }
    throw error;
  }
}
