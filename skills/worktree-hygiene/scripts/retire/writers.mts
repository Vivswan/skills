// The processes working in a worktree: those standing in it, by lsof's cwd scan, and those
// naming it on their command line, by procfs or ps. A partial scan is never an all-clear,
// and the invoking shell is told from a stranger by ancestry.

import { isUtf8 } from "node:buffer";
import { type ChildProcess, spawnSync, spawn as startChild } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  broken,
  childEnv,
  errnoCode,
  PROBE_TIMEOUT_MS,
  physicalPath,
  spawn,
  splitBytes,
} from "./read.mts";

// The way out of a cwd scan that could not be taken.
const LSOF_REMEDY =
  "rerun where lsof works, or pass --no-writer-check to go on without this evidence";

// The way out of a command-line scan that could not be taken.
const ARGV_REMEDY =
  "rerun where every process's command line can be read, or pass --no-writer-check to go on without this evidence";

// POSIX's portable filename character set, the bytes a sibling's name goes on with.
const NAME_BYTES = new Set(
  Buffer.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-"),
);

// lsof's named escapes for the control bytes of a path, under -F.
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

// A process standing in the tree, its cwd inside it, or naming it, the tree's path or a path
// under it on its command line. An ancestor standing in the tree is the invoking shell,
// told apart for the judge; an ancestor naming the tree is the invocation itself, no writer.
export type Writer =
  | {
      readonly kind: "cwd";
      readonly pid: string;
      readonly description: string;
      readonly isAncestor: boolean;
    }
  | { readonly kind: "argv"; readonly pid: string; readonly description: string };

interface CwdScan {
  readonly writers: Writer[];
  readonly records: number;
}

// One process's command: its name, and its arguments joined by spaces, as ps prints them and
// as procfs's vector is joined to read the same.
export interface CommandLine {
  readonly pid: string;
  readonly command: string;
  readonly line: Buffer;
}

// One row of ps read:
//   command     a command line
//   skipped     nothing to match: blank, pid 0, a zombie, an exiting process
//   unreadable  a live process whose arguments ps could not read
//   torn        text with no pid before it, the rest of a command line ps broke across lines
export type PsReading =
  | { readonly kind: "command"; readonly entry: CommandLine }
  | { readonly kind: "skipped" }
  | { readonly kind: "unreadable"; readonly pid: string }
  | { readonly kind: "torn" };

// One ps listing: its command lines, the pids of the live processes whose arguments it could
// not read, and whether a row was torn.
export interface PsListing {
  readonly lines: CommandLine[];
  readonly unreadable: string[];
  readonly torn: boolean;
}

// What a listing says of the control process: its row shows every spelling as spelled; it is
// missing, unlisted or its arguments not yet published; or its row spells one otherwise.
export type ControlReading =
  | { readonly kind: "trusted" }
  | { readonly kind: "missing" }
  | { readonly kind: "respelled"; readonly spelling: string; readonly line: string };

// Where a command line references the tree: the offset and the length of the spelling.
export interface Reference {
  readonly at: number;
  readonly length: number;
}

// The invoking shell usually stands in the worktree being retired, so ancestry
// tells it from a stranger; an ancestor is assumed to be WAITING for this run,
// which holds for a foreground invocation only.
function ancestorPids(): Set<string> {
  const parent = new Map<string, string>();
  // One -o per column: FreeBSD's ps reads everything after a column's `=` as its header.
  const listed = spawn(["ps", "-A", "-o", "pid=", "-o", "ppid="]);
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
function scanCwdRecords(stdout: Buffer, treePath: string, ancestors: Set<string>): CwdScan {
  const tree = Buffer.from(treePath, "utf-8");
  const prefix = Buffer.from(`${treePath}/`, "utf-8");
  const ownPid = String(process.pid);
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
          kind: "cwd",
          pid,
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
function cwdWriters(physical: string, ancestors: Set<string>, probe: string): Writer[] {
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
      next: LSOF_REMEDY,
    });
  if (result.error || result.stdout === null)
    broken(probe, { detail: ["lsof did not run"], next: LSOF_REMEDY });
  // A null status is a signal, never an exit code.
  const ended =
    result.status === null
      ? `was killed by ${result.signal ?? "a signal"}`
      : `exited ${result.status}`;
  if (result.status !== 0)
    broken(probe, {
      detail: [`lsof ${ended}, a partial scan is not an all-clear`],
      next: LSOF_REMEDY,
    });
  const scan = scanCwdRecords(result.stdout, physical, ancestors);
  if (scan.records === 0)
    broken(probe, {
      detail: ["lsof returned zero cwd records, a broken probe, not a quiet host"],
      next: LSOF_REMEDY,
    });
  return scan.writers;
}

