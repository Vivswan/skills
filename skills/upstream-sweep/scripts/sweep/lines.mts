// The lines each command prints: the facts the agent judges, one per line, dates in the process's
// time zone, and a closing block that counts what was read and lists what could not be. The JSON
// document is the same reading for a program; this is the one for eyes.

import type {
  CloseReason,
  ClosingPr,
  CodeHit,
  CommentReport,
  ForkReport,
  Item,
  ItemReport,
  Merge,
  PinReport,
  RepoDocument,
  Ship,
  ShipHow,
  Trace,
  UpstreamDocument,
} from "./records.mts";
import { closing, listed, oneLine, plural, shellWord, shortSha, wrapped } from "./text.mts";

/** Branches named per fork, at 0 ahead or ahead; a fork with more says so, and --json names them all. */
const BRANCHES_NAMED = 20;

/** Branches whose compare failed, named per fork with gh's words; the rest are counted. */
const UNREAD_NAMED = 5;

/** The step after a run whose search hit its cap: the window's two halves, since the rows the cap dropped cannot be named. */
const SPLIT_WINDOW = "run each half of the window in order, split at its midpoint";

/** The formatter's shape: en-US for plain digits, `h23` so midnight reads `00`, which `hour12: false` reads as `24` on some ICU builds, and the zone as its offset. */
const LOCAL_PARTS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "longOffset",
};

/** One formatter per `TZ` the process has run under, since a formatter keeps the zone it was built in and the suite changes `TZ` in process. */
const FORMATTERS = new Map<string | undefined, Intl.DateTimeFormat>();

/** The `+HH:MM` in an offset Intl spells `GMT+05:30`: absent when it spells zero as `GMT` alone, and followed by seconds in a zone from before 1972. */
const OFFSET = /[+-]\d\d:\d\d/;

/** A time's parts in the process's zone: en-US digits, and the offset as Intl spells it, `GMT+05:30`. */
type LocalParts = Record<
  "year" | "month" | "day" | "hour" | "minute" | "second" | "timeZoneName",
  string
>;

/** The parts of `date` in the process's zone, from the formatter built on the first call under this `TZ`. */
function localParts(date: Date): LocalParts {
  let formatter = FORMATTERS.get(process.env.TZ);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", LOCAL_PARTS);
    FORMATTERS.set(process.env.TZ, formatter);
  }

  const parts = formatter.formatToParts(date).map((part) => [part.type, part.value] as const);
  return Object.fromEntries(parts) as LocalParts;
}

/** A time as the owner reads it: the process's time zone, to the minute. */
export function localDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  const at = localParts(date);
  return `${at.year}-${at.month}-${at.day} ${at.hour}:${at.minute}`;
}

/** A time as `mark` takes it and GitHub's search reads it: the process's time zone with its offset, to the second. */
export function localIso(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  const at = localParts(date);
  const offset = OFFSET.exec(at.timeZoneName)?.[0] ?? "+00:00";
  return `${at.year}-${at.month}-${at.day}T${at.hour}:${at.minute}:${at.second}${offset}`;
}

/** A window's edge as a line shows it: a time as `localDate`, a bare day as given, since a day alone has no zone to show it in. */
function shownDate(iso: string): string {
  return iso.includes("T") ? localDate(iso) : iso;
}

/** A window's edge as a command takes it: a time as `localIso`, a bare day as given, since a day alone has no zone to show it in. */
export function shownIso(iso: string): string {
  return iso.includes("T") ? localIso(iso) : iso;
}

/** The first names, then a count of the rest, which the document carries whole. */
function named(names: readonly string[], cap: number): string {
  if (names.length <= cap) return listed(names);
  return `${names.slice(0, cap).join(", ")}, and ${names.length - cap} more, which --json names`;
}

/** A merge by its base branch, or that GitHub named no commit for it. */
function mergedText(merge: Merge | null): string {
  return merge === null ? "merged, merge commit unread" : `merged into ${merge.base}`;
}

/** A closing pull request's state: its merge, that it did not merge, or that its view failed. */
function closingStateText(state: ClosingPr["state"]): string {
  if (state.kind === "merged") return mergedText(state.merge);
  if (state.kind === "unmerged") return "not merged";
  return "could not be read";
}

