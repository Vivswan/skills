// The `upstream` command's collector: the account's pull requests and issues closed since the window
// opened in repositories it does not own, plus the items the watermark carries as waiting, each with
// why it closed, where the fix ships, and where our own code names it; then the account's forks,
// branch by branch. An empty window is trusted only after the same search with no date finds
// something, and every read that could not be taken is a blind line, never a quiet default.

import { forkReports } from "./forks.mts";
import {
  arrayOf,
  BlindReading,
  type Failed,
  failureLines,
  failureOf,
  type Gh,
  GhFailure,
  type GhReply,
  isRecord,
  recordOf,
  stringField,
} from "./gh.mts";
import type {
  CloseReason,
  ClosingPr,
  CodeHit,
  Item,
  ItemReport,
  Merge,
  Trace,
  UpstreamDocument,
} from "./records.mts";
import { type ReleaseLists, type ShipReading, shipOf, unreadText } from "./releases.mts";
import { plural } from "./text.mts";
import { traceItems } from "./traces.mts";

// The most items one search returns: GitHub's search stops here, so a full page is said to be cut.
const SEARCH_LIMIT = 1000;

/** Code search allows ten requests a minute, so a throttled reply ends the code reads for the run. */
const CODE_SEARCH_LIMIT = 20;

/** One page of an item's timeline; a full page is said to be read in part. */
const TIMELINE_PAGE = 100;

/** What a blind line says of an item the run could not judge: the next run reads it again from the waiting list. */
const NOT_JUDGED = "not judged";

/** What one `upstream` run is asked for. */
export interface UpstreamOptions {
  /** The window's start, an ISO date. */
  readonly since: string;

  /** The window's end, an ISO date the next mark then takes, or null for a window that runs to the start. */
  readonly until: string | null;

  /** When the run started, the value the next mark takes once a window with no end is read whole. */
  readonly start: string;

  /** Whether a pre-release counts as shipping a fix. */
  readonly preRelease: boolean;

  /** Local trees to grep for each item. */
  readonly trace: readonly string[];

  /** Items the watermark carries, as `owner/repo#12`, read again whatever the window. */
  readonly waiting: readonly string[];
}

interface Timeline {
  readonly by: string | null;
  readonly references: readonly string[];
}

/** What one search returned: its items, and whether a full page cut the window. */
interface Searched {
  readonly items: Item[];
  readonly cut: boolean;
}

/** What every item of one sweep shares: the runner, the account, the options, the release lists read, and the blind lines. */
interface Sweep {
  readonly gh: Gh;
  readonly login: string;
  readonly options: UpstreamOptions;
  readonly lists: ReleaseLists;
  readonly blind: string[];
  codeSearch: "open" | "throttled";
}

function keyOf(item: Pick<Item, "repo" | "number">): string {
  return `${item.repo}#${item.number}`;
}

/** One search row as an item, or undefined when a field the report needs is missing. */
function searchedItem(row: unknown, kind: Item["kind"]): Item | undefined {
  if (!isRecord(row)) return undefined;

  const repository = isRecord(row.repository) ? row.repository : undefined;
  const repo = stringField(repository, "nameWithOwner");
  const number = typeof row.number === "number" ? row.number : null;
  const url = stringField(row, "url");
  const closedAt = stringField(row, "closedAt");
  if (repo === null || number === null || url === null || closedAt === null) return undefined;

  const title = stringField(row, "title") ?? "";
  return { kind, repo, number, title, url, closedAt, carried: false };
}

/** The window as the search's `closed` qualifier reads it: at or after the start, or between both ends, both included. */
function closedRange(options: UpstreamOptions): string {
  return options.until === null ? `>=${options.since}` : `${options.since}..${options.until}`;
}

/** One search: the account's closed items of one kind, in the closed range given, or of all time for a control. */
function searchItems(
  gh: Gh,
  login: string,
  kind: Item["kind"],
  closed: string | null,
  blind: string[],
  limit: number = SEARCH_LIMIT,
): Searched {
  const args = [
    "search",
    kind === "pr" ? "prs" : "issues",
    "--author=@me",
    "--state=closed",
    "--limit",
    String(limit),
    "--json",
    "repository,number,title,url,closedAt",
  ];
  if (closed !== null) args.push(`--closed=${closed}`);
  args.push("--", `-user:${login}`);

  const reply = gh(args);
  const rows = arrayOf(reply);
  if (rows === undefined) {
    throw new GhFailure(
      `gh ${args.slice(0, 2).join(" ")} failed`,
      failureLines(reply),
      "fix what gh names, then run again",
    );
  }
  const cut = rows.length >= limit && closed !== null;
  if (cut) {
    const what = kind === "pr" ? "pull request" : "issue";
    blind.push(`the ${what} search hit its cap of ${limit} items, so the window may be cut`);
  }

  const items: Item[] = [];
  for (const row of rows) {
    const item = searchedItem(row, kind);
    if (item !== undefined) items.push(item);
  }
  return { items: items.sort((a, b) => (a.closedAt < b.closedAt ? 1 : -1)), cut };
}

