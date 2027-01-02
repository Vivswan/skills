// What each agent of a fleet is waiting on, read from the JSONL transcripts Claude Code writes
// under `projects/` in its config dir. The state carries ids, names, tool names, and times only: the daemon's
// words land in the lead's session as user-role text, where a quoted tool result would read as
// something the owner wrote.

import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// The harness writes each queued notice as its own block of these elements; one quoted inside a teammate's envelope is text, not a notice.
const NOTICE_OPEN = "<task-notification>";

// The envelope text escapes nothing, so a block is read element by element from these tags, never by a span rule over the whole.
const NOTICE_CLOSE = "</task-notification>";

// A notice's body carries its task id in this element, as the harness writes it: one word, no nested tag.
const TASK_ID_OPEN = "<task-id>";

// A body without the close names no task, so nothing is finished for it.
const TASK_ID_CLOSE = "</task-id>";

// An absolute path inside a command or a prompt: quoted whole (a space inside stays), or bare after a separator; a drive letter and colon before the slash (`C:/x`) is no POSIX path.
const ABSOLUTE_PATH =
  /"(\/[^"]+)"|'(\/[^']+)'|`(\/[^`]+)`|(?<![^\s=(,:]|\b[A-Za-z]:)\/[^\s"'`;|&<>()]+/g;

// A path-valued field (`file_path`, `path`, `cwd`) is taken whole instead, so a space never cuts a path into a sibling worktree's root.
const PATH_FIELD = /path|dir|cwd/i;

// Distinct paths an agent named, the least recently named dropped past this: bounded state for a long transcript, and a path in current use never lapses.
const MAX_NAMED_PATHS = 1000;

// Each teammate envelope with its body: the regex locates, the parsed body decides; a body with a tag inside is text, never a notice, so it is not captured.
const TEAMMATE_ENVELOPE =
  /<\\?teammate-message\s[^>]*?teammate_id="([^"]+)"[^>]*>([^<]*)<\\?\/teammate-message>/g;

// The `status` a toolUseResult carries for an agent spawned to run beside its parent: a background task, or a teammate.
const SPAWN_STATUSES = new Set(["async_launched", "teammate_spawned"]);

// The `type` of the SendMessage body a teammate approves a shutdown request with, beside `approve: true`.
const SHUTDOWN_RESPONSE = "shutdown_response";

// `\n` as a byte, for the search over the raw buffer before it is decoded.
const NEWLINE = 0x0a;

/** The bytes one read of a transcript takes at a time: a fold holds one chunk and one line, never the file, so its peak memory is flat in the file's size. */
const READ_CHUNK_BYTES = 256 * 1024;

/**
 * A tool call with no result yet: mid-call, or killed with the agent. `taskId` is the name an Agent
 * call gives its child (what a TaskStop later takes), a TaskStop's own task_id, or a SendMessage's
 * `to`; null for every other tool. `timeoutMs` is the call's own `timeout` input, when it carries one.
 * `shutdown` marks a SendMessage that approves a shutdown request: Claude Code ends the agent's
 * process inside that call, so no result follows it.
 */
export interface PendingCall {
  tool: string;
  at: string;
  taskId: string | null;
  timeoutMs: number | null;
  shutdown: boolean;
}

/** A background job this agent launched, keyed by its task id, until its notice arrives. */
export interface Job {
  at: string;
}

/** An agent this one spawned, keyed by agentId, kept after it finished so a later poll still sees a stop. */
export interface Child {
  /** The name its Agent call gave, what a later TaskStop or SendMessage names it by; null when none was given. */
  name: string | null;

  /** The spawn; it never moves, since a name resolves to the latest spawn. */
  at: string;

  /** When its current run began: the spawn, or the message that resumed it. */
  since: string;

  /** Stopped is final (TaskStop); a finished child runs again when this agent messages it. */
  outcome: "running" | "finished" | "stopped";

  /** When the finish reached this agent; null while the child runs. */
  finishedAt: string | null;
}

