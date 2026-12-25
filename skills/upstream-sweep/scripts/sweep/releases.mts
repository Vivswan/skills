// Where a merge ships. A release contains the merge when GitHub's compare of the merge commit against
// the tag reads `ahead` or `identical`. A cherry-picked backport reads `diverged`, so that release's
// notes are read for the pull request. Stable releases are compared before pre-releases, since stable
// is the default; a search the cap cut short is a blind reading, never "unreleased", and so is a
// compare or notes read that failed, with gh's words.

import {
  arrayOf,
  type Failed,
  failureOf,
  type Gh,
  isRecord,
  recordOf,
  refPath,
  stringField,
} from "./gh.mts";
import type { Merge, Ship, ShipHow } from "./records.mts";
import { listed } from "./text.mts";
import { escapeRegExp } from "./traces.mts";
import { versionOf } from "./versions.mts";

/** More releases than this after a merge means the fix shipped long ago or never will. */
export const RELEASES_READ = 30;

/** Compares cost one request each, so only this many releases after the merge are compared. */
const COMPARES_CAP = 10;

/** One release of a repository, as `gh release list` returned it. */
export interface Release {
  readonly tag: string;
  readonly publishedAt: string;
  readonly prerelease: boolean;
}

/** Release lists by repository, so items closed in one repository read its list once. */
export type ReleaseLists = Map<string, Release[] | Failed>;

/** One compare or notes read that failed: which, and gh's words for it. */
export interface Unread {
  readonly what: string;
  readonly why: string;
}

/** Where a merge ships, with the compares and notes that could not be read on the way. */
export interface ShipReading {
  readonly ship: Ship;
  readonly unread: readonly Unread[];
}

/** The first pre-release that holds the merge, and how: its compare contains it, or its notes name it. */
interface Held {
  readonly release: Release;
  readonly how: ShipHow;
}

/** What comparing a run of releases against the merge left: the misses, the failed reads, and the first pre-release that holds it. */
interface Compared {
  readonly compared: string[];
  readonly unread: Unread[];
  firstPreRelease: Held | undefined;
}

/** The merge under comparison: where it lives, which pull request made it, and whether a pre-release counts. */
interface MergeTarget {
  readonly repo: string;
  readonly merge: Merge;
  readonly number: number;
  readonly preRelease: boolean;
}

/** One release against the merge. */
type Reading =
  | { readonly kind: "ships"; readonly ship: Ship }
  | { readonly kind: "pre-release holds"; readonly how: ShipHow }
  | { readonly kind: "does not"; readonly status: string }
  | { readonly kind: "unread"; readonly unread: Unread };

/** Which releases one list read holds: the stable ones alone, or every release. */
export type ReleaseScope = "stable" | "all";

/** The blind words for a release list gh did not answer: the command and scope that name the list, then gh's words. */
export function listFailure(repo: string, scope: ReleaseScope, words: string): string {
  const flag = scope === "stable" ? " --exclude-pre-releases" : "";
  return `gh release list --repo ${repo}${flag} failed, ${words}`;
}

/**
 * The repository's recent releases in one scope, drafts left out before the page is cut, oldest
 * first; gh's words when the list failed. Stable releases are read on their own page, so a run of
 * nightlies cannot push the stable release that holds a fix off the end. A release whose tag
 * spells a pre-release counts as one whatever GitHub's flag says.
 */
export function releasesOf(gh: Gh, repo: string, scope: ReleaseScope): Release[] | Failed {
  const reply = gh([
    "release",
    "list",
    "--repo",
    repo,
    ...(scope === "stable" ? ["--exclude-pre-releases"] : []),
    "--exclude-drafts",
    "--limit",
    String(RELEASES_READ),
    "--json",
    "tagName,publishedAt,isPrerelease,isDraft",
  ]);
  const rows = arrayOf(reply);
  if (rows === undefined) return { failed: failureOf(reply) };

  const releases: Release[] = [];
  for (const row of rows) {
    if (!isRecord(row) || row.isDraft === true) continue;

    const tag = stringField(row, "tagName");
    const publishedAt = stringField(row, "publishedAt");
    if (tag === null || publishedAt === null) continue;

    const prerelease = row.isPrerelease === true || versionOf(tag)?.preRelease === true;
    releases.push({ tag, publishedAt, prerelease });
  }
  return releases.sort((a, b) => (a.publishedAt < b.publishedAt ? -1 : 1));
}

