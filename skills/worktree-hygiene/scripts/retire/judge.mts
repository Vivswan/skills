// The judgments retire-branch.mts prints: landed by ancestry, by three-way
// merge, or by squash, or pushed to the branch's remote ref; which worktree holds
// the branch and whether it may go; and the re-checks before the destructive phase.
// Every reading comes from read.mts and its siblings: refs, landing, worktrees, capture, writers.

import { sep } from "node:path";
import { captureWorktree, STATUS } from "./capture.mts";
import {
  descends,
  isContainedIn,
  MERGE_COULD_NOT_RUN,
  type MergeResult,
  mergeBaseOf,
  mergeInto,
  NAME_ONLY_DIFF,
  patchIdOf,
  patchIdsSince,
  SQUASH_COULD_NOT_RUN,
  treeOf,
} from "./landing.mts";
import {
  broken,
  closing,
  type Exit,
  emit,
  exitWith,
  git,
  gitOrBroken,
  physicalPath,
  plural,
  type RemoteBranch,
  short,
  splitBytes,
  sublist,
  unterminated,
} from "./read.mts";
import {
  type Anchor,
  fetchRemoteBranch,
  refsContaining,
  resolveRef,
  resolveRevision,
  stashesOnBranch,
} from "./refs.mts";
import {
  holdsBranch,
  listRefs,
  listWorktrees,
  operationFiles,
  PRUNE_NEXT,
  type PrivateRef,
  type RefListing,
  tagObjectAnchors,
  unmeasurable,
  type Worktree,
} from "./worktrees.mts";
import { liveWriters } from "./writers.mts";

const EXIT_REFUSED = 1;

export const refuse: Exit = (fact, block = {}) =>
  exitWith(
    EXIT_REFUSED,
    closing("refused", fact, { next: "settle what is named, then rerun", ...block }),
  );

// A step line: the gate's label in one column, then one fact.
export function step(label: string, message: string): void {
  emit(1, `${label.padEnd(9)} ${message}`);
}

// --- the preservation gates ----------------------------------------------------

// `at` is the remote branch the subject is judged against, `reference` its fetched tip.
interface Proving {
  readonly root: string;
  readonly shallow: boolean;
  readonly label: string;
  readonly subject: string;
  readonly at: RemoteBranch;
  readonly reference: string;
}

// A descendant the gates proved landed, as --landed-via spelled it and as it resolved: a tip it
// contains landed through it.
export interface Via {
  readonly given: string;
  readonly commit: string;
}

// The descendant's own landing takes no descendant: a chain would prove a tip through a branch
// no gate proved landed, and the refusal of the one named never asks for a further one.
export type Descendant =
  | { readonly kind: "named"; readonly via: Via }
  | { readonly kind: "unnamed" }
  | { readonly kind: "itself" };

// A landed proof carries the way out of a tip the mainline does not hold: the branch's is to
// land it, a pre-rebase tip's is to look for what the rebase dropped.
interface Landing extends Proving {
  readonly next: string;
  readonly descendant: Descendant;
}

// The paths git named, one per line under the line that counts them.
const pathLines = (paths: Buffer[]): string[] =>
  sublist(paths.map((path) => path.toString("utf-8")));

// The way out of a tree that holds work, for both forms.
const HOLDS_WORK_NEXT = "clear what is listed, or keep the worktree";

// The way out of a branch the mainline does not hold.
export const UNLANDED_NEXT = "land the branch first, or remove its worktree alone with --worktree";

// The way out of a named descendant the mainline does not hold.
const viaNext = (given: string): string =>
  `land ${given} first, or name another landed descendant with --landed-via`;

// The way out of a pre-rebase tip the mainline does not hold: a command pasted from anywhere,
// so it names the repository by its physical path, which a `..` behind a symbolic link cannot
// turn elsewhere, quoted for a POSIX shell by git itself.
export function originalTipNext(root: string, originalTip: string, branchTip: string): string {
  const physical = physicalPath(root);
  if (physical.kind === "unresolved")
    broken(`${root} cannot be resolved, ${physical.reason}`, {
      detail: ["the range-diff step names the repository by its physical path"],
    });
  const quoted = gitOrBroken(root, ["rev-parse", "--sq-quote", physical.path]).trim();
  const range = `${short(originalTip)}...${short(branchTip)}`;
  return `run git -C ${quoted} range-diff ${range}, the rebase may have dropped work`;
}