/** What an agent's transcript says it is doing. */
export interface Activity {
  /** The newest timestamp seen, floored by the file's mtime once read from disk. */
  lastMovedAt: string | null;

  /** When the newest run began: the first assistant line after an input (a user text, a queued notice); null before any assistant line. */
  runSince: string | null;

  /** Whether an input arrived with no assistant line after it yet: the next one begins a new run. */
  runPending: boolean;

  /** Open until a message's last block says end_turn; a user line or a notice opens it again. */
  turn: "open" | "ended";

  /** Tool calls with no result yet, by tool_use_id; an injected text that is no notice clears them all, since it reached the agent before any result could. */
  pending: Record<string, PendingCall>;

  /** Background jobs launched here, by task id, until the notice naming each arrives. */
  jobs: Record<string, Job>;

  /** Agents spawned here, by agentId; a finished one stays, so a later poll still sees a stop. */
  children: Record<string, Child>;

  /** Successful TaskStops on a task id that is no job and no child here, by that exact id: a nested agent another agent spawned, stopped by the lead. */
  stops: Record<string, string>;

  /** Absolute paths named in this agent's tool-call inputs (never a result or a user text), resolved, each with the time of the newest call naming it, least recently named first: the worktrees it works in by its own commands. */
  named: Record<string, string>;

  /** Lines folded in; with `skipped`, every line read so far. */
  lines: number;

  /** Lines that were not a JSON object with a timestamp: counted, never fatal. */
  skipped: number;
}

/** Where the next read starts: bytes consumed through the last newline (the unfinished tail is read again), with the inode and size seen, so a replaced or shrunk file (any smaller size) is told from growth. */
export interface Cursor {
  offset: number;
  ino: number | null;
  size: number;
}

/** One transcript as the daemon remembers it between polls. */
export interface Transcript {
  cursor: Cursor;
  state: Activity;
}

/** The `agent-<agentId>.meta.json` beside a transcript; its mtime is the spawn time. */
export interface Sidecar {
  name: string | null;
  description: string | null;
  agentType: string | null;
  parentAgentId: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  toolUseId: string | null;
  spawnedAt: string;
}

/** A session's own transcript and the directory of its subagents' transcripts and sidecars. */
export interface SessionPaths {
  sessionFile: string;
  subagentsDir: string;
}

/** A JSON object, or null for anything else. */
function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** A string, or null for anything else. */
function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** A finite number, or null for anything else. */
function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * `path` by its real form when it exists, as written when it does not. Git and the daemon name a
 * worktree by its real path and an agent by the path it was given, and on macOS `/tmp` is a link
 * to `/private/tmp`: a named worktree, or a file in it, must compare equal to the row read from git.
 */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function parseRecord(text: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(text));
  } catch {
    return null;
  }
}

function timestampOf(line: Record<string, unknown>): string | null {
  const at = str(line.timestamp);
  if (at === null || Number.isNaN(Date.parse(at))) return null;
  return at;
}

// Timestamps are not monotonic: a queued attachment keeps its enqueue time, up to an hour behind
// its neighbours, so the newest wins and nothing moves the mark back.
function moveTo(state: Activity, at: string): void {
  if (state.lastMovedAt === null || Date.parse(at) > Date.parse(state.lastMovedAt)) {
    state.lastMovedAt = at;
  }
}

function initialActivity(): Activity {
  return {
    lastMovedAt: null,
    runSince: null,
    runPending: true,
    turn: "open",
    pending: {},
    jobs: {},
    children: {},
    stops: {},
    named: {},
    lines: 0,
    skipped: 0,
  };
}

/** The absolute paths one input string names: a path field's value whole, else each quoted or bare path in it. */
function namedPathsIn(text: string, field: string): string[] {
  const trimmed = text.trim();
  if (PATH_FIELD.test(field) && trimmed.startsWith("/")) return [trimmed];
  // A bare path in prose carries the sentence's punctuation; a quoted one carries nothing extra.
  return [...text.matchAll(ABSOLUTE_PATH)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? match[0].replace(/[.,:;]+$/, ""),
  );
}

