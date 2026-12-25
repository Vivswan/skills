import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { fakeGh, type PlannedCall } from "../../helpers/fake-gh";
import { tempDirs } from "../../helpers/temp-dirs";

// What would drift silently: the conversation the command holds with gh (which endpoint reads a
// setting, which write switches it off, that every write is read back), and the verdict it draws
// from the readings. Every case runs the real entry point against a stub gh whose plan is the whole
// expected conversation, so an extra, missing, or reordered call fails the case. Replies are
// hand-written in the shapes the REST endpoints and gh's piped output document, for invented
// repositories.

/** The command under test, run as the real entry point. */
const SCRIPT = join(ROOT, "skills", "pr-and-issue-discipline", "scripts", "fork-upstream.mts");

/** The invented upstream repository. */
const UPSTREAM = "octo-org/widgets";

/** The invented account's fork of it. */
const FORK = "example-user/widgets";

/** gh's reply for an endpoint that answers 404. */
const NOT_FOUND = { status: 1, stderr: "gh: Not Found (HTTP 404)\n" };

/** The retry case's own timeout, long enough for the clone's second attempt a second after the first. */
const RETRY_TIMEOUT_MS = 15_000;

/** The scratch directories each case makes, removed when the file ends. */
const temps = tempDirs();

/** The login read that starts an --all run, before the fork list. */
const LOGIN: PlannedCall = { args: ["api", "user", "--jq", ".login"], stdout: "example-user\n" };

/** The clone waits until every setting is confirmed off, so --clone=false here. */
const FORK_CALL = ["repo", "fork", UPSTREAM, "--default-branch-only", "--clone=false"];

/** Piped, gh prints a new fork's URL on stdout. */
const CREATED: PlannedCall = { args: FORK_CALL, stdout: `https://github.com/${FORK}\n` };

/** Piped, gh prints an old fork's name on stderr. */
const EXISTS: PlannedCall = { args: FORK_CALL, stderr: `${FORK} already exists\n` };

/** The actions read of a fork whose Actions are on. */
const ACTIONS_ON: PlannedCall = {
  args: ["api", `repos/${FORK}/actions/permissions`],
  stdout: '{"enabled":true,"allowed_actions":"all"}',
};

/** The actions read of a fork whose Actions are off. */
const ACTIONS_OFF: PlannedCall = {
  args: ["api", `repos/${FORK}/actions/permissions`],
  stdout: '{"enabled":false}',
};

/** The write that switches Actions off. */
const ACTIONS_WRITE: PlannedCall = {
  args: ["api", "-X", "PUT", `repos/${FORK}/actions/permissions`, "-F", "enabled=false"],
};

/** The report lines of the three endpoints the fixtures leave off. */
const REST_OFF_LINES = [
  "  dependabot alerts: already off",
  "  dependabot security updates: already off",
  "  pages: none",
];

/** The report lines of a fork with every setting already off. */
const ALL_OFF_LINES = [
  "  actions: already off",
  "  issues: already off",
  "  wiki: already off",
  "  projects: already off",
  "  discussions: already off",
  ...REST_OFF_LINES,
];

type Flags = Partial<
  Record<"has_issues" | "has_wiki" | "has_projects" | "has_discussions", boolean>
>;

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: string[][];
}

/** The repository document of the fork, every feature off unless `flags` says otherwise. */
function repository(flags: Flags = {}, parent: string = UPSTREAM, fork: string = FORK): string {
  return JSON.stringify({
    full_name: fork,
    fork: true,
    parent: { full_name: parent },
    has_issues: false,
    has_wiki: false,
    has_projects: false,
    has_discussions: false,
    ...flags,
  });
}

function read(path: string, reply: Partial<PlannedCall>, fork: string = FORK): PlannedCall {
  return { args: ["api", `repos/${fork}/${path}`], ...reply };
}

function patch(field: string): PlannedCall {
  return { args: ["api", "-X", "PATCH", `repos/${FORK}`, "-F", `${field}=false`], stdout: "{}" };
}

/** The reads of the three endpoints the fixtures leave off, in the order the settings table runs them. */
function restOff(fork: string = FORK): PlannedCall[] {
  return [
    read("vulnerability-alerts", NOT_FOUND, fork),
    read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }, fork),
    read("pages", NOT_FOUND, fork),
  ];
}