// The descendant's own landing: the three mainline gates, never another descendant.
export function viaLanding(
  judged: { root: string; shallow: boolean; at: RemoteBranch; reference: string },
  via: Via,
): Landing {
  const { given, commit } = via;
  const descendant: Descendant = { kind: "itself" };
  return { ...judged, label: given, subject: commit, next: viaNext(given), descendant };
}

export const descendantOf = (via: Via | null): Descendant =>
  via === null ? { kind: "unnamed" } : { kind: "named", via };

// Named arguments: the swapped order exits 0 on exactly the unlanded work the gates protect.
function contained(root: string, args: { subject: string; reference: string }): boolean {
  const status = isContainedIn(root, args);
  if (status === 0) return true;
  if (status !== 1)
    broken(`merge-base --is-ancestor exited ${status}`, { detail: ["an unanswered question"] });
  return false;
}

// What merging the subject into the mainline tip would still do there, or null when it
// gives the tip's own tree back.
function mergeRefusal(
  root: string,
  mainline: string,
  merged: MergeResult,
  why: string,
): string[] | null {
  if (merged.kind === "conflict") {
    if (merged.conflicted.length === 0)
      return ["merging it there conflicts without a file-level path, a directory rename split"];
    return [
      `merging it there conflicts on ${plural(merged.conflicted.length, "path")}`,
      ...pathLines(merged.conflicted),
    ];
  }
  if (merged.tree === mainline) return null;
  const listing = git(root, [...NAME_ONLY_DIFF, "--name-only", "-z", mainline, merged.tree, "--"]);
  if (listing.status !== 0)
    broken(why, {
      detail: [
        MERGE_COULD_NOT_RUN,
        `git diff ${short(mainline)} ${short(merged.tree)} failed`,
        listing.err,
      ],
    });
  const changed = splitBytes(listing.out);
  if (changed.length === 0)
    broken(why, {
      detail: [
        MERGE_COULD_NOT_RUN,
        `the merged tree ${short(merged.tree)} differs from ${short(mainline)} on no listed path`,
      ],
    });
  return [
    `merging it there would still change ${plural(changed.length, "path")}`,
    ...pathLines(changed),
  ];
}

// What the squash proof found: the merge base, the mainline commits since it that descend from
// it and whose patch id is the subject's, newest first, and the newest of those whose tree is
// the subject squashed onto the commit's parent.
interface Squash {
  readonly base: string;
  readonly matches: readonly string[];
  readonly landed: string | null;
}

// A patch id ignores where in a file a hunk sits, so the same edit to a line that recurs
// under the same neighbours reads as the same patch. The commit's tree settles it: a squash
// of the subject onto the commit's parent gives that commit's tree back, another edit does not.
// The commit has a parent: a root commit has no patch and never reaches here.
function squashOnto(root: string, args: { commit: string; subject: string }, why: string): boolean {
  const { commit, subject } = args;
  const failure = { why, heading: SQUASH_COULD_NOT_RUN };
  const parent = resolveRevision(root, `${commit}^`);
  if (parent.kind !== "resolved")
    broken(why, {
      detail: [
        SQUASH_COULD_NOT_RUN,
        `${short(commit)}^ does not resolve to a commit`,
        ...(parent.kind === "broken" ? [parent.reason] : []),
      ],
    });
  const squashed = mergeInto(root, { reference: parent.sha, subject }, failure);
  if (squashed.kind !== "clean") return false;
  return squashed.tree === treeOf(root, commit, failure);
}