// The worktree an agent works in shows up in its own tool calls (`git -C /abs/wt status`) before
// anything else does, and a tool call's input is the agent's own words, where a result or a user
// text is not. Each string is read under the field that holds it, an array under its parent's; a
// path named again moves to the newest position with the newer time.
function namePaths(state: Activity, input: unknown, at: string, field = ""): void {
  if (typeof input === "string") {
    for (const named of namedPathsIn(input, field)) {
      const path = realPath(resolve(named));
      delete state.named[path];
      state.named[path] = at;
      const paths = Object.keys(state.named);
      if (paths.length > MAX_NAMED_PATHS) delete state.named[paths[0] as string];
    }
  } else if (Array.isArray(input)) {
    for (const item of input) namePaths(state, item, at, field);
  } else if (typeof input === "object" && input !== null) {
    for (const [key, item] of Object.entries(input)) namePaths(state, item, at, key);
  }
}

/** The task id a notice's body names, trimmed; undefined without a closed `<task-id>` holding one word of text. */
function taskIdOf(body: string): string | undefined {
  const open = body.indexOf(TASK_ID_OPEN);
  if (open < 0) return undefined;
  const close = body.indexOf(TASK_ID_CLOSE, open);
  if (close < 0) return undefined;
  const id = body.slice(open + TASK_ID_OPEN.length, close).trim();
  return id === "" || id.includes("<") ? undefined : id;
}

/**
 * The task ids of the notices in `text`, in order, when the block is nothing but notices with
 * whitespace between; none otherwise. Read element by element, never by a pattern over the whole
 * block: a wildcard would backtrack across a closing tag, and the text can be megabytes.
 */
function noticeIdsOf(text: string): string[] {
  const ids: string[] = [];
  let rest = text.trim();
  while (rest !== "") {
    const close = rest.indexOf(NOTICE_CLOSE);
    if (!rest.startsWith(NOTICE_OPEN) || close < 0) return [];
    const body = rest.slice(NOTICE_OPEN.length, close);
    if (body.includes(NOTICE_OPEN)) return [];
    const id = taskIdOf(body);
    if (id !== undefined) ids.push(id);
    rest = rest.slice(close + NOTICE_CLOSE.length).trimStart();
  }
  return ids;
}

// The harness writes an idle notice as one bare JSON object whose top-level type says so; a nested
// field that spells the word, or a body that is not JSON, is not one.
function isIdleNotice(body: string): boolean {
  const notice = parseRecord(body.trim());
  return notice !== null && notice.type === "idle_notification";
}

/** The senders of the idle notifications in `text`, one per envelope whose body is one. */
function idleTeammatesOf(text: string): string[] {
  const names: string[] = [];
  for (const envelope of text.matchAll(TEAMMATE_ENVELOPE)) {
    if (isIdleNotice(envelope[2] as string)) names.push(envelope[1] as string);
  }
  return names;
}

// A name is rebound when an agent is respawned under it, and Claude Code resolves it to the latest
// spawn, so every lookup by name here does too, among the children of the asked-for outcome.
function childNamed(state: Activity, name: string, outcome?: Child["outcome"]): string | undefined {
  let found: string | undefined;
  let foundAt = Number.NEGATIVE_INFINITY;
  for (const [id, child] of Object.entries(state.children)) {
    if (child.name !== name || (outcome !== undefined && child.outcome !== outcome)) continue;
    const at = Date.parse(child.at);
    if (at < foundAt) continue;
    found = id;
    foundAt = at;
  }
  return found;
}

/** The one resolution of a task id to a child: an agentId as written, else the latest child spawned under that name. */
function childOf(state: Activity, taskId: string): string | undefined {
  if (Object.hasOwn(state.children, taskId)) return taskId;
  return childNamed(state, taskId);
}