/** An existing fork with everything off: the conversation after the fork call. */
function quiet(fork: string = FORK, parent: string = UPSTREAM): PlannedCall[] {
  return [
    { args: ["api", `repos/${fork}`], stdout: repository({}, parent, fork) },
    read("actions/permissions", { stdout: '{"enabled":false}' }, fork),
    ...restOff(fork),
  ];
}

function run(args: string[], plan: PlannedCall[]): Run {
  const gh = fakeGh(temps.dir("fork-upstream-"), plan);
  const proc = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...gh.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr, calls: gh.calls() };
}

/** The whole conversation: the calls made are the plan's, in order, each used once. */
function expectConversation(result: Run, plan: PlannedCall[]): void {
  expect(result.calls).toEqual(plan.map((call) => [...call.args]));
}

describe("a new fork", () => {
  // Actions, wiki, and projects on; issues and discussions off. Every write is followed by a fresh
  // read of the endpoint it wrote, and the four feature flags share the repository read, which only
  // a PATCH of the repository forgets.
  const plan: PlannedCall[] = [
    CREATED,
    { args: ["api", `repos/${FORK}`], stdout: repository({ has_wiki: true, has_projects: true }) },
    ACTIONS_ON,
    ACTIONS_WRITE,
    ACTIONS_OFF,
    patch("has_wiki"),
    { args: ["api", `repos/${FORK}`], stdout: repository({ has_projects: true }) },
    patch("has_projects"),
    { args: ["api", `repos/${FORK}`], stdout: repository() },
    ...restOff(),
  ];

  test("forks with the default branch only, switches each setting off, reads each back", () => {
    const result = run([UPSTREAM], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout.split("\n")).toEqual([
      `fork ${UPSTREAM} -> ${FORK}: created`,
      "  actions: on, switched off, read back off",
      "  issues: already off",
      "  wiki: on, switched off, read back off",
      "  projects: on, switched off, read back off",
      "  discussions: already off",
      ...REST_OFF_LINES,
      `HARDENED ${FORK}`,
      "",
    ]);
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("--json carries the same readings as a document", () => {
    const result = run([UPSTREAM, "--json"], plan);
    expect(result.status).toBe(0);
    const document = JSON.parse(result.stdout);
    const already = { state: "off", how: "already off" };
    const switched = { state: "off", how: "switched off" };
    expect(document).toEqual({
      verdict: "hardened",
      forks: [
        {
          upstream: UPSTREAM,
          fork: FORK,
          created: true,
          note: null,
          clone: null,
          verdict: "hardened",
          settings: [
            { name: "actions", ...switched },
            { name: "issues", ...already },
            { name: "wiki", ...switched },
            { name: "projects", ...switched },
            { name: "discussions", ...already },
            { name: "dependabot alerts", ...already },
            { name: "dependabot security updates", ...already },
            { name: "pages", ...already },
          ],
        },
      ],
    });
    expectConversation(result, plan);
  });

  test("with Dependabot on switches alerts and security updates off through their DELETE calls", () => {
    const plan: PlannedCall[] = [
      CREATED,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_OFF,
      read("vulnerability-alerts", { stdout: "" }),
      { args: ["api", "-X", "DELETE", `repos/${FORK}/vulnerability-alerts`] },
      read("vulnerability-alerts", NOT_FOUND),
      read("automated-security-fixes", { stdout: '{"enabled":true,"paused":false}' }),
      { args: ["api", "-X", "DELETE", `repos/${FORK}/automated-security-fixes`] },
      read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }),
      read("pages", NOT_FOUND),
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      [
        "  dependabot alerts: on, switched off, read back off",
        "  dependabot security updates: on, switched off, read back off",
        "  pages: none",
        `HARDENED ${FORK}`,
      ].join("\n"),
    );
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test(
    "--clone retries the clone of a fork made seconds ago, then reads gh's default repository back",
    () => {
      const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
      const plan: PlannedCall[] = [
        CREATED,
        ...quiet(),
        {
          args: ["repo", "clone", FORK, dir],
          status: 1,
          stderr: "fatal: remote error: upload-pack: not our ref\n",
        },
        { args: ["repo", "clone", FORK, dir], mkdir: dir },
        { args: ["repo", "set-default", "--view"], cwd: dir, stdout: "Octo-Org/Widgets\n" },
      ];
      const result = run([UPSTREAM, "--clone", dir], plan);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(
        `  clone: ${dir}, gh default repository read back Octo-Org/Widgets\nHARDENED ${FORK}\n`,
      );
      expect(result.status).toBe(0);
      expectConversation(result, plan);
    },
    RETRY_TIMEOUT_MS,
  );

  test("--clone stops retrying once the clone left a directory, and reports git's last line", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan: PlannedCall[] = [
      CREATED,
      ...quiet(),
      {
        args: ["repo", "clone", FORK, dir],
        status: 1,
        stderr: "Cloning into 'widgets'...\nfatal: unable to access the upstream remote\n",
        mkdir: dir,
      },
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir} failed: fatal: unable to access the upstream remote\nBROKEN ${FORK}: clone\n`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });
});

describe("an existing fork", () => {
  test("with everything off writes nothing", () => {
    const plan = [EXISTS, ...quiet()];
    const result = run([UPSTREAM], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout.split("\n")).toEqual([
      `fork ${UPSTREAM} -> ${FORK}: exists`,
      ...ALL_OFF_LINES,
      `HARDENED ${FORK}`,
      "",
    ]);
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("named differently from the upstream is read under the name gh prints", () => {
    // Security updates answer 404 here: GitHub's shape for a repository with them disabled.
    const renamed = "example-user/renamed";
    const rest = restOff(renamed);
    rest[1] = read("automated-security-fixes", NOT_FOUND, renamed);
    const plan = [
      { args: FORK_CALL, stderr: `${renamed} already exists\n` },
      { args: ["api", `repos/${renamed}`], stdout: repository({}, UPSTREAM, renamed) },
      read("actions/permissions", { stdout: '{"enabled":false}' }, renamed),
      ...rest,
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(`fork ${UPSTREAM} -> ${renamed}: exists\n`);
    expect(result.stdout).toContain("  dependabot security updates: already off\n");
    expect(result.stdout).toContain(`HARDENED ${renamed}\n`);
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("that is archived is named and left alone, like under --all", () => {
    const archived = JSON.parse(repository()) as Record<string, unknown>;
    archived.archived = true;
    const plan = [EXISTS, { args: ["api", `repos/${FORK}`], stdout: JSON.stringify(archived) }];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toBe(`fork ${FORK}: archived, left alone\n`);
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("that is archived with --clone asked is broken, naming the unarchive command", () => {
    const archived = JSON.parse(repository()) as Record<string, unknown>;
    archived.archived = true;
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan = [EXISTS, { args: ["api", `repos/${FORK}`], stdout: JSON.stringify(archived) }];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stdout).toBe(
      `fork ${FORK}: archived, so it cannot be hardened and ${dir} was not cloned; run: gh repo unarchive ${FORK}\n`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("with Pages on and --clone asked skips the clone, so a retry after fixing Pages can make it", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_OFF,
      read("vulnerability-alerts", NOT_FOUND),
      read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }),
      read("pages", { stdout: '{"html_url":"https://example-user.github.io/widgets/"}' }),
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stdout).toContain(
      `  clone: ${dir} skipped: pages not confirmed off\nNOT HARDENED ${FORK}: pages\n`,
    );
    expect(result.status).toBe(1);
    expectConversation(result, plan);
    const json = run([UPSTREAM, "--clone", dir, "--json"], plan);
    expect(JSON.parse(json.stdout).forks[0].clone).toEqual({
      kind: "skipped",
      dir,
      why: "pages not confirmed off",
    });
  });

  test("with Pages on is not hardened: the line carries the command, the exit is 1", () => {
    const plan = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_OFF,
      read("vulnerability-alerts", NOT_FOUND),
      read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }),
      read("pages", { stdout: '{"html_url":"https://example-user.github.io/widgets/"}' }),
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toContain(
      `  pages: on at https://example-user.github.io/widgets/, left alone; turn it off: gh api -X DELETE repos/${FORK}/pages\n` +
        `NOT HARDENED ${FORK}: pages\n`,
    );
    expect(result.status).toBe(1);
    expectConversation(result, plan);
  });

  test("--clone of a fork that existed is tried once, and a failure is broken", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan = [
      EXISTS,
      ...quiet(),
      {
        args: ["repo", "clone", FORK, dir],
        status: 1,
        stderr: "fatal: destination path 'widgets' already exists and is not an empty directory.\n",
      },
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir} failed: fatal: destination path 'widgets' already exists and is not an empty directory.\nBROKEN ${FORK}: clone\n`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("--clone whose default repository reads back wrong is broken, naming the command", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan = [
      EXISTS,
      ...quiet(),
      { args: ["repo", "clone", FORK, dir], mkdir: dir },
      { args: ["repo", "set-default", "--view"], cwd: dir, stdout: `${FORK}\n` },
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir} failed: gh default repository reads back '${FORK}', not ${UPSTREAM}; run: gh repo set-default ${UPSTREAM}\nBROKEN ${FORK}: clone\n`,
    );
    const json = run([UPSTREAM, "--clone", dir, "--json"], plan);
    expect(JSON.parse(json.stdout).forks[0].clone).toEqual({
      kind: "broken",
      dir,
      why: `gh default repository reads back '${FORK}', not ${UPSTREAM}; run: gh repo set-default ${UPSTREAM}`,
    });
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });
});