// The squash proof: the subject's whole change against its merge base with the mainline is
// one patch, a mainline commit since that base that descends from it carries the same one
// against its first parent, and that commit's tree is the subject squashed onto its parent.
// A squash edited at merge time is another patch, or another tree, and never passes, by
// design. A base that joined the mainline through a side branch leaves older first-parent
// commits in the range, and one of them can carry the same patch and tree by chance, so a
// candidate that does not descend from the base is no squash of the subject.
function squashedInto(
  root: string,
  args: { subject: string; reference: string },
  why: string,
): Squash {
  const { subject, reference } = args;
  const base = mergeBaseOf(root, { subject, reference }, why);
  const wanted = patchIdOf(root, { base, tip: subject }, why);
  if (wanted === null) return { base, matches: [], landed: null };
  const matches = patchIdsSince(root, { base, tip: reference }, why)
    .filter((each) => each.id === wanted)
    .map((each) => each.commit)
    .filter((commit) => descends(root, { base, commit }, why));
  const landed = matches.find((commit) => squashOnto(root, { commit, subject }, why)) ?? null;
  return { base, matches, landed };
}

// Why the squash proof did not pass, under the merge's lines: no mainline commit carries the
// subject's patch, or the ones that do hold another tree.
function squashLines(squash: Squash, name: string): string[] {
  const [first, ...rest] = squash.matches;
  if (first === undefined)
    return [`its patch matches no commit on ${name} since the merge base ${short(squash.base)}`];
  if (rest.length === 0)
    return [
      `its patch id matches ${short(first)} on ${name}`,
      "squashing it onto that commit's parent gives another tree",
    ];
  return [
    `its patch id matches ${short(first)} and ${rest.length} more on ${name}`,
    "squashing it onto each one's parent gives another tree",
  ];
}

// A conflict is what a squashed stack leaves on a lower layer whose lines a later layer rewrote,
// so with no descendant named that refusal points at the flag.
function descendantLines(descendant: Descendant, merged: MergeResult): string[] {
  if (descendant.kind === "named") {
    const { given, commit } = descendant.via;
    return [`it is not contained in ${given} at ${short(commit)} either`];
  }
  if (descendant.kind === "unnamed" && merged.kind === "conflict")
    return ["a landed descendant that contains it proves it with --landed-via <ref>"];
  return [];
}

// Squash and rebase merges never put the branch's shas on the mainline, so a
// three-way merge settles them: merging the branch into the mainline tip must give back that
// tip's own tree, which means the branch carries nothing the mainline lacks.
// A two-endpoint diff against the tip is the wrong question: a later mainline
// edit of a file the branch touched differs there while the branch is landed.
// A later mainline edit of the lines the branch changed fails the merge too, and the
// squash proof settles that: the branch's patch is a mainline commit's patch, and that
// commit's tree is the branch squashed onto its parent.
// A stack squashed as one commit leaves a lower layer off all three once a later layer rewrote its
// lines. The descendant proof settles that: the layer sits in a tip the gates prove landed.
export function requireLanded(check: Landing): string {
  const { root, label, subject, at, reference } = check;
  if (contained(root, { subject, reference }))
    return `by ancestry, ${label} is contained in ${short(reference)}`;
  // A shallow clone treats its grafted boundary as a root: this negative is not evidence.
  if (check.shallow)
    broken(`${label} looks unlanded, but this is a shallow repository`, {
      next: "run git fetch --unshallow, then rerun",
    });
  const notContained = `${label} at ${short(subject)} is not contained in the mainline tip ${short(reference)}`;
  const failure = { why: notContained, heading: MERGE_COULD_NOT_RUN };
  const mainline = treeOf(root, reference, failure);
  const merged = mergeInto(root, { reference, subject }, failure);
  const unmerged = mergeRefusal(root, mainline, merged, notContained);
  if (unmerged === null)
    return `by three-way merge, ${label} merges into ${short(reference)} without changing its tree`;
  const name = `${at.remote}/${at.branch}`;
  const squash = squashedInto(root, { subject, reference }, notContained);
  if (squash.landed !== null)
    return `by squash, ${label} matches ${short(squash.landed)} on ${name}`;
  const { descendant } = check;
  if (descendant.kind === "named") {
    const { given, commit } = descendant.via;
    if (contained(root, { subject, reference: commit }))
      return `by descendant ${given}, ${label} is contained in ${short(commit)}`;
  }
  return refuse(notContained, {
    detail: [...unmerged, ...squashLines(squash, name), ...descendantLines(descendant, merged)],
    next: check.next,
  });
}