// An idle notification names its sender, and a resumed elder may share the name with a later
// spawn: the running one is the sender.
// A finish lands on the running child of that name, else on the finished one: a child resumed by a
// sibling (its own transcript moves, this map does not) finishes again under a newer notice.
function finishChild(state: Activity, taskId: string, at: string): void {
  const id = Object.hasOwn(state.children, taskId)
    ? taskId
    : (childNamed(state, taskId, "running") ?? childNamed(state, taskId, "finished"));
  const child = id === undefined ? undefined : state.children[id];
  if (child === undefined || child.outcome === "stopped") return;
  child.outcome = "finished";
  // A queued notice keeps its enqueue time, so one read later may be stamped earlier: the finish is the latest.
  if (child.finishedAt === null || Date.parse(at) > Date.parse(child.finishedAt)) {
    child.finishedAt = at;
  }
}

function finishTask(state: Activity, taskId: string, at: string): void {
  delete state.jobs[taskId];
  finishChild(state, taskId, at);
}

// Claude Code resumes a finished teammate when it is sent a message, from its own transcript. A
// stopped one stays stopped: TaskStop is final.
function resumeChild(state: Activity, taskId: string, at: string): void {
  const id = childOf(state, taskId);
  const child = id === undefined ? undefined : state.children[id];
  if (child?.outcome !== "finished") return;
  child.outcome = "running";
  child.since = at;
  child.finishedAt = null;
}

// TaskStop takes a job id, an agentId, or the name given at spawn. An id this file never launched
// or spawned is still a stop by that id: the lead stopping an agent another agent spawned.
function stopTask(state: Activity, taskId: string, at: string): void {
  if (Object.hasOwn(state.jobs, taskId)) {
    delete state.jobs[taskId];
    return;
  }

  const id = childOf(state, taskId);
  if (id === undefined) state.stops[taskId] = at;
  else (state.children[id] as Child).outcome = "stopped";
}

/** The pending call a tool_use block opens, read off the tool's name and its input. */
function pendingCallOf(
  tool: string,
  input: Record<string, unknown> | null,
  at: string,
): PendingCall {
  let taskId: string | null = null;
  if (tool === "Agent") taskId = str(input?.name);
  if (tool === "TaskStop") taskId = str(input?.task_id);
  if (tool === "SendMessage") taskId = str(input?.to);

  const reply = tool === "SendMessage" ? record(input?.message) : null;
  const shutdown = reply?.type === SHUTDOWN_RESPONSE && reply.approve === true;

  return { tool, at, taskId, timeoutMs: num(input?.timeout), shutdown };
}

// One line per content block, and only the message's last block carries the real stop_reason:
// the others say null, which keeps the turn open until the final block says end_turn.
function reduceAssistant(state: Activity, line: Record<string, unknown>, at: string): void {
  if (state.runPending) {
    state.runSince = at;
    state.runPending = false;
  }
  const message = record(line.message);
  state.turn = message?.stop_reason === "end_turn" ? "ended" : "open";

  const content = message?.content;
  if (!Array.isArray(content)) return;

  for (const part of content) {
    const block = record(part);
    if (block?.type !== "tool_use") continue;
    const id = str(block.id);
    const tool = str(block.name);
    if (id === null || tool === null) continue;
    const input = record(block.input);
    namePaths(state, input, at);
    state.pending[id] = pendingCallOf(tool, input, at);
  }
}

// A text arriving while a call is pending reached the agent before any result could: the call was
// abandoned. Notices are not interruptions: they are queued and delivered between turns, one block
// per text, and every one in a pure notice block counts (noticeIdsOf above).
function reduceInjected(state: Activity, texts: string[], at: string): void {
  state.runPending = true;
  let notices = 0;
  for (const text of texts) {
    const tasks = noticeIdsOf(text);
    const idle = idleTeammatesOf(text);
    for (const taskId of tasks) finishTask(state, taskId, at);
    for (const name of idle) finishChild(state, name, at);
    notices += tasks.length + idle.length;
  }
  if (notices === 0) state.pending = {};
}

/**
 * Closes the pending call a tool_result answers, counting a confirmed stop or resume. Returns the
 * child name an Agent call gave, for the spawn the line's toolUseResult reports; null otherwise.
 */
