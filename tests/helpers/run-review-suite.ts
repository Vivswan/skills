// What the two run-review launcher suites share beyond the harness and the scripted turns: one launch of
// the script with the stubs on PATH, the failure assertion, a minted prompt, a pending capture, the
// companion block a launch appends (read from the pages, never a pasted copy), and a scratch install of
// this skill beside the sibling pages the criteria cases need. A factory over the harness, as the harness
// is over tempDirs: each launch and each minted prompt is the calling suite's own.

import { expect } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseFrontmatter, ROOT } from "../../scripts/lib.mts";
import { type Launched, type RunReviewHarness, SCRIPT } from "./run-review-harness";
import {
  ACP_STOP_LINE,
  ACP_TOOL_LINE,
  ACP_VERDICT_LINE,
  CLAUDE_SCENARIOS,
  CODEX_SCENARIOS,
  FAKE_COPILOT,
  FAKE_GIT,
} from "./run-review-scenarios";
import type { TempDirs } from "./temp-dirs";

/** The driver's prompt, with a backtick command and a `$()` that must reach the reviewer literal. */
export const PROMPT =
  "Review only.\nRun `git --no-pager diff HEAD` and note $(hostname) stays literal.\n";

/** The checkout's skills, whose declaring pages a launch from the checkout names. */
export const SKILLS_ROOT = join(ROOT, "skills");

/** A codex capture complete to its stop line: a read, the verdict, the turn's end. */
export const COMPLETE_CODEX_STREAM = `${ACP_TOOL_LINE}\n${ACP_VERDICT_LINE}\n${ACP_STOP_LINE}\n`;

/** The record a --background codex launch writes beside its capture before the monitor records the exit. */
const LAUNCH_RECORD = '{"tool":"codex","output":"review.jsonl","criteria":[]}';

/** A skill that declares `## Review Criteria`: its name and its page's real path, as the launcher names it. */
export interface DeclaringSkill {
  name: string;
  page: string;
}

/** The skills under `root` whose page carries the `## Review Criteria` heading, in directory
 * order, each with its page's real path, read from the files and never from a pasted copy. By
 * default only the ones that load on their own, whose frontmatter sets no `disable-model-invocation:
 * true`, which a launch folds in unasked; with `named` every declaring one, which `--criteria` may
 * name, as the script reads them. */
