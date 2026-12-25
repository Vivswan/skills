#!/usr/bin/env bun
// The fleet source: what each agent of a Claude Code session is stuck on, read from its transcript,
// and what moved in each worktree no agent claims, delivered by the session-events daemon installed
// beside this skill. An alert is a message to the lead; a note is a line in the events log, read
// with `wait`, and `status` lists the alerts in force. The daemon says what holds and for how long;
// judgment stays the lead's.
//
//   bun "<skill-dir>/scripts/fleet-events.mts" daemon                              # once per session, as a BACKGROUND task
//   bun "<skill-dir>/scripts/fleet-events.mts" watch session --repo /abs/repo
//   bun "<skill-dir>/scripts/fleet-events.mts" watch /abs/session-dir --quiet-after 5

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
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { EventInput, Io, PollResult } from "../../session-events/scripts/session-events.mts";
import {
  agentName,
  agentTransition,
  jobsOutputTrouble,
  readAgents,
  TRANSCRIPT_NAME,
} from "./fleet/agents.mts";
import type { AgentEntry, StandingTrouble, Target } from "./fleet/target.mts";
import {
  claudeConfigDir,
  initialTranscript,
  locateSession,
  projectsRoot,
  readTranscript,
} from "./fleet/transcripts.mts";
import {
  byTime,
  FleetReadError,
  fileUrl,
  oneLine,
  reasonOf,
  type Trouble,
  WRAPPER_PID,
} from "./fleet/util.mts";
import { readWorktrees } from "./fleet/worktrees.mts";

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
const { CONFIG, QUIET_AFTER, TARGET } = await import("./fleet/target.mts");

// The command that puts the session-events skill beside this one, where the import below resolves it.
const INSTALL = "npx skills add Vivswan/skills -g --skill session-events";

// The script a user runs. The self-build runs this file as its bundle in `.build/`, beside `scripts/`.
const ENTRY = join(dirname(import.meta.dir), "scripts", "fleet-events.mts");

// The `--quiet-after` default, as `--help` prints it.
const DEFAULT_QUIET_AFTER_MINUTES = 10;

// Where the harness keeps its per-user temp root when CLAUDE_CODE_TMPDIR names none: never the OS temp dir, which macOS puts elsewhere.
const HARNESS_TMP = "/tmp";

// What `unwatch` takes for one agent of a watched fleet: its name as the event texts spell it, or its agentId.
const AGENT_PART = /^agent:(.+)$/;

let base: typeof import("../../session-events/scripts/session-events.mts");
try {
  base = await import("../../session-events/scripts/session-events.mts");
} catch {
  console.error(
    `broken: the session-events skill is not installed beside this one\nnext: ${INSTALL}`,
  );
  process.exit(2);
}
const { runEvents, UsageError } = base;

// --- the target -------------------------------------------------------------------

function flagValue(flag: string, value: string | undefined): string {
  if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
  return value;
}

function repoOf(value: string): string {
  if (!isAbsolute(value)) throw new UsageError(`--repo must be an absolute path, got: ${value}`);
  return resolve(value);
}

function quietAfterOf(value: string): number {
  const minutes = QUIET_AFTER.safeParse(/^\d+$/.test(value) ? Number(value) : null);
  if (!minutes.success) {
    throw new UsageError(`--quiet-after must be a positive whole number of minutes, got: ${value}`);
  }
  return minutes.data;
}

function parseFlags(flags: string[]): { repo: string | null; quietAfterMinutes: number } {
  let repo: string | null = null;
  let quietAfterMinutes = DEFAULT_QUIET_AFTER_MINUTES;
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i] as string;
    if (flag !== "--repo" && flag !== "--quiet-after") {
      throw new UsageError(`unknown option: ${flag}`);
    }

    const value = flagValue(flag, flags[i + 1]);
    if (flag === "--repo") repo = repoOf(value);
    else quietAfterMinutes = quietAfterOf(value);
  }
  return { repo, quietAfterMinutes };
}

