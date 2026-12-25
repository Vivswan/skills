// The table each command prints: the facts the agent judges, dates in the process's time zone, no
// verdict of its own. The JSON document is the same reading for a program; this is the one for eyes.

import type {
  CloseReason,
  ClosingPr,
  CommentReport,
  ForkReport,
  ItemReport,
  PinReport,
  RepoDocument,
  Ship,
  UpstreamDocument,
} from "./records.mts";

/** Wider cells are cut, except in the last column, since a table past this is read sideways. */
const CELL_CAP = 60;

/** A commit is shown by its first characters, as git shows it. */
const SHORT_SHA = 12;

/** Branches at 0 ahead named per fork; a fork with more says so, and --json names them all. */
const ZEROS_NAMED = 20;

/** A time as the owner reads it: the process's time zone, to the minute. */
export function localDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("sv-SE", { hour12: false }).slice(0, 16);
}

/** Aligned columns, a header row, and a rule under it; the last column is never cut, since nothing aligns after it. */
export function table(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const last = headers.length - 1;
  const cells = (row: readonly string[]): string[] =>
    row.map((cell, column) =>
      column < last && cell.length > CELL_CAP ? `${cell.slice(0, CELL_CAP - 1)}~` : cell,
    );
  const all = [cells(headers), ...rows.map(cells)];
  const widths = headers.map((_, column) =>
    Math.max(...all.map((row) => (row[column] ?? "").length)),
  );
  const line = (row: string[]): string =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd();
  const rule = widths.map((width) => "-".repeat(width)).join("  ");
  return [line(all[0] ?? []), rule, ...all.slice(1).map(line)].join("\n");
}

/** A closing pull request by number, with its repository when that is not the item's, and its state when not plainly merged. */
function closingPrText(pr: ClosingPr, itemRepo: string): string {
  const name = pr.repo === itemRepo ? `#${pr.number}` : `${pr.repo}#${pr.number}`;
  if (pr.state.kind === "merged") return name;
  if (pr.state.kind === "unmerged") return `${name} (unmerged)`;
  return `${name} (unreadable)`;
}

function reasonText(reason: CloseReason, itemRepo: string): string {
  switch (reason.kind) {
    case "merged":
      return reason.merge === null
        ? "merged, merge commit unread"
        : `merged into ${reason.merge.base}`;
    case "closed":
      return `closed, not merged${reason.by === null ? "" : `, by ${reason.by}`}`;
    case "completed":
      return reason.closingPrs.length === 0
        ? "completed, no closing PR named"
        : `completed by ${reason.closingPrs.map((pr) => closingPrText(pr, itemRepo)).join(", ")}`;
    case "not planned":
    case "duplicate":
      return reason.kind;
    case "reopened":
      return "reopened since the search";
    case "unreadable":
      return `unreadable: ${reason.why}`;
  }
}

function shipText(ship: Ship | null): string {
  if (ship === null) return "-";
  switch (ship.kind) {
    case "released": {
      const how = ship.how === "notes" ? "named in notes" : "contains it";
      return `${ship.tag} (${how}, ${localDate(ship.publishedAt)})`;
    }
    case "pre-release only":
      return `pre-release only: ${ship.tag}`;
    case "unreleased":
      return ship.compared.length === 0
        ? "not released: no release since the merge"
        : `not released: ${ship.compared.join(", ")}`;
    case "no releases":
      return `no releases: ships from ${ship.base}`;
    case "blind":
      return `blind: ${ship.why}`;
  }
}

function tracesText(report: ItemReport): string {
  const code = report.code === null ? "code ?" : `code ${report.code.length}`;
  const local = report.local === null ? "local -" : `local ${report.local.length}`;
  return `${code}, ${local}`;
}

/** What cites the item, or null when the timeline that would say could not be read. */
function referencesOf(report: ItemReport): readonly string[] | null {
  const { reason } = report;
  if (reason.kind === "closed" || reason.kind === "not planned" || reason.kind === "duplicate") {
    return reason.references;
  }
  return [];
}

function itemLines(report: ItemReport): string[] {
  const lines: string[] = [];
  for (const hit of report.code ?? []) lines.push(`  ${hit.repo}: ${hit.path}`);
  for (const trace of report.local ?? [])
    lines.push(`  ${trace.where}:${trace.line}: ${trace.text}`);
  const references = referencesOf(report);
  if (references === null) lines.push("  references unread");
  else for (const url of references) lines.push(`  references ${url}`);
  return lines;
}

