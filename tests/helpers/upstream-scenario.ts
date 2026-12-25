// The harness the upstream suites share: the stub gh's planned calls, the six specimen shapes, the
// window plans, and the run through the real entry point. Each suite calls upstreamHarness() at its
// top level: bun:test binds hooks to the registering file, and the temp dirs' afterAll is one.
//
// What would drift silently: the conversation the `upstream` command holds with gh (which search, which
// view, which compare, in which order), the close reason and ship state it derives from the replies,
// the control behind an empty window, and the watermark contract. Every case runs the real entry
// point against a stub gh whose plan is the whole conversation, but the thousand-row cap cases,
// which answer the same plan in process, since the stub would spawn gh a thousand times. Replies
// are hand-written in the shapes gh documents, for invented repositories and an invented account;
// the six specimen shapes (shipped, backported, pre-release only, superseded, closed by a merged
// pull request, not planned) are hand-written.

import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../scripts/lib.mts";
import type { Gh } from "../../skills/upstream-sweep/scripts/sweep/gh.mts";
import { fakeGh, type PlannedCall } from "./fake-gh";
import { type TempDirs, tempDirs } from "./temp-dirs";

const SCRIPT = join(ROOT, "skills", "upstream-sweep", "scripts", "upstream-sweep.mts");
export const SINCE = "2026-12-01T00:00:00Z";
const SEARCH_FIELDS = "repository,number,title,url,closedAt";
export const VIEW_FIELDS = "state,mergedAt,mergeCommit,baseRefName";
export const RELEASE_FIELDS = "tagName,publishedAt,isPrerelease,isDraft";
export const NOT_FOUND = { status: 1, stderr: "gh: Not Found (HTTP 404)\n" };

export const LOGIN: PlannedCall = {
  args: ["api", "user", "--jq", ".login"],
  stdout: "example-user\n",
};
export const ISSUE_FIELDS = "state,stateReason,closedByPullRequestsReferences";
export const FORK_LIST_ARGS = [
  "repo",
  "list",
  "example-user",
  "--fork",
  "--limit",
  "1000",
  "--json",
  "nameWithOwner,isArchived",
];
export const NO_FORKS: PlannedCall = { args: FORK_LIST_ARGS, stdout: "[]" };

export const WIDGETS = "octo-org/widgets";
export const GADGETS = "octo-org/gadgets";
export const LAMPS = "octo-org/lamps";
export const TOOLS = "octo-org/tools";
export const SHA12 = "a".repeat(40);
export const FORK_LIST: PlannedCall = {
  args: FORK_LIST_ARGS,
  stdout: JSON.stringify([{ nameWithOwner: "example-user/widgets", isArchived: false }]),
};

export const SHA7 = "b".repeat(40);
export const SHA3 = "c".repeat(40);
export const SHA21 = "d".repeat(40);

export interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: string[][];
}

/** One suite's share of the harness: its temp dirs, and the run and the trace tree that write under them. */
export interface Harness {
  /** The suite's temp dirs, removed when the suite ends. */
  readonly temps: TempDirs;

  /** One run of the real entry point against a stub gh that answers `plan`. */
  run(args: string[], plan: PlannedCall[], env?: Record<string, string>): Run;

  /** A local tree holding one workaround line that names widgets#12. */
  dotfiles(): string;
}

/** The saved start as mark shows it: in the process's zone, which the tests fix at UTC. */
export const SINCE_SHOWN = "2026-12-01T00:00:00+00:00";

/** The command forms, as every usage block prints them; upstream's breaks before its last flags. */
export const FORMS = {
  upstream: [
    "upstream-sweep.mts upstream [--since <iso>] [--until <iso>] [--trace <dir>]...",
    "                            [--pre-release] [--json]",
  ].join("\n"),
  repo: "upstream-sweep.mts repo [--root <dir>] [--pre-release] [--json]",
  mark: "upstream-sweep.mts mark <iso> [--waiting <owner/repo#N>]...",
};

/** The run's start in the mark command, in the process's zone, which the tests fix at UTC. */
export const START = /mark \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00 /;

/** The closing block's next step, with the start masked. */
export const MARK_NEXT =
  "next: once accepted, upstream-sweep.mts mark <start> [--waiting <key>]...";

/** A form as a usage block prints it: every line of it two columns in. */
export function formLines(form: string): string[] {
  return form.split("\n").map((line) => `  ${line}`);
}