// The vector as one line, a space for each NUL and the closing one dropped: a process that
// rewrote its arguments (a title over them) holds spaces and no NULs, and reads the same.
function joinedVector(vector: Buffer): Buffer {
  const closing = vector.at(-1) === 0 ? 1 : 0;
  const line = Buffer.from(vector.subarray(0, vector.length - closing));
  for (let i = 0; i < line.length; i += 1) if (line[i] === 0) line[i] = 0x20;
  return line;
}

// Linux: /proc/<pid>/cmdline is the argument vector NUL-separated, in the kernel's own bytes,
// readable by default for every process /proc lists. A pid gone between the listing and the
// read (ENOENT, ESRCH) left no writer; a read the host forbids (hidepid) is a partial scan.
function procfsCommandLines(probe: string): CommandLine[] {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch (error) {
    return broken(probe, {
      detail: [`/proc could not be listed, ${errnoCode(error)}`],
      next: ARGV_REMEDY,
    });
  }
  const lines: CommandLine[] = [];
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    let vector: Buffer;
    try {
      vector = readFileSync(`/proc/${pid}/cmdline`);
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ESRCH") continue;
      return broken(probe, {
        detail: [
          `the command line of pid ${pid} could not be read, ${code}, a partial scan is not an all-clear`,
        ],
        next: ARGV_REMEDY,
      });
    }
    const line = joinedVector(vector);
    lines.push({ pid, command: commandOf(line), line });
  }
  return lines;
}

// The process's name for a description: the first word's last component. A process that
// rewrote its title (npm writes its whole invocation there) holds the title as one argument,
// so the word ends at the first blank, and what follows (a token) is not repeated.
function commandOf(line: Buffer): string {
  const space = line.indexOf(0x20);
  const first = space === -1 ? line : line.subarray(0, space);
  return basename(first.toString("utf-8"));
}

const isDigit = (byte: number | undefined): boolean =>
  byte !== undefined && byte >= 0x30 && byte <= 0x39;

// A row of `ps -o pid= -o stat= -o args=`: the pid right-aligned, a space, the state, then
// the arguments. A zombie (Z) or exiting (E) process has no arguments left and pid 0 is the
// kernel, so none is read. A live process printed as `(name)`, spaces in the name included,
// is one whose arguments ps could not read. Text that opens with no pid and a space is a torn
// row. ps encodes a newline inside an argument, so only its byte fallback past an undecodable
// byte breaks a command line across lines, leaving the rest of that line unaccounted for.
export function readPsRow(row: Buffer): PsReading {
  let start = 0;
  while (row[start] === 0x20) start += 1;
  let end = start;
  while (isDigit(row[end])) end += 1;
  if (end === start) return start === row.length ? { kind: "skipped" } : { kind: "torn" };
  if (row[end] !== 0x20) return { kind: "torn" };
  const pid = row.subarray(start, end).toString("utf-8");
  let stateStart = end;
  while (row[stateStart] === 0x20) stateStart += 1;
  let stateEnd = stateStart;
  while (row[stateEnd] !== undefined && row[stateEnd] !== 0x20) stateEnd += 1;
  const state = row.subarray(stateStart, stateEnd).toString("utf-8");
  let argsStart = stateEnd;
  while (row[argsStart] === 0x20) argsStart += 1;
  const line = row.subarray(argsStart);

  if (pid === "0" || state.startsWith("Z") || state.includes("E")) return { kind: "skipped" };
  if (/^\(.*\)$/s.test(line.toString("utf-8"))) return { kind: "unreadable", pid };
  return { kind: "command", entry: { pid, command: commandOf(line), line } };
}