export function declaringSkills(root: string, named = false): DeclaringSkill[] {
  const found: DeclaringSkill[] = [];
  for (const name of readdirSync(root).sort()) {
    const page = join(root, name, "SKILL.md");
    if (!existsSync(page)) continue;
    const text = readFileSync(page, "utf-8");
    if (!/^## Review Criteria[^\S\n]*$/m.test(text)) continue;
    if (named || parseFrontmatter(page)["disable-model-invocation"] !== true) {
      found.push({ name, page: realpathSync(page) });
    }
  }
  return found;
}

/** The block the reviewer must receive after the caller's prompt: the pages to read, one line each. */
export function companionBlock(skills: DeclaringSkill[]): string {
  if (skills.length === 0) return "";
  const pages = skills.map(({ name, page }) => `- ${name}: ${page}`);
  return `## Companion review criteria\nRead the \`## Review Criteria\` section of each page below and apply it as part of this review:\n${pages.join("\n")}\n`;
}

/** The prompt as the reviewer must receive it: the caller's text, then the companion section. */
export function withCompanion(prompt: string, skills = declaringSkills(SKILLS_ROOT)): string {
  if (skills.length === 0) return prompt;
  return `${prompt.trimEnd()}\n\n${companionBlock(skills)}`;
}

/** A failed review or usage error prints nothing on stdout: a verdict beside
 * a non-zero exit would read as a clean pass to a caller. */
export function expectFailure(
  r: Launched,
  expected: { code: 1 | 2; stderr: string },
  id?: string,
): void {
  expect(r.code, id).toBe(expected.code);
  expect(r.stdout, id).toBe("");
  expect(r.stderr, id).toContain(expected.stderr);
}

/** A scratch install of this skill, run through the copy's own script. */
export interface ScratchInstall {
  /** A codex launch with the suite's prompt, `args` after it. */
  launch(...args: string[]): Launched;

  /** The `criteria` subcommand, `args` after it. */
  print(...args: string[]): Launched;

  /** The real path of the sibling page `name`. */
  page(name: string): string;
}

/** The helpers bound to one suite's harness. */
export interface RunReviewSuite {
  /** One launch with the stubs on PATH: an ACP launch plays the scenario STUB_MODE names (ok by default)
   * through the adapter stub, and a successful review's capture, kept for inspection, exists at exit. */
  run(
    args: string[],
    env?: Record<string, string>,
    path?: string,
    cwd?: string,
    script?: string,
  ): Launched;

  /** A fresh minted prompt per launch: the launcher removes the dir it accepted once it has read the
   * prompt, so no two launches share one. */
  promptFile(): string;

  /** A capture dir as a --background launch leaves it: stream and launch record present, no status yet. */
  pendingCapture(stream?: boolean): string;

  /** A scratch install: this skill copied whole under <base>/<rootUnderBase> (the script finds its root
   * through its own real path), beside the siblings the case needs. */
  scratchInstall(
    base: string,
    rootUnderBase?: string,
    extraEnv?: Record<string, string>,
  ): ScratchInstall;
}

/** The suite's helpers over `harness`, with the CLI reviewer and the git the snapshot runs added to its stubs. */
export function runReviewSuite(temp: TempDirs, harness: RunReviewHarness): RunReviewSuite {
  for (const [name, body] of [
    ["copilot", FAKE_COPILOT],
    ["git", FAKE_GIT],
  ] as const) {
    writeFileSync(join(harness.binDir, name), body);
    chmodSync(join(harness.binDir, name), 0o755);
  }

  function run(
    args: string[],
    env: Record<string, string> = {},
    path?: string,
    cwd?: string,
    script: string = SCRIPT,
  ): Launched {
    const scenarios = args[0] === "codex" ? CODEX_SCENARIOS : CLAUDE_SCENARIOS;
    const played = scenarios[env.STUB_MODE ?? "ok"];
    const acp = args[0] === "codex" || args[0] === "claude";
    const r = harness.launch({ args, env, path, cwd, script, scenario: acp ? played : undefined });
    if (r.reported) expect(r.captureKept).toBe(true);
    return r;
  }

  function promptFile(): string {
    return harness.mintPrompt("prompt", PROMPT);
  }

  function pendingCapture(stream = true): string {
    const dir = temp.dir("run-review-pending-");
    if (stream) writeFileSync(join(dir, "review.jsonl"), COMPLETE_CODEX_STREAM);
    writeFileSync(join(dir, "review.status"), LAUNCH_RECORD);
    return join(dir, "review.jsonl");
  }

  function scratchInstall(
    base: string,
    rootUnderBase = "skills",
    extraEnv: Record<string, string> = {},
  ): ScratchInstall {
    const root = join(base, rootUnderBase);
    mkdirSync(root, { recursive: true });
    cpSync(join(SKILLS_ROOT, "rubber-duck-review"), join(root, "rubber-duck-review"), {
      recursive: true,
    });
    const sibling = (name: string, page: string) => {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "SKILL.md"), page);
    };
    // A heading with trailing spaces is still the heading, and a fence opener quoted in the
    // frontmatter's description hides nothing in the body.
    sibling(
      "alpha",
      "---\nname: alpha\ndescription: |\n  Use when a page shows:\n  ```markdown\n---\n# Alpha\n\n## Review Criteria  \n\n- an alpha rule\n\n## After\n\nnot criteria\n",
    );
    // A context-specific heading is not the heading.
    sibling("beta", "# Beta\n\n## Landing Review Criteria\n\n- a beta rule\n");
    // A page saved with CRLF endings still declares the heading.
    sibling("gamma", "# Gamma\r\n\r\n## Review Criteria\r\n\r\n- a gamma rule\r\n");
    // User-invoke-only, the marker in a YAML form a line regex would miss: named or nothing.
    sibling(
      "delta",
      "---\nname: delta\ndescription: Use when asked by name.\ndisable-model-invocation : true # explicit only\n---\n\n# Delta\n\n## Review Criteria\n\n- a delta rule\n",
    );
    // Declares the heading but was installed from another collection.
    sibling("epsilon", "# Epsilon\n\n## Review Criteria\n\n- a foreign rule\n");
    // The heading only inside a code fence is a sample, not a declaration.
    sibling("zeta", "# Zeta\n\n```md\n## Review Criteria\n```\n");
    // So is the heading only inside a quoted example.
    sibling("eta", "# Eta\n\n> ## Review Criteria\n>\n> - a quoted rule\n");
    // The heading only inside the frontmatter's description is not in the body at all.
    sibling(
      "theta",
      "---\nname: theta\ndescription: |\n  Use when checking pages containing:\n  ## Review Criteria\n---\n# Sample\n",
    );
    const script = join(root, "rubber-duck-review", "scripts", "run-review.mts");
    return {
      launch: (...args) =>
        run(["codex", promptFile(), ...args], extraEnv, undefined, undefined, script),
      print: (...args) => run(["criteria", ...args], extraEnv, undefined, undefined, script),
      page: (name) => realpathSync(join(root, name, "SKILL.md")),
    };
  }

  return { run, promptFile, pendingCapture, scratchInstall };
}
