// The readings retire-branch.mts judges: every git and lsof call, returned as
// data. A reading that cannot be taken exits BROKEN here, because "the
// question was never answered" is a fact about the read, not about the branch.

import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const EXIT_BROKEN = 3;
export const FETCH_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 15_000;

// A branch on a remote, as `<remote>/<branch>` spells it.
export interface RemoteBranch {
  readonly remote: string;
  readonly branch: string;
}

// How the branch's work is proven preserved before its ref is deleted: landed on the
// mainline, or pushed to `<remote>/<name>`, which stays. The pushed remote is the one
// named on the command line, else where `git push` sends the branch, else origin.
export type Proof =
  | {
      readonly kind: "landed";
      readonly mainline: RemoteBranch;
      readonly originalTip: string | null;
    }
  | { readonly kind: "pushed"; readonly remote: string | null };

// The two forms of one command. A branch is retired: proven preserved, its worktree
// removed, its ref deleted. A worktree is removed by path, and no ref is deleted.
export type Target =
  | { readonly kind: "branch"; readonly name: string; readonly proof: Proof }
  | { readonly kind: "worktree"; readonly path: string };

export interface Options {
  readonly target: Target;
  readonly repoRoot: string;
  readonly wantWriterCheck: boolean;
  readonly execute: boolean;
}

// Every exit path drops the private ref this run created.
let teardownRoot: string | null = null;

export function runTeardown(): void {
  const root = teardownRoot;
  if (root === null) return;
  teardownRoot = null;
  const dropped = spawn(["git", "-C", root, "update-ref", "-d", "--no-deref", fetchRef()]);
  if (dropped.status !== 0) emit(2, `warning: ${fetchRef()} was left behind in ${root}`);
}

export function armTeardown(root: string): void {
  teardownRoot = root;
}

export function emit(stream: 1 | 2, message: string): void {
  writeFileSync(stream, `${message}\n`);
}

export function exitWith(code: number, message: string): never {
  runTeardown();
  emit(2, message);
  process.exit(code);
}

// The lines under a closing block's first line: the detail, indented, and the one next step last.
export interface Block {
  readonly detail?: readonly string[];
  readonly next?: string;
}

// A closing block: `<verdict>: <fact>`, the detail indented two spaces, `next: <step>` last. A
// detail item that holds git's lines is split into them, and an empty one, git silent, is dropped.
export function closing(verdict: string, fact: string, block: Block = {}): string {
  const detail = (block.detail ?? [])
    .flatMap((item) => item.split("\n"))
    .filter((line) => line !== "")
    .map((line) => `  ${line}`);
  const lines = [`${verdict}: ${fact}`, ...detail];
  if (block.next !== undefined) lines.push(`next: ${block.next}`);
  return lines.join("\n");
}

// Explicit function types: TypeScript narrows after a `never` call only when the
// callee's type is declared, not inferred.
export type Exit = (fact: string, block?: Block) => never;

// Exit 3 as the usage text promises: the question was never answered, so no gate passed and none failed.
export const broken: Exit = (fact, block = {}) =>
  exitWith(
    EXIT_BROKEN,
    closing("broken", fact, { next: "fix what is named, then rerun", ...block }),
  );

// Seven hex digits: tests/skills/worktree-hygiene/harness.ts normalizes a sha at this width.
export const short = (sha: string): string => sha.slice(0, 7);

// A count and its noun, inflected.
export const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

// Up to ten items, one line each, indented under the line that counts them, then how many more there are.
export function sublist(items: readonly string[]): string[] {
  const shown = items.slice(0, 10).map((item) => `  ${item}`);
  const more = items.length - shown.length;
  return more > 0 ? [...shown, `  and ${more} more`] : shown;
}

// Repository-selecting GIT_* variables are exported to hooks, and a hook-spawned run would retarget every command; only transport variables pass through.
const GIT_TRANSPORT = new Set(["GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "GIT_PROXY_COMMAND"]);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (value !== undefined && (!upper.startsWith("GIT_") || GIT_TRANSPORT.has(upper))) {
      env[key] = value;
    }
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_NO_REPLACE_OBJECTS = "1";
  // Advice is never data: the sparse-index expansion hint on ls-files's stderr
  // would read as an incomplete listing.
  env.GIT_ADVICE = "0";
  return env;
}

interface Run {
  readonly status: number;
  readonly out: Buffer;
  readonly text: string;
  readonly err: string;
}

// The subcommand of a git invocation, past `-C <dir>`, `-c key=value`, and other options, so
// a failure heading names the command and not its configuration.
function subcommandOf(args: readonly string[]): string {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "-c" || arg === "-C") i += 1;
    else if (!arg.startsWith("-")) return arg;
  }
  return args.join(" ");
}

// The heading for a child that failed to run: `git <subcommand>`, or the whole command line.
const commandOf = (argv: readonly string[]): string =>
  argv[0] === "git" ? `git ${subcommandOf(argv.slice(1))}` : argv.join(" ");

// Raw stdout: a path listing need not be valid UTF-8. A null status is a child
// killed by a signal and must not read as an exit code; a timeout arrives as an
// error first, with the child's partial output.
function spawn(argv: string[], timeoutMs = PROBE_TIMEOUT_MS, input?: Buffer): Run {
  const [command = "", ...args] = argv;
  const result = spawnSync(command, args, {
    env: childEnv(),
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    input,
  });
  if (result.error !== undefined && errnoCode(result.error) === "ETIMEDOUT")
    broken(`${commandOf(argv)} timed out after ${timeoutMs / 1000} s`);
  if (result.error) broken(`${commandOf(argv)} did not run`, { detail: [result.error.message] });
  if (result.status === null)
    broken(`${commandOf(argv)} was killed by ${result.signal ?? "a signal"}`);
  const out = result.stdout ?? Buffer.alloc(0);
  const err = (result.stderr ?? Buffer.alloc(0)).toString("utf-8").trim();
  return { status: result.status, out, text: out.toString("utf-8"), err };
}

export function git(
  root: string,
  args: string[],
  timeoutMs = PROBE_TIMEOUT_MS,
  input?: Buffer,
): Run {
  return spawn(["git", "-C", root, ...args], timeoutMs, input);
}

// A checked read with the stderr policy its question needs. git warns and exits 0
// when it cannot open a directory or skips a broken ref, and the listing is short,
// so a read whose answer must be complete treats a warning as no answer.
function gitRead(root: string, args: string[], quiet: boolean): string {
  const run = git(root, args);
  const command = subcommandOf(args);
  if (run.status !== 0) broken(`git ${command} exited ${run.status}`, { detail: [run.err] });
  if (quiet && run.err !== "")
    broken(`git ${command} warned, so its reading is incomplete`, { detail: [run.err] });
  return run.text;
}

export const gitOrBroken = (root: string, args: string[]): string => gitRead(root, args, false);
export const gitQuiet = (root: string, args: string[]): string => gitRead(root, args, true);

// A path git printed, decoded strictly: every identity check compares one of these,
// and a lossy spelling could name another directory.
function gitPath(root: string, args: string[]): string {
  const run = git(root, args);
  const command = subcommandOf(args);
  if (run.status !== 0) broken(`git ${command} exited ${run.status}`, { detail: [run.err] });
  const spelled = decodeStrict(run.out);
  if (spelled === null)
    broken(`git ${command} printed a path that is not valid UTF-8`, {
      detail: [unterminated(run.text), "this process cannot name it, so nothing is judged"],
    });
  return unterminated(spelled);
}

// A string decoded from bytes git printed, or null when they are not UTF-8: a
// lossily decoded string names a different path.
function decodeStrict(bytes: Buffer): string | null {
  return isUtf8(bytes) ? bytes.toString("utf-8") : null;
}

// The code of a failed system call (ENOENT, EACCES, ELOOP), for a message.
function errnoCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? "unknown error";
}

export type Physical =
  | { readonly kind: "resolved"; readonly path: string }
  | { readonly kind: "unresolved"; readonly reason: string };

// The reason physicalPath gives a path this process cannot spell.
export const NOT_UTF8 = "not valid UTF-8";

// The physical path, symlinks resolved by the OS: a destructive target is never
// picked by a lexical `..` collapse. The reason (ENOENT, EACCES, ELOOP) travels
// with a failure, since the caller decides what an unresolved path means for it.
// The OS answers in bytes; a path this process cannot spell (not UTF-8) is not
// resolved, since its lossy spelling could name another directory.
export function physicalPath(path: string): Physical {
  try {
    const bytes = realpathSync.native(path, { encoding: "buffer" });
    const spelled = decodeStrict(bytes);
    if (spelled === null) return { kind: "unresolved", reason: NOT_UTF8 };
    return { kind: "resolved", path: spelled };
  } catch (error) {
    const code = errnoCode(error);
    return { kind: "unresolved", reason: code };
  }
}

// A one-line answer with only its terminator removed: a path may end in a space.
export function unterminated(text: string): string {
  return text.replace(/\n$/, "");
}

