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
  PinReport,
  RepoDocument,
  Ship,
  Trace,
  UpstreamDocument,
} from "./records.mts";
import { closing, listed, oneLine, plural, shortSha, wrapped } from "./text.mts";

/** Branches named per fork, at 0 ahead or ahead; a fork with more says so, and --json names them all. */
const BRANCHES_NAMED = 20;

/** Branches whose compare failed, named per fork with gh's words; the rest are counted. */
const UNREAD_NAMED = 5;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** A time as the owner reads it: the process's time zone, to the minute. */
export function localDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const day = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return `${day} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** A time as `mark` takes it and GitHub's search reads it: the process's time zone with its offset, to the second. */
export function localIso(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const zone = `${sign}${pad2(Math.floor(Math.abs(offset) / 60))}:${pad2(Math.abs(offset) % 60)}`;
  return `${localDate(iso).replace(" ", "T")}:${pad2(date.getSeconds())}${zone}`;
}

/** The first names, then a count of the rest, which the document carries whole. */
function named(names: readonly string[], cap: number): string {
  if (names.length <= cap) return listed(names);
  return `${names.slice(0, cap).join(", ")}, and ${names.length - cap} more, which --json names`;
}

/** A closing pull request by number, with its repository when that is not the item's, and its state when not plainly merged. */
function closingPrText(pr: ClosingPr, itemRepo: string): string {
  const name = pr.repo === itemRepo ? `#${pr.number}` : `${pr.repo}#${pr.number}`;
  if (pr.state.kind === "merged") return name;
  if (pr.state.kind === "unmerged") return `${name}, not merged`;
  return `${name}, which could not be read`;
}

/** Why the item is closed, after the kind and the time: `pull request closed 2026-12-20 10:00, merged into main`. */
function reasonText(reason: CloseReason, item: Item): string {
  const kind = item.kind === "pr" ? "pull request" : "issue";
  const closed = `${kind} closed ${localDate(item.closedAt)}`;
  switch (reason.kind) {
    case "merged":
      return reason.merge === null
        ? `${closed}, merged, merge commit unread`
        : `${closed}, merged into ${reason.merge.base}`;
    case "closed": {
      const by = reason.by === null ? "" : ` by ${reason.by}`;
      return item.kind === "pr" ? `${closed}${by}, not merged` : `${closed}${by}`;
    }
    case "completed":
      return reason.closingPrs.length === 0
        ? `${closed}, completed, no closing pull request named`
        : `${closed}, completed by ${listed(reason.closingPrs.map((pr) => closingPrText(pr, item.repo)))}`;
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

/** Where the fix ships, or null when nothing merged. */
function shipText(ship: Ship | null): string | null {
  if (ship === null) return null;
  switch (ship.kind) {
    case "released": {
      const how = ship.how === "notes" ? "whose notes name it" : "which contains it";
      return `ships in ${ship.tag}, published ${localDate(ship.publishedAt)}, ${how}`;
    }
    case "pre-release only":
      return `ships in a pre-release alone, ${ship.tag}, published ${localDate(ship.publishedAt)}`;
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
  lines.push(...wrapped(reasonText(reason, item), "  "), ...citationLines(reason));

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

/** The `upstream` document as the lines the agent reads; a bare day in `since` has no zone, so it stays as given. */
export function renderUpstream(doc: UpstreamDocument): string {
  const lines = [
    `window:  closed since ${doc.since.includes("T") ? localDate(doc.since) : doc.since}`,
    ...wrapped(`control: ${doc.control}`, ""),
  ];
  if (doc.items.some((report) => report.local === null)) {
    lines.push("trace:   no --trace given, so no local line was read");
  }
  lines.push("");
  if (doc.items.length === 0) lines.push("nothing of ours closed upstream in the window", "");
  for (const report of doc.items) lines.push(...itemLines(report), "");
  lines.push(...forksLines(doc.forks), "");

  const counts = [plural(doc.items.length, "item")];
  if (doc.forks !== null) counts.push(plural(doc.forks.length, "fork"));
  const mark = `upstream-sweep.mts mark ${localIso(doc.start)} [--waiting <key>]...`;
  lines.push(
    closing({
      verdict: "ok",
      fact: readFact(counts, "read", doc.blind.length),
      detail: doc.blind,
      next: `once accepted, ${mark}`,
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