// Ancestry alone. The remote branch mirrors this one, so a tip it does not contain is
// unpushed work, counted here. The three-way merge is the mainline's question: a
// rebased, unpushed tip would merge into the remote's old tip and be refused over the
// files the mainline changed, not the ones this branch did.
export function requirePushed(check: Proving): string {
  const { root, label, subject, at, reference } = check;
  const name = `${at.remote}/${at.branch}`;
  if (contained(root, { subject, reference }))
    return `${name} holds ${short(subject)}, the remote ref stays`;
  if (check.shallow)
    broken(`${label} looks unpushed, but this is a shallow repository`, {
      next: "run git fetch --unshallow, then rerun",
    });
  const ahead = Number(
    unterminated(
      gitOrBroken(root, ["rev-list", "--count", "--end-of-options", `${reference}..${subject}`]),
    ),
  );
  return refuse(`${label} at ${short(subject)} is not held by ${name} at ${short(reference)}`, {
    detail: [`${plural(ahead, "commit")} ${ahead === 1 ? "is" : "are"} not pushed there`],
    next: ahead === 1 ? "push it first" : "push them first",
  });
}

// --- the worktree gate ---------------------------------------------------------

export type Containment =
  | { readonly kind: "within" }
  | { readonly kind: "outside" }
  | { readonly kind: "unresolved"; readonly reason: string };

// Physical on both sides: a `..` after a symlink puts a path somewhere else than
// its text says.
export function containment(inner: string, outer: string): Containment {
  const a = physicalPath(inner);
  const b = physicalPath(outer);
  if (a.kind === "unresolved") return { kind: "unresolved", reason: a.reason };
  if (b.kind === "unresolved") return { kind: "unresolved", reason: b.reason };
  const within =
    a.path === b.path || a.path.startsWith(b.path.endsWith(sep) ? b.path : b.path + sep);
  return { kind: within ? "within" : "outside" };
}

export function cleanVerdict(path: string, wantWriterCheck: boolean): string {
  if (wantWriterCheck) return `${path} is clean and idle`;
  return `${path} is clean, idle unproven with the live-writer probe skipped`;
}

// The branch under retirement, as the proofs receive it.
export interface Retiring {
  readonly root: string;
  readonly branch: string;
  readonly shallow: boolean;
  readonly branchRef: string;
}

// What a proof established, re-proven before the destructive phase.
export type Proven =
  | { readonly kind: "landed"; readonly originalTip: string | null; readonly via: Via | null }
  | { readonly kind: "pushed" };

// `at` is the remote branch the proof was judged against, `reference` its fetched tip.
export interface Gates extends Retiring {
  readonly branchTip: string;
  readonly at: RemoteBranch;
  readonly reference: string;
  readonly proven: Proven;
}

interface BranchPin {
  readonly kind: "branch";
  readonly name: string;
  readonly ref: string;
  readonly tip: string;
}

// What a judged tree is pinned to, re-read last: the retired branch's verified
// tip, or the HEAD of a tree removed by path with the refs that reach it, read
// from outside the tree.
export type Pin = BranchPin | { readonly kind: "head"; readonly sha: string };

// `survivor` is a directory this run never removes: where the anchors are read
// and the removal runs.
export interface Removal {
  readonly root: string;
  readonly survivor: string;
  readonly tree: Worktree;
  readonly pin: Pin;
  readonly wantWriterCheck: boolean;
}

type Phase = "first" | "final";