function commonDir(root: string): string {
  return gitPath(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
}

// Where the durable refs live, and so which directory an empty for-each-ref answer
// is checked against: the loose ref directories of a files repository, or the table
// directory of a reftable one (whose refs/heads is a placeholder file). Asked of git,
// which reports the backend it is using: a per-worktree or global config can claim
// another `extensions.refStorage` than the repository has.
type RefFormat = "files" | "reftable";

function refFormat(root: string): RefFormat {
  const value = gitOrBroken(root, ["rev-parse", "--show-ref-format"]).trim();
  if (value === "files" || value === "reftable") return value;
  return broken(`git did not report its ref format, it printed ${value}`, {
    detail: ["rev-parse --show-ref-format needs git 2.44 or newer, the script's floor is 2.45"],
    next: "upgrade git",
  });
}

// for-each-ref says nothing about a directory it cannot open, the refs root
// included (a packed branch still lists while every loose ref under an unreadable
// `refs/` is skipped), nor about a per-worktree table directory: each root git
// enumerates is read before a listing is believed.
function requireReadableDirs(
  base: string,
  dirs: string[],
  unknown: string,
  recursive = true,
): void {
  for (const dir of dirs) requireReadableDir(Buffer.from(join(base, dir)), unknown, recursive);
}

// One directory at a time, so the message names the directory that failed, not the
// root the walk started from; a missing one is nothing to list. The walk is in bytes:
// a directory whose name is not UTF-8 is walked as git sees it, not as its lossy
// spelling; and through a symbolic link, as git's own walk goes, so a linked
// directory it would skip unread is named too.
function requireReadableDir(path: Buffer, unknown: string, recursive: boolean): void {
  let names: Buffer[] = [];
  try {
    names = readdirSync(path, { encoding: "buffer" });
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT") return;
    broken(`${path.toString("utf-8")} cannot be read, ${code}`, { detail: [unknown] });
  }
  if (!recursive) return;
  for (const name of names) {
    const child = Buffer.concat([path, Buffer.from("/"), name]);
    let isDirectory = false;
    try {
      isDirectory = statSync(child).isDirectory();
    } catch (error) {
      const code = errnoCode(error);
      if (code !== "ENOENT")
        broken(`${child.toString("utf-8")} cannot be examined, ${code}`, { detail: [unknown] });
    }
    if (isDirectory) requireReadableDir(child, unknown, true);
  }
}

// Where a store keeps its refs: the loose `refs` tree, or the `reftable` directory.
function refRoots(format: RefFormat): string[] {
  return format === "files" ? ["refs"] : ["reftable"];
}

// A ref listing that found nothing is believed only once the durable store could
// be read.
function requireReadableRefs(root: string): void {
  requireReadableDirs(commonDir(root), refRoots(refFormat(root)), "the refs are unknown");
}

export function splitBytes(buffer: Buffer, separator = 0): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i <= buffer.length; i += 1) {
    if (i === buffer.length || buffer[i] === separator) {
      if (i > start) parts.push(buffer.subarray(start, i));
      start = i + 1;
    }
  }
  return parts;
}

// --- refs ---------------------------------------------------------------------

export const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// "Not there" and "could not be asked" are different answers: ABSENT reads as a
// lost lease at the deletion and as a confirmed deletion at the postcondition.
type Resolved =
  | { kind: "resolved"; sha: string }
  | { kind: "absent" }
  | { kind: "broken"; reason: string };

// A ref NAME (refs/heads/x, HEAD, the fetch ref), looked up by that exact name
// first: rev-parse alone falls back to refs/heads/<name> for an absent refs/heads/x,
// so a branch literally named refs/heads/x would answer for x and survive its
// deletion as "still there".
export function resolveRef(root: string, ref: string): Resolved {
  const exists = git(root, ["show-ref", "--exists", "--end-of-options", ref]);
  if (exists.status === 2) return absentUnlessDangling(root, ref);
  if (exists.status !== 0)
    return {
      kind: "broken",
      reason: `show-ref --exists ${ref} exited ${exists.status}: ${exists.err}`,
    };
  const resolved = resolveRevision(root, ref);
  // The exact name exists but names no commit: an unborn or dangling symref says so
  // in its own words; anything else is not an absence.
  if (resolved.kind === "absent")
    return { kind: "broken", reason: `${ref} exists but does not resolve to a commit` };
  return resolved;
}

// A revision EXPRESSION (<sha>^1, a user's --original-tip such as refs/heads/x@{1}),
// which has no exact name to check: git's revision grammar decides.
export function resolveRevision(root: string, ref: string): Resolved {
  const bad = (reason: string): Resolved => ({ kind: "broken", reason });
  const run = git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  const sha = run.text.trim();
  if (run.status === 0) {
    return COMMIT_ID.test(sha) ? { kind: "resolved", sha } : bad(`rev-parse ${ref} printed ${sha}`);
  }
  if (run.status !== 1) return bad(`rev-parse ${ref} exited ${run.status}: ${run.err}`);
  return absentUnlessDangling(root, ref);
}

// A DANGLING symref reads as missing to rev-parse while the name is still there
// (verified); reading it as absent prints the landed verdict over a branch that exists.
function absentUnlessDangling(root: string, ref: string): Resolved {
  const symref = git(root, ["symbolic-ref", "-q", "--", ref]);
  if (symref.status === 0)
    return { kind: "broken", reason: `${ref} is a dangling symbolic ref to ${symref.text.trim()}` };
  if (symref.status !== 1)
    return {
      kind: "broken",
      reason: `symbolic-ref could not say whether ${ref} exists: ${symref.err}`,
    };
  return { kind: "absent" };
}

export function resolveCommit(root: string, ref: string): string | null {
  const resolved = resolveRef(root, ref);
  return resolved.kind === "resolved" ? resolved.sha : null;
}

export function resolveRevisionCommit(root: string, expression: string): string | null {
  const resolved = resolveRevision(root, expression);
  return resolved.kind === "resolved" ? resolved.sha : null;
}

// FETCH_HEAD is one slot every fetch in the worktree rewrites, and these
// repositories are shared; a pid-namespaced ref this run owns removes the slot.
function fetchRef(): string {
  return `refs/retire-branch/${process.pid}/reference`;
}

// The slot's marker for the self probe: the empty tree, which mktree writes if absent.
function writeMarker(root: string): void {
  const tree = git(root, ["mktree"], PROBE_TIMEOUT_MS, Buffer.alloc(0));
  if (tree.status !== 0) broken(`git mktree exited ${tree.status}`, { detail: [tree.err] });
  const written = git(root, ["update-ref", "--no-deref", fetchRef(), unterminated(tree.text)]);
  if (written.status !== 0)
    broken(`${fetchRef()} could not be written for the self-remote probe`, {
      detail: [written.err],
    });
}

// What the remote advertises, read once and by exact name: ls-remote matches a pattern
// by its tail and a fetch resolves a name by git's rules, so refs/heads/refs/heads/topic
// would answer for topic in either, while the listing's own names are exact. The run's
// slot is asked for in the same read: a remote that advertises it back is this
// repository (".", a local upstream, any path, file URL, or insteadOf rewrite reaching
// the checkout or a linked worktree), whose fetch would prove the branch by itself.
function advertisement(root: string, at: RemoteBranch): Map<string, string> {
  writeMarker(root);
  const patterns = [fetchRef(), `refs/heads/${at.branch}`];
  const listed = git(
    root,
    ["ls-remote", "--end-of-options", at.remote, ...patterns],
    FETCH_TIMEOUT_MS,
  );
  if (listed.status !== 0)
    broken(`git ls-remote ${at.remote} exited ${listed.status}`, { detail: [listed.err] });
  const refs = new Map<string, string>();
  for (const line of listed.text.split("\n").filter(Boolean)) {
    const [sha = "", name = ""] = line.split("\t");
    refs.set(name, sha);
  }
  return refs;
}

// The step when the remote lacks the ref, by what the form asked it to prove.
const ABSENT_NEXT = {
  landed: "name the mainline it landed on, with --mainline or --remote",
  pushed: "push the branch first, or name the remote that holds it with --remote",
} as const;

// The tip of a remote branch as the remote has it now, never as the remote-tracking
// ref cached it.
export function fetchRemoteBranch(root: string, at: RemoteBranch, form: Proof["kind"]): string {
  const branchRef = `refs/heads/${at.branch}`;
  const refs = advertisement(root, at);
  if (refs.has(fetchRef()))
    broken(`${at.remote} is this repository itself`, {
      detail: ["a branch proves nothing against its own refs"],
      next: "name another remote with --remote",
    });
  if (!refs.has(branchRef))
    broken(`${at.remote} advertises no ${branchRef}`, {
      detail: [`nothing there holds ${at.branch}`],
      next: ABSENT_NEXT[form],
    });
  // --no-deref: a fetch force-updating a SYMBOLIC ref writes its target (verified:
  // main lost a commit), so whatever sits at this name is removed as itself first.
  const cleared = git(root, ["update-ref", "-d", "--no-deref", fetchRef()]);
  if (cleared.status !== 0)
    broken(`${fetchRef()} could not be cleared before fetching`, { detail: [cleared.err] });
  const refspec = `+${branchRef}:${fetchRef()}`;
  // --refmap= : the remote's configured mapping would also write every ref it maps the
  // fetched branch to, and a mirror's refs/heads/* mapping overwrites the branch being
  // judged before its tip is read (verified: an ahead branch lost its commit, then passed).
  const args = [
    "fetch",
    "--no-tags",
    "--force",
    "--refmap=",
    "--end-of-options",
    at.remote,
    refspec,
  ];
  const fetched = git(root, args, FETCH_TIMEOUT_MS);
  if (fetched.status !== 0)
    broken(`git fetch ${at.remote} ${at.branch} exited ${fetched.status}`, {
      detail: [fetched.err],
    });
  const tip = resolveRef(root, fetchRef());
  if (tip.kind !== "resolved") broken(`the fetch left no usable ${at.branch} tip`);
  return tip.sha;
}

