import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import type { Gh } from "../../../skills/upstream-sweep/scripts/sweep/gh.mts";
import { renderUpstream } from "../../../skills/upstream-sweep/scripts/sweep/lines.mts";
import { sweepUpstream } from "../../../skills/upstream-sweep/scripts/sweep/upstream.mts";
import { fakeGh, type PlannedCall } from "../../helpers/fake-gh";
import { tempDirs } from "../../helpers/temp-dirs";

// What would drift silently: the conversation the `upstream` command holds with gh (which search, which
// view, which compare, in which order), the close reason and ship state it derives from the replies,
// the control behind an empty window, and the watermark contract. Every case runs the real entry
// point against a stub gh whose plan is the whole conversation, but the thousand-row cap cases,
// which answer the same plan in process, since the stub would spawn gh a thousand times. Replies
// are hand-written in the shapes gh documents, for invented repositories and an invented account;
// the six specimen shapes (shipped, backported, pre-release only, superseded, closed by a merged
// pull request, not planned) are hand-written.

const SCRIPT = join(ROOT, "skills", "upstream-sweep", "scripts", "upstream-sweep.mts");
const SINCE = "2026-12-01T00:00:00Z";
const SEARCH_FIELDS = "repository,number,title,url,closedAt";
const VIEW_FIELDS = "state,mergedAt,mergeCommit,baseRefName";
const RELEASE_FIELDS = "tagName,publishedAt,isPrerelease,isDraft";
const NOT_FOUND = { status: 1, stderr: "gh: Not Found (HTTP 404)\n" };

const temps = tempDirs();

const LOGIN: PlannedCall = { args: ["api", "user", "--jq", ".login"], stdout: "example-user\n" };
const ISSUE_FIELDS = "state,stateReason,closedByPullRequestsReferences";
const FORK_LIST_ARGS = [
  "repo",
  "list",
  "example-user",
  "--fork",
  "--limit",
  "1000",
  "--json",
  "nameWithOwner,isArchived",
];
const NO_FORKS: PlannedCall = { args: FORK_LIST_ARGS, stdout: "[]" };

const WIDGETS = "octo-org/widgets";
const GADGETS = "octo-org/gadgets";
const LAMPS = "octo-org/lamps";
const TOOLS = "octo-org/tools";
const SHA12 = "a".repeat(40);
const FORK_LIST: PlannedCall = {
  args: FORK_LIST_ARGS,
  stdout: JSON.stringify([{ nameWithOwner: "example-user/widgets", isArchived: false }]),
};

const SHA7 = "b".repeat(40);
const SHA3 = "c".repeat(40);
const SHA21 = "d".repeat(40);

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: string[][];
}

/** The saved start as mark shows it: in the process's zone, which the tests fix at UTC. */
const SINCE_SHOWN = "2026-12-01T00:00:00+00:00";

/** The command forms, as every usage block prints them; upstream's breaks before its last flags. */
const FORMS = {
  upstream: [
    "upstream-sweep.mts upstream [--since <iso>] [--until <iso>] [--trace <dir>]...",
    "                            [--pre-release] [--json]",
  ].join("\n"),
  repo: "upstream-sweep.mts repo [--root <dir>] [--pre-release] [--json]",
  mark: "upstream-sweep.mts mark <iso> [--waiting <owner/repo#N>]...",
};

/** The run's start in the mark command, in the process's zone, which the tests fix at UTC. */
const START = /mark \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00 /;

/** The closing block's next step, with the start masked. */
const MARK_NEXT = "next: once accepted, upstream-sweep.mts mark <start> [--waiting <key>]...";

/** A form as a usage block prints it: every line of it two columns in. */
function formLines(form: string): string[] {
  return form.split("\n").map((line) => `  ${line}`);
}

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

function expectConversation(result: Run, plan: PlannedCall[]): void {
  expect(result.calls).toEqual(plan.map((call) => [...call.args]));
}

