// One gh runner for every read of the sweep: the arguments in, the reply out with the HTTP status
// gh names on a failed request. A reply is judged by the caller; nothing here decides what a 404
// means, since for one endpoint it is "off" and for another it is "unreadable". Colors are off:
// under forced colors gh colors a piped reply, and colored JSON parses as nothing.

import { spawnSync } from "node:child_process";
import { type Closing, oneLine } from "./text.mts";

/** gh ends a failed request's stderr line with `(HTTP 404)` after its message, or `gh: HTTP 404` alone. */
const HTTP_STATUS = /(?:\(HTTP (\d{3})\)|^gh: HTTP (\d{3}))\s*$/m;

/** A search of a thousand items with their repositories runs past spawnSync's default megabyte. */
const REPLY_BYTES_CAP = 64 * 1024 * 1024;

/** What one gh call returned. */
export interface GhReply {
  /** The exit status, or null when a signal ended gh. */
  readonly status: number | null;

  /** What gh printed on stdout. */
  readonly stdout: string;

  /** What gh printed on stderr. */
  readonly stderr: string;

  /** The HTTP status gh names on a failed request, or undefined. */
  readonly http: number | undefined;
}

/** A gh runner: the arguments after `gh` in, the reply out. */
export type Gh = (args: readonly string[]) => GhReply;

/** A read gh did not answer, with its own words for it on one line. */
export interface Failed {
  readonly failed: string;
}

/** A run that cannot go on: the fact it closes on, the reasons under it, and the one next step. */
export abstract class Stop extends Error {
  /** The word the closing block opens with. */
  abstract readonly verdict: "refused" | "broken";

  /** The reasons, one per line under the fact. */
  readonly detail: readonly string[];

  /** The one step that gets the run going again. */
  readonly next: string;

  constructor(fact: string, detail: readonly string[], next: string) {
    super(fact);
    this.detail = detail;
    this.next = next;
  }

  /** The block the run ends on. */
  get closing(): Closing {
    return { verdict: this.verdict, fact: this.message, detail: this.detail, next: this.next };
  }
}

/** The instrument itself failed: gh missing, the signed-in account unreadable, a search that did not answer. */
export class GhFailure extends Stop {
  readonly verdict = "broken" as const;
}

/**
 * The system refused a read or write the run needs, with its own words under the fact, as
 * `EACCES: permission denied, open '/repo/sealed.md'`: the watermark, a flag's directory, a file
 * in a scan, or the spawn of gh itself.
 */
export class SystemFailure extends Stop {
  readonly verdict = "broken" as const;

  constructor(fact: string, error: unknown) {
    const words = error instanceof Error ? error.message : String(error);
    super(fact, [words], "fix what the error names, then run again");
  }
}

/** A reading the sweep declines to give: a zero with no control behind it, a manifest that does not parse, nothing to check. */
export class BlindReading extends Stop {
  readonly verdict = "refused" as const;
}

/** gh did not run: missing from PATH, so the step is to install it, else the system refused the spawn. */
function cannotRun(error: Error): Stop {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") {
    return new GhFailure(
      "gh could not run",
      [error.message],
      "install gh, then sign in with gh auth login",
    );
  }
  return new SystemFailure("gh could not run", error);
}

/** The runner over the installed gh, colors off and replies up to the cap. */
export function ghRunner(): Gh {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.GH_FORCE_TTY;
  env.NO_COLOR = "1";
  env.CLICOLOR_FORCE = "0";
  return (args) => {
    const run = spawnSync("gh", [...args], {
      encoding: "utf8",
      env,
      maxBuffer: REPLY_BYTES_CAP,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (run.error !== undefined) throw cannotRun(run.error);

    const status = run.status === 0 ? undefined : HTTP_STATUS.exec(run.stderr);
    const http = status?.[1] ?? status?.[2];
    return {
      status: run.status,
      stdout: run.stdout,
      stderr: run.stderr,
      http: http === undefined ? undefined : Number(http),
    };
  };
}

/** The reply's JSON, or undefined when the call failed or printed none. */
export function jsonOf(reply: GhReply): unknown {
  if (reply.status !== 0) return undefined;

  try {
    return JSON.parse(reply.stdout);
  } catch {
    return undefined;
  }
}

/** Whether a parsed value is a plain object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The reply's stdout as an object, or undefined when it is not one. */
export function recordOf(reply: GhReply): Record<string, unknown> | undefined {
  const parsed = jsonOf(reply);
  return isRecord(parsed) ? parsed : undefined;
}

/** The reply's stdout as an array, or undefined when it is not one. */
export function arrayOf(reply: GhReply): unknown[] | undefined {
  const parsed = jsonOf(reply);
  return Array.isArray(parsed) ? parsed : undefined;
}

/**
 * A ref as a gh api path segment: `#`, `?`, `%`, `{`, and `}` encoded, since a raw `#` or `?` ends
 * the path and GitHub then compares the ref before it, and gh fills a braced `{owner}`, `{repo}`,
 * or `{branch}` with its own values. A `/` stays, as GitHub reads it in a branch name, and so does
 * the `:` between an owner and a branch.
 */
export function refPath(ref: string): string {
  return ref.replace(/[%#?{}]/g, (char) => encodeURIComponent(char));
}

/** gh's own words for a failed call on one line, for a blind line: its lines joined by a space. */
export function failureOf(reply: GhReply): string {
  const text = oneLine(reply.stderr);
  return text === "" ? `exit ${reply.status}` : text;
}

/** gh's own words for a failed call, every line, for the reasons of a closing block. */
export function failureLines(reply: GhReply): string[] {
  const text = reply.stderr.trim();
  return text === "" ? [`exit ${reply.status}`] : text.split(/\r?\n/);
}

/** A string field of a record, or null when absent or of another type. */
export function stringField(
  record: Record<string, unknown> | undefined,
  field: string,
): string | null {
  const value = record?.[field];
  return typeof value === "string" ? value : null;
}

/** A number field of a record, or null when absent or of another type. */
export function numberField(
  record: Record<string, unknown> | undefined,
  field: string,
): number | null {
  const value = record?.[field];
  return typeof value === "number" ? value : null;
}

/** The signed-in account's login; the sweep never writes it anywhere but its own output. */
export function loginOf(gh: Gh): string {
  const reply = gh(["api", "user", "--jq", ".login"]);
  const login = reply.stdout.trim();
  if (reply.status !== 0 || login === "") {
    throw new GhFailure(
      "gh cannot name the signed-in account",
      failureLines(reply),
      "sign in with gh auth login",
    );
  }
  return login;
}
