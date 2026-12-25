// Contract tests for the upstream command's run: the window with the six specimens, an empty window
// and its control, the watermark, the forks, a search at its cap, a window under --until, and the
// waiting list. The harness is tests/helpers/upstream-scenario.ts, shared with upstream-ships.test.ts
// and upstream-failures.test.ts.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderUpstream } from "../../../skills/upstream-sweep/scripts/sweep/lines.mts";
import { sweepUpstream } from "../../../skills/upstream-sweep/scripts/sweep/upstream.mts";
import type { PlannedCall } from "../../helpers/fake-gh";
import {
  bounded,
  codeSearch,
  compare,
  emptyWindow,
  expectConversation,
  FORK_LIST,
  FORK_LIST_ARGS,
  FORMS,
  formLines,
  GADGETS,
  ISSUE_FIELDS,
  itemRow,
  LAMPS,
  LOGIN,
  MARK_NEXT,
  merged,
  NO_FORKS,
  NOT_FOUND,
  plannedGh,
  prView,
  type Run,
  releases,
  SHA3,
  SHA7,
  SHA12,
  SHA21,
  SINCE,
  SINCE_SHOWN,
  START,
  search,
  specimens,
  TOOLS,
  upstreamHarness,
  WIDGETS,
} from "../../helpers/upstream-scenario";

const { temps, run, dotfiles } = upstreamHarness();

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
