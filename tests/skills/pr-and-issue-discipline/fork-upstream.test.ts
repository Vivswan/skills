import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { fakeGh, type PlannedCall } from "../../helpers/fake-gh";
import { tempDirs } from "../../helpers/temp-dirs";

// What would drift silently: the conversation the command holds with gh (which endpoint reads a
// setting, which write switches it off, that every write is read back), the verdict it draws from
// the readings, and the blocks it prints them in. Every case runs the real entry point against a
// stub gh whose plan is the whole expected conversation, so an extra, missing, or reordered call
// fails the case, and pins a closing or usage block whole. Replies are hand-written in the shapes
// the REST endpoints and gh's piped output document, for invented repositories.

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

/** gh's refusal of a write, two lines: the HTTP error, then the scope hint gh adds under it. */
const FORBIDDEN = [
  "gh: Must have admin rights to Repository. (HTTP 403)",
  'gh: This API operation needs the "repo" scope. To request it, run:  gh auth refresh -s repo',
];

/** The first line of the fork that existed, which the fork call names on stderr. */
const FORK_EXISTS = `fork: ${FORK} exists, a fork of ${UPSTREAM}`;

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

/** The usage block every wrong invocation prints under its fact: the two forms, then the next step. */
const USAGE_TAIL = [
  "  fork-upstream.mts <owner/repo> [--clone <dir>] [--json]",
  "  fork-upstream.mts --all [--json]",
  "next: rerun with --help",
  "",
];

/** The help, whole: the forms, the flag table, and prints: and exits: one item per line. */
const HELP = [
  "usage: fork-upstream.mts <owner/repo> [--clone <dir>] [--json]",
  "       fork-upstream.mts --all [--json]",
  "  --clone <dir>  clone the fork into <dir>, with owner/repo as gh's default repository there",
  "  --all          every fork of the account, creating none",
  "  --json         the document instead of the lines",
  "  --help, -h     print this block",
  "prints: fork: <fork>, then a line per setting with what was read, written, and read back",
  "        ok: <fork> hardened, or under --all the count of forks hardened",
  "        refused: <fork> not hardened, with what stays on and the command that turns it off",
  "        broken: <fork> not hardened, with what failed under it",
  "        broken: <fork> hardened, and what went wrong with the clone",
  "exits:  0  every fork hardened and read back, or archived and left alone",
  "        1  Pages stays on, the one setting the command leaves alone",
  "        2  usage",
  "        3  gh failed, a read failed, a write did not take, or --clone on an archived fork",
  "",
].join("\n");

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

/** The conversation of an existing fork whose one setting still on is Pages, at its site. */
function pagesOn(site: string): PlannedCall[] {
  return [
    EXISTS,
    { args: ["api", `repos/${FORK}`], stdout: repository() },
    ACTIONS_OFF,
    read("vulnerability-alerts", NOT_FOUND),
    read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }),
    read("pages", { stdout: JSON.stringify({ html_url: site }) }),
  ];
}

