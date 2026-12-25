// What a worktree holds, read against its own path: the status readings, the edits status
// hides, submodules and nested repositories, and the operation markers, closed by the ref
// listing the removal is checked against.

import { lstatSync, readdirSync, readFileSync, readlinkSync, type Stats, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  broken,
  decodeStrict,
  errnoCode,
  git,
  gitPath,
  gitQuiet,
  PROBE_TIMEOUT_MS,
  plural,
  splitBytes,
  sublist,
} from "./read.mts";
import {
  listRefs,
  operationMarkers,
  type RefListing,
  samePlace,
  standsAt,
  type Worktree,
} from "./worktrees.mts";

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