describe("a write that did not take", () => {
  // The negative control of the read-back: the PUT succeeds and the GET after it still reads on.
  test("is reported as broken, never as hardened, exit 3", () => {
    const plan: PlannedCall[] = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_ON,
      ACTIONS_WRITE,
      ACTIONS_ON,
      ...restOff(),
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toContain(
      "  actions: on, switched off, read back on: the write did not take\n",
    );
    expect(result.stdout).toContain(`BROKEN ${FORK}: actions\n`);
    expect(result.stdout).not.toContain("HARDENED");
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a failed write is reported with gh's words, exit 3", () => {
    const plan: PlannedCall[] = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_ON,
      {
        ...ACTIONS_WRITE,
        status: 1,
        stderr: "gh: Must have admin rights to Repository. (HTTP 403)\n",
      },
      ...restOff(),
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toContain(
      "  actions: on, write failed (exit 1: gh: Must have admin rights to Repository. (HTTP 403))\n",
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a failed Pages read is unreadable, never none: only a 404 is off", () => {
    // The negative control of the status parser on an endpoint whose 404 means off.
    const plan: PlannedCall[] = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_OFF,
      read("vulnerability-alerts", NOT_FOUND),
      read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }),
      read("pages", { status: 1, stderr: "gh: Service Unavailable (HTTP 503)\n" }),
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toContain(
      `  pages: unreadable (gh: Service Unavailable (HTTP 503))\nBROKEN ${FORK}: pages\n`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a repository that cannot be read is broken before any setting is touched", () => {
    const plan: PlannedCall[] = [
      EXISTS,
      {
        args: ["api", `repos/${FORK}`],
        status: 1,
        stderr: "gh: Service Unavailable (HTTP 503)\n",
      },
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toBe(
      `fork ${FORK}: repository unreadable (gh: Service Unavailable (HTTP 503))\n`,
    );
    expect(result.status).toBe(3);
    const json = run([UPSTREAM, "--json"], plan);
    expect(JSON.parse(json.stdout).forks[0].note).toBe(
      "repository unreadable (gh: Service Unavailable (HTTP 503))",
    );
    expectConversation(result, plan);
  });
});

describe("--all", () => {
  const LIST = [
    "repo",
    "list",
    "example-user",
    "--fork",
    "--limit",
    "1000",
    "--json",
    "nameWithOwner,isArchived",
  ];

  test("hardens every live fork, names an archived one, and sums up the ones that stay on", () => {
    const site = "example-user/site";
    const old = "example-user/old";
    const plan: PlannedCall[] = [
      LOGIN,
      {
        args: LIST,
        stdout: JSON.stringify([
          { nameWithOwner: FORK, isArchived: false },
          { nameWithOwner: site, isArchived: false },
          { nameWithOwner: old, isArchived: true },
        ]),
      },
      { args: ["api", `repos/${FORK}`], stdout: repository({ has_wiki: true }) },
      ACTIONS_OFF,
      patch("has_wiki"),
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ...restOff(),
      { args: ["api", `repos/${site}`], stdout: repository({}, "octo-org/site", site) },
      read("actions/permissions", { stdout: '{"enabled":false}' }, site),
      read("vulnerability-alerts", NOT_FOUND, site),
      read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }, site),
      read("pages", { stdout: '{"html_url":"https://example-user.github.io/site/"}' }, site),
    ];
    const result = run(["--all"], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout.split("\n")).toEqual([
      `fork ${UPSTREAM} -> ${FORK}: exists`,
      "  actions: already off",
      "  issues: already off",
      "  wiki: on, switched off, read back off",
      "  projects: already off",
      "  discussions: already off",
      ...REST_OFF_LINES,
      `HARDENED ${FORK}`,
      `fork octo-org/site -> ${site}: exists`,
      ...ALL_OFF_LINES.slice(0, -1),
      `  pages: on at https://example-user.github.io/site/, left alone; turn it off: gh api -X DELETE repos/${site}/pages`,
      `NOT HARDENED ${site}: pages`,
      `fork ${old}: archived, left alone`,
      `HARDENED 1 of 2 forks; ${site} not hardened`,
      "",
    ]);
    expect(result.status).toBe(1);
    expectConversation(result, plan);

    const json = run(["--all", "--json"], plan);
    const document = JSON.parse(json.stdout) as {
      verdict: string;
      forks: { fork: string; verdict: string }[];
    };
    expect(document.verdict).toBe("not hardened");
    expect(document.forks.map(({ fork, verdict }) => [fork, verdict])).toEqual([
      [FORK, "hardened"],
      [site, "not hardened"],
      [old, "archived"],
    ]);
    expect(json.status).toBe(1);
  });

  test("a list as long as this command reads stops the run before any fork is touched", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      nameWithOwner: `example-user/fork-${i}`,
      isArchived: false,
    }));
    const plan: PlannedCall[] = [LOGIN, { args: LIST, stdout: JSON.stringify(rows) }];
    const result = run(["--all"], plan);
    expect(result.stderr).toContain("returned 1000 forks, the most this command reads in one list");
    expect(result.stdout).toBe("");
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a list entry without a name stops the run, never a shorter list", () => {
    const plan: PlannedCall[] = [
      LOGIN,
      { args: LIST, stdout: JSON.stringify([{ isArchived: false }]) },
    ];
    const result = run(["--all"], plan);
    expect(result.stderr).toContain('printed an entry without nameWithOwner: {"isArchived":false}');
    expect(result.stdout).toBe("");
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });
});