/** The closing block of a broken fork: the verdict, its reasons, and the one next step. */
function brokenBlock(fact: string, reasons: string[], next: string): string {
  return [`broken: ${fact}`, ...reasons.map((reason) => `  ${reason}`), `next: ${next}`, ""].join(
    "\n",
  );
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
      `fork: ${FORK} created from ${UPSTREAM}`,
      "  actions: switched off, read back off",
      "  issues: already off",
      "  wiki: switched off, read back off",
      "  projects: switched off, read back off",
      "  discussions: already off",
      ...REST_OFF_LINES,
      `ok: ${FORK} hardened`,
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
        "  dependabot alerts: switched off, read back off",
        "  dependabot security updates: switched off, read back off",
        "  pages: none",
        `ok: ${FORK} hardened`,
        "",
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
        `  clone: ${dir}, gh default repository read back Octo-Org/Widgets\nok: ${FORK} hardened\n`,
      );
      expect(result.status).toBe(0);
      expectConversation(result, plan);
    },
    RETRY_TIMEOUT_MS,
  );

  test("--clone stops retrying once the clone left a .git: unfinished, with git's last line", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan: PlannedCall[] = [
      CREATED,
      ...quiet(),
      {
        args: ["repo", "clone", FORK, dir],
        status: 1,
        stderr: "Cloning into 'widgets'...\nfatal: unable to access the upstream remote\n",
        mkdir: join(dir, ".git"),
      },
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir} unfinished, fatal: unable to access the upstream remote\n${brokenBlock(
        `${FORK} hardened, clone unfinished`,
        [],
        `fix what the clone reports above, then run gh repo set-default ${UPSTREAM} inside ${dir}`,
      )}`,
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
      FORK_EXISTS,
      ...ALL_OFF_LINES,
      `ok: ${FORK} hardened`,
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
    expect(result.stdout).toContain(`fork: ${renamed} exists, a fork of ${UPSTREAM}\n`);
    expect(result.stdout).toContain("  dependabot security updates: already off\n");
    expect(result.stdout).toContain(`ok: ${renamed} hardened\n`);
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("that is archived is named and left alone, like under --all", () => {
    const archived = JSON.parse(repository()) as Record<string, unknown>;
    archived.archived = true;
    const plan = [EXISTS, { args: ["api", `repos/${FORK}`], stdout: JSON.stringify(archived) }];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toBe(
      `fork: ${FORK} archived, left alone\nok: ${FORK} archived, nothing to harden\n`,
    );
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
      `fork: ${FORK} archived, not cloned into ${dir}\n${brokenBlock(
        `${FORK} not hardened`,
        ["archived, not cloned"],
        `gh repo unarchive ${FORK}, then rerun`,
      )}`,
    );
    expect(result.status).toBe(3);
    const json = run([UPSTREAM, "--clone", dir, "--json"], plan);
    expect(JSON.parse(json.stdout).forks[0].note).toBe(`archived, not cloned into ${dir}`);
    expectConversation(result, plan);
  });

  test("with Pages on and --clone asked skips the clone, so a retry after fixing Pages can make it", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan = pagesOn("https://example-user.github.io/widgets/");
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stdout).toContain(
      [
        `  clone: ${dir} skipped, 1 setting not confirmed off`,
        `refused: ${FORK} not hardened`,
        "  pages stays on",
        `next: gh api -X DELETE repos/${FORK}/pages, then rerun`,
        "",
      ].join("\n"),
    );
    expect(result.status).toBe(1);
    expectConversation(result, plan);
    const json = run([UPSTREAM, "--clone", dir, "--json"], plan);
    expect(JSON.parse(json.stdout).forks[0].clone).toEqual({
      kind: "skipped",
      dir,
      why: "1 setting not confirmed off",
    });
  });

  test("with Pages on is not hardened: the block ends on the command, the exit is 1", () => {
    const plan = pagesOn("https://example-user.github.io/widgets/");
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toBe(
      [
        FORK_EXISTS,
        ...ALL_OFF_LINES.slice(0, -1),
        "  pages: on at https://example-user.github.io/widgets/, left alone",
        `refused: ${FORK} not hardened`,
        "  pages stays on",
        `next: gh api -X DELETE repos/${FORK}/pages, then rerun`,
        "",
      ].join("\n"),
    );
    expect(result.status).toBe(1);
    expectConversation(result, plan);
  });

  test("--clone into an empty directory that gh then leaves a .git in is unfinished, not uncloned", () => {
    // git clones into an empty directory, so what was there before tells nothing: the .git does.
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    mkdirSync(dir);
    const plan = [
      EXISTS,
      ...quiet(),
      {
        args: ["repo", "clone", FORK, dir],
        status: 1,
        stderr: "fatal: unable to access the upstream remote\n",
        mkdir: join(dir, ".git"),
      },
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir} unfinished, fatal: unable to access the upstream remote\n${brokenBlock(
        `${FORK} hardened, clone unfinished`,
        [],
        `fix what the clone reports above, then run gh repo set-default ${UPSTREAM} inside ${dir}`,
      )}`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("--clone of a fork that existed is tried once, and a failure with nothing at the path is not cloned", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const refused =
      "fatal: unable to access 'https://github.com/example-user/widgets/': Could not resolve host: github.com";
    const plan = [
      EXISTS,
      ...quiet(),
      { args: ["repo", "clone", FORK, dir], status: 1, stderr: `${refused}\n` },
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir} failed, ${refused}\n${brokenBlock(
        `${FORK} hardened, not cloned`,
        [],
        "fix what git reports above, then rerun",
      )}`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  // A destination git refuses is not ours: a file there, or a checkout's own .git, which must never
  // read as an unfinished clone of the fork.
  test.each<[string, (dir: string) => void]>([
    ["holding a file", (dir) => writeFileSync(join(dir, "notes.md"), "taken\n")],
    ["holding a checkout", (dir) => mkdirSync(join(dir, ".git"))],
  ])("--clone into a taken path %s is not cloned, whatever git left there", (_name, take) => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    mkdirSync(dir);
    take(dir);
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
      `  clone: ${dir} failed, fatal: destination path 'widgets' already exists and is not an empty directory.\n${brokenBlock(
        `${FORK} hardened, not cloned`,
        [],
        "fix what git reports above, then rerun",
      )}`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("--clone whose default repository cannot be read is broken, not uncloned, naming the command", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan = [
      EXISTS,
      ...quiet(),
      { args: ["repo", "clone", FORK, dir], mkdir: dir },
      {
        args: ["repo", "set-default", "--view"],
        cwd: dir,
        status: 1,
        stderr: "failed to run git: exit status 128\n",
      },
    ];
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir}, gh repo set-default --view failed, failed to run git: exit status 128\n${brokenBlock(
        `${FORK} hardened, gh default repository unread`,
        [],
        `run gh repo set-default ${UPSTREAM} inside ${dir}`,
      )}`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("--clone whose default repository reads back wrong is broken, not uncloned, naming the command", () => {
    const dir = join(temps.dir("fork-upstream-clone-"), "widgets");
    const plan = [
      EXISTS,
      ...quiet(),
      { args: ["repo", "clone", FORK, dir], mkdir: dir },
      { args: ["repo", "set-default", "--view"], cwd: dir, stdout: `${FORK}\n` },
    ];
    const why = `gh default repository read back '${FORK}', not ${UPSTREAM}`;
    const result = run([UPSTREAM, "--clone", dir], plan);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      `  clone: ${dir}, ${why}\n${brokenBlock(
        `${FORK} hardened, gh default repository wrong`,
        [],
        `run gh repo set-default ${UPSTREAM} inside ${dir}`,
      )}`,
    );
    const json = run([UPSTREAM, "--clone", dir, "--json"], plan);
    expect(JSON.parse(json.stdout).forks[0].clone).toEqual({ kind: "broken", dir, why });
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
    expect(result.stdout).toContain("  actions: switched off, read back on\n");
    expect(result.stdout).toContain(
      brokenBlock(
        `${FORK} not hardened`,
        ["actions write did not take"],
        "rerun, or switch it off on github.com",
      ),
    );
    expect(result.stdout).not.toContain("ok:");
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a failed write is reported with every line gh said, exit 3", () => {
    const plan: PlannedCall[] = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_ON,
      { ...ACTIONS_WRITE, status: 1, stderr: `${FORBIDDEN.join("\n")}\n` },
      ...restOff(),
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toContain(
      `  actions: write failed, ${FORBIDDEN[0]}\n    ${FORBIDDEN[1]}\n  issues: already off\n`,
    );
    expect(result.stdout).toContain(
      brokenBlock(
        `${FORK} not hardened`,
        ["actions write failed"],
        "fix what gh reports above, then rerun",
      ),
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a failed write beside Pages on lists both reasons and points at the lines above", () => {
    const plan: PlannedCall[] = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_ON,
      { ...ACTIONS_WRITE, status: 1, stderr: `${FORBIDDEN[0]}\n` },
      read("vulnerability-alerts", NOT_FOUND),
      read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }),
      read("pages", { stdout: '{"html_url":"https://example-user.github.io/widgets/"}' }),
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toContain(
      brokenBlock(
        `${FORK} not hardened`,
        ["actions write failed", "pages stays on"],
        "fix what the lines above report, then rerun",
      ),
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
      `  pages: unreadable, gh: Service Unavailable (HTTP 503)\n${brokenBlock(
        `${FORK} not hardened`,
        ["pages unreadable"],
        "fix what gh reports above, then rerun",
      )}`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a repository that cannot be read is broken before any setting is touched, every gh line kept", () => {
    const plan: PlannedCall[] = [
      EXISTS,
      { args: ["api", `repos/${FORK}`], status: 1, stderr: `${FORBIDDEN.join("\n")}\n` },
    ];
    const result = run([UPSTREAM], plan);
    expect(result.stdout).toBe(
      `fork: ${FORK} unreadable, ${FORBIDDEN[0]}\n  ${FORBIDDEN[1]}\n${brokenBlock(
        `${FORK} not hardened`,
        ["unreadable"],
        "fix what gh reports above, then rerun",
      )}`,
    );
    expect(result.status).toBe(3);
    const json = run([UPSTREAM, "--json"], plan);
    expect(JSON.parse(json.stdout).forks[0].note).toBe(`unreadable, ${FORBIDDEN[0]}`);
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

  test("hardens every live fork, names an archived one, and counts the ones that fell short", () => {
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
      FORK_EXISTS,
      "  actions: already off",
      "  issues: already off",
      "  wiki: switched off, read back off",
      "  projects: already off",
      "  discussions: already off",
      ...REST_OFF_LINES,
      `fork: ${site} exists, a fork of octo-org/site`,
      ...ALL_OFF_LINES.slice(0, -1),
      "  pages: on at https://example-user.github.io/site/, left alone",
      `fork: ${old} archived, left alone`,
      "refused: 1 of 2 forks not hardened",
      `  ${site}: pages stays on`,
      "next: gh api -X DELETE repos/<fork>/pages for each fork above, then rerun",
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

  test("with every live fork hardened counts them, an archived one aside", () => {
    const old = "example-user/old";
    const plan: PlannedCall[] = [
      LOGIN,
      {
        args: LIST,
        stdout: JSON.stringify([
          { nameWithOwner: FORK, isArchived: false },
          { nameWithOwner: old, isArchived: true },
        ]),
      },
      ...quiet(),
    ];
    const result = run(["--all"], plan);
    expect(result.stdout.split("\n").slice(-3)).toEqual([
      `fork: ${old} archived, left alone`,
      "ok: 1 fork hardened",
      "",
    ]);
    expect(result.status).toBe(0);
    expectConversation(result, plan);
  });

  test("with a broken fork beside one that stays on is broken, every reason under its fork", () => {
    const site = "example-user/site";
    const plan: PlannedCall[] = [
      LOGIN,
      {
        args: LIST,
        stdout: JSON.stringify([
          { nameWithOwner: FORK, isArchived: false },
          { nameWithOwner: site, isArchived: false },
        ]),
      },
      { args: ["api", `repos/${FORK}`], stdout: repository() },
      ACTIONS_ON,
      { ...ACTIONS_WRITE, status: 1, stderr: `${FORBIDDEN[0]}\n` },
      ...restOff(),
      { args: ["api", `repos/${site}`], stdout: repository({}, "octo-org/site", site) },
      read("actions/permissions", { stdout: '{"enabled":false}' }, site),
      read("vulnerability-alerts", NOT_FOUND, site),
      read("automated-security-fixes", { stdout: '{"enabled":false,"paused":false}' }, site),
      read("pages", { stdout: '{"html_url":"https://example-user.github.io/site/"}' }, site),
    ];
    const result = run(["--all"], plan);
    expect(result.stdout).toContain(
      brokenBlock(
        "2 of 2 forks not hardened",
        [`${FORK}: actions write failed`, `${site}: pages stays on`],
        "fix what the lines above report, then rerun",
      ),
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a list as long as this command reads stops the run before any fork is touched", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      nameWithOwner: `example-user/fork-${i}`,
      isArchived: false,
    }));
    const plan: PlannedCall[] = [LOGIN, { args: LIST, stdout: JSON.stringify(rows) }];
    const result = run(["--all"], plan);
    expect(result.stderr).toBe(
      brokenBlock(
        "gh repo list example-user --fork returned 1000 forks",
        [
          "1000 forks is the most this command reads at once",
          "the account may have more",
          "nothing was changed",
        ],
        "harden the forks one owner/repo at a time",
      ),
    );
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
    expect(result.stderr).toBe(
      brokenBlock(
        "gh repo list example-user --fork printed an entry without nameWithOwner",
        ['{"isArchived":false}'],
        "run the same gh repo list by hand and check its JSON",
      ),
    );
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
      `fork: ${FORK} is not a fork of ${UPSTREAM}, its parent is someone-else/widgets\n${brokenBlock(
        `${FORK} not hardened`,
        [`not a fork of ${UPSTREAM}`],
        `rename ${FORK}, then rerun`,
      )}`,
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  test("a fork call that names no fork, exit 3", () => {
    const plan: PlannedCall[] = [{ args: FORK_CALL, stdout: "something else\n" }];
    const result = run([UPSTREAM], plan);
    expect(result.stderr).toBe(
      brokenBlock(
        `gh repo fork ${UPSTREAM} named no fork`,
        ["something else"],
        `fork ${UPSTREAM} on github.com, then rerun`,
      ),
    );
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  // A failed login read quotes gh's lines, or names the exit when gh said nothing. The step is a
  // login only when gh asked for one, a silent failure's is the command, any other's is gh's words.
  test.each<[string, Partial<PlannedCall>, string, string]>([
    [
      "gh signed out under --all, exit 3",
      { status: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login\n" },
      "To get started with GitHub CLI, please run:  gh auth login",
      "gh auth login, then rerun",
    ],
    [
      "gh failing with nothing on stderr names its exit",
      { status: 1 },
      "exit 1, nothing on stderr",
      "run gh api user --jq .login to see why, then rerun",
    ],
    [
      "HTTP 503 is not a missing login",
      { status: 1, stderr: "gh: Service Unavailable (HTTP 503)\n" },
      "gh: Service Unavailable (HTTP 503)",
      "fix what gh reports above, then rerun",
    ],
  ])("%s", (_name, reply, detail, next) => {
    const plan: PlannedCall[] = [{ args: LOGIN.args, ...reply }];
    const result = run(["--all"], plan);
    expect(result.stderr).toBe(brokenBlock("gh cannot name the signed-in account", [detail], next));
    expect(result.status).toBe(3);
    expectConversation(result, plan);
  });

  // The script's own refusals are pinned whole, and so is the one parseArgs words, without the
  // positional-argument advice the runtime appends to it. The arguments of a run that gave several
  // are detail lines, one each, so the block never widens with them.
  test.each<[string[], string, string[]]>([
    [[], "give owner/repo, or --all for every fork", []],
    [["--all", UPSTREAM], "--all takes no owner/repo", []],
    [["not-a-slug"], "the upstream is owner/repo, got 'not-a-slug'", []],
    [["--all", "--clone", "x"], "--clone goes with one owner/repo, not --all", []],
    [["--clone", "", UPSTREAM], "--clone needs a directory", []],
    [
      [UPSTREAM, "octo-org/gadgets", "octo-org/gizmos"],
      "one owner/repo at a time, got 3 arguments",
      [`  ${UPSTREAM}`, "  octo-org/gadgets", "  octo-org/gizmos"],
    ],
    [["--bogus"], "Unknown option '--bogus'", []],
  ])(
    "%j is a usage error, exit 2, with the forms and never the flag table",
    (args, fact, detail) => {
      const result = run(args, []);
      expect([result.status, result.stdout]).toEqual([2, ""]);
      expect(result.stderr.split("\n")).toEqual([`usage: ${fact}`, ...detail, ...USAGE_TAIL]);
      expect(result.calls).toEqual([]);
    },
  );

  test("--help and -h print the help to stdout, exit 0, and agree, wherever they sit", () => {
    const long = run(["--help"], []);
    expect(long).toMatchObject({ status: 0, stdout: HELP, stderr: "", calls: [] });
    for (const line of HELP.split("\n")) expect(line.length).toBeLessThan(100);
    expect(run(["-h"], [])).toEqual(long);
    expect(run([UPSTREAM, "--help"], [])).toEqual(long);
  });
});