// Where `git push` sends the branch, as git decides it: the configured push remote
// (branch.<name>.pushRemote, remote.pushDefault, branch.<name>.remote, which
// %(push:remotename) prints), else git's own fallback, the sole remote, else origin.
// A branch the listing lacks has no remote to ask, and no network round is spent on it.
export function pushRemoteOf(root: string, branch: string): string {
  const ref = `refs/heads/${branch}`;
  const format = "--format=%(refname)%00%(push:remotename)";
  const listing = gitQuiet(root, ["for-each-ref", format, "--end-of-options", ref]);
  const configured = listing
    .split("\n")
    .map((line) => line.split("\0"))
    .find(([name]) => name === ref)?.[1];
  if (configured === undefined)
    broken(`${ref} is not a branch of this repository`, {
      detail: ["an unanswered question, not a passed gate"],
      next: "pass a branch git branch lists",
    });
  if (configured !== "") return configured;
  const remotes = gitQuiet(root, ["remote"]).split("\n").filter(Boolean);
  return remotes.length === 1 ? (remotes[0] ?? "origin") : "origin";
}

// The durable refs that reach a commit: a worktree's HEAD may be the only
// reference to its commits, and the removal deletes that HEAD, reflog included.
// A symbolic ref anchors nothing of its own: its target can be a per-worktree
// ref or another tree's HEAD, which die with that tree. `except` is a branch the
// same run deletes, which anchors nothing either, and an empty answer is checked
// against the ref directories only after it is taken out.
export function refsContaining(root: string, sha: string, except: string | null = null): Anchor[] {
  // git's own projection: a symbolic ref prints an empty line, a direct ref its name and object.
  const format = "--format=%(if)%(symref)%(then)%(else)%(refname) %(objectname)%(end)";
  const args = ["for-each-ref", `--contains=${sha}`, format];
  const refs = gitQuiet(root, [...args, "refs/heads/", "refs/tags/", "refs/remotes/"])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name = "", id = ""] = line.split(" ");
      return { name, sha: id };
    })
    .filter((ref) => ref.name !== except);
  if (refs.length === 0) requireReadableRefs(root);
  return refs;
}

// A direct ref and the object it stood at when a listing saw it.
export interface Anchor {
  readonly name: string;

  readonly sha: string;
}

// --- landing reads ---------------------------------------------------------------

// THE ARGUMENT ORDER IS THE WHOLE GATE: the swapped call asks whether the
// mainline is inside the branch, exits 0 on exactly the unlanded work this
// protects, and agrees with the right order after any fast-forward merge.
export function isContainedIn(root: string, args: { subject: string; reference: string }): number {
  const order = [args.subject, args.reference];
  return git(root, ["merge-base", "--is-ancestor", "--end-of-options", ...order]).status;
}

// `--no-renames` lists both halves of a rename so a surviving source cannot hide; no diff.relative or diff.ignoreSubmodules config may narrow the listing.
export const NAME_ONLY_DIFF = ["diff", "--no-renames", "--no-relative", "--ignore-submodules=none"];

// The heading of a merge read that failed, above git's words.
export const MERGE_COULD_NOT_RUN = "the merge check could not run";

// The block a read that cannot be taken ends in: the fact, and the heading over git's words.
export interface Failure {
  readonly why: string;
  readonly heading: string;
}

// The merge result as `merge-tree --write-tree --name-only -z` prints it:
// <tree>NUL, then on a conflict each conflicted path NUL-terminated, and after
// an empty field the informational messages, which are cut at that double NUL.
// A conflict may name no path at all (a directory rename split), so the
// verdict is the exit status, never the path count.
export type MergeResult =
  | { readonly kind: "clean"; readonly tree: string }
  | { readonly kind: "conflict"; readonly conflicted: Buffer[] };

export function mergeInto(
  root: string,
  revisions: { reference: string; subject: string },
  failure: Failure,
): MergeResult {
  const { reference, subject } = revisions;
  const { why, heading } = failure;
  // merge-tree prints conflicted paths relative to the cwd, and `root` may be a
  // nested --repo-root; the refusal names repository paths, so it runs from the top.
  const top = gitPath(root, ["rev-parse", "--show-toplevel"]);
  const args = ["merge-tree", "--write-tree", "--name-only", "-z", "--end-of-options"];
  const run = git(top, [...args, reference, subject], FETCH_TIMEOUT_MS);
  const command = `git merge-tree --write-tree ${short(reference)} ${short(subject)}`;
  // Exit 1 is also "not something we can merge", printed with no tree; only a
  // tree id in front makes a 1 a conflict. An older git rejects the option with
  // 129 (`--write-tree` arrived in 2.38; the script's floor is 2.45, for
  // `for-each-ref --include-root-refs`); any other exit (128 for unrelated histories)
  // is git's own message, not a version problem.
  if (run.status !== 0 && run.status !== 1) {
    const version =
      run.status === 129
        ? [
            `${git(root, ["--version"]).text.trim() || "git version unknown"}, 2.45 or newer is required`,
          ]
        : [];
    broken(why, { detail: [heading, `${command} exited ${run.status}`, ...version, run.err] });
  }
  const messages = run.out.indexOf(Buffer.from([0, 0]));
  const [tree = Buffer.alloc(0), ...conflicted] = splitBytes(
    messages === -1 ? run.out : run.out.subarray(0, messages),
  );
  const id = tree.toString("utf-8");
  if (!COMMIT_ID.test(id))
    broken(why, { detail: [heading, `${command} printed no tree, exit ${run.status}`, run.err] });
  return run.status === 1 ? { kind: "conflict", conflicted } : { kind: "clean", tree: id };
}

// --- squash reads ---------------------------------------------------------------
// Both sides of the comparison are spelled by diff-tree. The plumbing detects no rename and
// reads none of diff.renames, diff.noprefix, diff.context, diff.relative, or
// diff.ignoreSubmodules, so those can neither spell the branch's patch and a mainline
// commit's differently nor hide a gitlink from one of them. What it does read, core.quotePath,
// diff.suppressBlankEmpty, or a diff driver from .gitattributes, applies to both sides alike.

// A patch as `patch-id` reads it.
const PATCH = ["diff-tree", "-p"];

// One line of `patch-id --stable`: the patch id, then the commit the patch came from.
const PATCH_ID_LINE = /^([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64})$/;

// The heading of a squash read that failed, above git's words.
export const SQUASH_COULD_NOT_RUN = "the squash check could not run";

// A patch id and the commit it was read from, all zeros when the diff named none.
export interface PatchId {
  readonly id: string;
  readonly commit: string;
}

// `patch-id --stable` over a diff stream: one line per patch, none for an empty diff.
function patchIds(root: string, diff: Buffer, why: string, over: string): PatchId[] {
  const run = git(root, ["patch-id", "--stable"], FETCH_TIMEOUT_MS, diff);
  if (run.status !== 0)
    broken(why, {
      detail: [SQUASH_COULD_NOT_RUN, `git patch-id over ${over} exited ${run.status}`, run.err],
    });
  return run.text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const match = PATCH_ID_LINE.exec(line);
      if (match?.[1] === undefined || match[2] === undefined)
        broken(why, {
          detail: [SQUASH_COULD_NOT_RUN, `git patch-id over ${over} printed ${line}`],
        });
      return { id: match[1], commit: match[2] };
    });
}

// The tree a commit holds.
export function treeOf(root: string, commit: string, failure: Failure): string {
  const { why, heading } = failure;
  const read = `git rev-parse ${short(commit)}^{tree}`;
  const run = git(root, ["rev-parse", "--verify", "--end-of-options", `${commit}^{tree}`]);
  if (run.status !== 0) broken(why, { detail: [heading, `${read} exited ${run.status}`, run.err] });
  const tree = unterminated(run.text);
  if (!COMMIT_ID.test(tree)) broken(why, { detail: [heading, `${read} printed ${tree}`] });
  return tree;
}

// A commit and the first-parent line it is compared along, or a tip and the base its patch is read against.
export interface Span {
  readonly base: string;
  readonly tip: string;
}

// The merge base the squash patch is read against, the one `merge-base` picks.
export function mergeBaseOf(
  root: string,
  args: { subject: string; reference: string },
  why: string,
): string {
  const { subject, reference } = args;
  const read = `git merge-base ${short(subject)} ${short(reference)}`;
  const run = git(root, ["merge-base", "--end-of-options", subject, reference]);
  if (run.status !== 0)
    broken(why, { detail: [SQUASH_COULD_NOT_RUN, `${read} exited ${run.status}`, run.err] });
  const base = unterminated(run.text);
  if (!COMMIT_ID.test(base))
    broken(why, { detail: [SQUASH_COULD_NOT_RUN, `${read} printed ${base}`] });
  return base;
}

// The patch id of the whole change from `base` to `tip`, or null when there is no change: in
// a criss-cross history the merge proof reads a virtual base and `merge-base` another, whose
// tree may be the tip's own. A diff that is not empty and still yields no id is a failed read.
export function patchIdOf(root: string, span: Span, why: string): string | null {
  const { base, tip } = span;
  const over = `the patch of ${short(base)}..${short(tip)}`;
  const diffed = git(root, [...PATCH, "--end-of-options", base, tip], FETCH_TIMEOUT_MS);
  if (diffed.status !== 0)
    broken(why, {
      detail: [
        SQUASH_COULD_NOT_RUN,
        `git diff-tree ${short(base)} ${short(tip)} exited ${diffed.status}`,
        diffed.err,
      ],
    });
  if (diffed.out.length === 0) return null;
  const [first] = patchIds(root, diffed.out, why, over);
  if (first === undefined)
    broken(why, { detail: [SQUASH_COULD_NOT_RUN, `git patch-id over ${over} printed no id`] });
  return first.id;
}

