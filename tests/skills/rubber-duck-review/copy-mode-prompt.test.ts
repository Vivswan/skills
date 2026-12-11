// The prompt codex receives when it reviews the snapshot copy. The adapter starts the review in its read-only
// mode, a shell with network off, and in copy mode the launcher grants the network a command asks for; the
// reviewer prompt template denies the shell network unless "the driver says so below", and nothing did. The
// incident: a reviewer with no web search tool (a use_responses_lite model on a provider without standalone
// search) got no instruction to request shell network, and left every platform claim unverified in the one
// mode that could have settled them. The launcher now says how to ask, by why the copy was taken: under
// --network a network permission request, and where bubblewrap cannot start a run with escalated permissions
// outside the sandbox (a network grant there still starts the command through bubblewrap, which dies). Under
// codex's own sandbox, and for claude, nothing is added. The launch harness is a lean twin of
// run-review.test.ts's, which is past the platform's line cap: the stub binaries on PATH, one scripted turn
// each, a fixture home and repository.

import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { git } from "../../helpers/scratch-repo";
import { tempDirs } from "../../helpers/temp-dirs";

/** The one owner of this file's temp fixtures, swept after the file. */
const temp = tempDirs();

/** The launcher under test. */
const SCRIPT = join(ROOT, "skills", "rubber-duck-review", "scripts", "run-review.mts");

/** The fake ACP agent, run from its real path so the SDK resolves. */
const ACP_STUB = join(ROOT, "tests", "helpers", "acp-agent-stub.ts");

/** The driver's prompt, naming its target as a pre-commit review does. */
const PROMPT = "Review only.\nRun `git --no-pager diff --cached` and read the new files.\n";

/** codex on PATH, which the launcher must never run itself: the probe goes through the adapter, so any call is a violation. */
const FAKE_CODEX = `#!/usr/bin/env bash
echo "codex argv: $*" >> "\${STUB_VIOLATIONS}"; exit 64
`;

/** Both adapter names run the fake ACP agent (STUB_SCENARIO names the script); the cli passthrough answers the sandbox probe by STUB_SANDBOX (bwrap: the mount refusal, broken: a failure with no bubblewrap line) and reports any other cli argv. */
const FAKE_ACP_ADAPTER = `#!/usr/bin/env bash
violate() { echo "$*" >> "\${STUB_VIOLATIONS}"; }
if [ "$1" = "cli" ]; then
  if [ "$*" = "cli sandbox --permissions-profile :read-only -- true" ]; then
    case "\${STUB_SANDBOX:-ok}" in
      bwrap) echo 'bwrap: Failed to make / slave: Permission denied' >&2; exit 1;;
      broken) echo 'error: unrecognized subcommand' >&2; exit 2;;
      *) exit 0;;
    esac
  fi
  violate "adapter cli argv: $*"; exit 64
fi
exec "${process.execPath}" "${ACP_STUB}" "$@"
`;

/** codex-acp's modes, the current one never the one the review needs, so the launch must set it. */
const CODEX_MODES = {
  currentModeId: "workspace-write",
  availableModes: [
    { id: "read-only", name: "Read-only", description: "" },
    { id: "workspace-write", name: "Workspace access", description: "" },
  ],
};

/** claude-agent-acp's modes, plan among them, the current one again not the review's. */
const CLAUDE_MODES = {
  currentModeId: "default",
  availableModes: [
    { id: "default", name: "Always Ask", description: "" },
    { id: "plan", name: "Plan Mode", description: "" },
  ],
};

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

/** One scripted turn per reviewer, under modes whose current one is never the one the review needs. */
const SCENARIOS: Record<AcpTool, unknown> = {
  codex: { modes: CODEX_MODES, expectMode: "read-only", turns: [[CODEX_READ, REPORT, END]] },
  claude: { modes: CLAUDE_MODES, expectMode: "plan", turns: [[CLAUDE_READ, REPORT, END]] },
};

/** The stub binaries, first on PATH. */
const binDir = temp.dir("copy-mode-prompt-bin-");