// One ps listing, under a UTF-8 character type so that a printable multibyte character prints
// as it is: the caller's locale variables are all dropped first, since ps sets every category
// from them and one it cannot load rolls the character type back to C. A non-zero exit is a
// PARTIAL listing.
function psListing(probe: string): PsListing {
  const argv = ["ps", "-A", "-ww", "-o", "pid=", "-o", "stat=", "-o", "args="];
  const env = Object.fromEntries(
    Object.entries(childEnv()).filter(([key]) => key !== "LANG" && !key.startsWith("LC_")),
  );
  const locale = { LANG: "C", LC_CTYPE: "UTF-8" };
  const listed = spawn(argv, PROBE_TIMEOUT_MS, undefined, { ...env, ...locale });
  if (listed.status !== 0)
    broken(probe, {
      detail: [`ps -A exited ${listed.status}, a partial scan is not an all-clear`, listed.err],
      next: ARGV_REMEDY,
    });
  const lines: CommandLine[] = [];
  const unreadable: string[] = [];
  let torn = false;
  for (const row of splitBytes(listed.out, 0x0a)) {
    const reading = readPsRow(row);
    if (reading.kind === "command") lines.push(reading.entry);
    else if (reading.kind === "unreadable") unreadable.push(reading.pid);
    else if (reading.kind === "torn") torn = true;
  }
  return { lines, unreadable, torn };
}

// The ps listing to judge: the first when it read every live process whole, else a second,
// since a process that exits between ps's process list and its arguments read prints as
// unreadable once. An unreadable or torn row in the second is a live process ps cannot read.
export function settledListing(first: PsListing, second: () => PsListing): PsListing {
  return first.unreadable.length === 0 && !first.torn ? first : second();
}

// The marks vis(3)'s byte fallback usually leaves on a row of ps. Past a byte it cannot decode,
// vis re-emits every character decoded so far as its own bytes, high byte first. The
// undecodable byte comes out raw when its class is graphical, else escaped:
//   U+4E2D  ->  N-           two printable bytes
//   U+0100  ->  0x01 0x00    a raw control byte, then a NUL
//   U+00E9  ->  0xE9         one byte that is not UTF-8
//   0x80    ->  M^@          the undecodable byte itself
//   0xA0    ->  \240         the undecodable byte as a meta space
//
// The marks are not complete: a decoded NUL low byte truncates the row at ps's output call, a
// decoded newline low byte tears it, and Latin-1 bytes can recombine into valid UTF-8.
function bearsFallbackMarks(line: Buffer): boolean {
  if (!isUtf8(line) || line.some((byte) => byte < 0x20)) return true;
  return /M[-^]|\\[0-7]{3}/.test(line.toString("latin1"));
}

// The pid of a ps row that cannot be trusted to spell a path: one bearing the fallback's marks,
// since the respelled row may hold a multibyte spelling otherwise. A spelling of ASCII alone is
// spelled the same either way, so such a row is trusted then. An unmarked respelled row is the
// residue above.
export function untrustedRow(
  lines: readonly CommandLine[],
  spellings: readonly Buffer[],
): string | null {
  if (spellings.every((spelling) => spelling.every((byte) => byte < 0x80))) return null;
  return lines.find((entry) => bearsFallbackMarks(entry.line))?.pid ?? null;
}

