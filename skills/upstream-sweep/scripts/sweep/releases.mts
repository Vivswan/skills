// Where a merge ships. A release contains the merge when GitHub's compare of the merge commit against
// the tag reads `ahead` or `identical`. A cherry-picked backport reads `diverged`, so that release's
// notes are read for the pull request. Stable releases are compared before pre-releases, since stable
// is the default; a search the cap cut short, or a compare or notes read that failed, is a blind
// reading, never "unreleased".

import { arrayOf, type Gh, isRecord, recordOf, refPath, stringField } from "./gh.mts";
import type { Merge, Ship } from "./records.mts";
import { escapeRegExp } from "./traces.mts";

/** More releases than this after a merge means the fix shipped long ago or never will. */
const RELEASES_READ = 30;

/** Compares cost one request each, so only this many releases after the merge are compared. */
const COMPARES_CAP = 10;

/** One release of a repository, as `gh release list` returned it. */
export interface Release {
  readonly tag: string;
  readonly publishedAt: string;
  readonly prerelease: boolean;
}

/** Release lists by repository, so items closed in one repository read its list once. */
export type ReleaseLists = Map<string, Release[] | undefined>;

/** Where a merge ships, with the compares and notes that could not be read on the way. */
export interface ShipReading {
  readonly ship: Ship;
  readonly unread: readonly string[];
}

/** One release against the merge. */
type Reading =
  | { readonly kind: "ships"; readonly ship: Ship }
  | { readonly kind: "pre-release contains" }
  | { readonly kind: "does not"; readonly status: string }
  | { readonly kind: "unread"; readonly what: string };

/** The repository's recent releases, drafts dropped, oldest first; undefined when the list failed. */
export function releasesOf(gh: Gh, repo: string): Release[] | undefined {
  const reply = gh([
    "release",
    "list",
    "--repo",
    repo,
    "--limit",
    String(RELEASES_READ),
    "--json",
    "tagName,publishedAt,isPrerelease,isDraft",
  ]);
  const rows = arrayOf(reply);
  if (rows === undefined) return undefined;

  const releases: Release[] = [];
  for (const row of rows) {
    if (!isRecord(row) || row.isDraft === true) continue;

    const tag = stringField(row, "tagName");
    const publishedAt = stringField(row, "publishedAt");
    if (tag === null || publishedAt === null) continue;

    releases.push({ tag, publishedAt, prerelease: row.isPrerelease === true });
  }
  return releases.sort((a, b) => (a.publishedAt < b.publishedAt ? -1 : 1));
}

/** The repository's release list, read once per sweep. */
function releasesFor(gh: Gh, repo: string, lists: ReleaseLists): Release[] | undefined {
  if (!lists.has(repo)) lists.set(repo, releasesOf(gh, repo));
  return lists.get(repo);
}

/** GitHub's word for `head` against `base`: ahead, identical, behind, diverged; undefined when unreadable. */
export function compareStatus(
  gh: Gh,
  repo: string,
  base: string,
  head: string,
): string | undefined {
  const reply = gh([
    "api",
    `repos/${repo}/compare/${refPath(base)}...${refPath(head)}`,
    "--jq",
    ".status",
  ]);
  if (reply.status !== 0) return undefined;
  return reply.stdout.trim();
}

/** Whether the release's notes name the pull request, as `#12` or its URL; undefined when unreadable. */
function notesName(gh: Gh, repo: string, tag: string, number: number): boolean | undefined {
  const reply = gh(["release", "view", tag, "--repo", repo, "--json", "body"]);
  const body = stringField(recordOf(reply), "body");
  if (body === null) return undefined;

  const asNumber = new RegExp(`(^|[^0-9A-Za-z])#${number}\\b`);
  const asUrl = new RegExp(`github\\.com/${escapeRegExp(repo)}/pull/${number}\\b`, "i");
  return asNumber.test(body) || asUrl.test(body);
}

