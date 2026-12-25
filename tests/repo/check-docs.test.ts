// reaches: skills/working-text/scripts/dead-paths.mts
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../scripts/lib.mts";
import { tempDirs } from "../helpers/temp-dirs";

// The gate is a wrapper around the dead-path check, so what would drift silently is the wrapper, not
// the check: an exit it swallows, a page set that shrinks to nothing and passes vacuously, or a skill
// page pulled into the set (its paths name another repository's layout, so a real `scripts/` at this
// root would make every one of them a false finding).
//
// The gate spawns the check, whose first run installs and bundles: under a loaded machine that passed
// bun's 5 s default, so every case gets what the suite gives its other spawned CLIs.

const SCRIPT = join(ROOT, "scripts", "check-docs.mts");
const CLI_TIMEOUT = 60_000;
const temp = tempDirs();

const CLEAN = "# T\n\nShort.\n";
const MISSING_PATH = "# S\n\nRead `memories/gone.md` in your repository.\n";
const MISSING_PATH_FINDING = "`memories/gone.md` does not exist";

const TREE: Record<string, string> = {
  // One page per pattern of the set.
  "README.md": CLEAN,
  "CONTRIBUTING.md": CLEAN,
  ".github/actions/validate-skills/README.md": CLEAN,
  "skills/README.md": CLEAN,
  "skills/one/README.md": CLEAN,
  "memories/note.md": CLEAN,
  "template/README.md": CLEAN,
  "template/references/ref.md": CLEAN,
  // A skill page naming a missing file under a real directory: outside the set, so no finding.
  "skills/one/SKILL.md": MISSING_PATH,
  "skills/one/references/ref.md": MISSING_PATH,
  "template/SKILL.md": MISSING_PATH,
};

function run(root: string) {
  const proc = spawnSync("bun", [SCRIPT, root], { encoding: "utf8" });
  return [proc.status, proc.stdout, proc.stderr.replaceAll(root, "<root>")];
}

function tree(overrides: Record<string, string | null>): string {
  const root = temp.dir("check-docs-");
  for (const [path, content] of Object.entries({ ...TREE, ...overrides })) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("check-docs", () => {
  test.each([
    [
      "a clean tree exits 0 over the eight repository pages; the skill pages' missing paths are no finding",
      {},
      [0, "ok: 8 pages clean\n", ""],
    ],
    [
      "a missing path in a repository page exits 1 with the check's finding",
      { "README.md": MISSING_PATH },
      [
        1,
        "",
        `README.md:3: ${MISSING_PATH_FINDING}\nrefused: 1 finding\nnext: fix each path, or drop it\n`,
      ],
    ],
    [
      "a pattern matching no page exits 2 naming it, before the check runs",
      { "memories/note.md": null },
      [2, "", "check-docs: memories/*.md matches no page under <root>\n"],
    ],
  ])(
    "%s",
    (_name, overrides, expected) => {
      expect(run(tree(overrides))).toEqual(expected);
    },
    CLI_TIMEOUT,
  );
});
