// reaches: tests/**/*
import { describe, expect, test } from "bun:test";
import { mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../scripts/lib.mts";
import { tempDirs } from "../helpers/temp-dirs";

// A test file that no shard's path covers would never run in CI. The script's exit 2 names it. The
// reaches line above runs this file whenever a file under tests/ is staged, so that exit fails the
// commit first, through the live-tree case.

const temp = tempDirs();
const SCRIPT = join(ROOT, "scripts", "test-shards.mts");
const TREE = [
  "tests/preload.ts",
  "tests/helpers/scratch.ts",
  "tests/fixtures/sample.json",
  "tests/repo/lib.test.ts",
  "tests/skills/alpha/one.test.ts",
  "tests/skills/beta/fixtures/not-a-test.ts",
  "tests/skills/delta/.only.TEST.ts",
  "tests/skills/gamma/nested/two.spec.ts",
] as const;

function tree(files: readonly string[]): string {
  const root = temp.dir("test-shards-");
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

function run(...args: string[]) {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

describe("test-shards", () => {
  test("this repository: one line, repo first, then skill shards named by their folder, sorted by path", () => {
    const r = run();
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");

    // One line: the workflow writes it as a single name=value line of GITHUB_OUTPUT.
    const lines = r.stdout.trimEnd().split("\n");

    expect(lines).toHaveLength(1);
    const [repo, ...skills] = JSON.parse(lines[0] as string) as { name: string; path: string }[];
    expect(repo).toEqual({ name: "repo", path: "tests/repo" });
    const paths = skills.map((s) => s.path);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths).toEqual(paths.toSorted());
    for (const { name, path } of skills) {
      expect(path).toBe(`tests/skills/${name}`);
      expect(statSync(join(ROOT, path)).isDirectory()).toBe(true);
    }
  });

  test("a skill folder with no test file is no shard; a nested .spec.ts or a dot-file .TEST.ts alone makes one", () => {
    const r = run("--root", tree(TREE));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([
      { name: "repo", path: "tests/repo" },
      { name: "alpha", path: "tests/skills/alpha" },
      { name: "delta", path: "tests/skills/delta" },
      { name: "gamma", path: "tests/skills/gamma" },
    ]);
  });

  test.each([
    ["directly under tests/", "tests/stray.test.ts"],
    ["under tests/helpers/", "tests/helpers/stray_test.ts"],
    ["directly under tests/skills/", "tests/skills/stray.spec.ts"],
    ["as a dot-file under tests/", "tests/.hidden.test.ts"],
    ["with an upper-case suffix under tests/", "tests/X.TEST.ts"],
    ["in a hidden directory inside a shard", "tests/skills/alpha/.hidden/two.test.ts"],
  ])("a test file %s is exit 2, named on stderr, with no list printed", (_where, stray) => {
    const r = run("--root", tree([...TREE, stray]));
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain(stray);
  });

  test("a symlinked test file under tests/helpers is a stray, named by the link's path", () => {
    const root = tree([...TREE, "outside/real.test.ts"]);
    symlinkSync(
      join("..", "..", "outside", "real.test.ts"),
      join(root, "tests/helpers/alias.test.ts"),
    );
    const r = run("--root", root);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("tests/helpers/alias.test.ts");
  });

  test("a skill whose only test is a symlink to a test file is a shard", () => {
    const root = tree([...TREE, "outside/real.spec.ts"]);
    mkdirSync(join(root, "tests/skills/solo"));
    symlinkSync(
      join("..", "..", "..", "outside", "real.spec.ts"),
      join(root, "tests/skills/solo/only.spec.ts"),
    );
    const r = run("--root", root);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toContainEqual({ name: "solo", path: "tests/skills/solo" });
  });

  test("a tree with no test file is exit 2: an empty matrix would test nothing", () => {
    const r = run("--root", tree(["tests/preload.ts"]));
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
  });

  test("a --root that is no directory is exit 2 with the usage, named, no stack trace", () => {
    const missing = join(tree(["tests/repo/lib.test.ts"]), "nope");
    const r = run("--root", missing);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toStartWith(`test-shards: --root ${missing}: not a directory`);
    expect(r.stderr).toContain("usage: test-shards.mts");
    expect(r.stderr).not.toContain("ENOENT");
  });

  test("--help and -h print the usage to stdout and exit 0, a bad --root beside them notwithstanding", () => {
    const missing = join(tree(["tests/repo/lib.test.ts"]), "nope");
    for (const args of [["--help"], ["-h"], ["--help", "--root", missing]]) {
      const r = run(...args);
      expect(r.code).toBe(0);
      expect(r.stdout).toStartWith("usage: test-shards.mts");
      expect(r.stderr).toBe("");
    }
  });
});