// Re-fetched as late as it usefully can be: a mainline rewritten, or a remote branch
// force-pushed, while the gates ran recreates the stale-reference false-allow.
export function reverify(gates: Gates): void {
  const { root, branch, shallow, branchTip, at, reference, proven } = gates;
  const currentTip = fetchRemoteBranch(root, at, proven.kind);
  const name = `${at.remote}/${at.branch}`;
  if (currentTip === reference) {
    step("recheck", `${name} did not move, the gates still hold`);
    return;
  }
  step(
    "recheck",
    `${name} moved from ${short(reference)} to ${short(currentTip)} while the gates ran`,
  );
  const label = branch;
  if (proven.kind === "pushed") {
    step(
      "recheck",
      requirePushed({ root, shallow, label, subject: branchTip, at, reference: currentTip }),
    );
    return;
  }
  const { via } = proven;
  if (via !== null)
    step("recheck", requireLanded(viaLanding({ root, shallow, at, reference: currentTip }, via)));
  const descendant = descendantOf(via);
  step(
    "recheck",
    requireLanded({
      root,
      shallow,
      label,
      subject: branchTip,
      at,
      reference: currentTip,
      next: UNLANDED_NEXT,
      descendant,
    }),
  );
  if (proven.originalTip === null) return;
  step(
    "recheck",
    requireLanded({
      root,
      shallow,
      label: "the pre-rebase tip",
      subject: proven.originalTip,
      at,
      reference: currentTip,
      next: originalTipNext(root, proven.originalTip, branchTip),
      descendant,
    }),
  );
}

function requireSoleHolder(root: string, holder: Worktree, pin: BranchPin, late: string): Worktree {
  const holders = listWorktrees(root).filter((tree) => holdsBranch(tree, pin.ref));
  const held = holders[0];
  if (holders.length !== 1 || held === undefined || held.path !== holder.path) {
    const now = holders.length > 0 ? sublist(holders.map((tree) => tree.path)) : ["  nobody"];
    refuse(`${holder.path} no longer holds ${pin.ref} on its own`, {
      detail: ["held now by:", ...now],
      next: "rerun",
    });
  }
  // The removal is authorized for a checkout of the branch at the verified tip and
  // nothing else: a tree holding it through an operation record alone has another
  // HEAD (detached, or parked on another branch), which would die with the tree.
  if (held.branch !== pin.ref) {
    const headNow = held.branch ?? "detached";
    const records = operationFiles(held.adminDir).join(", ") || "its record";
    refuse(`${holder.path} holds ${pin.ref} through an operation in progress`, {
      detail: [`the operation: ${records}`, `its HEAD is ${headNow}`],
      next: "finish or abort the operation, then rerun",
    });
  }
  if (held.head !== null && held.head !== pin.tip) {
    refuse(`${holder.path} committed${late}`, {
      detail: [`${pin.ref} is now at ${short(held.head)}, verified at ${short(pin.tip)}`],
      next: "rerun",
    });
  }
  return held;
}

// Git cannot remove the main worktree, and under --branch its branch would still
// be deleted: `update-ref -d` ignores the checked-out guard `branch -d` has.
function mainWorktreeRefusal(tree: Worktree, pin: Pin): string[] {
  if (!tree.isMain) return [];
  if (pin.kind === "branch")
    return [`${pin.ref} is checked out in the main worktree, switch it to another branch first`];
  return [`${tree.path} is the main worktree, which cannot be removed`];
}

// What each form alone can lose. Deleting the branch orphans a stash that belongs
// to it, unfinished work a plain removal leaves in the shared refs/stash. Removing
// the tree deletes its private HEAD, which may be the last reference to its commits.
function formRefusals(root: string, survivor: string, pin: Pin): string[] {
  if (pin.kind === "branch") {
    return stashesOnBranch(root, pin.name, pin.tip).map(
      (entry) => `a stash belongs to this branch: ${entry}`,
    );
  }
  // Read now, from the survivor: the opening read preceded the writer probe.
  if (refsContaining(survivor, pin.sha).length > 0) return [];
  return [
    `no branch, tag, or remote-tracking ref outside this tree reaches HEAD ${short(pin.sha)}`,
    "  the removal would delete its only reference",
    "  put a branch or tag on it first",
  ];
}

