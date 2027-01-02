// Contract tests for the companion criteria run-review folds into a review from the installed
// collection: the `criteria` subcommand prints the block a launch appends, `--criteria` names
// declaring skills alone and refuses the rest naming the ones that do, a named page outside the
// checkout reaches copilot and claude as a granted directory, the default collection is the
// installer's record (the global record, a project's skills-lock.json, a checkout's plugin manifest)
// and never a guess, and a page that resolves outside its skill folder or a record that does not
// parse is refused by name. The launch harness is tests/helpers/run-review-harness.ts and the launch
// and page helpers are tests/helpers/run-review-suite.ts, both shared with run-review.test.ts.

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { runReviewHarness } from "../../helpers/run-review-harness";
import {
  companionBlock,
  declaringSkills,
  expectFailure,
  PROMPT,
  runReviewSuite,
  SKILLS_ROOT,
  withCompanion,
} from "../../helpers/run-review-suite";
import { tempDirs } from "../../helpers/temp-dirs";

/** The one owner of this file's temp fixtures, swept after the file. */
const temp = tempDirs();

/** The stub binaries on PATH, the codex home, and the launch runner, this suite's own. */
const harness = runReviewHarness(temp, "run-review-criteria-");

/** The harness's stub dir, where a launch's add-dirs file and session report land beside the stubs. */
const { binDir } = harness;

/** The launch, the minted prompt, the pending capture, and the scratch install, over this suite's harness. */
const { run, promptFile, pendingCapture, scratchInstall } = runReviewSuite(temp, harness);

// Nearly every case spawns the script or a stub reviewer, and under a loaded machine one spawn passes
// bun's 5 s default, a different case each run: the file's default is what the suite gives its CLIs.
setDefaultTimeout(60_000);

/** The installer's record: every name under one source, spelled as the installer may spell it. */
function lockfile(entries: Record<string, string>, sourceType = "github", version = 3): string {
  const skills = Object.fromEntries(
    Object.entries(entries).map(([name, source]) => [name, { source, sourceType }]),
  );
  return JSON.stringify({ version, skills });
}

/** The one global record, where the skills CLI keeps it under $XDG_STATE_HOME. */
function globalRecord(base: string, content: string): Record<string, string> {
  const state = join(base, "state");
  mkdirSync(join(state, "skills"), { recursive: true });
  writeFileSync(join(state, "skills", ".skill-lock.json"), content);
  return { XDG_STATE_HOME: state };
}