// Every first-parent commit of `base..tip`, newest first, with the patch id of its change
// against its first parent, a merge commit's read the same way. An empty commit has no patch.
// The range holds first-parent commits older than `base` when `base` joined the mainline through
// a side branch, and the caller asks each candidate whether it descends from `base`: rev-list's
// own `--ancestry-path` under `--first-parent` can miss a genuine squash when the side branch
// advanced beyond `base` before merging.
export function patchIdsSince(root: string, span: Span, why: string): PatchId[] {
  const { base, tip } = span;
  const window = `${short(base)}..${short(tip)}`;
  const listed = git(
    root,
    ["rev-list", "--first-parent", "--end-of-options", `${base}..${tip}`],
    FETCH_TIMEOUT_MS,
  );
  if (listed.status !== 0)
    broken(why, {
      detail: [
        SQUASH_COULD_NOT_RUN,
        `git rev-list --first-parent ${window} exited ${listed.status}`,
        listed.err,
      ],
    });
  const diffed = git(
    root,
    [...PATCH, "--stdin", "--diff-merges=first-parent"],
    FETCH_TIMEOUT_MS,
    listed.out,
  );
  if (diffed.status !== 0)
    broken(why, {
      detail: [
        SQUASH_COULD_NOT_RUN,
        `git diff-tree --stdin over ${window} exited ${diffed.status}`,
        diffed.err,
      ],
    });
  return patchIds(root, diffed.out, why, `the first-parent commits of ${window}`);
}

// Whether `commit` descends from `base`: the ancestry question asked of a squash candidate,
// with a failed read quoted under the squash heading like the proof's other reads.
export function descends(
  root: string,
  args: { base: string; commit: string },
  why: string,
): boolean {
  const { base, commit } = args;
  const run = git(root, ["merge-base", "--is-ancestor", "--end-of-options", base, commit]);
  if (run.status === 0) return true;
  if (run.status !== 1)
    broken(why, {
      detail: [
        SQUASH_COULD_NOT_RUN,
        `git merge-base --is-ancestor ${short(base)} ${short(commit)} exited ${run.status}`,
        run.err,
      ],
    });
  return false;
}

export function isShallow(root: string): boolean {
  const answer = gitOrBroken(root, ["rev-parse", "--is-shallow-repository"]).trim();
  if (answer !== "true" && answer !== "false")
    broken(`rev-parse --is-shallow-repository printed ${answer}`);
  return answer === "true";
}

// --- worktree state ---------------------------------------------------------------

// One record of `git worktree list --porcelain`.
interface Listing {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  locked: string | null;
  prunable: string | null;
  isMain: boolean;
}

// A listed tree with its own registration: the common dir for the main tree, the
// administrative directory `<common>/worktrees/<id>` for a linked one, where git
// keeps that tree's HEAD, its operation state, and its private refs.
export interface Worktree extends Listing {
  // Where git keeps this tree's HEAD, its operation state, and its private refs.
  readonly adminDir: string;

  // The repository's common git dir, where the shared refs live.
  readonly commonDir: string;

  // The path the registration spells; git lists a relative one by its physical path.
  readonly registeredAs: string;
}

// A file's text, or the code its read failed with (ENOENT when it is not there).
type TextRead =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "failed"; readonly code: string };

// A text file this process cannot spell (not UTF-8) is unreadable to it: a lossy
// path or ref name would be compared against the real ones.
function readText(path: string): TextRead {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    return { kind: "failed", code: errnoCode(error) };
  }
  const text = decodeStrict(bytes);
  return text === null ? { kind: "failed", code: NOT_UTF8 } : { kind: "text", text };
}

// What `worktree list` prints as HEAD for an unborn branch or an unreadable administrative HEAD.
export const ZERO_HEAD = /^0+$/;

// `git worktree list` omits a registration whose administrative gitdir file it
// cannot read, with exit 0 and no warning, so the administrative directory is the
// control: every entry there names a tree the listing reported, and every linked
// tree is named by exactly one entry, its own.
function attachRegistrations(root: string, listings: Listing[]): Worktree[] {
  const common = commonDir(root);
  const admin = join(common, "worktrees");
  let ids: string[] = [];
  try {
    ids = readdirSync(admin);
  } catch (error) {
    const code = errnoCode(error);
    if (code !== "ENOENT")
      broken(`${admin} cannot be read, ${code}`, { detail: ["the registrations are unknown"] });
  }
  const owners = new Map<Listing, { id: string; path: string }>();
  for (const id of ids) {
    const path = registeredPath(admin, id);
    const listing = listings.find((tree) => tree.path === path || samePlace(tree.path, path));
    if (listing === undefined)
      broken(
        `the registration ${id} names ${path}, which git worktree list did not report`,
        PRUNE_POINTER,
      );
    const other = owners.get(listing);
    if (other !== undefined)
      broken(`the registrations ${other.id} and ${id} both name ${listing.path}`, {
        detail: ["which one is this tree's is unknown"],
      });
    owners.set(listing, { id, path });
  }
  return listings.map((listing) => {
    if (listing.isMain)
      return { ...listing, adminDir: common, commonDir: common, registeredAs: listing.path };
    const owner = owners.get(listing);
    if (owner === undefined)
      return broken(
        `no registration under ${admin} names ${listing.path}, which git worktree list reported`,
      );
    return {
      ...listing,
      adminDir: join(admin, owner.id),
      commonDir: common,
      registeredAs: owner.path,
    };
  });
}

// The path a registration points at: its gitdir file names `<path>/.git`, and a
// relative pointer (worktree.useRelativePaths) is relative to its own directory.
function registeredPath(admin: string, id: string): string {
  const pointer = readText(join(admin, id, "gitdir"));
  if (pointer.kind === "failed")
    return broken(`the registration ${id} cannot be read, ${pointer.code}`, {
      detail: ["git worktree list omits it silently"],
    });
  return dirname(resolve(join(admin, id), unterminated(pointer.text)));
}

function samePlace(a: string, b: string): boolean {
  const left = physicalPath(a);
  const right = physicalPath(b);
  return left.kind === "resolved" && right.kind === "resolved" && left.path === right.path;
}

// One `--porcelain -z` field: "<key> <value>", the value decoded strictly, since a
// path that is not UTF-8 cannot be named by this process and a lossy stand-in could
// resolve somewhere else.
function worktreeField(field: Buffer): { key: string; value: string } {
  const space = field.indexOf(0x20);
  const key = (space === -1 ? field : field.subarray(0, space)).toString("utf-8");
  const bytes = space === -1 ? Buffer.alloc(0) : field.subarray(space + 1);
  const value = decodeStrict(bytes);
  if (value === null)
    broken(`git worktree list printed a ${key} that is not valid UTF-8`, {
      detail: [bytes.toString("utf-8"), "this process cannot name it, so nothing is judged"],
    });
  return { key, value };
}

function readAttribute(tree: Listing, key: string, value: string): void {
  if (key === "HEAD") tree.head = value;
  else if (key === "branch") tree.branch = value;
  else if (key === "detached") tree.detached = true;
  else if (key === "locked") tree.locked = value || "no reason given";
  else if (key === "prunable") tree.prunable = value || "no reason given";
}

// -z: one NUL per attribute and an empty field between records, so a path with a
// newline stays one field instead of reading as two unrelated directories.
export function listWorktrees(root: string): Worktree[] {
  const trees: Listing[] = [];
  const listed = git(root, ["worktree", "list", "--porcelain", "-z"]);
  if (listed.status !== 0)
    broken(`git worktree list --porcelain -z exited ${listed.status}`, { detail: [listed.err] });
  for (const field of splitBytes(listed.out)) {
    const { key, value } = worktreeField(field);
    if (key === "worktree") {
      const isMain = trees.length === 0;
      trees.push({
        path: value,
        head: null,
        branch: null,
        detached: false,
        locked: null,
        prunable: null,
        isMain,
      });
      continue;
    }
    const current = trees.at(-1);
    if (current !== undefined) readAttribute(current, key, value);
  }
  // An unreadable administrative HEAD lists as all zeros with neither a branch nor
  // `detached`, the shape of no tree at all; an unborn branch at least names itself.
  for (const tree of trees) {
    if (tree.head !== null && ZERO_HEAD.test(tree.head) && tree.branch === null && !tree.detached)
      broken(
        `the registration at ${tree.path} has an unreadable HEAD, so which branch it holds is unknown`,
      );
  }
  return attachRegistrations(root, trees);
}

// Whether a tree holds the branch as `git branch -d` understands it: checked out on
// its HEAD, or in the middle of an operation that holds it, wherever its HEAD points
// now. git reads the operation's refs from the tree's own registration and refuses
// to delete them.
export function holdsBranch(tree: Worktree, branchRef: string): boolean {
  return tree.branch === branchRef || operationRefs(tree.adminDir).includes(branchRef);
}

// The files that name the branch an operation started from, and the log each counts behind.
const OPERATION_BRANCH_FILES: ReadonlyArray<{
  readonly file: string;
  readonly short: boolean;
  readonly behind: string | null;
}> = [
  { file: "rebase-merge/head-name", short: false, behind: null },
  { file: "rebase-apply/head-name", short: false, behind: null },
  { file: "BISECT_START", short: true, behind: "BISECT_LOG" },
];

