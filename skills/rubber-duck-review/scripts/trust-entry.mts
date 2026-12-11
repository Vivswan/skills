// The trust entry codex persists for the snapshot copy. codex-acp's session config trusts the directory a
// session runs from, and a codex that persists that trust writes one [projects."<dir>"] table per session
// into its config.toml, keyed by the git root of that directory (else the directory itself), so reviews of
// copies leave tables for directories that no longer exist. The launcher removes its own on exit: the tables
// whose keys are exactly the copy's root and the session's directory inside it, leaving every other byte of
// the file as it was. run-review.mts calls it where the copy is removed.

import {
  chmodSync,
  closeSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

/** A table header's line: where the table before it ends, and the one line a key is read from. */
const TABLE_HEADER = /^\s*\[/;

/** A line of a table's body as codex writes it: a key and its value. A blank or a comment line is the next
 * item's prefix in toml_edit's reading, never the body's. */
const BODY_LINE = /^\s*[^\s#[]/;

/** The file's text byte for byte: a byte that is not UTF-8 is refused, where a lenient decode would rewrite it
 * as U+FFFD, and a BOM stays in place. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type Toml = Record<string, unknown>;

function isTable(value: unknown): value is Toml {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The config codex reads: `$CODEX_HOME/config.toml` when the variable is set and not empty, else
 * `~/.codex/config.toml`. The launcher hands CODEX_HOME over canonical, as codex resolves it. */
function codexConfigPath(env: NodeJS.ProcessEnv): string {
  const home = env.CODEX_HOME ? env.CODEX_HOME : join(homedir(), ".codex");
  return join(home, "config.toml");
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

/** The config text without the `[projects."<root>"]` table, or null when it holds none. The span cut is what
 * toml_edit appended for it: the blank line before the header, the header, and the key lines under it. A
 * comment or a blank line after those is the next item's or the file's and stays, as does every other byte.
 * The result must parse to the document without that one table, else the candidate was a header-shaped line
 * inside a string; with no candidate left the edit is refused by a throw naming the root. */
export function withoutProjectTable(text: string, root: string): string | null {
  const expected = expectedWithout(text, root);
  if (expected === null) return null;

  const lines = text.split("\n");
  for (let header = 0; header < lines.length; header += 1) {
    if (projectKey(lines[header] as string) !== root) continue;

    const blankBefore = header > 0 && (lines[header - 1] as string).trim() === "";
    const start = blankBefore ? header - 1 : header;
    let end = header + 1;
    while (end < lines.length && BODY_LINE.test(lines[end] as string)) end += 1;
    const edited = [...lines.slice(0, start), ...lines.slice(end)].join("\n");
    try {
      if (isDeepStrictEqual(comparable(Bun.TOML.parse(edited) as Toml), expected)) return edited;
    } catch {
      // The header sat inside a multi-line string: the next candidate.
    }
  }

  throw new Error(
    `the table for ${root} is not one [projects."<dir>"] table the launcher can take out`,
  );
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

/** Removes the trust entries codex persisted for `roots`, the snapshot copy's own directories, from the
 * config file the adapter read under `env`, and says so through `warn`, one line per entry removed. An absent
 * file or absent entries are nothing to do. The file is rewritten once, through a symlink to where it points,
 * so a config kept as a link stays one. A file the launcher cannot read or edit safely is left as it was and
 * reported. Nothing here throws: the run is settling, and its verdict never turns on this. */
export function removeTrustEntries(
  roots: readonly string[],
  env: NodeJS.ProcessEnv,
  warn: (line: string) => void,
): void {
  const path = codexConfigPath(env);
  const leftInPlace = (reason: unknown) => {
    const detail = reason instanceof Error ? reason.message : String(reason);
    warn(`trust entry for ${roots.join(" and ")} left in place: ${detail}`);
  };

  let file: string;
  let text: string;
  let mode: number;
  try {
    file = realpathSync(path);
    text = UTF8.decode(readFileSync(file));
    mode = statSync(file).mode & 0o7777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") leftInPlace(error);
    return;
  }

  let edit: { text: string; removed: string[] };
  try {
    edit = withoutProjectTables(text, roots);
    if (edit.removed.length === 0) return;

    replaceFile(file, edit.text, mode);
  } catch (error) {
    leftInPlace(error);
    return;
  }

  for (const root of edit.removed) warn(`trust entry for ${root} removed from ${path}`);
}
