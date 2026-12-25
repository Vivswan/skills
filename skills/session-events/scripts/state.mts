// The daemon's files: one private runtime directory per user, and in it the control socket, the
// events log, the saved state, and the daemon's own log, each named by the owner and the source.

import {
  appendFileSync,
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * What the daemon does with an event: an `alert`, the default, is delivered as a message; a `note`
 * is numbered, logged, counted, and read by `wait` and `status`, never delivered. A source says
 * what is wrong as alerts and keeps the rest readable as notes.
 */
export type Level = "alert" | "note";

/** One line of the events log: `id` and `at` first, then the source's fields in its order. */
export type Event = {
  id: number;
  at: string;
  kind: string;
  text: string;
  url: string;
  level?: Level;
} & Record<string, unknown>;

/** Everything the daemon keeps between polls: the targets, each carrying its source's cursor, and the counter. */
export interface State<Target> {
  targets: Record<string, Target>;
  lastEventId: number;
}

/**
 * The daemon's one owner: the Claude Code session whose inbox it delivers to and whose pid ends
 * it, or a named file sink (`--id`) an agent without an inbox reads with `wait`, ended by `--pid` or `stop`.
 */
export interface Owner {
  /** A file sink's name from `--id`; null for a session. */
  id: string | null;

  /** The session's inbox socket, where the alerts go; null for a file sink. */
  inbox: string | null;

  /** The process whose end ends the daemon: the session's, or a file sink's `--pid`; null when nothing does. */
  pid: number | null;

  /** The session's start token: with the pid it names one session, since pids are reused. */
  start: string | null;
}

export interface Files {
  socket: string;
  events: string;
  state: string;
  log: string;
}

/**
 * `<pid>-<start>.<source>.{state.json,events.jsonl,log}` and `<pid>.<source>.sock` for a session;
 * `<id>.<source>.*` for a file sink. The start token in the stem is what keeps a recycled pid from
 * inheriting an earlier session's targets: it opens other files and finds them empty.
 */
export function ownerFiles(dir: string, owner: Owner, source: string): Files {
  const key = owner.id ?? String(owner.pid);
  const stem = join(dir, `${owner.id ?? `${owner.pid}-${owner.start}`}.${source}`);
  return {
    socket: join(dir, `${key}.${source}.sock`),
    events: `${stem}.events.jsonl`,
    state: `${stem}.state.json`,
    log: `${stem}.log`,
  };
}

/** No runtime directory, or a bad one named: the block names it and the way out; exit 2. */
export class RuntimeDirError extends Error {
  constructor(
    message: string,
    readonly next?: string,
  ) {
    super(message);
  }
}

/** A state file that is not the daemon's own shape: moving it aside starts fresh; exit 2. */
export class StateFileError extends Error {
  readonly next = "move it aside to start fresh";
}

/**
 * Whether a socket is reachable at `path`, following a link: a symlinked inbox is reachable only
 * while its target is there. ENOENT and ENOTDIR are absent. Any other error (EACCES, ELOOP) is
 * thrown, never read as absent.
 */
export function pathPresent(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

/** The ladder of candidates, the override first; a relative or multi-line override is refused outright. */
function runtimeDirCandidates(env: NodeJS.ProcessEnv, uid: number): string[] {
  const candidates: string[] = [];
  if (env.SESSION_EVENTS_DIR) {
    if (!isAbsolute(env.SESSION_EVENTS_DIR) || /[\r\n]/.test(env.SESSION_EVENTS_DIR)) {
      throw new RuntimeDirError(
        `SESSION_EVENTS_DIR must be an absolute path on one line, got: ${JSON.stringify(env.SESSION_EVENTS_DIR)}`,
      );
    }
    candidates.push(env.SESSION_EVENTS_DIR);
  }
  if (env.XDG_RUNTIME_DIR) candidates.push(join(env.XDG_RUNTIME_DIR, "session-events"));
  // Claude Code's own temp root, which os.tmpdir() does not read.
  if (env.CLAUDE_CODE_TMPDIR) {
    candidates.push(join(env.CLAUDE_CODE_TMPDIR, `session-events-${uid}`));
  }
  candidates.push(join(tmpdir(), `session-events-${uid}`), `/tmp/session-events-${uid}`);
  return candidates;
}

/** Makes `dir` this user's private directory, or says why it cannot be one. */
function claimPrivateDir(dir: string, uid: number): string | null {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== uid) {
      return `${dir}: not a directory owned by uid ${uid}`;
    }

    if ((stat.mode & 0o077) !== 0) chmodSync(dir, 0o700);
    return null;
  } catch (error) {
    return `${dir}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * One private directory per user, the ladder Claude Code uses for its own sockets. A candidate that
 * exists but belongs to someone else is skipped, never shared: the sockets inside it are open inboxes.
 * The override must be absolute: the daemon and the CLI are started from different directories,
 * and a relative one would name two sockets.
 */
export function runtimeDir(env: NodeJS.ProcessEnv = process.env): string {
  const uid = process.getuid?.() ?? 0;
  const refused: string[] = [];

  for (const dir of runtimeDirCandidates(env, uid)) {
    const refusal = claimPrivateDir(dir, uid);
    if (refusal === null) return dir;
    refused.push(refusal);
  }

  throw new RuntimeDirError(
    `no usable runtime directory\n${refused.join("\n")}`,
    "set SESSION_EVENTS_DIR to a private directory",
  );
}

/** An empty targets map. No prototype: a target typed as `__proto__` is a key like any other, not a setter. */
export function noTargets<Target>(): Record<string, Target> {
  return Object.create(null) as Record<string, Target>;
}

/**
 * The saved state, or an empty one on a fresh start. The log is appended before the state is
 * saved, so a daemon killed between the two left a line past the saved counter: the counter picks
 * up from the log's last id, and no id is ever used twice. A file that is not a state object is
 * refused by path.
 */
export function loadState<Target>(files: Files): State<Target> {
  const state = readSavedState<Target>(files);
  const logged = readEventsSince(files, 0).at(-1)?.id ?? 0;
  return { ...state, lastEventId: Math.max(state.lastEventId, logged) };
}

function readSavedState<Target>(files: Files): State<Target> {
  let text: string;
  try {
    text = readFileSync(files.state, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { targets: noTargets(), lastEventId: 0 };
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StateFileError(`${files.state} is not JSON`);
  }
  const state = parsed as Partial<State<Target>> | null;
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    throw new StateFileError(`${files.state} is not an object`);
  }
  return {
    targets: Object.assign(noTargets<Target>(), state.targets),
    lastEventId: state.lastEventId ?? 0,
  };
}

export function saveState(files: Files, state: State<unknown>): void {
  const tmp = `${files.state}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, files.state);
}

export function appendEvents(files: Files, events: Event[]): void {
  if (events.length === 0) return;
  // A crash mid-append leaves a line without its newline; the next line must not glue onto it.
  const prefix = endsWithoutNewline(files.events) ? "\n" : "";
  const lines = events.map((event) => `${JSON.stringify(event)}\n`).join("");
  appendFileSync(files.events, `${prefix}${lines}`, { mode: 0o600 });
}

function endsWithoutNewline(path: string): boolean {
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  if (size === 0) return false;
  const fd = openSync(path, "r");
  try {
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

/** Every logged event with an id above `sinceId`, oldest first. A line cut short by a crash is skipped. */
export function readEventsSince(files: Files, sinceId: number): Event[] {
  let text: string;
  try {
    text = readFileSync(files.events, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const events: Event[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed === "object" && parsed !== null && typeof (parsed as Event).id === "number") {
      const event = parsed as Event;
      if (event.id > sinceId) events.push(event);
    }
  }
  return events;
}