describe("what stops the run before any setting is touched", () => {
  test("a repository that is not a fork of the upstream, exit 3", () => {
    const plan: PlannedCall[] = [
      CREATED,
      { args: ["api", `repos/${FORK}`], stdout: repository({}, "someone-else/widgets") },
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toBe(
      `fork ${FORK}: not a fork of ${UPSTREAM} (parent: someone-else/widgets)\n`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a fork call that names no fork, exit 3", () => {
    const plan: PlannedCall[] = [{ args: FORK_CALL, stdout: "something else\n" }];
    const result = run([UPSTREAM], plan);
    expect(result.stderr).toContain(`gh repo fork ${UPSTREAM} named no fork: something else`);
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("gh signed out under --all, exit 3", () => {
    const plan: PlannedCall[] = [
      {
        args: LOGIN.args,
        status: 4,
        stderr: "To get started with GitHub CLI, please run:  gh auth login\n",
      },
    ];
    const result = run(["--all"], plan);
    expect(result.stderr).toContain("gh cannot name the signed-in account: To get started");
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test.each<[string[], string]>([
    [[], "give owner/repo, or --all for every fork"],
    [["--all", UPSTREAM], "--all takes no owner/repo"],
    [["not-a-slug"], "the upstream is owner/repo, got 'not-a-slug'"],
    [["--all", "--clone", "x"], "--clone goes with one owner/repo, not --all"],
    [["--clone", "", UPSTREAM], "--clone needs a directory"],
    [[UPSTREAM, "octo-org/gadgets"], "one owner/repo at a time"],
    [["--bogus"], "--bogus"],
  ])("%j is a usage error, exit 2, with the usage block", (args, reason) => {
    const result = run(args, []);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.startsWith("fork-upstream.mts: ")).toBe(true);
    expect(result.stderr).toContain(reason);
    expect(result.stderr).toContain("\n\nusage: fork-upstream.mts ");
    expect(result.calls).toEqual([]);
  });
});