function closeCall(state: Activity, item: Record<string, unknown>, at: string): string | null {
  const id = str(item.tool_use_id);
  if (id === null) return null;
  const call = state.pending[id];
  delete state.pending[id];
  if (call === undefined || call.taskId === null) return null;

  // A stop or a resume counts once its result confirms it: an errored TaskStop (no such task)
  // stopped nothing, an errored SendMessage reached nobody.
  const confirmed = item.is_error !== true;
  if (confirmed && call.tool === "TaskStop") stopTask(state, call.taskId, at);
  if (confirmed && call.tool === "SendMessage") resumeChild(state, call.taskId, at);
  return call.tool === "Agent" ? call.taskId : null;
}

/** What the line's toolUseResult launched: a background job by its task id, a spawned agent by its agentId under the name its Agent call gave. */
function recordLaunch(
  state: Activity,
  result: Record<string, unknown>,
  at: string,
  spawning: string | null,
): void {
  // A job also when a foreground command timed out and was moved to the background.
  const job = str(result.backgroundTaskId);
  if (job !== null) state.jobs[job] = { at };

  const agentId = str(result.agentId);
  if (agentId !== null && SPAWN_STATUSES.has(str(result.status) ?? "")) {
    state.children[agentId] = {
      name: str(result.name) ?? spawning,
      at,
      since: at,
      outcome: "running",
      finishedAt: null,
    };
  }
}

function reduceResults(
  state: Activity,
  line: Record<string, unknown>,
  at: string,
  parts: unknown[],
): void {
  let spawning: string | null = null;
  for (const part of parts) {
    const item = record(part);
    if (item?.type !== "tool_result") continue;
    const spawned = closeCall(state, item, at);
    if (spawned !== null) spawning = spawned;
  }

  const result = record(line.toolUseResult);
  if (result === null) return;
  recordLaunch(state, result, at, spawning);
}

// A user line with no tool_result block is injected input whatever its form: each text block of an
// array is read as a string of its own.
function reduceUser(state: Activity, line: Record<string, unknown>, at: string): void {
  state.turn = "open";
  const content = record(line.message)?.content;
  if (typeof content === "string") {
    reduceInjected(state, [content], at);
    return;
  }
  if (!Array.isArray(content)) return;

  const parts = content.map(record);
  if (parts.some((part) => part?.type === "tool_result")) {
    reduceResults(state, line, at, content);
    return;
  }

  const texts = parts.map((part) => (part?.type === "text" ? (str(part.text) ?? "") : ""));
  reduceInjected(state, texts, at);
}

// A subagent's file sees a notice only as a queued_command attachment. Every other attachment is
// noise, and a prompt_snapshot spells the tag names, so nothing else is searched.
function reduceAttachment(state: Activity, line: Record<string, unknown>, at: string): void {
  const attachment = record(line.attachment);
  if (attachment?.type !== "queued_command" || attachment.commandMode !== "task-notification") {
    return;
  }

  // A notice is the turn's input in this form as in the user-line form: the turn it lands in is open.
  state.turn = "open";
  state.runPending = true;
  for (const taskId of noticeIdsOf(str(attachment.prompt) ?? "")) finishTask(state, taskId, at);
}

/**
 * Folds one parsed transcript line into `state`, in place, and returns it, so an array of lines
 * folds with `Array.prototype.reduce`. A line without a usable timestamp is counted as skipped.
 */
export function reduce(state: Activity, line: Record<string, unknown>): Activity {
  const at = timestampOf(line);
  if (at === null) {
    state.skipped += 1;
    return state;
  }

  state.lines += 1;
  moveTo(state, at);
  switch (line.type) {
    case "assistant":
      reduceAssistant(state, line, at);
      break;
    case "user":
      reduceUser(state, line, at);
      break;
    case "attachment":
      reduceAttachment(state, line, at);
      break;
    default:
      break;
  }
  return state;
}

/** Whether `parent` stopped the agent: by its exact id, spawned here or not, else by the name its sidecar gives it. */
export function isStopped(parent: Activity, agentId: string, name: string | null): boolean {
  if (Object.hasOwn(parent.stops, agentId)) return true;
  let id = childOf(parent, agentId);
  if (id === undefined && name !== null) id = childOf(parent, name);
  return id !== undefined && parent.children[id]?.outcome === "stopped";
}

