// The reviewer as an ACP session: the adapter spawned over stdio, one prompt, every session update
// and permission request written to the capture as one JSON line, and the turn's stop reason as the
// outcome. run-review.mts picks the adapter, the mode, the permission policy, and where it runs;
// verdict.mts reads the capture.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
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
import { Readable, Writable } from "node:stream";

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

const acp = await import("@agentclientprotocol/sdk");

/** What the policy judges: the tool call's kind, its title, the paths it names, and its raw input (the structured
 * request behind a permission, null when no message carried one). */
export interface ToolCallFacts {
  kind: string;
  title: string;
  locations: string[];
  rawInput: unknown;
}

export type PermissionAnswer = "allow" | "deny";

export type PermissionPolicy = (toolCall: ToolCallFacts) => PermissionAnswer;

export interface AcpSession {
  /** The adapter binary on PATH. */
  adapter: string;

  /** The adapter's arguments. */
  args: string[];

  /** Where the adapter runs: the checkout, or the snapshot copy's twin of the cwd. */
  cwd: string | undefined;

  /** The session's additional directories beside its cwd, absolute; empty sends none. */
  additionalDirectories: string[];

  /** The adapter's environment; undefined inherits the launcher's. */
  env: NodeJS.ProcessEnv | undefined;

  /** The session mode the review needs, by the id the adapter advertises. */
  mode: string;

  /** The review prompt, the one user turn of the session. */
  prompt: string;

  /** Answers each permission request. */
  policy: PermissionPolicy;

  /** One JSON object per call, the capture verdict.mts reads. */
  capture: (line: Record<string, unknown>) => void;

  /** The adapter's stderr, chunk by chunk. */
  stderr: (chunk: Buffer) => void;
}

/** How the session ended: the turn's stop reason, or why no turn completed. A failure with `adapterGone` is
 * the adapter's stream closing under the turn, so the process died or exited mid-turn; without it the adapter
 * was alive and answered. */
export type AcpEnd =
  | { kind: "stop"; stopReason: string }
  | { kind: "failed"; reason: string; adapterGone: boolean };

export interface AcpRun {
  child: ChildProcess;
  done: Promise<AcpEnd>;
}

type PermissionRequest = import("@agentclientprotocol/sdk").RequestPermissionRequest;
type PermissionResponse = import("@agentclientprotocol/sdk").RequestPermissionResponse;
type SessionNotification = import("@agentclientprotocol/sdk").SessionNotification;
type NewSessionRequest = import("@agentclientprotocol/sdk").NewSessionRequest;
type NewSessionResponse = import("@agentclientprotocol/sdk").NewSessionResponse;
type PromptResponse = import("@agentclientprotocol/sdk").PromptResponse;

/** The option that carries the policy's answer: the first allow_* or reject_* the adapter offers; with none, the
 * request is cancelled, which every adapter reads as a refusal. */
function chooseOption(
  request: PermissionRequest,
  answer: PermissionAnswer,
): PermissionResponse["outcome"] {
  const wanted =
    answer === "allow" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of wanted) {
    const option = request.options.find((candidate) => candidate.kind === kind);
    if (option !== undefined) return { outcome: "selected", optionId: option.optionId };
  }
  return { outcome: "cancelled" };
}

/** The facts a permission request carries, backed by the tool call's announcement when the request leaves a field
 * out (the SDK lets a request name the call by id alone). A kind no message gave is "other", which the policies
 * refuse; the one `other` a policy allows, codex's network-only grant inside the copy, names its kind itself. */
export function permissionFacts(
  toolCall: {
    toolCallId: string;
    kind?: string | null;
    title?: string | null;
    locations?: { path: string }[] | null;
    rawInput?: unknown;
  },
  announced: ReadonlyMap<string, ToolCallFacts>,
): ToolCallFacts {
  const earlier = announced.get(toolCall.toolCallId);
  const locations = toolCall.locations ?? null;
  return {
    kind: toolCall.kind ?? earlier?.kind ?? "other",
    title: toolCall.title ?? earlier?.title ?? "",
    locations:
      locations === null ? (earlier?.locations ?? []) : locations.map((location) => location.path),
    rawInput: toolCall.rawInput ?? earlier?.rawInput ?? null,
  };
}