export function expectConversation(result: Run, plan: PlannedCall[]): void {
  expect(result.calls).toEqual(plan.map((call) => [...call.args]));
}

/** The stub's plan answered in process, for a conversation of a thousand calls the stub would spawn one by one. */
export function plannedGh(plan: readonly PlannedCall[]): { gh: Gh; calls: string[][] } {
  const used = new Set<number>();
  const calls: string[][] = [];
  const gh: Gh = (args) => {
    calls.push([...args]);
    const index = plan.findIndex(
      (call, i) =>
        !used.has(i) &&
        call.args.length === args.length &&
        call.args.every((v, j) => v === args[j]),
    );
    if (index === -1) throw new Error(`unplanned call: gh ${args.join(" ")}`);
    used.add(index);

    const call = plan[index] as PlannedCall;
    return {
      status: call.status ?? 0,
      stdout: call.stdout ?? "",
      stderr: call.stderr ?? "",
      http: undefined,
    };
  };
  return { gh, calls };
}

export function search(
  kind: "prs" | "issues",
  since: string | null,
  limit: number,
  rows: unknown[],
  until: string | null = null,
): PlannedCall {
  const args = [
    "search",
    kind,
    "--author=@me",
    "--state=closed",
    "--limit",
    String(limit),
    "--json",
    SEARCH_FIELDS,
  ];
  if (since !== null) {
    args.push(until === null ? `--closed=>=${since}` : `--closed=${since}..${until}`);
  }
  args.push("--", "-user:example-user");
  return { args, stdout: JSON.stringify(rows) };
}

export function itemRow(
  repo: string,
  number: number,
  title: string,
  closedAt: string,
  kind: "pr" | "issue",
) {
  const url = `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`;
  return { repository: { nameWithOwner: repo }, number, title, url, closedAt };
}

export function prView(url: string, reply: unknown): PlannedCall {
  return { args: ["pr", "view", url, "--json", VIEW_FIELDS], stdout: JSON.stringify(reply) };
}

export function merged(mergedAt: string, oid: string, baseRefName: string) {
  return { state: "MERGED", mergedAt, mergeCommit: { oid }, baseRefName };
}

export interface ReleaseRow {
  readonly tag: string;
  readonly at: string;
  readonly pre?: boolean;
}

function releaseRows(rows: readonly ReleaseRow[]): string {
  return JSON.stringify(
    rows.map((row) => ({
      tagName: row.tag,
      publishedAt: row.at,
      isPrerelease: row.pre === true,
      isDraft: false,
    })),
  );
}

/** The stable release list, which gh serves with `--exclude-pre-releases`: the rows not marked pre. */
export function releases(repo: string, rows: readonly ReleaseRow[]): PlannedCall {
  const args = [
    "release",
    "list",
    "--repo",
    repo,
    "--exclude-pre-releases",
    "--exclude-drafts",
    "--limit",
    "30",
  ];
  return {
    args: [...args, "--json", RELEASE_FIELDS],
    stdout: releaseRows(rows.filter((row) => row.pre !== true)),
  };
}

/** The whole release list, read only once no stable release answered. */
export function preReleases(repo: string, rows: readonly ReleaseRow[]): PlannedCall {
  return {
    args: [
      "release",
      "list",
      "--repo",
      repo,
      "--exclude-drafts",
      "--limit",
      "30",
      "--json",
      RELEASE_FIELDS,
    ],
    stdout: releaseRows(rows),
  };
}

export function compare(repo: string, base: string, head: string, status: string): PlannedCall {
  return {
    args: ["api", `repos/${repo}/compare/${base}...${head}`, "--jq", ".status"],
    stdout: `${status}\n`,
  };
}

export function codeSearch(repo: string, number: number, reply: Partial<PlannedCall>): PlannedCall {
  const args = [
    "search",
    "code",
    `"${repo}#${number}"`,
    "--owner",
    "example-user",
    "--limit",
    "20",
    "--json",
    "repository,path",
  ];
  return { args, ...reply };
}

/** A window that reads nothing, then the control search that finds one old item, so the empty window is evidence. */
export function emptyWindow(): PlannedCall[] {
  return [
    LOGIN,
    search("prs", SINCE, 1000, []),
    search("issues", SINCE, 1000, []),
    search("prs", null, 1, [itemRow(WIDGETS, 1, "old", "2025-01-01T00:00:00Z", "pr")]),
  ];
}