function openRegularFile(path: string): { fd: number; stat: Stats } {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const stat = fstatSync(fd);
  if (!stat.isFile()) {
    closeSync(fd);
    throw new Error(`${path} is not a regular file`);
  }
  return { fd, stat };
}

/** A transcript nothing has been read from: the cursor at byte 0 and an empty state. */
export function initialTranscript(): Transcript {
  return { cursor: { offset: 0, ino: null, size: 0 }, state: initialActivity() };
}

/** One complete line folded into `state`: a JSON object through the reducer, anything else counted as skipped, an empty line nothing. */
function foldLine(state: Activity, raw: string): void {
  if (raw === "") return;
  const line = parseRecord(raw);
  if (line === null) state.skipped += 1;
  else reduce(state, line);
}

/**
 * Folds the complete lines in `[from, end)` of `fd` into `state`, one chunk at a time: the bytes
 * held are one chunk and the unfinished line carried across chunks, never the file, and a line is
 * decoded whole after its pieces are joined, so a multibyte character cut by a chunk edge is intact.
 * A file that shrinks under the read ends it early; the cursor keeps the size seen before it, so
 * the next poll reads the shrink and starts over.
 *
 * @returns the bytes consumed through the last newline
 */
function foldLines(fd: number, from: number, end: number, state: Activity): number {
  const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, end - from));
  let carried: Buffer[] = [];
  let position = from;
  let consumed = 0;
  while (position < end) {
    const read = readSync(fd, chunk, 0, Math.min(chunk.length, end - position), position);
    if (read === 0) break;
    const filled = chunk.subarray(0, read);
    let start = 0;
    for (
      let newline = filled.indexOf(NEWLINE);
      newline !== -1;
      newline = filled.indexOf(NEWLINE, start)
    ) {
      const piece = filled.subarray(start, newline);
      const line = carried.length === 0 ? piece : Buffer.concat([...carried, piece]);
      carried = [];
      foldLine(state, line.toString("utf8"));
      start = newline + 1;
      consumed = position + start - from;
    }
    if (start < read) carried.push(Buffer.from(filled.subarray(start)));
    position += read;
  }
  return consumed;
}

/**
 * Reads what `path` appended since the last call into `transcript`, in place, a chunk at a time. A
 * file that shrank or was replaced starts the state over, silently. A file read to its end is not
 * read again until it grows. A read that throws midway leaves the transcript half folded, so a
 * caller folds into a copy it keeps only when the read returns.
 *
 * @returns whether the file changed since the last read
 * @throws {Error} the path is not a regular file, or cannot be opened
 */
export function readTranscript(transcript: Transcript, path: string): boolean {
  const { fd, stat } = openRegularFile(path);
  try {
    const replaced = transcript.cursor.ino !== null && stat.ino !== transcript.cursor.ino;
    const restarted = replaced || stat.size < transcript.cursor.size;
    const from = restarted ? 0 : transcript.cursor.offset;
    if (restarted) transcript.state = initialActivity();

    const consumed = from < stat.size ? foldLines(fd, from, stat.size, transcript.state) : 0;
    moveTo(transcript.state, new Date(stat.mtimeMs).toISOString());

    // Bytes inside an unfinished line are movement too (the agent is mid-write), and so is a line
    // completed at the same size.
    const cursor = { offset: from + consumed, ino: stat.ino, size: stat.size };
    const moved =
      restarted ||
      cursor.size !== transcript.cursor.size ||
      cursor.offset !== transcript.cursor.offset;
    transcript.cursor = cursor;
    return moved;
  } finally {
    closeSync(fd);
  }
}

/**
 * The sidecar at `path`, or null while Claude Code has not written it yet.
 *
 * @throws {Error} the file is not a regular file or not a JSON object, or cannot be read
 */