/** The repository's release list in one scope, read once per sweep. */
export function releasesFor(
  gh: Gh,
  repo: string,
  scope: ReleaseScope,
  lists: ReleaseLists,
): Release[] | Failed {
  const key = `${repo} ${scope}`;
  const read = lists.get(key) ?? releasesOf(gh, repo, scope);
  lists.set(key, read);
  return read;
}

/** GitHub's word for `head` against `base`: ahead, identical, behind, diverged; gh's words when unreadable. */
export function compareStatus(gh: Gh, repo: string, base: string, head: string): string | Failed {
  const reply = gh([
    "api",
    `repos/${repo}/compare/${refPath(base)}...${refPath(head)}`,
    "--jq",
    ".status",
  ]);
  if (reply.status !== 0) return { failed: failureOf(reply) };
  return reply.stdout.trim();
}

/** Whether the release's notes name the pull request, as `#12` or its URL; gh's words when unreadable. */
function notesName(gh: Gh, repo: string, tag: string, number: number): boolean | Failed {
  const reply = gh(["release", "view", tag, "--repo", repo, "--json", "body"]);
  const body = stringField(recordOf(reply), "body");
  if (body === null) return { failed: failureOf(reply) };

  const asNumber = new RegExp(`(^|[^0-9A-Za-z])#${number}\\b`);
  const asUrl = new RegExp(`github\\.com/${escapeRegExp(repo)}/pull/${number}\\b`, "i");
  return asNumber.test(body) || asUrl.test(body);
}

function released(release: Release, how: ShipHow): Ship {
  return { kind: "released", tag: release.tag, publishedAt: release.publishedAt, how };
}

/** One release against the merge; a pre-release counts as shipping only with `preRelease`. */
function readRelease(gh: Gh, target: MergeTarget, release: Release): Reading {
  const { repo, merge, number, preRelease } = target;
  const status = compareStatus(gh, repo, merge.sha, release.tag);
  if (typeof status !== "string") {
    return {
      kind: "unread",
      unread: { what: `the compare of ${release.tag}`, why: status.failed },
    };
  }

  const counts = preRelease || !release.prerelease;
  if (status === "ahead" || status === "identical") {
    return counts
      ? { kind: "ships", ship: released(release, "contains") }
      : { kind: "pre-release holds", how: "contains" };
  }
  if (status !== "diverged") return { kind: "does not", status };

  const named = notesName(gh, repo, release.tag, number);
  if (typeof named !== "boolean") {
    return { kind: "unread", unread: { what: `the notes of ${release.tag}`, why: named.failed } };
  }
  if (!named) return { kind: "does not", status };
  return counts
    ? { kind: "ships", ship: released(release, "notes") }
    : { kind: "pre-release holds", how: "notes" };
}

/** The failed reads as one sentence: the reads gh answered with the same words listed together, those words after them. */
export function unreadText(unread: readonly Unread[]): string {
  const byWords = new Map<string, string[]>();
  for (const { what, why } of unread) byWords.set(why, [...(byWords.get(why) ?? []), what]);
  return [...byWords]
    .map(([why, whats]) => `${listed(whats)} could not be read, ${why}`)
    .join(", and ");
}

/** The blind reading for a stable page cut short: what was compared, what was not, and the pre-release that holds the merge. */
function cutWhy(state: Compared, beyond: number, firstPreRelease: Held | undefined): string {
  const read = `the stable list is cut, all ${RELEASES_READ} rows after the merge`;
  const tried = state.compared.length === 0 ? "" : `, ${state.compared.length} compared without it`;
  const more = firstPreRelease === undefined && beyond > 0 ? `, ${beyond} more not compared` : "";
  const holds = firstPreRelease?.how === "notes" ? "names it in its notes" : "contains it";
  const held =
    firstPreRelease === undefined
      ? ""
      : `, and ${firstPreRelease.release.tag}, a pre-release, ${holds}`;
  return `${read}${tried}${more}${held}`;
}

/** The ship state once no compared release contains the merge: a failed read first, then a stable page cut short, then a pre-release alone, then the cap, then unreleased. */
function verdictOf(
  base: string,
  total: number,
  state: Compared,
  stableCut: boolean,
  firstPreRelease: Held | undefined,
): Ship {
  const { compared, unread } = state;
  const beyond = total - COMPARES_CAP;
  const notCompared = `${beyond} more after the first ${COMPARES_CAP} ${beyond === 1 ? "was" : "were"} not compared`;
  if (unread.length > 0) {
    const cut = beyond > 0 ? `, and ${notCompared}` : "";
    return { kind: "blind", why: `${unreadText(unread)}${cut}` };
  }
  if (stableCut) return { kind: "blind", why: cutWhy(state, beyond, firstPreRelease) };
  if (firstPreRelease !== undefined) {
    const { tag, publishedAt } = firstPreRelease.release;
    return { kind: "pre-release only", tag, publishedAt, how: firstPreRelease.how };
  }
  if (beyond > 0) {
    const why = `${total} releases after the merge, and the first ${COMPARES_CAP} compared do not contain it`;
    return { kind: "blind", why };
  }
  return { kind: "unreleased", base, compared };
}

