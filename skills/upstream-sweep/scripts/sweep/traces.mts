// Where our own code names an upstream item. Two scans share one set of forms: the `upstream`
// command greps local clones for the items it found closed, and the `repo` command lists every item a
// repository names so each can be checked for its state today. A lockfile and a changelog name
// items as history, not as reasons, so neither is scanned.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { Item, Trace } from "./records.mts";

/** Directories no scan enters: dependencies, build output, git's own store, sibling worktrees. */
const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  ".build",
  ".worktrees",
  "dist",
  "target",
  ".venv",
]);

/** Files that name items as history: lockfiles and changelogs. */
const SKIPPED_FILES = /(^|\/)(bun\.lock|package-lock\.json|uv\.lock|[^/]*\.lock|CHANGELOG[^/]*)$/i;

/** Larger than this is not a text file anyone wrote a comment in. */
const MAX_TEXT_BYTES = 1_000_000;

/** Longer than this is generated text, not a comment; a regex over it would crawl. */
const MAX_LINE_CHARS = 2000;

/** A cheap sign a line may name an item, a hash before a digit or a GitHub URL; the item regex decides. */
const ITEM_HINT = /#\d|github\.com\//;

/** An upstream as `owner/repo`, inside a larger pattern. */
const SLUG = "[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+";

/** `owner/repo#12`, or `github.com/owner/repo/issues/12` or `/pull/12`. */
const ANY_ITEM = new RegExp(
  `(?<![\\w/])(${SLUG})#(\\d+)\\b|github\\.com/(${SLUG})/(?:issues|pull)/(\\d+)\\b`,
  "g",
);

/** An upstream item a repository names, with the first place it was seen. */
export interface Reference {
  readonly repo: string;
  readonly number: number;
  readonly where: string;
}

interface ItemMatcher {
  readonly key: string;
  readonly matches: (line: string) => boolean;
}

/** Text as a regex matches it literally: every metacharacter escaped. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether a line names one item: `owner/repo#12`, the issue or pull URL, or `issue 12` beside the
 * repository's name. The cheap reads come first: a line without the number, or longer than a
 * comment ever is, never reaches a regex.
 */
export function itemMatcher(item: Pick<Item, "repo" | "number">): (line: string) => boolean {
  const number = String(item.number);
  const slug = escapeRegExp(item.repo);
  const slugForms = new RegExp(
    `(?<![\\w/])${slug}#${number}\\b|(?<![\\w.])${slug}/(?:issues|pull)/${number}\\b`,
    "i",
  );
  const wordForm = new RegExp(`\\b(?:issue|pr|pull request)\\s*#?${number}\\b`, "i");
  const name = new RegExp(`\\b${escapeRegExp(item.repo.split("/")[1] ?? item.repo)}\\b`, "i");
  return (line) => {
    if (line.length > MAX_LINE_CHARS || !line.includes(number)) return false;
    if (slugForms.test(line)) return true;
    return wordForm.test(line) && name.test(line);
  };
}

/** Whether a regular file is one a scan reads: not a lockfile or changelog, and not too large. */
function isScanned(root: string, path: string): boolean {
  if (SKIPPED_FILES.test(relative(root, path))) return false;
  return statSync(path).size <= MAX_TEXT_BYTES;
}

/** Every text file under `root`, as paths relative to it, in a stable order. */
export function textFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !SKIPPED_DIRS.has(entry.name)) walk(path);
      else if (entry.isFile() && isScanned(root, path)) found.push(relative(root, path));
    }
  };
  walk(root);
  return found;
}

/** The lines of a text file, or undefined for a binary one (a NUL in its first eight kilobytes). */
function linesOf(root: string, rel: string): string[] | undefined {
  const buffer = readFileSync(join(root, rel));
  if (buffer.subarray(0, 8192).includes(0)) return undefined;
  return buffer.toString("utf8").split(/\r?\n/);
}

function traceFile(
  root: string,
  rel: string,
  matchers: readonly ItemMatcher[],
  traces: Map<string, Trace[]>,
): void {
  const lines = linesOf(root, rel);
  if (lines === undefined) return;

  for (const [index, line] of lines.entries()) {
    for (const { key, matches } of matchers) {
      if (!matches(line)) continue;

      const list = traces.get(key) ?? [];
      list.push({
        where: join(basename(root), rel),
        line: index + 1,
        text: line.trim().slice(0, 200),
      });
      traces.set(key, list);
    }
  }
}

/** The lines under each root that name one of the items, keyed `repo#number`. */
export function traceItems(
  roots: readonly string[],
  items: readonly Pick<Item, "repo" | "number">[],
): Map<string, Trace[]> {
  const traces = new Map<string, Trace[]>();
  const matchers = items.map((item) => ({
    key: `${item.repo}#${item.number}`,
    matches: itemMatcher(item),
  }));
  for (const root of roots) {
    for (const rel of textFiles(root)) traceFile(root, rel, matchers, traces);
  }
  return traces;
}

function referenceFile(rel: string, lines: readonly string[], seen: Map<string, Reference>): void {
  for (const [index, line] of lines.entries()) {
    if (line.length > MAX_LINE_CHARS) continue;
    if (!ITEM_HINT.test(line)) continue;

    for (const match of line.matchAll(ANY_ITEM)) {
      const repo = match[1] ?? match[3] ?? "";
      const number = Number(match[2] ?? match[4]);
      const key = `${repo.toLowerCase()}#${number}`;
      if (!seen.has(key)) seen.set(key, { repo, number, where: `${rel}:${index + 1}` });
    }
  }
}

/** Every upstream item the repository names, once each with the first place seen, and the file count. */
export function referencesOf(root: string): { references: Reference[]; scanned: number } {
  const seen = new Map<string, Reference>();
  let scanned = 0;
  for (const rel of textFiles(root)) {
    const lines = linesOf(root, rel);
    if (lines === undefined) continue;

    scanned += 1;
    referenceFile(rel, lines, seen);
  }
  return { references: [...seen.values()], scanned };
}