/** The stub's plan answered in process, for a conversation of a thousand calls the stub would spawn one by one. */
function plannedGh(plan: readonly PlannedCall[]): { gh: Gh; calls: string[][] } {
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

function search(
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

function itemRow(
  repo: string,
  number: number,
  title: string,
  closedAt: string,
  kind: "pr" | "issue",
) {
  const url = `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`;
  return { repository: { nameWithOwner: repo }, number, title, url, closedAt };
}

function prView(url: string, reply: unknown): PlannedCall {
  return { args: ["pr", "view", url, "--json", VIEW_FIELDS], stdout: JSON.stringify(reply) };
}

function merged(mergedAt: string, oid: string, baseRefName: string) {
  return { state: "MERGED", mergedAt, mergeCommit: { oid }, baseRefName };
}

interface ReleaseRow {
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
function releases(repo: string, rows: readonly ReleaseRow[]): PlannedCall {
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
function preReleases(repo: string, rows: readonly ReleaseRow[]): PlannedCall {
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

function compare(repo: string, base: string, head: string, status: string): PlannedCall {
  return {
    args: ["api", `repos/${repo}/compare/${base}...${head}`, "--jq", ".status"],
    stdout: `${status}\n`,
  };
}

function codeSearch(repo: string, number: number, reply: Partial<PlannedCall>): PlannedCall {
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
function emptyWindow(): PlannedCall[] {
  return [
    LOGIN,
    search("prs", SINCE, 1000, []),
    search("issues", SINCE, 1000, []),
    search("prs", null, 1, [itemRow(WIDGETS, 1, "old", "2025-01-01T00:00:00Z", "pr")]),
  ];
}

/** One item in a window bounded by --until, open again so nothing else is read; the search's closed range has both ends. */
function bounded(since: string, until: string): PlannedCall[] {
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
function specimens(): PlannedCall[] {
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

describe("the upstream command over a window with the six specimens", () => {
  test("reads each close reason, each ship state, the traces, and the forks", () => {
    const plan = specimens();
    const trace = dotfiles();
    const result = run(["upstream", "--since", SINCE, "--trace", trace], plan);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(START);
    expect(result.stdout.replace(START, "mark <start> ")).toBe(
      [
        "window:  closed since 2026-12-01 00:00",
        "control: the window itself read 6 items",
        "",
        `${WIDGETS}#12: draw the provider row once`,
        "  pull request closed 2026-12-20 10:00, merged into main",
        "  ships in v2.0.0, published 2026-12-22 15:00, which contains it",
        "  code search: 1 file of ours names it",
        "    example-user/dotfiles: scripts/setup.sh",
        "  local trace: 1 line names it",
        "    dotfiles/steps.sh:1: rm -f rows.cache  # octo-org/widgets#12 drew the row twice",
        "",
        `${GADGETS}#7: keep the queue order`,
        "  pull request closed 2026-12-18 09:00, merged into dev",
        "  ships in 1.4.2, published 2026-12-21 12:00, whose notes name it",
        "  code search: no file of ours names it",
        "  local trace: no line names it",
        "",
        `${LAMPS}#3: retry the pairing`,
        "  pull request closed 2026-12-16 08:00, merged into main",
        "  ships in a pre-release alone, v4.0.1-beta2, published 2026-12-17 00:00, which contains it",
        "  code search: no file of ours names it",
        "  local trace: no line names it",
        "",
        `${TOOLS}#9: avoid the stale port`,
        "  pull request closed 2026-12-10 20:18 by octo-maintainer, not merged",
        `  cited by https://github.com/${TOOLS}/pull/10`,
        `  cited by https://github.com/${TOOLS}/issues/11`,
        "  code search: not answered",
        "  local trace: no line names it",
        "",
        `${WIDGETS}#20: provider row drawn twice`,
        "  issue closed 2026-12-19 11:00, completed",
        "  closing pull request #21: merged into main",
        "  ships in v2.0.0, published 2026-12-22 15:00, which contains it",
        "  code search: not answered",
        "  local trace: no line names it",
        "",
        `${TOOLS}#30: telemetry on by default`,
        "  issue closed 2026-12-05 01:00, not planned",
        "  code search: not answered",
        "  local trace: no line names it",
        "",
        "forks: 1",
        `example-user/widgets: fork of ${WIDGETS}, 3 branches read`,
        "  control: passed",
        "  at 0 ahead: fix-12",
        "  main is the default branch at 0 ahead and stays",
        "  ahead: topic",
        "",
        "ok: 6 items and 1 fork read, 1 blind line",
        `  ${TOOLS}#9: code search throttled here, so later items were not searched`,
        MARK_NEXT,
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("--json carries the same reading as a document", () => {
    const plan = specimens();
    const result = run(["upstream", "--since", SINCE, "--json"], plan);
    expect(result.status).toBe(0);
    const document = JSON.parse(result.stdout);
    expect(typeof document.start).toBe("string");
    document.start = "<start>";
    const item = (
      repo: string,
      number: number,
      kind: "pr" | "issue",
      title: string,
      closedAt: string,
    ) => ({
      kind,
      repo,
      number,
      title,
      url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
      closedAt,
      carried: false,
    });
    const v2 = {
      kind: "released",
      tag: "v2.0.0",
      publishedAt: "2026-12-22T15:00:00Z",
      how: "contains",
    };
    expect(document).toEqual({
      since: SINCE,
      until: null,
      trace: [],
      preRelease: false,
      start: "<start>",
      cut: false,
      control: "the window itself read 6 items",
      items: [
        {
          item: item(WIDGETS, 12, "pr", "draw the provider row once", "2026-12-20T10:00:00Z"),
          reason: {
            kind: "merged",
            merge: { mergedAt: "2026-12-20T10:00:00Z", sha: SHA12, base: "main" },
          },
          ship: v2,
          code: [{ repo: "example-user/dotfiles", path: "scripts/setup.sh" }],
          local: null,
        },
        {
          item: item(GADGETS, 7, "pr", "keep the queue order", "2026-12-18T09:00:00Z"),
          reason: {
            kind: "merged",
            merge: { mergedAt: "2026-12-18T09:00:00Z", sha: SHA7, base: "dev" },
          },
          ship: {
            kind: "released",
            tag: "1.4.2",
            publishedAt: "2026-12-21T12:00:00Z",
            how: "notes",
          },
          code: [],
          local: null,
        },
        {
          item: item(LAMPS, 3, "pr", "retry the pairing", "2026-12-16T08:00:00Z"),
          reason: {
            kind: "merged",
            merge: { mergedAt: "2026-12-16T08:00:00Z", sha: SHA3, base: "main" },
          },
          ship: {
            kind: "pre-release only",
            tag: "v4.0.1-beta2",
            publishedAt: "2026-12-17T00:00:00Z",
            how: "contains",
          },
          code: [],
          local: null,
        },
        {
          item: item(TOOLS, 9, "pr", "avoid the stale port", "2026-12-10T20:18:12Z"),
          reason: {
            kind: "closed",
            by: "octo-maintainer",
            references: [
              `https://github.com/${TOOLS}/pull/10`,
              `https://github.com/${TOOLS}/issues/11`,
            ],
          },
          ship: null,
          code: null,
          local: null,
        },
        {
          item: item(WIDGETS, 20, "issue", "provider row drawn twice", "2026-12-19T11:00:00Z"),
          reason: {
            kind: "completed",
            closingPrs: [
              {
                repo: WIDGETS,
                number: 21,
                url: `https://github.com/${WIDGETS}/pull/21`,
                state: {
                  kind: "merged",
                  merge: { mergedAt: "2026-12-19T11:00:00Z", sha: SHA21, base: "main" },
                },
              },
            ],
          },
          ship: v2,
          code: null,
          local: null,
        },
        {
          item: item(TOOLS, 30, "issue", "telemetry on by default", "2026-12-05T01:00:00Z"),
          reason: { kind: "not planned", references: [] },
          ship: null,
          code: null,
          local: null,
        },
      ],
      forks: [
        {
          fork: "example-user/widgets",
          upstream: WIDGETS,
          upstreamDefault: "main",
          forkDefault: "main",
          control: "passed",
          branchesRead: "all",
          branches: [
            { name: "main", aheadBy: 0, note: "against main" },
            { name: "fix-12", aheadBy: 0, note: "against main" },
            { name: "topic", aheadBy: 2, note: "against topic" },
          ],
        },
      ],
      blind: [`${TOOLS}#9: code search throttled here, so later items were not searched`],
    });
    expectConversation(result, plan);
  });
});

describe("an empty window", () => {
  const empty = [LOGIN, search("prs", SINCE, 1000, []), search("issues", SINCE, 1000, [])];
  const noForks = NO_FORKS;

  test("is evidence once the same search with no date finds something", () => {
    const plan = [
      ...empty,
      search("prs", null, 1, [itemRow(WIDGETS, 1, "old", "2025-01-01T00:00:00Z", "pr")]),
      noForks,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout.replace(START, "mark <start> ")).toBe(
      [
        "window:  closed since 2026-12-01 00:00",
        "control: the same search with no date found 1 item, so the empty window is evidence",
        "",
        "nothing of ours closed upstream in the window",
        "",
        "forks: none",
        "",
        "ok: 0 items and 0 forks read",
        MARK_NEXT,
        "",
      ].join("\n"),
    );
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("is blind when the control search finds nothing either, exit 3", () => {
    const plan = [...empty, search("prs", null, 1, []), search("issues", null, 1, [])];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.stderr).toBe(
      [
        "refused: the window read nothing, and the same search with no date read nothing either",
        "  either the account has no closed pull request or issue in a repository it does not own",
        "  or the search is blind",
        "next: run gh search prs --author=@me --state=closed -- -user:<login> by hand",
        "",
      ].join("\n"),
    );
    expect(result.stdout).toBe("");
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });
});

describe("the watermark", () => {
  test("is asked for on the first run, saved by mark, and read by the next run", () => {
    const state = temps.dir("upstream-sweep-state-");
    const first = run(["upstream"], [], { XDG_STATE_HOME: state });
    expect(first.status).toBe(2);
    expect(first.stderr).toBe(
      [
        `usage: no watermark saved at ${join(state, "upstream-sweep", "watermark.json")}`,
        ...formLines(FORMS.upstream),
        "next: give --since <iso> for this run, then mark the time its mark line names",
        "",
      ].join("\n"),
    );
    expect(first.calls).toEqual([]);

    const marked = run(["mark", SINCE], [], { XDG_STATE_HOME: state });
    expect(marked).toMatchObject({ status: 0, stderr: "" });
    expect(marked.stdout).toBe(
      `ok: watermark saved at ${join(state, "upstream-sweep", "watermark.json")}\n  since ${SINCE_SHOWN}\n`,
    );
    expect(readFileSync(join(state, "upstream-sweep", "watermark.json"), "utf8")).toBe(
      `{"since":"${SINCE}","waiting":[]}\n`,
    );

    const plan = [...emptyWindow(), NO_FORKS];
    const next = run(["upstream"], plan, { XDG_STATE_HOME: state });
    expect(next.status).toBe(0);
    expect(next.stdout).toContain("window:  closed since 2026-12-01 00:00");
    expectConversation(next, plan);

    // --until is checked against the saved start, and a window from the watermark ends at it
    const early = run(["upstream", "--until", "2026-11-30T00:00:00Z"], [], {
      XDG_STATE_HOME: state,
    });
    expect(early).toMatchObject({ status: 2, stdout: "", calls: [] });
    expect(early.stderr).toStartWith(
      `usage: --until 2026-11-30T00:00:00Z is not after the window's start\n  the window starts at ${SINCE}\n`,
    );
    const half = bounded(SINCE, "2026-12-15T00:00:00Z");
    const ended = run(["upstream", "--until", "2026-12-15T00:00:00Z"], half, {
      XDG_STATE_HOME: state,
    });
    expect(ended.status).toBe(0);
    expect(ended.stdout).toStartWith(
      "window:  closed since 2026-12-01 00:00 until 2026-12-15 00:00",
    );
    expectConversation(ended, half);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a watermark file the system refuses to read is a broken block with the system's words, exit 3",
    () => {
      const state = temps.dir("upstream-sweep-state-");
      mkdirSync(join(state, "upstream-sweep"));
      const file = join(state, "upstream-sweep", "watermark.json");
      writeFileSync(file, `{"since":"${SINCE}","waiting":[]}\n`);
      chmodSync(file, 0o000);
      let result: Run;
      try {
        result = run(["upstream", "--since", SINCE], [], { XDG_STATE_HOME: state });
      } finally {
        chmodSync(file, 0o644);
      }
      expect(result).toMatchObject({ status: 3, stdout: "" });
      // the system's words name the file by its full path, which the wrap may carry onto a second line
      expect(result.stderr).toStartWith(
        `broken: the watermark at ${file} could not be read\n  EACCES: permission denied, open`,
      );
      expect(result.stderr).toEndWith(
        `'${file}'\nnext: fix what the error names, then run again\n`,
      );
      expect(result.calls).toEqual([]);
    },
  );

  test("a watermark file of another shape is a usage error, never a silent default", () => {
    const state = temps.dir("upstream-sweep-state-");
    mkdirSync(join(state, "upstream-sweep"));
    writeFileSync(join(state, "upstream-sweep", "watermark.json"), '{"since": 5}\n');
    const shaped = temps.dir("upstream-sweep-state-");
    mkdirSync(join(shaped, "upstream-sweep"));
    writeFileSync(
      join(shaped, "upstream-sweep", "watermark.json"),
      '{"since": "Dec 1 2026", "waiting": []}\n',
    );
    const edited = run(["upstream"], [], { XDG_STATE_HOME: shaped });
    expect(edited.status).toBe(2);
    expect(edited.stderr).toContain('\n  got {"since": "Dec 1 2026", "waiting": []}\n');
    const result = run(["upstream"], [], { XDG_STATE_HOME: state });
    expect(result.status).toBe(2);
    const file = join(state, "upstream-sweep", "watermark.json");
    expect(result.stderr).toBe(
      [
        `usage: the watermark at ${file} is not the shape mark writes`,
        '  expected {"since": "<iso date>", "waiting": ["owner/repo#12", ...]}',
        '  got {"since": 5}',
        ...formLines(FORMS.upstream),
        "next: rewrite it with upstream-sweep.mts mark <iso>, or delete it",
        "",
      ].join("\n"),
    );
    // a pretty-printed file is shown line by line under got, each line indented under it
    const pretty = temps.dir("upstream-sweep-state-");
    mkdirSync(join(pretty, "upstream-sweep"));
    writeFileSync(join(pretty, "upstream-sweep", "watermark.json"), '{\n  "since": 5\n}\n');
    const shown = run(["upstream"], [], { XDG_STATE_HOME: pretty });
    expect(shown.status).toBe(2);
    expect(shown.stderr).toBe(
      [
        `usage: the watermark at ${join(pretty, "upstream-sweep", "watermark.json")} is not the shape mark writes`,
        '  expected {"since": "<iso date>", "waiting": ["owner/repo#12", ...]}',
        "  got {",
        '    "since": 5',
        "  }",
        ...formLines(FORMS.upstream),
        "next: rewrite it with upstream-sweep.mts mark <iso>, or delete it",
        "",
      ].join("\n"),
    );
  });
});

/** The fork's own record: its default branch and its parent's. */
function forkRecord(forkDefault: string): PlannedCall {
  return {
    args: ["api", "repos/example-user/widgets"],
    stdout: JSON.stringify({
      default_branch: forkDefault,
      parent: { full_name: WIDGETS, default_branch: "main" },
    }),
  };
}

function forkBranches(names: string[]): PlannedCall {
  return {
    args: ["api", "repos/example-user/widgets/branches?per_page=100", "--jq", ".[].name"],
    stdout: `${names.join("\n")}\n`,
  };
}

/** The control for the widgets upstream: its last two default commits, compared. */
function forkControl(aheadBy: number): PlannedCall[] {
  return [
    {
      args: ["api", `repos/${WIDGETS}/commits?per_page=2&sha=main`, "--jq", ".[].sha"],
      stdout: "newer\nolder\n",
    },
    { args: ["api", `repos/${WIDGETS}/compare/older...newer`], stdout: `{"ahead_by":${aheadBy}}` },
  ];
}

function forkCompare(base: string, branch: string, reply: Partial<PlannedCall>): PlannedCall {
  return { args: ["api", `repos/${WIDGETS}/compare/${base}...example-user:${branch}`], ...reply };
}

describe("the forks", () => {
  test("a control compare that does not read ahead fails every branch, so no zero is listed", () => {
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      forkRecord("main"),
      forkBranches(["main", "fix-12"]),
      ...forkControl(0),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "forks: 1",
        `example-user/widgets: fork of ${WIDGETS}, 2 branches read`,
        "  control: failed, the control compare read 0 ahead, so zeros are not evidence",
        "",
        "ok: 0 items and 1 fork read, 1 blind line",
        "  example-user/widgets: control failed, the control compare read 0 ahead, so zeros are not evidence",
        "next:",
      ].join("\n"),
    );
    expect(result.stdout).not.toContain("  at 0 ahead:");
    expectConversation(result, plan);
    // the document carries every branch as unread, the control's failure as each one's note
    const asJson = run(["upstream", "--since", SINCE, "--json"], plan);
    expect(JSON.parse(asJson.stdout).forks[0].branches).toEqual([
      { name: "main", aheadBy: null, note: "control failed" },
      { name: "fix-12", aheadBy: null, note: "control failed" },
    ]);
  });

  test("a fork list that cannot be read is unread, never an empty list", () => {
    const plan = [
      ...emptyWindow(),
      { args: FORK_LIST_ARGS, status: 1, stderr: "gh: Internal Server Error (HTTP 500)\n" },
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "forks: unread, the fork list could not be read",
        "",
        "ok: 0 items read, 1 blind line",
        "  the fork list could not be read, gh: Internal Server Error (HTTP 500)",
        "next:",
      ].join("\n"),
    );
    const asJson = run(["upstream", "--since", SINCE, "--json"], plan);
    expect(JSON.parse(asJson.stdout).forks).toBeNull();
    expectConversation(result, plan);
  });

  test.each<[string, PlannedCall[], string[]]>([
    [
      "a fork whose record cannot be read",
      [
        {
          args: ["api", "repos/example-user/widgets"],
          status: 1,
          stderr: "gh: Internal Server Error (HTTP 500)\n",
        },
      ],
      [
        "example-user/widgets: fork of an unread parent, no branch read",
        "  control: failed, the fork could not be read, gh: Internal Server Error (HTTP 500)",
        "",
        "ok: 0 items and 1 fork read, 1 blind line",
        "  example-user/widgets: control failed, the fork could not be read,",
        "    gh: Internal Server Error (HTTP 500)",
        "next:",
      ],
    ],
    [
      "a fork whose default branch cannot be read",
      [
        {
          args: ["api", "repos/example-user/widgets"],
          stdout: JSON.stringify({ parent: { full_name: WIDGETS, default_branch: "main" } }),
        },
      ],
      [
        `example-user/widgets: fork of ${WIDGETS}, no branch read`,
        "  control: failed, the fork's default branch was not readable, so no zero can be told from it",
        "",
        "ok: 0 items and 1 fork read, 1 blind line",
        "  example-user/widgets: control failed, the fork's default branch was not readable,",
        "    so no zero can be told from it",
        "next:",
      ],
    ],
    [
      "a fork whose branch list cannot be read",
      [
        forkRecord("main"),
        {
          args: ["api", "repos/example-user/widgets/branches?per_page=100", "--jq", ".[].name"],
          ...NOT_FOUND,
        },
      ],
      [
        `example-user/widgets: fork of ${WIDGETS}, no branch read`,
        "  control: failed, the branches were not readable, gh: Not Found (HTTP 404)",
        "",
        "ok: 0 items and 1 fork read, 1 blind line",
        "  example-user/widgets: control failed, the branches were not readable, gh: Not Found (HTTP 404)",
        "next:",
      ],
    ],
  ])("%s fails its control and says why, so no zero is listed", (_, calls, lines) => {
    const plan = [...emptyWindow(), FORK_LIST, ...calls];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(lines.join("\n"));
    expect(result.stdout).not.toContain("  at 0 ahead:");
    expectConversation(result, plan);
  });

  test("a branch whose compare fails is unread, named under the fork with gh's words, and counted as blind", () => {
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      forkRecord("main"),
      forkBranches(["main", "topic"]),
      ...forkControl(1),
      forkCompare("main", "main", { stdout: '{"ahead_by":0}' }),
      forkCompare("topic", "topic", {
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      }),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        `example-user/widgets: fork of ${WIDGETS}, 2 branches read`,
        "  control: passed",
        "  main is the default branch at 0 ahead and stays",
        "  topic: not compared, gh: Internal Server Error (HTTP 500)",
        "",
        "ok: 0 items and 1 fork read, 1 blind line",
        "  example-user/widgets: 1 branch not compared",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("more unread branches than the fork names are counted, in the block and in the blind line", () => {
    const names = Array.from({ length: 6 }, (_, i) => `topic-${i}`);
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      forkRecord("main"),
      forkBranches(["main", ...names]),
      ...forkControl(1),
      forkCompare("main", "main", { stdout: '{"ahead_by":0}' }),
      ...names.map((name) =>
        forkCompare(name, name, { status: 1, stderr: "gh: Internal Server Error (HTTP 500)\n" }),
      ),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        `example-user/widgets: fork of ${WIDGETS}, 7 branches read`,
        "  control: passed",
        "  main is the default branch at 0 ahead and stays",
        ...names
          .slice(0, 5)
          .map((name) => `  ${name}: not compared, gh: Internal Server Error (HTTP 500)`),
        "  and 1 more not compared, which --json names",
        "",
        "ok: 0 items and 1 fork read, 1 blind line",
        "  example-user/widgets: 6 branches not compared",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("more ahead branches than the fork names are counted, after twenty names wrapped", () => {
    const names = Array.from({ length: 21 }, (_, i) => `topic-${i}`);
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      forkRecord("main"),
      forkBranches(["main", ...names]),
      ...forkControl(1),
      forkCompare("main", "main", { stdout: '{"ahead_by":0}' }),
      ...names.map((name) => forkCompare(name, name, { stdout: '{"ahead_by":1}' })),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        `example-user/widgets: fork of ${WIDGETS}, 22 branches read`,
        "  control: passed",
        "  main is the default branch at 0 ahead and stays",
        "  ahead: topic-0, topic-1, topic-2, topic-3, topic-4, topic-5, topic-6, topic-7, topic-8, topic-9,",
        "    topic-10, topic-11, topic-12, topic-13, topic-14, topic-15, topic-16, topic-17, topic-18,",
        "    topic-19, and 1 more, which --json names",
        "",
        "ok: 0 items and 1 fork read",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a bare day given as --since is shown as given, whatever the process's zone", () => {
    const day = "2026-12-01";
    const plan = [
      LOGIN,
      search("prs", day, 1000, []),
      search("issues", day, 1000, []),
      search("prs", null, 1, [itemRow(WIDGETS, 1, "old", "2025-01-01T00:00:00Z", "pr")]),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", day], plan, { TZ: "America/New_York" });
    expect(result.status).toBe(0);
    expect(result.stdout).toStartWith("window:  closed since 2026-12-01\n");
    expectConversation(result, plan);
  });

  test("a branch named with a hash is compared encoded, never cut at the hash", () => {
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      forkRecord("main"),
      forkBranches(["main", "fix#12"]),
      ...forkControl(1),
      forkCompare("main", "main", { stdout: '{"ahead_by":0}' }),
      forkCompare("fix%2312", "fix%2312", NOT_FOUND),
      forkCompare("main", "fix%2312", { stdout: '{"ahead_by":3}' }),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  main is the default branch at 0 ahead and stays\n  ahead: fix#12\n",
    );
    expectConversation(result, plan);
  });

  test("a branch named with gh's braces is compared as named, never filled in by gh", () => {
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      forkRecord("main"),
      forkBranches(["main", "fix-{repo}"]),
      ...forkControl(1),
      forkCompare("main", "main", { stdout: '{"ahead_by":0}' }),
      forkCompare("fix-%7Brepo%7D", "fix-%7Brepo%7D", NOT_FOUND),
      forkCompare("main", "fix-%7Brepo%7D", { stdout: '{"ahead_by":2}' }),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  main is the default branch at 0 ahead and stays\n  ahead: fix-{repo}\n",
    );
    expectConversation(result, plan);
  });

  test("an upstream default branch with a hash is read encoded in the control's query", () => {
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      {
        args: ["api", "repos/example-user/widgets"],
        stdout: JSON.stringify({
          default_branch: "rel#1",
          parent: { full_name: WIDGETS, default_branch: "rel#1" },
        }),
      },
      forkBranches(["rel#1"]),
      {
        args: ["api", `repos/${WIDGETS}/commits?per_page=2&sha=rel%231`, "--jq", ".[].sha"],
        stdout: "newer\nolder\n",
      },
      { args: ["api", `repos/${WIDGETS}/compare/older...newer`], stdout: '{"ahead_by":1}' },
      forkCompare("rel%231", "rel%231", { stdout: '{"ahead_by":0}' }),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  control: passed\n  rel#1 is the default branch at 0 ahead and stays\n",
    );
    expect(result.stdout).not.toContain("  at 0 ahead:");
    expectConversation(result, plan);
  });

  test("the fork's own default branch stays, even when it is not the upstream's", () => {
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      forkRecord("master"),
      forkBranches(["main", "master"]),
      ...forkControl(1),
      forkCompare("main", "main", { stdout: '{"ahead_by":0}' }),
      forkCompare("master", "master", NOT_FOUND),
      forkCompare("main", "master", { stdout: '{"ahead_by":0}' }),
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  at 0 ahead: main\n  master is the default branch at 0 ahead and stays\n",
    );
    expectConversation(result, plan);
  });
});

/** A closing pull request as the issue view lists it. */
function closingRef(owner: string, name: string, number: number): Record<string, unknown> {
  return {
    url: `https://github.com/${owner}/${name}/pull/${number}`,
    number,
    repository: { name, owner: { login: owner } },
  };
}

/** A window holding one closed issue, widgets#20, completed by the pull requests `refs` name. */
function completedIssue(...refs: Record<string, unknown>[]): PlannedCall[] {
  return [
    LOGIN,
    search("prs", SINCE, 1000, []),
    search("issues", SINCE, 1000, [
      itemRow(WIDGETS, 20, "provider row drawn twice", "2026-12-19T11:00:00Z", "issue"),
    ]),
    {
      args: ["issue", "view", `https://github.com/${WIDGETS}/issues/20`, "--json", ISSUE_FIELDS],
      stdout: JSON.stringify({
        state: "CLOSED",
        stateReason: "COMPLETED",
        closedByPullRequestsReferences: refs,
      }),
    },
  ];
}

describe("a closing pull request", () => {
  test("in another repository is read there, and its releases answer for the fix", () => {
    const core = "octo-org/widgets-core";
    const sha = "e".repeat(40);
    const plan = [
      ...completedIssue(closingRef("octo-org", "widgets-core", 5)),
      prView(`https://github.com/${core}/pull/5`, merged("2026-12-19T10:00:00Z", sha, "main")),
      releases(core, [{ tag: "v3.1.0", at: "2026-12-21T00:00:00Z" }]),
      compare(core, sha, "v3.1.0", "ahead"),
      codeSearch(WIDGETS, 20, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "trace:   no --trace given, so no local line was read",
        "",
        `${WIDGETS}#20: provider row drawn twice`,
        "  issue closed 2026-12-19 11:00, completed",
        `  closing pull request ${core}#5: merged into main`,
        "  ships in v3.1.0, published 2026-12-21 00:00, which contains it",
        "  code search: no file of ours names it",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("that merged with no merge commit named keeps the issue completed, with the shipping blind", () => {
    const plan = [
      ...completedIssue(closingRef("octo-org", "widgets", 21)),
      prView(`https://github.com/${WIDGETS}/pull/21`, {
        state: "MERGED",
        mergedAt: "2026-12-19T11:00:00Z",
        mergeCommit: null,
        baseRefName: "main",
      }),
      codeSearch(WIDGETS, 20, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "  issue closed 2026-12-19 11:00, completed",
        "  closing pull request #21: merged, merge commit unread",
        "  where it ships is blind, GitHub names no merge commit for closing pull request",
        `    ${WIDGETS}#21, so nothing compares against the releases`,
        "  code search: no file of ours names it",
      ].join("\n"),
    );
    expect(result.stdout).toContain(
      [
        "ok: 1 item and 0 forks read, 1 blind line",
        `  ${WIDGETS}#20: GitHub names no merge commit for closing pull request ${WIDGETS}#21,`,
        "    so nothing compares against the releases",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("that cannot be read is said so under the item and in a blind line, never shown as unmerged", () => {
    const plan = [
      ...completedIssue(closingRef("octo-org", "widgets", 21)),
      {
        args: ["pr", "view", `https://github.com/${WIDGETS}/pull/21`, "--json", VIEW_FIELDS],
        ...NOT_FOUND,
      },
      codeSearch(WIDGETS, 20, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "  issue closed 2026-12-19 11:00, completed",
        "  closing pull request #21: could not be read",
        "  code search: no file of ours names it",
        "",
      ].join("\n"),
    );
    expect(result.stdout).toContain(
      [
        "ok: 1 item and 0 forks read, 1 blind line",
        `  ${WIDGETS}#20: closing pull request ${WIDGETS}#21 could not be read,`,
        "    gh: Not Found (HTTP 404)",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("two closing pull requests of different states each keep their own, one per line", () => {
    const plan = [
      ...completedIssue(
        closingRef("octo-org", "widgets", 21),
        closingRef("octo-org", "widgets", 22),
      ),
      prView(`https://github.com/${WIDGETS}/pull/21`, {
        state: "CLOSED",
        mergedAt: null,
        mergeCommit: null,
        baseRefName: "main",
      }),
      prView(
        `https://github.com/${WIDGETS}/pull/22`,
        merged("2026-12-19T11:00:00Z", SHA21, "main"),
      ),
      releases(WIDGETS, [{ tag: "v2.0.0", at: "2026-12-22T15:00:00Z" }]),
      compare(WIDGETS, SHA21, "v2.0.0", "ahead"),
      codeSearch(WIDGETS, 20, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        `${WIDGETS}#20: provider row drawn twice`,
        "  issue closed 2026-12-19 11:00, completed",
        "  closing pull request #21: not merged",
        "  closing pull request #22: merged into main",
        "  ships in v2.0.0, published 2026-12-22 15:00, which contains it",
        "  code search: no file of ours names it",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });
});

/** A window holding one merged pull request, `repo`#`number`, merged into `base` at `sha`. */
function mergedPr(repo: string, number: number, base: string, sha: string): PlannedCall[] {
  return [
    LOGIN,
    search("prs", SINCE, 1000, [itemRow(repo, number, "a fix", "2026-12-18T09:00:00Z", "pr")]),
    search("issues", SINCE, 1000, []),
    prView(`https://github.com/${repo}/pull/${number}`, merged("2026-12-18T09:00:00Z", sha, base)),
  ];
}

describe("where a merge ships", () => {
  test("a diverged release whose notes link the pull request by URL names it", () => {
    const plan = [
      ...mergedPr(GADGETS, 7, "dev", SHA7),
      releases(GADGETS, [{ tag: "1.4.2", at: "2026-12-21T12:00:00Z" }]),
      compare(GADGETS, SHA7, "1.4.2", "diverged"),
      {
        args: ["release", "view", "1.4.2", "--repo", GADGETS, "--json", "body"],
        stdout: JSON.stringify({ body: `Backport of https://github.com/${GADGETS}/pull/7.` }),
      },
      codeSearch(GADGETS, 7, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  pull request closed 2026-12-18 09:00, merged into dev\n  ships in 1.4.2, published 2026-12-21 12:00, whose notes name it\n",
    );
    expectConversation(result, plan);
  });

  test("a compare that failed before the release that contains it is a blind line beside the answer", () => {
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [
        { tag: "v2.0.0", at: "2026-12-19T00:00:00Z" },
        { tag: "v2.0.1", at: "2026-12-22T00:00:00Z" },
      ]),
      {
        args: ["api", `repos/${WIDGETS}/compare/${SHA12}...v2.0.0`, "--jq", ".status"],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      compare(WIDGETS, SHA12, "v2.0.1", "ahead"),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  ships in v2.0.1, published 2026-12-22 00:00, which contains it\n",
    );
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${WIDGETS}#12: the compare of v2.0.0 could not be read,`,
        "    gh: Internal Server Error (HTTP 500), and another release answered",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test.each<[string, Partial<PlannedCall>, string[]]>([
    [
      "the same words",
      { status: 1, stderr: "gh: Internal Server Error (HTTP 500)\n" },
      [
        `  ${WIDGETS}#12: the compare of v2.0.0 and the compare of v2.0.1 could not be read,`,
        "    gh: Internal Server Error (HTTP 500), and another release answered",
      ],
    ],
    [
      "other words",
      NOT_FOUND,
      [
        `  ${WIDGETS}#12: the compare of v2.0.0 could not be read,`,
        "    gh: Internal Server Error (HTTP 500), and the compare of v2.0.1 could not be read,",
        "    gh: Not Found (HTTP 404), and another release answered",
      ],
    ],
  ])(
    "two failed compares gh refused with %s are named together or apart by those words",
    (_, second, lines) => {
      const failing = (tag: string, reply: Partial<PlannedCall>): PlannedCall => ({
        args: ["api", `repos/${WIDGETS}/compare/${SHA12}...${tag}`, "--jq", ".status"],
        ...reply,
      });
      const plan = [
        ...mergedPr(WIDGETS, 12, "main", SHA12),
        releases(WIDGETS, [
          { tag: "v2.0.0", at: "2026-12-19T00:00:00Z" },
          { tag: "v2.0.1", at: "2026-12-20T00:00:00Z" },
          { tag: "v2.0.2", at: "2026-12-22T00:00:00Z" },
        ]),
        failing("v2.0.0", { status: 1, stderr: "gh: Internal Server Error (HTTP 500)\n" }),
        failing("v2.0.1", second),
        compare(WIDGETS, SHA12, "v2.0.2", "ahead"),
        codeSearch(WIDGETS, 12, { stdout: "[]" }),
        NO_FORKS,
      ];
      const result = run(["upstream", "--since", SINCE], plan);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(["1 blind line", ...lines, "next:"].join("\n"));
      expectConversation(result, plan);
    },
  );

  test("at the compare cap, a failed compare is reported as the failure, never as 'do not contain it'", () => {
    const tags = Array.from({ length: 11 }, (_, index) => ({
      tag: `v2.0.${index + 1}`,
      at: `2026-12-${String(index + 19).padStart(2, "0")}T00:00:00Z`,
    }));
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, tags),
      {
        args: ["api", `repos/${WIDGETS}/compare/${SHA12}...v2.0.1`, "--jq", ".status"],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      ...tags.slice(1, 10).map((row) => compare(WIDGETS, SHA12, row.tag, "behind")),
      preReleases(WIDGETS, tags),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${WIDGETS}#12: the compare of v2.0.1 could not be read,`,
        "    gh: Internal Server Error (HTTP 500), and 1 more after the first 10 was not compared",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a merged pull request GitHub names no merge commit for stays merged, with the shipping blind", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, [itemRow(WIDGETS, 12, "a fix", "2026-12-18T09:00:00Z", "pr")]),
      search("issues", SINCE, 1000, []),
      prView(`https://github.com/${WIDGETS}/pull/12`, {
        state: "MERGED",
        mergedAt: "2026-12-18T09:00:00Z",
        mergeCommit: null,
        baseRefName: "main",
      }),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "  pull request closed 2026-12-18 09:00, merged, merge commit unread",
        "  where it ships is blind, GitHub names no merge commit for the pull request,",
        "    so nothing compares against the releases",
        "  code search: no file of ours names it",
      ].join("\n"),
    );
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${WIDGETS}#12: GitHub names no merge commit for the pull request,`,
        "    so nothing compares against the releases",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a stable page filled by nightlies GitHub does not flag is read in part, never pre-release only", () => {
    const nightlies: ReleaseRow[] = Array.from({ length: 30 }, (_, index) => ({
      tag: `v1.1.0-nightly.${index + 1}`,
      at: new Date(Date.UTC(2026, 11, 19, index)).toISOString(),
    }));
    const plan = [
      ...mergedPr(LAMPS, 3, "main", SHA3),
      releases(LAMPS, nightlies),
      preReleases(LAMPS, nightlies),
      compare(LAMPS, SHA3, "v1.1.0-nightly.1", "ahead"),
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("a pre-release alone");
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${LAMPS}#3: the stable list is cut, all 30 rows after the merge, and v1.1.0-nightly.1,`,
        "    a pre-release, contains it",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a cut stable page whose pre-release only names the pull request in its notes says so, never that it contains it", () => {
    const nightlies: ReleaseRow[] = Array.from({ length: 30 }, (_, index) => ({
      tag: `v1.1.0-nightly.${index + 1}`,
      at: new Date(Date.UTC(2026, 11, 19, index)).toISOString(),
    }));
    const plan = [
      ...mergedPr(LAMPS, 3, "main", SHA3),
      releases(LAMPS, nightlies),
      preReleases(LAMPS, nightlies),
      compare(LAMPS, SHA3, "v1.1.0-nightly.1", "diverged"),
      {
        args: ["release", "view", "v1.1.0-nightly.1", "--repo", LAMPS, "--json", "body"],
        stdout: JSON.stringify({ body: "Reverts #3." }),
      },
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${LAMPS}#3: the stable list is cut, all 30 rows after the merge, and v1.1.0-nightly.1,`,
        "    a pre-release, names it in its notes",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a stable page of thirty releases after the merge says what was compared and what was not", () => {
    const stables: ReleaseRow[] = Array.from({ length: 30 }, (_, index) => ({
      tag: `v2.0.${index + 1}`,
      at: new Date(Date.UTC(2026, 11, 19, index)).toISOString(),
    }));
    const plan = [
      ...mergedPr(LAMPS, 3, "main", SHA3),
      releases(LAMPS, stables),
      ...stables.slice(0, 10).map((row) => compare(LAMPS, SHA3, row.tag, "behind")),
      preReleases(LAMPS, stables),
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${LAMPS}#3: the stable list is cut, all 30 rows after the merge, 10 compared without it,`,
        "    20 more not compared",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a diverged pre-release whose notes name the pull request is a pre-release alone, never unreleased", () => {
    const plan = [
      ...mergedPr(LAMPS, 3, "dev", SHA3),
      releases(LAMPS, [{ tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true }]),
      preReleases(LAMPS, [{ tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true }]),
      compare(LAMPS, SHA3, "v4.0.1-beta2", "diverged"),
      {
        args: ["release", "view", "v4.0.1-beta2", "--repo", LAMPS, "--json", "body"],
        stdout: JSON.stringify({ body: "Backports #3 from dev." }),
      },
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "  pull request closed 2026-12-18 09:00, merged into dev",
        "  ships in a pre-release alone, v4.0.1-beta2, published 2026-12-19 00:00, whose notes name it",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a diverged pre-release whose notes name a revert of the pull request is held by its notes alone, which the document says", () => {
    const plan = [
      ...mergedPr(LAMPS, 3, "dev", SHA3),
      releases(LAMPS, [{ tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true }]),
      preReleases(LAMPS, [{ tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true }]),
      compare(LAMPS, SHA3, "v4.0.1-beta2", "diverged"),
      {
        args: ["release", "view", "v4.0.1-beta2", "--repo", LAMPS, "--json", "body"],
        stdout: JSON.stringify({ body: "Reverts #3." }),
      },
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE, "--json"], plan);
    expect(result.status).toBe(0);
    const document = JSON.parse(result.stdout);
    expect(document.items[0].ship).toEqual({
      kind: "pre-release only",
      tag: "v4.0.1-beta2",
      publishedAt: "2026-12-19T00:00:00Z",
      how: "notes",
    });
    expectConversation(result, plan);
  });

  test("notes that could not be read before the release that answers are a blind line beside the answer", () => {
    const plan = [
      ...mergedPr(GADGETS, 7, "dev", SHA7),
      releases(GADGETS, [
        { tag: "1.4.2", at: "2026-12-21T12:00:00Z" },
        { tag: "1.4.3", at: "2026-12-23T12:00:00Z" },
      ]),
      compare(GADGETS, SHA7, "1.4.2", "diverged"),
      {
        args: ["release", "view", "1.4.2", "--repo", GADGETS, "--json", "body"],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      compare(GADGETS, SHA7, "1.4.3", "ahead"),
      codeSearch(GADGETS, 7, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  ships in 1.4.3, published 2026-12-23 12:00, which contains it\n",
    );
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${GADGETS}#7: the notes of 1.4.2 could not be read, gh: Internal Server Error (HTTP 500),`,
        "    and another release answered",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("past the cap, the first pre-release that holds the merge still reads as a pre-release alone", () => {
    const stable = Array.from({ length: 5 }, (_, index) => ({
      tag: `v2.0.${index + 1}`,
      at: `2026-12-${String(index + 19).padStart(2, "0")}T00:00:00Z`,
    }));
    const pre = Array.from({ length: 6 }, (_, index) => ({
      tag: `v2.1.0-beta${index + 1}`,
      at: `2026-12-${String(index + 19).padStart(2, "0")}T12:00:00Z`,
      pre: true,
    }));
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [...stable, ...pre]),
      ...stable.map((row) => compare(WIDGETS, SHA12, row.tag, "behind")),
      preReleases(WIDGETS, [...stable, ...pre]),
      compare(WIDGETS, SHA12, "v2.1.0-beta1", "ahead"),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  ships in a pre-release alone, v2.1.0-beta1, published 2026-12-19 12:00, which contains it\n",
    );
    expect(result.stdout).toContain("\nok: 1 item and 0 forks read\nnext:");
    expectConversation(result, plan);
  });

  test("a stable release the whole list has lost to nightlies still answers from the stable list", () => {
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      // thirty nightlies came after v2.0.0; the whole list would no longer hold it, and is never read
      releases(WIDGETS, [{ tag: "v2.0.0", at: "2026-12-19T00:00:00Z" }]),
      compare(WIDGETS, SHA12, "v2.0.0", "ahead"),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  ships in v2.0.0, published 2026-12-19 00:00, which contains it\n",
    );
    expectConversation(result, plan);
  });

  test("no release on either list is 'no releases', and a whole list that fails keeps the stable findings", () => {
    const none = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, []),
      preReleases(WIDGETS, []),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const bare = run(["upstream", "--since", SINCE], none);
    expect(bare.status).toBe(0);
    expect(bare.stdout).toContain("  no releases, so it ships from main\n");
    expectConversation(bare, none);

    const failing = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [{ tag: "v2.0.0", at: "2026-12-19T00:00:00Z" }]),
      {
        args: ["api", `repos/${WIDGETS}/compare/${SHA12}...v2.0.0`, "--jq", ".status"],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      {
        args: [
          "release",
          "list",
          "--repo",
          WIDGETS,
          "--exclude-drafts",
          "--limit",
          "30",
          "--json",
          RELEASE_FIELDS,
        ],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], failing);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${WIDGETS}#12: gh release list --repo ${WIDGETS} failed,`,
        "    gh: Internal Server Error (HTTP 500), and the compare of v2.0.0 could not be read,",
        "    gh: Internal Server Error (HTTP 500)",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, failing);
  });

  test("a release after the merge that reads behind leaves the merge unreleased, in the line and the document", () => {
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [{ tag: "v2.0.1", at: "2026-12-19T00:00:00Z" }]),
      compare(WIDGETS, SHA12, "v2.0.1", "behind"),
      preReleases(WIDGETS, [{ tag: "v2.0.1", at: "2026-12-19T00:00:00Z" }]),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  pull request closed 2026-12-18 09:00, merged into main\n  not released, v2.0.1 reads behind\n",
    );
    expectConversation(result, plan);
    const asJson = run(["upstream", "--since", SINCE, "--json"], plan);
    expect(JSON.parse(asJson.stdout).items[0].ship).toEqual({
      kind: "unreleased",
      base: "main",
      compared: ["v2.0.1 reads behind"],
    });
  });

  test("exactly ten stable misses with a known pre-release left is blind, never unreleased", () => {
    const stable = Array.from({ length: 10 }, (_, index) => ({
      tag: `v1.${index}`,
      at: `2026-12-${String(index + 19).padStart(2, "0")}T00:00:00Z`,
    }));
    const spelled = { tag: "v2.0-beta1", at: "2026-12-29T00:00:00Z" };
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [...stable, spelled]),
      ...stable.map((row) => compare(WIDGETS, SHA12, row.tag, "behind")),
      preReleases(WIDGETS, [...stable, spelled]),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE, "--pre-release"], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  where it ships is blind, 11 releases after the merge, and the first 10 compared do not contain it\n",
    );
    expectConversation(result, plan);
  });

  test("exactly ten stable misses and a whole list that fails is blind for the failed read, never unreleased", () => {
    const tags = Array.from({ length: 10 }, (_, index) => ({
      tag: `v2.0.${index + 1}`,
      at: `2026-12-${String(index + 19).padStart(2, "0")}T00:00:00Z`,
    }));
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, tags),
      ...tags.map((row) => compare(WIDGETS, SHA12, row.tag, "behind")),
      {
        args: [
          "release",
          "list",
          "--repo",
          WIDGETS,
          "--exclude-drafts",
          "--limit",
          "30",
          "--json",
          RELEASE_FIELDS,
        ],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        `  where it ships is blind, gh release list --repo ${WIDGETS} failed,`,
        "    gh: Internal Server Error (HTTP 500)",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("past the cap on the stable list alone, a whole list that fails keeps the cap verdict and names the failed list", () => {
    const tags = Array.from({ length: 11 }, (_, index) => ({
      tag: `v2.0.${index + 1}`,
      at: `2026-12-${String(index + 19).padStart(2, "0")}T00:00:00Z`,
    }));
    const spelled = { tag: "v2.1-beta1", at: "2026-12-30T00:00:00Z" };
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [...tags, spelled]),
      ...tags.slice(0, 10).map((row) => compare(WIDGETS, SHA12, row.tag, "behind")),
      {
        args: [
          "release",
          "list",
          "--repo",
          WIDGETS,
          "--exclude-drafts",
          "--limit",
          "30",
          "--json",
          RELEASE_FIELDS,
        ],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    // eleven stable releases and the spelled pre-release: twelve known, ten compared
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${WIDGETS}#12: 12 releases after the merge, and the first 10 compared do not contain it,`,
        `    and gh release list --repo ${WIDGETS} failed, gh: Internal Server Error (HTTP 500)`,
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a pre-release spelled so but unflagged is read with the pre-releases, even when the whole list has lost it", () => {
    const nightlies = Array.from({ length: 30 }, (_, index) => ({
      tag: `v2.1.0-nightly.${index + 1}`,
      at: `2026-12-${String(19 + Math.floor(index / 4)).padStart(2, "0")}T${String(index % 4).padStart(2, "0")}:00:00Z`,
      pre: true,
    }));
    const spelled = { tag: "v2.0-beta1", at: "2026-12-18T12:00:00Z" };
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [spelled]),
      preReleases(WIDGETS, nightlies),
      compare(WIDGETS, SHA12, "v2.0-beta1", "ahead"),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  ships in a pre-release alone, v2.0-beta1, published 2026-12-18 12:00, which contains it\n",
    );
    expectConversation(result, plan);
  });

  test("--pre-release still prefers a stable release that contains the merge over an earlier pre-release", () => {
    const plan = [
      ...mergedPr(LAMPS, 3, "main", SHA3),
      releases(LAMPS, [
        { tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true },
        { tag: "v4.0.1", at: "2026-12-23T00:00:00Z" },
      ]),
      compare(LAMPS, SHA3, "v4.0.1", "ahead"),
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE, "--pre-release"], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  ships in v4.0.1, published 2026-12-23 00:00, which contains it\n",
    );
    expectConversation(result, plan);
  });

  test("--pre-release lets a pre-release that contains the merge count as shipping", () => {
    const plan = [
      ...mergedPr(LAMPS, 3, "main", SHA3),
      releases(LAMPS, [
        { tag: "v4.0.0", at: "2026-12-01T00:00:00Z" },
        { tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true },
      ]),
      preReleases(LAMPS, [
        { tag: "v4.0.0", at: "2026-12-01T00:00:00Z" },
        { tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true },
      ]),
      compare(LAMPS, SHA3, "v4.0.1-beta2", "ahead"),
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE, "--pre-release"], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        `${LAMPS}#3: a fix`,
        "  pull request closed 2026-12-18 09:00, merged into main",
        "  ships in v4.0.1-beta2, published 2026-12-19 00:00, which contains it",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("with --pre-release, a stable compare that failed is blind beside an earlier pre-release that answers", () => {
    const rows: ReleaseRow[] = [
      { tag: "v4.0.1-beta2", at: "2026-12-19T00:00:00Z", pre: true },
      { tag: "v4.0.1", at: "2026-12-23T00:00:00Z" },
    ];
    const plan = [
      ...mergedPr(LAMPS, 3, "main", SHA3),
      releases(LAMPS, rows),
      {
        args: ["api", `repos/${LAMPS}/compare/${SHA3}...v4.0.1`, "--jq", ".status"],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      preReleases(LAMPS, rows),
      compare(LAMPS, SHA3, "v4.0.1-beta2", "ahead"),
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE, "--pre-release"], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  ships in v4.0.1-beta2, published 2026-12-19 00:00, which contains it\n",
    );
    expect(result.stdout).toContain(
      [
        "1 blind line",
        `  ${LAMPS}#3: the compare of v4.0.1 could not be read, gh: Internal Server Error (HTTP 500),`,
        "    and another release answered",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("more releases after the merge than the compare cap is a blind reading, never unreleased", () => {
    const tags = Array.from({ length: 11 }, (_, index) => ({
      tag: `v2.0.${index + 1}`,
      at: `2026-12-${String(index + 19).padStart(2, "0")}T00:00:00Z`,
    }));
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, tags),
      ...tags.slice(0, 10).map((row) => compare(WIDGETS, SHA12, row.tag, "behind")),
      preReleases(WIDGETS, tags),
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  where it ships is blind, 11 releases after the merge, and the first 10 compared do not contain it\n",
    );
    expect(result.stdout).toContain(
      `1 blind line\n  ${WIDGETS}#12: 11 releases after the merge, and the first 10 compared do not contain it\n`,
    );
    expectConversation(result, plan);
  });
});

describe("a search at its cap", () => {
  // the window's thousand items are answered in process, since the stub would spawn gh a thousand
  // times, and the lines are rendered in process too, so the zone is fixed at UTC here as the runs fix it
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "UTC";
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  /** The flags of a capped run that its halves must carry: the trace trees and whether a pre-release counts. */
  interface Carried {
    readonly trace: readonly string[];
    readonly preRelease: boolean;
  }

  /** A window of a thousand items of one kind, each open again so nothing else is read, swept in process. */
  function cappedWindow(
    kind: "pr" | "issue",
    until: string | null,
    carried: Carried = { trace: [], preRelease: false },
  ) {
    const rows = Array.from({ length: 1000 }, (_, index) => {
      const closedAt = new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString();
      return itemRow(WIDGETS, index + 1, `fix ${index + 1}`, closedAt, kind);
    });
    const views = [...rows].reverse().map((row) =>
      kind === "pr"
        ? prView(row.url, { state: "OPEN" })
        : {
            args: ["issue", "view", row.url, "--json", ISSUE_FIELDS],
            stdout: JSON.stringify({ state: "OPEN" }),
          },
    );
    const plan = [
      search("prs", SINCE, 1000, kind === "pr" ? rows : [], until),
      search("issues", SINCE, 1000, kind === "issue" ? rows : [], until),
      ...views,
      NO_FORKS,
    ];
    const { gh, calls } = plannedGh(plan);
    const document = sweepUpstream(gh, "example-user", {
      since: SINCE,
      until,
      start: "2026-12-25T07:00:00Z",
      preRelease: carried.preRelease,
      trace: carried.trace,
      waiting: [],
    });
    expect(calls).toEqual(plan.map((call) => [...call.args]));
    return document;
  }

  test.each<["pr" | "issue", string]>([
    ["pr", "pull request"],
    ["issue", "issue"],
  ])(
    "the %s search at its cap ends on the window's two halves, never on a mark past the rows the cap dropped",
    (kind, what) => {
      const document = cappedWindow(kind, null);
      expect(document.cut).toBe(true);
      expect(document.blind).toEqual([
        `the ${what} search hit its cap of 1000 items, so the window may be cut`,
      ]);

      const lines = renderUpstream(document);
      expect(lines).toEndWith(
        [
          "ok: 1000 items and 0 forks read, 1 blind line",
          `  the ${what} search hit its cap of 1000 items, so the window may be cut`,
          "next: run each half of the window in order, split at its midpoint",
          "  upstream-sweep.mts upstream --since 2026-12-01T00:00:00+00:00 --until 2026-12-13T03:30:00+00:00",
          "  upstream-sweep.mts upstream --since 2026-12-13T03:30:00+00:00 --until 2026-12-25T07:00:00+00:00",
        ].join("\n"),
      );
      expect(lines).not.toContain("mark 2026");
    },
  );

  test("a cut window under --until splits between --since and --until, never up to the run's start", () => {
    const document = cappedWindow("pr", "2026-12-15T00:00:00Z");
    expect(document).toMatchObject({ until: "2026-12-15T00:00:00Z", cut: true });

    const lines = renderUpstream(document);
    expect(lines).toStartWith(
      "window:  closed since 2026-12-01 00:00 until 2026-12-15 00:00, so the search stopped there\n",
    );
    expect(lines).toEndWith(
      [
        "next: run each half of the window in order, split at its midpoint",
        "  upstream-sweep.mts upstream --since 2026-12-01T00:00:00+00:00 --until 2026-12-08T00:00:00+00:00",
        "  upstream-sweep.mts upstream --since 2026-12-08T00:00:00+00:00 --until 2026-12-15T00:00:00+00:00",
      ].join("\n"),
    );
  });

  test("the halves carry the run's --trace trees, shell-quoted, and its --pre-release", () => {
    const root = temps.dir("upstream-sweep-trace-");
    const plain = join(root, "dotfiles");
    const spaced = join(root, "my dotfiles");
    mkdirSync(plain);
    mkdirSync(spaced);
    const document = cappedWindow("pr", null, { trace: [plain, spaced], preRelease: true });
    expect(document).toMatchObject({ trace: [plain, spaced], preRelease: true, cut: true });

    const flags = `--trace ${plain} --trace '${spaced}' --pre-release`;
    expect(renderUpstream(document)).toEndWith(
      [
        "next: run each half of the window in order, split at its midpoint",
        `  upstream-sweep.mts upstream --since 2026-12-01T00:00:00+00:00 --until 2026-12-13T03:30:00+00:00 ${flags}`,
        `  upstream-sweep.mts upstream --since 2026-12-13T03:30:00+00:00 --until 2026-12-25T07:00:00+00:00 ${flags}`,
      ].join("\n"),
    );
  });
});

describe("a window under --until", () => {
  const UNTIL = "2026-12-15T00:00:00Z";

  test("reads closed:<since>..<until>, says the search stopped there, and marks --until's time", () => {
    const plan = bounded(SINCE, UNTIL);
    const result = run(["upstream", "--since", SINCE, "--until", UNTIL], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toStartWith(
      "window:  closed since 2026-12-01 00:00 until 2026-12-15 00:00, so the search stopped there\n",
    );
    expect(result.stdout).toEndWith(
      [
        "ok: 1 item and 0 forks read",
        "next: once accepted, upstream-sweep.mts mark 2026-12-15T00:00:00+00:00 [--waiting <key>]...",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);

    const json = run(
      ["upstream", "--since", SINCE, "--until", UNTIL, "--json"],
      bounded(SINCE, UNTIL),
    );
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ since: SINCE, until: UNTIL, cut: false });
  });

  test("a bare day as --since beside --until is searched and shown as given, whatever the process's zone", () => {
    const plan = bounded("2026-12-01", UNTIL);
    const result = run(["upstream", "--since", "2026-12-01", "--until", UNTIL], plan, {
      TZ: "America/New_York",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toStartWith(
      "window:  closed since 2026-12-01 until 2026-12-14 19:00, so the search stopped there\n",
    );
    expect(result.stdout).toEndWith(
      "next: once accepted, upstream-sweep.mts mark 2026-12-14T19:00:00-05:00 [--waiting <key>]...\n",
    );
    expectConversation(result, plan);
  });
});

describe("a read that failed", () => {
  test("an item whose view fails is an unread reason and a blind line", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, [itemRow(WIDGETS, 12, "a fix", "2026-12-18T09:00:00Z", "pr")]),
      search("issues", SINCE, 1000, []),
      {
        args: ["pr", "view", `https://github.com/${WIDGETS}/pull/12`, "--json", VIEW_FIELDS],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  pull request closed 2026-12-18 09:00, why it closed is unread\n  code search: no file of ours names it\n",
    );
    expect(result.stdout).toContain(
      `1 blind line\n  ${WIDGETS}#12: not judged, the view could not be read, gh: Internal Server Error (HTTP 500)\n`,
    );
    expectConversation(result, plan);
  });

  test("gh's words on a failed read keep every line, joined on the blind line", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, [itemRow(WIDGETS, 12, "a fix", "2026-12-18T09:00:00Z", "pr")]),
      search("issues", SINCE, 1000, []),
      {
        args: ["pr", "view", `https://github.com/${WIDGETS}/pull/12`, "--json", VIEW_FIELDS],
        status: 1,
        stderr: "gh: ALSO\nFINE\n",
      },
      codeSearch(WIDGETS, 12, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `1 blind line\n  ${WIDGETS}#12: not judged, the view could not be read, gh: ALSO FINE\n`,
    );
    expectConversation(result, plan);
  });

  test("an issue closed with no state reason says who closed it, never that it was not merged", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, []),
      search("issues", SINCE, 1000, [
        itemRow(TOOLS, 30, "telemetry on by default", "2026-12-05T01:00:00Z", "issue"),
      ]),
      {
        args: ["issue", "view", `https://github.com/${TOOLS}/issues/30`, "--json", ISSUE_FIELDS],
        stdout: JSON.stringify({
          state: "CLOSED",
          stateReason: null,
          closedByPullRequestsReferences: [],
        }),
      },
      {
        args: ["api", `repos/${TOOLS}/issues/30/timeline?per_page=100`],
        stdout: JSON.stringify([{ event: "closed", actor: { login: "octo-maintainer" } }]),
      },
      codeSearch(TOOLS, 30, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `${TOOLS}#30: telemetry on by default\n  issue closed 2026-12-05 01:00 by octo-maintainer\n  code search: no file of ours names it\n`,
    );
    expectConversation(result, plan);
  });

  test("an issue whose view fails is an unread reason and a blind line", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, []),
      search("issues", SINCE, 1000, [
        itemRow(TOOLS, 30, "telemetry on by default", "2026-12-05T01:00:00Z", "issue"),
      ]),
      {
        args: ["issue", "view", `https://github.com/${TOOLS}/issues/30`, "--json", ISSUE_FIELDS],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      codeSearch(TOOLS, 30, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `${TOOLS}#30: telemetry on by default\n  issue closed 2026-12-05 01:00, why it closed is unread\n`,
    );
    expect(result.stdout).toContain(
      `ok: 1 item and 0 forks read, 1 blind line\n  ${TOOLS}#30: not judged, the view could not be read, gh: Internal Server Error (HTTP 500)\nnext:`,
    );
    expectConversation(result, plan);
  });

  test("an issue open again since the search is said so, with nothing else read", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, []),
      search("issues", SINCE, 1000, [
        itemRow(TOOLS, 30, "telemetry on by default", "2026-12-05T01:00:00Z", "issue"),
      ]),
      {
        args: ["issue", "view", `https://github.com/${TOOLS}/issues/30`, "--json", ISSUE_FIELDS],
        stdout: JSON.stringify({
          state: "OPEN",
          stateReason: null,
          closedByPullRequestsReferences: [],
        }),
      },
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `${TOOLS}#30: telemetry on by default\n  issue reopened since the search\n\nforks: none`,
    );
    expectConversation(result, plan);
  });

  test("a pull request open again since the search is said so, with nothing else read", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, [itemRow(WIDGETS, 12, "a fix", "2026-12-18T09:00:00Z", "pr")]),
      search("issues", SINCE, 1000, []),
      prView(`https://github.com/${WIDGETS}/pull/12`, {
        state: "OPEN",
        mergedAt: null,
        mergeCommit: null,
        baseRefName: "main",
      }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `${WIDGETS}#12: a fix\n  pull request reopened since the search\n\nforks: none`,
    );
    expectConversation(result, plan);
  });

  test("a code search page at its cap is a blind line, with the hits kept", () => {
    const hits = Array.from({ length: 20 }, (_, index) => ({
      repository: { nameWithOwner: "example-user/dotfiles" },
      path: `steps/${index}.sh`,
    }));
    const plan = [
      ...mergedPr(WIDGETS, 12, "main", SHA12),
      releases(WIDGETS, [{ tag: "v2.0.0", at: "2026-12-22T15:00:00Z" }]),
      compare(WIDGETS, SHA12, "v2.0.0", "ahead"),
      codeSearch(WIDGETS, 12, { stdout: JSON.stringify(hits) }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  code search: 20 files of ours name it\n    example-user/dotfiles: steps/0.sh\n",
    );
    expect(result.stdout).toContain(
      `1 blind line\n  ${WIDGETS}#12: code search returned its cap of 20 files, so more may name it\n`,
    );
    expectConversation(result, plan);
  });

  test("a closed pull request whose timeline fails is one blind line, for the timeline alone", () => {
    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, [
        itemRow(TOOLS, 9, "avoid the stale port", "2026-12-10T20:18:12Z", "pr"),
      ]),
      search("issues", SINCE, 1000, []),
      prView(`https://github.com/${TOOLS}/pull/9`, {
        state: "CLOSED",
        mergedAt: null,
        mergeCommit: null,
        baseRefName: "main",
      }),
      {
        args: ["api", `repos/${TOOLS}/issues/9/timeline?per_page=100`],
        status: 1,
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
      codeSearch(TOOLS, 9, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  pull request closed 2026-12-10 20:18, why it closed is unread\n",
    );
    expect(result.stdout).toContain(
      [
        "ok: 1 item and 0 forks read, 1 blind line",
        `  ${TOOLS}#9: not judged, the timeline could not be read,`,
        "    gh: Internal Server Error (HTTP 500)",
        "next:",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test.each<[string, string]>([
    ["NOT_PLANNED", "not planned"],
    ["DUPLICATE", "a duplicate"],
  ])(
    "a %s issue whose timeline fails keeps its reason and says its references are unread",
    (stateReason, shown) => {
      const plan = [
        LOGIN,
        search("prs", SINCE, 1000, []),
        search("issues", SINCE, 1000, [
          itemRow(TOOLS, 30, "telemetry on by default", "2026-12-05T01:00:00Z", "issue"),
        ]),
        {
          args: ["issue", "view", `https://github.com/${TOOLS}/issues/30`, "--json", ISSUE_FIELDS],
          stdout: JSON.stringify({
            state: "CLOSED",
            stateReason,
            closedByPullRequestsReferences: [],
          }),
        },
        {
          args: ["api", `repos/${TOOLS}/issues/30/timeline?per_page=100`],
          status: 1,
          stderr: "gh: Internal Server Error (HTTP 500)\n",
        },
        codeSearch(TOOLS, 30, { stdout: "[]" }),
        NO_FORKS,
      ];
      const result = run(["upstream", "--since", SINCE], plan);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        [
          `${TOOLS}#30: telemetry on by default`,
          `  issue closed 2026-12-05 01:00, ${shown}`,
          "  citations unread, the timeline could not be read",
          "  code search: no file of ours names it",
        ].join("\n"),
      );
      expect(result.stdout).toContain(
        [
          "1 blind line",
          `  ${TOOLS}#30: the timeline could not be read, so its citations are unread,`,
          "    gh: Internal Server Error (HTTP 500)",
          "next:",
        ].join("\n"),
      );
      expect(result.stdout).not.toContain("not judged");
      expectConversation(result, plan);
    },
  );
});

describe("the waiting list", () => {
  test("mark --waiting saves the keys, and the next run reads each one the window did not bring back", () => {
    const state = temps.dir("upstream-sweep-state-");
    const file = join(state, "upstream-sweep", "watermark.json");
    const marked = run(["mark", SINCE, "--waiting", `${LAMPS}#3`], [], { XDG_STATE_HOME: state });
    expect(marked).toMatchObject({ status: 0, stderr: "" });
    expect(marked.stdout).toBe(
      `ok: watermark saved at ${file}\n  since ${SINCE_SHOWN}\n  waiting on ${LAMPS}#3\n`,
    );
    expect(readFileSync(file, "utf8")).toBe(`{"since":"${SINCE}","waiting":["${LAMPS}#3"]}\n`);

    const plan = [
      ...emptyWindow(),
      {
        args: ["api", `repos/${LAMPS}/issues/3`],
        stdout: JSON.stringify({
          html_url: `https://github.com/${LAMPS}/pull/3`,
          title: "retry the pairing",
          state: "closed",
          closed_at: "2026-12-16T08:00:00Z",
          pull_request: {},
        }),
      },
      prView(`https://github.com/${LAMPS}/pull/3`, merged("2026-12-16T08:00:00Z", SHA3, "main")),
      releases(LAMPS, [
        { tag: "v4.0.1-beta2", at: "2026-12-17T00:00:00Z", pre: true },
        { tag: "v4.0.1", at: "2026-12-23T00:00:00Z" },
      ]),
      compare(LAMPS, SHA3, "v4.0.1", "ahead"),
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const next = run(["upstream"], plan, { XDG_STATE_HOME: state });
    expect(next.stderr).toBe("");
    expect(next.status).toBe(0);
    expect(next.stdout).toContain(
      [
        `${LAMPS}#3: retry the pairing`,
        "  carried from the watermark",
        "  pull request closed 2026-12-16 08:00, merged into main",
        "  ships in v4.0.1, published 2026-12-23 00:00, which contains it",
        "  code search: no file of ours names it",
      ].join("\n"),
    );
    expectConversation(next, plan);
  });

  test("a key the window brings back is not read again, whatever its case, and a repeated key is saved once", () => {
    const state = temps.dir("upstream-sweep-state-");
    const file = join(state, "upstream-sweep", "watermark.json");
    const marked = run(
      ["mark", SINCE, "--waiting", "Octo-Org/Lamps#3", "--waiting", `${LAMPS}#3`],
      [],
      { XDG_STATE_HOME: state },
    );
    expect(marked.status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(
      `{"since":"${SINCE}","waiting":["Octo-Org/Lamps#3"]}\n`,
    );

    const plan = [
      LOGIN,
      search("prs", SINCE, 1000, [
        itemRow(LAMPS, 3, "retry the pairing", "2026-12-16T08:00:00Z", "pr"),
      ]),
      search("issues", SINCE, 1000, []),
      prView(`https://github.com/${LAMPS}/pull/3`, merged("2026-12-16T08:00:00Z", SHA3, "main")),
      releases(LAMPS, [{ tag: "v4.0.1", at: "2026-12-23T00:00:00Z" }]),
      compare(LAMPS, SHA3, "v4.0.1", "ahead"),
      codeSearch(LAMPS, 3, { stdout: "[]" }),
      NO_FORKS,
    ];
    const next = run(["upstream"], plan, { XDG_STATE_HOME: state });
    expect(next.status).toBe(0);
    expect(next.stdout).toContain(
      `${LAMPS}#3: retry the pairing\n  pull request closed 2026-12-16 08:00, merged into main\n  ships in v4.0.1`,
    );
    expectConversation(next, plan);
  });

  test("a waiting item that cannot be read is a blind line naming gh's failure", () => {
    const state = temps.dir("upstream-sweep-state-");
    run(["mark", SINCE, "--waiting", `${LAMPS}#3`], [], { XDG_STATE_HOME: state });
    const plan = [
      ...emptyWindow(),
      { args: ["api", `repos/${LAMPS}/issues/3`], ...NOT_FOUND },
      NO_FORKS,
    ];
    const result = run(["upstream"], plan, { XDG_STATE_HOME: state });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `1 blind line\n  ${LAMPS}#3: not judged, the carried item could not be read, gh: Not Found (HTTP 404)\n`,
    );
    expectConversation(result, plan);
  });

  test("a waiting item that is open again is a blind line, not an item", () => {
    const state = temps.dir("upstream-sweep-state-");
    run(["mark", SINCE, "--waiting", `${LAMPS}#3`], [], { XDG_STATE_HOME: state });
    const plan = [
      ...emptyWindow(),
      {
        args: ["api", `repos/${LAMPS}/issues/3`],
        stdout: JSON.stringify({
          html_url: `https://github.com/${LAMPS}/pull/3`,
          state: "open",
          closed_at: null,
          pull_request: {},
        }),
      },
      NO_FORKS,
    ];
    const result = run(["upstream"], plan, { XDG_STATE_HOME: state });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("nothing of ours closed upstream in the window");
    expect(result.stdout).toContain(
      `1 blind line\n  ${LAMPS}#3: carried from the watermark and open again\n`,
    );
    expectConversation(result, plan);
  });

  test("mark shows a time in the process's zone with its offset, and a bare day as given", () => {
    const state = temps.dir("upstream-sweep-state-");
    const file = join(state, "upstream-sweep", "watermark.json");
    const shifted = run(["mark", "2026-12-01T05:00:00Z"], [], {
      XDG_STATE_HOME: state,
      TZ: "America/New_York",
    });
    expect(shifted.stdout).toBe(
      `ok: watermark saved at ${file}\n  since 2026-12-01T00:00:00-05:00\n`,
    );
    expect(readFileSync(file, "utf8")).toBe('{"since":"2026-12-01T05:00:00Z","waiting":[]}\n');
    const day = run(["mark", "2026-12-01"], [], { XDG_STATE_HOME: state });
    expect(day.stdout).toBe(`ok: watermark saved at ${file}\n  since 2026-12-01\n`);
  });

  test("a watermark that cannot be saved is a broken block with the system's words, exit 3", () => {
    const result = run(["mark", SINCE], [], { XDG_STATE_HOME: "/dev/null" });
    expect(result).toMatchObject({ status: 3, stdout: "" });
    expect(result.stderr).toBe(
      [
        "broken: the watermark could not be saved at /dev/null/upstream-sweep/watermark.json",
        "  ENOTDIR: not a directory, mkdir '/dev/null/upstream-sweep'",
        "next: fix what the error names, then mark again",
        "",
      ].join("\n"),
    );
    expect(result.calls).toEqual([]);
  });

  test("a relative XDG_STATE_HOME is ignored, so the watermark never lands inside a checkout", () => {
    const home = temps.dir("upstream-sweep-home-");
    const file = join(home, ".local", "state", "upstream-sweep", "watermark.json");
    const marked = run(["mark", SINCE], [], { XDG_STATE_HOME: "relative/state", HOME: home });
    expect(marked).toMatchObject({ status: 0, stderr: "" });
    expect(marked.stdout).toBe(`ok: watermark saved at ${file}\n  since ${SINCE_SHOWN}\n`);
    expect(readFileSync(file, "utf8")).toBe(`{"since":"${SINCE}","waiting":[]}\n`);
  });
});

describe("usage", () => {
  const every = Object.values(FORMS);
  test.each<[string[], string, string[], string[]?]>([
    [[], "no command given", every],
    [["sweep"], "unknown command 'sweep'", every],
    [
      ["upstream", "--since", "yesterday"],
      "--since needs an ISO date, got 'yesterday'",
      [FORMS.upstream],
    ],
    [["upstream", "--bogus"], "Unknown option '--bogus'", [FORMS.upstream]],
    [["upstream", "extra"], "upstream takes no argument, got 'extra'", [FORMS.upstream]],
    [["mark"], "mark takes one ISO date, the time an upstream run's mark line named", [FORMS.mark]],
    [["mark", "soon"], "mark needs an ISO date, got 'soon'", [FORMS.mark]],
    [["mark", "Dec 1 2026"], "mark needs an ISO date, got 'Dec 1 2026'", [FORMS.mark]],
    [["mark", "2026-02-30"], "mark needs an ISO date, got '2026-02-30'", [FORMS.mark]],
    [["mark", "2023-02-29"], "mark needs an ISO date, got '2023-02-29'", [FORMS.mark]],
    [
      ["mark", "2026-13-01T00:00Z"],
      "mark needs an ISO date, got '2026-13-01T00:00Z'",
      [FORMS.mark],
    ],
    [
      ["mark", SINCE, "--waiting", "widgets#3"],
      "--waiting needs owner/repo#N, got 'widgets#3'",
      [FORMS.mark],
    ],
    [["repo", "--since", "x"], "Unknown option '--since'", [FORMS.repo]],
    [
      ["repo", "--root", "/nonexistent-dir"],
      "--root /nonexistent-dir is not a directory",
      [FORMS.repo],
    ],
    [
      ["repo", "--root", "/dev/null/child"],
      "--root /dev/null/child is not a directory",
      [FORMS.repo],
    ],
    [
      ["upstream", "--since", SINCE, "--trace", "/dev/null/child"],
      "--trace /dev/null/child is not a directory",
      [FORMS.upstream],
    ],
    [
      ["upstream", "--since", SINCE, "--until", "tomorrow"],
      "--until needs an ISO date with a time, got 'tomorrow'",
      [FORMS.upstream],
    ],
    [
      ["upstream", "--since", SINCE, "--until", "2026-12-15"],
      "--until needs an ISO date with a time, got '2026-12-15'",
      [FORMS.upstream],
    ],
    [
      ["upstream", "--since", "2026-12-15T00:00:00Z", "--until", SINCE],
      `--until ${SINCE} is not after the window's start`,
      [FORMS.upstream],
      ["the window starts at 2026-12-15T00:00:00Z"],
    ],
    [
      ["upstream", "--since", "2026-12-01", "--until", SINCE],
      `--until ${SINCE} is not after the window's start`,
      [FORMS.upstream],
      ["the window starts at 2026-12-01"],
    ],
    [
      ["upstream", "--since", SINCE, "--until", "2999-01-01T00:00:00Z"],
      "--until 2999-01-01T00:00:00Z is in the future",
      [FORMS.upstream],
    ],
  ])("%j exits 2 with the usage block", (args, fact, forms, detail = []) => {
    const result = run(args, []);
    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(result.stderr).toBe(
      [
        `usage: ${fact}`,
        ...detail.map((line) => `  ${line}`),
        ...forms.flatMap(formLines),
        "next: rerun with --help",
        "",
      ].join("\n"),
    );
    expect(result.calls).toEqual([]);
  });

  test.each<[string, (path: string) => string[], string]>([
    ["--root", (path) => ["repo", "--root", path], FORMS.repo],
    ["--trace", (path) => ["upstream", "--since", SINCE, "--trace", path], FORMS.upstream],
  ])(
    "a looping link given as %s is a usage block, never a system refusal",
    (flag, argsOf, form) => {
      const loop = join(temps.dir("upstream-sweep-loop-"), "loop");
      symlinkSync("loop", loop);
      const result = run(argsOf(loop), []);
      expect(result).toMatchObject({ status: 2, stdout: "" });
      expect(result.stderr).toBe(
        [
          `usage: ${flag} ${loop} is not a directory`,
          ...formLines(form),
          "next: rerun with --help",
          "",
        ].join("\n"),
      );
      expect(result.calls).toEqual([]);
    },
  );

  test("a parser diagnostic of several lines keeps its advice as detail lines", () => {
    const result = run(["repo", "--root", "--pre-release"], []);
    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(result.stderr).toBe(
      [
        "usage: Option '--root' argument is ambiguous",
        "  Did you forget to specify the option argument for '--root'?",
        "  To specify an option argument starting with a dash use '--root=-XYZ'.",
        `  ${FORMS.repo}`,
        "next: rerun with --help",
        "",
      ].join("\n"),
    );
  });

  test("a newline inside an argument never breaks the usage block's first line", () => {
    const result = run(["mark", SINCE, "--waiting", "octo-org/a#1\nocto-org/b#2"], []);
    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(result.stderr).toBe(
      [
        "usage: --waiting needs owner/repo#N, got 'octo-org/a#1 octo-org/b#2'",
        `  ${FORMS.mark}`,
        "next: rerun with --help",
        "",
      ].join("\n"),
    );
  });

  test("a second refused argument is counted under the first, never listed", () => {
    const result = run(["repo", "octo-org/core", "octo-org/widgets", "octo-org/tools"], []);
    expect(result).toMatchObject({ status: 2, stdout: "" });
    expect(result.stderr).toBe(
      [
        "usage: repo takes no argument, got 'octo-org/core'",
        "  and 2 more arguments",
        `  ${FORMS.repo}`,
        "next: rerun with --help",
        "",
      ].join("\n"),
    );
  });

  test("--help prints the block, under 100 columns, and -h and a command's --help print the same", () => {
    const result = run(["--help"], []);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).toBe(
      [
        "usage: upstream-sweep.mts upstream [--since <iso>] [--until <iso>] [--trace <dir>]...",
        "                                   [--pre-release] [--json]",
        `       ${FORMS.repo}`,
        `       ${FORMS.mark}`,
        "  upstream         our items closed upstream since the watermark, then our forks branch by branch",
        "  repo             what the repository pins against the latest, and every upstream item it names",
        "  mark             save <iso>, the time an upstream run's mark line named, as the next watermark",
        "  --since <iso>    the window's start (default: the saved watermark)",
        "  --until <iso>    the window's end, which the mark then takes (default: the run's start)",
        "  --trace <dir>    a local tree to grep for each item, repeatable",
        "  --pre-release    a pre-release counts as shipping a fix, or as the latest",
        "  --root <dir>     the repository (default: the current directory)",
        "  --waiting <key>  an item whose fix has not shipped or was not judged, as owner/repo#N, repeatable",
        "  --json           the document instead of the lines, for upstream and repo",
        "  PYPI_URL=<url>   a PyPI mirror's JSON API (default: https://pypi.org/pypi)",
        "  --help, -h       print this block",
        "prints: upstream: the window and its control, a block per item and per fork, then the closing block",
        "        repo: each pin listed with its latest, each upstream item checked, then the closing block",
        "        mark: the closing block, with the watermark's path",
        "        upstream's and repo's closing block: ok with the counts, then the blind lines",
        "        upstream's closing block ends on the mark command, or on the two halves of a cut window",
        "exits:  0  ok, a reading taken or the watermark saved",
        "        2  usage, a wrong flag, value, path, or window, or no watermark saved and no --since",
        "        3  refused, no reading can be taken from what was read",
        "        3  broken, gh could not run or answer a needed call, or the system refused a read or write",
        "",
      ].join("\n"),
    );
    expect(result.stdout.split("\n").filter((line) => line.length > 99)).toEqual([]);
    for (const argv of [
      ["upstream", "--help"],
      ["repo", "-h"],
      ["mark", "--help"],
    ]) {
      expect(run(argv, [])).toMatchObject({ status: 0, stderr: "", stdout: result.stdout });
    }
  });
});

describe("a run that cannot go on", () => {
  test("gh missing from PATH is a broken block naming the install, exit 3", () => {
    const result = run(["upstream", "--since", SINCE], [], { PATH: "/nonexistent" });
    expect(result).toMatchObject({ status: 3, stdout: "" });
    expect(result.stderr).toMatch(
      /^broken: gh could not run\n {2}.+\nnext: install gh, then sign in with gh auth login\n$/,
    );
  });

  // bun's own PATH search skips a file it cannot execute and reports ENOENT, so the spawn the
  // system refuses is an executable that is no program: ENOEXEC, where a noexec mount gives EACCES
  test("gh on PATH that cannot execute is a broken block with the system's words, never the install step", () => {
    const bin = temps.dir("upstream-sweep-noexec-");
    writeFileSync(join(bin, "gh"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0]), { mode: 0o755 });
    const result = run(["upstream", "--since", SINCE], [], { PATH: bin });
    expect(result).toMatchObject({ status: 3, stdout: "" });
    expect(result.stderr).toMatch(
      /^broken: gh could not run\n {2}ENOEXEC: .*\nnext: fix what the error names, then run again\n$/,
    );
  });

  test.skipIf(process.getuid?.() === 0).each<[string, (child: string) => string[]]>([
    ["--root", (child) => ["repo", "--root", child]],
    ["--trace", (child) => ["upstream", "--since", SINCE, "--trace", child]],
  ])(
    "a %s directory the system refuses to look into is a broken block with the system's words, exit 3",
    (flag, argsOf) => {
      const sealed = temps.dir("upstream-sweep-sealed-");
      const child = join(sealed, "child");
      chmodSync(sealed, 0o000);
      let result: Run;
      try {
        result = run(argsOf(child), []);
      } finally {
        chmodSync(sealed, 0o755);
      }
      expect(result).toMatchObject({ status: 3, stdout: "" });
      // the system's words name the path, which the wrap may carry onto a second line
      expect(result.stderr).toStartWith(
        `broken: ${flag} ${child} could not be read\n  EACCES: permission denied, stat`,
      );
      expect(result.stderr).toEndWith(
        `'${child}'\nnext: fix what the error names, then run again\n`,
      );
      expect(result.calls).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    "a --trace file the system refuses to read is a broken block naming it, exit 3, never a zero",
    () => {
      const root = join(temps.dir("upstream-sweep-trace-"), "dotfiles");
      mkdirSync(root);
      const sealed = join(root, "sealed.md");
      writeFileSync(sealed, "see octo-org/widgets#12\n");
      chmodSync(sealed, 0o000);
      const plan = [
        LOGIN,
        search("prs", SINCE, 1000, [itemRow(WIDGETS, 12, "a fix", "2026-12-18T09:00:00Z", "pr")]),
        search("issues", SINCE, 1000, []),
      ];
      let result: Run;
      try {
        result = run(["upstream", "--since", SINCE, "--trace", root], plan);
      } finally {
        chmodSync(sealed, 0o644);
      }
      expect(result).toMatchObject({ status: 3, stdout: "" });
      expect(result.stderr).toStartWith(
        "broken: dotfiles/sealed.md cannot be read\n  EACCES: permission denied, open",
      );
      expect(result.stderr).toEndWith(
        `'${sealed}'\nnext: fix what the error names, then run again\n`,
      );
      expectConversation(result, plan);
    },
  );

  test("an account gh cannot name is a broken block with gh's own words, exit 3", () => {
    const plan: PlannedCall[] = [
      {
        args: LOGIN.args,
        status: 1,
        stderr: "gh: To get started with GitHub CLI, please run:  gh auth login\n",
      },
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result).toMatchObject({ status: 3, stdout: "" });
    expect(result.stderr).toBe(
      [
        "broken: gh cannot name the signed-in account",
        "  gh: To get started with GitHub CLI, please run:  gh auth login",
        "next: sign in with gh auth login",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a search gh cannot answer is a broken block with every line gh wrote, exit 3", () => {
    const plan: PlannedCall[] = [
      LOGIN,
      {
        ...search("prs", SINCE, 1000, []),
        status: 1,
        stdout: "",
        stderr: "gh: Resource not accessible by integration (HTTP 403)\nrate limit exceeded\n",
      },
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result).toMatchObject({ status: 3, stdout: "" });
    expect(result.stderr).toBe(
      [
        "broken: gh search prs failed",
        "  gh: Resource not accessible by integration (HTTP 403)",
        "  rate limit exceeded",
        "next: fix what gh names, then run again",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });
});