// What makes a settled ps listing a PARTIAL one, for the exit: a live process it could not read,
// or a command line it broke across lines. Null for a listing that read every process whole.
export function listingFault(settled: PsListing): string | null {
  const unreadable = settled.unreadable[0];
  if (unreadable !== undefined)
    return `ps could not read the command line of pid ${unreadable}, a partial scan is not an all-clear`;
  if (settled.torn)
    return "ps broke a command line across lines, a partial scan is not an all-clear";
  return null;
}

// macOS: ps prints each process's arguments space-joined, unabridged under -ww.
function psCommandLines(probe: string, spellings: readonly Buffer[]): CommandLine[] {
  const settled = settledListing(psListing(probe), () => psListing(probe));
  const fault = listingFault(settled);
  if (fault !== null) broken(probe, { detail: [fault], next: ARGV_REMEDY });
  const untrusted = untrustedRow(settled.lines, spellings);
  if (untrusted !== null)
    broken(probe, {
      detail: [
        `ps printed the command line of pid ${untrusted} with the marks of its byte fallback, and the tree's path has a byte past ASCII, so a reference to it could be spelled otherwise`,
      ],
      next: ARGV_REMEDY,
    });
  return settled.lines;
}

// Every process's command line, by the instrument the host has.
function commandLines(probe: string, spellings: readonly Buffer[]): CommandLine[] {
  if (process.platform === "linux") return procfsCommandLines(probe);
  if (process.platform === "darwin") return psCommandLines(probe, spellings);
  return broken(probe, {
    detail: [`the command-line scan reads /proc on Linux and ps on macOS, not ${process.platform}`],
    next: ARGV_REMEDY,
  });
}

// Whether the byte after a spelling ends the path: the line's end, or an ASCII byte outside a
// name (a slash, a shell or list delimiter, a quote). A name byte is a sibling's name going on
// (/wt-2 beside /wt), and a non-ASCII byte is taken as a name's.
function endsPath(after: number | undefined): boolean {
  return after === undefined || (after < 0x80 && !NAME_BYTES.has(after));
}

// Where a command line references the tree under one of its spellings: the spelling at any
// offset, ended there (`--project=/wt`, `/wt/bin/python`, `PATH=/wt/bin:`). Null when it does not.
export function referenceIn(line: Buffer, spellings: readonly Buffer[]): Reference | null {
  for (const spelling of spellings) {
    let at = line.indexOf(spelling);
    while (at !== -1) {
      if (endsPath(line[at + spelling.length])) return { at, length: spelling.length };
      at = line.indexOf(spelling, at + 1);
    }
  }
  return null;
}

// Whether a byte goes on with a path under the tree: a slash, a name byte, or a byte past ASCII.
const continuesPath = (byte: number): boolean =>
  byte === 0x2f || byte >= 0x80 || NAME_BYTES.has(byte);

// The path as the listing spells it, the reference on through the path's own bytes: the rest
// of the argument is a stranger's business (the other fields of an inline JSON configuration,
// a token beside the path), and is not repeated.
function namedPath(line: Buffer, reference: Reference): string {
  let end = reference.at + reference.length;
  while (end < line.length && continuesPath(line[end] ?? 0)) end += 1;
  return line.subarray(reference.at, end).toString("utf-8");
}

