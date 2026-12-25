import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { fakeGh, type PlannedCall } from "../../helpers/fake-gh";
import { tempDirs } from "../../helpers/temp-dirs";

// What would drift silently: the conversation the `upstream` command holds with gh (which search, which
// view, which compare, in which order), the close reason and ship state it derives from the replies,
// the control behind an empty window, and the watermark contract. Every case runs the real entry
// point against a stub gh whose plan is the whole conversation. Replies are hand-written in the
// shapes gh documents, for invented repositories and an invented account; the five specimen
// shapes (shipped, backported, pre-release only, superseded, not planned) are hand-written.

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

/** Runs of spaces collapsed, so a table row can be matched without its padding. */
function squeezed(text: string): string {
  return text.replace(/ {2,}/g, " ");
}

function search(
  kind: "prs" | "issues",
  since: string | null,
  limit: number,
  rows: unknown[],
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
  if (since !== null) args.push(`--closed=>=${since}`);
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

/** The five specimens as one window: shipped, backported, pre-release only, superseded, and not planned. */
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

describe("the upstream command over a window with the five specimens", () => {
  test("reads each close reason, each ship state, the traces, and the forks", () => {
    const plan = specimens();
    const trace = dotfiles();
    const result = run(["upstream", "--since", SINCE, "--trace", trace], plan);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const text = squeezed(result.stdout);
    for (const line of [
      "control: the window itself read 6 item(s)",
      `${WIDGETS} #12 (pr) 2026-12-20 10:00 merged into main v2.0.0 (contains it, 2026-12-22 15:00) code 1, local 1`,
      `${GADGETS} #7 (pr) 2026-12-18 09:00 merged into dev 1.4.2 (named in notes, 2026-12-21 12:00) code 0, local 0`,
      `${LAMPS} #3 (pr) 2026-12-16 08:00 merged into main pre-release only: v4.0.1-beta2 code 0, local 0`,
      `${TOOLS} #9 (pr) 2026-12-10 20:18 closed, not merged, by octo-maintainer - code ?, local 0`,
      `${WIDGETS} #20 (issue) 2026-12-19 11:00 completed by #21 v2.0.0 (contains it, 2026-12-22 15:00) code ?, local 0`,
      `${TOOLS} #30 (issue) 2026-12-05 01:00 not planned - code ?, local 0`,
      `${WIDGETS}#12: draw the provider row once`,
      " example-user/dotfiles: scripts/setup.sh",
      " dotfiles/steps.sh:1: rm -f rows.cache # octo-org/widgets#12 drew the row twice",
      ` references https://github.com/${TOOLS}/pull/10\n references https://github.com/${TOOLS}/issues/11`,
      "example-user/widgets octo-org/widgets 3 2 1 0 passed",
      "example-user/widgets at 0 ahead: fix-12; main is the default branch and stays",
      `code search throttled at ${TOOLS}#9; later items were not searched`,
      "); once the report is accepted: upstream-sweep.mts mark 20",
      " --waiting owner/repo#N for each item whose fix has not shipped",
    ]) {
      expect(text).toContain(line);
    }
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
      start: "<start>",
      control: "the window itself read 6 item(s)",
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
      blind: [`code search throttled at ${TOOLS}#9; later items were not searched`],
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
    expect(result.stdout).toContain(
      "control: passed: the same search with no date found 1 item(s), so the empty window is evidence\n\nnothing of ours closed upstream in the window\n\nforks\nnone\n",
    );
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("is blind when the control search finds nothing either, exit 3", () => {
    const plan = [...empty, search("prs", null, 1, []), search("issues", null, 1, [])];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.stderr).toContain("the same search with no date read nothing either");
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
    expect(first.stderr).toContain(
      `no watermark saved at ${join(state, "upstream-sweep", "watermark.json")}`,
    );
    expect(first.calls).toEqual([]);

    const marked = run(["mark", SINCE], [], { XDG_STATE_HOME: state });
    expect(marked).toMatchObject({ status: 0, stderr: "" });
    expect(marked.stdout).toBe(
      `watermark: ${SINCE} saved at ${join(state, "upstream-sweep", "watermark.json")}\n`,
    );
    expect(readFileSync(join(state, "upstream-sweep", "watermark.json"), "utf8")).toBe(
      `{"since":"${SINCE}","waiting":[]}\n`,
    );

    const plan = [...emptyWindow(), NO_FORKS];
    const next = run(["upstream"], plan, { XDG_STATE_HOME: state });
    expect(next.status).toBe(0);
    expect(next.stdout).toContain("window: closed since 2026-12-01 00:00");
    expectConversation(next, plan);
  });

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
    expect(edited.stderr).toContain('got {"since": "Dec 1 2026", "waiting": []}');
    const result = run(["upstream"], [], { XDG_STATE_HOME: state });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      'expected {"since": "<iso date>", "waiting": ["owner/repo#12", ...]}, got {"since": 5}',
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
    const text = squeezed(result.stdout);
    expect(text).toContain(
      "example-user/widgets octo-org/widgets 2 0 0 2 failed: the control compare read 0 ahead",
    );
    expect(text).not.toContain("at 0 ahead");
    expect(text).toContain(
      "blind:\n fork example-user/widgets: failed: the control compare read 0 ahead, so zeros are not evidence",
    );
    expectConversation(result, plan);
  });

  test("a fork list that cannot be read is unread, never an empty list", () => {
    const plan = [
      ...emptyWindow(),
      { args: FORK_LIST_ARGS, status: 1, stderr: "gh: Internal Server Error (HTTP 500)\n" },
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("forks\nunread: the fork list was not readable\n");
    expect(result.stdout).toContain(
      "blind:\n  the fork list was not readable (gh repo list --fork)",
    );
    const asJson = run(["upstream", "--since", SINCE, "--json"], plan);
    expect(JSON.parse(asJson.stdout).forks).toBeNull();
    expectConversation(result, plan);
  });

  test("a fork whose default branch cannot be read is unread, so no zero is listed", () => {
    const plan = [
      ...emptyWindow(),
      FORK_LIST,
      {
        args: ["api", "repos/example-user/widgets"],
        stdout: JSON.stringify({ parent: { full_name: WIDGETS, default_branch: "main" } }),
      },
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    const text = squeezed(result.stdout);
    expect(text).toContain(
      "example-user/widgets octo-org/widgets unread 0 0 0 failed: the fork's default branch was not readable",
    );
    expect(text).not.toContain("at 0 ahead");
    expect(text).toContain(
      "blind:\n fork example-user/widgets: failed: the fork's default branch was not readable, so no zero can be told from it",
    );
    expectConversation(result, plan);
  });

  test("a branch whose compare fails is unread, and the fork's blind line names it", () => {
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
    const text = squeezed(result.stdout);
    expect(text).toContain("example-user/widgets octo-org/widgets 2 1 0 1 passed");
    expect(text).toContain(
      "blind:\n fork example-user/widgets: 1 branch(es) not compared: topic (gh: Internal Server Error (HTTP 500))",
    );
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
    expect(squeezed(result.stdout)).toContain(
      "example-user/widgets octo-org/widgets 2 1 1 0 passed",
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
    expect(squeezed(result.stdout)).toContain(
      "example-user/widgets octo-org/widgets 2 1 1 0 passed",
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
    expect(squeezed(result.stdout)).toContain(
      "example-user/widgets at 0 ahead: only rel#1, the default branch, which stays",
    );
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
    expect(squeezed(result.stdout)).toContain(
      "example-user/widgets at 0 ahead: main; master is the default branch and stays",
    );
    expectConversation(result, plan);
  });
});

/** A window holding one closed issue, widgets#20, completed by the pull request `ref` names. */
function completedIssue(ref: Record<string, unknown>): PlannedCall[] {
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
        closedByPullRequestsReferences: [ref],
      }),
    },
  ];
}