/** One item in a window bounded by --until, open again so nothing else is read; the search's closed range has both ends. */
export function bounded(since: string, until: string): PlannedCall[] {
  const row = itemRow(WIDGETS, 12, "a fix", "2026-12-10T09:00:00Z", "pr");
  return [
    LOGIN,
    search("prs", since, 1000, [row], until),
    search("issues", since, 1000, [], until),
    prView(row.url, { state: "OPEN" }),
    NO_FORKS,
  ];
}

/** The six specimens as one window: shipped, backported, pre-release only, superseded, closed by a merged pull request, and not planned. */
export function specimens(): PlannedCall[] {
  return [
    LOGIN,
    search("prs", SINCE, 1000, [
      itemRow(TOOLS, 9, "avoid the stale port", "2026-12-10T20:18:12Z", "pr"),
      itemRow(WIDGETS, 12, "draw the provider row once", "2026-12-20T10:00:00Z", "pr"),
      itemRow(LAMPS, 3, "retry the pairing", "2026-12-16T08:00:00Z", "pr"),
      itemRow(GADGETS, 7, "keep the queue order", "2026-12-18T09:00:00Z", "pr"),
    ]),
    search("issues", SINCE, 1000, [
      itemRow(TOOLS, 30, "telemetry on by default", "2026-12-05T01:00:00Z", "issue"),
      itemRow(WIDGETS, 20, "provider row drawn twice", "2026-12-19T11:00:00Z", "issue"),
    ]),
    // widgets#12: merged, and v2.0.0 contains the merge
    prView(`https://github.com/${WIDGETS}/pull/12`, merged("2026-12-20T10:00:00Z", SHA12, "main")),
    releases(WIDGETS, [
      { tag: "v1.9.0", at: "2026-12-01T00:00:00Z" },
      { tag: "v2.0.0", at: "2026-12-22T15:00:00Z" },
    ]),
    compare(WIDGETS, SHA12, "v2.0.0", "ahead"),
    codeSearch(WIDGETS, 12, {
      stdout: JSON.stringify([
        { repository: { nameWithOwner: "example-user/dotfiles" }, path: "scripts/setup.sh" },
      ]),
    }),
    // gadgets#7: merged into dev, the stable tag diverged, its notes name the PR
    prView(`https://github.com/${GADGETS}/pull/7`, merged("2026-12-18T09:00:00Z", SHA7, "dev")),
    releases(GADGETS, [{ tag: "1.4.2", at: "2026-12-21T12:00:00Z" }]),
    compare(GADGETS, SHA7, "1.4.2", "diverged"),
    {
      args: ["release", "view", "1.4.2", "--repo", GADGETS, "--json", "body"],
      stdout: JSON.stringify({ body: "Backports #7 from dev." }),
    },
    codeSearch(GADGETS, 7, { stdout: "[]" }),
    // lamps#3: merged, only a pre-release contains it
    prView(`https://github.com/${LAMPS}/pull/3`, merged("2026-12-16T08:00:00Z", SHA3, "main")),
    releases(LAMPS, [{ tag: "v4.0.0", at: "2026-12-01T00:00:00Z" }]),
    preReleases(LAMPS, [
      { tag: "v4.0.0", at: "2026-12-01T00:00:00Z" },
      { tag: "v4.0.1-beta2", at: "2026-12-17T00:00:00Z", pre: true },
    ]),
    compare(LAMPS, SHA3, "v4.0.1-beta2", "ahead"),
    codeSearch(LAMPS, 3, { stdout: "[]" }),
    // tools#9: closed unmerged by a maintainer, superseded by #10; code search throttles here
    prView(`https://github.com/${TOOLS}/pull/9`, {
      state: "CLOSED",
      mergedAt: null,
      mergeCommit: null,
      baseRefName: "main",
    }),
    {
      args: ["api", `repos/${TOOLS}/issues/9/timeline?per_page=100`],
      stdout: JSON.stringify([
        {
          event: "cross-referenced",
          source: {
            type: "issue",
            issue: { html_url: `https://github.com/${TOOLS}/pull/10`, pull_request: {} },
          },
        },
        {
          event: "cross-referenced",
          source: { type: "issue", issue: { html_url: `https://github.com/${TOOLS}/issues/11` } },
        },
        { event: "closed", actor: { login: "octo-maintainer" } },
      ]),
    },
    codeSearch(TOOLS, 9, {
      status: 1,
      stderr: "gh: API rate limit exceeded for code search (HTTP 403)\n",
    }),
    // widgets#20: completed by #21, which v2.0.0 contains
    {
      args: [
        "issue",
        "view",
        `https://github.com/${WIDGETS}/issues/20`,
        "--json",
        "state,stateReason,closedByPullRequestsReferences",
      ],
      stdout: JSON.stringify({
        state: "CLOSED",
        stateReason: "COMPLETED",
        closedByPullRequestsReferences: [
          {
            url: `https://github.com/${WIDGETS}/pull/21`,
            number: 21,
            repository: { name: "widgets", owner: { login: "octo-org" } },
          },
        ],
      }),
    },
    prView(`https://github.com/${WIDGETS}/pull/21`, merged("2026-12-19T11:00:00Z", SHA21, "main")),
    // the widgets release list was read for #12 and is not read again
    compare(WIDGETS, SHA21, "v2.0.0", "ahead"),
    // tools#30: not planned
    {
      args: [
        "issue",
        "view",
        `https://github.com/${TOOLS}/issues/30`,
        "--json",
        "state,stateReason,closedByPullRequestsReferences",
      ],
      stdout: JSON.stringify({
        state: "CLOSED",
        stateReason: "NOT_PLANNED",
        closedByPullRequestsReferences: [],
      }),
    },
    { args: ["api", `repos/${TOOLS}/issues/30/timeline?per_page=100`], stdout: "[]" },
    // the forks: one, with a branch at 0 against main, one at 0 against the default after a 404, one ahead of its namesake
    FORK_LIST,
    {
      args: ["api", "repos/example-user/widgets"],
      stdout: JSON.stringify({
        default_branch: "main",
        parent: { full_name: WIDGETS, default_branch: "main" },
      }),
    },
    {
      args: ["api", "repos/example-user/widgets/branches?per_page=100", "--jq", ".[].name"],
      stdout: "main\nfix-12\ntopic\n",
    },
    {
      args: ["api", `repos/${WIDGETS}/commits?per_page=2&sha=main`, "--jq", ".[].sha"],
      stdout: "newer\nolder\n",
    },
    {
      args: ["api", `repos/${WIDGETS}/compare/older...newer`],
      stdout: JSON.stringify({ ahead_by: 1 }),
    },
    {
      args: ["api", `repos/${WIDGETS}/compare/main...example-user:main`],
      stdout: JSON.stringify({ ahead_by: 0 }),
    },
    { args: ["api", `repos/${WIDGETS}/compare/fix-12...example-user:fix-12`], ...NOT_FOUND },
    {
      args: ["api", `repos/${WIDGETS}/compare/main...example-user:fix-12`],
      stdout: JSON.stringify({ ahead_by: 0 }),
    },
    {
      args: ["api", `repos/${WIDGETS}/compare/topic...example-user:topic`],
      stdout: JSON.stringify({ ahead_by: 2 }),
    },
  ];
}