/** Each release against the merge in order, until one ships it or a pre-release holds it; null when none did. */
function compareRun(
  gh: Gh,
  target: MergeTarget,
  releases: readonly Release[],
  state: Compared,
): Ship | null {
  for (const release of releases) {
    const reading = readRelease(gh, target, release);
    if (reading.kind === "ships") return reading.ship;
    if (reading.kind === "pre-release holds") {
      state.firstPreRelease = { release, how: reading.how };
      return null;
    }
    if (reading.kind === "does not") state.compared.push(`${release.tag} reads ${reading.status}`);
    if (reading.kind === "unread") state.unread.push(reading.unread);
  }
  return null;
}

/**
 * Where the merge ships. The stable releases published after it are compared first, from their own
 * list; only when none ships it are the pre-releases read and compared, up to the cap across both.
 * The first that contains it answers, else a diverged one whose notes name the pull request, else
 * a pre-release alone, else nothing yet. A read that failed is blind before anything is called
 * unreleased, and a list the cap cut is blind after that.
 */
export function shipOf(
  gh: Gh,
  repo: string,
  merge: Merge,
  number: number,
  preRelease: boolean,
  lists: ReleaseLists,
): ShipReading {
  const failed = (scope: ReleaseScope, words: string, unread: readonly Unread[]): ShipReading => {
    const also = unread.length === 0 ? "" : `, and ${unreadText(unread)}`;
    const why = `${listFailure(repo, scope, words)}${also}`;
    return { ship: { kind: "blind", why }, unread };
  };
  const stable = releasesFor(gh, repo, "stable", lists);
  if ("failed" in stable) return failed("stable", stable.failed, []);

  const target: MergeTarget = { repo, merge, number, preRelease };
  const after = (release: Release): boolean => release.publishedAt >= merge.mergedAt;
  const stableAfter = stable.filter((release) => !release.prerelease && after(release));
  // a full page whose oldest row is still after the merge may hold more after it beyond the page,
  // a stable release among them: a run of nightlies GitHub does not flag fills it that way
  const oldest = stable[0];
  const stableCut = stable.length >= RELEASES_READ && oldest !== undefined && after(oldest);
  const state: Compared = { compared: [], unread: [], firstPreRelease: undefined };
  const byStable = compareRun(gh, target, stableAfter.slice(0, COMPARES_CAP), state);
  if (byStable !== null) return { ship: byStable, unread: state.unread };

  const budget = COMPARES_CAP - stableAfter.length;
  const spelled = stable.filter((release) => release.prerelease && after(release));
  const all = releasesFor(gh, repo, "all", lists);
  if ("failed" in all) {
    if (budget >= 0) return failed("all", all.failed, state.unread);

    // the cap was passed on the stable list alone, so the verdict is blind whatever the whole list
    // holds. The pre-releases the stable page showed count toward it.
    const known = stableAfter.length + spelled.length;
    const verdict = verdictOf(merge.base, known, state, stableCut, undefined);
    const list = listFailure(repo, "all", all.failed);
    const why = verdict.kind === "blind" ? `${verdict.why}, and ${list}` : list;
    return { ship: { kind: "blind", why }, unread: state.unread };
  }
  if (stable.length === 0 && all.length === 0) {
    return { ship: { kind: "no releases", base: merge.base }, unread: [] };
  }

  const preAfter = [...all.filter((release) => release.prerelease && after(release))];
  for (const release of spelled) {
    if (!preAfter.some((known) => known.tag === release.tag)) preAfter.push(release);
  }
  preAfter.sort((a, b) => (a.publishedAt < b.publishedAt ? -1 : 1));
  const byPre = compareRun(gh, target, preAfter.slice(0, Math.max(0, budget)), state);
  if (byPre !== null) return { ship: byPre, unread: state.unread };

  const total = stableAfter.length + preAfter.length;
  const ship = verdictOf(merge.base, total, state, stableCut, state.firstPreRelease);
  return { ship, unread: state.unread };
}