describe("a closing pull request", () => {
  test("in another repository is read there, and its releases answer for the fix", () => {
    const core = "octo-org/widgets-core";
    const sha = "e".repeat(40);
    const plan = [
      ...completedIssue({
        url: `https://github.com/${core}/pull/5`,
        number: 5,
        repository: { name: "widgets-core", owner: { login: "octo-org" } },
      }),
      prView(`https://github.com/${core}/pull/5`, merged("2026-12-19T10:00:00Z", sha, "main")),
      releases(core, [{ tag: "v3.1.0", at: "2026-12-21T00:00:00Z" }]),
      compare(core, sha, "v3.1.0", "ahead"),
      codeSearch(WIDGETS, 20, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(squeezed(result.stdout)).toContain(
      `${WIDGETS} #20 (issue) 2026-12-19 11:00 completed by ${core}#5 v3.1.0 (contains it, 2026-12-21 00:00) code 0, local -`,
    );
    expectConversation(result, plan);
  });

  test("that merged with no merge commit named keeps the issue completed, with the shipping blind", () => {
    const plan = [
      ...completedIssue({
        url: `https://github.com/${WIDGETS}/pull/21`,
        number: 21,
        repository: { name: "widgets", owner: { login: "octo-org" } },
      }),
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
    const text = squeezed(result.stdout);
    expect(text).toContain(
      `completed by #21 blind: closing pull request ${WIDGETS}#21 merged, but~`,
    );
    expect(text).toContain(
      `blind:\n ${WIDGETS}#20: closing pull request ${WIDGETS}#21 merged, but GitHub names no merge commit to compare against the releases`,
    );
    expectConversation(result, plan);
  });

  test("that cannot be read is said so in the row and in a blind line, never shown as unmerged", () => {
    const plan = [
      ...completedIssue({
        url: `https://github.com/${WIDGETS}/pull/21`,
        number: 21,
        repository: { name: "widgets", owner: { login: "octo-org" } },
      }),
      {
        args: ["pr", "view", `https://github.com/${WIDGETS}/pull/21`, "--json", VIEW_FIELDS],
        ...NOT_FOUND,
      },
      codeSearch(WIDGETS, 20, { stdout: "[]" }),
      NO_FORKS,
    ];
    const result = run(["upstream", "--since", SINCE], plan);
    expect(result.status).toBe(0);
    const text = squeezed(result.stdout);
    expect(text).toContain(
      `${WIDGETS} #20 (issue) 2026-12-19 11:00 completed by #21 (unreadable) - code 0, local -`,
    );
    expect(text).toContain(
      `blind:\n ${WIDGETS}#20: closing pull request ${WIDGETS}#21 could not be read (gh: Not Found (HTTP 404))`,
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
    expect(squeezed(result.stdout)).toContain(
      `${GADGETS} #7 (pr) 2026-12-18 09:00 merged into dev 1.4.2 (named in notes, 2026-12-21 12:00)`,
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
    const text = squeezed(result.stdout);
    expect(text).toContain("merged into main v2.0.1 (contains it, 2026-12-22 00:00)");
    expect(text).toContain(
      `blind:\n ${WIDGETS}#12: not readable: compare of v2.0.0; a later release answered`,
    );
    expectConversation(result, plan);
  });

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
    expect(squeezed(result.stdout)).toContain(
      `blind:\n ${WIDGETS}#12: not readable: compare of v2.0.1; 1 more after the first 10 were not compared`,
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
    const text = squeezed(result.stdout);
    expect(text).toContain(
      "merged, merge commit unread blind: the pull request merged, but GitHub names no merge c~",
    );
    expect(text).toContain(
      `blind:\n ${WIDGETS}#12: the pull request merged, but GitHub names no merge commit to compare against the releases`,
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
    expect(result.stdout).not.toContain("pre-release only");
    expect(result.stdout).toContain(
      `blind:\n  ${LAMPS}#3: the stable release list was read in part: its 30 rows are all after the merge, so older ones were not read; v1.1.0-nightly.1, a pre-release, contains it`,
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
      `blind:\n  ${LAMPS}#3: the stable release list was read in part: its 30 rows are all after the merge, so older ones were not read; the 10 compared do not contain it, and 20 more were not compared`,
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
    expect(squeezed(result.stdout)).toContain("merged into dev pre-release only: v4.0.1-beta2");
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
    const text = squeezed(result.stdout);
    expect(text).toContain("merged into dev 1.4.3 (contains it, 2026-12-23 12:00)");
    expect(text).toContain(
      `blind:\n ${GADGETS}#7: not readable: notes of 1.4.2; a later release answered`,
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
    expect(squeezed(result.stdout)).toContain("merged into main pre-release only: v2.1.0-beta1");
    expect(result.stdout).not.toContain("blind:");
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
    expect(squeezed(result.stdout)).toContain(
      "merged into main v2.0.0 (contains it, 2026-12-19 00:00)",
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
    expect(squeezed(bare.stdout)).toContain("merged into main no releases: ships from main");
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
      `blind:\n  ${WIDGETS}#12: gh release list --repo ${WIDGETS} (all) failed; also not readable: compare of v2.0.0`,
    );
    expectConversation(result, failing);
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
    expect(squeezed(result.stdout)).toContain(
      "merged into main blind: 11 releases after the merge",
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
    expect(squeezed(result.stdout)).toContain(
      `merged into main blind: gh release list --repo ${WIDGETS} (all) failed`,
    );
    expectConversation(result, plan);
  });

  test("past the cap on the stable list alone, a whole list that fails leaves the blind verdict standing", () => {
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
    expect(squeezed(result.stdout)).toContain(
      "merged into main blind: 12 releases after the merge",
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
    expect(squeezed(result.stdout)).toContain("merged into main pre-release only: v2.0-beta1");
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
    expect(squeezed(result.stdout)).toContain(
      "merged into main v4.0.1 (contains it, 2026-12-23 00:00)",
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
    expect(squeezed(result.stdout)).toContain(
      `${LAMPS} #3 (pr) 2026-12-18 09:00 merged into main v4.0.1-beta2 (contains it, 2026-12-19 00:00)`,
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
    const text = squeezed(result.stdout);
    expect(text).toContain("merged into main blind: 11 releases after the merge");
    expect(text).toContain(
      `blind:\n ${WIDGETS}#12: 11 releases after the merge; the first 10 compared do not contain it`,
    );
    expectConversation(result, plan);
  });
});

describe("a read that failed", () => {
  test("an item whose view fails is an unreadable row and a blind line", () => {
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
    const text = squeezed(result.stdout);
    expect(text).toContain("unreadable: gh: Internal Server Error (HTTP 500) - code 0, local -");
    expect(text).toContain(
      `blind:\n ${WIDGETS}#12: the view could not be read (gh: Internal Server Error (HTTP 500)); keep it in --waiting`,
    );
    expectConversation(result, plan);
  });

  test("an issue whose view fails is an unreadable row and a blind line", () => {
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
    const text = squeezed(result.stdout);
    expect(text).toContain(
      `${TOOLS} #30 (issue) 2026-12-05 01:00 unreadable: gh: Internal Server Error (HTTP 500)`,
    );
    expect(result.stdout).toContain(
      `blind:\n  ${TOOLS}#30: the view could not be read (gh: Internal Server Error (HTTP 500)); keep it in --waiting\n\nrun started`,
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
    expect(squeezed(result.stdout)).toContain(
      `${TOOLS} #30 (issue) 2026-12-05 01:00 reopened since the search - code ?, local -`,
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
    expect(squeezed(result.stdout)).toContain(
      `${WIDGETS} #12 (pr) 2026-12-18 09:00 reopened since the search - code ?, local -`,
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
    expect(squeezed(result.stdout)).toContain("code 20, local -");
    expect(result.stdout).toContain(
      `blind:\n  code search for ${WIDGETS}#12 returned its cap of 20 files; more may name it`,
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
    expect(squeezed(result.stdout)).toContain(
      `${TOOLS} #9 (pr) 2026-12-10 20:18 unreadable: the timeline could not be read`,
    );
    expect(result.stdout).toContain(
      `blind:\n  ${TOOLS}#9: the timeline could not be read (gh: Internal Server Error (HTTP 500)); keep it in --waiting\n\nrun started`,
    );
    expectConversation(result, plan);
  });

  test.each<[string, string]>([
    ["NOT_PLANNED", "not planned"],
    ["DUPLICATE", "duplicate"],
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
      const text = squeezed(result.stdout);
      expect(text).toContain(`${TOOLS} #30 (issue) 2026-12-05 01:00 ${shown} - code 0, local -`);
      expect(text).toContain(`${TOOLS}#30: telemetry on by default\n references unread`);
      expect(text).toContain(
        `blind:\n ${TOOLS}#30: the timeline could not be read (gh: Internal Server Error (HTTP 500))`,
      );
      expect(text).not.toContain("keep it in --waiting");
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
    expect(marked.stdout).toBe(`watermark: ${SINCE} saved at ${file}, waiting on ${LAMPS}#3\n`);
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
    expect(squeezed(next.stdout)).toContain(
      `${LAMPS} #3 (pr, carried) 2026-12-16 08:00 merged into main v4.0.1 (contains it, 2026-12-23 00:00) code 0, local -`,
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
    expect(squeezed(next.stdout)).toContain(
      `${LAMPS} #3 (pr) 2026-12-16 08:00 merged into main v4.0.1`,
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
      `blind:\n  ${LAMPS}#3, carried from the watermark, could not be read (gh: Not Found (HTTP 404)); keep it in --waiting`,
    );
    expectConversation(result, plan);
  });

  test("a waiting item that is open again is a blind line, not a row", () => {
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
      `blind:\n  ${LAMPS}#3, carried from the watermark, is open again`,
    );
    expectConversation(result, plan);
  });

  test("a relative XDG_STATE_HOME is ignored, so the watermark never lands inside a checkout", () => {
    const home = temps.dir("upstream-sweep-home-");
    const file = join(home, ".local", "state", "upstream-sweep", "watermark.json");
    const marked = run(["mark", SINCE], [], { XDG_STATE_HOME: "relative/state", HOME: home });
    expect(marked).toMatchObject({ status: 0, stderr: "" });
    expect(marked.stdout).toBe(`watermark: ${SINCE} saved at ${file}\n`);
    expect(readFileSync(file, "utf8")).toBe(`{"since":"${SINCE}","waiting":[]}\n`);
  });
});

describe("usage", () => {
  test.each<[string[], string]>([
    [[], "give a command: upstream, repo, or mark"],
    [["sweep"], "unknown command 'sweep'"],
    [["upstream", "--since", "yesterday"], "--since needs an ISO date, got 'yesterday'"],
    [["upstream", "--bogus"], "--bogus"],
    [["mark"], "mark takes one ISO date"],
    [["mark", "soon"], "mark needs an ISO date, got 'soon'"],
    [["mark", "Dec 1 2026"], "mark needs an ISO date, got 'Dec 1 2026'"],
    [["mark", "2026-02-30"], "mark needs an ISO date, got '2026-02-30'"],
    [["mark", "2023-02-29"], "mark needs an ISO date, got '2023-02-29'"],
    [["mark", "2026-13-01T00:00Z"], "mark needs an ISO date, got '2026-13-01T00:00Z'"],
    [["mark", SINCE, "--waiting", "widgets#3"], "--waiting needs owner/repo#N, got 'widgets#3'"],
    [["repo", "--since", "x"], "--since"],
    [["repo", "--root", "/nonexistent-dir"], "--root /nonexistent-dir: not a directory"],
  ])("%j exits 2 with the usage block", (args, reason) => {
    const result = run(args, []);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(reason);
    expect(result.stderr).toContain("\n\nusage: upstream-sweep.mts upstream");
    expect(result.calls).toEqual([]);
  });

  test("--help after a command prints the usage block too", () => {
    const result = run(["upstream", "--help"], []);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout.startsWith("usage: upstream-sweep.mts upstream")).toBe(true);
    expect(run(["repo", "-h"], []).stdout).toBe(result.stdout);
    expect(run(["mark", "--help"], []).stdout).toBe(result.stdout);
  });
});
