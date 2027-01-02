// The prompt codex receives when it reviews the snapshot copy. The adapter starts the review in its read-only
// mode, a shell with network off, and in copy mode the launcher grants the network a command asks for; the
// reviewer prompt template denies the shell network unless "the driver says so below", and nothing did. The
// incident: a reviewer with no web search tool (a use_responses_lite model on a provider without standalone
// search) got no instruction to request shell network, and left every platform claim unverified in the one
// mode that could have settled them. The launcher now says how to ask, by why the copy was taken: under
// --network a network permission request, and where bubblewrap cannot start a run with escalated permissions
// outside the sandbox (a network grant there still starts the command through bubblewrap, which dies). Under
// codex's own sandbox, and for claude, nothing is added. The launch harness is tests/helpers/run-review-harness.ts,
// shared with run-review.test.ts; this file adds one scripted turn per reviewer and a fixture repository.

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLAUDE_MODES,
  CODEX_MODES,
  runReviewHarness,
  SCRIPT,
} from "../../helpers/run-review-harness";
import { git } from "../../helpers/scratch-repo";
import { tempDirs } from "../../helpers/temp-dirs";

/** The one owner of this file's temp fixtures, swept after the file. */
const temp = tempDirs();

/** The driver's prompt, naming its target as a pre-commit review does. */
const PROMPT = "Review only.\nRun `git --no-pager diff --cached` and read the new files.\n";

/** The verdict object the report format asks for, with nothing to report. */
const VERDICT = {
  blocking: [],
  non_blocking: [],
  unverified: [],
  recorded_not_built: [],
  summary: "VERDICT: correct, no blocking findings",
};

/** The turn's end. */
const END = { type: "stop", reason: "end_turn" };

/** The verdict as the stub's final message. */
const REPORT = { type: "message", text: JSON.stringify(VERDICT) };

/** A file read scripted as a permission request, which the read-only policy allows; a plain read runs unasked under codex's on-request policy. */
const CODEX_READ = {
  type: "tool",
  title: "cat a.txt",
  kind: "read",
  permission: true,
  output: "one",
};

/** claude's plan mode runs its reads unasked. */
const CLAUDE_READ = { type: "tool", title: "Read a.txt", kind: "read", output: "one" };

type AcpTool = "codex" | "claude";

/** codex reading every page the prompt's companion block names, in one shell command. */
const CODEX_PAGES = { type: "pages", via: "shell" };

/** claude reading every named page, one Read each. */
const CLAUDE_PAGES = { type: "pages" };

/** One scripted turn per reviewer, under modes whose current one is never the one the review needs. */
const SCENARIOS: Record<AcpTool, unknown> = {
  codex: {
    modes: CODEX_MODES,
    expectMode: "read-only",
    turns: [[CODEX_READ, CODEX_PAGES, REPORT, END]],
  },
  claude: {
    modes: CLAUDE_MODES,
    expectMode: "plan",
    turns: [[CLAUDE_READ, CLAUDE_PAGES, REPORT, END]],
  },
};

/** The stub binaries on PATH, the codex home, and the launch runner, shared with run-review.test.ts. */
const harness = runReviewHarness(temp, "copy-mode-prompt-");

// The one case spawns the script and a stub reviewer under its own 60 s; the file's default is the
// same, so a case added without one gets it too, as the other suites on this harness do.
setDefaultTimeout(60_000);

/** The repository the copy mode snapshots: one commit, one staged change. */
const repo = temp.dir("copy-mode-prompt-repo-");

git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "one\n");
git(repo, "add", "a.txt");
git(repo, "commit", "-q", "-m", "init");
writeFileSync(join(repo, "a.txt"), "two\n");
git(repo, "add", "a.txt");

/** One launch from the fixture repository, the stub playing the tool's turn, with the prompt the stub received.
 * Each launch gets its own minted prompt: the launcher removes the dir it accepted once it has read the prompt. */
function launch(tool: AcpTool, flags: readonly string[], env: Record<string, string> = {}) {
  const r = harness.launch({
    args: [tool, harness.mintPrompt("copy-mode", PROMPT), ...flags],
    env,
    cwd: repo,
    scenario: SCENARIOS[tool],
  });
  return {
    ...r,
    /** The prompt as the stub received it, "" when no session reached it. */
    delivered: existsSync(r.promptCopy) ? readFileSync(r.promptCopy, "utf-8") : "",
  };
}

/** What a delivered prompt carries between the driver's text and `tail`. The head and the tail are asserted
 * here, so a prompt of another shape fails as such, never as an absent notice. */