/** One line per pull request GitHub names as closing the issue, so each state stays with its own number. */
function closingPrLines(reason: CloseReason, itemRepo: string): string[] {
  if (reason.kind !== "completed") return [];
  return reason.closingPrs.flatMap((pr) => {
    const name = pr.repo === itemRepo ? `#${pr.number}` : `${pr.repo}#${pr.number}`;
    return wrapped(`closing pull request ${name}: ${closingStateText(pr.state)}`, "  ");
  });
}

/** Why the item is closed, after the kind and the time: `pull request closed 2026-12-20 10:00, merged into main`. */
function reasonText(reason: CloseReason, item: Item): string {
  const kind = item.kind === "pr" ? "pull request" : "issue";
  const closed = `${kind} closed ${localDate(item.closedAt)}`;
  switch (reason.kind) {
    case "merged":
      return `${closed}, ${mergedText(reason.merge)}`;
    case "closed": {
      const by = reason.by === null ? "" : ` by ${reason.by}`;
      return item.kind === "pr" ? `${closed}${by}, not merged` : `${closed}${by}`;
    }
    case "completed":
      return reason.closingPrs.length === 0
        ? `${closed}, completed, no closing pull request named`
        : `${closed}, completed`;
    case "not planned":
      return `${closed}, not planned`;
    case "duplicate":
      return `${closed}, a duplicate`;
    case "reopened":
      return `${kind} reopened since the search`;
    case "unreadable":
      return `${closed}, why it closed is unread`;
  }
}

/** What cites the item: the lines, or one that says the timeline that would name them could not be read. */
function citationLines(reason: CloseReason): string[] {
  if (reason.kind !== "closed" && reason.kind !== "not planned" && reason.kind !== "duplicate") {
    return [];
  }
  if (reason.references === null) return ["  citations unread, the timeline could not be read"];
  return reason.references.map((url) => `  cited by ${url}`);
}

/** How the release holds the merge, as a clause after the tag. */
function howText(how: ShipHow): string {
  return how === "notes" ? "whose notes name it" : "which contains it";
}

/** Where the fix ships, or null when nothing merged. */
function shipText(ship: Ship | null): string | null {
  if (ship === null) return null;
  switch (ship.kind) {
    case "released":
      return `ships in ${ship.tag}, published ${localDate(ship.publishedAt)}, ${howText(ship.how)}`;
    case "pre-release only": {
      const published = `published ${localDate(ship.publishedAt)}`;
      return `ships in a pre-release alone, ${ship.tag}, ${published}, ${howText(ship.how)}`;
    }
    case "unreleased":
      return ship.compared.length === 0
        ? "not released, no release since the merge"
        : `not released, ${listed(ship.compared)}`;
    case "no releases":
      return `no releases, so it ships from ${ship.base}`;
    case "blind":
      return `where it ships is blind, ${ship.why}`;
  }
}

/** The files of ours that code search found, under a count, or why there is none. */
function codeLines(code: readonly CodeHit[] | null): string[] {
  if (code === null) return ["  code search: not answered"];
  if (code.length === 0) return ["  code search: no file of ours names it"];
  const count = `${plural(code.length, "file")} of ours ${code.length === 1 ? "names" : "name"} it`;
  return [`  code search: ${count}`, ...code.map((hit) => `    ${hit.repo}: ${hit.path}`)];
}

/** The lines of the --trace trees that name the item, under a count. */
function localLines(local: readonly Trace[]): string[] {
  if (local.length === 0) return ["  local trace: no line names it"];
  const count = `${plural(local.length, "line")} ${local.length === 1 ? "names" : "name"} it`;
  return [
    `  local trace: ${count}`,
    ...local.map((trace) => `    ${trace.where}:${trace.line}: ${trace.text}`),
  ];
}

