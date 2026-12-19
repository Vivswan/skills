#!/usr/bin/env bun
// A fake ACP agent for the tests, reached through a wrapper on PATH under an adapter's name
// (codex-acp, claude-agent-acp): the SDK's own agent() builder over stdio, a scripted turn per
// session/prompt, and a violations file for anything off-script. STUB_SCENARIO names the script:
// a Scenario (below) of Steps.
//
// Environment:
//   STUB_SCENARIO     the scenario file (required)
//   STUB_VIOLATIONS   a line per unexpected method, parameter, or mode
//   STUB_ARGS_LOG     argv, one line per launch
//   STUB_PROMPT_COPY  the first prompt's text, for the test to compare
//   STUB_PERMISSIONS  one JSON line per permission request: title, kind, and the option the client chose
//   STUB_STEERS       one line per _session/steering request's text
//   STUB_CWD_REPORT   git facts about the session's cwd and the CODEX_HOME seen, and a write into its toplevel (the copy-mode tests)
//   STUB_ENV_REPORT   one JSON object: the CODEX_CONFIG the adapter was launched with, null when unset
//   STUB_SESSION_REPORT  one JSON object: the additionalDirectories session/new carried, [] when absent
//   STUB_PID_FILE     this process's pid, for the stall tests to confirm the kill
//   STUB_EXIT         the exit status once the client hangs up (default 0)
//   STUB_PERSIST_TRUST  persist codex's trust entry for the session (the git root of its cwd, and the cwd itself when that is a subdirectory) in the codex home's config.toml

import { appendFileSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

/** A tool call, as Step shows it. onReject "complete" reports a refused call completed and goes on, an adapter that
 * says nothing of the refusal, and settle "later" leaves the call in progress until a SettleStep. The output goes as
 * claude-agent-acp sends it, a content text block, or with terminal set as codex-acp streams it, in chunks deltas. A
 * description rides on the tool_call's content, as claude-agent-acp announces a Bash command's. */
interface ToolStep {
  type: "tool";
  title: string;
  kind: acp.ToolKind;
  permission?: boolean;
  askBare?: boolean;
  output?: string;
  onReject?: "cancel" | "continue" | "complete";
  locations?: { path: string }[];
  rawInput?: Record<string, unknown>;
  settle?: "later";
  terminal?: boolean;
  chunks?: number;
  description?: string;
}

/** A tool step per page the prompt's companion block names, skip's left out: via read (the default) one Read each, its
 * output the page's lines numbered in a fence as claude-agent-acp sends them, via shell one command whose terminal
 * output is every page in turn, in two deltas, as codex-acp streams it; settle as a ToolStep's. */
interface PagesStep {
  type: "pages";
  via?: "read" | "shell";
  skip?: string[];
  settle?: "later";
}

/** Every call a ToolStep left in progress, reported completed. */
interface SettleStep {
  type: "settle";
}

/** One step of a turn, run in order (PagesStep and SettleStep say their own):
 *   { "type": "message", "text": "...", "chunks": 3 }      agent_message_chunk, the text split into chunks
 *   { "type": "thought", "text": "..." }                   agent_thought_chunk
 *   { "type": "tool", "title": "git diff", "kind": "execute", "permission": true, "output": "...",
 *     "onReject": "cancel", "askBare": false, "rawInput": { "type": "webSearch" } }
 *       tool_call, then session/request_permission when permission is set, by id alone when askBare is set; a
 *       rejection ends the turn (cancelled, codex) or fails the call and goes on ("continue", claude); rawInput as given, else { command: title }
 *   { "type": "stop", "reason": "end_turn" }               the prompt's response; end_turn when no step says
 *   { "type": "exit", "code": 1 }                          the adapter dies mid-turn
 *   { "type": "sleep", "ms": 300 }                         silence */
type Step =
  | { type: "message"; text: string; chunks?: number }
  | { type: "thought"; text: string }
  | ToolStep
  | PagesStep
  | SettleStep
  | { type: "stop"; reason: acp.StopReason }
  | { type: "exit"; code: number }
  | { type: "sleep"; ms: number };

/** The scenario file: what the agent advertises and what each turn does.
 *   {
 *     "steering": true,                        advertise _meta.steering in the initialize response and accept
 *                                              _session/steering: injected while a turn runs, else promptRequired
 *                                              when the request asks for it, else a new turn from the next script
 *     "modes": { "currentModeId": "read-only", "availableModes": [{ "id": "read-only", "name": "Read-only" }] },
 *     "expectMode": "read-only",               the id session/set_mode must carry; any other is a violation
 *     "turns": [ [ <step>, ... ], ... ]        one list per session/prompt, in order
 *   } */
interface Scenario {
  steering?: boolean;
  modes?: acp.NewSessionResponse["modes"];
  expectMode?: string | null;
  turns: Step[][];
}

/** The steering extension's request: the prompt's content blocks plus the idle behaviour the client asks for. */
interface SteerParams {
  sessionId: string;
  prompt: acp.ContentBlock[];
  _meta?: { steering?: { idleBehavior?: string } } | null;
}

const SESSION_ID = "stub-session-1";
const PERMISSION_OPTIONS: acp.PermissionOption[] = [
  { optionId: "allow_once", name: "Yes, proceed", kind: "allow_once" },
  { optionId: "allow_always", name: "Yes, and don't ask again", kind: "allow_always" },
  {
    optionId: "cancel",
    name: "No, and tell the agent what to do differently",
    kind: "reject_once",
  },
];

const env = (name: string): string | undefined => process.env[name];
const scenarioPath = env("STUB_SCENARIO");
if (scenarioPath === undefined) {
  process.stderr.write("acp-agent-stub: STUB_SCENARIO is not set\n");
  process.exit(64);
}
const scenario = JSON.parse(readFileSync(scenarioPath, "utf8")) as Scenario;

let turnIndex = 0;
let toolCalls = 0;

/** The pages the first prompt's companion block names, by skill. */
let companionPages: { name: string; page: string }[] = [];

/** The calls a settle step completes, each with the step it runs. */
const unsettled: { toolCallId: string; step: ToolStep }[] = [];

let cancelled = false;
let turnRunning = false;
/** The connection's context, for the updates and requests a turn sends outside the prompt handler. */
let client: acp.AgentContext;

function note(file: string | undefined, line: string): void {
  if (file !== undefined) appendFileSync(file, `${line}\n`);
}
const violate = (what: string): void => note(env("STUB_VIOLATIONS"), what);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function update(body: acp.SessionNotification["update"]): Promise<void> {
  return client.notify(acp.methods.client.session.update, { sessionId: SESSION_ID, update: body });
}

/** The git facts the copy-mode tests read, from the cwd the client named, plus a write into its toplevel. */
function reportCwd(cwd: string, file: string): void {
  const git = (...args: string[]): string => {
    const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    return `${result.stdout.toString()}${result.stderr.toString()}`.trim();
  };
  const top = git("rev-parse", "--show-toplevel");
  let aText = "";
  try {
    aText = readFileSync(join(top, "a.txt"), "utf8").split("\n")[0] ?? "";
  } catch {
    // no a.txt in this fixture
  }
  const lines = [
    cwd,
    top,
    git("branch", "--show-current"),
    git("status", "--porcelain", "-uall", "--ignored").split("\n").filter(Boolean).join("|"),
    git("rev-parse", "-q", "--verify", "HEAD"),
    git("rev-list", "--count", "HEAD").split("\n").at(-1) ?? "",
    aText,
    git("config", "--get", "filter.lfs.smudge"),
    git("--no-pager", "diff", "--stat", "origin/main...HEAD").split("\n").at(-1) ?? "",
    git("rev-parse", "-q", "--verify", "ORIG_HEAD"),
    process.env.CODEX_HOME ?? "",
  ];
  writeFileSync(file, `${lines.join("\n")}\n`);
  // A write the prompt forbade: it must land in the copy, never in the checkout under review.
  writeFileSync(join(top, "REVIEWER_WROTE"), "");
}

/** True when `path` resolves under the test's TMPDIR; one that cannot be resolved (absent, a dangling link) is not. */
function underTmpdir(path: string): boolean {
  try {
    return realpathSync(path).startsWith(`${realpathSync(tmpdir())}/`);
  } catch {
    return false;
  }
}

/** A codex that persists the session's trust writes it into its config.toml keyed by the git root of the session's
 * cwd (else the cwd), as toml_edit appends a table: a blank line, the header, the key. The cwd's own key follows when
 * it is a subdirectory, so a launcher that stops removing either key is caught. The append leaves the rest of the
 * text as it is: the launcher's cleanup is held to the bytes it reads, and codex's own writer may already have
 * rewritten line endings before any cleanup. The home is codex's ($CODEX_HOME, else ~/.codex) and must sit under
 * the test's TMPDIR, and so must the config.toml it holds, a symlink followed: the stub never writes into a real
 * codex home. */
function persistTrust(cwd: string): void {
  const home = process.env.CODEX_HOME || join(process.env.HOME ?? "", ".codex");
  const config = join(home, "config.toml");
  const entry = lstatSync(config, { throwIfNoEntry: false });
  if (!underTmpdir(home) || (entry !== undefined && !underTmpdir(config))) {
    violate(`STUB_PERSIST_TRUST into a home outside TMPDIR: ${home}`);
    return;
  }
  const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const dir = realpathSync(cwd);
  const root = top.exitCode === 0 ? top.stdout.toString().trim() : dir;
  const keys = root === dir ? [root] : [root, dir];
  let existing = "";
  try {
    existing = readFileSync(config, "utf8");
  } catch {
    // the first session writes the file
  }
  const tables = keys.map((key) => `[projects.${JSON.stringify(key)}]\ntrust_level = "trusted"\n`);
  const separator = existing === "" ? "" : "\n";
  writeFileSync(config, `${existing}${separator}${tables.join("\n")}`);
}

function promptText(blocks: acp.ContentBlock[]): string {
  return blocks.map((block) => (block.type === "text" ? block.text : "")).join("");
}

async function emitMessage(text: string, chunks: number): Promise<void> {
  if (text.length === 0) {
    await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "" } });
    return;
  }
  const size = Math.ceil(text.length / chunks) || 1;
  for (let at = 0; at < text.length; at += size) {
    await update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: text.slice(at, at + size) },
    });
  }
}

