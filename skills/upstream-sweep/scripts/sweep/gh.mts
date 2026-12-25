// One gh runner for every read of the sweep: the arguments in, the reply out with the HTTP status
// gh names on a failed request. A reply is judged by the caller; nothing here decides what a 404
// means, since for one endpoint it is "off" and for another it is "unreadable". Colors are off:
// under forced colors gh colors a piped reply, and colored JSON parses as nothing.

import { spawnSync } from "node:child_process";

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

/** A read the sweep cannot go on without: gh missing, or the signed-in account unreadable. */
export class GhFailure extends Error {}

/** A zero that is not evidence: the window or the repository read nothing, and the control read nothing either. */
export class BlindReading extends Error {}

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
    if (run.error !== undefined) throw new GhFailure(`gh: ${run.error.message}`);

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

/** gh's own words for a failed call, one line. */
export function failureOf(reply: GhReply): string {
  const line = reply.stderr.trim().split("\n")[0] ?? "";
  return line === "" ? `exit ${reply.status}` : line;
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
    throw new GhFailure(`gh cannot name the signed-in account: ${failureOf(reply)}`);
  }
  return login;
}
