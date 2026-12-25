#!/usr/bin/env bun
/**
 * Fleet sweep: a worktree where a git reading fails yields an ok:false row, never a row of zeros,
 * and a broken sweep is a loud control line, never a quiet fleet. Processes are attributed by lsof
 * cwd, never by argv, which a shell pipeline or a wrapper can misreport.
 *
 * The command line, the output lines, and the exit codes are USAGE below; `--help` prints it.
 * The readings themselves live in scripts/fleet/, shared with the fleet-events daemon source.
 */

import { resolve } from "node:path";
import {
  type BaseRef,
  controlFailureReason,
  discoverWorktrees,
  resolveBaseRef,
  resolveDefaultRef,
  type WorktreeRow,
  worktreeRow,
} from "./fleet/git.mts";
import { attributeProcesses, type LsofLine } from "./fleet/processes.mts";
import { transcriptReport } from "./fleet/transcript-tail.mts";

function emit(value: unknown): void {
  console.log(JSON.stringify(value));
}

const SYNOPSIS = "sweep.mts <repo-root> [--base <ref>] [--transcripts <dir>]";
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  --base <ref>         aheadBehind against this committish instead of origin's default branch",
  "  --transcripts <dir>  add one liveness line over the agent-*.jsonl transcripts in the directory",
  "  --help, -h           as the first argument",
  "prints: one JSON line each, in this order, each only when its condition holds",
  '        {"control":"FAILED","reason":...}',
  "          the sweep itself is broken",
  '        {"lsof":{"ok":false,"error":...}}',
  "          process attribution is down: no lsof, a timeout, a signal, an exit of 2 or more,",
  "          or no records on exit 0, and the rows carry processes:[]",
  '        {"lsof":{"ok":true,"degraded":true,...}}',
  "          lsof exited 1 with no records, so it answers for no process and the rows carry",
  "          processes:[], while exit 1 with records is a complete reading and prints no line",
  '        {"defaultRef":{"ok":false,"error":...}}',
  "          origin's default branch is unresolvable, and the rows carry aheadBehind:null",
  '        {"baseRef":{"ok":false,"error":...}}',
  "          the --base ref is unresolvable or ambiguous, and the rows carry aheadBehind:null,",
  "          never a fallback",
  '        {"worktree":...,"ok":true,...}',
  "          one per worktree: branch, headSha, aheadBehind {ahead, behind}, treeFileCount,",
  "          dirtyCount, untrackedCount, newestDirtyMtime, statusHash, and",
  "          processes [{pid, command, state}]",
  '        {"worktree":...,"ok":false,"error":...}',
  "          a vanished dir, a git failure, or a mid-row move",
  '        {"transcripts":{...}}',
  "          only with --transcripts: mtime, sizeBytes, lastEventAgeSeconds, lastEventType per agent",
  "exits:  0  the sweep ran, ok:false rows included",
  "        1  a control failure",
  "        2  usage",
].join("\n");

interface Options {
  repoRoot: string;
  transcriptsDir: string | null;
  baseRefArg: string | null;
}

/** A wrong invocation: the fact, the command form, and the next step on stderr, exit 2. */
function usage(fact: string): number {
  console.error(`usage: ${fact}\n  ${SYNOPSIS}\nnext: rerun with --help`);
  return 2;
}

/** The parsed command line, or the fact of what is wrong with it, for the usage block. */
function parseArgs(args: string[]): Options | { usage: string } {
  const positional: string[] = [];
  let transcriptsDir: string | null = null;
  let baseRefArg: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const value = args[i + 1];
    // A refname can never start with "-", so a "-"-prefixed value is a
    // missing value with the NEXT option consumed by mistake ("--base
    // --transcripts"): a usage error, not a baseRef diagnostic.
    if (arg === "--base" && value !== undefined && !value.startsWith("-")) {
      baseRefArg = value;
      i += 1;
    } else if (arg === "--transcripts" && value !== undefined) {
      transcriptsDir = resolve(value);
      i += 1;
    } else if (arg === "--base" || arg === "--transcripts") {
      return { usage: `${arg} needs a value` };
    } else if (arg.startsWith("-")) {
      return { usage: `unknown option ${arg}` };
    } else {
      positional.push(arg);
    }
  }
  const [repoRoot, ...extra] = positional;
  if (repoRoot === undefined) return { usage: "<repo-root> is required" };
  if (extra.length > 0) return { usage: `unexpected argument ${extra[0]}` };
  return { repoRoot: resolve(repoRoot), transcriptsDir, baseRefArg };
}

/** Prints the report lines in USAGE order and returns the exit code: 1 once the positive control failed. */
function report(options: Options, rows: WorktreeRow[], base: BaseRef, lsofLine: LsofLine): number {
  // Positive control: the first porcelain entry is the main checkout. An
  // impossible control row means the instrument is broken - report that,
  // never a quiet fleet.
  const controlFailure = controlFailureReason(rows[0] as WorktreeRow);
  if (controlFailure !== null) emit({ control: "FAILED", reason: controlFailure });

  if (lsofLine !== null) emit(lsofLine);
  if (base.ref === null) {
    emit(
      options.baseRefArg === null
        ? { defaultRef: { ok: false, error: base.error } }
        : { baseRef: { ok: false, error: base.error } },
    );
  }
  for (const row of rows) emit(row);
  if (options.transcriptsDir !== null) emit(transcriptReport(options.transcriptsDir));
  return controlFailure === null ? 0 : 1;
}

/**
 * Returns the process exit code; the caller assigns process.exitCode and the
 * process ends on its own once stdio drains. process.exit() after emitting
 * rows would discard still-buffered piped stdout on a large fleet - the
 * report would be silently truncated exactly when it matters most.
 */
async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args[0] === "--help" || args[0] === "-h") {
    console.log(USAGE);
    return 0;
  }
  const options = parseArgs(args);
  if ("usage" in options) return usage(options.usage);

  const worktrees = await discoverWorktrees(options.repoRoot);
  if (!worktrees.ok) {
    emit({ control: "FAILED", reason: worktrees.reason });
    return 1;
  }
  const { processesByWorktree, lsofLine } = await attributeProcesses(worktrees.paths);

  const base =
    options.baseRefArg === null
      ? await resolveDefaultRef(options.repoRoot)
      : await resolveBaseRef(options.repoRoot, options.baseRefArg);
  const baseSha = base.ref === null ? null : base.sha;
  const rows: WorktreeRow[] = [];
  for (const worktreePath of worktrees.paths) {
    rows.push(
      await worktreeRow(worktreePath, baseSha, processesByWorktree.get(worktreePath) ?? []),
    );
  }

  return report(options, rows, base, lsofLine);
}

if (import.meta.main) process.exitCode = await main();
