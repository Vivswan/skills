// The worktree listing with each tree's own registration, the branch an operation in
// progress holds, the private refs that die with a tree, and the prune pointer for a tree
// that is gone.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type Block,
  broken,
  decodeStrict,
  errnoCode,
  git,
  gitQuiet,
  NOT_UTF8,
  physicalPath,
  short,
  splitBytes,
  unterminated,
} from "./read.mts";
import { type Anchor, commonDir, refFormat, refRoots, requireReadableDirs } from "./refs.mts";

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

export function samePlace(a: string, b: string): boolean {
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
export function standsAt(path: string, unknown: string): boolean {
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
export function operationMarkers(tree: Worktree): string[] {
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
