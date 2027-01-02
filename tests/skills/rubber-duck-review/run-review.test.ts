// Contract tests for the run-review helper: stub reviewer binaries on PATH
// drive every exit path, pinning the traps the script encapsulates - the
// prompt travels as one argv element for copilot (backticks and $() stay
// literal) and inside the ACP request for codex and claude, stdin is closed so
// a CLI reviewer that reads it cannot hang, codex and claude run as ACP
// sessions (the fake agent in tests/helpers/acp-agent-stub.ts, behind a
// codex-acp or claude-agent-acp wrapper), codex in its read-only mode and
// claude in plan mode, where a refused request ends the turn, the verdict is
// the trailing object of the final message with at least one tool call before
// it, and an empty, cut, blank, prose-only, preamble-only, or errored capture
// exits 1 (never a clean pass), and --extract --wait blocks on the launch
// record until the monitor records the exit instead of leaving the caller to
// poll by hand. gh-style violations files catch any drift in the exact
// reviewer invocations. The companion criteria a launch folds in are run-review-criteria.test.ts's.

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { permissionFacts } from "../../../skills/rubber-duck-review/scripts/acp.mts";
import type { NamedPage } from "../../../skills/rubber-duck-review/scripts/verdict.mts";
import { exitStatus } from "../../helpers/exit-status";
import {
  ACP_STUB,
  acpAdapterScript,
  inheritedEnv,
  type Report,
  runReviewHarness,
  SCRIPT,
} from "../../helpers/run-review-harness";
import {
  ACP_STOP_LINE,
  ACP_TOOL_LINE,
  ACP_VERDICT_LINE,
  acpScenario,
  acpUpdate,
  BIG_VERDICT_BYTES,
  CLAUDE_PAGES_STEP,
  CLAUDE_VERDICT,
  CLAUDE_VERDICT_TEXT,
  CODEX_VERDICT,
  COPILOT_VERDICT,
  END,
  FAKE_GIT,
  PAGES_STEP,
  PLAN,
  READ_STEP,
  UNASKED_READ,
  VERDICT_STEP,
  VERDICT_TEXT,
} from "../../helpers/run-review-scenarios";
import {
  COMPLETE_CODEX_STREAM,
  declaringSkills,
  expectFailure,
  PROMPT,
  runReviewSuite,
  SKILLS_ROOT,
  withCompanion,
} from "../../helpers/run-review-suite";
import { git } from "../../helpers/scratch-repo";
import { tempDirs } from "../../helpers/temp-dirs";

// Nearly every case spawns the script or a stub reviewer, and under a loaded machine one spawn passes
// bun's 5 s default, a different case each run: the file's default is what the suite gives its CLIs.
setDefaultTimeout(60_000);

const temp = tempDirs();

const FULL_PROMPT = withCompanion(PROMPT);

/** A PATH holding the adapter and no codex CLI; bash and bun ride along for the stubs and the bundle. */
function adapterOnlyDir(adapter: string = acpAdapterScript()): string {
  const dir = temp.dir("run-review-adapter-only-");
  for (const [name, body] of [
    ["codex-acp", adapter],
    ["git", FAKE_GIT],
  ] as const) {
    writeFileSync(join(dir, name), body);
    chmodSync(join(dir, name), 0o755);
  }
  symlinkSync(process.execPath, join(dir, "bun"));
  symlinkSync(Bun.which("bash") as string, join(dir, "bash"));
  return dir;
}

/** The stub binaries on PATH, the codex home, and the launch runner, shared with copy-mode-prompt.test.ts and run-review-criteria.test.ts. */
const harness = runReviewHarness(temp, "run-review-");

/** The harness's stub dir, where each launch's violations, prompt copy, and scenario files land beside the stubs. */
const { binDir } = harness;

/** The launch, the minted prompt, the pending capture, and the scratch install, over this suite's harness. */
const { run, promptFile, pendingCapture, scratchInstall } = runReviewSuite(temp, harness);

/** A PATH with no reviewer and bun alone on it: the launcher runs its bundle through the bun on PATH before it can report the missing binary. */
const emptyBinDir = temp.dir("run-review-nobin-");

symlinkSync(process.execPath, join(emptyBinDir, "bun"));

/** Poll for the completed review.status record a background monitor writes
 * (present without `status` from launch; `status` lands on completion). */
function waitForStatus(outputFile: string): string {
  const statusFile = join(dirname(outputFile), "review.status");
  for (let i = 0; i < 100; i += 1) {
    try {
      const record = JSON.parse(readFileSync(statusFile, "utf-8"));
      if (typeof record.status === "string") return record.status;
    } catch {
      // record not written yet
    }
    Bun.sleepSync(50);
  }
  throw new Error(`no completed ${statusFile} after 5s`);
}

/** The pid the stalled adapter stub wrote: the wrapper exec'd into it, so the group is one process. */
function stubPids(pidFile: string): number[] {
  return readFileSync(pidFile, "utf-8").trim().split(" ").map(Number);
}

/** A killed process answers signal 0 until it is reaped; an orphan is reaped by init within moments. */
function expectGone(pid: number): void {
  for (let i = 0; i < 40; i += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    Bun.sleepSync(50);
  }
  throw new Error(`pid ${pid} is still alive 2 s after the review ended`);
}

function backgroundOutputFile(stdout: string): string {
  const line = stdout.split("\n").find((candidate) => candidate.startsWith("output-file: "));
  if (line === undefined) throw new Error(`no output-file line in: ${stdout}`);
  return line.slice("output-file: ".length);
}

/** The pages the launch record beside a capture names. */
function recordedPages(outputFile: string): NamedPage[] {
  const record = JSON.parse(readFileSync(join(dirname(outputFile), "review.status"), "utf-8"));
  return (record as { criteria: NamedPage[] }).criteria;
}

/** Complete a pending capture the way the monitor does: write-then-rename,
 * so a waiter polling mid-write never reads a truncated record. */
function recordStatus(outputFile: string, status: string): void {
  const statusFile = join(dirname(outputFile), "review.status");
  writeFileSync(
    `${statusFile}.tmp`,
    JSON.stringify({ tool: "codex", output: "review.jsonl", criteria: [], status }),
  );
  renameSync(`${statusFile}.tmp`, statusFile);
}