/** A window holding one merged pull request, `repo`#`number`, merged into `base` at `sha`. */
export function mergedPr(repo: string, number: number, base: string, sha: string): PlannedCall[] {
  return [
    LOGIN,
    search("prs", SINCE, 1000, [itemRow(repo, number, "a fix", "2026-12-18T09:00:00Z", "pr")]),
    search("issues", SINCE, 1000, []),
    prView(`https://github.com/${repo}/pull/${number}`, merged("2026-12-18T09:00:00Z", sha, base)),
  ];
}

/** One suite's harness: temp dirs whose afterAll binds to the calling file, and the run and the trace tree over them. */
export function upstreamHarness(): Harness {
  const temps = tempDirs();

  function run(args: string[], plan: PlannedCall[], env: Record<string, string> = {}): Run {
    const gh = fakeGh(temps.dir("upstream-sweep-"), plan);
    const proc = spawnSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        ...gh.env,
        TZ: "UTC",
        XDG_STATE_HOME: temps.dir("upstream-sweep-state-"),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr, calls: gh.calls() };
  }

  /** A local tree holding one workaround line that names widgets#12. */
  function dotfiles(): string {
    const root = join(temps.dir("upstream-sweep-trace-"), "dotfiles");
    mkdirSync(root);
    writeFileSync(
      join(root, "steps.sh"),
      "rm -f rows.cache  # octo-org/widgets#12 drew the row twice\n",
    );
    return root;
  }

  return { temps, run, dotfiles };
}