// The refs an operation in progress holds, as git records them: the branch a rebase
// or bisect started from, and every branch a `rebase --update-refs` will move
// (update-refs lists each as a ref line followed by its old and new ids). head-name
// holds the full ref (or `detached HEAD`); BISECT_START holds the short branch name,
// so a branch literally named `refs/heads/x` is told apart, and counts only behind
// BISECT_LOG, as git's own guard reads it: a start file left without its log is no bisect.
function operationRefs(adminDir: string): string[] {
  const read = (file: string): string | null => {
    const text = readText(join(adminDir, file));
    if (text.kind === "text") return text.text;
    if (text.code === "ENOENT") return null;
    return broken(`${join(adminDir, file)} cannot be read, ${text.code}`, {
      detail: ["which branches that tree is operating on is unknown"],
    });
  };
  const refs: string[] = [];
  for (const { file, short, behind } of OPERATION_BRANCH_FILES) {
    if (behind !== null && read(behind) === null) continue;
    // The spelling is the ref's: a name may end in a character trim() would take.
    const name = unterminated(read(file) ?? "");
    if (name === "") continue;
    refs.push(short ? `refs/heads/${name}` : name);
    // git's own guard strips one `refs/heads/` from the short name before comparing,
    // so a bisect of a branch literally named `refs/heads/x` protects `x` in its eyes;
    // both are held here.
    if (short && name.startsWith("refs/heads/")) refs.push(name);
  }
  const updates = read("rebase-merge/update-refs") ?? "";
  refs.push(...updates.split("\n").filter((line) => line.startsWith("refs/")));
  return refs;
}

// The file marks of an unfinished operation, in the tree's git dir.
const IN_PROGRESS_FILES = [
  "rebase-merge",
  "rebase-apply",
  "BISECT_LOG",
  "sequencer",
  "NOTES_MERGE_WORKTREE",
];

// The ref marks, asked of git by exact name: present, absent, or unreadable.
const IN_PROGRESS_REFS = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "NOTES_MERGE_PARTIAL",
  "NOTES_MERGE_REF",
];

// The file markers alone: readable from the registration, with nothing run in the tree.
export function operationFiles(adminDir: string): string[] {
  return IN_PROGRESS_FILES.filter((marker) =>
    standsAt(join(adminDir, marker), "whether an operation is in progress is unknown"),
  );
}

// Present, absent, or unanswerable, following a link: ENOENT and ENOTDIR are absence;
// anything else (EACCES, a link looping on itself, ELOOP) is a read that did not happen,
// and `unknown` says what the run therefore cannot tell.
function standsAt(path: string, unknown: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    return broken(`${path} cannot be examined, ${code}`, { detail: [unknown] });
  }
}

// The marks git leaves for an unfinished operation. The rebase directories, the
// bisect log, `sequencer`, and a notes merge's working directory are files in the
// tree's git dir; `sequencer` alone marks a multi-commit cherry-pick or revert between
// picks, once a resolution was committed by hand: the status reads clean and
// CHERRY_PICK_HEAD is gone. MERGE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD, and the notes
// merge's two refs are refs, which git stores where its backend puts them (a reftable
// repository keeps all but MERGE_HEAD in its tables), so they are asked of git by exact
// name: present, absent, or unreadable are three answers, and a branch of the same
// name is none of them.
function operationMarkers(tree: Worktree): string[] {
  const present = operationFiles(tree.adminDir);
  for (const marker of IN_PROGRESS_REFS) {
    const read = git(tree.path, ["show-ref", "--exists", marker]);
    if (read.status === 0) present.push(marker);
    else if (read.status !== 2)
      broken(`git show-ref --exists ${marker} in ${tree.path} exited ${read.status}`, {
        detail: [read.err],
      });
  }
  return present;
}

// One `ls-files -v -s -z` entry: "<tag> <mode> <blob> <stage>\t<path>", the path as
// bytes, which may hold a tab or bytes that are not UTF-8.
// The flag status reads an entry under, decoded once: `S` is skip-worktree, `s` is
// both flags and reads as skip-worktree too (sparse checkout), any other lowercase
// tag is assume-unchanged.
type IndexFlag = "skip-worktree" | "assume-unchanged" | null;

interface IndexEntry {
  readonly flag: IndexFlag;
  readonly mode: string;
  readonly blob: string;
  readonly path: string | null;
  readonly shown: string;
  readonly bytes: Buffer;
}

function indexFlag(tag: string): IndexFlag {
  if (tag.toUpperCase() === "S") return "skip-worktree";
  if (tag !== "" && tag !== tag.toUpperCase()) return "assume-unchanged";
  return null;
}

function indexEntry(entry: Buffer): IndexEntry {
  const tab = entry.indexOf(0x09);
  const meta = (tab === -1 ? entry : entry.subarray(0, tab)).toString("utf-8");
  const [tag = "", mode = "", blob = ""] = meta.split(" ");
  const pathBytes = tab === -1 ? Buffer.alloc(0) : entry.subarray(tab + 1);
  return {
    flag: indexFlag(tag),
    mode,
    blob,
    path: decodeStrict(pathBytes),
    shown: pathBytes.toString("utf-8"),
    bytes: pathBytes,
  };
}

function blobOf(treePath: string, content: Buffer): string {
  const hashed = git(treePath, ["hash-object", "--stdin"], PROBE_TIMEOUT_MS, content);
  if (hashed.status !== 0)
    broken(`git hash-object --stdin exited ${hashed.status}`, { detail: [hashed.err] });
  return hashed.text.trim();
}

// The bytes of a working file, or BROKEN: a file the probe cannot read is unmeasured.
function fileBytes(treePath: string, path: string): Buffer {
  try {
    return readFileSync(join(treePath, path));
  } catch (error) {
    const code = errnoCode(error);
    return broken(`${join(treePath, path)} cannot be read, ${code}`, {
      detail: ["its hidden-edit check needs its bytes"],
    });
  }
}

// Under core.symlinks=false git checks a symlink out as a regular file holding the link text.
function symlinkDifference(
  treePath: string,
  entry: IndexEntry,
  path: string,
  stat: Stats,
  symlinks: boolean,
): string | null {
  if (!symlinks && stat.isFile())
    return blobOf(treePath, fileBytes(treePath, path)) === entry.blob ? null : "edited";
  if (!stat.isSymbolicLink()) return "no longer a symlink";
  let target: Buffer;
  try {
    target = readlinkSync(join(treePath, path), { encoding: "buffer" });
  } catch (error) {
    return broken(`${join(treePath, path)} cannot be read as a symlink, ${errnoCode(error)}`, {
      detail: ["its hidden-edit check needs its target"],
    });
  }
  return blobOf(treePath, target) === entry.blob ? null : "edited";
}

function fileDifference(
  treePath: string,
  entry: IndexEntry,
  path: string,
  stat: Stats,
  fileMode: boolean,
): string | null {
  if (!stat.isFile()) return "no longer a regular file";
  // The owner's execute bit alone decides 100755 for git.
  const executable = (stat.mode & 0o100) !== 0;
  if (fileMode && executable !== (entry.mode === "100755")) return "mode changed";
  // The bytes a checkout of the index blob would write, so a clean filter that
  // drops a local line cannot make the file hash as unchanged.
  const checkout = git(treePath, ["cat-file", "--filters", `--path=${path}`, entry.blob]);
  if (checkout.status !== 0)
    broken(`git cat-file --filters ${path} exited ${checkout.status}`, { detail: [checkout.err] });
  return checkout.out.equals(fileBytes(treePath, path)) ? null : "edited";
}

// How the tree is configured to be read: whether modes and symlinks mean anything on
// it, and whether git folds case when it matches paths.
interface TreeConfig {
  readonly fileMode: boolean;
  readonly symlinks: boolean;
  readonly ignoreCase: boolean;
}

function treeConfig(treePath: string): TreeConfig {
  // Unset is exit 1, and the default is git's own for each key.
  const read = (key: string, unset: boolean): boolean => {
    const value = git(treePath, ["config", "--type=bool", key]);
    if (value.status === 1) return unset;
    if (value.status !== 0)
      broken(`git config --type=bool ${key} in ${treePath} exited ${value.status}`, {
        detail: [value.err],
      });
    return value.text.trim() === "true";
  };
  return {
    fileMode: read("core.fileMode", true),
    symlinks: read("core.symlinks", true),
    ignoreCase: read("core.ignoreCase", false),
  };
}

// What stands at a path inside the tree: an entry, nothing, or a file or symlink
// where a parent directory should be (which is a change too, whatever lstat finds
// through it).
type Standing =
  | { readonly kind: "there"; readonly stat: Stats }
  | { readonly kind: "absent" }
  | { readonly kind: "under a file" };

function standing(treePath: string, path: string): Standing {
  if (!parentsAreDirectories(treePath, path)) return { kind: "under a file" };
  try {
    return { kind: "there", stat: lstatSync(join(treePath, path)) };
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT") return { kind: "absent" };
    return broken(`${join(treePath, path)} cannot be examined, ${code}`);
  }
}

// A symlink (dangling or not) or a file standing where a parent directory should be
// replaces the path, whatever lstat finds through it: every existing component above
// the path must be a directory itself.
function parentsAreDirectories(treePath: string, path: string): boolean {
  for (let parent = dirname(path); parent !== "." && parent !== ""; parent = dirname(parent)) {
    try {
      if (!lstatSync(join(treePath, parent)).isDirectory()) return false;
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ENOTDIR") return false;
      if (code !== "ENOENT") broken(`${join(treePath, parent)} cannot be examined, ${code}`);
    }
  }
  return true;
}

function hiddenDifference(
  treePath: string,
  entry: IndexEntry,
  path: string,
  config: TreeConfig,
): string | null {
  const at = standing(treePath, path);
  if (at.kind === "absent") return "deleted";
  if (at.kind === "under a file") return "its parent is no longer a directory";
  if (entry.mode === "120000")
    return symlinkDifference(treePath, entry, path, at.stat, config.symlinks);
  if (entry.mode === "100644" || entry.mode === "100755")
    return fileDifference(treePath, entry, path, at.stat, config.fileMode);
  return `mode ${entry.mode} cannot be compared`;
}