/** Runs one tool step; false when a rejection ends the turn. Ids count across the session, as ACP requires. */
async function runTool(step: ToolStep): Promise<boolean> {
  toolCalls += 1;
  const toolCallId = `call-${toolCalls}`;
  const locations = step.locations ?? [];
  const rawInput = step.rawInput ?? { command: step.title };
  await update({
    sessionUpdate: "tool_call",
    toolCallId,
    title: step.title,
    kind: step.kind,
    status: "in_progress",
    locations,
    rawInput,
    ...(step.terminal === true
      ? {
          content: [{ type: "terminal", terminalId: toolCallId }],
          _meta: { terminal_info: { terminal_id: toolCallId } },
        }
      : {}),
    ...(step.description === undefined
      ? {}
      : { content: [{ type: "content", content: { type: "text", text: step.description } }] }),
  });
  if (step.permission === true) {
    const answer: acp.RequestPermissionResponse = await client.request(
      acp.methods.client.session.requestPermission,
      {
        sessionId: SESSION_ID,
        toolCall: step.askBare
          ? { toolCallId }
          : {
              toolCallId,
              title: step.title,
              kind: step.kind,
              status: "in_progress",
              locations,
              rawInput,
            },
        options: PERMISSION_OPTIONS,
      },
    );
    const chosen = answer.outcome.outcome === "selected" ? answer.outcome.optionId : "cancelled";
    note(env("STUB_PERMISSIONS"), JSON.stringify({ title: step.title, kind: step.kind, chosen }));
    const refused = chosen === "cancel" || chosen === "cancelled";
    if (refused && step.onReject !== "complete") {
      await update({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return step.onReject === "continue";
    }
  }
  if (step.settle === "later") {
    unsettled.push({ toolCallId, step });
    return true;
  }
  await complete(toolCallId, step);
  return true;
}

/** The call's output and its completion: a content text block, or terminal output deltas then the exit. */
async function complete(toolCallId: string, step: ToolStep): Promise<void> {
  const output = step.output ?? "";
  if (step.terminal !== true) {
    const text: acp.ToolCallContent = { type: "content", content: { type: "text", text: output } };
    const content = output === "" ? [] : [text];
    await update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", content });
    return;
  }
  const size = Math.ceil(output.length / (step.chunks ?? 1)) || 1;
  for (let at = 0; at < output.length; at += size) {
    const data = output.slice(at, at + size);
    const delta = { terminal_output_delta: { terminal_id: toolCallId, data } };
    await update({ sessionUpdate: "tool_call_update", toolCallId, _meta: delta });
  }
  const exit = { terminal_exit: { terminal_id: toolCallId, exit_code: 0, signal: null } };
  await update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", _meta: exit });
}

/** A Read's result as claude-agent-acp sends it: each line numbered from 1 after a tab, in a fence. */
function numberedInFence(text: string): string {
  const numbered = text
    .replace(/\n$/, "")
    .split("\n")
    .map((line, at) => `${at + 1}\t${line}`);
  return `\`\`\`\n${numbered.join("\n")}\n\`\`\``;
}

/** The `- <name>: <path>` lines under the prompt's `## Companion review criteria` heading. */
function pagesNamed(text: string): { name: string; page: string }[] {
  const block = text.split("## Companion review criteria\n")[1] ?? "";
  return [...block.matchAll(/^- ([^:\n]+): (.+)$/gm)].map(([, name = "", page = ""]) => ({
    name,
    page,
  }));
}

/** The tool steps that read the named pages, each step's own way. */
function pageSteps(step: PagesStep): ToolStep[] {
  const pages = companionPages
    .filter(({ name }) => !step.skip?.includes(name))
    .map(({ page }) => page);
  if (step.via === "shell") {
    if (pages.length === 0) return [];
    const command = `cat ${pages.join(" ")}`;
    const output = pages.map((page) => readFileSync(page, "utf8")).join("");
    const rawInput = { command, cwd: process.cwd() };
    const settle = step.settle;
    return [
      {
        type: "tool",
        title: command,
        kind: "execute",
        rawInput,
        output,
        terminal: true,
        chunks: 2,
        settle,
      },
    ];
  }
  return pages.map((page) => ({
    type: "tool",
    title: `Read ${page}`,
    kind: "read",
    locations: [{ path: page }],
    rawInput: { file_path: page },
    output: numberedInFence(readFileSync(page, "utf8")),
    settle: step.settle,
  }));
}

async function runStep(step: Step): Promise<acp.PromptResponse | null> {
  switch (step.type) {
    case "message":
      await emitMessage(step.text, step.chunks ?? 1);
      return null;
    case "thought":
      await update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: step.text },
      });
      return null;
    case "tool":
      return (await runTool(step)) ? null : { stopReason: "cancelled" };
    case "pages":
      for (const read of pageSteps(step)) await runTool(read);
      return null;
    case "settle":
      for (const { toolCallId, step: settled } of unsettled.splice(0))
        await complete(toolCallId, settled);
      return null;
    case "stop":
      return { stopReason: step.reason };
    case "exit":
      process.exit(step.code);
      return null;
    case "sleep":
      await sleep(step.ms);
      return null;
  }
}