/** The harness's tasks directory for a session: its temp root (`CLAUDE_CODE_TMPDIR`, else `/tmp` whatever the OS temp dir is), `claude-<uid>`, the project slug, the session id, `tasks`. */
function tasksDirOf(sessionDir: string, env: NodeJS.ProcessEnv = process.env): string {
  const root = join(env.CLAUDE_CODE_TMPDIR || HARNESS_TMP, `claude-${process.getuid?.() ?? 0}`);
  return join(root, basename(dirname(sessionDir)), basename(sessionDir), "tasks");
}

/** A target's reading before its first poll: nothing read, nothing said. */
function emptyReading(): Omit<Target, keyof typeof CONFIG.shape> {
  return {
    polls: 0,
    agents: {},
    lead: initialTranscript(),
    worktrees: {},
    trouble: {},
    subagentsListed: false,
  };
}

/** The `session` target's transcript paths, by the session id under Claude Code's config dir. A session
 * that config dir has not written, and a lookup that could not read a candidate, are this target's usage error. */
function sessionTargetPaths(): { sessionFile: string; subagentsDir: string } {
  const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
  if (sessionId === undefined || sessionId === "") {
    throw new UsageError(
      "CLAUDE_CODE_SESSION_ID is unset, so this is not a Claude Code session",
      "pass the session directory instead",
    );
  }
  const configDir = claudeConfigDir();
  let found: ReturnType<typeof locateSession>;
  try {
    found = locateSession(sessionId, configDir, process.cwd());
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (found === null) {
    throw new UsageError(
      `no transcript ${sessionId}.jsonl under ${projectsRoot(configDir)}\nCLAUDE_CODE_SESSION_ID names a session this config dir has not written`,
    );
  }
  return found;
}

/** `session` resolves here, in the CLI process, by the session id under Claude Code's config dir; a path must be an existing absolute directory. */
function parseTarget(args: string[]): Target {
  const [text, ...flags] = args;
  const options = parseFlags(flags);

  let form: Target["form"];
  let paths: { sessionFile: string; subagentsDir: string };
  if (text === "session") {
    form = "session";
    paths = sessionTargetPaths();
  } else {
    const dir = text as string;
    if (!isAbsolute(dir))
      throw new UsageError(`target must be session or an absolute path, got: ${dir}`);
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new UsageError(`not a directory: ${dir}`);
    }
    form = "dir";
    const sessionDir = resolve(dir);
    paths = {
      sessionFile: join(dirname(sessionDir), `${basename(sessionDir)}.jsonl`),
      subagentsDir: join(sessionDir, "subagents"),
    };
  }

  return {
    form,
    ...paths,
    tasksDir: tasksDirOf(dirname(paths.subagentsDir)),
    ...options,
    ...emptyReading(),
  };
}

// --- the poll ----------------------------------------------------------------------

/** The trouble events: each condition is an alert once when it begins, and a restored note once when it is gone. */
function troubleTransitions(
  target: Target,
  trouble: Map<string, Trouble>,
  nowMs: number,
): EventInput[] {
  const events: EventInput[] = [];
  const since = new Date(nowMs).toISOString();
  const ledger: Record<string, StandingTrouble> = {};
  // An alert is one line: a reason from git or lsof may arrive with newlines.
  for (const [key, entry] of trouble) {
    const text = oneLine(entry.text);
    const known = target.trouble[key];
    if (known === undefined) events.push({ kind: "trouble", level: "alert", text, url: entry.url });
    ledger[key] = { text, url: entry.url, since: known?.since ?? since };
  }
  for (const [key, { url }] of Object.entries(target.trouble)) {
    if (trouble.has(key)) continue;
    events.push({ kind: "restored", level: "note", text: "fleet: reading restored", url });
  }
  target.trouble = ledger;
  return events;
}