function released(release: Release, how: "contains" | "notes"): Ship {
  return { kind: "released", tag: release.tag, publishedAt: release.publishedAt, how };
}

/** One release against the merge; a pre-release counts as shipping only with `preRelease`. */
function readRelease(
  gh: Gh,
  repo: string,
  merge: Merge,
  number: number,
  release: Release,
  preRelease: boolean,
): Reading {
  const status = compareStatus(gh, repo, merge.sha, release.tag);
  if (status === undefined) return { kind: "unread", what: `compare of ${release.tag}` };

  const counts = preRelease || !release.prerelease;
  if (status === "ahead" || status === "identical") {
    return counts
      ? { kind: "ships", ship: released(release, "contains") }
      : { kind: "pre-release contains" };
  }
  if (status !== "diverged") return { kind: "does not", status };

  const named = notesName(gh, repo, release.tag, number);
  if (named === undefined) return { kind: "unread", what: `notes of ${release.tag}` };
  if (!named) return { kind: "does not", status };
  return counts
    ? { kind: "ships", ship: released(release, "notes") }
    : { kind: "pre-release contains" };
}

/** The ship state once no compared release contains the merge: a failed read first, then a pre-release alone, then the cap, then unreleased. */
function verdictOf(
  base: string,
  total: number,
  compared: readonly string[],
  unread: readonly string[],
  firstPreRelease: Release | undefined,
): Ship {
  const beyond = total - COMPARES_CAP;
  if (unread.length > 0) {
    const cut =
      beyond > 0 ? `; ${beyond} more after the first ${COMPARES_CAP} were not compared` : "";
    return { kind: "blind", why: `not readable: ${unread.join(", ")}${cut}` };
  }
  if (firstPreRelease !== undefined) {
    const { tag, publishedAt } = firstPreRelease;
    return { kind: "pre-release only", tag, publishedAt };
  }
  if (beyond > 0) {
    const why = `${total} releases after the merge; the first ${COMPARES_CAP} compared do not contain it`;
    return { kind: "blind", why };
  }
  return { kind: "unreleased", base, compared };
}

/**
 * Where the merge ships, by the releases published after it, stable ones first, then pre-releases:
 * the first that contains it, else a diverged one whose notes name the pull request, else a
 * pre-release alone, else nothing yet. Every stable release is compared before the first
 * pre-release, so the first pre-release that holds the merge ends the read. A read that failed is
 * blind before anything is called unreleased, and a list the cap cut is blind after that.
 */
export function shipOf(
  gh: Gh,
  repo: string,
  merge: Merge,
  number: number,
  preRelease: boolean,
  lists: ReleaseLists,
): ShipReading {
  const releases = releasesFor(gh, repo, lists);
  if (releases === undefined) {
    return { ship: { kind: "blind", why: `gh release list --repo ${repo} failed` }, unread: [] };
  }
  if (releases.length === 0) return { ship: { kind: "no releases", base: merge.base }, unread: [] };

  const after = releases.filter((release) => release.publishedAt >= merge.mergedAt);
  const stable = after.filter((release) => !release.prerelease);
  const pre = after.filter((release) => release.prerelease);
  const ordered = [...stable, ...pre];

  const compared: string[] = [];
  const unread: string[] = [];
  let firstPreRelease: Release | undefined;
  for (const release of ordered.slice(0, COMPARES_CAP)) {
    const reading = readRelease(gh, repo, merge, number, release, preRelease);
    if (reading.kind === "ships") return { ship: reading.ship, unread };
    if (reading.kind === "pre-release contains") {
      firstPreRelease = release;
      break;
    }
    if (reading.kind === "does not") compared.push(`${release.tag}: ${reading.status}`);
    if (reading.kind === "unread") unread.push(reading.what);
  }

  const ship = verdictOf(merge.base, ordered.length, compared, unread, firstPreRelease);
  return { ship, unread };
}
