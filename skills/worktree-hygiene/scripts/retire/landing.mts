// The landing reads behind judge.mts's proofs: ancestry, the three-way merge into the
// mainline, and the patch ids a squash is matched by.

import {
  broken,
  FETCH_TIMEOUT_MS,
  git,
  gitOrBroken,
  gitPath,
  short,
  splitBytes,
  unterminated,
} from "./read.mts";
import { COMMIT_ID } from "./refs.mts";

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