// An entry whose flag hides it from status: assume-unchanged (a lowercase tag) or
// skip-worktree (S, or s with both). Its bytes are compared to the index instead.
// An absent skip-worktree file is sparse checkout, not a deletion.
function hiddenEdit(treePath: string, entry: IndexEntry, config: TreeConfig): string | null {
  const flag = entry.flag;
  if (flag === null) return null;
  const skipped = flag === "skip-worktree";
  if (entry.path === null)
    return `${entry.shown}, ${flag}, its name is not valid UTF-8, so it cannot be compared`;
  const difference = hiddenDifference(treePath, entry, entry.path, config);
  if (difference === null) return null;
  if (difference === "deleted" && skipped) return null;
  return `${entry.path}, ${flag}, ${difference}`;
}

interface IndexFindings {
  readonly hidden: string[];
  readonly submodules: string[];
  readonly nested: string[];
}

// Every proper ancestor directory of a tracked path, as bytes: `a/b/c` gives `a` and `a/b`.
function ancestors(path: Buffer): Buffer[] {
  const dirs: Buffer[] = [];
  for (let i = 1; i < path.length; i += 1) if (path[i] === 0x2f) dirs.push(path.subarray(0, i));
  return dirs;
}

// A repository nested in a directory holding tracked paths: a `.git` there (file,
// directory, or link) makes git treat the directory's untracked content as another
// repository's, so status, `--ignored` included, says nothing of it. What the removal
// costs depends on the kind: a `.git` directory holds the history and stashes, which
// die with the tree; a file or a link points at a git directory elsewhere, and the
// removal takes the nested checkout and the pointer, not that history. A gitlink's own
// path is never asked: its content is not tracked here, and gitlinkFinding owns it.
function kindOf(at: Stats): "directory" | "file" | "link" {
  if (at.isDirectory()) return "directory";
  return at.isSymbolicLink() ? "link" : "file";
}

function nestedRepositories(treePath: string, dirs: Buffer[]): string[] {
  const found: string[] = [];
  for (const dir of dirs) {
    const dotGit = Buffer.concat([Buffer.from(`${treePath}/`), dir, Buffer.from("/.git")]);
    let kind: "directory" | "file" | "link";
    try {
      kind = kindOf(lstatSync(dotGit));
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      broken(`${dotGit.toString("utf-8")} cannot be examined, ${code}`, {
        detail: ["whether a repository is nested there is unknown"],
      });
    }
    found.push(`a repository is nested at ${dir.toString("utf-8")}`);
    if (kind === "directory")
      found.push("  its .git directory, with its history and stashes, dies with the tree");
    else
      found.push(
        `  its .git ${kind} points to a git directory elsewhere`,
        "  the nested checkout and the pointer go with the tree",
      );
  }
  return found;
}

// A gitlink. git refuses to remove a tree holding a checked-out submodule, or one
// whose module store under the tree's git dir remains after a deinit. An
// uninitialized one is a plain directory status never looks into, so files there
// would go unseen.
function gitlinkFinding(treePath: string, entry: IndexEntry): string | null {
  if (entry.mode !== "160000") return null;
  if (entry.path === null)
    return `the submodule at ${entry.shown} has a name that is not valid UTF-8, so it cannot be inspected`;
  const path = entry.path;
  const at = standing(treePath, path);
  if (at.kind === "absent") return null;
  if (at.kind === "under a file" || !at.stat.isDirectory())
    return `the submodule path ${path} now holds a file, not a directory, which status never looks at`;
  const populated = `whether a submodule is checked out at ${path} is unknown`;
  if (standsAt(join(treePath, path, ".git"), populated))
    return `a submodule is checked out at ${path}, which git refuses to remove with the tree`;
  let entries: string[] = [];
  try {
    entries = readdirSync(join(treePath, path));
  } catch (error) {
    const code = errnoCode(error);
    return broken(`the submodule directory ${join(treePath, path)} cannot be read, ${code}`);
  }
  if (entries.length === 0) return null;
  return `the submodule directory ${path} is not initialized yet holds ${plural(entries.length, "file")}, which status never looks at`;
}

// Through a symlink, as git's own test does; a missing path is no directory, and a
// path that cannot be examined is no answer.
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    return broken(`${path} cannot be examined, ${code}`);
  }
}

// A gitlink flagged assume-unchanged whose directory is gone: status hides the
// deletion as it hides a file's. A skip-worktree absence is sparse checkout, as for a
// file; nothing else of a gitlink is compared (its content is the submodule's).
function missingGitlinkEdit(treePath: string, entry: IndexEntry): string | null {
  if (entry.flag !== "assume-unchanged" || entry.path === null) return null;
  return standing(treePath, entry.path).kind === "absent"
    ? `${entry.path}, assume-unchanged, deleted`
    : null;
}

// One pass over the index: edits status hides, and submodules git refuses to remove with the tree.
function indexFindings(treePath: string, gitDir: string, config: TreeConfig): IndexFindings {
  const hidden: string[] = [];
  const submodules: string[] = [];
  // git refuses the removal whenever the tree's own git dir holds a module store (a
  // DIRECTORY named modules, as git tests it), whatever the index says: a deinit, a
  // rename, or a removed gitlink leaves one.
  if (isDirectory(join(gitDir, "modules")))
    submodules.push(
      "the tree's git dir holds a submodule store at modules/, which git refuses to remove with the tree",
    );
  // Past the filesystem monitor like the status reads: a hook that fails or talks
  // on stderr would otherwise break this read, and it has nothing to tell it.
  const listed = git(treePath, [...NO_MONITOR, "ls-files", "-v", "-s", "-z"]);
  if (listed.status !== 0 || listed.err !== "")
    broken("git ls-files -v -s -z could not list the index", { detail: [listed.err] });
  const dirs = new Map<string, Buffer>();
  for (const raw of splitBytes(listed.out)) {
    const entry = indexEntry(raw);
    const submodule = gitlinkFinding(treePath, entry);
    if (submodule !== null) submodules.push(submodule);
    const edit =
      entry.mode === "160000"
        ? missingGitlinkEdit(treePath, entry)
        : hiddenEdit(treePath, entry, config);
    if (edit !== null) hidden.push(edit);
    for (const dir of ancestors(entry.bytes)) dirs.set(dir.toString("hex"), dir);
  }
  const nested = nestedRepositories(treePath, [...dirs.values()].sort(Buffer.compare));
  return { hidden, submodules, nested };
}

// The refs that live in the tree's private git dir and die with it.
const PRIVATE_NAMESPACES = ["refs/worktree/", "refs/rewritten/", "refs/bisect/"];

export interface PrivateRef {
  readonly name: string;
  readonly type: string;
  readonly sha: string;
  readonly peeled?: { readonly type: string; readonly sha: string };
}

// One unfiltered listing inside the tree, the last read before the removal when it
// closes: its private refs, HEAD, and every direct ref it saw.
export interface RefListing {
  // The refs that die with the tree.
  readonly privateRefs: PrivateRef[];

  // HEAD as this listing saw it; null when the listing did not report it.
  readonly head: { readonly sha: string; readonly symref: string } | null;

  // Every direct (non-symbolic) ref outside the private namespaces, name to object.
  readonly direct: ReadonlyMap<string, string>;
}

// The root refs git writes itself; isPrivateRootRef says why they are not the user's.
const GIT_ROOT_REFS = new Set([
  "HEAD",
  "ORIG_HEAD",
  "FETCH_HEAD",
  "AUTO_MERGE",
  "REBASE_HEAD",
  "BISECT_HEAD",
  "BISECT_EXPECTED_REV",
  ...IN_PROGRESS_REFS,
]);

// A root ref the tree holds (a hand-made SAVED_HEAD) is per-worktree too and dies
// with it. The ones git writes itself are not state of the user's: HEAD is the pin,
// the operation markers refuse on their own with their state (AUTO_MERGE, REBASE_HEAD,
// the bisect pair), and ORIG_HEAD is undo history like the reflog, written by most
// resets, merges, and rebases and by a checked-out `worktree add`. git lists root
// refs only in an unfiltered listing, and only those of its own grammar (uppercase,
// `-` and `_`, ending in `_HEAD`, plus a few it names): a name outside it (`SAVED`)
// resolves but cannot be listed by git's porcelain in either backend, so it is not
// protected.
function isPrivateRootRef(name: string): boolean {
  return !name.includes("/") && !GIT_ROOT_REFS.has(name);
}

export function listRefs(tree: Worktree): RefListing {
  const unknown = `the private refs of ${tree.path} are unknown`;
  const roots = refRoots(refFormat(tree.path));
  // The listing walks the tree's own store (its root refs sit in the directory
  // itself) and the common store; an unreadable root in either is a short listing.
  requireReadableDirs(tree.adminDir, ["."], unknown, false);
  requireReadableDirs(tree.adminDir, roots, unknown);
  requireReadableDirs(tree.commonDir, roots, unknown);
  const format =
    "--format=%(refname) %(objecttype) %(objectname) %(*objecttype) %(*objectname) %(symref)";
  const privateRefs: PrivateRef[] = [];
  const direct = new Map<string, string>();
  let head: RefListing["head"] = null;
  for (const line of gitQuiet(tree.path, ["for-each-ref", "--include-root-refs", format])
    .split("\n")
    .filter(Boolean)) {
    const [name = "", type = "", sha = "", peeledType = "", peeledSha = "", symref = ""] =
      line.split(" ");
    if (name === "HEAD") {
      head = { sha, symref };
      continue;
    }
    const isPrivate =
      PRIVATE_NAMESPACES.some((namespace) => name.startsWith(namespace)) || isPrivateRootRef(name);
    if (!isPrivate) {
      if (symref === "") direct.set(name, sha);
      continue;
    }
    // A tag object keeps its own identity: anchoring the commit it points at does not
    // keep the annotation, which only a ref pointing at the tag object itself does.
    privateRefs.push(
      type === "tag"
        ? { name, type, sha, peeled: { type: peeledType, sha: peeledSha } }
        : { name, type, sha },
    );
  }
  return { privateRefs, head, direct };
}

