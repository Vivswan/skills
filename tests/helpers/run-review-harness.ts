// The launch harness the three run-review launcher suites share: the fake codex and adapter binaries first
// on PATH, a disposable codex home, prompt files minted through `prepare`, and one launch of the script with
// the fake ACP agent playing a scripted turn. A factory, as tempDirs is: bun:test binds hooks to the
// registering file, so the sweep of the minted prompt dirs is registered from each suite.

import { afterAll, expect } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { ROOT } from "../../scripts/lib.mts";
import { exitStatus } from "./exit-status";
import type { TempDirs } from "./temp-dirs";

/** The launcher under test. */
export const SCRIPT = join(ROOT, "skills", "rubber-duck-review", "scripts", "run-review.mts");

/** The fake ACP agent, run from its real path so the SDK resolves. */
export const ACP_STUB = join(ROOT, "tests", "helpers", "acp-agent-stub.ts");

/** codex on PATH, which the launcher must never run itself: the probe goes through the adapter, so any call is a violation. */
const FAKE_CODEX = `#!/usr/bin/env bash
echo "codex argv: $*" >> "\${STUB_VIOLATIONS}"; exit 64
`;

/** codex-acp's modes, the current one never the one the review needs, so the launch must set it. */
export const CODEX_MODES = {
  currentModeId: "workspace-write",
  availableModes: [
    { id: "read-only", name: "Read-only", description: "" },
    { id: "workspace-write", name: "Workspace access", description: "" },
  ],
};

/** claude-agent-acp's modes, plan among them, the current one again not the review's. */
export const CLAUDE_MODES = {
  currentModeId: "default",
  availableModes: [
    { id: "default", name: "Always Ask", description: "" },
    { id: "acceptEdits", name: "Accept Edits", description: "" },
    { id: "plan", name: "Plan Mode", description: "" },
    { id: "auto", name: "Auto", description: "" },
    { id: "bypassPermissions", name: "Bypass Permissions", description: "" },
  ],
};

/** The JSON report a successful review prints. */
export interface Report {
  verdict: Record<string, unknown>;
  tool_calls: number;
  capture: string;
  sandbox?: "copy";
  criteria: string[];
  trajectory: { event: string; text?: string }[];
}

/** One launch of the script, and what the suite lays over the harness's defaults. */
export interface Launch {
  /** The arguments after the script: a reviewer and its prompt file, a subcommand, or --extract and its file. */
  args: readonly string[];

  /** Variables laid over the inherited environment and the stub's own. */
  env?: Record<string, string>;

  /** A PATH in place of the stub dir ahead of the test's own (reviewer-less, or the adapter alone). */
  path?: string;

  /** The directory the launcher starts in; the test's own when absent. */
  cwd?: string;

  /** Another copy of the launcher (a scratch install); the checkout's when absent. */
  script?: string;

  /** The turn the fake ACP agent plays, written where STUB_SCENARIO points when given. */
  scenario?: unknown;
}

/** What a launch left behind, its scratch dir already swept. */
export interface Launched {
  /** The launcher's exit status. */
  code: number;

  /** What it printed: a report, the --background lines, a minted path, the criteria block. */
  stdout: string;

  /** Its progress lines, a failure's line, the copy-mode notice. */
  stderr: string;

  /** The path the stub writes the prompt it received to; the file is absent when no session reached it. */
  promptCopy: string;

  /** A repository snapshot still at <scratch>/repo at exit: the copy must die with the review. */
  copyLeft: boolean;

  /** What the launcher left existed at exit: a parsed report's capture file, else a scratch dir of this launch or of an earlier --background one. */
  captureKept: boolean;

  /** A report parsed from stdout, which `report()` returns. */
  reported: boolean;

  /** The parsed JSON report of a successful review, or a throw. */
  report(): Report;
}

/** The harness one suite owns: its stub dir, the dirs it sweeps after the suite, and the launch runner. */
export interface RunReviewHarness {
  /** The stub binaries, first on PATH; a suite adds stubs of its own and its per-launch files beside them. */
  binDir: string;

  /** Removes `dir` after the suite, as the minted prompt dirs are; for a dir a case makes beside them. */
  sweepAfterSuite(dir: string): void;

  /** A prompt file that reaches a launch: `prepare` mints its directory, and `content` is written into it.
   * One per launch: the launcher removes the minted dir it accepted once it has read the prompt. */
  mintPrompt(section: string, content: string): string;

  /** One launch of the script with the stubs on PATH, the stub's off-script lines asserted empty. */
  launch(options: Launch): Launched;
}

/** The adapter script under both adapter names: it runs the fake ACP agent (STUB_SCENARIO names the script)
 * through `bun`, the cli passthrough answers the sandbox probe by STUB_SANDBOX (bwrap: the mount refusal,
 * broken: a failure with no bubblewrap line) and reports any other cli argv. Both paths are escaped for bash:
 * inside its double quotes a `$` or a backtick in a checkout's path would expand, and the exec would open the
 * wrong file. */
export function acpAdapterScript(bun: string = process.execPath, stub: string = ACP_STUB): string {
  return `#!/usr/bin/env bash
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
exec ${$.escape(bun)} ${$.escape(stub)} "$@"
`;
}

/** The test process's environment without another suite's STUB_* leftovers, and without the runner's own
 * CODEX_CONFIG and CODEX_HOME, which the launcher's handling of those variables is under test for: a stale
 * STUB_ARGS_LOG into a removed scratch directory kills the adapter stub at startup, and every ACP session then
 * reads as a closed connection, while an inherited CODEX_HOME the launcher cannot walk fails every copy-mode run
 * as a usage error. */