/** One fork per row with its branch counts, then the branches at 0 ahead by name, since those are the action. */
function forkLines(forks: readonly ForkReport[]): string[] {
  const rows = forks.map((fork) => {
    const zero = fork.branches.filter((branch) => branch.aheadBy === 0).length;
    const ahead = fork.branches.filter((branch) => (branch.aheadBy ?? 0) > 0).length;
    const unread = fork.branches.filter((branch) => branch.aheadBy === null).length;
    const read = fork.branchesRead === "all" ? String(fork.branches.length) : fork.branchesRead;
    return [
      fork.fork,
      fork.upstream ?? "?",
      read,
      String(zero),
      String(ahead),
      String(unread),
      fork.control,
    ];
  });
  const lines = [
    table(["fork", "upstream", "branches", "0 ahead", "ahead", "unread", "control"], rows),
  ];
  for (const fork of forks) {
    const zeros = fork.branches
      .filter((branch) => branch.aheadBy === 0)
      .map((branch) => branch.name);
    const prunable = zeros.filter((name) => name !== fork.forkDefault);
    const defaultStays = zeros.length !== prunable.length;
    if (prunable.length === 0 && defaultStays) {
      lines.push(
        `${fork.fork} at 0 ahead: only ${fork.forkDefault}, the default branch, which stays`,
      );
    } else if (prunable.length > 0) {
      const kept = defaultStays ? `; ${fork.forkDefault} is the default branch and stays` : "";
      const more = prunable.length - ZEROS_NAMED;
      const named = prunable.slice(0, ZEROS_NAMED).join(", ");
      const rest = more > 0 ? `, and ${more} more (--json names them)` : "";
      lines.push(`${fork.fork} at 0 ahead: ${named}${rest}${kept}`);
    }
  }
  return lines;
}

/** The `upstream` document as the table the agent reads. */
export function renderUpstream(doc: UpstreamDocument): string {
  const lines = [
    `window: closed since ${localDate(doc.since)}, read at ${localDate(doc.start)}`,
    `control: ${doc.control}`,
    "",
  ];
  if (doc.items.length === 0) {
    lines.push("nothing of ours closed upstream in the window");
  } else {
    const rows = doc.items.map((report) => [
      report.item.repo,
      `#${report.item.number} (${report.item.kind}${report.item.carried ? ", carried" : ""})`,
      localDate(report.item.closedAt),
      reasonText(report.reason, report.item.repo),
      shipText(report.ship),
      tracesText(report),
    ]);
    lines.push(table(["upstream", "item", "closed", "reason", "fix ships in", "traces"], rows));
    for (const report of doc.items) {
      const detail = itemLines(report);
      if (detail.length === 0) continue;
      lines.push("", `${report.item.repo}#${report.item.number}: ${report.item.title}`, ...detail);
    }
  }

  lines.push("", "forks");
  if (doc.forks === null) lines.push("unread: the fork list was not readable");
  else if (doc.forks.length === 0) lines.push("none");
  else lines.push(...forkLines(doc.forks));

  if (doc.blind.length > 0) lines.push("", "blind:", ...doc.blind.map((why) => `  ${why}`));
  lines.push(
    "",
    `run started ${localDate(doc.start)} (${doc.start}); once the report is accepted: upstream-sweep.mts mark ${doc.start} --waiting owner/repo#N for each item whose fix has not shipped`,
  );
  return lines.join("\n");
}

/** A version as the table shows it: a commit by its short sha, anything else as written. */
function versionCell(report: PinReport, version: string | null): string {
  if (version === null) return "?";
  return report.pin.kind === "flake input" ? version.slice(0, SHORT_SHA) : version;
}

function stateCell(comment: CommentReport): string {
  if (comment.state !== "closed") return comment.state;

  const when = comment.closedAt === null ? "" : ` ${localDate(comment.closedAt)}`;
  const why = comment.stateReason === null ? "" : ` (${comment.stateReason})`;
  return `closed${when}${why}`;
}

/** The `repo` document as the table the agent reads. */
export function renderRepo(doc: RepoDocument): string {
  const lines = [`repository: ${doc.root}`, ""];
  const skipped =
    doc.patchGaps === 0
      ? ""
      : ` (${doc.patchGaps} dependency ${doc.patchGaps === 1 ? "pin" : "pins"} with a patch gap left out)`;
  lines.push(`pins${skipped}`);
  if (doc.pins.length === 0) {
    lines.push("none");
  } else {
    const rows = doc.pins.map((report) => [
      report.pin.kind,
      report.pin.upstream,
      versionCell(report, report.pin.pinned),
      versionCell(report, report.latest),
      report.gap,
      report.pin.where,
      report.notes ?? "",
    ]);
    lines.push(table(["kind", "upstream", "pinned", "latest", "gap", "where", "notes"], rows));
  }

  lines.push("", `comments naming an upstream item (${doc.scanned} files scanned)`);
  if (doc.comments.length === 0) {
    lines.push("none");
  } else {
    const rows = doc.comments.map((comment) => [
      comment.repo,
      `#${comment.number}`,
      stateCell(comment),
      comment.where,
    ]);
    lines.push(table(["upstream", "item", "state", "where"], rows));
  }

  if (doc.blind.length > 0) lines.push("", "blind:", ...doc.blind.map((why) => `  ${why}`));
  return lines.join("\n");
}