// A fresh listing, read after the writer probe: the tree's own lock, and every
// registered worktree nested under it. Removing a tree deletes every directory under
// it, a registered worktree nested there included, with that tree's work, whatever
// its own lock or status says. A registration this process cannot resolve while git
// still can (a path git lists without `prunable`: EACCES, ELOOP) is never skipped as
// outside. One that is not there at all (ENOENT, ENOTDIR) holds nothing the removal
// could reach: a locked tree on unmounted media is listed without `prunable`, by design.
function listingRefusals(root: string, held: Worktree): string[] {
  const refusals: string[] = [];
  const holding = physicalPath(held.path);
  if (holding.kind === "unresolved")
    broken(`${held.path} cannot be resolved, ${holding.reason}`, {
      detail: ["nothing can be judged against it"],
    });
  for (const tree of listWorktrees(root)) {
    if (tree.path === held.path) {
      if (tree.locked !== null) refusals.push(`the worktree is locked: ${tree.locked}`);
      continue;
    }
    const where = containment(tree.path, held.path);
    if (where.kind === "within")
      refusals.push(`another worktree lies inside this tree, ${tree.path}, remove it first`);
    if (where.kind === "unresolved" && where.reason !== "ENOENT" && where.reason !== "ENOTDIR")
      broken(`the registered worktree ${tree.path} cannot be resolved, ${where.reason}`, {
        detail: [`it cannot be judged against ${held.path}`],
      });
  }
  return refusals;
}

// Git drops the private refs of a removed tree (refs/worktree, refs/rewritten,
// refs/bisect). One that holds a commit no branch, tag, or remote-tracking ref
// reaches is that commit's last reference; one that holds no commit at all is
// state nothing else keeps.
// `except` is the branch the same run deletes: it anchors nothing.
// An anchor and what it keeps reachable, for the closing comparison.
interface Keeper {
  readonly anchor: Anchor;

  readonly keeps: string;
}

// Returns the refusals, and the anchors each surviving private ref rests on.
function privateRefRefusals(
  survivor: string,
  refs: PrivateRef[],
  except: string | null,
): { refusals: string[]; keepers: Keeper[] } {
  const refusals: string[] = [];
  const keepers: Keeper[] = [];
  const nobody = except === null ? [] : ["  the retiring branch aside"];
  for (const ref of refs) {
    if (ref.type === "tag") {
      // The annotation is the tag object: only a ref pointing at that object keeps it.
      const at = tagObjectAnchors(survivor, ref.sha);
      if (at.length === 0)
        refusals.push(
          `${ref.name} holds the annotated tag ${short(ref.sha)} of ${ref.peeled?.type ?? "unknown"} ${short(ref.peeled?.sha ?? "")}`,
          "  no ref outside the tree points at the tag object, so it dies with the tree",
        );
      const keeps = `the tag object ${short(ref.sha)} of ${ref.name}`;
      keepers.push(...at.map((anchor) => ({ anchor, keeps })));
      continue;
    }
    if (ref.type !== "commit") {
      refusals.push(
        `${ref.name} holds a ${ref.type} ${short(ref.sha)}, not a commit`,
        "  the ref dies with the tree",
      );
      continue;
    }
    const reaching = refsContaining(survivor, ref.sha, except);
    if (reaching.length === 0)
      refusals.push(
        `${ref.name} holds ${short(ref.sha)}, which no branch, tag, or remote-tracking ref reaches`,
        ...nobody,
        "  the ref dies with the tree",
      );
    const keeps = `${ref.name} at ${short(ref.sha)}`;
    keepers.push(...reaching.map((anchor) => ({ anchor, keeps })));
  }
  return { refusals, keepers };
}

const WRITER_REASON = {
  cwd: "has its cwd inside the worktree",
  argv: "names the worktree on its command line",
} as const;

function writerRefusals(holder: Worktree, phase: Phase, late: string): string[] {
  const refusals: string[] = [];
  for (const writer of liveWriters(holder.path, holder.registeredAs)) {
    if (writer.kind === "argv" || !writer.isAncestor) {
      refusals.push(`a live process ${WRITER_REASON[writer.kind]}${late}: ${writer.description}`);
      continue;
    }
    if (phase === "first")
      step(
        "worktree",
        `your own shell is inside this worktree, ${writer.description}, cd out afterwards`,
      );
  }
  return refusals;
}