describe("run-review.mts companion criteria", () => {
  test("the criteria subcommand prints the block a launch appends (the companion section the launch tests pin), so a review through a dedicated tool pastes the same text", () => {
    const block = companionBlock(declaringSkills(SKILLS_ROOT));
    // The positive control: this checkout has declaring skills, so the block is not empty.
    expect(block.startsWith("## Companion review criteria\n")).toBe(true);
    const printed = run(["criteria"]);
    expect(printed.code).toBe(0);
    expect(printed.stdout).toBe(block);
    const none = run(["criteria", "--criteria", "none"]);
    expect(none.code).toBe(0);
    expect(none.stdout).toBe("");
    const only = run(["criteria", "--criteria", "code-standards"]);
    expect(only.code).toBe(0);
    expect(only.stdout).toBe(
      companionBlock(declaringSkills(SKILLS_ROOT).filter((s) => s.name === "code-standards")),
    );
    expectFailure(run(["criteria", "--criteria", "rubber-duck-review"]), {
      code: 2,
      stderr: "--criteria: rubber-duck-review declares no ## Review Criteria",
    });
  });

  test("--criteria naming a skill that declares no section is a usage error that names the ones that do", () => {
    const declaring = declaringSkills(SKILLS_ROOT, true).map((skill) => skill.name);
    const unknown = run(["codex", promptFile(), "--criteria", "code-standards,rubber-duck-review"]);
    expectFailure(unknown, {
      code: 2,
      stderr:
        "--criteria: rubber-duck-review declares no ## Review Criteria\n  the installed skills that do: ",
    });
    // The list wraps onto further detail lines rather than passing 100 columns.
    for (const name of declaring) expect(unknown.stderr).toContain(name);
    for (const line of unknown.stderr.split("\n")) expect(line.length).toBeLessThan(100);
    expectFailure(run(["codex", "--extract", "--criteria", "none", pendingCapture()]), {
      code: 2,
      stderr: "--criteria applies only to a launch",
    });
    const capture = dirname(pendingCapture());
    const monitor = [
      "codex",
      join(capture, "prompt.txt"),
      "--capture",
      capture,
      "--criteria",
      "none",
    ];
    expectFailure(run(monitor), {
      code: 2,
      stderr:
        "usage: --criteria applies to a launch\n  --capture reviews the pages its launch record names\n",
    });
  });

  test("--criteria naming a skill when no installed skill declares the section says so, never an empty list", () => {
    const root = join(temp.dir("run-review-alone-"), "skills");
    mkdirSync(root, { recursive: true });
    // An empty state home: no installer record of the host's can stand in for the collection.
    const env = { XDG_STATE_HOME: join(dirname(root), "state") };
    mkdirSync(env.XDG_STATE_HOME);
    cpSync(join(SKILLS_ROOT, "rubber-duck-review"), join(root, "rubber-duck-review"), {
      recursive: true,
    });
    const script = join(root, "rubber-duck-review", "scripts", "run-review.mts");
    const alone = run(
      ["criteria", "--criteria", "code-standards"],
      env,
      undefined,
      undefined,
      script,
    );
    expectFailure(alone, {
      code: 2,
      stderr:
        "--criteria: code-standards declares no ## Review Criteria\n  no installed skill declares one\n",
    });
    // A named selection reads no installer record, so no collection notice precedes the block.
    expect(alone.stderr.startsWith("usage: ")).toBe(true);
    // A trailing comma names nothing more, and a bare comma names nothing at all.
    const trailing = run(
      ["criteria", "--criteria", "code-standards,"],
      env,
      undefined,
      undefined,
      script,
    );
    expect({ code: trailing.code, stdout: trailing.stdout, stderr: trailing.stderr }).toEqual({
      code: alone.code,
      stdout: alone.stdout,
      stderr: alone.stderr,
    });
    const bare = run(["criteria", "--criteria", ","], env, undefined, undefined, script);
    expectFailure(bare, { code: 2, stderr: "usage: --criteria names no skill\n" });
    expect(bare.stderr.split("\n")[0]).toBe("usage: --criteria names no skill");
    // Several names wrap under the fact, so a long selection cannot push it past the width.
    const four = "code-standards,never-twice,no-invalid-states,think-in-trees";
    const several = run(["criteria", "--criteria", four], env, undefined, undefined, script);
    expectFailure(several, {
      code: 2,
      stderr: [
        "usage: --criteria: 4 names declare no ## Review Criteria",
        "  they are: code-standards, never-twice, no-invalid-states, think-in-trees",
        "  no installed skill declares one",
        "",
      ].join("\n"),
    });
  });

  test("a named page may sit outside the checkout, where copilot and claude read nothing unasked: each page's skill dir reaches copilot as one --add-dir and claude as a session/new additional directory, and --criteria none grants neither", () => {
    const addDirs = join(binDir, "add-dirs");
    const sessionReport = join(binDir, "session-report");
    const env = { STUB_ADD_DIRS: addDirs, STUB_SESSION_REPORT: sessionReport };
    const declaring = declaringSkills(SKILLS_ROOT);
    const dirsOf = (skills: { name: string; page: string }[]) =>
      skills.map((skill) => dirname(skill.page));
    // The positive control: this checkout has declaring skills, so the default grants something.
    expect(declaring.length).toBeGreaterThan(0);

    const cases: { spec: string[]; dirs: string[] }[] = [
      { spec: [], dirs: dirsOf(declaring) },
      {
        spec: ["--criteria", "code-standards"],
        dirs: dirsOf(declaring.filter((s) => s.name === "code-standards")),
      },
      { spec: ["--criteria", "none"], dirs: [] },
    ];

    for (const { spec, dirs } of cases) {
      const id = spec.join(" ") || "default";
      rmSync(addDirs, { force: true });
      const copilot = run(["copilot", promptFile(), ...spec], env);
      expect(copilot.code, id).toBe(0);
      expect(readFileSync(addDirs, "utf-8").split("\n").filter(Boolean), id).toEqual(dirs);

      rmSync(sessionReport, { force: true });
      const claude = run(["claude", promptFile(), ...spec], env);
      expect(claude.code, id).toBe(0);
      expect(JSON.parse(readFileSync(sessionReport, "utf-8")), id).toEqual({
        additionalDirectories: dirs,
      });

      // codex's sandbox reads anywhere, so its session is granted nothing.
      rmSync(sessionReport, { force: true });
      const codex = run(["codex", promptFile(), ...spec], env);
      expect(codex.code, id).toBe(0);
      expect(JSON.parse(readFileSync(sessionReport, "utf-8")), id).toEqual({
        additionalDirectories: [],
      });
    }
  }, 30000);

  test("by default the launcher names this collection's declaring pages alone: the installer's record decides the collection, a foreign or user-only skill rides in only when named, and a record left beside the root is not the record", () => {
    const base = temp.dir("run-review-install-");
    const env = globalRecord(
      base,
      lockfile({
        "rubber-duck-review": "example/skills",
        alpha: "Example/Skills",
        gamma: "example/skills/",
        delta: "example/skills.git",
        epsilon: "other/collection",
        eta: "example/skills",
        theta: "example/skills",
      }),
    );
    // An older record beside the root, from before XDG_STATE_HOME was set: the CLI reads only the XDG one.
    writeFileSync(
      join(base, ".skill-lock.json"),
      lockfile({ "rubber-duck-review": "x/y", gamma: "x/y" }),
    );
    const install = scratchInstall(base, "skills", env);
    const r = install.launch();
    expect(r.code).toBe(0);
    expect(r.report().criteria).toEqual(["alpha", "gamma"]);
    const declared = [
      { name: "alpha", page: install.page("alpha") },
      { name: "gamma", page: install.page("gamma") },
    ];
    expect(readFileSync(r.promptCopy, "utf-8")).toBe(withCompanion(PROMPT, declared));
    const printed = install.print();
    expect(printed.stdout).toBe(companionBlock(declared));
    expect(printed.stderr).toBe("ok: 2 companion pages\n");

    for (const name of ["delta", "epsilon"]) {
      const named = install.launch("--criteria", name);
      expect(named.code).toBe(0);
      expect(named.report().criteria).toEqual([name]);
      const one = [{ name, page: install.page(name) }];
      expect(readFileSync(named.promptCopy, "utf-8")).toBe(withCompanion(PROMPT, one));
      const printedOne = install.print("--criteria", name);
      expect(printedOne.stdout).toBe(companionBlock(one));
      expect(printedOne.stderr).toBe("ok: 1 companion page\n");
    }

    // eta is in the collection, and its only heading sits in a quoted example: it declares nothing.
    expectFailure(install.launch("--criteria", "eta"), {
      code: 2,
      stderr:
        "--criteria: eta declares no ## Review Criteria\n  the installed skills that do: alpha, delta, epsilon, gamma",
    });
  }, 60000);

  test("a checkout of the repository is its plugin manifest listing this skill, and the collection is what the manifest lists; another plugin's manifest beside the root is not a checkout, and a root with no record names nothing, out loud", () => {
    const checkout = temp.dir("run-review-checkout-");
    mkdirSync(join(checkout, ".claude-plugin"));
    const manifest = (skills: string[]) =>
      writeFileSync(join(checkout, ".claude-plugin", "plugin.json"), JSON.stringify({ skills }));
    manifest([
      "./skills/rubber-duck-review",
      "./skills/alpha",
      "./skills/gamma",
      "./skills/delta",
      "./skills/eta",
      "./skills/theta",
    ]);
    const inCheckout = scratchInstall(checkout).launch();
    expect(inCheckout.code).toBe(0);
    expect(inCheckout.report().criteria).toEqual(["alpha", "gamma"]);

    const strayBase = realpathSync(temp.dir("run-review-stray-"));
    mkdirSync(join(strayBase, ".claude-plugin"));
    writeFileSync(
      join(strayBase, ".claude-plugin", "plugin.json"),
      JSON.stringify({ skills: ["./skills/other"] }),
    );
    const strayInstall = scratchInstall(strayBase, "skills", {
      XDG_STATE_HOME: join(strayBase, "state"),
    });
    const stray = strayInstall.launch();
    expect(stray.code).toBe(0);
    expect(stray.report().criteria).toEqual([]);
    expect(readFileSync(stray.promptCopy, "utf-8")).toBe(PROMPT);
    // Beside the launch's own progress lines: the notice names where it looked.
    const looked = `no skills-lock.json from ${strayBase} upward names rubber-duck-review, nor ${join(strayBase, "state", "skills", ".skill-lock.json")}`;
    expect(stray.stderr).toContain(`warning: no companion criteria\n  ${looked}\n`);
    // The subcommand's run ends on its closing block, which carries the same reason as its detail.
    const printed = strayInstall.print();
    expect([printed.code, printed.stdout, printed.stderr]).toEqual([
      0,
      "",
      `ok: no companion criteria\n  ${looked}\n`,
    ]);
    // A sibling page that fails validation ends both runs on its usage block, the missing record said first:
    // moving the notice to the callers once lost it on this path.
    const kappa = join(strayBase, "skills", "kappa");
    mkdirSync(kappa);
    writeFileSync(
      join(kappa, "SKILL.md"),
      "---\nname: kappa\ndisable-model-invocation: true\ndescription: |\n  ## Review Criteria\n",
    );
    const refusal = `usage: the frontmatter of ${join(kappa, "SKILL.md")} never closes\n`;
    for (const [id, r] of [
      ["launch", strayInstall.launch()],
      ["print", strayInstall.print()],
    ] as const) {
      expect([r.code, r.stdout], id).toEqual([2, ""]);
      expect(r.stderr, id).toStartWith(`warning: no companion criteria\n  ${looked}\n${refusal}`);
      expect(r.stderr, id).toEndWith("next: rerun with --help\n");
    }
  }, 60000);

  test("a project install is recorded at the project's top as skills-lock.json, whatever depth the agent's directory sits at, local sources relative to it and a .git suffix kept; a copy under an agent's own directory is in the global record", () => {
    // Two project layouts recorded in <project>/skills-lock.json (getLocalLockPath), local sources relative
    // to the project, both legacy ones of the skills CLI: Posit's, nested under the agent's own directory,
    // and OpenClaw's, <project>/skills.
    for (const under of [join(".posit", "assistant", "skills"), "skills"]) {
      const project = temp.dir("run-review-project-");
      const inProject = scratchInstall(project, under, { XDG_STATE_HOME: join(project, "state") });
      // The collection's directory, and a link to it: two spellings of one place.
      mkdirSync(join(project, "vendor", "collection"), { recursive: true });
      symlinkSync(join(project, "vendor", "collection"), join(project, "link"));
      writeFileSync(
        join(project, "skills-lock.json"),
        lockfile(
          {
            "rubber-duck-review": "./vendor/collection",
            alpha: "vendor/collection/",
            gamma: "./link",
            epsilon: "./vendor/collection.git",
          },
          "local",
          1,
        ),
      );
      const projectRun = inProject.launch();
      expect(projectRun.code).toBe(0);
      expect(projectRun.report().criteria).toEqual(["alpha", "gamma"]);
    }

    // ~/.claude/skills as a copy, recorded in $XDG_STATE_HOME/skills/.skill-lock.json (getSkillLockPath).
    const home = temp.dir("run-review-home-");
    const env = globalRecord(
      home,
      lockfile({ "rubber-duck-review": "example/skills", gamma: "example/skills" }),
    );
    const asCopy = scratchInstall(home, join(".claude", "skills"), env);
    const copyRun = asCopy.launch();
    expect(copyRun.code).toBe(0);
    expect(copyRun.report().criteria).toEqual(["gamma"]);
    expect(asCopy.print().stdout).toBe(
      companionBlock([{ name: "gamma", page: asCopy.page("gamma") }]),
    );

    // The same copy under the home directory itself (HOME, no XDG), with a global record at ~/.agents
    // and a project record from an install run from the home directory: no record says where it
    // installed to, so every record naming this skill speaks for it, and both collections count.
    const ownHome = realpathSync(temp.dir("run-review-ownhome-"));
    mkdirSync(join(ownHome, ".agents"), { recursive: true });
    writeFileSync(
      join(ownHome, ".agents", ".skill-lock.json"),
      lockfile({ "rubber-duck-review": "example/skills", alpha: "example/skills" }),
    );
    writeFileSync(
      join(ownHome, "skills-lock.json"),
      lockfile({ "rubber-duck-review": "x/y", gamma: "x/y" }),
    );
    const underHome = scratchInstall(ownHome, join(".claude", "skills"), {
      HOME: ownHome,
      XDG_STATE_HOME: "",
    });
    const homeRun = underHome.launch();
    expect(homeRun.code).toBe(0);
    expect(homeRun.report().criteria).toEqual(["alpha", "gamma"]);
  }, 60000);

  test("a SKILL.md that resolves outside its own skill folder is refused when named, since a reviewer is granted that folder alone, and blocks nothing when it is not", () => {
    const base = realpathSync(temp.dir("run-review-escape-"));
    const install = scratchInstall(
      base,
      "skills",
      globalRecord(base, lockfile({ "rubber-duck-review": "x/y" })),
    );
    const page = "# Escape\n\n## Review Criteria\n\n- an escaping rule\n";
    // One page points into the home a global install sits under, one at the skills root beside it.
    writeFileSync(join(base, "criteria.md"), page);
    writeFileSync(join(base, "skills", "shared.md"), page);
    const escapes: [string, string][] = [
      ["iota", join(base, "criteria.md")],
      ["kappa", "../shared.md"],
    ];
    for (const [name, target] of escapes) {
      mkdirSync(join(base, "skills", name));
      symlinkSync(target, join(base, "skills", name, "SKILL.md"));
      const r = install.launch("--criteria", name);
      expectFailure(r, { code: 2, stderr: `usage: ${name}: its SKILL.md at ` });
      expect(r.stderr, name).toContain("resolves outside its skill folder");
      expect(r.stderr, name).toContain("\n  a reviewer is granted that folder alone\n");
    }
    // The positive control: a page inside its folder still launches beside them.
    const alpha = install.launch("--criteria", "alpha");
    expect(alpha.code).toBe(0);
    expect(alpha.report().criteria).toEqual(["alpha"]);
  }, 60000);

  test("a record that does not parse or has no skills object, and a page whose frontmatter never closes, are usage errors naming the file, never a guess at the collection", () => {
    const base = realpathSync(temp.dir("run-review-badlock-"));
    const env = globalRecord(base, "{ not json");
    const install = scratchInstall(base, "skills", env);
    const lock = join(base, "state", "skills", ".skill-lock.json");
    expectFailure(install.launch(), { code: 2, stderr: `cannot parse ${lock}:` });
    writeFileSync(lock, JSON.stringify({ version: 3 }));
    expectFailure(install.launch(), {
      code: 2,
      stderr: `${lock}: no "skills" object, so the lockfile format has changed`,
    });

    // Opting out reads no record: the same broken record stops neither a launch nor the subcommand.
    const optedOut = install.launch("--criteria", "none");
    expect(optedOut.code).toBe(0);
    expect(optedOut.report().criteria).toEqual([]);
    expect(readFileSync(optedOut.promptCopy, "utf-8")).toBe(PROMPT);
    const printedNone = install.print("--criteria", "none");
    expect([printedNone.code, printedNone.stdout, printedNone.stderr]).toEqual([
      0,
      "",
      "ok: no companion criteria\n",
    ]);

    // A record that reads, over a page whose frontmatter never closes: read as a body, its metadata would
    // declare criteria and its invocation policy would be lost.
    writeFileSync(lock, lockfile({ "rubber-duck-review": "example/skills" }));
    const kappa = join(base, "skills", "kappa");
    mkdirSync(kappa);
    writeFileSync(
      join(kappa, "SKILL.md"),
      "---\nname: kappa\ndisable-model-invocation: true\ndescription: |\n  ## Review Criteria\n",
    );
    expectFailure(install.launch(), {
      code: 2,
      stderr: `the frontmatter of ${join(kappa, "SKILL.md")} never closes`,
    });
  }, 60000);
});
