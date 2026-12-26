// The trust entry codex persists for the snapshot copy. codex-acp's session config trusts the directory a
// session runs from, and a codex that persists that trust writes one [projects."<dir>"] table per session
// into its config.toml, keyed by the git root of that directory (else the directory itself), so reviews of
// copies leave tables for directories that no longer exist. The launcher removes its own on exit: the tables
// whose keys are exactly the copy's root and the session's directory inside it, leaving every other byte of
// the file as it was. Reviews run in parallel and settle together, so the edit runs under a lock beside the
// file. launch.mts calls it where the copy is removed.

import {
  chmodSync,
  closeSync,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

/** Where a table header's line is: the end of the table before it, and the one line a key is read from. */
const TABLE_HEADER = /^\s*\[/;

/** A key line of a table's body: toml_edit counts a blank or a comment line as the next item's prefix. */
const BODY_LINE = /^\s*[^\s#[]/;

/** Each line with its own ending, LF or CRLF, so a splice keeps every kept line's bytes in a file of either or both. */
const LINES = /[^\n]*\n|[^\n]+$/g;

/** The one blank line toml_edit puts before a table it appends, LF or CRLF; a line of spaces or tabs is content. */
const BLANK_LINE = /^\r?\n$/;

/** The byte order mark as decoded: no line's, so a table on the first line takes none of it along. */
const BOM = "\uFEFF";

/** The file's text byte for byte: a byte that is not UTF-8 is refused rather than rewritten as U+FFFD, and a BOM stays. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The waits between attempts on a sibling's lock, doubling; their sum outlasts LOCK_STALE_MS, so a lock nobody releases is taken over before a waiter gives up. */
const LOCK_WAITS_MS = [5, 10, 20, 40, 80, 160, 320, 640, 1280, 2560, 5120, 5120];

/** A lock unreleased this long is a dead holder's and is taken over: the edit it guards takes milliseconds. */
const LOCK_STALE_MS = 10_000;

type Toml = Record<string, unknown>;

/** The lock this run created: its path and the inode there, so the release unlinks that one alone. */
interface HeldLock {
  path: string;
  ino: number;
}

function isTable(value: unknown): value is Toml {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The project a header line names, decoded by the TOML parser itself whatever the key's spelling; null for
 * any other line: another table, a deeper one, an array of tables, a line that is no header at all. */
function projectKey(line: string): string | null {
  if (!TABLE_HEADER.test(line)) return null;

  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(line);
  } catch {
    return null;
  }
  const projects = isTable(parsed) ? parsed.projects : undefined;
  if (!isTable(projects)) return null;

  const [key, ...more] = Object.keys(projects);
  if (key === undefined || more.length > 0) return null;

  const table = projects[key];
  return isTable(table) && Object.keys(table).length === 0 ? key : null;
}

/** The document as compared: an emptied `projects` table dropped, so a file with an explicit `[projects]`
 * header and one without read the same once their last project is gone. */
function comparable(document: Toml): Toml {
  const projects = document.projects;
  if (isTable(projects) && Object.keys(projects).length === 0) delete document.projects;
  return document;
}

/** The document without the project's table, as the edit must parse; null when it holds no such table. */
function expectedWithout(text: string, root: string): Toml | null {
  const document = Bun.TOML.parse(text) as Toml;
  const projects = document.projects;
  if (!isTable(projects) || !Object.hasOwn(projects, root)) return null;

  delete projects[root];
  return comparable(document);
}

/** The lines of the table headed at `header`, as toml_edit appended them: the blank line before the header, the
 * header, and the key lines under it. A comment or a blank line after those is the next item's or the file's. */
function tableSpan(lines: readonly string[], header: number): { start: number; end: number } {
  const blankBefore = header > 0 && BLANK_LINE.test(lines[header - 1] as string);
  let end = header + 1;
  while (end < lines.length && BODY_LINE.test(lines[end] as string)) end += 1;
  return { start: blankBefore ? header - 1 : header, end };
}

/** The config text without the `[projects."<root>"]` table, or null when it holds none. The span cut is what
 * toml_edit appended for it, each line with its own ending, so a CRLF file stays CRLF and a BOM stays where it
 * is, as does every other byte. The result must parse to the document without that one table, else the
 * candidate was a header-shaped line inside a string; with no candidate left the edit is refused by a throw
 * naming the root. */
export function withoutProjectTable(text: string, root: string): string | null {
  const expected = expectedWithout(text, root);
  if (expected === null) return null;

  const bom = text.startsWith(BOM) ? BOM : "";
  const lines = text.slice(bom.length).match(LINES) ?? [];
  for (let header = 0; header < lines.length; header += 1) {
    if (projectKey(lines[header] as string) !== root) continue;

    const { start, end } = tableSpan(lines, header);
    const edited = `${bom}${lines.slice(0, start).join("")}${lines.slice(end).join("")}`;
    try {
      if (isDeepStrictEqual(comparable(Bun.TOML.parse(edited) as Toml), expected)) return edited;
    } catch {
      // The header sat inside a multi-line string: the next candidate.
    }
  }

  throw new Error(`the table for ${root} is not a plain [projects."<dir>"] table`);
}

/** The text without the tables of `roots` that it holds, and which those were. */
function withoutProjectTables(
  text: string,
  roots: readonly string[],
): { text: string; removed: string[] } {
  const removed: string[] = [];
  let edited = text;
  for (const root of roots) {
    const without = withoutProjectTable(edited, root);
    if (without === null) continue;

    edited = without;
    removed.push(root);
  }
  return { text: edited, removed };
}

/** Replaces `file` with `text` under `mode` by an exclusive temp file beside it and one rename, so a reader
 * sees the whole old file or the whole new one. The temp file is this run's once the exclusive open succeeds,
 * and only then is a failure's leftover ours to remove. The open takes the mode cut by the umask; the chmod
 * restores it in full, so a 0600 config stays 0600. A failure is rethrown once the leftover is gone. */
function replaceFile(file: string, text: string, mode: number): void {
  const pending = `${file}.${process.pid}.rubber-duck`;
  let fd: number | null = null;
  let owned = false;
  try {
    fd = openSync(pending, "wx", mode);
    owned = true;
    writeFileSync(fd, text);
    closeSync(fd);
    fd = null;
    chmodSync(pending, mode);
    renameSync(pending, file);
  } catch (error) {
    try {
      if (fd !== null) closeSync(fd);
      if (owned) rmSync(pending, { force: true });
    } catch {
      // The failure rethrown below is the one that matters.
    }
    throw error;
  }
}

/** How long the lock has stood, in milliseconds; 0 once it is gone (released between an attempt and this stat). */
function lockAge(lock: string): number {
  try {
    return Date.now() - statSync(lock).mtimeMs;
  } catch {
    return 0;
  }
}

/** Takes a lock judged stale over. The lock is renamed to a name of this run's first, so one taker alone gets the
 * inode the others stat'd (the rest get ENOENT and try again), and only the renamed file is judged and unlinked.
 * One fresh after all was a live holder's, re-created between the stat and the rename: it is linked back under the
 * lock's name where that is still free, since a free name during the holder's edit would let the next creator
 * overlap it. A holder that released in between leaves the linked-back lock an orphan, which is safe: the waits in
 * acquireLock outlast LOCK_STALE_MS, so the orphan goes stale and is taken over before any waiter gives up. */
function takeOverStale(lock: string): void {
  const taken = `${lock}.${process.pid}.stale`;
  try {
    renameSync(lock, taken);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  if (lockAge(taken) <= LOCK_STALE_MS) {
    try {
      linkSync(taken, lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  rmSync(taken, { force: true });
}

/** The lock beside `file`, held by exclusive create for one read, edit, and rename: two reviews settling together
 * would each write the other's table back from a stale read without it. A sibling's lock is waited on with the
 * doubling waits, a stale one is taken over, and the waits spent is a throw naming the lock. The inode created is
 * kept, so the release unlinks that lock alone. */
function acquireLock(file: string): HeldLock {
  const lock = `${file}.rubber-duck-lock`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const fd = openSync(lock, "wx");
      try {
        return { path: lock, ino: fstatSync(fd).ino };
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }

    if (lockAge(lock) > LOCK_STALE_MS) {
      takeOverStale(lock);
      continue;
    }

    const wait = LOCK_WAITS_MS[attempt];
    if (wait === undefined) throw new Error(`another cleanup holds ${lock}`);
    Bun.sleepSync(wait);
  }
}

/** Releases `held` where the file under its path is still the one this run created; one another run put there
 * since is that run's to release. */
function releaseLock(held: HeldLock): void {
  const current = statSync(held.path, { throwIfNoEntry: false });
  if (current?.ino === held.ino) rmSync(held.path, { force: true });
}

/** The tables of `roots` taken out of `file` under its lock, and which those were. The stat and the read wait for
 * the lock, so the edit is of what the sibling before us left. A path that is no regular file is refused before
 * any read: a FIFO would hold the read, and the settling run with it, for good. */
function removeTablesLocked(file: string, roots: readonly string[]): string[] {
  const held = acquireLock(file);
  try {
    const stat = statSync(file);
    if (!stat.isFile()) throw new Error(`not a regular file: ${file}`);

    const text = UTF8.decode(readFileSync(file));
    const edit = withoutProjectTables(text, roots);
    if (edit.removed.length > 0) replaceFile(file, edit.text, stat.mode & 0o7777);
    return edit.removed;
  } finally {
    releaseLock(held);
  }
}

/** Removes the trust entries codex persisted for `roots`, the snapshot copy's own directories, from the config in
 * `codexHome`, the home the adapter ran under, and says so through `warn`, one line per entry removed. An absent
 * file or absent entries are nothing to do. The file is rewritten once, through a symlink to where it points, so
 * a config kept as a link stays one. A file the launcher cannot read or edit safely is left as it was and
 * reported. Nothing here throws: the run is settling, and its verdict never turns on this. */
export function removeTrustEntries(
  roots: readonly string[],
  codexHome: string,
  warn: (line: string) => void,
): void {
  const path = join(codexHome, "config.toml");
  const leftInPlace = (reason: unknown) => {
    const detail = reason instanceof Error ? reason.message : String(reason);
    const kept = roots.length === 1 ? "trust entry was" : "trust entries were";
    warn(`warning: the ${kept} left in place for ${roots.join(" and ")}`);
    warn(`  ${detail}`);
  };

  let file: string;
  try {
    file = realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") leftInPlace(error);
    return;
  }

  let removed: string[];
  try {
    removed = removeTablesLocked(file, roots);
  } catch (error) {
    leftInPlace(error);
    return;
  }

  for (const root of removed) {
    warn(`warning: the trust entry codex persisted for ${root} was removed from ${path}`);
  }
}