function between(delivered: string, tail: string, id: string): string {
  const head = `${PROMPT.trimEnd()}\n\n`;
  expect(delivered.startsWith(head), id).toBe(true);
  expect(delivered.endsWith(tail), id).toBe(true);
  return delivered.slice(head.length, delivered.length - tail.length);
}

/** The codex mechanism each cause's notice names, and the other cause's it must not, so a notice naming both fails. */
const ASK = {
  network: "sandbox permissions",
  "no-sandbox": "escalated permissions",
} as const;

type CopyCause = keyof typeof ASK;

/** The companion block a launch appends, from the launcher's own `criteria` subcommand. */
function companionBlock(): string {
  const printed = Bun.spawnSync([process.execPath, SCRIPT, "criteria"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(printed.exitCode).toBe(0);
  return printed.stdout.toString();
}

/** One launch and what it must show: the report's confinement, the stderr line naming why the copy was taken (null
 * for no copy), the text after the notice, and the cause the notice must name (null for no notice). */
interface Row {
  id: string;
  tool: AcpTool;
  flags: readonly string[];
  env: Record<string, string>;
  reportedSandbox: "copy" | undefined;
  stderrPrefix: string | null;
  tailAfterNotice: string;
  cause: CopyCause | null;
}

describe("the copy-mode prompt", () => {
  test("codex reviewing the snapshot copy is told how to get its curl network, between the driver's prompt and the companion criteria: " +
    "a network permission request under --network where the sandbox starts, a run with escalated permissions where bubblewrap cannot start, --network or not; " +
    "under its own sandbox and for claude nothing is added", () => {
    const block = companionBlock();
    const bwrap = "bwrap: Failed to make / slave: Permission denied";
    const byChoice =
      "warning: --network asks for shell network, which codex's sandbox refuses\n  reviewing a snapshot copy at ";
    const rows: readonly Row[] = [
      {
        id: "bwrap-copy",
        tool: "codex",
        flags: [],
        env: { STUB_SANDBOX: "bwrap" },
        reportedSandbox: "copy",
        stderrPrefix: `warning: codex sandbox unavailable, ${bwrap}\n  reviewing a snapshot copy at `,
        tailAfterNotice: `\n\n${block}`,
        cause: "no-sandbox",
      },
      {
        id: "network-copy",
        tool: "codex",
        flags: ["--network"],
        env: {},
        reportedSandbox: "copy",
        stderrPrefix: byChoice,
        tailAfterNotice: `\n\n${block}`,
        cause: "network",
      },
      {
        id: "network-copy-no-criteria",
        tool: "codex",
        flags: ["--network", "--criteria", "none"],
        env: {},
        reportedSandbox: "copy",
        stderrPrefix: byChoice,
        tailAfterNotice: "\n",
        cause: "network",
      },
      {
        id: "network-bwrap",
        tool: "codex",
        flags: ["--network"],
        env: { STUB_SANDBOX: "bwrap" },
        reportedSandbox: "copy",
        stderrPrefix: `warning: codex sandbox unavailable, ${bwrap}\n  --network asked too\n  reviewing a snapshot copy at `,
        tailAfterNotice: `\n\n${block}`,
        cause: "no-sandbox",
      },
      {
        id: "sandbox",
        tool: "codex",
        flags: [],
        env: {},
        reportedSandbox: undefined,
        stderrPrefix: null,
        tailAfterNotice: block,
        cause: null,
      },
      {
        id: "claude",
        tool: "claude",
        flags: [],
        env: {},
        reportedSandbox: undefined,
        stderrPrefix: null,
        tailAfterNotice: block,
        cause: null,
      },
    ];
    for (const row of rows) {
      const { id, cause } = row;
      const r = launch(row.tool, row.flags, row.env);
      expect(r.code, id).toBe(0);
      expect(r.report().sandbox, id).toBe(row.reportedSandbox);
      if (row.stderrPrefix === null) expect(r.stderr, id).not.toContain("snapshot copy");
      else expect(r.stderr, id).toContain(row.stderrPrefix);
      const notice = between(r.delivered, row.tailAfterNotice, id);
      if (cause === null) {
        expect(notice, id).toBe("");
        continue;
      }
      // One line, the curl, this cause's mechanism, and not the other cause's.
      const other: CopyCause = cause === "network" ? "no-sandbox" : "network";
      expect(notice, id).toMatch(/^[^\n]+$/);
      expect(notice, id).toContain("`curl`");
      expect(notice, id).toContain(ASK[cause]);
      expect(notice, id).not.toContain(ASK[other]);
    }
  }, 60000);
});