/** Every reading and judgment of one poll, on `draft`; a fleet-wide read that fails throws before anything is judged. */
async function readFleet(
  draft: Target,
  nowMs: number,
  io: Io,
): Promise<{ events: EventInput[]; busy: boolean; trouble: Map<string, Trouble> }> {
  const trouble = new Map<string, Trouble>();
  let busy = false;

  try {
    busy = readTranscript(draft.lead, draft.sessionFile);
  } catch (error) {
    const reason = reasonOf(error);
    throw new FleetReadError(
      "session",
      `fleet: cannot read the session transcript: ${reason}`,
      fileUrl(draft.sessionFile),
    );
  }

  const agents = readAgents(draft, trouble, io);
  busy ||= agents.busy;

  const worktrees =
    draft.repo === null
      ? { events: [], busy: false }
      : await readWorktrees(draft, draft.repo, trouble, nowMs);
  busy ||= worktrees.busy;

  // An agent whose read failed this poll still waits on the jobs its last reading held.
  const jobsOutput = jobsOutputTrouble(draft, [...agents.refreshed, ...agents.failed.keys()]);
  if (jobsOutput !== null) trouble.set("tasks", jobsOutput);

  const transitions: EventInput[] = [];
  for (const agentId of agents.refreshed) {
    const entry = draft.agents[agentId] as AgentEntry;
    // An agent the lead took off the watch comes back once its transcript has moved since then, judged afresh.
    if (entry.said?.level === "removed") {
      if (entry.cursor.size === entry.said.size) continue;
      entry.said = null;
    }

    const event = agentTransition(draft, agentId, entry, nowMs, io, agents.failed);
    if (event !== null) transitions.push(event);
  }

  draft.polls += 1;
  return { events: [...agents.events, ...transitions, ...worktrees.events], busy, trouble };
}

/** The one trouble alert of a failed fleet-wide read, said on entering; the conditions already in force stay recorded. */
function troubleOnly(target: Target, failure: FleetReadError, nowMs: number): PollResult {
  const events: EventInput[] = [];
  if (!Object.hasOwn(target.trouble, failure.key)) {
    events.push({ kind: "trouble", level: "alert", text: failure.message, url: failure.url });
    target.trouble[failure.key] = {
      text: failure.message,
      url: failure.url,
      since: new Date(nowMs).toISOString(),
    };
  }
  return { events, busy: false };
}

/**
 * The target a poll starts from: the saved one when it is in the shape this daemon writes. Any
 * other shape (another version's, a hand edit) starts the target over under its own
 * configuration, and the log says so.
 *
 * @throws {Error} the configuration is unreadable too, so nothing says what to watch
 */
function readTarget(saved: unknown, key: string, io: Io): Target {
  const read = TARGET.safeParse(saved);
  if (read.success) return read.data;

  const config = CONFIG.safeParse(saved);
  if (!config.success) {
    throw new Error(`${key}: the saved target names nothing this daemon can watch; watch it again`);
  }

  io.log(`${key}: the saved state is in no shape this daemon writes; the target starts over`);
  return { ...config.data, ...emptyReading() };
}

/**
 * One poll of a saved target, read and judged on a draft copy: the events, and the target to keep.
 * A fleet-wide read that fails (the session transcript, the subagents listing, the worktree
 * discovery, or any dependency read added later that throws past the per-agent catches) discards
 * the draft: no transition is said, no counter moves, every continuity stays as it was read, and
 * the one trouble event is said. A poll that reads keeps the draft. An error that is not a read
 * failure is the daemon's failed poll, which saves nothing.
 */
async function pollTarget(
  saved: unknown,
  key: string,
  nowMs: number,
  io: Io,
): Promise<{ result: PollResult; target: Target }> {
  const target = readTarget(saved, key, io);
  const draft = structuredClone(target);
  let outcome: Awaited<ReturnType<typeof readFleet>>;
  try {
    outcome = await readFleet(draft, nowMs, io);
  } catch (error) {
    if (!(error instanceof FleetReadError)) throw error;
    io.log(error.message);
    return { result: troubleOnly(target, error, nowMs), target };
  }

  const events = [...troubleTransitions(draft, outcome.trouble, nowMs), ...outcome.events];
  return { result: { events, busy: outcome.busy }, target: draft };
}

