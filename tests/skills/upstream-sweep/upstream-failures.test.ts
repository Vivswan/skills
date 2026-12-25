// Contract tests for what the upstream command says when something fails: a read that failed and its
// blind line, the usage block a wrong argument gets, and the broken block of a run that cannot go on.
// The harness is tests/helpers/upstream-scenario.ts, shared with upstream.test.ts and
// upstream-ships.test.ts.

import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PlannedCall } from "../../helpers/fake-gh";
import {
  codeSearch,
  compare,
  expectConversation,
  FORMS,
  formLines,
  ISSUE_FIELDS,
  itemRow,
  LOGIN,
  mergedPr,
  NO_FORKS,
  prView,
  type Run,
  releases,
  SHA12,
  SINCE,
  search,
  TOOLS,
  upstreamHarness,
  VIEW_FIELDS,
  WIDGETS,
} from "../../helpers/upstream-scenario";

const { temps, run } = upstreamHarness();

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