/** The watermark's waiting items the window did not bring back, read one by one; `found` holds lowercased keys. */
function carriedItems(
  gh: Gh,
  waiting: readonly string[],
  found: ReadonlySet<string>,
  blind: string[],
): Item[] {
  const items: Item[] = [];
  const seen = new Set(found);
  for (const key of waiting) {
    if (seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());

    const [repo = "", number = ""] = key.split("#");
    const reply = gh(["api", `repos/${repo}/issues/${number}`]);
    const record = recordOf(reply);
    const url = stringField(record, "html_url");
    const closedAt = stringField(record, "closed_at");
    if (record === undefined || url === null) {
      blind.push(`${key}: ${NOT_JUDGED}, the carried item could not be read, ${failureOf(reply)}`);
      continue;
    }
    if (record.state !== "closed" || closedAt === null) {
      blind.push(`${key}: carried from the watermark and open again`);
      continue;
    }
    items.push({
      kind: isRecord(record.pull_request) ? "pr" : "issue",
      repo,
      number: Number(number),
      title: stringField(record, "title") ?? "",
      url,
      closedAt,
      carried: true,
    });
  }
  return items;
}

function mergeOf(record: Record<string, unknown> | undefined): Merge | null {
  const mergedAt = stringField(record, "mergedAt");
  const commit = isRecord(record?.mergeCommit) ? record.mergeCommit : undefined;
  const sha = stringField(commit, "oid");
  const base = stringField(record, "baseRefName");
  if (mergedAt === null || sha === null || base === null) return null;
  return { mergedAt, sha, base };
}

/** Who a `closed` event names: `me` for the signed-in account, else the actor's login. */
function closerOf(event: Record<string, unknown>, login: string): string | null {
  const actor = isRecord(event.actor) ? stringField(event.actor, "login") : null;
  return actor === login ? "me" : actor;
}

/** The issue or pull request a `cross-referenced` event points at, or null for an unreadable source. */
function referencedUrl(event: Record<string, unknown>): string | null {
  const source =
    isRecord(event.source) && isRecord(event.source.issue) ? event.source.issue : undefined;
  return stringField(source, "html_url");
}

/**
 * Who closed the item and what cites it, from its timeline; undefined when the timeline failed. The
 * blind line of a failure says the item was not judged when its reason is lost with the timeline,
 * and that its citations are unread when only those are.
 */
function timelineOf(
  gh: Gh,
  item: Item,
  login: string,
  blind: string[],
  lost: "reason" | "references",
): Timeline | undefined {
  const reply = gh([
    "api",
    `repos/${item.repo}/issues/${item.number}/timeline?per_page=${TIMELINE_PAGE}`,
  ]);
  const events = arrayOf(reply);
  if (events === undefined) {
    const cost =
      lost === "reason"
        ? `${NOT_JUDGED}, the timeline could not be read`
        : "the timeline could not be read, so its citations are unread";
    blind.push(`${keyOf(item)}: ${cost}, ${failureOf(reply)}`);
    return undefined;
  }
  if (events.length >= TIMELINE_PAGE) {
    blind.push(`${keyOf(item)}: the timeline was read in part, its first ${TIMELINE_PAGE} events`);
  }

  let by: string | null = null;
  const references: string[] = [];
  for (const event of events) {
    if (!isRecord(event)) continue;

    if (event.event === "closed") by = closerOf(event, login);

    const url = event.event === "cross-referenced" ? referencedUrl(event) : null;
    if (url !== null) references.push(url);
  }
  return { by, references };
}

function closedReason(timeline: Timeline | undefined): CloseReason {
  if (timeline === undefined) return { kind: "unreadable", why: "the timeline could not be read" };
  return { kind: "closed", by: timeline.by, references: timeline.references };
}

/** The view failed: the reason is unreadable, and the failure is a blind line that says the item was not judged. */
function unreadableView(item: Item, reply: GhReply, blind: string[]): CloseReason {
  const why = failureOf(reply);
  blind.push(`${keyOf(item)}: ${NOT_JUDGED}, the view could not be read, ${why}`);
  return { kind: "unreadable", why };
}