export function inheritedEnv(): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("STUB_") && key !== "CODEX_CONFIG" && key !== "CODEX_HOME",
    ),
  );
}

/** The launcher's review scratch dirs under `root`, `rubber-duck-*`; never a `prepare`-minted `rubber-duck-prompt-*`. */
function scratchDirs(root: string): string[] {
  return readdirSync(root).filter(
    (name) => name.startsWith("rubber-duck-") && !name.startsWith("rubber-duck-prompt-"),
  );
}

/** Removes a scratch directory the launcher kept, once it exists and sits under the test's TMPDIR: one outside
 * it is a bug in the launcher or in this harness, named, never swept. */
function sweepKept(dir: string): void {
  if (!existsSync(dir)) return;

  const root = `${realpathSync(tmpdir())}/`;
  const target = realpathSync(dir);
  if (!target.startsWith(root)) throw new Error(`refusing to remove ${target}: outside ${root}`);

  rmSync(target, { recursive: true, force: true });
}

/** The harness for one suite: `temp` owns its directories, named `<prefix>bin-` and `<prefix>home-`. */
export function runReviewHarness(temp: TempDirs, prefix: string): RunReviewHarness {
  const binDir = temp.dir(`${prefix}bin-`);
  for (const [name, body] of [
    ["codex", FAKE_CODEX],
    ["codex-acp", acpAdapterScript()],
    ["claude-agent-acp", acpAdapterScript()],
  ] as const) {
    writeFileSync(join(binDir, name), body);
    chmodSync(join(binDir, name), 0o755);
  }

  // A disposable HOME for every run, a codex user's, so no run touches the caller's own codex home.
  const fixtureHome = temp.dir(`${prefix}home-`);
  mkdirSync(join(fixtureHome, ".codex"));

  // One deferred removal per registered dir: a removal that throws stops none of the others.
  const swept = new DisposableStack();
  afterAll(() => swept.dispose());

  let launches = 0;

  // The scratch dirs --background launches made, for the next launch to sweep. A test's own `rubber-duck-*`
  // fixtures under TMPDIR were never made by a launch, so they stay.
  const pending = new Set<string>();

  function sweepAfterSuite(dir: string): void {
    swept.defer(() => rmSync(dir, { recursive: true, force: true }));
  }

  function mintPrompt(section: string, content: string): string {
    const result = Bun.spawnSync([process.execPath, SCRIPT, "prepare", section], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    const file = result.stdout.toString().trimEnd();
    sweepAfterSuite(dirname(file));
    writeFileSync(file, content);
    return file;
  }

  /** Takes the dirs this launch leaves to the sweep, `pending` drained into them: the entries new under `root`
   * since `before`, what earlier --background launches left, and a parsed report's own capture, those that still
   * exist (a test may have swept its own). A --background launch's new entries go to `pending` instead: its monitor
   * is still writing there, and the next launch outlives it. */
  function takeScratchForSweep(
    root: string,
    before: Set<string>,
    args: readonly string[],
    report: Report | null,
  ): string[] {
    const made = scratchDirs(root).filter((name) => !before.has(name));
    const owned = new Set(pending);
    pending.clear();

    const keep = args.includes("--background") ? pending : owned;
    for (const name of made) keep.add(join(root, name));
    if (report !== null) owned.add(dirname(report.capture));

    return [...owned].filter((dir) => existsSync(dir));
  }

  function launch({ args, env = {}, path, cwd, script = SCRIPT, scenario }: Launch): Launched {
    launches += 1;
    const violations = join(binDir, `violations-${launches}`);
    const promptCopy = join(binDir, `prompt-copy-${launches}`);
    const scenarioFile = join(binDir, `scenario-${launches}.json`);
    if (scenario !== undefined) writeFileSync(scenarioFile, JSON.stringify(scenario));

    // The launcher makes its scratch dir with mkdtemp under TMPDIR, so the entry new after the launch is this
    // launch's. Its prose names the capture in two shapes, and no one pattern read both.
    const root = env.TMPDIR ?? tmpdir();
    const before = new Set(scratchDirs(root));

    // process.execPath is absolute, so the script launches even when PATH is reduced to the stub dir (the
    // missing-binary scenario).
    const argv = [process.execPath, script, ...args];
    const result = Bun.spawnSync(argv, {
      cwd,
      env: {
        ...inheritedEnv(),
        PATH: path ?? `${binDir}:${process.env.PATH}`,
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
    let report: Report | null = null;
    if (result.exitCode === 0 && stdout.startsWith("{")) report = JSON.parse(stdout) as Report;

    // Every review run keeps its scratch dir for inspection, and the harness sweeps what its launches made, the
    // snapshot copy's survival read first: copy mode keeps it at <scratch>/repo only while the reviewer runs.
    const owned = takeScratchForSweep(root, before, args, report);
    let captureKept = owned.length > 0;
    let copyLeft = owned.some((dir) => existsSync(join(dir, "repo")));
    if (report !== null) {
      captureKept = existsSync(report.capture);
      copyLeft = existsSync(join(dirname(report.capture), "repo"));
    }
    for (const dir of owned) sweepKept(dir);

    return {
      code: exitStatus(result, argv, stderr),
      stdout,
      stderr,
      promptCopy,
      copyLeft,
      captureKept,
      reported: report !== null,
      report(): Report {
        if (report === null) throw new Error(`no report on stdout: ${stdout}\n${stderr}`);
        return report;
      },
    };
  }

  return { binDir, sweepAfterSuite, mintPrompt, launch };
}
