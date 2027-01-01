import { test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { exitStatus } from "../../helpers/exit-status";
import { tempDirs } from "../../helpers/temp-dirs";

// Every verdict branch of retire-branch.mts is forced by a scratch repository
// built to produce it, run through the REAL entry point as a child. Cases are
// independent (own repository under the launcher's TMPDIR) and run in a pool.
// The fixtures need git 2.48 (`worktree add --relative-paths`); the script's own
// floor is 2.45.

export const SCRIPT = join(ROOT, "skills", "worktree-hygiene", "scripts", "retire-branch.mts");
export const MODULES = [
  SCRIPT,
  join(dirname(SCRIPT), "retire", "read.mts"),
  join(dirname(SCRIPT), "retire", "refs.mts"),
  join(dirname(SCRIPT), "retire", "landing.mts"),
  join(dirname(SCRIPT), "retire", "worktrees.mts"),
  join(dirname(SCRIPT), "retire", "capture.mts"),
  join(dirname(SCRIPT), "retire", "writers.mts"),
  join(dirname(SCRIPT), "retire", "judge.mts"),
];
export const REAL_GIT = Bun.which("git") ?? "/usr/bin/git";
export const REAL_LSOF = Bun.which("lsof") ?? "/usr/bin/lsof";
export const CASE_TIMEOUT_MS = 240_000;

export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_USAGE = 2;
export const EXIT_BROKEN = 3;

/** The command's own --help, read once. */
let helpText: Promise<string> | undefined;
export function help(): Promise<string> {
  helpText ??= spawnText([process.execPath, SCRIPT, "--help"], { timeoutMs: 30_000 }).then((run) =>
    run.stdout.trimEnd(),
  );
  return helpText;
}

// A fixture step only a shell can spell (a byte that is not UTF-8 in a name); the
// script reads its arguments as $1, $2, ...
export async function sh(script: string, ...args: string[]): Promise<void> {
  const run = await spawnText(["sh", "-c", script, "sh", ...args], { timeoutMs: 30_000 });
  if (run.status !== 0) throw new Error(`fixture: ${script}: ${run.stderr}`);
}

// --- pool -------------------------------------------------------------------

let running = 0;
const waiting: Array<() => void> = [];
const POOL_SIZE = availableParallelism();

async function withSlot<T>(body: () => Promise<T>): Promise<T> {
  if (running >= POOL_SIZE) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await body();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

// One owner of temp fixtures per test file, since bun:test binds afterAll to the file
// that registers it: each file calls this once and runs its cases through `scenario`.
export function retireHarness(): {
  scenario: (name: string, body: (workspace: string) => Promise<void>) => void;
  rootless: (name: string, body: (workspace: string) => Promise<void>) => void;
} {
  const temp = tempDirs();
  return {
    scenario(name, body) {
      test.concurrent(
        name,
        () => withSlot(() => body(temp.dir("retire-branch-"))),
        CASE_TIMEOUT_MS,
      );
    },
    // A case that takes a permission away: uid 0 reads through any mode, so it is
    // skipped as root (CI) and run by a user.
    rootless(name, body) {
      test.concurrent.skipIf(process.getuid?.() === 0)(
        name,
        () => withSlot(() => body(temp.dir("retire-branch-"))),
        CASE_TIMEOUT_MS,
      );
    },
  };
}

// --- child processes --------------------------------------------------------

export interface Spawned {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export async function spawnText(
  argv: string[],
  options: { cwd?: string; env?: Record<string, string>; timeoutMs: number },
): Promise<Spawned> {
  const child = Bun.spawn(argv, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeoutMs,
    killSignal: "SIGKILL",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status: exitStatus(child, argv, stderr), stdout, stderr };
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await spawnText(["git", ...args], { cwd, timeoutMs: 30_000 });
  if (result.status !== 0) {
    throw new Error(`fixture: git ${args.join(" ")} in ${cwd} failed: ${result.stderr}`);
  }
  return result.stdout;
}

export async function gitStatus(cwd: string, ...args: string[]): Promise<number> {
  return (await spawnText(["git", ...args], { cwd, timeoutMs: 30_000 })).status;
}

/** Raw stdout bytes, for listings whose paths need not be valid UTF-8. */
export async function gitBytes(
  cwd: string,
  input: Uint8Array | undefined,
  ...args: string[]
): Promise<Buffer> {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    env: process.env,
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (child.exitCode !== 0) {
    throw new Error(`fixture: git ${args.join(" ")} in ${cwd} exited ${child.exitCode}: ${stderr}`);
  }
  return Buffer.from(stdout);
}

export async function rev(cwd: string, ref: string): Promise<string> {
  return (await git(cwd, "rev-parse", ref)).trim();
}

/** The ref's state: its sha, `symref:<target>` (dangling or not), "absent", or "unreadable:<codes>". */
export async function tip(repo: string, branch: string): Promise<string> {
  const ref = `refs/heads/${branch}`;
  const symref = await spawnText(["git", "symbolic-ref", "-q", ref], {
    cwd: repo,
    timeoutMs: 30_000,
  });
  if (symref.status === 0) return `symref:${symref.stdout.trim()}`;
  // By the exact name: rev-parse alone would read a branch literally named
  // refs/heads/<branch> as this one once this one is gone.
  const exists = await spawnText(["git", "show-ref", "--exists", ref], {
    cwd: repo,
    timeoutMs: 30_000,
  });
  if (exists.status === 2 && symref.status === 1) return "absent";
  if (exists.status !== 0) return `unreadable:${exists.status}/${symref.status}`;
  const resolved = await spawnText(["git", "rev-parse", "--verify", "--quiet", ref], {
    cwd: repo,
    timeoutMs: 30_000,
  });
  if (resolved.status === 0) return resolved.stdout.trim();
  return `unreadable:${resolved.status}/${symref.status}`;
}

// --- the outcome ------------------------------------------------------------

export interface Site {
  /** The repository `tip` reads the watched branch in, before and after the run. */
  readonly repo: string;

  /** The branch whose tip is watched across the run (default: topic). */
  readonly branch?: string;

  /** The worktree whose survival is watched across the run. */
  readonly tree?: string;
}

export interface Outcome {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly branch: "unchanged" | "moved" | "absent";
  readonly tree: "present" | "absent" | "none";
}

// Placeholders let a whole transcript be pinned: the workspace path (as given and
// as git canonicalises it), process ids, and seven-hex commit ids numbered by first
// appearance, so swaps are visible and a longer id stays in the transcript as a fault.
// A commit a case named ahead of the run keeps its own placeholder, outside the numbering.
export function normalize(text: string, ws: string, numbered = new Map<string, string>()): string {
  const numberedSoFar = (): number =>
    [...numbered.values()].filter((name) => /^<sha\d+>$/.test(name)).length;
  return text
    .replaceAll(realpathSync(ws), "<ws>")
    .replaceAll(ws, "<ws>")
    .replace(/\bpid \d+\b/g, "pid <pid>")
    .replace(/refs\/retire-branch\/\d+\//g, "refs/retire-branch/<pid>/")
    .replace(/\b[0-9a-f]{7}\b/g, (hex) => {
      const name = numbered.get(hex) ?? `<sha${numberedSoFar() + 1}>`;
      numbered.set(hex, name);
      return name;
    })
    .trimEnd();
}

export function branchFate(before: string, after: string): Outcome["branch"] {
  if (after === "absent") return "absent";
  if (after === before) return "unchanged";
  return "moved";
}

export function treeFate(tree: string | undefined): Outcome["tree"] {
  if (tree === undefined) return "none";
  if (existsSync(tree)) return "present";
  return "absent";
}

/**
 * The one assertion shape: exit code, complete transcript, and what the run did to the repository.
 * `known` names commits ahead of the run, placeholder to sha, so a line that must name one
 * specific commit is pinned to it rather than to its place in the numbering.
 */
export async function retire(
  ws: string,
  site: Site,
  args: string[],
  options: {
    env?: Record<string, string>;
    cwd?: string;
    script?: string;
    known?: Record<string, string>;
  } = {},
): Promise<Outcome> {
  const branch = site.branch ?? "topic";
  const before = await tip(site.repo, branch);
  const result = await spawnText([process.execPath, options.script ?? SCRIPT, ...args], {
    cwd: options.cwd,
    env: options.env,
    timeoutMs: 120_000,
  });
  const after = await tip(site.repo, branch);
  const numbered = new Map<string, string>(
    Object.entries(options.known ?? {}).map(([name, sha]) => [sha.slice(0, 7), `<${name}>`]),
  );
  return {
    status: result.status,
    stdout: normalize(result.stdout, ws, numbered),
    stderr: normalize(result.stderr, ws, numbered),
    branch: branchFate(before, after),
    tree: treeFate(site.tree),
  };
}

// Placeholders name commits by first appearance: <sha1> the fetched mainline, <sha2> the branch tip.
// After a move the re-check names the branch again, RECHECKED, and the moved line above it says why.

export const lines = (...text: string[]): string => text.join("\n");
export const step = (label: string, fact: string): string => `${label.padEnd(9)} ${fact}`;
export const block = (
  verdict: string,
  fact: string,
  detail: string[] = [],
  next?: string,
): string =>
  lines(
    `${verdict}: ${fact}`,
    ...detail.flatMap((item) => item.split("\n")).map((line) => `  ${line}`),
    ...(next === undefined ? [] : [`next: ${next}`]),
  );
export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
export const FETCH = step(
  "fetch",
  "origin/main is at <sha1>, the remote-tracking ref was already current",
);
export const FETCH_STALE = step(
  "fetch",
  "origin/main is at <sha1>, the pre-fetch origin/main was stale at <sha2>",
);
export const BRANCH = step("branch", "refs/heads/topic is at <sha2>");
export const LANDED = step("landed", "by ancestry, topic is contained in <sha1>");
export const NO_TREE = step("worktree", "no worktree holds refs/heads/topic");
export const HELD = step("recheck", "origin/main did not move, the gates still hold");
export const MOVED = step("recheck", "origin/main moved from <sha1> to <sha3> while the gates ran");
export const RECHECKED = "topic";
export const DELETED = step("delete", "deleted refs/heads/topic, it was at <sha2>");
export const RETIRED = block("ok", "topic retired at <sha2>, it landed on origin/main");
export const SKIPPED = step(
  "worktree",
  "live-writer probe skipped by --no-writer-check, no evidence either way",
);
export const ALLOW_NO_TREE = lines(FETCH, BRANCH, LANDED, NO_TREE, HELD, DELETED, RETIRED);
export const UNLANDED_NEXT = "land the branch first, or remove its worktree alone with --worktree";
export const USAGE_FORMS = [
  "retire-branch.mts --branch <name> [options]",
  "retire-branch.mts --branch <name> --pushed [options]",
  "retire-branch.mts --worktree <path> [options]",
];
export const listIgnored = (tree: string): string =>
  step(
    "worktree",
    `list them with: git -C '${tree}' -c core.ignoreCase=false -c core.fsmonitor=false status --porcelain -uall --ignore-submodules=none --ignored`,
  );
export const HOLDS_WORK_NEXT = "clear what is listed, or keep the worktree";

export const landedByMerge = (label = "topic"): string =>
  step("landed", `by three-way merge, ${label} merges into <sha1> without changing its tree`);
export const landedBySquash = (label = "topic", commit = "<sha3>"): string =>
  step("landed", `by squash, ${label} matches ${commit} on origin/main`);
export const notContained = (label = "topic", subject = "<sha2>", reference = "<sha1>"): string =>
  `${label} at ${subject} is not contained in the mainline tip ${reference}`;
export const noSquash = (base = "<sha3>"): string =>
  `its patch matches no commit on origin/main since the merge base ${base}`;
export const LANDED_VIA_HINT =
  "a landed descendant that contains it proves it with --landed-via <ref>";

/**
 * The placeholders of an unlanded refusal, each defaulting to the plain unlanded branch's.
 * The merge base is <sha3> unless an earlier line already named it.
 */
export interface Unlanded {
  readonly label?: string;
  readonly subject?: string;
  readonly reference?: string;
  readonly next?: string;
  readonly base?: string;
}

const unlanded = (what: string, paths: string, at: Unlanded, after: string[] = []): string => {
  const { label = "topic", subject = "<sha2>", reference = "<sha1>", next = UNLANDED_NEXT } = at;
  const list = paths.split(", ");
  return block(
    "refused",
    notContained(label, subject, reference),
    [
      `merging it there ${what} ${count(list.length, "path")}`,
      ...list.map((p) => `  ${p}`),
      noSquash(at.base),
      ...after,
    ],
    next,
  );
};
export const differs = (paths: string, at: Unlanded = {}): string =>
  unlanded("would still change", paths, at);
export const conflicts = (paths: string, at: Unlanded = {}): string =>
  unlanded("conflicts on", paths, at, [LANDED_VIA_HINT]);
export const mergeCouldNotRun = `broken: ${notContained()}\n  the merge check could not run\n  git merge-tree --write-tree <sha1> <sha2>`;
export const PRUNE_LINES = [
  "a missing worktree is pruned, not removed",
  "its steps are to enumerate the sweep, anchor the refs, and keep the registration",
  "after those, anchor its objects and prune",
  "a failed write-tree stops you, resolve what it reports first",
];
export const PRUNE_NEXT_LINE = "follow Pruning a stale entry in the skill's SKILL.md";
export const clean = (tree: string): string => step("worktree", `${tree} is clean and idle`);
export const cleanUnproven = (tree: string): string =>
  step("worktree", `${tree} is clean, idle unproven with the live-writer probe skipped`);
export const removed = (tree: string): string => step("worktree", `removed ${tree}`);
export const allowWithTree = (tree: string): string =>
  lines(FETCH, BRANCH, LANDED, clean(tree), HELD, removed(tree), DELETED, RETIRED);
export const holdsWork = (tree: string, reasons: string[], late = ""): string =>
  block("refused", `the worktree ${tree} holds work${late}`, reasons, HOLDS_WORK_NEXT);
export const probeBroken = (tree: string, why: string): string =>
  block(
    "broken",
    `the live-writer probe on ${tree} failed`,
    [why],
    "rerun where lsof works, or pass --no-writer-check to go on without this evidence",
  );

// --- fixtures ---------------------------------------------------------------

export type RefFormat = "files" | "reftable";

/** A repo with `origin`, one commit on main, and a `topic` branch off it. */
export async function buildRepo(
  workspace: string,
  name: string,
  format: RefFormat = "files",
): Promise<{ repo: string; origin: string }> {
  const origin = join(workspace, `${name}-origin.git`);
  const repo = join(workspace, name);
  mkdirSync(repo, { recursive: true });
  await git(workspace, "init", "-q", "--bare", "-b", "main", origin);
  await git(workspace, "init", "-q", "-b", "main", `--ref-format=${format}`, repo);
  writeFileSync(join(repo, "base.txt"), "base\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-qm", "base");
  await git(repo, "remote", "add", "origin", origin);
  await git(repo, "push", "-q", "origin", "main");
  await git(repo, "branch", "topic");
  return { repo, origin };
}

export async function commitOnBranch(
  repo: string,
  branch: string,
  file: string,
  body: string,
): Promise<void> {
  const worktree = join(repo, `.fixture-${branch}`);
  await git(repo, "worktree", "add", "-q", worktree, branch);
  writeFileSync(join(worktree, file), body);
  await git(worktree, "add", "-A");
  await git(worktree, "commit", "-qm", `work on ${branch}`);
  await git(repo, "worktree", "remove", "--force", worktree);
}

/** Commit directly on main, which the repo's own worktree has checked out. */
export async function commitOnMain(repo: string, file: string, body: string): Promise<void> {
  writeFileSync(join(repo, file), body);
  await git(repo, "add", "-A");
  await git(repo, "commit", "-qm", `work on main: ${file}`);
}

export async function landTopicNamed(repo: string, branch: string): Promise<void> {
  await git(repo, "merge", "-q", "--no-ff", "-m", `land ${branch}`, branch);
  await git(repo, "push", "-q", "origin", "main");
}

/** Merge `topic` into main and push, so the branch is genuinely landed. */
export function landTopic(repo: string): Promise<void> {
  return landTopicNamed(repo, "topic");
}

/** A squash merge: main gets one new commit with topic's tree; topic's shas never land. */
export async function squashLandTopic(repo: string): Promise<void> {
  await git(repo, "merge", "-q", "--squash", "topic");
  await git(repo, "commit", "-qm", "squash topic");
  await git(repo, "push", "-q", "origin", "main");
}

/** A topic with one commit, landed on main or not, checked out in a worktree named `<name>-tree`. */
export async function topicInTree(
  ws: string,
  name: string,
  landing: "landed" | "unlanded",
): Promise<{ repo: string; tree: string }> {
  const { repo } = await buildRepo(ws, name);
  await commitOnBranch(repo, "topic", "t.txt", "topic\n");
  if (landing === "landed") await landTopic(repo);
  const tree = join(ws, `${name}-tree`);
  await git(repo, "worktree", "add", "-q", tree, "topic");
  return { repo, tree };
}

export async function fetchRefs(repo: string): Promise<string> {
  return (await git(repo, "for-each-ref", "--format=%(refname)", "refs/retire-branch/")).trim();
}

export function shimDir(workspace: string, tag: string, binary: string, body: string): string {
  const dir = join(workspace, `bin-${tag}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, binary);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return dir;
}

export function onPath(dir: string): Record<string, string> {
  return { PATH: `${dir}:${process.env.PATH ?? ""}` };
}

/** A `git` shim: `arms` are case arms over "$*"; everything falls through to the real git. */
export function gitShim(workspace: string, tag: string, ...arms: string[]): Record<string, string> {
  return onPath(
    shimDir(
      workspace,
      tag,
      "git",
      [`case "$*" in`, ...arms, "esac", `exec "${REAL_GIT}" "$@"`].join("\n"),
    ),
  );
}

/** A `git` shim that fails ONE subcommand and execs the real git for everything else. */
export function gitFailingShim(
  workspace: string,
  tag: string,
  match: string,
): Record<string, string> {
  return gitShim(workspace, tag, `  *"${match}"*) echo "shim: refusing ${match}" >&2; exit 1 ;;`);
}

/** Shell that runs `action` the Nth time it is reached, counted through marker files. */
export function onNth(marker: string, n: number, action: string): string {
  const lines: string[] = [];
  for (let i = 1; i <= n; i += 1) {
    const file = i === 1 ? marker : `${marker}.${i}`;
    const keyword = i === 1 ? "if" : "elif";
    lines.push(`${keyword} [ ! -f "${file}" ]; then : > "${file}"${i === n ? `; ${action}` : ""}`);
  }
  lines.push("fi");
  return lines.join("\n");
}

/** A git shim that runs `action` the Nth time `stash list` runs: after the landing gate, before the destruction. */
export function afterGates(
  workspace: string,
  tag: string,
  n: number,
  action: string,
): Record<string, string> {
  return gitShim(
    workspace,
    tag,
    `  *"stash list"*)\n${onNth(join(workspace, `${tag}-done`), n, action)}\n;;`,
  );
}

/** A git shim that runs `action` during the SECOND mainline fetch: the pre-destruction re-fetch. */
export function duringRefetch(
  workspace: string,
  tag: string,
  action: string,
): Record<string, string> {
  return gitShim(
    workspace,
    tag,
    `  *fetch*refs/retire-branch/*)\n${onNth(join(workspace, `${tag}-fetch`), 2, action)}\n;;`,
  );
}

// --- the --worktree form ------------------------------------------------------

export const holds = (tree: string): string =>
  step("worktree", `${tree} holds refs/heads/topic at <sha1>, the branch stays`);
export const reachable = (refs: string): string => step("head", `<sha1> is reachable from ${refs}`);
export const wouldRemove = (tree: string): string => step("worktree", `would remove ${tree}`);
export const rehearsedTree = (tree: string): string =>
  block(
    "ok",
    `every gate passed for ${tree}, nothing was destroyed`,
    [],
    "add --execute to remove it",
  );
export const removedTree = (tree: string, refs: string): string =>
  block("ok", `removed ${tree}, its HEAD <sha1> stays reachable from ${refs}`);
export const detachedAt = (tree: string): string =>
  step("worktree", `${tree} is detached at <sha1>`);
export const UNANCHORED = [
  "no branch, tag, or remote-tracking ref outside this tree reaches HEAD <sha1>",
  "  the removal would delete its only reference",
  "  put a branch or tag on it first",
];
export const HELD_BY_LOCAL = [
  "refs/worktree/local holds <sha1>, which no branch, tag, or remote-tracking ref reaches",
  "  the ref dies with the tree",
];
export const writerAt = (tree: string): string =>
  `a live process has its cwd inside the worktree: pid <pid> cat, cwd ${tree}`;
export const writerNaming = (command: string, path: string): string =>
  `a live process names the worktree on its command line: pid <pid> ${command}, as ${path}`;

/**
 * A worktree `<name>-tree` registered under `<ws>/before`, whose parent then moved to `<ws>/after`
 * with a symlink keeping the old name: git lists the registered path, the kernel spells the
 * physical one. A `relative` registration (`--relative-paths`) is listed by its physical path
 * instead, and its registered spelling lives in the gitdir pointer alone.
 */
export async function registeredThroughSymlink(
  ws: string,
  name: string,
  options: { relative?: boolean } = {},
): Promise<{ repo: string; registered: string; physical: string }> {
  const { repo } = await buildRepo(ws, name);
  mkdirSync(join(ws, "before"));
  const registered = join(ws, "before", `${name}-tree`);
  const flags = options.relative === true ? ["--relative-paths"] : [];
  await git(repo, "worktree", "add", "-q", ...flags, registered, "topic");
  renameSync(join(ws, "before"), join(ws, "after"));
  symlinkSync(join(ws, "after"), join(ws, "before"));
  return { repo, registered, physical: join(ws, "after", `${name}-tree`) };
}

/** A detached worktree named `<name>-tree` holding one commit reachable through its private HEAD alone. */
export async function detachedWithWork(
  ws: string,
  name: string,
  format: RefFormat = "files",
): Promise<{ repo: string; tree: string }> {
  const { repo } = await buildRepo(ws, name, format);
  const tree = join(ws, `${name}-tree`);
  await git(repo, "worktree", "add", "-q", "--detach", tree, "topic");
  writeFileSync(join(tree, "d.txt"), "detached work\n");
  await git(tree, "add", "-A");
  await git(tree, "commit", "-qm", "detached work");
  return { repo, tree };
}