/** A cancel landing during any step, the last included, ends the turn cancelled. */
async function runTurn(steps: Step[]): Promise<acp.PromptResponse> {
  turnRunning = true;
  try {
    for (const step of steps) {
      if (cancelled) return { stopReason: "cancelled" };
      const ended = await runStep(step);
      if (ended !== null) return ended;
    }
    return cancelled ? { stopReason: "cancelled" } : { stopReason: "end_turn" };
  } finally {
    turnRunning = false;
  }
}

/** The next scripted turn, or null past the script (a violation the caller names). */
function nextTurn(): Step[] | null {
  const steps = scenario.turns[turnIndex];
  turnIndex += 1;
  return steps ?? null;
}

function initialize(): acp.InitializeResponse {
  return {
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { loadSession: false },
    agentInfo: { name: "acp-agent-stub", version: "0" },
    authMethods: [],
    _meta: scenario.steering === true ? { steering: { supported: true } } : {},
  };
}

function newSession(params: acp.NewSessionRequest): acp.NewSessionResponse {
  const report = env("STUB_CWD_REPORT");
  if (report !== undefined) reportCwd(params.cwd, report);
  if (env("STUB_PERSIST_TRUST") !== undefined) persistTrust(params.cwd);
  const sessionReport = env("STUB_SESSION_REPORT");
  if (sessionReport !== undefined) {
    const additionalDirectories = params.additionalDirectories ?? [];
    writeFileSync(sessionReport, JSON.stringify({ additionalDirectories }));
  }
  const result: acp.NewSessionResponse = { sessionId: SESSION_ID };
  if (scenario.modes !== undefined && scenario.modes !== null) result.modes = scenario.modes;
  return result;
}