/** One item: its key and title, then one fact per line under it. */
function itemLines(report: ItemReport): string[] {
  const { item, reason } = report;
  const key = `${item.repo}#${item.number}`;
  const lines = [item.title === "" ? key : `${key}: ${item.title}`];
  if (item.carried) lines.push("  carried from the watermark");
  lines.push(
    ...wrapped(reasonText(reason, item), "  "),
    ...closingPrLines(reason, item.repo),
    ...citationLines(reason),
  );

  const ship = shipText(report.ship);
  if (ship !== null) lines.push(...wrapped(ship, "  "));
  if (reason.kind !== "reopened") lines.push(...codeLines(report.code));
  if (report.local !== null) lines.push(...localLines(report.local));
  return lines;
}

/** How many of the fork's branches were read: all of them, the first page, or none. */
function branchesReadText(fork: ForkReport): string {
  if (fork.branchesRead === "unread") return "no branch read";
  if (fork.branchesRead === "all") {
    return `${plural(fork.branches.length, "branch", "branches")} read`;
  }
  return `the ${fork.branchesRead} branches read`;
}

/** One fork: its parent and what was read, the control, then the branches by what they hold. */
function forkLines(fork: ForkReport): string[] {
  const parent = fork.upstream === null ? "an unread parent" : fork.upstream;
  const read = branchesReadText(fork);
  const lines = [
    `${fork.fork}: fork of ${parent}, ${read}`,
    ...wrapped(`control: ${fork.control}`, "  "),
  ];
  if (fork.control !== "passed") return lines;

  const zeros = fork.branches.filter((branch) => branch.aheadBy === 0).map((branch) => branch.name);
  const prunable = zeros.filter((name) => name !== fork.forkDefault);
  if (prunable.length > 0) {
    lines.push(...wrapped(`at 0 ahead: ${named(prunable, BRANCHES_NAMED)}`, "  "));
  }
  if (zeros.length !== prunable.length) {
    lines.push(`  ${fork.forkDefault} is the default branch at 0 ahead and stays`);
  }

  const ahead = fork.branches
    .filter((branch) => (branch.aheadBy ?? 0) > 0)
    .map((branch) => branch.name);
  if (ahead.length > 0) lines.push(...wrapped(`ahead: ${named(ahead, BRANCHES_NAMED)}`, "  "));

  const unread = fork.branches.filter((branch) => branch.aheadBy === null);
  for (const branch of unread.slice(0, UNREAD_NAMED)) {
    lines.push(
      ...wrapped(`${branch.name}: not compared, ${branch.note ?? "no reason read"}`, "  "),
    );
  }
  if (unread.length > UNREAD_NAMED) {
    lines.push(`  and ${unread.length - UNREAD_NAMED} more not compared, which --json names`);
  }
  return lines;
}

/** The forks section: a count line, then one block per fork. */
function forksLines(forks: readonly ForkReport[] | null): string[] {
  if (forks === null) return ["forks: unread, the fork list could not be read"];
  if (forks.length === 0) return ["forks: none"];
  const blocks = forks.map((fork) => forkLines(fork));
  return [
    `forks: ${forks.length}`,
    ...blocks.flatMap((block, i) => (i === 0 ? block : ["", ...block])),
  ];
}

/** The verdict's fact: what was read or checked, and how many blind lines follow. */
function readFact(counts: readonly string[], verb: "read" | "checked", blind: number): string {
  const fact = `${listed(counts)} ${verb}`;
  return blind === 0 ? fact : `${fact}, ${plural(blind, "blind line")}`;
}

/** One half of a cut window as the command that reads it: the half's ends, then the run's own trace trees and pre-release flag. */
function halfCommand(doc: UpstreamDocument, since: string, until: string): string {
  const flags = [`--since ${shownIso(since)}`, `--until ${shownIso(until)}`];
  for (const dir of doc.trace) flags.push(`--trace ${shellWord(dir)}`);
  if (doc.preRelease) flags.push("--pre-release");
  return `upstream-sweep.mts upstream ${flags.join(" ")}`;
}

/** The two halves of a cut window as commands, split at the midpoint between the start and the end the run had. */
function splitStep(doc: UpstreamDocument): string {
  const end = doc.until ?? doc.start;
  const middle = new Date((Date.parse(doc.since) + Date.parse(end)) / 2).toISOString();
  return [SPLIT_WINDOW, halfCommand(doc, doc.since, middle), halfCommand(doc, middle, end)].join(
    "\n",
  );
}