// The daemon lands each entry of `targets` as it stands when the poll returns: the target a poll kept replaces the saved one.
async function poll(targets: Record<string, Target>, io: Io): Promise<PollResult> {
  const nowMs = Date.now();
  const events: EventInput[] = [];
  let busy = false;
  for (const [key, saved] of Object.entries(targets)) {
    const polled = await pollTarget(saved, key, nowMs, io);
    targets[key] = polled.target;
    events.push(...polled.result.events);
    busy ||= polled.result.busy;
  }
  return { events, busy };
}

/** The agent transcripts the subagents directory holds now, what every poll reads: a count, none before the first spawn makes the directory, or the code of a listing that failed. */
function listedAgents(target: Target): string {
  try {
    const names = readdirSync(target.subagentsDir);
    return String(names.filter((name) => TRANSCRIPT_NAME.test(name)).length);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "error";
    return code === "ENOENT" ? "0" : `not listed, ${code}`;
  }
}

/** What the target reads now, then the alerts in force, oldest first: a quiet target is told from an empty one. */
function summary(target: Target): string[] {
  // A state in another shape has no poll behind it yet: the next one starts the target over.
  const read = TARGET.safeParse(target);
  if (!read.success) return [];

  const saved = read.data;
  const standing: Array<{ since: string; text: string }> = [];
  for (const entry of Object.values(saved.agents)) {
    if (entry.said?.level === "alert") standing.push(entry.said);
  }
  for (const entry of Object.values(saved.worktrees)) {
    if (entry.said !== null) standing.push(entry.said);
  }
  standing.push(...Object.values(saved.trouble));

  const agents = listedAgents(saved);
  const reading =
    saved.repo === null
      ? `reading: agents ${agents}`
      : `reading: agents ${agents}, unclaimed worktrees ${Object.keys(saved.worktrees).length}`;

  const removed = Object.entries(saved.agents)
    .filter(([, entry]) => entry.said?.level === "removed")
    .map(([agentId, entry]) => agentName(agentId, entry));
  const off = removed.length > 0 ? [`removed: ${removed.sort().join(", ")}`] : [];

  return [
    reading,
    ...off,
    ...standing.sort(byTime((entry) => entry.since)).map((entry) => entry.text),
  ];
}

/**
 * `unwatch agent:<name>`: takes the agent with that agentId, else every agent of that name, off the
 * watch, in every fleet that has read one. The removal holds the transcript's size as it is now,
 * so a line written before the command does not bring the agent back. False when the text is no
 * agent's, so the daemon says it is not watched.
 */
function unwatchAgent(targets: Record<string, Target>, text: string): boolean {
  const name = AGENT_PART.exec(text)?.[1];
  if (name === undefined) return false;

  let found = false;
  for (const target of Object.values(targets)) {
    // A state in another shape has no agent read yet: the next poll starts that target over.
    if (!TARGET.safeParse(target).success) continue;

    const named = Object.keys(target.agents).filter(
      (agentId) => agentName(agentId, target.agents[agentId]) === name,
    );
    for (const agentId of Object.hasOwn(target.agents, name) ? [name] : named) {
      const entry = target.agents[agentId] as AgentEntry;
      const size = statSync(entry.path, { throwIfNoEntry: false })?.size ?? entry.cursor.size;
      entry.said = { level: "removed", size };
      found = true;
    }
  }
  return found;
}

runEvents<Target>({
  name: "fleet-events",
  entry: ENTRY,
  wrapperPid: WRAPPER_PID ?? undefined,
  interval: 60,
  idleInterval: 300,
  usage: [
    "  --repo <root>      watch: also read this repository's worktrees no agent claims, an absolute path",
    `  --quiet-after <m>  watch: an open turn with nothing pending is stuck past m minutes (default: ${DEFAULT_QUIET_AFTER_MINUTES})`,
    "target: session, this session's transcript and subagents dir under Claude Code's config dir",
    "        an absolute path to a session directory",
    "unwatch agent:<x>  takes the agent with agentId x, else every agent named x, off the watch",
    "        until its transcript moves again, listed by status under removed:",
    "needs:  the session-events skill beside this one, else every command exits 2 naming the install",
  ],
  parseTarget,
  poll,
  summary,
  unwatchPart: unwatchAgent,
});
