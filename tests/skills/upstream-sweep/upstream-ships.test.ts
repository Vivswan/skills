// Contract tests for where an item ships: a closing pull request read for an issue, and the release
// that contains a merge or names it, under the compare cap and with --pre-release. The harness is
// tests/helpers/upstream-scenario.ts, shared with upstream.test.ts and upstream-failures.test.ts.

import { describe, expect, test } from "bun:test";
import type { PlannedCall } from "../../helpers/fake-gh";
import {
  codeSearch,
  compare,
  expectConversation,
  GADGETS,
  ISSUE_FIELDS,
  itemRow,
  LAMPS,
  LOGIN,
  merged,
  mergedPr,
  NO_FORKS,
  NOT_FOUND,
  preReleases,
  prView,
  RELEASE_FIELDS,
  type ReleaseRow,
  releases,
  SHA3,
  SHA7,
  SHA12,
  SHA21,
  SINCE,
  search,
  upstreamHarness,
  VIEW_FIELDS,
  WIDGETS,
} from "../../helpers/upstream-scenario";

const { run } = upstreamHarness();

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