// The pin again, late: the probes above are several subprocesses. A tree removed by
// path is pinned to its HEAD, to a direct ref reaching it, and to the anchors of its
// private refs, all re-read together. Returns the anchors that still reach HEAD.
function requireAnchoredHead(removal: Removal, sha: string): Anchor[] {
  const { survivor, tree } = removal;
  const headNow = resolveRef(tree.path, "HEAD");
  if (headNow.kind !== "resolved")
    broken(`the HEAD of ${tree.path} could not be re-read before the removal`, {
      detail: [headNow.kind === "broken" ? headNow.reason : "HEAD is gone"],
    });
  if (headNow.sha !== sha)
    refuse(`${tree.path} committed while the checks ran`, {
      detail: [`HEAD is now at ${short(headNow.sha)}, judged at ${short(sha)}`],
      next: "rerun",
    });
  const anchors = refsContaining(survivor, sha);
  if (anchors.length === 0)
    refuse(`no direct ref reaches HEAD ${short(sha)} any more`, {
      detail: ["the removal would delete its only reference"],
      next: "put a branch or tag on it, then rerun",
    });
  return anchors;
}

// The same refs at the same objects, in a listing's order.
function sameListing(a: readonly PrivateRef[], b: readonly PrivateRef[]): boolean {
  return (
    a.length === b.length && a.every((ref, i) => ref.name === b[i]?.name && ref.sha === b[i]?.sha)
  );
}

// The closing listing is the LAST read before the removal, compared whole: HEAD as
// it saw it against the pin, its private refs against the listing just judged, and
// every anchor (HEAD's and the private refs') at the object its read saw. A commit,
// a ref, or a deletion made during any read before it refuses here, not after the tree.
function requireClosingListing(
  tree: Worktree,
  pin: Pin,
  judged: readonly PrivateRef[],
  keepers: readonly Keeper[],
  closing: RefListing,
): void {
  if (closing.head === null) broken(`the closing listing of ${tree.path} did not report HEAD`);
  if (pin.kind === "head" && closing.head.sha !== pin.sha)
    refuse(`${tree.path} committed while the final checks ran`, {
      detail: [`HEAD is now at ${short(closing.head.sha)}, judged at ${short(pin.sha)}`],
      next: "rerun",
    });
  if (pin.kind === "branch" && (closing.head.symref !== pin.ref || closing.head.sha !== pin.tip))
    refuse(`${tree.path} no longer has ${pin.ref} checked out at the verified ${short(pin.tip)}`, {
      detail: [
        "it changed while the final checks ran",
        `HEAD is now ${closing.head.symref || "detached"} at ${short(closing.head.sha)}`,
      ],
      next: "rerun",
    });
  if (!sameListing(judged, closing.privateRefs))
    refuse(`the private refs of ${tree.path} changed while the final checks ran`, {
      next: "rerun",
    });
  for (const { anchor, keeps } of keepers) {
    const now = closing.direct.get(anchor.name);
    if (now === anchor.sha) continue;
    const fate = now === undefined ? "vanished" : `moved to ${short(now)}`;
    refuse(`${anchor.name} ${fate} while the final checks ran`, {
      detail: [`${keeps} was reachable from it`],
      next: "rerun",
    });
  }
}

function requireUnmoved(removal: Removal, late: string): string[] {
  const { root, survivor, tree, pin } = removal;
  let anchors: Anchor[] = [];
  const keepers: Keeper[] = [];
  if (pin.kind === "branch") {
    const tipNow = resolveRef(root, pin.ref);
    if (tipNow.kind !== "resolved")
      broken(`${pin.ref} could not be re-read before the removal`, {
        detail: [tipNow.kind === "broken" ? tipNow.reason : "the ref is gone"],
      });
    if (tipNow.sha !== pin.tip)
      refuse(`${pin.ref} moved to ${short(tipNow.sha)} while the final checks ran`, {
        detail: [`verified at ${short(pin.tip)}`],
        next: "rerun",
      });
    // The holder again, late: the probes above are several subprocesses, and the tree
    // can detach and commit between the first listing and here.
    requireSoleHolder(root, tree, pin, late);
  } else {
    anchors = requireAnchoredHead(removal, pin.sha);
    const keeps = `HEAD ${short(pin.sha)}`;
    keepers.push(...anchors.map((anchor) => ({ anchor, keeps })));
  }
  const except = pin.kind === "branch" ? pin.ref : null;
  const holdsWork = (reasons: string[]): never =>
    refuse(`the worktree ${tree.path} holds work while the final checks ran`, {
      detail: reasons,
      next: HOLDS_WORK_NEXT,
    });
  // The private refs, then their anchors (several reads from the survivor).
  const judged = listRefs(tree);
  const privately = privateRefRefusals(survivor, judged.privateRefs, except);
  if (privately.refusals.length > 0) holdsWork(privately.refusals);
  keepers.push(...privately.keepers);
  // Every working-tree measurement AGAIN, as the last reads before the removal: the
  // fresh listing's lock and nested registrations, then the capture (status in both
  // readings, flagged entries by their bytes, submodule directories, operation markers),
  // which ends in the ref listing the closing comparison reads. A write since the first
  // capture refuses here; git's own check sees only tracked and untracked files after this.
  const lateFound = listingRefusals(root, tree);
  const closing = captureWorktree(tree, false);
  lateFound.push(...closing.refusals);
  if (lateFound.length > 0) holdsWork(lateFound);
  requireClosingListing(tree, pin, judged.privateRefs, keepers, closing.listing);
  return anchors.map((anchor) => anchor.name);
}