// The control of the command-line scan: a child of this run that names every spelling on its
// own command line, alive while the listing is taken, reading a pipe this run holds open.
// Linux publishes a new process's arguments a moment after it starts, so a listing may still
// catch the child's as empty; the reading below says so and the listing is taken again.
function startControl(spellings: readonly Buffer[]): ChildProcess {
  const child = startChild("cat", ["-", ...spellings.map((path) => path.toString("utf-8"))], {
    cwd: "/",
    env: childEnv(),
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.on("error", () => {});
  child.unref();
  return child;
}

function stopControl(child: ChildProcess): void {
  child.kill("SIGKILL");
  child.stdin?.destroy();
}

// The listing is trusted once the control's row shows every spelling as spelled: an
// instrument that spells a path otherwise would miss every reference to it, and a control
// missing from the listing is a listing that answered for nobody.
export function readControl(
  lines: readonly CommandLine[],
  controlPid: string,
  spellings: readonly Buffer[],
): ControlReading {
  const row = lines.find((entry) => entry.pid === controlPid);
  if (row === undefined || row.line.length === 0) return { kind: "missing" };
  const missed = spellings.find((spelling) => referenceIn(row.line, [spelling]) === null);
  if (missed === undefined) return { kind: "trusted" };
  return {
    kind: "respelled",
    spelling: missed.toString("utf-8"),
    line: row.line.toString("utf-8"),
  };
}

// A listing the control vouches for, taken once more when the control's row was not there yet,
// with the control's pid to leave out.
function trustedListing(
  spellings: readonly Buffer[],
  probe: string,
): { lines: CommandLine[]; controlPid: string } {
  const control = startControl(spellings);
  const controlPid = String(control.pid);
  let lines: CommandLine[] = [];
  let reading: ControlReading = { kind: "missing" };
  try {
    if (control.pid !== undefined) {
      lines = commandLines(probe, spellings);
      reading = readControl(lines, controlPid, spellings);
      if (reading.kind === "missing") {
        lines = commandLines(probe, spellings);
        reading = readControl(lines, controlPid, spellings);
      }
    }
  } finally {
    stopControl(control);
  }

  if (reading.kind === "missing")
    broken(probe, {
      detail: ["the command-line scan did not list this run's control process, a broken probe"],
      next: ARGV_REMEDY,
    });
  if (reading.kind === "respelled")
    broken(probe, {
      detail: [
        `the command-line listing does not spell ${reading.spelling} as it is, so a reference to it would be missed`,
        `it lists the control process as: ${reading.line}`,
      ],
      next: "rerun where the process listing spells the path as it is, or pass --no-writer-check to go on without this evidence",
    });
  return { lines, controlPid };
}

// Every process naming the tree under one of its spellings, except the ones in `skip`: this
// process, its ancestors, and the writers the cwd scan already named.
function argvWriters(spellings: readonly Buffer[], skip: Set<string>, probe: string): Writer[] {
  const { lines, controlPid } = trustedListing(spellings, probe);
  const writers: Writer[] = [];
  for (const { pid, command, line } of lines) {
    if (skip.has(pid) || pid === controlPid) continue;
    const reference = referenceIn(line, spellings);
    if (reference === null) continue;
    writers.push({
      kind: "argv",
      pid,
      description: `pid ${pid} ${command}, as ${namedPath(line, reference)}`,
    });
  }
  return writers;
}

// The cwd scan, then the command-line scan over the processes it did not name. The tree is
// matched by its physical path, which the kernel spells, by the path git lists it under, and
// by the spelling its registration holds, which a tool given either spells.
export function liveWriters(treePath: string, registeredAs: string): Writer[] {
  const probe = `the live-writer probe on ${treePath} failed`;
  const resolved = physicalPath(treePath);
  if (resolved.kind === "unresolved")
    broken(probe, {
      detail: [`the path does not resolve, ${resolved.reason}`],
      next: LSOF_REMEDY,
    });
  const physical = resolved.path;
  const spellings = [...new Set([physical, treePath, registeredAs])];
  if (spellings.some((spelling) => /\p{Cc}/u.test(spelling)))
    broken(probe, {
      detail: ["the path holds a control character, which lsof prints ambiguously"],
      next: LSOF_REMEDY,
    });

  const ancestors = ancestorPids();
  const standing = cwdWriters(physical, ancestors, probe);

  const needles = spellings.map((path) => Buffer.from(path, "utf-8"));
  const skip = new Set([String(process.pid), ...ancestors, ...standing.map((w) => w.pid)]);
  return [...standing, ...argvWriters(needles, skip, probe)];
}