function prReason(gh: Gh, item: Item, login: string, blind: string[]): CloseReason {
  const reply = gh(["pr", "view", item.url, "--json", "state,mergedAt,mergeCommit,baseRefName"]);
  const record = recordOf(reply);
  if (record === undefined) return unreadableView(item, reply, blind);
  if (record.state === "OPEN") return { kind: "reopened" };

  if (record.state === "MERGED") return { kind: "merged", merge: mergeOf(record) };

  return closedReason(timelineOf(gh, item, login, blind, "reason"));
}

/** A closing pull request's state from its view: merged, with its merge when GitHub names one, else unmerged or unreadable. */
function closingStateOf(view: GhReply): ClosingPr["state"] {
  const viewed = recordOf(view);
  if (viewed === undefined) return { kind: "unreadable", why: failureOf(view) };
  if (viewed.state === "MERGED") return { kind: "merged", merge: mergeOf(viewed) };
  return { kind: "unmerged" };
}

/** One closing reference as a pull request, or undefined when its address is incomplete. */
function closingPrOf(gh: Gh, ref: unknown): ClosingPr | undefined {
  if (!isRecord(ref)) return undefined;

  const url = stringField(ref, "url");
  const number = typeof ref.number === "number" ? ref.number : null;
  const repository = isRecord(ref.repository) ? ref.repository : undefined;
  const owner = isRecord(repository?.owner) ? stringField(repository.owner, "login") : null;
  const name = stringField(repository, "name");
  if (url === null || number === null || owner === null || name === null) return undefined;

  const view = gh(["pr", "view", url, "--json", "state,mergedAt,mergeCommit,baseRefName"]);
  return { repo: `${owner}/${name}`, number, url, state: closingStateOf(view) };
}

/** The pull requests GitHub lists as closing the issue, each with its merge state read. */
function closingPrsOf(gh: Gh, record: Record<string, unknown>): ClosingPr[] {
  const refs = Array.isArray(record.closedByPullRequestsReferences)
    ? record.closedByPullRequestsReferences
    : [];
  const prs: ClosingPr[] = [];
  for (const ref of refs) {
    const pr = closingPrOf(gh, ref);
    if (pr !== undefined) prs.push(pr);
  }
  return prs;
}

function issueReason(gh: Gh, item: Item, login: string, blind: string[]): CloseReason {
  const reply = gh([
    "issue",
    "view",
    item.url,
    "--json",
    "state,stateReason,closedByPullRequestsReferences",
  ]);
  const record = recordOf(reply);
  if (record === undefined) return unreadableView(item, reply, blind);
  if (record.state === "OPEN") return { kind: "reopened" };

  if (record.stateReason === "COMPLETED") {
    const closingPrs = closingPrsOf(gh, record);
    for (const pr of closingPrs) {
      if (pr.state.kind === "unreadable") {
        const named = `closing pull request ${pr.repo}#${pr.number}`;
        blind.push(`${keyOf(item)}: ${named} could not be read, ${pr.state.why}`);
      }
    }
    return { kind: "completed", closingPrs };
  }

  const declined = record.stateReason === "NOT_PLANNED" || record.stateReason === "DUPLICATE";
  const timeline = timelineOf(gh, item, login, blind, declined ? "references" : "reason");
  if (declined) {
    const kind = record.stateReason === "DUPLICATE" ? "duplicate" : "not planned";
    return { kind, references: timeline?.references ?? null };
  }
  return closedReason(timeline);
}

/** The first merged closing pull request of a completed issue, whose ship state answers for it. */
function fixOf(reason: CloseReason): { repo: string; merge: Merge | null; number: number } | null {
  if (reason.kind !== "completed") return null;

  for (const pr of reason.closingPrs) {
    if (pr.state.kind === "merged")
      return { repo: pr.repo, merge: pr.state.merge, number: pr.number };
  }
  return null;
}

/** A merge GitHub names no commit for cannot be compared against the releases. */
function noCommit(what: string): ShipReading {
  const why = `GitHub names no merge commit for ${what}, so nothing compares against the releases`;
  return { ship: { kind: "blind", why }, unread: [] };
}

/** Where the item's fix ships: its own merge for a pull request, its first merged closing pull request for an issue. */
function shipFor(
  gh: Gh,
  item: Item,
  reason: CloseReason,
  preRelease: boolean,
  lists: ReleaseLists,
): ShipReading | null {
  if (reason.kind === "merged") {
    if (reason.merge === null) return noCommit("the pull request");
    return shipOf(gh, item.repo, reason.merge, item.number, preRelease, lists);
  }
  const fix = fixOf(reason);
  if (fix === null) return null;
  if (fix.merge === null) return noCommit(`closing pull request ${fix.repo}#${fix.number}`);
  return shipOf(gh, fix.repo, fix.merge, fix.number, preRelease, lists);
}

