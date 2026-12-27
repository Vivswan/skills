// The branch's refs, read by exact name: a ref or revision resolved, the remote's tip fetched
// into this run's own slot, the push remote, the durable refs that reach a commit, and the
// stashes that belong to the branch. An empty listing is believed only once the store it
// would have come from could be read.

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  broken,
  errnoCode,
  FETCH_TIMEOUT_MS,
  fetchRef,
  git,
  gitOrBroken,
  gitPath,
  gitQuiet,
  PROBE_TIMEOUT_MS,
  type Proof,
  type RemoteBranch,
  unterminated,
} from "./read.mts";

export function commonDir(root: string): string {
  return gitPath(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
}

// Where the durable refs live, and so which directory an empty for-each-ref answer
// is checked against: the loose ref directories of a files repository, or the table
// directory of a reftable one (whose refs/heads is a placeholder file). Asked of git,
// which reports the backend it is using: a per-worktree or global config can claim
// another `extensions.refStorage` than the repository has.
type RefFormat = "files" | "reftable";

export function refFormat(root: string): RefFormat {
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
export function requireReadableDirs(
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
export function refRoots(format: RefFormat): string[] {
  return format === "files" ? ["refs"] : ["reftable"];
}

// A ref listing that found nothing is believed only once the durable store could
// be read.
function requireReadableRefs(root: string): void {
  requireReadableDirs(commonDir(root), refRoots(refFormat(root)), "the refs are unknown");
}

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
  // --no-write-fetch-head: the operator's own fetch may be what --landed-via or
  // --original-tip names, as FETCH_HEAD, and this fetch would overwrite it with the mainline.
  const args = [
    "fetch",
    "--no-tags",
    "--force",
    "--refmap=",
    "--no-write-fetch-head",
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