for (const [name, body] of [
  ["codex", FAKE_CODEX],
  ["codex-acp", FAKE_ACP_ADAPTER],
  ["claude-agent-acp", FAKE_ACP_ADAPTER],
] as const) {
  writeFileSync(join(binDir, name), body);
  chmodSync(join(binDir, name), 0o755);
}

/** A codex user's home, so no run reads the caller's own codex home or leaves anything in it. */
const fixtureHome = temp.dir("copy-mode-prompt-home-");

mkdirSync(join(fixtureHome, ".codex"));

/** The repository the copy mode snapshots: one commit, one staged change. */
const repo = temp.dir("copy-mode-prompt-repo-");

git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "one\n");
git(repo, "add", "a.txt");
git(repo, "commit", "-q", "-m", "init");
writeFileSync(join(repo, "a.txt"), "two\n");
git(repo, "add", "a.txt");

/** The test process's environment without another suite's STUB_* leftovers, and without the runner's own
 * CODEX_CONFIG and CODEX_HOME, which the launcher handles itself. */
function inheritedEnv(): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("STUB_") && key !== "CODEX_CONFIG" && key !== "CODEX_HOME",
    ),
  );
}

const mintedDirs: string[] = [];
afterAll(() => {
  for (const dir of mintedDirs) rmSync(dir, { recursive: true, force: true });
});

/** A prompt file reaches a launch only through a `prepare`-minted path. */
function mintPrompt(): string {
  const result = Bun.spawnSync([process.execPath, SCRIPT, "prepare", "copy-mode"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  const file = result.stdout.toString().trimEnd();
  mintedDirs.push(dirname(file));
  writeFileSync(file, PROMPT);
  return file;
}
const promptFile = mintPrompt();

/** The JSON report's fields this file reads: the capture to sweep, and how the reviewer was confined. */
interface Report {
  capture: string;
  sandbox?: "copy";
}

let launches = 0;

/** One launch of the script with the stubs on PATH and the stub playing the tool's turn; the scratch dir the
 * review kept is swept, and the prompt the stub received is read back. */
function launch(tool: AcpTool, flags: readonly string[], env: Record<string, string> = {}) {
  launches += 1;
  const violations = join(binDir, `violations-${launches}`);
  const promptCopy = join(binDir, `prompt-copy-${launches}`);
  const scenarioFile = join(binDir, `scenario-${launches}.json`);
  writeFileSync(scenarioFile, JSON.stringify(SCENARIOS[tool]));
  const result = Bun.spawnSync([process.execPath, SCRIPT, tool, promptFile, ...flags], {
    cwd: repo,
    env: {
      ...inheritedEnv(),
      PATH: `${binDir}:${process.env.PATH}`,
      HOME: fixtureHome,
      STUB_VIOLATIONS: violations,
      STUB_PROMPT_COPY: promptCopy,
      STUB_SCENARIO: scenarioFile,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(existsSync(violations) ? readFileSync(violations, "utf-8") : "").toBe("");
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  const kept = /output kept at ([^)\n]+)/.exec(stderr)?.[1];
  if (kept !== undefined) rmSync(dirname(kept), { recursive: true, force: true });
  let report: Report | null = null;
  if (result.exitCode === 0 && stdout.startsWith("{")) {
    report = JSON.parse(stdout) as Report;
    rmSync(dirname(report.capture), { recursive: true, force: true });
  }
  return {
    code: result.exitCode,
    stderr,
    /** The prompt as the stub received it, "" when no session reached it. */
    delivered: existsSync(promptCopy) ? readFileSync(promptCopy, "utf-8") : "",
    /** The parsed JSON report of a successful review, or a throw. */
    report(): Report {
      if (report === null) throw new Error(`no report on stdout: ${stdout}\n${stderr}`);
      return report;
    },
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
      "--network asks for shell network, which codex's sandbox refuses: reviewing a snapshot copy at ";
    const rows: readonly Row[] = [
      {
        id: "bwrap-copy",
        tool: "codex",
        flags: [],
        env: { STUB_SANDBOX: "bwrap" },
        reportedSandbox: "copy",
        stderrPrefix: `codex sandbox unavailable (${bwrap}): reviewing a snapshot copy at `,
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
        stderrPrefix: `codex sandbox unavailable (${bwrap}; --network asked too): reviewing a snapshot copy at `,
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