export function readSidecar(path: string): Sidecar | null {
  let opened: { fd: number; stat: Stats };
  try {
    opened = openRegularFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }

  let text: string;
  try {
    text = readFileSync(opened.fd, "utf8");
  } finally {
    closeSync(opened.fd);
  }

  const meta = parseRecord(text);
  if (meta === null) throw new Error(`${path} is not a JSON object`);

  return {
    name: str(meta.name),
    description: str(meta.description),
    agentType: str(meta.agentType),
    parentAgentId: str(meta.parentAgentId),
    worktreePath: str(meta.worktreePath),
    worktreeBranch: str(meta.worktreeBranch),
    toolUseId: str(meta.toolUseId),
    spawnedAt: new Date(opened.stat.mtimeMs).toISOString(),
  };
}

/** The sidecar's name, else its description, else the agentId. */
export function displayName(agentId: string, sidecar: Sidecar | null): string {
  return sidecar?.name ?? sidecar?.description ?? agentId;
}

/** Claude Code's config dir: `CLAUDE_CONFIG_DIR` when set, else `.claude` under the home `env` names. */
export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const given = env.CLAUDE_CONFIG_DIR;
  return given ? resolve(given) : join(env.HOME || homedir(), ".claude");
}

/** Claude Code's project directory for a cwd: every character that is not a letter or digit becomes a dash. */
function projectDir(cwd: string, configDir: string): string {
  return join(projectsRoot(configDir), cwd.replace(/[^A-Za-z0-9]/g, "-"));
}

function pathsIn(project: string, sessionId: string): SessionPaths {
  return {
    sessionFile: join(project, `${sessionId}.jsonl`),
    subagentsDir: join(project, sessionId, "subagents"),
  };
}

/** The directory under the config dir that holds every project directory. */
export function projectsRoot(configDir: string): string {
  return join(configDir, "projects");
}

/** Where Claude Code writes a session's transcript and its subagents' transcripts for a session launched in `cwd`. */
export function sessionPaths(cwd: string, sessionId: string, configDir: string): SessionPaths {
  return pathsIn(projectDir(cwd, configDir), sessionId);
}

/** ENOENT and ENOTDIR: nothing is at the path. */
function isAbsence(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * A session's paths found by its id: the project directory of `cwd` first (the common case, no
 * scan), then every project directory, since the project directory is the session's launch cwd
 * and a shell may have moved since. Null when no project directory holds `<sessionId>.jsonl`.
 *
 * A candidate that cannot be read (a project directory without search permission, a guess from a
 * cwd whose encoded name is too long) is "not here" while the search goes on, so a session is never
 * missed for a sibling nobody can read. Those errors are thrown only when nothing is found, so a
 * failed reading is never reported as absence.
 */
export function locateSession(
  sessionId: string,
  configDir: string,
  cwd: string,
): SessionPaths | null {
  const unreadable: string[] = [];
  const present = (path: string): boolean => {
    try {
      statSync(path);
      return true;
    } catch (error) {
      if (!isAbsence(error))
        unreadable.push(error instanceof Error ? error.message : String(error));
      return false;
    }
  };
  const guess = sessionPaths(cwd, sessionId, configDir);
  if (present(guess.sessionFile)) return guess;

  let names: string[];
  try {
    names = readdirSync(projectsRoot(configDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }

  // stat, not the directory entry's type: a project directory may be a symlink.
  for (const name of names) {
    const project = join(projectsRoot(configDir), name);
    if (!statSync(project, { throwIfNoEntry: false })?.isDirectory()) continue;
    const paths = pathsIn(project, sessionId);
    if (present(paths.sessionFile)) return paths;
  }
  // The first guess and the directory scan can stat the same path: each candidate is listed once.
  const distinct = [...new Set(unreadable)];
  if (distinct.length > 0) {
    throw new Error(
      [
        `could not locate transcript ${sessionId}.jsonl under ${projectsRoot(configDir)}`,
        `${distinct.length} ${distinct.length === 1 ? "candidate" : "candidates"} could not be read`,
        ...distinct,
      ].join("\n"),
    );
  }
  return null;
}
