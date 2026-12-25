// The saved target of the fleet source: what `watch` was told and the reading the polls keep, in the
// one shape this daemon writes and reads back. A saved reading in any other shape starts the target
// over on the same fleet, as long as what `watch` was told still reads. fleet-events.mts parses, reads,
// and sums it up; agents.mts and worktrees.mts read and write its entries.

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
import type { infer as Infer } from "zod/mini";
import type { Sidecar, Transcript } from "./transcripts.mts";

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

/** An alert in force: what was said, when it began, the duration said (null for one said once), and how many repeats went out. */
const STANDING = z.strictObject({
  level: z.literal("alert"),
  key: z.string(),
  text: z.string(),
  since: z.string(),
  duration: z.nullable(z.number()),
  repeats: z.number(),
});

export type Standing = Infer<typeof STANDING>;

/** A note said about a state that holds (a stop, a shutdown, an ended turn whose signal arrived), so it is said once. */
const NOTED = z.strictObject({ level: z.literal("note"), key: z.string() });

/** The lead took the agent off the watch when its transcript was `size` bytes: nothing is said of it while the transcript stays that size. */
const REMOVED = z.strictObject({ level: z.literal("removed"), size: z.number() });

/** The reducer's `PendingCall`: a tool call with no result yet. */
const PENDING_CALL = z.strictObject({
  tool: z.string(),
  at: z.string(),
  taskId: z.nullable(z.string()),
  timeoutMs: z.nullable(z.number()),
  shutdown: z.boolean(),
});

/** The reducer's `Child`: an agent this one spawned. */
const CHILD = z.strictObject({
  name: z.nullable(z.string()),
  at: z.string(),
  since: z.string(),
  outcome: z.enum(["running", "finished", "stopped"]),
  finishedAt: z.nullable(z.string()),
});

/** The reducer's `Transcript`. The reducer loads no package, so `toZod` holds the schema to its type: a key that differs, in presence or in being optional, fails the typecheck. */
const TRANSCRIPT = z.toZod<Transcript>()(
  z.strictObject({
    cursor: z.strictObject({ offset: z.number(), ino: z.nullable(z.number()), size: z.number() }),
    state: z.strictObject({
      lastMovedAt: z.nullable(z.string()),
      runSince: z.nullable(z.string()),
      runPending: z.boolean(),
      turn: z.enum(["open", "ended"]),
      pending: z.record(z.string(), PENDING_CALL),
      jobs: z.record(z.string(), z.strictObject({ at: z.string() })),
      children: z.record(z.string(), CHILD),
      stops: z.record(z.string(), z.string()),
      named: z.record(z.string(), z.string()),
      lines: z.number(),
      skipped: z.number(),
    }),
  }),
);

/** The reducer's `Sidecar`: who an agent is and where it works, as `readSidecar` read it from the file beside the transcript. */
const SIDECAR = z.toZod<Sidecar>()(
  z.strictObject({
    name: z.nullable(z.string()),
    description: z.nullable(z.string()),
    agentType: z.nullable(z.string()),
    parentAgentId: z.nullable(z.string()),
    worktreePath: z.nullable(z.string()),
    worktreeBranch: z.nullable(z.string()),
    toolUseId: z.nullable(z.string()),
    spawnedAt: z.string(),
  }),
);

/** One agent as the daemon remembers it: the transcript cursor and state, the sidecar, and what stands said. */
const AGENT = z.strictObject({
  ...TRANSCRIPT.shape,
  path: z.string(),
  sidecar: z.nullable(SIDECAR),
  said: z.nullable(z.discriminatedUnion("level", [STANDING, NOTED, REMOVED])),
});

export type AgentEntry = Infer<typeof AGENT>;

/** One worktree's last reading: the head, the tree size, the activity fingerprint, the dirty-tree reading, and the idle count. */
const WORKTREE = z.strictObject({
  /** The branch checked out, null on a detached head; it names the worktree in the event texts. */
  branch: z.nullable(z.string()),

  /** The head at the last reading; a different one now is a `head` note. */
  headSha: z.nullable(z.string()),

  /** Files at HEAD at the last reading; fewer than half now is a `wipe` alert. */
  treeFileCount: z.nullable(z.number()),

  /** The head and the dirty-tree reading together; a change in either is movement, the daemon's busy flag. */
  fingerprint: z.nullable(z.string()),

  /** The dirty-tree reading alone (newest dirty mtime and status hash): what the idle count watches. */
  tree: z.nullable(z.string()),

  /** Workers and shells counted at the last reading, kept with the row; the idle judgment reads the fresh count, never this. */
  processes: z.strictObject({ workers: z.number(), shells: z.number() }),

  /** Polls in a row with no worker process and an unchanged dirty tree. */
  idlePolls: z.number(),

  /** Whether a worker process or a dirty-tree change was ever seen here in this watch; a worktree that never worked never goes idle. */
  workSeen: z.boolean(),

  /** The idle alert in force, null while none is. */
  said: z.nullable(STANDING),
});

export type WorktreeEntry = Infer<typeof WORKTREE>;

/** A trouble condition in force, with when it was first said. */
const STANDING_TROUBLE = z.strictObject({ text: z.string(), url: z.string(), since: z.string() });

export type StandingTrouble = Infer<typeof STANDING_TROUBLE>;

/** Whole minutes, one or more: what `--quiet-after` takes, and what a saved target holds. */
export const QUIET_AFTER = z.int().check(z.positive());

/** What `watch` was told: kept when the reading beside it is in another shape, so the target starts over on the same fleet. */
export const CONFIG = z.object({
  /** How the target was named: `session`, found by CLAUDE_CODE_SESSION_ID, or a directory path given whole. */
  form: z.enum(["session", "dir"]),

  /** The lead's own transcript, `<project dir>/<session id>.jsonl`. */
  sessionFile: z.string(),

  /** Where Claude Code writes each subagent's transcript and sidecar, `<project dir>/<session id>/subagents`. */
  subagentsDir: z.string(),

  /** Where the harness writes this session's background job output: `<tmp root>/<project slug>/<session id>/tasks`. */
  tasksDir: z.string(),

  /** The repository whose unclaimed worktrees are read, from `--repo`; null reads the agents alone. */
  repo: z.nullable(z.string()),

  /** From `--quiet-after`: an open turn with nothing pending is stuck after this long. */
  quietAfterMinutes: QUIET_AFTER,
});

/** One watched fleet as carried from poll to poll: what `watch` was told, and the reading the polls keep. */
export const TARGET = z.strictObject({
  ...CONFIG.shape,

  /** Polls done so far; an agent present at the first is not started. */
  polls: z.number(),

  /** Every fleet agent read so far, by agentId; one the listing dropped stays, its claims and its alert cleared. */
  agents: z.record(z.string(), AGENT),

  /** The lead's own transcript: its children and stops judge the agents, its named paths claim worktrees. */
  lead: TRANSCRIPT,

  /** The last reading of every unclaimed worktree, by path; one discovery no longer lists is dropped, with a `gone` note unless an agent claims it. */
  worktrees: z.record(z.string(), WORKTREE),

  /** The trouble conditions in force, by key. */
  trouble: z.record(z.string(), STANDING_TROUBLE),

  /** Whether the subagents directory has ever been listed; before the first worker is spawned it does not exist, and that is an empty fleet. */
  subagentsListed: z.boolean(),
});

export type Target = Infer<typeof TARGET>;
