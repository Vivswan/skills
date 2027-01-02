// How a reading is taken: the git child and its environment, the exits and the closing
// block, and the physical path. A reading that cannot be taken exits BROKEN here, because
// "the question was never answered" is a fact about the read, not about the branch.

import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";

const EXIT_BROKEN = 3;
export const FETCH_TIMEOUT_MS = 120_000;
export const PROBE_TIMEOUT_MS = 15_000;

// A branch on a remote, as `<remote>/<branch>` spells it.
export interface RemoteBranch {
  readonly remote: string;
  readonly branch: string;
}

// How the branch's work is proven preserved before its ref is deleted: landed on the
// mainline, on its own or through the descendant `--landed-via` names, or pushed to
// `<remote>/<name>`, which stays. The pushed remote is the one named on the command
// line, else where `git push` sends the branch, else origin.
export type Proof =
  | {
      readonly kind: "landed";
      readonly mainline: RemoteBranch;
      readonly originalTip: string | null;
      readonly landedVia: string | null;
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

export function childEnv(): Record<string, string> {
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
// error first, with the child's partial output. `env` replaces the child's whole
// environment, for a reading that must be taken under a fixed locale.
export function spawn(
  argv: string[],
  timeoutMs = PROBE_TIMEOUT_MS,
  input?: Buffer,
  env: Record<string, string> = childEnv(),
): Run {
  const [command = "", ...args] = argv;
  const result = spawnSync(command, args, {
    env,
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
export function gitPath(root: string, args: string[]): string {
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
export function decodeStrict(bytes: Buffer): string | null {
  return isUtf8(bytes) ? bytes.toString("utf-8") : null;
}

// The code of a failed system call (ENOENT, EACCES, ELOOP), for a message.
export function errnoCode(error: unknown): string {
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

// FETCH_HEAD is one slot every fetch in the worktree rewrites, and these
// repositories are shared; a pid-namespaced ref this run owns removes the slot.
export function fetchRef(): string {
  return `refs/retire-branch/${process.pid}/reference`;
}