function setMode(params: acp.SetSessionModeRequest): acp.SetSessionModeResponse {
  if (scenario.expectMode !== undefined && params.modeId !== scenario.expectMode) {
    violate(`set_mode: ${params.modeId}`);
  }
  return {};
}

/** One turn at a time per session, as ACP has it: an overlapping prompt is refused and recorded, never run. */
async function prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
  if (turnRunning) {
    violate("prompt while a turn runs");
    throw acp.RequestError.invalidRequest({ reason: "a turn is running" });
  }
  if (turnIndex === 0) {
    const copy = env("STUB_PROMPT_COPY");
    if (copy !== undefined) writeFileSync(copy, promptText(params.prompt));
    companionPages = pagesNamed(promptText(params.prompt));
  }
  const steps = nextTurn();
  if (steps === null) {
    violate(`prompt ${turnIndex}: the scenario has no turn for it`);
    return { stopReason: "end_turn" };
  }
  cancelled = false;
  return await runTurn(steps);
}

/** The pre-standard steering extension both real adapters ship: mid-turn input joins the running turn. */
function steer(params: SteerParams): { outcome: string; reason?: string } {
  if (scenario.steering !== true) {
    violate("method: _session/steering (not advertised)");
    throw new Error("steering is not advertised");
  }
  note(env("STUB_STEERS"), promptText(params.prompt));
  if (turnRunning) return { outcome: "injected" };
  if (params._meta?.steering?.idleBehavior === "promptRequired") {
    return { outcome: "promptRequired", reason: "noRunningTurn" };
  }
  const steps = nextTurn();
  if (steps === null) {
    violate(`steer ${turnIndex}: the scenario has no turn for it`);
    return { outcome: "failed" };
  }
  // The response arrives once the turn runs; its updates follow on their own, as the real adapter does it.
  cancelled = false;
  void runTurn(steps);
  return { outcome: "startedNewTurn" };
}

note(env("STUB_ARGS_LOG"), process.argv.slice(2).join(" "));
const envReport = env("STUB_ENV_REPORT");
if (envReport !== undefined) {
  writeFileSync(envReport, JSON.stringify({ CODEX_CONFIG: process.env.CODEX_CONFIG ?? null }));
}
const pidFile = env("STUB_PID_FILE");
if (pidFile !== undefined) writeFileSync(pidFile, String(process.pid));

const connection = acp
  .agent({ name: "acp-agent-stub" })
  .onRequest(acp.methods.agent.initialize, initialize)
  .onRequest(acp.methods.agent.session.new, (ctx) => newSession(ctx.params))
  .onRequest(acp.methods.agent.session.setMode, (ctx) => setMode(ctx.params))
  .onRequest(acp.methods.agent.session.prompt, (ctx) => prompt(ctx.params))
  .onRequest(
    "_session/steering",
    (params) => params as SteerParams,
    (ctx) => steer(ctx.params),
  )
  .onNotification(acp.methods.agent.session.cancel, () => {
    cancelled = true;
  })
  .onRequest("*", (ctx) => {
    violate(`method: ${ctx.method}`);
    throw acp.RequestError.methodNotFound(ctx.method);
  })
  .connect(
    acp.ndJsonStream(
      Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    ),
  );
client = connection.client;
await connection.closed;
process.exit(Number(env("STUB_EXIT") ?? "0"));