/** Remembers a tool call as its updates announce it, so a later permission request can be read against it: the
 * same merge as a request's, over the earlier announcement. */
function announce(
  announced: Map<string, ToolCallFacts>,
  update: SessionNotification["update"],
): void {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return;

  announced.set(update.toolCallId, permissionFacts(update, announced));
}

/** The adapter's modes as it advertised them on session/new; an adapter without modes offers none. */
function modeIds(opened: NewSessionResponse): string[] {
  return opened.modes?.availableModes.map((mode) => mode.id) ?? [];
}

/** Starts the adapter and runs one review turn against it. The child is the caller's to end once `done`
 * settles: the adapter idles after the turn, and a kill is how every review ends. */
export function startAcpSession(session: AcpSession): AcpRun {
  const child = spawn(session.adapter, session.args, {
    cwd: session.cwd,
    env: session.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  child.stderr?.on("data", session.stderr);
  // The node stream's end is EOF, the adapter gone, and fires synchronously, before the SDK's rejection
  // reaches the catch below; close is not it, the SDK closes the reader itself after an alive adapter answers.
  let adapterGone = false;
  child.stdout?.on("end", () => {
    adapterGone = true;
  });
  const stream = acp.ndJsonStream(
    Writable.toWeb(child.stdin as NodeJS.WritableStream),
    Readable.toWeb(child.stdout as NodeJS.ReadableStream) as ReadableStream<Uint8Array>,
  );

  const announced = new Map<string, ToolCallFacts>();
  const done: Promise<AcpEnd> = acp
    .client({ name: "rubber-duck-review" })
    .onRequest(acp.methods.client.session.requestPermission, (ctx) => {
      const request = ctx.params as PermissionRequest;
      const facts = permissionFacts(request.toolCall, announced);
      const answer = session.policy(facts);
      const outcome = chooseOption(request, answer);
      const { toolCallId } = request.toolCall;
      session.capture({ event: "permission", toolCallId, ...facts, answer, outcome });
      return { outcome };
    })
    .onNotification(acp.methods.client.session.update, (ctx) => {
      const { update } = ctx.params as SessionNotification;
      announce(announced, update);
      session.capture({ event: "update", update });
    })
    .connectWith(stream, async (ctx): Promise<AcpEnd> => {
      await ctx.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
      });
      const opening: NewSessionRequest = { cwd: session.cwd ?? process.cwd(), mcpServers: [] };
      if (session.additionalDirectories.length > 0) {
        opening.additionalDirectories = session.additionalDirectories;
      }
      const opened = (await ctx.request(
        acp.methods.agent.session.new,
        opening,
      )) as NewSessionResponse;
      const modes = modeIds(opened);
      session.capture({ event: "session", sessionId: opened.sessionId, modes });
      if (!modes.includes(session.mode)) {
        const offered = modes.length === 0 ? "it lists no modes" : `it lists ${modes.join(", ")}`;
        return {
          kind: "failed",
          reason: `the adapter offers no ${session.mode} mode\n${offered}`,
          adapterGone: false,
        };
      }
      if (opened.modes?.currentModeId !== session.mode) {
        await ctx.request(acp.methods.agent.session.setMode, {
          sessionId: opened.sessionId,
          modeId: session.mode,
        });
      }
      const response = (await ctx.request(acp.methods.agent.session.prompt, {
        sessionId: opened.sessionId,
        prompt: [{ type: "text", text: session.prompt }],
      })) as PromptResponse;
      session.capture({ event: "stop", stopReason: response.stopReason });
      return { kind: "stop", stopReason: response.stopReason };
    })
    .catch((error: unknown): AcpEnd => ({ kind: "failed", reason: reasonOf(error), adapterGone }));

  return { child, done };
}

/** The adapter's stream closing mid-turn surfaces as the SDK's rejection; the text names the cause as far as it is known. */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `the ACP session failed: ${message}`;
}