/** The `upstream` document as the lines the agent reads; a bare day in `since` or `until` has no zone, so it stays as given. */
export function renderUpstream(doc: UpstreamDocument): string {
  const window =
    doc.until === null
      ? `closed since ${shownDate(doc.since)}`
      : `closed since ${shownDate(doc.since)} until ${shownDate(doc.until)}, so the search stopped there`;
  const lines = [`window:  ${window}`, ...wrapped(`control: ${doc.control}`, "")];
  if (doc.items.some((report) => report.local === null)) {
    lines.push("trace:   no --trace given, so no local line was read");
  }
  lines.push("");
  if (doc.items.length === 0) lines.push("nothing of ours closed upstream in the window", "");
  for (const report of doc.items) lines.push(...itemLines(report), "");
  lines.push(...forksLines(doc.forks), "");

  const counts = [plural(doc.items.length, "item")];
  if (doc.forks !== null) counts.push(plural(doc.forks.length, "fork"));
  const marked = shownIso(doc.until ?? doc.start);
  const mark = `once accepted, upstream-sweep.mts mark ${marked} [--waiting <key>]...`;
  lines.push(
    closing({
      verdict: "ok",
      fact: readFact(counts, "read", doc.blind.length),
      detail: doc.blind,
      next: doc.cut ? splitStep(doc) : mark,
    }),
  );
  return lines.join("\n");
}

/** A version as a line shows it: a commit by its short sha, anything else as written, on one line; none reads `not compared`. */
function versionText(report: PinReport, version: string | null): string {
  if (version === null) return "not compared";
  return report.pin.kind === "flake input" ? shortSha(version) : oneLine(version);
}

/** One pin against its latest: `<file>: <kind> <upstream> pinned <x>, latest <y>, gap <word>`, then where its notes are. */
function pinLines(report: PinReport): string[] {
  const { pin } = report;
  const pinned = `pinned ${versionText(report, pin.pinned)}`;
  const latest = `latest ${versionText(report, report.latest)}`;
  // a finding line is not wrapped: its own words stay short, and a continuation would read as the notes line
  const lines = [
    `${pin.where}: ${pin.kind} ${pin.upstream} ${pinned}, ${latest}, gap ${report.gap}`,
  ];
  if (report.notes !== null) lines.push(`  ${report.notes}`);
  return lines;
}

/** The pins section's first line: the count shown, and the dependency pins at a patch gap left out. */
function pinsHead(doc: RepoDocument): string {
  const shown = doc.pins.length === 0 ? "none" : String(doc.pins.length);
  if (doc.patchGaps === 0) return `pins: ${shown}`;
  const left = `${plural(doc.patchGaps, "dependency", "dependencies")} at a patch gap left out`;
  return `pins: ${shown}, and ${left}`;
}

/** An item's state today: open, closed with its time and reason, or unreadable. */
function stateText(comment: CommentReport): string {
  if (comment.state !== "closed") return comment.state;

  const when = comment.closedAt === null ? "" : ` ${localDate(comment.closedAt)}`;
  const why = comment.stateReason === null ? "" : `, ${comment.stateReason}`;
  return `closed${when}${why}`;
}

/** The `repo` document as the lines the agent reads. */
export function renderRepo(doc: RepoDocument): string {
  const lines = [`repository: ${doc.root}`, "", pinsHead(doc)];
  for (const report of doc.pins) lines.push(...pinLines(report));

  const checked =
    doc.comments.length === 0
      ? "none named"
      : `${plural(doc.comments.length, "upstream item")} checked`;
  lines.push("", `comments: ${checked}, ${plural(doc.scanned, "file")} scanned`);
  for (const comment of doc.comments) {
    lines.push(`${comment.where}: ${comment.repo}#${comment.number} ${stateText(comment)}`);
  }

  const read = doc.pins.length + doc.patchGaps;
  const counts = [plural(read, "pin"), plural(doc.comments.length, "upstream item")];
  lines.push(
    "",
    closing({
      verdict: "ok",
      fact: readFact(counts, "checked", doc.blind.length),
      detail: doc.blind,
    }),
  );
  return lines.join("\n");
}
