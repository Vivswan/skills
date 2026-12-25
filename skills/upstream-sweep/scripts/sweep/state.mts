// The `upstream` command's watermark: where the last sweep the owner accepted ended, its start or its
// --until, and the items whose fix had not shipped by then, kept under the XDG state directory and
// never in a repository. The file holds those two facts and nothing else, so no account name is ever
// written. A relative XDG_STATE_HOME is ignored, as the specification says, so the file never lands
// inside a checkout.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

/** An item key as the waiting list holds it: `owner/repo#12`. */
const ITEM_KEY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[1-9][0-9]*$/;

/** A date in the ISO shape GitHub's search reads: a day, or a day and time with a zone. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** The shape `mark` writes, as the refusal of another shape quotes it. */
const SHAPE = '{"since": "<iso date>", "waiting": ["owner/repo#12", ...]}';

/** A watermark file of another shape than `mark` writes: the shape expected and the text read. */
export class WatermarkShape extends Error {
  readonly detail: readonly string[];

  constructor(path: string, text: string) {
    super(`the watermark at ${path} is not the shape mark writes`);
    this.detail = [`expected ${SHAPE}`, `got ${text.trim()}`];
  }
}

/** What the state file holds. */
export interface Watermark {
  /** Where the last accepted run's window ended, its start or its --until; the next window opens here. */
  readonly since: string;

  /** Items read again next run whatever the window, as `owner/repo#12`. */
  readonly waiting: readonly string[];
}

/** Where the watermark lives: under an absolute XDG_STATE_HOME, else under `~/.local/state`. */
export function watermarkPath(env: NodeJS.ProcessEnv = process.env): string {
  const stateHome = env.XDG_STATE_HOME;
  const base =
    stateHome !== undefined && isAbsolute(stateHome)
      ? stateHome
      : join(homedir(), ".local", "state");
  return join(base, "upstream-sweep", "watermark.json");
}

/** Whether `key` is an item key the waiting list may hold. */
export function isItemKey(key: string): boolean {
  return ITEM_KEY.test(key);
}

/** Whether the day `value` opens with is one its month has: `Date.parse` would move 02-30 to March. */
function isCalendarDay(value: string): boolean {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Whether `value` is an ISO date the search reads, by shape and by calendar. */
export function isIsoDate(value: string): boolean {
  return ISO_DATE.test(value) && isCalendarDay(value) && !Number.isNaN(Date.parse(value));
}

/** The saved watermark, or undefined when none was saved. A file of another shape throws `WatermarkShape`. */
export function readWatermark(path: string = watermarkPath()): Watermark | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const record =
    typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const since = record.since;
  const waiting = record.waiting;
  const shaped =
    typeof since === "string" &&
    isIsoDate(since) &&
    Array.isArray(waiting) &&
    waiting.every((key) => typeof key === "string" && isItemKey(key));
  if (!shaped) throw new WatermarkShape(path, text);
  return { since, waiting: waiting as string[] };
}

/** Saves the watermark, making its directory. */
export function writeWatermark(watermark: Watermark, path: string = watermarkPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(watermark)}\n`);
}