/** A script run left in flight, for the --wait cases observed mid-wait. */
function start(args: string[]) {
  return Bun.spawn([process.execPath, SCRIPT, ...args], {
    env: { ...inheritedEnv(), PATH: `${binDir}:${process.env.PATH}` },
    stdout: "pipe",
    stderr: "pipe",
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("run-review.mts", () => {
  test("codex: the text after the last tool call is the verdict; the report carries verdict, tool calls, capture, criteria, trajectory, and the prompt reaches the reviewer with this collection's declaring pages named", () => {
    const r = run(["codex", promptFile()]);
    expect(r.code).toBe(0);
    const report = r.report();
    expect(report.verdict).toEqual(CODEX_VERDICT);
    expect(report.tool_calls).toBe(2);
    expect(basename(report.capture)).toBe("review.jsonl");
    expect(report.criteria).toEqual(declaringSkills(SKILLS_ROOT).map((skill) => skill.name));
    // The narration and the reasoning are trajectory steps, never the verdict; the permission the
    // read asked for is a step with the answer; long steps are excerpted, the full text stays in
    // the capture.
    expect(report.trajectory.slice(0, 4)).toEqual([
      { event: "reasoning", text: "thinking" },
      { event: "agent_message", text: "intermediate narration" },
      { event: "tool_call", text: "cat src/a.ts" },
      { event: "permission", text: "allow read: cat src/a.ts" },
    ]);
    expect(report.trajectory[4]?.text).toMatch(/^cat /);
    expect(report.trajectory[5]?.event).toBe("agent_message");
    expect(report.trajectory[5]?.text).toMatch(/^\{"blocking":\[\].*\.\.\.$/);
    expect(report.trajectory[6]).toEqual({ event: "stop", text: "end_turn" });
    expect(report.trajectory).toHaveLength(7);
    expect(readFileSync(r.promptCopy, "utf-8")).toBe(FULL_PROMPT);
    const statusLines = r.stderr.split("\n").filter(Boolean);
    expect(statusLines).toEqual(["stream    alive", "reviewer  exited 0"]);
  });

  test("claude: plan mode runs its reads unasked, and the trailing object of the final message is the verdict", () => {
    const r = run(["claude", promptFile()]);
    expect(r.code).toBe(0);
    const report = r.report();
    expect(report.verdict).toEqual(CLAUDE_VERDICT);
    const pages = declaringSkills(SKILLS_ROOT);
    expect(report.tool_calls).toBe(1 + pages.length);
    expect(report.trajectory.map((row) => row.event)).toEqual([
      "agent_message",
      "tool_call",
      ...pages.map(() => "tool_call"),
      "agent_message",
      "stop",
    ]);
    expect(readFileSync(r.promptCopy, "utf-8")).toBe(FULL_PROMPT);
  });

  test("copilot: prompt immediately after -p, plain stdout must be the verdict object", () => {
    for (const mode of ["ok", "fenced"]) {
      const r = run(["copilot", promptFile()], { STUB_MODE: mode });
      expect(r.code, mode).toBe(0);
      expect(r.report().verdict, mode).toEqual(COPILOT_VERDICT);
      expect(readFileSync(r.promptCopy, "utf-8"), mode).toBe(FULL_PROMPT);
    }
  });

  test("copilot whitespace-only output is a failed review, not a verdict", () => {
    const r = run(["copilot", promptFile()], { STUB_MODE: "blank" });
    expectFailure(r, { code: 1, stderr: "broken: review failed\n  empty output" });
  });

  test("a schema-valid verdict with no tool call before it is a preamble, not a review", () => {
    // Issue 94: codex ended its turn on the narration line and the empty
    // verdict read as clean. The schema cannot catch it (codex fills the
    // narration into the schema too); the missing reads do.
    const r = run(["codex", promptFile()], { STUB_MODE: "preamble" });
    expectFailure(r, {
      code: 1,
      stderr: "broken: review failed\n  no tool calls before the final message",
    });
  });

  test("a final message that is not the verdict object fails the review", () => {
    const cases = [
      { id: "codex prose", tool: "codex", mode: "prose", reason: "final message is not JSON" },
      {
        id: "codex missing key",
        tool: "codex",
        mode: "badshape",
        // The line after the keys: missing keys alone name no unexpected key.
        reason: "missing keys: non_blocking, unverified, recorded_not_built\n  the shape is",
      },
      {
        id: "codex one missing key",
        tool: "codex",
        mode: "onemissing",
        reason: "missing key: summary\n  the shape is",
      },
      {
        id: "codex wrapped verdict",
        tool: "codex",
        mode: "wrapped",
        reason:
          "missing keys: blocking, non_blocking, unverified, recorded_not_built, summary\n  unexpected key: verdict",
      },
      { id: "copilot prose", tool: "copilot", mode: "prose", reason: "final message is not JSON" },
      // The validator refuses an extra key; the script's reading of a plain-text
      // (copilot) verdict must be exactly as strict.
      {
        id: "copilot extra key",
        tool: "copilot",
        mode: "extrakey",
        reason: "unexpected key: severity",
      },
      {
        id: "copilot extra keys",
        tool: "copilot",
        mode: "twoextra",
        reason: "unexpected keys: severity, confidence",
      },
      {
        id: "copilot extra finding key",
        tool: "copilot",
        mode: "extrafindingkey",
        reason: "blocking is not an array of exactly",
      },
    ];
    for (const { id, tool, mode, reason } of cases) {
      const r = run([tool, promptFile()], { STUB_MODE: mode });
      expectFailure(
        r,
        { code: 1, stderr: `broken: review failed\n  not a verdict: ${reason}` },
        id,
      );
    }
  }, 30000);

  test("a large verdict is printed in full, not truncated at exit", () => {
    const r = run(["codex", promptFile()], { STUB_MODE: "big" });
    expect(r.code).toBe(0);
    expect(r.report().verdict.summary).toBe("x".repeat(BIG_VERDICT_BYTES));
  });

  test("an adapter that dies mid-turn fails the review as a broken session, never a verdict", () => {
    const r = run(["codex", promptFile()], { STUB_MODE: "cut" });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(
      /broken: review failed\n {2}error event: (the ACP session failed|the adapter exited 0 before the turn ended)/,
    );
  });

  test("a sentence before the object in the final message leaves the object as the verdict; the rows keep narration and reasoning in stream order", () => {
    const narrated = run(["codex", promptFile()], { STUB_MODE: "narrated" });
    expect(narrated.code).toBe(0);
    expect(narrated.report().verdict).toEqual(CODEX_VERDICT);
    expect(narrated.report().trajectory.at(-2)?.text).toMatch(
      /^Done reading; the change holds\.\{/,
    );
    const ordered = run(["codex", promptFile()], { STUB_MODE: "ordered" });
    expect(ordered.code).toBe(0);
    expect(ordered.report().trajectory.slice(0, 3)).toEqual([
      { event: "agent_message", text: "I will read" },
      { event: "reasoning", text: "inspect a.ts" },
      { event: "tool_call", text: "cat src/a.ts" },
    ]);
  });

  test("a permission request that names the call by id alone is read against the call's announcement; one no message classified is 'other', which no policy allows", () => {
    const announced = new Map([
      [
        "edit-1",
        { kind: "edit", title: "apply_patch", locations: ["src/a.ts"], rawInput: { files: 1 } },
      ],
    ]);
    expect(permissionFacts({ toolCallId: "edit-1" }, announced)).toEqual({
      kind: "edit",
      title: "apply_patch",
      locations: ["src/a.ts"],
      rawInput: { files: 1 },
    });
    expect(
      permissionFacts({ toolCallId: "edit-1", kind: "read", locations: [] }, announced),
    ).toEqual({
      kind: "read",
      title: "apply_patch",
      locations: [],
      rawInput: { files: 1 },
    });
    expect(permissionFacts({ toolCallId: "never-announced" }, announced)).toEqual({
      kind: "other",
      title: "",
      locations: [],
      rawInput: null,
    });
  });

  /** A repository the shape a pre-commit review targets, carrying everything a copy of the checkout
   * once dragged along: a staged change under an unstaged edit, an untracked file, an ignored tree
   * and a nested worktree; `git status` must read the same after the run. */
  function fixtureRepo(): string {
    const repo = temp.dir("run-review-repo-");
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    mkdirSync(join(repo, "sub"));
    writeFileSync(join(repo, "sub", "tracked.txt"), "tracked\n");
    writeFileSync(join(repo, ".gitignore"), ".venv/\n.claude/\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    writeFileSync(join(repo, "a.txt"), "two\n");
    git(repo, "add", "a.txt");
    writeFileSync(join(repo, "a.txt"), "three\n");
    writeFileSync(join(repo, "sub", "note.txt"), "untracked\n");
    mkdirSync(join(repo, ".venv"));
    writeFileSync(join(repo, ".venv", "big.bin"), "x".repeat(1 << 16));
    git(repo, "worktree", "add", "-q", join(repo, ".claude", "worktrees", "other"), "-b", "other");
    return repo;
  }

  // The one fixture repo the runs below share, built on first use.
  let shared: string | null = null;

  /** The fixture repo for a run that leaves the checkout as it found it (a copy-mode run reviews a snapshot, a
   * run under codex's own sandbox reads in place), so one repo serves them all; a case that edits its repo builds its own. */
  function sharedRepo(): string {
    shared ??= fixtureRepo();
    return shared;
  }

  test("a file edit codex asks for is refused, codex ends the turn, and the review fails naming the refusal; a request naming the call by id alone is read against the call's announcement, inside the copy too", () => {
    const r = run(["codex", promptFile()], { STUB_MODE: "edit" });
    expectFailure(r, {
      code: 1,
      stderr:
        "broken: review failed\n  error event: the reviewer asked to edit, apply_patch\n  a review is read-only",
    });
    const repo = sharedRepo();
    const bare = run(
      ["codex", promptFile()],
      { STUB_MODE: "bareedit", STUB_SANDBOX: "bwrap" },
      undefined,
      repo,
    );
    expectFailure(bare, {
      code: 1,
      stderr:
        "broken: review failed\n  error event: the reviewer asked to edit, apply_patch\n  a review is read-only",
    });
  });

  test("a turn that ends for any reason but end_turn is no verdict: max_tokens", () => {
    const r = run(["codex", promptFile()], { STUB_MODE: "maxtokens" });
    expectFailure(r, {
      code: 1,
      stderr: "broken: review failed\n  error event: turn ended max_tokens",
    });
  });

  test("an adapter that offers no read-only mode fails before any prompt is sent", () => {
    const r = run(["codex", promptFile()], { STUB_MODE: "nomodes" });
    expectFailure(r, {
      code: 1,
      stderr:
        "broken: review failed\n  error event: the adapter offers no read-only mode\n  it lists no modes",
    });
    const other = run(["codex", promptFile()], { STUB_MODE: "othermodes" });
    expectFailure(other, {
      code: 1,
      stderr:
        "broken: review failed\n  error event: the adapter offers no read-only mode\n  it lists workspace-write",
    });
    expect(readFileSync(r.promptCopy, { encoding: "utf-8", flag: "a+" })).toBe("");
  });

  test("a command codex asks to run is refused under its own sandbox, where asking means escaping it, and allowed inside the snapshot copy", () => {
    const refused = run(["codex", promptFile()], { STUB_MODE: "execute" });
    expectFailure(refused, {
      code: 1,
      stderr:
        "the reviewer asked to execute, git --no-pager diff --cached\n  a review is read-only",
    });
    const repo = sharedRepo();
    const permissions = join(binDir, "permissions-execute");
    const allowed = run(
      ["codex", promptFile()],
      { STUB_MODE: "execute", STUB_SANDBOX: "bwrap", STUB_PERMISSIONS: permissions },
      undefined,
      repo,
    );
    expect(allowed.code).toBe(0);
    expect(allowed.report().verdict).toEqual(CODEX_VERDICT);
    expect(JSON.parse(readFileSync(permissions, "utf-8"))).toMatchObject({
      kind: "execute",
      chosen: "allow_once",
    });
  });

  test("a web search, a fetch, or an MCP tool call counts among the tool calls but is no read of the change: beside a read the verdict stands, alone it is refused for codex and claude alike", () => {
    const beside = run(["codex", promptFile()], { STUB_MODE: "websearch" });
    expect(beside.code).toBe(0);
    expect(beside.report().tool_calls).toBe(3);
    const refused = [
      "broken: review failed\n  no read of the change before the final message",
      "  a read is a file read, a local search, or a shell command that completed unrefused",
      "  a web search, a fetch, or an MCP tool call alone is not one",
    ].join("\n");
    for (const [tool, mode] of [
      ["codex", "searchonly"],
      ["codex", "mcponly"],
      ["claude", "fetchonly"],
      ["claude", "mcponly"],
    ] as const) {
      expectFailure(
        run([tool, promptFile()], { STUB_MODE: mode }),
        { code: 1, stderr: refused },
        mode,
      );
    }
  }, 30000);

  /** One ACP launch from `cwd` (the test's own when absent) playing `turn` under the reviewer's modes. */
  function play(tool: "codex" | "claude", turn: unknown[], flags: string[] = [], cwd?: string) {
    const scenario = acpScenario(turn, tool === "claude" ? PLAN : {});
    return harness.launch({ args: [tool, promptFile(), ...flags], cwd, scenario });
  }

  /** A shell command codex runs unasked and what it printed, streamed as codex-acp streams it, in two deltas. */
  function shell(command: string, output: string) {
    const rawInput = { command, cwd: "." };
    return {
      type: "tool",
      title: command,
      kind: "execute",
      rawInput,
      output,
      terminal: true,
      chunks: 2,
    };
  }

  /** This checkout's declaring skill `name`, with its page's real path. */
  function pageOf(name: string): { name: string; page: string } {
    const found = declaringSkills(SKILLS_ROOT).find((skill) => skill.name === name);
    if (found === undefined) throw new Error(`${name} declares no criteria in this checkout`);
    return found;
  }

  /** The failure block of a verdict before which `pages` went unread: the count, then one page per line. */
  function unreadFailure(pages: { name: string; page: string }[]): string {
    const count = `${pages.length} companion page${pages.length === 1 ? "" : "s"}`;
    return [
      `broken: review failed\n  no read of ${count} before the final message`,
      ...pages.map(({ name, page }) => `  ${name}, ${page}`),
    ].join("\n");
  }

  test("every page the companion block names must be read before the verdict: a page codex's shell or claude's Read skipped fails the review naming it, while --criteria none and copilot check none", () => {
    const declaring = declaringSkills(SKILLS_ROOT);
    const [first, second] = declaring;
    const last = declaring.at(-1);
    if (first === undefined || second === undefined || last === undefined) {
      throw new Error("the checkout declares fewer than two criteria pages");
    }
    const codexVerdict = { type: "message", text: VERDICT_TEXT };
    const claudeVerdict = { type: "message", text: CLAUDE_VERDICT_TEXT };

    expect(play("codex", [READ_STEP, PAGES_STEP, codexVerdict, END]).code).toBe(0);
    expect(play("claude", [UNASKED_READ, CLAUDE_PAGES_STEP, claudeVerdict, END]).code).toBe(0);

    const codexSkip = play("codex", [
      READ_STEP,
      { ...PAGES_STEP, skip: [last.name] },
      codexVerdict,
      END,
    ]);
    expectFailure(codexSkip, { code: 1, stderr: unreadFailure([last]) }, "codex");
    const claudeSkip = play("claude", [
      UNASKED_READ,
      { ...CLAUDE_PAGES_STEP, skip: [first.name, second.name] },
      claudeVerdict,
      END,
    ]);
    expectFailure(claudeSkip, { code: 1, stderr: unreadFailure([first, second]) }, "claude");

    const none = play("codex", [READ_STEP, codexVerdict, END], ["--criteria", "none"]);
    expect(none.code).toBe(0);
    expect(none.report().criteria).toEqual([]);
    const copilot = run(["copilot", promptFile()]);
    expect(copilot.code).toBe(0);
    expect(copilot.report().criteria).toEqual(declaring.map(({ name }) => name));
  }, 30000);

  test("a read counts once it completed unrefused: a read the review refused, reported failed or completed after the refusal, reads neither the change nor a page", () => {
    const refusedRead = (path: string, onReject: "continue" | "complete") => ({
      type: "tool",
      title: `Read ${path}`,
      kind: "read",
      permission: true,
      onReject,
      locations: [{ path }],
      rawInput: { file_path: path },
    });
    const verdict = { type: "message", text: CLAUDE_VERDICT_TEXT };
    for (const onReject of ["continue", "complete"] as const) {
      const change = play(
        "claude",
        [refusedRead("src/a.ts", onReject), verdict, END],
        ["--criteria", "none"],
      );
      expectFailure(
        change,
        {
          code: 1,
          stderr: "broken: review failed\n  no read of the change before the final message",
        },
        onReject,
      );
    }
    const [refusedPage, ...readPages] = declaringSkills(SKILLS_ROOT);
    if (refusedPage === undefined) throw new Error("the checkout declares no criteria page");
    const page = play("claude", [
      UNASKED_READ,
      refusedRead(refusedPage.page, "continue"),
      { ...CLAUDE_PAGES_STEP, skip: [refusedPage.name] },
      verdict,
      END,
    ]);
    expectFailure(page, { code: 1, stderr: unreadFailure([refusedPage]) });
    expect(readPages.length).toBeGreaterThan(0);
  }, 30000);

  test("a page is read once every line of its Review Criteria section was in a counted call's output: a cd and cat, a zsh -lc wrapper, or the section over two calls passes, a read stopping before the section or an rg naming the page fails", () => {
    const page = pageOf("working-text");
    const lines = readFileSync(page.page, "utf-8").split("\n");
    const heading = lines.indexOf("## Review Criteria");
    const next = lines.findIndex((line, at) => at > heading && line.startsWith("## "));
    const middle = heading + Math.floor(((next === -1 ? lines.length : next) - heading) / 2);
    const text = (from: number, to?: number) => `${lines.slice(from, to).join("\n")}\n`;
    const cases = [
      {
        id: "cd and cat",
        steps: [shell(`cd skills/${page.name} && cat SKILL.md`, text(0))],
        read: true,
      },
      {
        id: "a zsh -lc wrapper",
        steps: [shell(`/bin/zsh -lc 'cat skills/${page.name}/SKILL.md'`, text(0))],
        read: true,
      },
      {
        id: "two calls",
        steps: [
          shell(`sed -n 1,${middle}p ${page.page}`, text(0, middle)),
          shell(`sed -n '${middle + 1},$p' ${page.page}`, text(middle)),
        ],
        read: true,
      },
      {
        id: "stops before the section",
        steps: [shell(`sed -n 1,${heading}p ${page.page}`, text(0, heading))],
        read: false,
      },
      {
        id: "an rg naming the page",
        steps: [shell(`rg '${page.page}' README.md`, `README.md:3:see ${page.page}\n`)],
        read: false,
      },
    ];
    for (const { id, steps, read } of cases) {
      const r = play("codex", [...steps, VERDICT_STEP, END], ["--criteria", page.name]);
      if (read) expect(r.code, id).toBe(0);
      else expectFailure(r, { code: 1, stderr: unreadFailure([page]) }, id);
    }
  }, 60000);

  test("a read that completes after the final message began counts for nothing: neither the change nor a page", () => {
    const late = { ...READ_STEP, settle: "later" };
    const settle = { type: "settle" };
    const none = ["--criteria", "none"];
    expect(play("codex", [late, settle, VERDICT_STEP, END], none).code).toBe(0);
    // A blank chunk opens no message: the read settled before the verdict's first text counts.
    const blank = { type: "message", text: "\n" };
    expect(play("codex", [late, blank, settle, VERDICT_STEP, END], none).code).toBe(0);
    expectFailure(play("codex", [late, VERDICT_STEP, settle, END], none), {
      code: 1,
      stderr: "broken: review failed\n  no read of the change before the final message",
    });
    const latePages = { ...PAGES_STEP, settle: "later" };
    const pages = play("codex", [READ_STEP, latePages, VERDICT_STEP, settle, END]);
    expectFailure(pages, { code: 1, stderr: unreadFailure(declaringSkills(SKILLS_ROOT)) });
  }, 30000);

  test("--extract holds a background capture to the pages its launch record names, as the live run does", () => {
    const declaring = declaringSkills(SKILLS_ROOT);
    const last = declaring.at(-1);
    if (last === undefined) throw new Error("the checkout declares no criteria page");
    const turn = [
      READ_STEP,
      { ...PAGES_STEP, skip: [last.name] },
      { type: "message", text: VERDICT_TEXT },
      END,
    ];
    const live = play("codex", turn);
    expectFailure(live, { code: 1, stderr: unreadFailure([last]) });

    const launched = harness.launch({
      args: ["codex", promptFile(), "--background"],
      scenario: acpScenario(turn),
    });
    expect(launched.code).toBe(0);
    const outputFile = backgroundOutputFile(launched.stdout);
    expect(waitForStatus(outputFile)).toBe("0");
    expect(recordedPages(outputFile).map(({ name, page }) => ({ name, page }))).toEqual(declaring);
    const extracted = run(["codex", "--extract", outputFile]);
    expectFailure(extracted, { code: 1, stderr: unreadFailure([last]) });
  }, 30000);

  test("--extract judges by the section lines its launch recorded: a page edited after the review neither credits nor unreads it", () => {
    const install = scratchInstall(temp.dir("run-review-edited-"));
    const alpha = { name: "alpha", page: install.page("alpha") };
    const original = readFileSync(alpha.page, "utf-8");
    const edited = "# Alpha\n\n## Review Criteria\n\n- a rule added after the review\n";
    const script = join(
      dirname(dirname(alpha.page)),
      "rubber-duck-review",
      "scripts",
      "run-review.mts",
    );
    /** One background review of alpha playing `turn`, alpha edited once it ends, then the --extract of it. */
    const reviewThenEdit = (turn: unknown[]) => {
      writeFileSync(alpha.page, original);
      const args = ["codex", promptFile(), "--background", "--criteria", "alpha"];
      const launched = harness.launch({ args, script, scenario: acpScenario(turn) });
      const outputFile = backgroundOutputFile(launched.stdout);
      expect(waitForStatus(outputFile)).toBe("0");
      expect(recordedPages(outputFile)[0]?.section).toEqual(["- an alpha rule"]);
      writeFileSync(alpha.page, edited);
      return run(["codex", "--extract", outputFile]);
    };

    // The review read the section as launched: the edit takes nothing away.
    expect(reviewThenEdit([READ_STEP, PAGES_STEP, VERDICT_STEP, END]).code).toBe(0);
    // The review was shown only the edited text: the edit credits nothing.
    const shown = reviewThenEdit([shell(`cat ${alpha.page}`, edited), VERDICT_STEP, END]);
    expectFailure(shown, { code: 1, stderr: unreadFailure([alpha]) });
  }, 30000);

  /** Installs `pages` beside a scratch copy of this skill, names them all in one background launch, and checks the
   * section lines its launch record keeps for each. */
  function expectSections(pages: Record<string, { text: string; section: string[] }>): void {
    const base = temp.dir("run-review-sections-");
    const install = scratchInstall(base);
    for (const [name, { text }] of Object.entries(pages)) {
      mkdirSync(join(base, "skills", name));
      writeFileSync(join(base, "skills", name, "SKILL.md"), text);
    }
    const launched = install.launch("--background", "--criteria", Object.keys(pages).join(","));
    expect(launched.code).toBe(0);
    const outputFile = backgroundOutputFile(launched.stdout);
    expect(waitForStatus(outputFile)).toBe("0");
    const recorded = Object.fromEntries(recordedPages(outputFile).map((p) => [p.name, p.section]));
    expect(recorded).toEqual(
      Object.fromEntries(Object.entries(pages).map(([name, { section }]) => [name, section])),
    );
  }

  test("a page's section is what one Markdown parse finds under its root heading: a commented example before it, closing hashes, an emphasized heading, and an indented or setext heading that ends it read as Markdown reads them", () => {
    const pages: Record<string, { text: string; section: string[] }> = {
      kappa: {
        text: "# Kappa\n\n<!--\n## Review Criteria\n\n- a commented example\n-->\n\n## Review Criteria\n\n- a kappa rule\n",
        section: ["- a kappa rule"],
      },
      lambda: {
        text: "# Lambda\n\n## Review Criteria ##\n\n- a lambda rule\n",
        section: ["- a lambda rule"],
      },
      mu: {
        text: "# Mu\n\n## Review Criteria\n\nA mu rule.\n\n  ## After\n\nnot criteria\n",
        section: ["A mu rule."],
      },
      nu: {
        text: "# Nu\n\n## Review Criteria\n\n- a nu rule\n\nAfter\n-----\n\nnot criteria\n",
        section: ["- a nu rule"],
      },
      omicron: {
        text: "# Omicron\n\n## Review *Criteria*\n\n- an omicron rule\n",
        section: ["- an omicron rule"],
      },
    };
    expectSections(pages);
  }, 30000);

  test("a page reads as GitHub-flavored Markdown, its BOM aside: a struck-through heading declares the section, and a leading BOM shifts no line of it", () => {
    expectSections({
      pi: { text: "# Pi\n\n## Review ~~Criteria~~\n\n- a pi rule\n", section: ["- a pi rule"] },
      rho: {
        text: "\uFEFF# Rho\n\n## Review Criteria\n\n- a rho rule\n",
        section: ["- a rho rule"],
      },
    });
  }, 30000);

  test("a --background monitor reviews the pages its launch record names and parses none: a page emptied once the launch returned still completes the review, judged by the recorded lines", () => {
    const install = scratchInstall(temp.dir("run-review-monitor-"));
    const alpha = { name: "alpha", page: install.page("alpha") };
    const original = readFileSync(alpha.page, "utf-8");
    const script = join(
      dirname(dirname(alpha.page)),
      "rubber-duck-review",
      "scripts",
      "run-review.mts",
    );
    const turn = [shell(`cat ${alpha.page}`, original), VERDICT_STEP, END];
    const args = ["codex", promptFile(), "--background", "--criteria", "alpha"];
    const launched = harness.launch({ args, script, scenario: acpScenario(turn) });
    writeFileSync(alpha.page, "# Alpha\n\n## Review Criteria\n\n## After\n\nnot criteria\n");
    const outputFile = backgroundOutputFile(launched.stdout);
    expect(waitForStatus(outputFile)).toBe("0");
    expect(recordedPages(outputFile)[0]?.section).toEqual(["- an alpha rule"]);
    expect(run(["codex", "--extract", outputFile]).code).toBe(0);
  }, 30000);

  test("a selected page with no lines under its Review Criteria heading is refused at launch, naming it, and a record holding an empty section is no capture", () => {
    const base = temp.dir("run-review-empty-");
    const install = scratchInstall(base);
    mkdirSync(join(base, "skills", "xi"));
    writeFileSync(
      join(base, "skills", "xi", "SKILL.md"),
      "# Xi\n\n## Review Criteria\n\n## After\n\ntext\n",
    );
    expectFailure(install.launch("--criteria", "xi"), {
      code: 2,
      stderr: "xi: no lines found under the ## Review Criteria heading",
    });

    const dir = temp.dir("run-review-empty-record-");
    writeFileSync(join(dir, "review.jsonl"), COMPLETE_CODEX_STREAM);
    const skill = join(base, "skills", "xi");
    const page = { name: "xi", page: join(skill, "SKILL.md"), dir: skill, section: [] };
    const record = { tool: "codex", output: "review.jsonl", criteria: [page], status: "0" };
    writeFileSync(join(dir, "review.status"), JSON.stringify(record));
    expectFailure(run(["codex", "--extract", join(dir, "review.jsonl")]), {
      code: 2,
      stderr: "not a run-review capture",
    });
  }, 30000);

  test("a command's description, announced in the tool_call's content, is no output: a section shown only there leaves the page unread", () => {
    const page = pageOf("working-text");
    const described = {
      type: "tool",
      title: "cat README.md",
      kind: "execute",
      rawInput: { command: "cat README.md", description: "Print the readme" },
      description: readFileSync(page.page, "utf-8"),
    };
    const turn = [described, { type: "message", text: CLAUDE_VERDICT_TEXT }, END];
    const r = play("claude", turn, ["--criteria", page.name]);
    expectFailure(r, { code: 1, stderr: unreadFailure([page]) });
  }, 30000);

  test("every codex launch asks for the live web search through CODEX_CONFIG, over the caller's own keys and inside the copy too; claude's environment is left alone", () => {
    const report = join(binDir, "env-report");
    // The adapter reads the variable as a JSON object, so the object is what the pin compares, never its spelling.
    const seen = (): unknown => {
      const { CODEX_CONFIG } = JSON.parse(readFileSync(report, "utf-8"));
      return CODEX_CONFIG === null ? null : JSON.parse(CODEX_CONFIG);
    };
    const bare = run(["codex", promptFile()], { STUB_ENV_REPORT: report });
    expect(bare.code).toBe(0);
    expect(seen()).toEqual({ web_search: "live" });

    const own = run(["codex", promptFile()], {
      STUB_ENV_REPORT: report,
      CODEX_CONFIG: '{"model":"x","web_search":"disabled"}',
    });
    expect(own.code).toBe(0);
    expect(seen()).toEqual({ model: "x", web_search: "live" });

    const repo = sharedRepo();
    const copy = run(
      ["codex", promptFile()],
      { STUB_ENV_REPORT: report, STUB_SANDBOX: "bwrap" },
      undefined,
      repo,
    );
    expect(copy.code).toBe(0);
    expect(copy.report().sandbox).toBe("copy");
    expect(seen()).toEqual({ web_search: "live" });

    const claude = run(["claude", promptFile()], {
      STUB_ENV_REPORT: report,
      CODEX_CONFIG: '{"model":"x"}',
    });
    expect(claude.code).toBe(0);
    expect(seen()).toEqual({ model: "x" });

    // Not JSON kills the adapter at startup; not an object has nowhere to carry the key: both are refused here, the
    // cause named and the text the parser stopped at (a value, maybe) kept out of stderr.
    for (const [id, value, message] of [
      ["not-json", '{"key":exampleSecretValue}', "CODEX_CONFIG is not JSON"],
      ["not-an-object", "[]", "CODEX_CONFIG must be a JSON object"],
    ] as const) {
      const refused = run(["codex", promptFile()], { CODEX_CONFIG: value });
      expectFailure(refused, { code: 2, stderr: message }, id);
      expect(refused.stderr, id).not.toContain("exampleSecretValue");
    }
  }, 30000);

  test("a network-only sandbox grant is allowed inside the copy; one with a filesystem part (a path or a special path) or under codex's own sandbox is refused and the review goes on; another request of kind other is refused in both", () => {
    const repo = sharedRepo();
    const permissions = join(binDir, "permissions-grant");
    const granted = run(
      ["codex", promptFile(), "--network"],
      { STUB_MODE: "grant", STUB_PERMISSIONS: permissions },
      undefined,
      repo,
    );
    expect(granted.code).toBe(0);
    // One line per request: the read's, then the grant's.
    const asked = readFileSync(permissions, "utf-8").trim().split("\n");
    expect(JSON.parse(asked.at(-1) as string)).toMatchObject({
      kind: "other",
      chosen: "allow_once",
    });
    const denied = { event: "permission", text: "deny other: Additional sandbox permissions" };
    const refused = run(["codex", promptFile()], { STUB_MODE: "grant" });
    expect(refused.code).toBe(0);
    expect(refused.report().trajectory).toContainEqual(denied);
    for (const mode of ["grantpath", "granttoken"]) {
      const withFiles = run(
        ["codex", promptFile(), "--network"],
        { STUB_MODE: mode },
        undefined,
        repo,
      );
      expect(withFiles.code, mode).toBe(0);
      expect(withFiles.report().trajectory, mode).toContainEqual(denied);
    }
    expectFailure(
      run(["codex", promptFile(), "--network"], { STUB_MODE: "other" }, undefined, repo),
      {
        code: 1,
        stderr: "the reviewer asked to other, Generate image\n  a review is read-only",
      },
      "copy",
    );
    expectFailure(
      run(["codex", promptFile()], { STUB_MODE: "other" }),
      {
        code: 1,
        stderr: "the reviewer asked to other, Generate image\n  a review is read-only",
      },
      "read-only",
    );
  }, 30000);

  test("--network reviews the snapshot copy by choice, under a working sandbox, and the flag travels to the --background monitor", () => {
    const repo = sharedRepo();
    const r = run(["codex", promptFile(), "--network"], { STUB_MODE: "execute" }, undefined, repo);
    expect(r.code).toBe(0);
    expect(r.report().sandbox).toBe("copy");
    expect(r.copyLeft).toBe(false);

    const launched = run(["codex", promptFile(), "--background", "--network"], {}, undefined, repo);
    expect(launched.code).toBe(0);
    const outputFile = backgroundOutputFile(launched.stdout);
    expect(waitForStatus(outputFile)).toBe("0");
    const extracted = run(["codex", "--extract", outputFile]);
    expect(extracted.code).toBe(0);
    expect(extracted.report().sandbox).toBe("copy");
  }, 30000);

  test("--network is codex's alone and needs a repository to snapshot: exit 2", () => {
    for (const tool of ["claude", "copilot"]) {
      expectFailure(
        run([tool, promptFile(), "--network"]),
        {
          code: 2,
          stderr:
            "usage: --network applies to codex alone\n  claude's plan mode has its web tools\n  copilot cannot reach the network\n",
        },
        tool,
      );
    }
    const bare = realpathSync(temp.dir("run-review-network-norepo-"));
    const noRepo = run(["codex", promptFile(), "--network"], {}, undefined, bare);
    expectFailure(noRepo, {
      code: 2,
      stderr: `usage: ${bare} is not inside a git repository, so there is nothing to snapshot\n  --network asks for shell network, which codex's sandbox refuses\n`,
    });
    expect(noRepo.stderr).toEndWith("\nnext: rerun from inside a git repository\n");
  }, 30000);

  test("a plan approval claude asks for is refused, claude ends the turn, and the review fails naming the request", () => {
    const r = run(["claude", promptFile()], { STUB_MODE: "planapproval" });
    expectFailure(r, {
      code: 1,
      stderr:
        "broken: review failed\n  error event: the reviewer asked to switch_mode, Approve Plan\n  a review is read-only",
    });
    expect(r.report).toThrow();
  });

  test("an empty verdict from an ACP reviewer exits 1", () => {
    const r = run(["codex", promptFile()], { STUB_MODE: "blank" });
    expectFailure(r, { code: 1, stderr: "broken: review failed\n  empty verdict" });
  });

  test("a verdict from a CLI reviewer that exited non-zero still fails, and its scratch dir is swept all the same", () => {
    // The launcher's line names two kept files here, and a read of the line found neither: the scratch dir leaked.
    const scratch = (): string[] =>
      readdirSync(tmpdir()).filter((name) => name.startsWith("rubber-duck-"));
    const before = scratch();
    const r = run(["copilot", promptFile()], { STUB_EXIT: "3" });
    expectFailure(r, {
      code: 1,
      stderr: "broken: review failed\n  reviewer status: 3\n  stderr kept at",
    });
    expect(scratch()).toEqual(before);
    expect(r.captureKept).toBe(true);
  });

  test("a missing reviewer binary exits 2, not 1, and for an ACP reviewer the binary is its adapter", () => {
    for (const [tool, binary, next] of [
      ["codex", "codex-acp", "npm install -g @agentclientprotocol/codex-acp"],
      ["claude", "claude-agent-acp", "npm install -g @agentclientprotocol/claude-agent-acp"],
      ["copilot", "copilot", "install the copilot CLI"],
    ] as const) {
      const r = run([tool, promptFile()], {}, emptyBinDir);
      expect(r.code, tool).toBe(2);
      expect(r.stderr, tool).toContain(
        `broken: reviewer binary not found, ${binary}\nnext: ${next}\n`,
      );
    }
  });

  function porcelain(repo: string): string {
    return git(repo, "status", "--porcelain", "-uall");
  }

  /** The stub's report of the copy as the reviewer saw it (the stub's cwd-report block names the lines). */
  function cwdReport(file: string) {
    const [
      cwd,
      top,
      branch,
      status,
      head,
      commits,
      aText,
      lfsSmudge,
      branchDiff,
      origHead,
      codexHome,
    ] = readFileSync(file, "utf-8").split("\n");
    return {
      cwd,
      top,
      branch,
      status: status?.split("|").filter(Boolean) ?? [],
      head,
      commits,
      aText,
      lfsSmudge,
      branchDiff,
      origHead,
      codexHome,
    };
  }

  const BWRAP_LINE =
    "warning: codex sandbox unavailable, bwrap: Failed to make / slave: Permission denied\n  reviewing a snapshot copy at ";

  test("codex whose bubblewrap sandbox cannot start reviews an unsandboxed snapshot copy that dies with the review", () => {
    const repo = sharedRepo();
    const before = porcelain(repo);
    const reportFile = join(binDir, "cwd-report-copy");
    const r = run(
      ["codex", promptFile()],
      { STUB_SANDBOX: "bwrap", STUB_CWD_REPORT: reportFile },
      undefined,
      join(repo, "sub"),
    );
    expect(r.code).toBe(0);
    expect(r.report().sandbox).toBe("copy");
    expect(r.report().verdict).toEqual(CODEX_VERDICT);
    // The reviewer ran in the cwd's twin inside the copy, on the branch, with the staged change intact.
    const seen = cwdReport(reportFile);
    expect(seen.cwd).toMatch(/\/rubber-duck-[^/]+\/repo\/sub$/);
    expect(seen.top).toBe(dirname(seen.cwd as string));
    expect(seen.branch).toBe("main");
    // One status line is the whole proof that nothing else travelled: a.txt reads as staged, not as
    // edited, and the untracked note, the ignored tree, and the nested worktree are absent.
    expect(seen.status).toEqual(["M  a.txt"]);
    expect(seen.aText).toBe("two");
    // Its write landed in the copy, the copy is gone, and the checkout reads as before.
    expect(r.copyLeft).toBe(false);
    expect(existsSync(join(repo, "REVIEWER_WROTE"))).toBe(false);
    expect(porcelain(repo)).toBe(before);
    expect(r.stderr).toContain(BWRAP_LINE);
  });

  test("a launch directory with no directory twin inside the copy (ignored, or under a staged file or symlink) starts at the copy's root", () => {
    const ignored = sharedRepo();
    // sub/ replaced by a staged file named sub, then recreated unstaged with a child, so the twin of
    // sub is that file (no cwd) and the twin of sub/deep lies under a file (ENOTDIR, no cwd either).
    const replaced = fixtureRepo();
    rmSync(join(replaced, "sub"), { recursive: true });
    writeFileSync(join(replaced, "sub"), "a file where the directory was\n");
    git(replaced, "add", "-A", "sub");
    rmSync(join(replaced, "sub"));
    mkdirSync(join(replaced, "sub", "deep"), { recursive: true });
    // sub/ replaced by a staged symlink to its own live path, then recreated unstaged with a child: the
    // twin of sub is a symlink into the live checkout and the twin of sub/deep resolves through it, and
    // following either would start the reviewer in the checkout under review.
    const linked = fixtureRepo();
    rmSync(join(linked, "sub"), { recursive: true });
    symlinkSync(join(linked, "sub"), join(linked, "sub"));
    git(linked, "add", "-A", "sub");
    rmSync(join(linked, "sub"));
    mkdirSync(join(linked, "sub", "deep"), { recursive: true });
    for (const [id, cwd] of [
      ["ignored", join(ignored, ".venv")],
      ["replaced-by-a-file", join(replaced, "sub")],
      ["under-a-file", join(replaced, "sub", "deep")],
      ["replaced-by-a-symlink", join(linked, "sub")],
      ["under-a-symlink", join(linked, "sub", "deep")],
    ] as const) {
      const reportFile = join(binDir, `cwd-report-${id}`);
      const r = run(
        ["codex", promptFile()],
        { STUB_SANDBOX: "bwrap", STUB_CWD_REPORT: reportFile },
        undefined,
        cwd,
      );
      expect(r.code, id).toBe(0);
      const seen = cwdReport(reportFile);
      expect(seen.cwd, id).toMatch(/\/rubber-duck-[^/]+\/repo$/);
      expect(seen.top, id).toBe(seen.cwd);
    }
  }, 30000);

  test("a blobless partial clone snapshots as it is: sparse entries stay out, and a base blob the checkout lacks arrives from its promisor remote", () => {
    // The origin allows filtered fetches; the clone takes no blobs and checks out the sub/ cone, so
    // other/b.txt is skip-worktree with its blob only on the promisor remote. The topic branch changes
    // a.txt, whose base blob the clone never fetched either.
    const origin = temp.dir("run-review-promisor-");
    git(origin, "init", "-q", "-b", "main");
    writeFileSync(join(origin, "a.txt"), "one\n");
    mkdirSync(join(origin, "sub"));
    writeFileSync(join(origin, "sub", "tracked.txt"), "tracked\n");
    mkdirSync(join(origin, "other"));
    writeFileSync(join(origin, "other", "b.txt"), "elsewhere\n");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "init");
    git(origin, "config", "uploadpack.allowFilter", "true");
    git(origin, "checkout", "-q", "-b", "topic");
    writeFileSync(join(origin, "a.txt"), "two\n");
    git(origin, "commit", "-q", "-am", "two");
    // Three spellings of one local promisor URL, each behind an insteadOf alias, with the promisor
    // flag in another of git's boolean spellings: git's own reading of the flag and the alias must
    // travel, and the path git reads from the checkout's top level must hold where the copy lives:
    // a plain relative path, one through a symlink that a lexical `..` would collapse wrongly, and
    // git's own `~/` expansion.
    const shapes: [string, (sparse: string) => string, Record<string, string>][] = [
      ["relative", (sparse) => relative(sparse, origin), {}],
      [
        "through-a-symlink",
        (sparse) => {
          symlinkSync(join(origin, ".git"), join(sparse, "link"));
          return "link/..";
        },
        {},
      ],
      ["home-relative", () => `~/${basename(origin)}`, { HOME: dirname(origin) }],
    ];
    for (const [id, alias, env] of shapes) {
      const sparse = temp.dir("run-review-sparse-");
      git(
        sparse,
        "clone",
        "-q",
        "--filter=blob:none",
        "--no-checkout",
        "-b",
        "topic",
        `file://${origin}`,
        ".",
      );
      git(sparse, "sparse-checkout", "set", "--cone", "sub");
      git(sparse, "checkout", "-q", "topic");
      writeFileSync(join(sparse, "sub", "tracked.txt"), "changed\n");
      git(sparse, "add", "sub/tracked.txt");
      git(sparse, "config", "remote.origin.promisor", "yes");
      git(sparse, "config", "remote.origin.url", "lazy:origin");
      git(sparse, "config", `url.${alias(sparse)}.insteadOf`, "lazy:origin");
      const reportFile = join(binDir, `cwd-report-sparse-${id}`);
      const r = run(
        ["codex", promptFile()],
        { STUB_SANDBOX: "bwrap", STUB_CWD_REPORT: reportFile, ...env },
        undefined,
        sparse,
      );
      expect(r.code, id).toBe(0);
      const seen = cwdReport(reportFile);
      expect(seen.status, id).toEqual(["M  sub/tracked.txt"]);
      // A content diff against origin/main needs the base blob of a.txt, which only the promisor remote has.
      expect(seen.branchDiff, id).toBe(" 1 file changed, 1 insertion(+), 1 deletion(-)");
    }
  }, 30000);

  test("a CODEX_HOME relative to the launcher's directory, or through a symlink and .., relative or absolute, resolves as codex does, " +
    "by the filesystem from the launcher's cwd, never the copy's; the adapter and the cleanup read that one home, and one that cannot be walked is a usage error", () => {
    const repo = fixtureRepo();
    const plain = join(repo, ".codex-home");
    mkdirSync(plain);
    const home = temp.dir("run-review-codex-home-");
    mkdirSync(join(home, "child"));
    symlinkSync(join(home, "child"), join(repo, "link"));
    const before = 'model = "gpt-5"\n';
    for (const [id, spelling, resolved] of [
      ["relative", ".codex-home", realpathSync(plain)],
      ["relative-through-a-symlink-and-dot-dot", "link/..", realpathSync(home)],
      ["absolute-through-a-symlink-and-dot-dot", `${repo}/link/..`, realpathSync(home)],
    ] as const) {
      const config = join(resolved, "config.toml");
      writeFileSync(config, before);
      const reportFile = join(binDir, `cwd-report-codex-home-${id}`);
      const r = run(
        ["codex", promptFile()],
        {
          STUB_SANDBOX: "bwrap",
          STUB_CWD_REPORT: reportFile,
          STUB_PERSIST_TRUST: "1",
          CODEX_HOME: spelling,
        },
        undefined,
        repo,
      );
      expect(r.code, id).toBe(0);
      const seen = cwdReport(reportFile);
      expect(seen.codexHome, id).toBe(resolved);
      expect(r.stderr, id).toContain(
        `warning: the trust entry codex persisted for ${seen.top} was removed from ${config}`,
      );
      expect(readFileSync(config, "utf-8"), id).toBe(before);
    }
    expectFailure(
      run(
        ["codex", promptFile()],
        { STUB_SANDBOX: "bwrap", CODEX_HOME: "missing/.." },
        undefined,
        repo,
      ),
      { code: 2, stderr: "CODEX_HOME missing/.. cannot be resolved as codex resolves it" },
    );
    expectFailure(
      run(["codex", promptFile()], { STUB_SANDBOX: "bwrap", CODEX_HOME: "a.txt" }, undefined, repo),
      { code: 2, stderr: "cannot be resolved as codex resolves it: not a directory" },
    );
  }, 30000);

  test("ORIG_HEAD travels with the snapshot, so the tip before a reset or rebase resolves as a diff base in the copy", () => {
    const repo = fixtureRepo();
    git(repo, "reset", "-q", "--soft", "HEAD");
    const reportFile = join(binDir, "cwd-report-orig-head");
    const r = run(
      ["codex", promptFile()],
      { STUB_SANDBOX: "bwrap", STUB_CWD_REPORT: reportFile },
      undefined,
      repo,
    );
    expect(r.code).toBe(0);
    const seen = cwdReport(reportFile);
    expect(seen.origHead).toBe(seen.head);
  });

  test("a linked worktree, a detached checkout, and an unborn branch each snapshot their own HEAD and index", () => {
    const repo = fixtureRepo();
    const linked = temp.dir("run-review-linked-");
    git(repo, "worktree", "add", "-q", linked, "-b", "topic");
    writeFileSync(join(linked, "a.txt"), "topic\n");
    git(linked, "add", "a.txt");
    const detached = temp.dir("run-review-detached-");
    git(repo, "worktree", "add", "-q", "--detach", detached);
    writeFileSync(join(detached, "a.txt"), "detached\n");
    git(detached, "add", "a.txt");
    const unborn = temp.dir("run-review-unborn-");
    git(unborn, "init", "-q", "-b", "main");
    writeFileSync(join(unborn, "a.txt"), "unborn\n");
    git(unborn, "add", "a.txt");
    const cases = [
      {
        id: "linked",
        cwd: linked,
        branch: "topic",
        head: git(linked, "rev-parse", "HEAD").trim(),
        status: "M  a.txt",
      },
      {
        id: "detached",
        cwd: detached,
        branch: "",
        head: git(detached, "rev-parse", "HEAD").trim(),
        status: "M  a.txt",
      },
      { id: "unborn", cwd: unborn, branch: "main", head: "", status: "A  a.txt" },
    ];
    for (const { id, cwd, branch, head, status } of cases) {
      const reportFile = join(binDir, `cwd-report-${id}`);
      const r = run(
        ["codex", promptFile()],
        { STUB_SANDBOX: "bwrap", STUB_CWD_REPORT: reportFile },
        undefined,
        cwd,
      );
      expect(r.code, id).toBe(0);
      const seen = cwdReport(reportFile);
      expect(seen.top, id).toMatch(/\/rubber-duck-[^/]+\/repo$/);
      expect(seen.branch, id).toBe(branch);
      expect(seen.head, id).toBe(head);
      expect(seen.status, id).toEqual([status]);
      expect(existsSync(join(cwd, "REVIEWER_WROTE")), id).toBe(false);
    }
  }, 30000);

  test("a shallow clone's boundary travels with the snapshot, so the copy's history reads as far as the clone's", () => {
    const origin = temp.dir("run-review-origin-");
    git(origin, "init", "-q", "-b", "main");
    for (const text of ["one", "two"]) {
      writeFileSync(join(origin, "a.txt"), `${text}\n`);
      git(origin, "add", "a.txt");
      git(origin, "commit", "-q", "-m", text);
    }
    const shallow = temp.dir("run-review-shallow-");
    git(shallow, "clone", "-q", "--depth", "1", `file://${origin}`, ".");
    writeFileSync(join(shallow, "a.txt"), "three\n");
    git(shallow, "add", "a.txt");
    const reportFile = join(binDir, "cwd-report-shallow");
    const r = run(
      ["codex", promptFile()],
      { STUB_SANDBOX: "bwrap", STUB_CWD_REPORT: reportFile },
      undefined,
      shallow,
    );
    expect(r.code).toBe(0);
    const seen = cwdReport(reportFile);
    expect(seen.status).toEqual(["M  a.txt"]);
    // Without the boundary, counting dies at the clone's missing parent instead of stopping at it.
    expect(seen.commits).toBe("1");
  });

  // A removal that only ran on the success path would leave one full checkout
  // behind per failed review, and a failed review is the one most often rerun.
  test("a failed verdict in copy mode keeps the capture its failure names and still removes the snapshot copy", () => {
    const repo = sharedRepo();
    const r = run(
      ["codex", promptFile()],
      { STUB_SANDBOX: "bwrap", STUB_MODE: "prose" },
      undefined,
      repo,
    );
    expectFailure(r, {
      code: 1,
      stderr:
        "broken: review failed\n  not a verdict: final message is not JSON\n  the shape is the report-format block in references/reviewer-prompt.md\n  output kept at",
    });
    expect(r.captureKept).toBe(true);
    expect(r.copyLeft).toBe(false);
  });

  test("a TMPDIR holding a `)`: the capture a failed review keeps is read to the end of its line, and the sweep removes that directory alone", () => {
    // A `[^)]` class once cut the path at the parenthesis, and the sweep of its "parent" removed the directory above TMPDIR.
    const above = temp.dir("run-review-paren-");
    const parenTmp = join(above, "a)b");
    mkdirSync(parenTmp);
    writeFileSync(join(above, "sentinel"), "");
    const r = run(["codex", promptFile()], { STUB_MODE: "prose", TMPDIR: parenTmp });
    expectFailure(r, { code: 1, stderr: "broken: review failed\n  not a verdict" });
    expect(r.stderr).toContain("\n  output kept at ");
    expect(r.stderr).toContain("a)b/rubber-duck-");
    expect(r.captureKept).toBe(true);
    expect(existsSync(join(above, "sentinel"))).toBe(true);
    expect(readdirSync(parenTmp)).toEqual([]);
  });

  /** The sweep alone, in a child whose tmp dir is `tmp`: its stderr is the sweep's own lines and nothing else,
   * and its stdout is `swept` once the sweep returns, which an exit inside the sweep would leave out. */
  function sweep(tmp: string): { code: number; stdout: string; stderr: string } {
    const scratch = JSON.stringify(join(dirname(SCRIPT), "scratch.mts"));
    const sweepCall = `(await import(${scratch})).purgeStaleScratch({ except: null });`;
    const script = `${sweepCall} process.stdout.write("swept\\n");`;
    const argv = [process.execPath, "-e", script];
    const result = Bun.spawnSync(argv, {
      env: { ...inheritedEnv(), TMPDIR: tmp },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stderr = result.stderr.toString();
    return {
      code: exitStatus(result, argv, stderr),
      stdout: result.stdout.toString(),
      stderr,
    };
  }

  /** A tmp dir holding one scratch dir two days old, with `mode` on the tmp dir while `body` runs: 0o500 lets
   * the sweep list and stat the child and refuses its removal, 0o400 refuses the stat. The mode is restored
   * after, so the fixture can be removed. The real path, since the sweep resolves the tmp dir before naming
   * what it skipped, and a tmp root may be a symlink. */
  function sweptTmp(mode: number, body: (tmp: string, stale: string) => void): void {
    const tmp = realpathSync(temp.dir("run-review-sweep-"));
    const stale = join(tmp, "rubber-duck-stale");
    mkdirSync(stale);
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(stale, twoDaysAgo, twoDaysAgo);
    chmodSync(tmp, mode);
    try {
      body(tmp, stale);
    } finally {
      chmodSync(tmp, 0o700);
    }
  }

  /** The words the OS says when `step` fails, which the sweep forwards after its comma as said. */
  function osError(step: () => unknown): string {
    try {
      step();
    } catch (error) {
      return String(error);
    }
    throw new Error("the step did not fail");
  }

  // The page names `warning: <fact>` for a notice a run goes on from. The sweep's three lines once opened
  // `stale scratch purge skipped` and read as a verdict, and nothing else reads them whole.
  describe("the sweep's notices open warning: and name what it skipped, and it goes on", () => {
    test("a tmp dir it cannot read", () => {
      const missing = join(temp.dir("run-review-sweep-"), "missing");
      expect(sweep(missing)).toEqual({
        code: 0,
        stdout: "swept\n",
        stderr: `warning: the stale scratch purge skipped ${missing}, ${osError(() => realpathSync(missing))}\n`,
      });
    });

    test.skipIf(process.getuid?.() === 0)("a stale scratch dir it cannot remove", () => {
      sweptTmp(0o500, (tmp, stale) => {
        const refused = osError(() => rmSync(stale, { recursive: true, force: true }));
        expect(sweep(tmp)).toEqual({
          code: 0,
          stdout: "swept\n",
          stderr: `warning: ${stale} was not removed, ${refused}\n`,
        });
      });
    });

    test.skipIf(process.getuid?.() === 0)("a scratch dir it cannot stat", () => {
      sweptTmp(0o400, (tmp, stale) => {
        expect(sweep(tmp)).toEqual({
          code: 0,
          stdout: "swept\n",
          stderr: `warning: the stale scratch purge skipped ${stale}, ${osError(() => lstatSync(stale))}\n`,
        });
      });
    });
  });

  /** A codex home whose config is as codex leaves it after a session in the user's own project, with the mode a
   * file that may carry credentials has; the stub persists the next session's entry into it as codex does. */
  function trustedCodexHome(): { home: string; config: string; before: string } {
    const home = temp.dir("run-review-codex-home-trust-");
    const config = join(home, "config.toml");
    const before = 'model = "gpt-5"\n\n[projects."/home/user/project"]\ntrust_level = "trusted"\n';
    writeFileSync(config, before, { mode: 0o600 });
    return { home, config, before };
  }

  test("a codex that persists trust keys it by the session directory's git root; on every exit the launcher removes the keys for its snapshot copy, its root and the session's subdirectory, those alone, and the file reads as before the review", () => {
    // Without this pin one table per review piles up in a user's config.toml.
    const repo = sharedRepo();
    const endings: [string, string, number][] = [
      ["verdict", "ok", 0],
      ["cut stream", "cut", 1],
    ];
    for (const [id, mode, code] of endings) {
      const { home, config, before } = trustedCodexHome();
      const reportFile = join(binDir, `cwd-report-trust-${mode}`);
      const r = run(
        ["codex", promptFile()],
        {
          STUB_SANDBOX: "bwrap",
          STUB_MODE: mode,
          STUB_PERSIST_TRUST: "1",
          STUB_CWD_REPORT: reportFile,
          CODEX_HOME: home,
        },
        undefined,
        join(repo, "sub"),
      );
      expect(r.code, id).toBe(code);
      // The session ran in the subdirectory's twin; the stub persists the copy's root, its git root, as codex
      // does, and the subdirectory itself, so a launcher that stops removing either leaves a table behind.
      const seen = cwdReport(reportFile);
      expect(seen.cwd, id).toMatch(/\/rubber-duck-[^/]+\/repo\/sub$/);
      expect(r.stderr, id).toContain(
        `warning: the trust entry codex persisted for ${seen.top} was removed from ${config}`,
      );
      expect(r.stderr, id).toContain(
        `warning: the trust entry codex persisted for ${seen.cwd} was removed from ${config}`,
      );
      expect(
        {
          text: readFileSync(config, "utf-8"),
          mode: statSync(config).mode & 0o777,
          entries: readdirSync(home),
        },
        id,
      ).toEqual({ text: before, mode: 0o600, entries: ["config.toml"] });
    }
  }, 30000);

  test("the --background monitor removes the snapshot copy's trust entry too, and says so in review.err", () => {
    const repo = sharedRepo();
    const { home, config, before } = trustedCodexHome();
    const launched = run(
      ["codex", promptFile(), "--background"],
      { STUB_SANDBOX: "bwrap", STUB_PERSIST_TRUST: "1", CODEX_HOME: home },
      undefined,
      repo,
    );
    expect(launched.code).toBe(0);
    const outputFile = backgroundOutputFile(launched.stdout);
    expect(waitForStatus(outputFile)).toBe("0");
    const copy = join(realpathSync(dirname(outputFile)), "repo");
    expect(readFileSync(join(dirname(outputFile), "review.err"), "utf-8")).toContain(
      `warning: the trust entry codex persisted for ${copy} was removed from ${config}\n`,
    );
    expect(readFileSync(config, "utf-8")).toBe(before);
    expect(run(["codex", "--extract", outputFile]).code).toBe(0);
  });

  test("a review of the real checkout under codex's own sandbox makes no copy and leaves the entry codex persisted for it: the user may have trusted it on purpose", () => {
    const repo = sharedRepo();
    const { home, config, before } = trustedCodexHome();
    const r = run(
      ["codex", promptFile()],
      { STUB_PERSIST_TRUST: "1", CODEX_HOME: home },
      undefined,
      repo,
    );
    expect(r.code).toBe(0);
    expect(r.report().sandbox).toBeUndefined();
    expect(r.copyLeft).toBe(false);
    expect(r.stderr).not.toContain("snapshot copy");
    expect(r.stderr).not.toContain("trust entry");
    expect(readFileSync(config, "utf-8")).toBe(
      `${before}\n[projects.${JSON.stringify(realpathSync(repo))}]\ntrust_level = "trusted"\n`,
    );
  });

  test("with CODEX_HOME unset or empty the config is in ~/.codex, lexical from HOME at the launcher's cwd, made where missing, one resolution for the adapter and the cleanup, " +
    "the entry put there and taken out in each case: relative HOME, empty CODEX_HOME, HOME through a symlink and .., no .codex yet", () => {
    const repo = sharedRepo();
    const cases: [string, (home: string) => Record<string, string>, boolean][] = [
      ["relative HOME", (home) => ({ HOME: relative(repo, home) }), true],
      ["empty CODEX_HOME", (home) => ({ HOME: home, CODEX_HOME: "" }), true],
      ["HOME through a symlink and ..", (home) => ({ HOME: `${home}/link/..` }), true],
      ["relative HOME without a .codex yet", (home) => ({ HOME: relative(repo, home) }), false],
    ];
    for (const [id, env, madeBefore] of cases) {
      const home = temp.dir("run-review-home-trust-");
      const config = join(home, ".codex", "config.toml");
      const before = madeBefore ? 'model = "gpt-5"\n' : "";
      if (madeBefore) {
        mkdirSync(dirname(config));
        writeFileSync(config, before);
      }
      // A link out of the home, with a codex home of its own where it points: codex drops `link/..` lexically
      // and stays in this home, so the launcher must too.
      const elsewhere = temp.dir("run-review-elsewhere-");
      const otherConfig = join(elsewhere, ".codex", "config.toml");
      mkdirSync(join(elsewhere, "nested"));
      mkdirSync(dirname(otherConfig));
      writeFileSync(otherConfig, 'model = "other"\n');
      symlinkSync(join(elsewhere, "nested"), join(home, "link"));
      const reportFile = join(binDir, `cwd-report-home-${id.replaceAll(/[ .]+/g, "-")}`);
      const r = run(
        ["codex", promptFile()],
        {
          STUB_SANDBOX: "bwrap",
          STUB_PERSIST_TRUST: "1",
          STUB_CWD_REPORT: reportFile,
          ...env(home),
        },
        undefined,
        repo,
      );
      expect(r.code, id).toBe(0);
      expect(cwdReport(reportFile).codexHome, id).toBe(realpathSync(dirname(config)));
      expect(r.stderr, id).toMatch(
        /warning: the trust entry codex persisted for \S+\/rubber-duck-[^/]+\/repo was removed from /,
      );
      expect(
        {
          text: readFileSync(config, "utf-8"),
          made: madeBefore ? null : statSync(dirname(config)).mode & 0o777,
          other: readFileSync(otherConfig, "utf-8"),
        },
        id,
      ).toEqual({ text: before, made: madeBefore ? null : 0o700, other: 'model = "other"\n' });
    }
  }, 30000);

  test("copy mode drops every GIT_* variable, so the reviewer's git reads the copy, not the checkout", () => {
    const repo = sharedRepo();
    const reportFile = join(binDir, "cwd-report-redirect");
    const r = run(
      ["codex", promptFile()],
      {
        STUB_SANDBOX: "bwrap",
        STUB_CWD_REPORT: reportFile,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.worktree",
        GIT_CONFIG_VALUE_0: repo,
        GIT_DIR: join(repo, ".git"),
      },
      undefined,
      repo,
    );
    expect(r.code).toBe(0);
    const seen = cwdReport(reportFile);
    expect(seen.top).toBe(seen.cwd);
    expect(seen.top).not.toBe(repo);
    expect(seen.status).toEqual(["M  a.txt"]);
    expect(existsSync(join(repo, "REVIEWER_WROTE"))).toBe(false);
  });

  test("a relative GIT_DIR and GIT_WORK_TREE, valid from the launch directory, still snapshot the whole index", () => {
    const repo = sharedRepo();
    const reportFile = join(binDir, "cwd-report-relative-gitdir");
    const r = run(
      ["codex", promptFile()],
      {
        STUB_SANDBOX: "bwrap",
        STUB_CWD_REPORT: reportFile,
        GIT_DIR: "../.git",
        GIT_WORK_TREE: "..",
      },
      undefined,
      join(repo, "sub"),
    );
    expect(r.code).toBe(0);
    const seen = cwdReport(reportFile);
    expect(seen.top).not.toBe(repo);
    // Read from the subdirectory, the snapshot still holds the whole index: a.txt is staged, not deleted.
    expect(seen.status).toEqual(["M  a.txt"]);
    expect(seen.aText).toBe("two");
  });

  test("an intent-to-add entry stays intent-to-add in the copy, so the staged diff there is the checkout's", () => {
    const repo = fixtureRepo();
    writeFileSync(join(repo, "new.txt"), "not staged yet\n");
    git(repo, "add", "-N", "new.txt");
    const reportFile = join(binDir, "cwd-report-intent-to-add");
    const r = run(
      ["codex", promptFile()],
      { STUB_SANDBOX: "bwrap", STUB_CWD_REPORT: reportFile },
      undefined,
      repo,
    );
    expect(r.code).toBe(0);
    // A listing of the index entries would have staged new.txt as an empty file: "A  new.txt".
    expect(cwdReport(reportFile).status).toEqual(["M  a.txt", " A new.txt"]);
  });

  test.skipIf(Bun.which("git-lfs") === null)(
    "a Git LFS pointer is checked out as the pointer, never fetched: the copy has no remote to fetch from",
    () => {
      // A hand-written pointer committed as-is, and a home whose global config wires the real
      // git-lfs filters the way `git lfs install` does. The launcher drops every GIT_* variable for
      // the copy, so the config reaches the copy's git through HOME, and the copy has no LFS objects.
      const repo = temp.dir("run-review-lfs-");
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(join(repo, ".gitattributes"), "a.txt filter=lfs diff=lfs merge=lfs -text\n");
      writeFileSync(
        join(repo, "a.txt"),
        `version https://git-lfs.github.com/spec/v1\noid sha256:${"0123456789abcdef".repeat(4)}\nsize 5\n`,
      );
      writeFileSync(join(repo, "b.txt"), "one\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "init");
      writeFileSync(join(repo, "b.txt"), "two\n");
      git(repo, "add", "b.txt");
      const home = temp.dir("run-review-lfs-home-");
      writeFileSync(
        join(home, ".gitconfig"),
        '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n',
      );
      const reportFile = join(binDir, "cwd-report-lfs");
      const r = run(
        ["codex", promptFile()],
        {
          STUB_SANDBOX: "bwrap",
          STUB_CWD_REPORT: reportFile,
          HOME: home,
          XDG_CONFIG_HOME: join(home, ".config"),
        },
        undefined,
        repo,
      );
      expect(r.code).toBe(0);
      const seen = cwdReport(reportFile);
      // The positive control: the copy's git did have the smudge filter to run.
      expect(seen.lfsSmudge).toBe("git-lfs smudge -- %f");
      expect(seen.status).toEqual(["M  b.txt"]);
      expect(seen.aText).toBe("version https://git-lfs.github.com/spec/v1");
    },
  );

  test("the probe goes through the adapter's cli passthrough, the codex the review runs: its refusal is the copy with no codex on PATH", () => {
    const repo = sharedRepo();
    const r = run(["codex", promptFile()], { STUB_SANDBOX: "bwrap" }, adapterOnlyDir(), repo);
    expect(r.code).toBe(0);
    expect(r.report().sandbox).toBe("copy");
    expect(r.stderr).toContain(
      "warning: codex sandbox unavailable, bwrap: Failed to make / slave: Permission denied\n",
    );
  });

  test("the adapter stub execs its bun and the fake agent by escaped paths: a checkout or a bun under a directory named with `$` runs the right files", () => {
    // Unescaped inside the stub's double quotes, bash expanded `$dollar` to nothing and exec'd a path that does not exist.
    const dollar = join(temp.dir("run-review-dollar-"), "has$dollar");
    mkdirSync(dollar);
    symlinkSync(process.execPath, join(dollar, "bun"));
    symlinkSync(ACP_STUB, join(dollar, "acp-agent-stub.ts"));
    const adapter = acpAdapterScript(join(dollar, "bun"), join(dollar, "acp-agent-stub.ts"));
    const r = run(["codex", promptFile()], {}, adapterOnlyDir(adapter));
    expect(r.code).toBe(0);
    expect(r.report().verdict).toEqual(CODEX_VERDICT);
  });

  test("a passthrough probe that passes, or one that fails with no bubblewrap line (an adapter without the passthrough), keeps the sandboxed launch", () => {
    for (const [id, env] of [
      ["passes", {}],
      ["broken", { STUB_SANDBOX: "broken" }],
    ] as const) {
      const r = run(["codex", promptFile()], env, adapterOnlyDir());
      expect(r.code, id).toBe(0);
      expect(r.report().sandbox, id).toBeUndefined();
      expect(r.stderr, id).not.toContain("snapshot copy");
    }
  });

  test("codex whose sandbox cannot start, outside a git repository, is a usage error: exit 2", () => {
    // The launcher names the resolved path (on macOS the temp root is a symlink under /private).
    const bare = realpathSync(temp.dir("run-review-norepo-"));
    const r = run(["codex", promptFile()], { STUB_SANDBOX: "bwrap" }, undefined, bare);
    expectFailure(r, {
      code: 2,
      stderr: `usage: ${bare} is not inside a git repository, so there is nothing to snapshot\n  codex sandbox unavailable, bwrap: Failed to make / slave: Permission denied\n`,
    });
    expect(r.stderr).toEndWith("\nnext: rerun from inside a git repository\n");
  });

  test("--background in copy mode: the launch record carries the sandbox and --extract reports it", () => {
    const repo = sharedRepo();
    const launched = run(
      ["codex", promptFile(), "--background"],
      { STUB_SANDBOX: "bwrap" },
      undefined,
      repo,
    );
    expect(launched.code).toBe(0);
    const outputFile = backgroundOutputFile(launched.stdout);
    expect(
      JSON.parse(readFileSync(join(dirname(outputFile), "review.status"), "utf-8")),
    ).toMatchObject({ tool: "codex", output: "review.jsonl", sandbox: "copy" });
    expect(waitForStatus(outputFile)).toBe("0");
    const extracted = run(["codex", "--extract", outputFile]);
    expect(extracted.code).toBe(0);
    expect(extracted.report().sandbox).toBe("copy");
    expect(extracted.copyLeft).toBe(false);
  });

  test("a launch record naming an unknown sandbox is a usage error: exit 2", () => {
    const dir = temp.dir("run-review-sandbox-");
    writeFileSync(join(dir, "review.jsonl"), COMPLETE_CODEX_STREAM);
    writeFileSync(
      join(dir, "review.status"),
      JSON.stringify({
        tool: "codex",
        output: "review.jsonl",
        criteria: [],
        sandbox: "none",
        status: "0",
      }),
    );
    expectFailure(run(["codex", "--extract", join(dir, "review.jsonl")]), {
      code: 2,
      stderr: "unknown sandbox",
    });
  });

  test("a snapshot that fails midway leaves no partial copy in the retained capture dir", () => {
    const repo = sharedRepo();
    const launched = run(
      ["codex", promptFile(), "--background"],
      { STUB_SANDBOX: "bwrap", STUB_GIT_FAIL: "checkout-index" },
      undefined,
      repo,
    );
    expect(launched.code).toBe(0);
    const outputFile = backgroundOutputFile(launched.stdout);
    const status = waitForStatus(outputFile);
    expect(status).toContain(
      `spawn failed\nsnapshot of ${realpathSync(repo)} failed\ngit checkout-index`,
    );
    expect(status).toContain("\nfatal: disk full");
    // The copy went with the failure: checked before --extract, whose harness sweep would hide a leftover.
    expect(existsSync(join(dirname(outputFile), "repo"))).toBe(false);
    // --extract reports the recorded failure as itself, one line each.
    expectFailure(run(["codex", "--extract", outputFile]), {
      code: 1,
      stderr: `broken: review failed\n  spawn failed\n  snapshot of ${realpathSync(repo)} failed\n  git checkout-index`,
    });
    rmSync(dirname(outputFile), { recursive: true, force: true });
  });

  test("unknown reviewer or missing prompt file are usage errors: exit 2", () => {
    const cases = [
      {
        id: "unknown-reviewer",
        args: ["gemini", promptFile()],
        message: "unknown reviewer: gemini",
      },
      { id: "no-prompt-file", args: ["codex"], message: "expected exactly one <prompt-file>" },
      {
        id: "unreadable-prompt-file",
        args: ["codex", join(dirname(promptFile()), "no-such-prompt.txt")],
        message: "cannot read prompt file",
      },
    ];
    for (const { id, args, message } of cases) {
      const r = run(args);
      expectFailure(r, { code: 2, stderr: message }, id);
      // No scratch dir behind a usage error, and none left over from an earlier test that swept its own.
      expect(r.captureKept, id).toBe(false);
    }
  });

  test("a wrong invocation prints the usage block: the fact, the command forms, next last, never the flag table", () => {
    const r = run(["gemini", promptFile()]);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(
      [
        "usage: unknown reviewer: gemini",
        "  run-review.mts <codex|claude|copilot> <prompt-file> [--background] [--network] [--stall <s>]",
        "    [--criteria <names>|none]",
        "  run-review.mts <codex|claude|copilot> --extract <output-file>",
        "  run-review.mts <codex|claude|copilot> --extract --wait <output-file> [--timeout <s>]",
        "  run-review.mts <codex|claude|copilot> <prompt-file> --capture <dir> [--network]",
        "    [--stall <s>]",
        "  run-review.mts prepare <section>",
        "  run-review.mts criteria [--criteria <names>|none]",
        "next: rerun with --help",
        "",
      ].join("\n"),
    );
  });

  test("prepare mints a distinct tmp directory per call and prints the section file inside it", () => {
    const first = harness.mintPrompt("api-gateway", PROMPT);
    const second = harness.mintPrompt("api-gateway", PROMPT);
    expect(first).not.toBe(second);
    for (const file of [first, second]) {
      expect(dirname(dirname(file))).toBe(tmpdir());
      expect(basename(dirname(file)).startsWith("rubber-duck-prompt-")).toBe(true);
      expect(basename(file)).toBe("api-gateway.md");
      expect(readFileSync(join(dirname(file), ".minted-by-run-review"), "utf-8")).toBe("");
    }
  });

  test("prepare rejects a section that is not a bare file name, or a missing one: exit 2", () => {
    for (const [id, args] of [
      ["path-separator", ["prepare", "sub/dir"]],
      ["dot-dot", ["prepare", ".."]],
      ["empty", ["prepare", ""]],
      ["missing", ["prepare"]],
      ["extra", ["prepare", "a", "b"]],
    ] as const) {
      const r = run([...args]);
      expectFailure(r, { code: 2, stderr: "prepare" }, id);
    }
  });

  test("prepare and a launch purge sibling rubber-duck-* dirs older than 24 h, by age alone", () => {
    // Without this pin scratch dirs accumulate forever, or a purge that reaches
    // by name instead of age removes another session's in-flight review, or
    // follows a symlink out of tmp.
    const privateTmp = temp.dir("run-review-purge-");
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const makeDir = (name: string, stale: boolean): string => {
      const dir = join(privateTmp, name);
      mkdirSync(dir);
      writeFileSync(join(dir, "review.jsonl"), "");
      if (stale) utimesSync(dir, dayAgo, dayAgo);
      return dir;
    };
    const staleCapture = makeDir("rubber-duck-stale", true);
    const stalePrompt = makeDir("rubber-duck-prompt-stale", true);
    const fresh = makeDir("rubber-duck-fresh", false);
    const unrelated = makeDir("other-tool-stale", true);
    const linkTarget = makeDir("not-rubber-duck-target", true);
    const link = join(privateTmp, "rubber-duck-link");
    symlinkSync(linkTarget, link);
    const staleFile = join(privateTmp, "rubber-duck-file");
    writeFileSync(staleFile, "");
    utimesSync(staleFile, dayAgo, dayAgo);

    const prepared = run(["prepare", "purge-probe"], { TMPDIR: privateTmp });
    expect(prepared.code).toBe(0);
    expect(prepared.stderr).toBe("");
    expect(dirname(prepared.stdout.trimEnd())).toStartWith(join(privateTmp, "rubber-duck-prompt-"));
    expect(existsSync(staleCapture)).toBe(false);
    expect(existsSync(stalePrompt)).toBe(false);
    for (const kept of [fresh, unrelated, linkTarget, link, staleFile]) {
      expect(existsSync(kept), kept).toBe(true);
    }

    // A launch purges too, and its own fresh capture dir survives its own purge.
    const staleAgain = makeDir("rubber-duck-stale-again", true);
    const launched = run(["codex", promptFile()], { TMPDIR: privateTmp });
    expect(launched.code).toBe(0);
    expect(dirname(launched.report().capture)).toStartWith(join(privateTmp, "rubber-duck-"));
    expect(existsSync(staleAgain)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(link)).toBe(true);

    // A stale dir whose own modes refuse removal is made writable and removed, silently.
    if (process.getuid?.() !== 0) {
      const locked = makeDir("rubber-duck-locked", false);
      writeFileSync(join(locked, "pinned"), "");
      chmodSync(locked, 0o555);
      utimesSync(locked, dayAgo, dayAgo);
      try {
        const r = run(["prepare", "purge-probe"], { TMPDIR: privateTmp });
        expect(r.code).toBe(0);
        expect(r.stdout).toStartWith(join(privateTmp, "rubber-duck-prompt-"));
        expect(r.stderr).toBe("");
        expect(existsSync(locked)).toBe(false);
      } finally {
        if (existsSync(locked)) chmodSync(locked, 0o755);
      }
    }
  });

  test("past 100 finished reviews the oldest go, age aside; a running review and a prompt dir never do, nor count toward the 100, so a hundred newer ones leave every finished review: counted, they had the next prepare purge each, verdict too", () => {
    // A busy day can leave 500 rubber-duck-* dirs under 24 h old. Age alone never bounds the count.
    const privateTmp = temp.dir("run-review-cap-");
    const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000);
    // recordStatus writes the exit status as a string; the extractor rejects a number.
    const record = (status?: string) =>
      JSON.stringify({
        tool: "codex",
        output: "review.jsonl",
        criteria: [],
        ...(status === undefined ? {} : { status }),
      });
    const makeDir = (name: string, ageHours: number, recordText: string | null): string => {
      const dir = join(privateTmp, name);
      mkdirSync(dir);
      writeFileSync(join(dir, "review.jsonl"), "");
      if (recordText !== null) writeFileSync(join(dir, "review.status"), recordText);
      utimesSync(dir, hoursAgo(ageHours), hoursAgo(ageHours));
      return dir;
    };
    // 105 finished reviews, oldest first: dir 000 is 23 h old, dir 104 about 3 h.
    const finished = Array.from({ length: 105 }, (_, i) =>
      makeDir(`rubber-duck-cap-${String(i).padStart(3, "0")}`, 23 - (i * 20) / 105, record("0")),
    );
    // Older than every finished one: a review still running (its record has no exit status yet)
    // and a prompt-named dir with no record (and no marker, so the hour rule leaves it alone).
    // Neither is ever removed by count.
    const running = makeDir("rubber-duck-cap-running", 23.6, record());
    const bare = makeDir("rubber-duck-prompt-cap-bare", 23.5, null);
    const young = makeDir("rubber-duck-cap-young", 0.5, record("0"));

    const prepared = run(["prepare", "cap-probe"], { TMPDIR: privateTmp });
    expect(prepared.code).toBe(0);
    expect(prepared.stderr).toBe("");
    // 108 before: the 8 past the newest 100 are the running dir, the bare dir, and finished 000
    // to 005; the six finished go, the other two stay, and prepare mints one more prompt dir.
    const left = readdirSync(privateTmp).filter((name) => name.startsWith("rubber-duck-"));
    expect(left.length).toBe(103);
    expect(existsSync(running)).toBe(true);
    expect(existsSync(bare)).toBe(true);
    expect(existsSync(young)).toBe(true);
    for (const dir of finished.slice(0, 6)) expect(existsSync(dir), dir).toBe(false);
    for (const dir of finished.slice(6)) expect(existsSync(dir), dir).toBe(true);

    // A hundred prompt-named dirs made since (young, so the marker would not matter), and a review launched since: every finished review is now past the newest 100 dirs, and none is past 100 finished reviews.
    for (let i = 0; i < 100; i += 1) {
      makeDir(`rubber-duck-prompt-cap-later-${String(i).padStart(3, "0")}`, 0.1, null);
    }
    makeDir("rubber-duck-cap-running-later", 0.05, record());
    expect(run(["prepare", "cap-probe"], { TMPDIR: privateTmp }).code).toBe(0);
    expect(existsSync(young)).toBe(true);
    for (const dir of finished.slice(6)) expect(existsSync(dir), dir).toBe(true);
  });

  test("a prompt file that prepare did not mint is refused: exit 2, and a refusal leaves the minted dir it was tried from", () => {
    // Negative controls for the collision guard. Each row is a way a shared
    // or predictable prompt could reach a launch without going through prepare.
    const minted = promptFile();
    const mintedDir = dirname(minted);
    const predictable = join(binDir, "prompt.txt");
    writeFileSync(predictable, PROMPT);
    const nested = join(mintedDir, "nested");
    mkdirSync(nested);
    writeFileSync(join(nested, "prompt.md"), PROMPT);
    // Right prefix, hand-made: no marker.
    const handMade = temp.dir("rubber-duck-prompt-");
    writeFileSync(join(handMade, "prompt.md"), PROMPT);
    // A symlink inside a minted dir that points at a shared file elsewhere.
    const linked = join(mintedDir, "linked.md");
    symlinkSync(predictable, linked);
    // A hard link inside a minted dir to a shared file elsewhere.
    const hardLinked = join(mintedDir, "hard-linked.md");
    linkSync(predictable, hardLinked);
    // A symlinked directory, prefix-named, pointing at a genuine minted dir.
    const aliasDir = join(tmpdir(), `rubber-duck-prompt-alias-${process.pid}`);
    symlinkSync(mintedDir, aliasDir);
    harness.sweepAfterSuite(aliasDir);
    const notMinted = "prompt file must live in a directory minted by";
    for (const [id, file, message] of [
      ["hand-picked-tmp-path", predictable, notMinted],
      ["nested-inside-minted-dir", join(nested, "prompt.md"), notMinted],
      ["prefix-without-marker", join(handMade, "prompt.md"), notMinted],
      ["symlinked-minted-dir", join(aliasDir, basename(minted)), notMinted],
      ["symlink-out-of-minted-dir", linked, "is not a plain file with one link"],
      ["hard-link-to-shared-file", hardLinked, "is not a plain file with one link"],
    ] as const) {
      expectFailure(run(["codex", file]), { code: 2, stderr: message }, id);
    }
    // --background is a caller-facing launch too, not the internal capture.
    expectFailure(run(["codex", predictable, "--background"]), { code: 2, stderr: notMinted });
    // A refusal is before acceptance: the dir stays for the right file to be launched from it.
    expect(existsSync(mintedDir)).toBe(true);
  });

  test("the launch removes the minted prompt dir it accepted: gone after a verdict, a failed review, and a prompt refused after acceptance alike, while a sibling minted dir stays", () => {
    // Nothing removed a launched prompt dir before the 24 h purge, so they piled up under tmp with no
    // launcher alive. The sibling is the control: never given to a launch.
    const sibling = dirname(promptFile());
    const rows: {
      id: string;
      content: string;
      env: Record<string, string>;
      failure: { code: 1 | 2; stderr: string } | null;
    }[] = [
      { id: "verdict", content: PROMPT, env: {}, failure: null },
      {
        id: "failed-review",
        content: PROMPT,
        env: { STUB_MODE: "blank" },
        failure: { code: 1, stderr: "broken: review failed\n  empty verdict" },
      },
      {
        id: "refused-after-acceptance",
        content: "",
        env: {},
        failure: { code: 2, stderr: "prompt file is empty" },
      },
    ];
    for (const { id, content, env, failure } of rows) {
      const file = harness.mintPrompt("prompt", content);
      const dir = dirname(file);
      expect(existsSync(dir), id).toBe(true);
      const r = run(["codex", file], env);
      if (failure === null) expect(r.code, id).toBe(0);
      else expectFailure(r, failure, id);
      expect(existsSync(dir), id).toBe(false);
      expect(existsSync(sibling), id).toBe(true);
    }
  });

  test("prepare and every launch sweep a minted prompt dir older than an hour, a launch refused after acceptance included, never the launch's own; a fresh one and a prefix-named dir with no marker stay", () => {
    // A review run through a dedicated tool mints its prompt dir and never launches from it, so no launch
    // removes it; the 24 h purge was the only thing coming for those. A launch's own prompt dir, minted
    // over an hour before, is read, not swept: a sweep that took it failed its own launch with exit 2.
    const privateTmp = temp.dir("run-review-prompt-sweep-");
    // The launch's TMPDIR is a symlink to the same place: the launch knows its own dir by real path.
    const linkedTmp = join(temp.dir("run-review-prompt-sweep-link-"), "tmp");
    symlinkSync(privateTmp, linkedTmp);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const mint = (section: string, tmp = privateTmp): string => {
      const r = run(["prepare", section], { TMPDIR: tmp });
      expect(r.code, section).toBe(0);
      return r.stdout.trimEnd();
    };
    const age = (dir: string): void => utimesSync(dir, twoHoursAgo, twoHoursAgo);
    // Minted before they are aged: each prepare sweeps, and an aged one would go to the next mint.
    const oldMinted = dirname(mint("old"));
    const freshMinted = dirname(mint("fresh"));
    age(oldMinted);
    const oldBare = join(privateTmp, "rubber-duck-prompt-bare");
    mkdirSync(oldBare);
    writeFileSync(join(oldBare, "bare.md"), PROMPT);
    age(oldBare);

    const probe = run(["prepare", "sweep-probe"], { TMPDIR: privateTmp });
    expect(probe.code).toBe(0);
    expect(probe.stderr).toBe("");
    expect(existsSync(oldMinted)).toBe(false);
    expect(existsSync(freshMinted)).toBe(true);
    expect(existsSync(oldBare)).toBe(true);

    // A launch of a prompt minted over an hour ago reads it and sweeps the aged sibling beside it,
    // through the symlinked TMPDIR; its own dir goes with the read, as every launched one does.
    const own = mint("own", linkedTmp);
    writeFileSync(own, PROMPT);
    const oldBeside = dirname(mint("old-beside", linkedTmp));
    age(dirname(own));
    age(oldBeside);
    const launched = run(["codex", own], { TMPDIR: linkedTmp });
    expect(launched.code).toBe(0);
    expect(launched.report().verdict).toEqual(CODEX_VERDICT);
    expect(existsSync(dirname(own))).toBe(false);
    expect(existsSync(oldBeside)).toBe(false);
    expect(existsSync(freshMinted)).toBe(true);
    expect(existsSync(oldBare)).toBe(true);

    // A launch refused after it accepted its prompt sweeps too: the sweep runs once the flags parse.
    const oldRefused = dirname(mint("old-refused"));
    age(oldRefused);
    const empty = harness.mintPrompt("prompt", "");
    expectFailure(run(["codex", empty], { TMPDIR: privateTmp }), {
      code: 2,
      stderr: "prompt file is empty",
    });
    expect(existsSync(oldRefused)).toBe(false);
    expect(existsSync(freshMinted)).toBe(true);
    expect(existsSync(oldBare)).toBe(true);
  });

  test.skipIf(process.getuid?.() === 0)(
    "an empty minted prompt whose directory cannot be removed: the removal warning, then the usage block, and the run ends on next:",
    () => {
      // The directory once went after the read's usage block, so the notice was the run's last line.
      const tmp = realpathSync(temp.dir("run-review-locked-tmp-"));
      const minted = Bun.spawnSync([process.execPath, SCRIPT, "prepare", "prompt"], {
        env: { ...inheritedEnv(), TMPDIR: tmp },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect([minted.exitCode, minted.stderr.toString()]).toEqual([0, ""]);
      const empty = minted.stdout.toString().trimEnd();
      writeFileSync(empty, "");
      chmodSync(tmp, 0o500);
      try {
        const r = run(["codex", empty], { TMPDIR: tmp });
        const refused = osError(() => rmSync(dirname(empty), { recursive: true, force: true }));
        expect([r.code, r.stdout]).toEqual([2, ""]);
        const notice = `^warning: ${escapeRegExp(dirname(empty))} was not removed, ${escapeRegExp(refused)}\\n`;
        const usage = `usage: prompt file is empty: ${escapeRegExp(empty)}\\n(?: {2}[^\\n]+\\n)+next: rerun with --help\\n$`;
        expect(r.stderr).toMatch(new RegExp(`${notice}${usage}`));
      } finally {
        chmodSync(tmp, 0o700);
      }
    },
  );

  test("--capture without its --background launch record is refused: exit 2", () => {
    // --capture must not be a side door around the minted-prompt guard.
    const predictable = join(binDir, "capture-prompt.txt");
    writeFileSync(predictable, PROMPT);
    const scratch = temp.dir("rubber-duck-");
    const snapshot = join(scratch, "prompt.txt");
    writeFileSync(snapshot, PROMPT);
    const refused = {
      code: 2,
      stderr: `usage: --capture is internal to --background\n  ${scratch} has no matching launch record\n`,
    } as const;
    // Each row sets up the scratch dir, then launches against exactly that state.
    for (const [id, record, prompt] of [
      ["no-record", null, snapshot],
      [
        "record-for-other-reviewer",
        '{"tool":"claude","output":"review.jsonl","criteria":[]}',
        snapshot,
      ],
      [
        "record-for-other-output-file",
        '{"tool":"codex","output":"review.out","criteria":[]}',
        snapshot,
      ],
      [
        "prompt-not-the-snapshot",
        '{"tool":"codex","output":"review.jsonl","criteria":[]}',
        predictable,
      ],
    ] as const) {
      if (record === null) rmSync(join(scratch, "review.status"), { force: true });
      else writeFileSync(join(scratch, "review.status"), record);
      expectFailure(run(["codex", prompt, "--capture", scratch]), refused, id);
    }
  });

  test("a reviewer silent past --stall is killed with its process group, and the run fails as a stall naming both kept files", () => {
    const pidFile = join(binDir, "stall-pids");
    const r = run(["codex", promptFile(), "--stall", "1"], {
      STUB_MODE: "stall",
      STUB_PID_FILE: pidFile,
    });
    expectFailure(r, {
      code: 1,
      stderr: "broken: review failed\n  stalled: no stream event for 1 s\n  stderr kept at ",
    });
    // The stderr file under the stall line, the capture under it, both in one dir, then the one step.
    expect(r.stderr).toMatch(
      /\n {2}stderr kept at ([^\n]+)\/review\.err\n {2}output kept at \1\/review\.jsonl\nnext: relaunch\n$/,
    );
    // The liveness line, the kill step, the exit line, then the closing block: a stall notice would read
    // between the first two, and the kill is the only line the stall adds.
    expect(r.stderr).toMatch(
      /(?:^|\n)stream {4}alive\nreviewer {2}killing pid \d+\nreviewer {2}killed\nbroken: review failed\n {2}stalled: no stream event for 1 s\n/,
    );
    expect(r.captureKept).toBe(true);
    for (const pid of stubPids(pidFile)) expectGone(pid);
  }, 15000);

  test("an ACP adapter that exits mid-turn settles as its own exit code, not 0", () => {
    const r = run(["codex", promptFile()], { STUB_MODE: "crash" });
    expectFailure(r, { code: 1, stderr: "broken: review failed\n  error event: " });
    expect(r.stderr).toContain("\nreviewer  exited 7\n");
  });

  test("a signal forwarded to an ACP launch mid-turn kills the reviewer and records the signal, never status 0", () => {
    const pidFile = join(binDir, "signal-pids");
    const launched = run(["codex", promptFile(), "--background"], {
      STUB_MODE: "stall",
      STUB_PID_FILE: pidFile,
    });
    expect(launched.code).toBe(0);
    const monitor = Number(/pid: (\d+)/.exec(launched.stdout)?.[1]);
    const outputFile = backgroundOutputFile(launched.stdout);
    // Mid-turn: the stub's read has reached the capture, so the prompt arrived and the turn is running.
    const midTurn = () =>
      existsSync(outputFile) && readFileSync(outputFile, "utf-8").includes('"toolCallId"');
    for (let i = 0; i < 200 && !midTurn(); i += 1) Bun.sleepSync(50);
    expect(midTurn()).toBe(true);
    process.kill(monitor, "SIGTERM");
    expect(waitForStatus(outputFile)).toBe("signal");
    expectFailure(run(["codex", "--extract", outputFile]), {
      code: 1,
      stderr: "broken: review failed\n  recorded reviewer status: signal",
    });
    for (const pid of stubPids(pidFile)) expectGone(pid);
  }, 15000);

  test("a reviewer that keeps streaming past --stall is never a stall: each byte winds the clock again", () => {
    const r = run(["codex", promptFile(), "--stall", "1"], { STUB_MODE: "trickle" });
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain("stalled");
    expect(r.report().verdict).toEqual(CODEX_VERDICT);
  }, 15000);

  test("--background records a stall as the run's status, so --extract --wait fails at once instead of waiting out --timeout, and the harness sweeps the capture the monitor left", () => {
    const pidFile = join(binDir, "stall-bg-pids");
    const launch = run(["codex", promptFile(), "--background", "--stall", "1"], {
      STUB_MODE: "stall",
      STUB_PID_FILE: pidFile,
    });
    expect(launch.code).toBe(0);
    const outputFile = backgroundOutputFile(launch.stdout);
    const started = Date.now();
    const r = run(["codex", "--extract", "--wait", outputFile, "--timeout", "600"]);
    expect(Date.now() - started).toBeLessThan(30000);
    expectFailure(r, {
      code: 1,
      stderr: "broken: review failed\n  stalled: no stream event for 1 s",
    });
    for (const pid of stubPids(pidFile)) expectGone(pid);
    // The dir pre-dates the extract call: a sweep that read only this call's new entries left it.
    expect(existsSync(dirname(outputFile))).toBe(false);
    expect(r.captureKept).toBe(true);
  }, 40000);

  test("--stall rejects a non-number and a delay past the 32-bit timer limit, and is refused on --extract", () => {
    // 2147484 s is 2147484000 ms, past the 32-bit limit, where a timer fires after 1 ms and
    // would kill the reviewer at once.
    for (const bad of ["soon", "2147484"]) {
      expectFailure(run(["codex", promptFile(), "--stall", bad]), {
        code: 2,
        stderr: "--stall requires a whole number of seconds, 1 to 2147483",
      });
    }
    expectFailure(run(["codex", "--extract", "--stall", "5", pendingCapture()]), {
      code: 2,
      stderr: "--stall applies only to a launch",
    });
  });

  test("--background prints output-file and pid; --extract --wait returns the verdict once the monitor records the exit", () => {
    // The parent removes the minted prompt dir once it has read it, so the monitor
    // must review its snapshot, not re-read the caller's (now gone) file. The
    // stub sleeps so the wait starts on a record that has no status yet.
    const bgPrompt = harness.mintPrompt("bg-prompt", PROMPT);
    const r = run(["codex", bgPrompt, "--background"], { STUB_MODE: "slow" });
    expect(existsSync(dirname(bgPrompt))).toBe(false);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatch(/^output-file: \S+\/review\.jsonl\npid: \d+\n$/);
    const outputFile = backgroundOutputFile(r.stdout);
    const extracted = run(["codex", "--extract", "--wait", outputFile]);
    expect(extracted.code).toBe(0);
    expect(extracted.stderr).toBe("");
    expect(extracted.report().verdict).toEqual(CODEX_VERDICT);
    expect(extracted.report().capture).toBe(outputFile);
    expect(extracted.report().criteria).toEqual(declaringSkills(SKILLS_ROOT).map((s) => s.name));
    expect(readFileSync(r.promptCopy, "utf-8")).toBe(FULL_PROMPT);
    rmSync(dirname(outputFile), { recursive: true, force: true });
  }, 15000);

  test("--extract --wait blocks on a launch record without a status, then reports the status that lands: a verdict for 0, exit 2 and the binary's name for not-found", async () => {
    const cases = [
      { status: "0", code: 0, stderr: "" },
      {
        status: "not-found",
        code: 2,
        stderr:
          "broken: reviewer binary not found, codex-acp\nnext: npm install -g @agentclientprotocol/codex-acp\n",
      },
    ];
    for (const { status, code, stderr } of cases) {
      const outputFile = pendingCapture();
      const proc = start(["codex", "--extract", "--wait", outputFile]);
      await Bun.sleep(1000);
      expect(proc.exitCode, status).toBeNull();
      recordStatus(outputFile, status);
      expect(await proc.exited, status).toBe(code);
      const stdout = await new Response(proc.stdout).text();
      expect(await new Response(proc.stderr).text(), status).toBe(stderr);
      if (code === 0) {
        const report = JSON.parse(stdout) as Report;
        expect(report.verdict, status).toEqual(CODEX_VERDICT);
        expect(report.capture, status).toBe(outputFile);
      } else {
        expect(stdout, status).toBe("");
      }
    }
  }, 30000);

  test("--extract --wait --timeout 1 on a record that never completes exits 1 naming the file and the seconds", () => {
    for (const stream of [true, false]) {
      const outputFile = pendingCapture(stream);
      const started = Date.now();
      const r = run(["codex", "--extract", "--wait", "--timeout", "1", outputFile]);
      expect(Date.now() - started, String(stream)).toBeGreaterThanOrEqual(1000);
      expect(r.code, String(stream)).toBe(1);
      expect(r.stdout, String(stream)).toBe("");
      const file = escapeRegExp(outputFile);
      const kept = stream ? `\\n {2}output kept at ${file}` : "";
      expect(r.stderr, String(stream)).toMatch(
        new RegExp(
          `^broken: review failed\\n {2}--wait timed out: no exit status recorded beside ${file} after \\d+ s${kept}\\nnext: extract again later, or relaunch\\n$`,
        ),
      );
    }
  }, 15000);

  test("--extract --wait fails at once, exit 2, when the record is missing or names another launch", () => {
    // The launch writes the record before printing the output-file line, so
    // no record on the first read is a wrong path: it must not poll for an hour.
    const missingDir = join(tmpdir(), `run-review-missing-${process.pid}`, "review.jsonl");
    const bareDir = temp.dir("run-review-bare-");
    writeFileSync(join(bareDir, "review.jsonl"), COMPLETE_CODEX_STREAM);
    const codexCapture = pendingCapture();
    const noRecord = "no launch record beside";
    for (const [id, tool, file, message] of [
      ["missing-directory", "codex", missingDir, noRecord],
      ["directory-without-record", "codex", join(bareDir, "review.jsonl"), noRecord],
      ["other-reviewer", "claude", codexCapture, "launched with reviewer codex, not claude"],
      [
        "other-file",
        "codex",
        join(dirname(codexCapture), "prompt.txt"),
        "output file is review.jsonl",
      ],
    ] as const) {
      const started = Date.now();
      const r = run([tool, "--extract", "--wait", file]);
      expect(Date.now() - started, id).toBeLessThan(1900);
      expectFailure(r, { code: 2, stderr: message }, id);
      if (message === noRecord) {
        expect(r.stderr, id).toContain(
          "\n  --wait needs the output-file a --background launch printed\n",
        );
      }
    }
  });

  test("--wait and --timeout outside --extract --wait, or a bad timeout, are usage errors: exit 2", () => {
    const outputFile = pendingCapture();
    const badTimeout = "--timeout requires a whole number of seconds, 1 to 2147483";
    for (const [id, args, message] of [
      ["wait-on-launch", ["codex", promptFile(), "--wait"], "--wait applies only to --extract"],
      [
        "timeout-on-launch",
        ["codex", promptFile(), "--timeout", "5"],
        "--timeout applies only to --extract",
      ],
      [
        "timeout-without-wait",
        ["codex", "--extract", "--timeout", "5", outputFile],
        "--timeout applies only to --extract --wait",
      ],
      ["timeout-zero", ["codex", "--extract", "--wait", "--timeout", "0", outputFile], badTimeout],
      ["timeout-no-value", ["codex", "--extract", "--wait", outputFile, "--timeout"], badTimeout],
      ["no-file", ["codex", "--extract", "--wait"], "--extract takes exactly one <output-file>"],
      [
        "two-files",
        ["codex", "--extract", "--wait", outputFile, outputFile],
        "--extract takes exactly one <output-file>",
      ],
      ["unknown-flag", ["codex", "--extract", "--bogus", outputFile], "unknown flag: --bogus"],
    ] as const) {
      expectFailure(run([...args]), { code: 2, stderr: message }, id);
    }
  });

  test("--extract fails a background run whose CLI reviewer exited non-zero, and the harness sweeps the capture the monitor left", () => {
    const r = run(["copilot", promptFile(), "--background"], { STUB_EXIT: "3" });
    expect(r.code).toBe(0);
    const outputFile = backgroundOutputFile(r.stdout);
    expect(waitForStatus(outputFile)).toBe("3");
    const extracted = run(["copilot", "--extract", outputFile]);
    expect(extracted.code).toBe(1);
    expect(extracted.stdout).toBe("");
    // The whole line; its kept-output suffix is the positive control that the stream was still there.
    expect(extracted.stderr).toBe(
      `broken: review failed\n  recorded reviewer status: 3\n  output kept at ${outputFile}\nnext: relaunch\n`,
    );
    expect(existsSync(dirname(outputFile))).toBe(false);
    expect(extracted.captureKept).toBe(true);
  });

  test("a permission line naming no tool call leaves the capture unusable: its answer could not be tied to the read it refused", () => {
    const permission = (toolCallId?: string) =>
      JSON.stringify({
        event: "permission",
        toolCallId,
        kind: "read",
        title: "Read src/a.ts",
        answer: "deny",
      });
    const completed = acpUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      status: "completed",
    });
    const announced = ACP_TOOL_LINE.split("\n")[0];
    const record = JSON.stringify({
      tool: "codex",
      output: "review.jsonl",
      criteria: [],
      status: "0",
    });
    for (const [id, line, reason] of [
      ["linked", permission("call-1"), "no read of the change before the final message"],
      ["unlinked", permission(), "malformed permission line, no toolCallId"],
    ] as const) {
      const dir = temp.dir("run-review-unlinked-");
      const stream = [announced, line, completed, ACP_VERDICT_LINE, ACP_STOP_LINE].join("\n");
      writeFileSync(join(dir, "review.jsonl"), `${stream}\n`);
      writeFileSync(join(dir, "review.status"), record);
      expectFailure(
        run(["codex", "--extract", join(dir, "review.jsonl")]),
        { code: 1, stderr: `broken: review failed\n  ${reason}` },
        id,
      );
    }
  });

  test("a capture whose last line was cut mid-write fails the review even after a stop line", () => {
    const outputFile = pendingCapture();
    writeFileSync(outputFile, `${COMPLETE_CODEX_STREAM}{"event":"update","update":{"sessionUpd`);
    recordStatus(outputFile, "0");
    expectFailure(run(["codex", "--extract", outputFile]), {
      code: 1,
      stderr:
        "broken: review failed\n  malformed trailing line, the stream was truncated mid-write",
    });
  });

  test("--extract on a completed capture refuses another reviewer or a sibling file (exit 2), and once the stream is deleted fails without naming a kept file", () => {
    const outputFile = pendingCapture();
    recordStatus(outputFile, "0");
    const otherReviewer = run(["claude", "--extract", outputFile]);
    expectFailure(otherReviewer, {
      code: 2,
      stderr: "usage: this capture was launched with reviewer codex, not claude\n  run-review.mts",
    });
    expect(otherReviewer.stderr).toEndWith("\nnext: extract with codex\n");
    // prompt.txt sits beside review.status, as a launch leaves it; it must not pass as the stream.
    writeFileSync(join(dirname(outputFile), "prompt.txt"), "review this\n");
    const sibling = run(["codex", "--extract", join(dirname(outputFile), "prompt.txt")]);
    expectFailure(sibling, { code: 2, stderr: "output file is review.jsonl" });
    rmSync(outputFile);
    const extracted = run(["codex", "--extract", outputFile]);
    expectFailure(extracted, { code: 1, stderr: "cannot read output file" });
    expect(extracted.stderr).not.toContain("output kept at");
  });

  test("a background run with a missing binary records not-found; --extract exits 2", () => {
    const r = run(["codex", promptFile(), "--background"], {}, emptyBinDir);
    expect(r.code).toBe(0);
    const outputFile = backgroundOutputFile(r.stdout);
    expect(waitForStatus(outputFile)).toBe("not-found");
    const extracted = run(["codex", "--extract", outputFile]);
    expect(extracted.code).toBe(2);
    expect(extracted.stdout).toBe("");
    expect(extracted.stderr).toBe(
      "broken: reviewer binary not found, codex-acp\nnext: npm install -g @agentclientprotocol/codex-acp\n",
    );
    rmSync(dirname(outputFile), { recursive: true, force: true });
  });

  test("--extract with no exit status recorded fails safe, however complete the stream looks: with nothing created yet, with a stream and no record, and with a launch-time record that has no status yet", () => {
    const earlyDir = temp.dir("run-review-early-");
    const noRecord = join(earlyDir, "review.jsonl");
    writeFileSync(
      noRecord,
      '{"type":"item.completed","item":{"type":"agent_message","text":"looks complete"}}\n{"type":"turn.completed"}\n',
    );
    // No record at all is a capture that is gone, so the step is a relaunch; a record with no
    // status yet is a review still running, so the step is to wait.
    const nothing = join(temp.dir("run-review-nothing-"), "review.jsonl");
    const pending = pendingCapture();
    // A missing stream names the file and keeps no output line; a stream with no record keeps it.
    for (const [id, outputFile, block] of [
      [
        "nothing created yet",
        nothing,
        `broken: review failed\n  no launch record beside ${nothing}\nnext: relaunch\n`,
      ],
      [
        "stream, no record",
        noRecord,
        `broken: review failed\n  no launch record beside ${noRecord}\n  output kept at ${noRecord}\nnext: relaunch\n`,
      ],
      [
        "launch-time record",
        pending,
        `broken: review failed\n  no exit status recorded, the reviewer may still be running\n  output kept at ${pending}\nnext: wait, then extract again\n`,
      ],
    ] as const) {
      const extracted = run(["codex", "--extract", outputFile]);
      expectFailure(extracted, { code: 1, stderr: block }, id);
      expect(extracted.stderr, id).toBe(block);
    }
  });

  test("--extract on a corrupt or non-string-status record is a usage error: exit 2", () => {
    const corruptDir = temp.dir("run-review-corrupt-");
    const outputFile = join(corruptDir, "review.jsonl");
    writeFileSync(
      outputFile,
      '{"type":"item.completed","item":{"type":"agent_message","text":"looks complete"}}\n{"type":"turn.completed"}\n',
    );
    const statusFile = join(corruptDir, "review.status");
    writeFileSync(statusFile, "not json");
    const corrupt = run(["codex", "--extract", outputFile]);
    expectFailure(corrupt, { code: 2, stderr: "not a run-review capture" });
    writeFileSync(statusFile, '{"tool":"codex","output":"review.jsonl","criteria":[],"status":0}');
    const extracted = run(["codex", "--extract", outputFile]);
    expectFailure(extracted, { code: 2, stderr: "non-string status" });
  });
});