// The direct refs outside the tree pointing at the tag object itself (not merely at
// the commit it peels to), read from the surviving tree. A symbolic ref keeps
// nothing: its target can be the private ref that dies with the tree.
export function tagObjectAnchors(survivor: string, tagId: string): Anchor[] {
  const listed = gitQuiet(survivor, [
    "for-each-ref",
    "--format=%(if)%(symref)%(then)%(else)%(objectname) %(refname)%(end)",
    `--points-at=${tagId}`,
  ]);
  return listed
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id = "", name = ""] = line.split(" ");
      return { name, sha: id };
    })
    .filter(
      (ref) =>
        ref.sha === tagId &&
        !PRIVATE_NAMESPACES.some((namespace) => ref.name.startsWith(namespace)),
    );
}

// The steps the skill's page walks for a tree that is gone, as the refusal lists them.
export const PRUNE_STEPS = [
  "a missing worktree is pruned, not removed",
  "its steps are to enumerate the sweep, anchor the refs, and keep the registration",
  "after those, anchor its objects and prune",
  "a failed write-tree stops you, resolve what it reports first",
];

// The page that owns the prune procedure, as the refusal's next line names it.
export const PRUNE_NEXT = "follow Pruning a stale entry in the skill's SKILL.md";

// The block a missing tree's refusal ends on.
export const PRUNE_POINTER: Block = { detail: PRUNE_STEPS, next: PRUNE_NEXT };

// A tree nothing run inside it can measure: the refusal says why, and no probe runs
// against its path. A prunable registration (its .git file gone) answers git commands
// for the PARENT checkout.
export function unmeasurable(tree: Worktree): string[] | null {
  const where = physicalPath(tree.path);
  if (where.kind === "unresolved") {
    if (where.reason !== "ENOENT" && where.reason !== "ENOTDIR")
      broken(`${tree.path} cannot be resolved, ${where.reason}`, {
        detail: ["whether it still exists is unknown"],
      });
    const recorded = tree.head === null ? "unknown" : short(tree.head);
    // A prune skips a locked entry, so the lock comes off first.
    const unlock =
      tree.locked === null
        ? []
        : [`it is locked, ${tree.locked}, which a prune skips, so unlock it`];
    return [
      `${tree.path} no longer exists, its recorded HEAD is ${recorded}`,
      ...unlock,
      ...PRUNE_STEPS,
    ];
  }
  if (tree.prunable !== null)
    return [
      `the registration is prunable, ${tree.prunable}`,
      "nothing here can be measured",
      ...PRUNE_STEPS,
    ];
  return null;
}

// Read against the WORKTREE's own path: a status read through the parent would
// clear a worktree full of unsaved work. -uall overrides a
// status.showUntrackedFiles=no config that would hide the evidence.
export interface Capture {
  // Every reason the tree holds work, in one message's order.
  readonly refusals: string[];

  // Ignored entries that die with the tree, a nested repository counting once.
  readonly ignoredCount: number;

  // The ref listing the capture ends with; when the capture closes, the last read.
  readonly listing: RefListing;
}

// Every git command run in the tree must answer for THIS tree. Its git dir must be
// its own registration: a foreign clone at a stale registered path, or a sibling
// tree moved onto it, answers for itself. Its top level must be the tree itself: a
// core.worktree in the per-worktree config redirects every read elsewhere.
function requireOwnIdentity(tree: Worktree): void {
  const gitDir = gitPath(tree.path, ["rev-parse", "--absolute-git-dir"]);
  if (!samePlace(gitDir, tree.adminDir))
    broken(`${tree.path} answers for ${gitDir}, not for its own registration ${tree.adminDir}`, {
      detail: ["what stands there is not this tree, so nothing measured there is"],
    });
  const top = gitPath(tree.path, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
  if (!samePlace(top, tree.path))
    broken(`${tree.path} reads the working tree ${top}, core.worktree redirects it`, {
      detail: ["nothing measured there is this tree"],
    });
}

// No filesystem monitor: a stale core.fsmonitor cache hides a tracked edit from status.
const NO_MONITOR = ["-c", "core.fsmonitor=false"];

// No submodule ignored: a diff.ignoreSubmodules config hides a gitlink's state from status.
const SUBMODULES_TOO = "--ignore-submodules=none";

// The case-sensitive status reading; statusEntries says why there are two.
export const STATUS = [
  "-c",
  "core.ignoreCase=false",
  ...NO_MONITOR,
  "status",
  "--porcelain",
  "-uall",
  SUBMODULES_TOO,
];

// The native status reading, case folded as git folds it.
const NATIVE_STATUS = [...NO_MONITOR, "status", "--porcelain", "-uall", SUBMODULES_TOO];

// The switches the removal itself runs under; removeTree says why.
export const REMOVE_SAFETY = [
  "-c",
  "status.showUntrackedFiles=all",
  ...NO_MONITOR,
  "-c",
  "core.ignoreCase=false",
];

// Case-sensitive whatever core.ignoreCase says: on a case-sensitive filesystem that
// setting folds an untracked `F` into a tracked `f`, and status then omits it. When
// git does fold case, the native reading is kept beside it: a negated ignore pattern
// can match only case-folded, so a file native status calls untracked reads as
// ignored case-sensitively. A third reading closes the gap between those two: a file
// the native status folds into a tracked name and the case-sensitive reading calls
// ignored is neither when the native rules keep it (`check-ignore --no-index`), and
// an entry any reading reports refuses. The ignored count and its listing command
// come from the case-sensitive reading, less the files the native rules keep.
function statusEntries(
  treePath: string,
  ignoreCase: boolean,
  counting: boolean,
): { entries: string[]; ignoredCount: number } {
  const exact = gitQuiet(treePath, STATUS).split("\n").filter(Boolean);
  // The ignored listing is a count when asked for one, and the native check's input
  // when git folds case; a closing capture that folds no case never takes it.
  const ignored = counting || ignoreCase ? ignoredPaths(treePath) : [];
  if (!ignoreCase) return { entries: exact, ignoredCount: ignored.length };
  const native = gitQuiet(treePath, NATIVE_STATUS).split("\n").filter(Boolean);
  const kept = nativelyKept(treePath, ignored).map((path) => `?? ${quoteCStyle(path)}`);
  // The count's listing hint would show the kept files as ignored, so while they stand
  // the count is withheld; the refusal names them, and the next run counts the rest.
  return {
    entries: [...new Set([...exact, ...native, ...kept])].sort(),
    ignoredCount: kept.length > 0 ? 0 : ignored.length,
  };
}

// The paths the case-sensitive reading calls ignored, as bytes: one `-z` listing,
// where a rename or copy carries its source in a second field that is skipped; a
// listing that failed to be taken is not an empty listing.
function ignoredPaths(treePath: string): Buffer[] {
  const raw = git(treePath, [...STATUS, "--ignored", "-z"]);
  if (raw.status !== 0 || raw.err !== "")
    broken(`git status --ignored -z in ${treePath} failed or warned`, { detail: [raw.err] });
  const bytes: Buffer[] = [];
  const fields = splitBytes(raw.out);
  for (let i = 0; i < fields.length; i += 1) {
    const entry = fields[i] ?? Buffer.alloc(0);
    const [x = 0, y = 0] = entry;
    if (x === 0x21 && y === 0x21 && entry.length > 3) bytes.push(entry.subarray(3));
    // `R` or `C` in either column: the next field is the source path, not a record.
    if (x === 0x52 || x === 0x43 || y === 0x52 || y === 0x43) i += 1;
  }
  return bytes;
}

// git's own C-style quoting of a path (core.quotePath on, the default): a path holding
// a control byte, a quote, a backslash, or a byte past ASCII is wrapped in double quotes
// with those bytes escaped, so a kept path reads as the status readings spell it and
// counts once. A repository that turned core.quotePath off spells such a path raw, and
// a kept one then reads twice, which still refuses.
function quoteCStyle(path: Buffer): string {
  const named = new Map<number, string>([
    [7, "a"],
    [8, "b"],
    [9, "t"],
    [10, "n"],
    [11, "v"],
    [12, "f"],
    [13, "r"],
    [34, '"'],
    [92, "\\"],
  ]);
  let out = "";
  let quoted = false;
  for (const byte of path) {
    const name = named.get(byte);
    if (name !== undefined) {
      out += `\\${name}`;
      quoted = true;
    } else if (byte < 0x20 || byte === 0x7f || byte >= 0x80) {
      out += `\\${byte.toString(8).padStart(3, "0")}`;
      quoted = true;
    } else out += String.fromCharCode(byte);
  }
  return quoted ? `"${out}"` : out;
}

// Of the case-sensitive ignored paths, those the native rules do not ignore: exit 1
// is "none ignored", exit 0 lists the ignored ones, anything else is a failed read.
// Each path goes in prefixed `./`, as bytes: a leading colon would read as pathspec
// magic, and check-ignore echoes each path as given, so the answer is matched prefixed.
function nativelyKept(treePath: string, paths: Buffer[]): Buffer[] {
  if (paths.length === 0) return [];
  const prefixed = paths.map((path) => Buffer.concat([Buffer.from("./"), path]));
  const input = Buffer.concat(prefixed.flatMap((path) => [path, Buffer.from([0])]));
  const args = [...NO_MONITOR, "check-ignore", "--no-index", "-z", "--stdin"];
  const checked = git(treePath, args, PROBE_TIMEOUT_MS, input);
  if ((checked.status !== 0 && checked.status !== 1) || checked.err !== "")
    broken(`git check-ignore --no-index in ${treePath} exited ${checked.status}`, {
      detail: [checked.err],
    });
  const ignored = new Set(splitBytes(checked.out).map((path) => path.toString("hex")));
  return paths.filter((_, i) => !ignored.has(prefixed[i]?.toString("hex") ?? ""));
}

// git removes the directory a registered path names: a symbolic link standing there
// is followed, its target emptied, and the link and the registration left broken.
// Read at the registered spelling: git lists a relative registration resolved.
function linkRefusal(tree: Worktree): string[] {
  try {
    if (!lstatSync(tree.registeredAs).isSymbolicLink()) return [];
  } catch (error) {
    return broken(`${tree.registeredAs} cannot be examined, ${errnoCode(error)}`);
  }
  return [
    "the registered path is a symbolic link",
    "  git worktree remove would empty its target and leave the link",
    "  put the directory back in its place first",
  ];
}

// `counting`: the verdict's capture counts the ignored entries; the closing one, which
// prints no count, takes the ignored listing only when git folds case.
export function captureWorktree(tree: Worktree, counting = true): Capture {
  requireOwnIdentity(tree);
  const config = treeConfig(tree.path);
  // The lock is read from the judge's fresh listing, not from this one.
  const refusals = linkRefusal(tree);
  const { entries, ignoredCount } = statusEntries(tree.path, config.ignoreCase, counting);
  if (entries.length > 0)
    refusals.push(`${plural(entries.length, "uncommitted change")}:`, ...sublist(entries));
  const { hidden, submodules, nested } = indexFindings(tree.path, tree.adminDir, config);
  if (hidden.length > 0)
    refusals.push(`${plural(hidden.length, "change")} hidden from status:`, ...sublist(hidden));
  refusals.push(...submodules, ...nested);
  for (const marker of operationMarkers(tree))
    refusals.push(`an operation is in progress, ${marker} is present`);
  // Ignored files die with the tree; the count is the case-sensitive reading's.
  return { refusals, ignoredCount, listing: listRefs(tree) };
}

// A stash survives the retirement in the shared refs/stash; it blocks because it
// is unfinished work belonging to the branch. Two signals: the reflog subject
// names the branch, or the stash sits at the branch tip (survives a rename).
export function stashesOnBranch(root: string, branch: string, branchTip: string): string[] {
  const listed = git(root, ["stash", "list", "--format=%gd%x1f%H%x1f%gs"]);
  const unread = "a stash list that failed to be read is not an empty stash list";
  if (listed.status !== 0)
    broken(`git stash list exited ${listed.status}`, { detail: [listed.err, unread] });
  // The list is the reflog of refs/stash, and git prints nothing, exit 0, when that
  // log cannot be opened: the ref standing with an empty list is a failed read.
  if (listed.text.trim() === "") {
    const standing = git(root, ["show-ref", "--exists", "refs/stash"]);
    if (standing.status === 0)
      broken("refs/stash exists but git stash list printed nothing", {
        detail: ["its reflog cannot be read", unread],
      });
    if (standing.status !== 2)
      broken(`git show-ref --exists refs/stash exited ${standing.status}`, {
        detail: [standing.err],
      });
  }
  const entries: string[] = [];
  for (const line of listed.text.split("\n").filter(Boolean)) {
    const [selector = "", sha = "", subject = ""] = line.split("\x1f");
    const base = resolveRevision(root, `${sha}^1`);
    if (base.kind !== "resolved")
      broken(`stash ${selector} has no readable parent`, { detail: [unread] });
    const named = subject.startsWith(`WIP on ${branch}:`) || subject.startsWith(`On ${branch}:`);
    if (named || base.sha === branchTip) entries.push(`${selector}: ${subject}`);
  }
  return entries;
}

// The invoking shell usually stands in the worktree being retired, so ancestry
// tells it from a stranger; an ancestor is assumed to be WAITING for this run,
// which holds for a foreground invocation only.
function ancestorPids(): Set<string> {
  const parent = new Map<string, string>();
  const listed = spawn(["ps", "-A", "-o", "pid=,ppid="]);
  // An empty map would call the invoking shell a stranger, or a stranger the shell.
  if (listed.status !== 0) broken(`ps -A exited ${listed.status}`, { detail: [listed.err] });
  for (const line of listed.text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) parent.set(match[1], match[2]);
  }
  if (parent.size === 0)
    broken("ps -A listed no processes", { detail: ["the ancestry of this run is unknown"] });
  const ancestors = new Set<string>();
  let pid = parent.get(String(process.pid));
  while (pid !== undefined && pid !== "0" && !ancestors.has(pid)) {
    ancestors.add(pid);
    pid = parent.get(pid);
  }
  return ancestors;
}

