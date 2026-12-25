// The processes standing in a worktree, found by lsof's cwd scan: a partial scan is never
// an all-clear, and the invoking shell is told from a stranger by ancestry.

import { spawnSync } from "node:child_process";
import {
  broken,
  childEnv,
  errnoCode,
  PROBE_TIMEOUT_MS,
  physicalPath,
  spawn,
  splitBytes,
} from "./read.mts";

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