/** The account's own files that name the item, through code search, or why the search gave none. */
function codeHits(
  gh: Gh,
  login: string,
  item: Item,
): CodeHit[] | { readonly throttled: true } | Failed {
  const reply = gh([
    "search",
    "code",
    `"${keyOf(item)}"`,
    "--owner",
    login,
    "--limit",
    String(CODE_SEARCH_LIMIT),
    "--json",
    "repository,path",
  ]);
  if (reply.http === 403 || reply.http === 429 || /rate limit/i.test(reply.stderr)) {
    return { throttled: true };
  }

  const rows = arrayOf(reply);
  if (rows === undefined) return { failed: failureOf(reply) };

  const hits: CodeHit[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;

    const repository = isRecord(row.repository) ? row.repository : undefined;
    const repo = stringField(repository, "nameWithOwner");
    const path = stringField(row, "path");
    if (repo !== null && path !== null) hits.push({ repo, path });
  }
  return hits;
}

/** The control behind an empty window: the same search with no date must find something. */
function controlOf(gh: Gh, login: string, found: number, blind: string[]): string {
  if (found > 0) return `the window itself read ${plural(found, "item")}`;

  const anyPr = searchItems(gh, login, "pr", null, blind, 1).items;
  const anyIssue = anyPr.length > 0 ? [] : searchItems(gh, login, "issue", null, blind, 1).items;
  const any = anyPr.length + anyIssue.length;
  if (any === 0) {
    throw new BlindReading(
      "the window read nothing, and the same search with no date read nothing either",
      [
        "either the account has no closed pull request or issue in a repository it does not own",
        "or the search is blind",
      ],
      "run gh search prs --author=@me --state=closed -- -user:<login> by hand",
    );
  }
  return `the same search with no date found ${plural(any, "item")}, so the empty window is evidence`;
}

/** The item's code hits, or null once code search throttled; a throttle or failure is a blind line. */
function codeOf(sweep: Sweep, item: Item): CodeHit[] | null {
  if (sweep.codeSearch === "throttled") return null;

  const key = keyOf(item);
  const hits = codeHits(sweep.gh, sweep.login, item);
  if (Array.isArray(hits)) {
    if (hits.length >= CODE_SEARCH_LIMIT) {
      const cap = `code search returned its cap of ${CODE_SEARCH_LIMIT} files`;
      sweep.blind.push(`${key}: ${cap}, so more may name it`);
    }
    return hits;
  }
  if ("throttled" in hits) {
    sweep.codeSearch = "throttled";
    sweep.blind.push(`${key}: code search throttled here, so later items were not searched`);
  } else {
    sweep.blind.push(`${key}: code search failed, ${hits.failed}`);
  }
  return null;
}

/** One item's readings: why it closed, where its fix ships, and where our code names it. */
function itemReport(sweep: Sweep, item: Item, local: readonly Trace[] | null): ItemReport {
  const { gh, login, blind } = sweep;
  const key = keyOf(item);
  const reason =
    item.kind === "pr" ? prReason(gh, item, login, blind) : issueReason(gh, item, login, blind);

  const shipping = shipFor(gh, item, reason, sweep.options.preRelease, sweep.lists);
  const ship = shipping?.ship ?? null;
  if (ship?.kind === "blind") {
    blind.push(`${key}: ${ship.why}`);
  } else if (shipping !== null && shipping.unread.length > 0) {
    blind.push(`${key}: ${unreadText(shipping.unread)}, and another release answered`);
  }

  const code = reason.kind === "reopened" ? null : codeOf(sweep, item);
  return { item, reason, ship, code, local };
}

/** The whole `upstream` reading: the window's items with every reading, then the forks. */
export function sweepUpstream(gh: Gh, login: string, options: UpstreamOptions): UpstreamDocument {
  const blind: string[] = [];
  const closed = closedRange(options);
  const prs = searchItems(gh, login, "pr", closed, blind);
  const issues = searchItems(gh, login, "issue", closed, blind);
  const windowed = [...prs.items, ...issues.items];
  const control = controlOf(gh, login, windowed.length, blind);
  const found = new Set(windowed.map((item) => keyOf(item).toLowerCase()));
  const items = [...windowed, ...carriedItems(gh, options.waiting, found, blind)];

  const traced = options.trace.length > 0;
  const local = traceItems(options.trace, items);
  const sweep: Sweep = { gh, login, options, lists: new Map(), blind, codeSearch: "open" };
  const reports = items.map((item) =>
    itemReport(sweep, item, traced ? (local.get(keyOf(item)) ?? []) : null),
  );

  return {
    since: options.since,
    until: options.until,
    trace: options.trace,
    preRelease: options.preRelease,
    start: options.start,
    cut: prs.cut || issues.cut,
    control,
    items: reports,
    forks: forkReports(gh, login, blind) ?? null,
    blind,
  };
}