// The refusals of a tree that can be measured, every probe run against its path.
function measuredRefusals(
  removal: Removal,
  held: Worktree,
  phase: Phase,
  late: string,
): { refusals: string[]; ignoredCount: number } {
  const { root, survivor, pin, wantWriterCheck } = removal;
  const except = pin.kind === "branch" ? pin.ref : null;
  // The writer probe FIRST: it is the slow, external read, and every measurement
  // below follows it, so a write made while it runs is read, not raced.
  const writers = wantWriterCheck ? writerRefusals(held, phase, late) : [];
  if (!wantWriterCheck && phase === "first")
    step("worktree", "live-writer probe skipped by --no-writer-check, no evidence either way");
  const capture = captureWorktree(held);
  const refusals = [
    ...capture.refusals,
    ...mainWorktreeRefusal(held, pin),
    ...formRefusals(root, survivor, pin),
    ...(held.isMain ? [] : listingRefusals(root, held)),
    ...privateRefRefusals(survivor, capture.listing.privateRefs, except).refusals,
    ...writers,
  ];
  return { refusals, ignoredCount: capture.ignoredCount };
}

// ONE place where a tree's state becomes a verdict, for both forms, every reason
// in one message. The branch form runs it before the destructive phase and again
// immediately before the removal: a tree can switch branches, commit, or acquire
// work or a stranger in between. Returns the direct refs that reach a path-pinned HEAD.
export function judgeWorktree(removal: Removal, phase: Phase): string[] {
  const { root, tree, pin } = removal;
  const late = phase === "final" ? " while the gates ran" : "";
  const held = pin.kind === "branch" ? requireSoleHolder(root, tree, pin, late) : tree;
  const holdsWork = (reasons: string[]): never =>
    refuse(`the worktree ${held.path} holds work${late}`, {
      detail: reasons,
      next: HOLDS_WORK_NEXT,
    });
  const gone = unmeasurable(held);
  if (gone !== null)
    refuse(`the worktree ${held.path} cannot be measured${late}`, {
      detail: [...gone, ...formRefusals(root, removal.survivor, pin)],
      next: PRUNE_NEXT,
    });
  const { refusals, ignoredCount } = measuredRefusals(removal, held, phase, late);
  if (ignoredCount > 0) {
    // Quoted for a POSIX shell by git itself: the hint is pasted, and it is the read this run made,
    // configuration pairs included, so a shorter command cannot list another set. One line, past
    // the width other lines keep, like a quoted git message.
    const quoted = gitOrBroken(root, ["rev-parse", "--sq-quote", held.path]).trim();
    const list = `git -C ${quoted} ${STATUS.join(" ")} --ignored`;
    const entries = ignoredCount === 1 ? "1 ignored entry" : `${ignoredCount} ignored entries`;
    step(
      "worktree",
      `${entries} will be destroyed with the tree, a nested repository counting once`,
    );
    step("worktree", `list them with: ${list}`);
  }
  if (refusals.length > 0) holdsWork(refusals);
  return requireUnmoved(removal, late);
}