interface Writer {
  readonly description: string;
  readonly isAncestor: boolean;
}

interface CwdScan {
  readonly writers: Writer[];
  readonly records: number;
}

const LSOF_ESCAPES: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
  "\\": 0x5c,
};

// lsof prints a cwd as bytes: under a UTF-8 locale a printable multibyte character
// comes out literally, under C every non-ASCII byte comes out as \xHH; a backslash
// is \\, a few control bytes have names, and the rest come out in caret notation
// (^G), which a literal caret makes ambiguous, so such a path is refused before lsof
// runs. The escapes are undone byte by byte and the path is compared as bytes.
function unescapeLsof(value: Buffer): Buffer {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const byte = value[i] ?? 0;
    if (byte !== 0x5c) {
      bytes.push(byte);
      continue;
    }
    const next = String.fromCharCode(value[i + 1] ?? 0);
    const hex = value.subarray(i + 2, i + 4).toString("latin1");
    if (next === "x" && /^[0-9a-fA-F]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 3;
    } else if (next in LSOF_ESCAPES) {
      bytes.push(LSOF_ESCAPES[next] ?? 0);
      i += 1;
    } else bytes.push(0x5c);
  }
  return Buffer.from(bytes);
}

// lsof -F pcn prints one field per line: p<pid>, c<command>, then n<cwd>, which
// closes the record. The cwd is the kernel's physical path, so the tree is matched
// by its physical path too.
function scanCwdRecords(stdout: Buffer, treePath: string): CwdScan {
  const tree = Buffer.from(treePath, "utf-8");
  const prefix = Buffer.from(`${treePath}/`, "utf-8");
  const ownPid = String(process.pid);
  const ancestors = ancestorPids();
  const writers: Writer[] = [];
  let records = 0;
  let pid = "";
  let command = "";
  for (const line of splitBytes(stdout, 0x0a)) {
    const key = line[0];
    const value = line.subarray(1);
    if (key === 0x70) pid = value.toString("utf-8");
    else if (key === 0x63) command = value.toString("utf-8");
    else if (key === 0x6e) {
      records += 1;
      const cwd = unescapeLsof(value);
      const inside = cwd.equals(tree) || cwd.subarray(0, prefix.length).equals(prefix);
      if (inside && pid !== ownPid) {
        writers.push({
          description: `pid ${pid} ${command}, cwd ${cwd.toString("utf-8")}`,
          isAncestor: ancestors.has(pid),
        });
      }
    }
  }
  return { writers, records };
}

// One global pass over cwd descriptors, filtered in-process; a non-zero exit is a
// PARTIAL scan and zero records means the instrument failed (this process alone
// has a cwd), and neither is an all-clear.
export function liveWriters(treePath: string): Writer[] {
  const probe = `the live-writer probe on ${treePath} failed`;
  const remedy = "rerun where lsof works, or pass --no-writer-check to go on without this evidence";
  const resolved = physicalPath(treePath);
  if (resolved.kind === "unresolved")
    broken(probe, { detail: [`the path does not resolve, ${resolved.reason}`], next: remedy });
  const physical = resolved.path;
  if (/\p{Cc}/u.test(physical) || /\p{Cc}/u.test(treePath))
    broken(probe, {
      detail: ["the path holds a control character, which lsof prints ambiguously"],
      next: remedy,
    });
  // Run from "/": this process usually stands in the tree it judges, and Linux
  // lsof forks a helper that would inherit that cwd and report itself as a writer.
  const result = spawnSync("lsof", ["-w", "-d", "cwd", "-F", "pcn"], {
    cwd: "/",
    encoding: "buffer",
    env: childEnv(),
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined && errnoCode(result.error) === "ETIMEDOUT")
    broken(probe, {
      detail: [
        `lsof timed out after ${PROBE_TIMEOUT_MS / 1000} s, a partial scan is not an all-clear`,
      ],
      next: remedy,
    });
  if (result.error || result.stdout === null)
    broken(probe, { detail: ["lsof did not run"], next: remedy });
  // A null status is a signal, never an exit code.
  const ended =
    result.status === null
      ? `was killed by ${result.signal ?? "a signal"}`
      : `exited ${result.status}`;
  if (result.status !== 0)
    broken(probe, { detail: [`lsof ${ended}, a partial scan is not an all-clear`], next: remedy });
  const scan = scanCwdRecords(result.stdout, physical);
  if (scan.records === 0)
    broken(probe, {
      detail: ["lsof returned zero cwd records, a broken probe, not a quiet host"],
      next: remedy,
    });
  return scan.writers;
}
