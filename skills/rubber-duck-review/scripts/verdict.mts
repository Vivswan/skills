// The verdict a reviewer's capture carries, read and checked: the final message must be the object the
// reviewer prompt's report format describes, and an ACP reviewer's turn must have read the change (a file read, a
// local search, or a shell command, completed and not refused) and seen every companion page's criteria in a read's
// output before it. codex's and claude's capture is the ACP session acp.mts writes, copilot's is plain text. No IO;
// launch.mts launches the reviewer and captures the stream, and report.mts reports this.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { $ZodIssueUnrecognizedKeys, output as ZodOutput } from "zod/v4/core";

// --- Self-build: as source, bundle into <skill>/.build/ and run it; as the bundle, do nothing.
// template/scripts/self-build.mts owns this block; the smoke test keeps every copy identical.

function bundleFingerprint(scripts: string, manifest: string): string {
  // What the build reads, by relative path and bytes: every script and the manifest. The names
  // are the same read from the skill and read from a scratch copy of it.
  const inputs = readdirSync(scripts, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".mts"))
    .sort()
    .map((name): [string, string] => [join("scripts", name), join(scripts, name)]);
  inputs.push(["package.json", manifest]);
  const hash = createHash("sha256");
  for (const [name, path] of inputs) {
    hash.update(name).update("\0").update(readFileSync(path)).update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function buildPaths(source: string) {
  // An entry may sit below scripts/: the skill root is the parent of the scripts/ with the
  // manifest beside it. Every ancestor of a running script is a directory, so ENOENT is the one
  // absence. A manifest that cannot be read (EACCES, ELOOP) is thrown, never walked past.
  let scripts = dirname(source);
  while (
    basename(scripts) !== "scripts" ||
    statSync(join(dirname(scripts), "package.json"), { throwIfNoEntry: false }) === undefined
  ) {
    if (dirname(scripts) === scripts) {
      console.error(`broken: no scripts/ directory with a package.json beside it above ${source}`);
      console.error("next: reinstall the skill");
      process.exit(2);
    }
    scripts = dirname(scripts);
  }
  const skill = dirname(scripts);
  // The bundle is named by the fingerprint of its inputs, so an edit builds a new file beside the
  // old one and a published bundle is never replaced.
  const stem = join(skill, ".build", relative(scripts, source).replace(/\.mts$/, "."));
  const fingerprint = bundleFingerprint(scripts, join(skill, "package.json"));
  return { scripts, skill, stem, built: `${stem}${fingerprint}.js` };
}

/** Runs bun with `args`: null once it exits 0, else the broken block's detail lines and next step. */
function bunFailure(args: string[]): { detail: string[]; next: string } | null {
  const step = spawnSync("bun", args, { stdio: ["ignore", "ignore", "pipe"] });
  if (step.error !== undefined) {
    return { detail: [`bun could not run, ${step.error.message}`], next: "put bun on PATH" };
  }
  if (step.status === 0) return null;
  const words = step.stderr.toString().trimEnd();
  const ended =
    step.status === null
      ? `bun ${args[0]} was killed by ${step.signal ?? "a signal"}`
      : `bun ${args[0]} exited ${step.status}`;
  return {
    detail: [ended, ...words.split("\n").filter(Boolean)],
    next: "fix what bun names, then rerun",
  };
}

function touched(built: string): boolean {
  // A start is a touch, so a bundle's age counts from its last use. ENOENT is the one absence.
  try {
    const now = new Date();
    utimesSync(built, now, now);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

function publish(bundle: string, built: string): void {
  // One link, which fails once another run has published this fingerprint: that bundle may be
  // starting, so it stays, and this start is a use of it like any other. One pruned between the
  // two calls gives way to the link.
  try {
    linkSync(bundle, built);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!touched(built)) publish(bundle, built);
  }
}

function build(source: string, scripts: string, skill: string, stem: string): string | null {
  // bun build resolves installed packages only, from a node_modules beside the entry, and two
  // first runs at once must never share one: each build gets its own scratch under .build/.
  mkdirSync(join(skill, ".build"), { recursive: true });
  const scratch = mkdtempSync(join(skill, ".build", "scratch-"));
  try {
    cpSync(scripts, join(scratch, "scripts"), { recursive: true });
    copyFileSync(join(skill, "package.json"), join(scratch, "package.json"));
    // The name comes from the copy the build reads, so an edit landing between the lookup and
    // the copy still publishes the bundle under the fingerprint of what is in it.
    const fingerprint = bundleFingerprint(join(scratch, "scripts"), join(scratch, "package.json"));
    const built = `${stem}${fingerprint}.js`;
    const entry = join(scratch, "scripts", relative(scripts, source));
    const bundle = join(scratch, "bundle.js");
    const failed =
      bunFailure(["install", "--production", "--no-save", "--cwd", scratch]) ??
      bunFailure(["build", entry, "--target", "bun", "--outfile", bundle]);
    if (failed !== null) {
      console.error("broken: the skill's bundle did not build");
      for (const line of failed.detail) console.error(`  ${line}`);
      console.error(`next: ${failed.next}`);
      return null;
    }
    mkdirSync(dirname(built), { recursive: true });
    publish(bundle, built);
    return built;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function pruneBundles(stem: string, built: string): void {
  // A bundle of another fingerprint is one an edit left behind. One no run has started for an
  // hour goes, and never by the run that built the current one.
  const name = basename(stem);
  for (const entry of readdirSync(dirname(stem))) {
    const path = join(dirname(stem), entry);
    const sibling = entry.startsWith(name) && /^[0-9a-f]{12}\.js$/.test(entry.slice(name.length));
    if (!sibling || path === built) continue;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && Date.now() - stat.mtimeMs > 3_600_000) rmSync(path, { force: true });
  }
}

function ensureBuilt(source: string): Promise<boolean> {
  if (!source.endsWith(".mts")) return Promise.resolve(false);
  const paths = buildPaths(source);
  let built = paths.built;
  if (touched(built)) {
    pruneBundles(paths.stem, built);
  } else {
    const published = build(source, paths.scripts, paths.skill, paths.stem);
    if (published === null) process.exit(2);
    built = published;
  }
  // The bundle runs on this process's stdio, and a signal to this process goes on to it; this
  // process then ends as the bundle did, by its status, or by the same signal once the forwarding
  // is off and the signal's default is back.
  const run = spawn("bun", [built, ...process.argv.slice(2)], { stdio: "inherit" });
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const forward = (signal: NodeJS.Signals) => {
    run.kill(signal);
  };
  for (const signal of signals) process.on(signal, forward);
  return new Promise((resolve) => {
    const settle = (status: number | null, signal: NodeJS.Signals | null) => {
      for (const name of signals) process.off(name, forward);
      if (signal !== null) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = status ?? 1;
      resolve(true);
    };
    run.on("exit", settle);
    // A bundle that never started (no bun on PATH) emits error and no exit: that is the run's
    // failure.
    run.on("error", (error) => {
      console.error(`broken: the bundle did not start, ${error.message}`);
      console.error("next: put bun on PATH");
      settle(1, null);
    });
  });
}

// Only the command builds; a test or a sibling importing this file must not.
if (import.meta.main && (await ensureBuilt(import.meta.path))) process.exit();

// Loaded below the guard: a static import is hoisted above it and would resolve on the source path.

const z = await import("zod/mini");

const TOOLS = ["codex", "claude", "copilot"] as const;
export type Tool = (typeof TOOLS)[number];

export function isTool(value: string): value is Tool {
  return (TOOLS as readonly string[]).includes(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isEnoent(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

/** One reviewer step, for the compact trajectory on stdout. */
interface TrajectoryRow {
  event: string;
  text?: string;
}

/** A usable capture: the verdict, and the tool calls (commands, file reads) that preceded it in its turn. */
export interface Review {
  verdict: Verdict;
  toolCalls: number;
  trajectory: TrajectoryRow[];
}

/** A failed extraction carries its reason lines and, where relaunching is not the step, its own `next`. */
export type Extraction =
  | { ok: true; review: Review }
  | { ok: false; reason: string; next?: string };

/** A companion page the prompt told the reviewer to read: its skill's name, the page's real path, and its
 * `## Review Criteria` section's distinct non-blank lines, trimmed. */
export interface NamedPage {
  name: string;
  page: string;
  section: string[];
}

/** A tool call as its messages have announced it so far, what it output, and whether the review refused it. */
interface ToolCall {
  /** The kind and raw input, each from the latest message that carried it. */
  facts: Record<string, unknown>;

  /** Its terminal output deltas, then the content text of the message that completed it. */
  output: string;

  /** The review answered the call's permission request with a refusal. */
  refused: boolean;
}

/** The reading of one stream so far, as the final judgment weighs it. */
interface Reading {
  /** The rows the report prints, in stream order: tool calls, messages, and the errors among them. */
  trajectory: TrajectoryRow[];

  /** null until a final message lands, "" for a blank one, else the parsed verdict or the reason it is none. */
  verdict: Verdict | string | null;

  /** Why no verdict came: the session's failure, a stop other than end_turn, a refused permission behind a cancel. */
  turnFailed: string | null;

  /** Tool calls seen so far in the turn. */
  toolCallsThisTurn: number;

  /** The count at the moment the winning message landed: what the report prints as tool_calls. */
  toolCallsBeforeVerdict: number;

  /** Tool calls so far that read the change (readsTheChange), each counted once it completed unrefused. */
  checkoutReadsThisTurn: number;

  /** The count at the moment the winning message landed: what proves the reviewer read the change first. */
  checkoutReadsBeforeVerdict: number;

  /** The companion pages the prompt named, each to be read before the verdict. */
  pages: readonly NamedPage[];

  /** Each page's section lines the output of a counted read held so far, by page name. */
  sectionLinesSeen: Map<string, Set<string>>;

  /** The names of the pages whose every section line a counted read's output held so far. */
  pagesReadThisTurn: Set<string>;

  /** The names at the moment the winning message landed: what proves the reviewer read each page first. */
  pagesReadBeforeVerdict: Set<string>;

  /** ACP: every tool call so far, by id. */
  calls: Map<string, ToolCall>;

  /** Mid-stream malformed lines are skippable noise; a malformed final line means the stream was truncated mid-write. */
  lastLineMalformed: boolean;

  /** ACP: a permission line named no tool call, so its answer cannot be tied to the call it refused. */
  permissionUnlinked: boolean;

  /** ACP: the agent's text since the last tool call, the final message once the turn ends. */
  message: string;

  /** ACP: the text segments since the last tool call in stream order, narration and reasoning alternating; each becomes one trajectory row. */
  segments: { event: "agent_message" | "reasoning"; text: string }[];

  /** ACP: the permission the review refused, which codex answers by ending the turn. */
  refused: string | null;
}

const EXCERPT_CHARS = 160;

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}...` : flat;
}

// The report format's object, every key named and no other; the reviewer prompt asks the model for the same.

const FINDING = z.strictObject({ where: z.string(), claim: z.string(), evidence: z.string() });
const VERDICT = z.strictObject({
  blocking: z.array(FINDING),
  non_blocking: z.array(FINDING),
  unverified: z.array(FINDING),
  recorded_not_built: z.array(z.string()),
  summary: z.string().check(z.refine((text) => text.trim() !== "")),
});
const VERDICT_KEYS = Object.keys(VERDICT.shape);

/** The verdict object the reviewer prompt's report format describes, as the schema reads it. `unverified` holds the
 * platform claims the reviewer could not check against current documentation: neither findings nor passes, the
 * driver settles them. */
export type Verdict = ZodOutput<typeof VERDICT>;

/** `missing key: x` or `missing keys: x, y`: the label inflected to the count, then the names. */
function keyList(label: string, keys: readonly string[]): string {
  return `${label} ${keys.length === 1 ? "key" : "keys"}: ${keys.join(", ")}`;
}

/** Why a value is not the verdict object, in the report format's words: the issue's first path step names the field. */
function verdictIssue(issue: { code: string; path: PropertyKey[]; keys?: string[] }): string {
  const field = issue.path[0];
  if (field === undefined) {
    if (issue.code !== "unrecognized_keys") return "final message is not a JSON object";
    return keyList("unexpected", issue.keys ?? []);
  }
  if (field === "blocking" || field === "non_blocking" || field === "unverified") {
    return `${field} is not an array of exactly {where, claim, evidence}`;
  }
  if (field === "recorded_not_built") return "recorded_not_built is not an array of strings";
  return "summary is missing or blank";
}

/** No schema holds any reviewer to the shape: this check is the contract, the
 * same for every reviewer's final message. */
function parseVerdict(value: unknown): Verdict | string {
  const read = VERDICT.safeParse(value);
  if (read.success) return read.data;

  // A reviewer once wrapped its verdict in an outer object, {"verdict": {...}}.
  // zod's first issue for that is a missing `blocking`, which read as a malformed array.
  if (isRecord(value)) {
    const missing = VERDICT_KEYS.filter((key) => !(key in value));
    if (missing.length > 0) {
      const extra = read.error.issues.find(
        (issue): issue is $ZodIssueUnrecognizedKeys =>
          issue.code === "unrecognized_keys" && issue.path.length === 0,
      );
      const unexpected = extra === undefined ? [] : [keyList("unexpected", extra.keys)];
      return [keyList("missing", missing), ...unexpected].join("\n");
    }
  }

  const [issue] = read.error.issues;
  return verdictIssue({
    code: issue?.code ?? "invalid_type",
    path: issue?.path ?? [],
    keys: issue !== undefined && "keys" in issue ? (issue.keys as string[]) : undefined,
  });
}

/** copilot answers in plain text, so the object may arrive inside a ```json
 * fence; anything else around it is a failed review, not something to guess at. */
function parseVerdictText(text: string): Verdict | string {
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*\n?/, "")
    .replace(/\n?```\s*$/, "");
  let value: unknown;
  try {
    value = JSON.parse(unfenced);
  } catch {
    return "final message is not JSON";
  }
  return parseVerdict(value);
}

/** copilot answers in plain text: the whole output is the verdict, and there are no tool calls to count. */
function copilotVerdict(raw: string): Extraction {
  const text = raw.trim();
  if (!text) return { ok: false, reason: "empty output" };

  const verdict = parseVerdictText(text);
  if (typeof verdict === "string") return notAVerdict(verdict);

  return { ok: true, review: { verdict, toolCalls: 0, trajectory: [] } };
}

/** A final message of the wrong shape, with the one place the shape is written, since a prompt that paraphrased the
 * report format instead of pasting it is the usual cause. */
function notAVerdict(reason: string): Extraction {
  return {
    ok: false,
    reason: `not a verdict: ${reason}\nthe shape is the report-format block in references/reviewer-prompt.md`,
  };
}

/** A chunk of narration or reasoning joins the last segment of its kind, or opens one, so the rows keep the stream's order. */
function addText(reading: Reading, event: "agent_message" | "reasoning", text: string): void {
  if (event === "agent_message") reading.message += text;
  const last = reading.segments.at(-1);
  if (last !== undefined && last.event === event) {
    last.text += text;
    return;
  }
  reading.segments.push({ event, text });
}

/** The text so far becomes trajectory rows, in the order it streamed: at a tool call, a permission, or the stop. */
function flushSegments(reading: Reading): void {
  for (const segment of reading.segments) {
    if (segment.text.trim() !== "") {
      reading.trajectory.push({ event: segment.event, text: excerpt(segment.text) });
    }
  }
  reading.segments = [];
}

/** A boundary that also starts the message over: the verdict is the text after the last tool call. */
function flushText(reading: Reading): void {
  flushSegments(reading);
  reading.message = "";
}

/** The final message's verdict: the whole text when it is the object, else the trailing object after the sentence
 * an unschema'd reviewer puts before it; the outermost `{` whose remainder parses wins, so prose stays prose. */
function parseVerdictMessage(text: string): Verdict | string {
  const whole = parseVerdictText(text);
  if (typeof whole !== "string" || whole !== "final message is not JSON") return whole;

  for (let at = text.indexOf("{"); at !== -1; at = text.indexOf("{", at + 1)) {
    const trailing = parseVerdictText(text.slice(at));
    if (typeof trailing !== "string" || trailing !== "final message is not JSON") return trailing;
  }
  return "final message is not JSON";
}

/** A tool call that read the change: a file read, a local search, or a shell command. codex's hosted web search is a
 * search whose rawInput names codex's item type, and an MCP tool call is an execute whose rawInput names the server
 * and the tool; neither touches the checkout. Every other kind (a fetch, claude's MCP tools as `other`, a think, a
 * write) is no read either. */
function readsTheChange(update: Record<string, unknown>): boolean {
  const rawInput = isRecord(update.rawInput) ? update.rawInput : null;
  if (update.kind === "read") return true;
  if (update.kind === "search") return rawInput?.type !== "webSearch";
  if (update.kind !== "execute") return false;

  return !(typeof rawInput?.server === "string" && typeof rawInput?.tool === "string");
}

/** A message's content text blocks: where claude-agent-acp sends a call's result on the update that completes it, and
 * a command's description before then. */
function contentText(update: Record<string, unknown>): string {
  const content = Array.isArray(update.content) ? update.content : [];
  const texts = content.map((block) =>
    isRecord(block) && block.type === "content" && isRecord(block.content)
      ? block.content.text
      : null,
  );
  return texts.filter((text): text is string => typeof text === "string").join("\n");
}

/** A message's terminal output delta, where codex-acp streams a command's output over the call's updates. */
function terminalOutput(update: Record<string, unknown>): string {
  const meta = isRecord(update._meta) ? update._meta : {};
  const delta = isRecord(meta.terminal_output_delta) ? meta.terminal_output_delta.data : null;
  return typeof delta === "string" ? delta : "";
}

/** The section lines a counted read's output holds join those earlier reads showed, and a page whose every line has
 * now been shown is read, however many reads it took. */
function creditPages(reading: Reading, output: string): void {
  for (const { name, section } of reading.pages) {
    const seen = reading.sectionLinesSeen.get(name) ?? new Set<string>();
    for (const line of section) if (output.includes(line)) seen.add(line);
    reading.sectionLinesSeen.set(name, seen);
    if (section.every((line) => seen.has(line))) reading.pagesReadThisTurn.add(name);
  }
}

function toolCall(reading: Reading, id: string): ToolCall {
  const known = reading.calls.get(id);
  if (known !== undefined) return known;

  const call: ToolCall = { facts: {}, output: "", refused: false };
  reading.calls.set(id, call);
  return call;
}

/** A tool_call or tool_call_update: the fields it carries replace the call's earlier ones, since an adapter sends only
 * what changed. Its output is every terminal delta and the content of the message that completes it, never a content
 * block before then. The call counts as a read once completed, never refused, and reading the change, and its output
 * then credits the pages. */
function settleToolCall(reading: Reading, update: Record<string, unknown>): void {
  if (typeof update.toolCallId !== "string") return;

  const call = toolCall(reading, update.toolCallId);
  for (const field of ["kind", "rawInput"]) {
    if (update[field] !== undefined && update[field] !== null) call.facts[field] = update[field];
  }
  call.output += terminalOutput(update);
  if (update.status !== "completed") return;

  call.output += contentText(update);
  if (call.refused || !readsTheChange(call.facts)) return;

  reading.checkoutReadsThisTurn += 1;
  creditPages(reading, call.output);
}

/** A chunk of the agent's message. Its first non-blank text after a tool call may open the final message, so the
 * counts so far are what a verdict there stands on: a read that completes after it never counts. */
function readMessageChunk(reading: Reading, text: string): void {
  if (reading.message.trim() === "" && text.trim() !== "") {
    reading.toolCallsBeforeVerdict = reading.toolCallsThisTurn;
    reading.checkoutReadsBeforeVerdict = reading.checkoutReadsThisTurn;
    reading.pagesReadBeforeVerdict = new Set(reading.pagesReadThisTurn);
  }
  addText(reading, "agent_message", text);
}

/** One session update of the ACP capture: text accumulates, a tool call (codex's Guardian Review is a `think`, not a
 * read) is a boundary and a count, and the call's updates settle whether it read anything. */
function readAcpUpdate(reading: Reading, update: Record<string, unknown>): void {
  const content = isRecord(update.content) ? update.content : undefined;
  const text = content?.type === "text" && typeof content.text === "string" ? content.text : "";
  if (update.sessionUpdate === "agent_message_chunk") readMessageChunk(reading, text);
  if (update.sessionUpdate === "agent_thought_chunk") addText(reading, "reasoning", text);
  if (update.sessionUpdate === "tool_call_update") settleToolCall(reading, update);
  if (update.sessionUpdate !== "tool_call") return;

  flushText(reading);
  const title = typeof update.title === "string" ? update.title : "tool call";
  reading.trajectory.push({ event: "tool_call", text: excerpt(title) });
  if (update.kind !== "think") reading.toolCallsThisTurn += 1;
  settleToolCall(reading, update);
}

/** The turn's end: end_turn makes the text since the last tool call the verdict; any other stop reason fails the
 * review, a cancel named by the permission the review refused (codex ends the turn on a refused edit; a refused
 * grant or command may leave it running, and the verdict then stands). */
function readAcpStop(reading: Reading, stopReason: string): void {
  if (stopReason !== "end_turn") {
    reading.trajectory.push({ event: "stop", text: stopReason });
    const refusal = stopReason === "cancelled" ? reading.refused : null;
    reading.turnFailed = refusal ?? `turn ended ${stopReason}`;
    return;
  }
  const message = reading.message;
  reading.verdict = message.trim() === "" ? "" : parseVerdictMessage(message);
  flushText(reading);
  reading.trajectory.push({ event: "stop", text: stopReason });
}

/** A permission request with the review's answer: a step, and a refusal that names the request and keeps its tool
 * call from ever counting as a read. A line naming no tool call leaves the capture unusable, since acp.mts always
 * names it. */
function readPermission(reading: Reading, event: Record<string, unknown>): void {
  flushSegments(reading);
  const kind = typeof event.kind === "string" ? event.kind : "other";
  const title = typeof event.title === "string" ? event.title : "";
  reading.trajectory.push({
    event: "permission",
    text: excerpt(`${event.answer} ${kind}: ${title}`),
  });
  if (typeof event.toolCallId !== "string") {
    reading.permissionUnlinked = true;
    return;
  }
  if (event.answer !== "deny") return;

  reading.refused = `the reviewer asked to ${kind}, ${title}\na review is read-only`;
  toolCall(reading, event.toolCallId).refused = true;
}

/** One line of the capture acp.mts writes: a session update, a permission request with the review's answer, the stop,
 * or the failure. */
function readAcpEvent(reading: Reading, event: Record<string, unknown>): void {
  if (event.event === "update" && isRecord(event.update)) readAcpUpdate(reading, event.update);
  if (event.event === "permission") readPermission(reading, event);
  if (event.event === "stop" && typeof event.stopReason === "string") {
    readAcpStop(reading, event.stopReason);
  }
  if (event.event === "failed" && typeof event.reason === "string") {
    reading.turnFailed = event.reason;
    reading.trajectory.push({ event: "failed", text: excerpt(event.reason) });
  }
}

/** The stream read event by event, one JSON object per line; a line that is not one is skipped and remembered
 * only when it is the last. */
function readStream(raw: string, pages: readonly NamedPage[]): Reading {
  const reading: Reading = {
    trajectory: [],
    verdict: null,
    turnFailed: null,
    toolCallsThisTurn: 0,
    toolCallsBeforeVerdict: 0,
    checkoutReadsThisTurn: 0,
    checkoutReadsBeforeVerdict: 0,
    pages,
    sectionLinesSeen: new Map(),
    pagesReadThisTurn: new Set(),
    pagesReadBeforeVerdict: new Set(),
    calls: new Map(),
    lastLineMalformed: false,
    permissionUnlinked: false,
    message: "",
    segments: [],
    refused: null,
  };
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let event: unknown;
    try {
      event = JSON.parse(trimmed);
      reading.lastLineMalformed = false;
    } catch {
      reading.lastLineMalformed = true;
      continue;
    }
    if (!isRecord(event)) continue;

    readAcpEvent(reading, event);
  }

  return reading;
}

/** What the reading amounts to, each failure outranking the ones below it. */
function judgeReading(raw: string, reading: Reading): Extraction {
  const { verdict, toolCallsBeforeVerdict, checkoutReadsBeforeVerdict, trajectory } = reading;
  if (reading.turnFailed !== null)
    return { ok: false, reason: `error event: ${reading.turnFailed}` };
  if (reading.lastLineMalformed) {
    return { ok: false, reason: "malformed trailing line, the stream was truncated mid-write" };
  }
  if (reading.permissionUnlinked)
    return { ok: false, reason: "malformed permission line, no toolCallId" };
  if (verdict === null) {
    return {
      ok: false,
      reason: raw.trim() === "" ? "empty output" : "stream ended without a verdict event",
    };
  }
  if (verdict === "") return { ok: false, reason: "empty verdict" };
  if (typeof verdict === "string") return notAVerdict(verdict);
  if (toolCallsBeforeVerdict === 0) {
    return {
      ok: false,
      reason: "no tool calls before the final message\na preamble, not a review",
    };
  }
  if (checkoutReadsBeforeVerdict === 0) {
    return {
      ok: false,
      reason: [
        "no read of the change before the final message",
        "a read is a file read, a local search, or a shell command that completed unrefused",
        "a web search, a fetch, or an MCP tool call alone is not one",
      ].join("\n"),
    };
  }
  const unread = reading.pages.filter(({ name }) => !reading.pagesReadBeforeVerdict.has(name));
  if (unread.length > 0) {
    const count = `${unread.length} companion page${unread.length === 1 ? "" : "s"}`;
    return {
      ok: false,
      reason: [
        `no read of ${count} before the final message`,
        ...unread.map(({ name, page }) => `${name}, ${page}`),
      ].join("\n"),
    };
  }

  return { ok: true, review: { verdict, toolCalls: toolCallsBeforeVerdict, trajectory } };
}

/** The review a capture holds, held to every companion page the prompt named. copilot's plain text has no tool calls,
 * so its pages go unchecked. */
export function extractVerdict(tool: Tool, raw: string, pages: readonly NamedPage[]): Extraction {
  if (tool === "copilot") return copilotVerdict(raw);

  return judgeReading(raw, readStream(raw, pages));
}
