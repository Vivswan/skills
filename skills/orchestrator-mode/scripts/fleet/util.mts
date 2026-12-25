// What the halves of a fleet reading share: the trouble a failed read raises, the repeat policy of a
// standing alert, the small helpers of an event's text, URL, and order, and the process that wraps the
// daemon, which no reading counts as a worker.

import { pathToFileURL } from "node:url";
import type { Standing } from "./target.mts";

// The source process that spawned the bundle and waits on it; null when the entry, and this module with it, runs as source.
export const WRAPPER_PID = import.meta.path.endsWith(".mts") ? null : process.ppid;

// A stuck or idle alert is repeated as its duration doubles, this many times, then held in silence.
const MAX_REPEATS = 3;

// The bounds in agents.mts and worktrees.mts are in minutes, and the transcripts' ISO timestamps compare in milliseconds.
export const MINUTE_MS = 60_000;

export interface Trouble {
  text: string;
  url: string;
}

/** A read the whole poll depends on failed, so nothing this poll saw can be judged; `key` names the condition in the trouble ledger. */
export class FleetReadError extends Error {
  constructor(
    readonly key: string,
    message: string,
    readonly url: string,
  ) {
    super(oneLine(message));
  }
}

export function fileUrl(path: string): string {
  return pathToFileURL(path).href;
}

export function minutesBetween(nowMs: number, at: string): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(at)) / MINUTE_MS));
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A comparator by the time `since` reads off an entry, oldest first. */
export function byTime<T>(since: (entry: T) => string): (a: T, b: T) => number {
  return (a, b) => Date.parse(since(a)) - Date.parse(since(b));
}

/**
 * The standing alert after this reading: a new one when the key changed, the same one with a
 * repeat when its duration doubled (at most MAX_REPEATS times; never for an alert with no
 * duration), else unchanged. `announce` is whether the alert goes out this poll.
 */
export function restate(
  said: Standing | null,
  key: string,
  text: string,
  duration: number | null,
  nowMs: number,
): { said: Standing; announce: boolean } {
  if (said === null || said.key !== key) {
    const since = new Date(nowMs).toISOString();
    return { said: { level: "alert", key, text, since, duration, repeats: 0 }, announce: true };
  }
  const doubled =
    duration !== null &&
    said.duration !== null &&
    said.repeats < MAX_REPEATS &&
    duration >= 2 * said.duration;
  if (!doubled) return { said, announce: false };
  return { said: { ...said, text, duration, repeats: said.repeats + 1 }, announce: true };
}
