import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SystemFailure } from "../../../skills/upstream-sweep/scripts/sweep/gh.mts";
import {
  itemMatcher,
  referencesOf,
  traceItems,
} from "../../../skills/upstream-sweep/scripts/sweep/traces.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// What would drift silently: the forms a comment may name an upstream item in, which both commands
// read, and what a scan leaves alone (a lockfile, a changelog, a dependency tree, a binary). The
// specimens are the forms met in the wild: a launcher script naming an issue by number beside the
// repository's name, a step naming `owner/repo#12`, a README linking the pull request.

const temps = tempDirs();

/** A repository tree with one line of each form, and the files a scan must skip. */
function tree(): string {
  const root = temps.dir("upstream-sweep-traces-");
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "node_modules", "dep"), { recursive: true });
  writeFileSync(
    join(root, "src", "launch.sh"),
    [
      "#!/bin/sh",
      "# widgets issue 12 draws the provider row twice, so the row is deleted here",
      "rm -f rows.cache",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "src", "watch.ts"),
    "// works around octo-org/widgets#12 until it ships\n",
  );
  writeFileSync(
    join(root, "README.md"),
    "See https://github.com/octo-org/gadgets/pull/7 and https://github.com/octo-org/tools/issues/30.\n",
  );
  writeFileSync(join(root, "notes.txt"), "version 1.2#3 is not an item, nor is #12 alone\n");
  writeFileSync(join(root, "bun.lock"), '{ "packages": { "x": ["octo-org/widgets#12"] } }\n');
  writeFileSync(join(root, "CHANGELOG.md"), "- fixed octo-org/widgets#99\n");
  writeFileSync(join(root, "node_modules", "dep", "index.js"), "// octo-org/widgets#98\n");
  writeFileSync(join(root, "blob.bin"), Buffer.from([0, 1, 2, 3, 111, 99, 116, 111]));
  // a dotfiles tree links files and directories in: the links sort before their targets, so a hit
  // through a link proves the link was followed; a link back up must not loop the walk; a link out of
  // the tree or into a skipped directory is not followed
  mkdirSync(join(root, "zz-target"));
  writeFileSync(join(root, "zz-target", "note.md"), "see octo-org/lamps#3 for the pairing retry\n");
  symlinkSync(join(root, "zz-target", "note.md"), join(root, "linked.md"));
  symlinkSync(join(root, "zz-target"), join(root, "src", "linked-dir"));
  symlinkSync(root, join(root, "zz-target", "loop"));
  const outside = temps.dir("upstream-sweep-outside-");
  writeFileSync(join(outside, "elsewhere.md"), "octo-org/elsewhere#1 is not this tree's\n");
  symlinkSync(join(outside, "elsewhere.md"), join(root, "outside.md"));
  symlinkSync(join(root, "node_modules", "dep"), join(root, "vendor"));
  symlinkSync(join(root, "missing.md"), join(root, "dangling.md"));
  symlinkSync(join(root, "CHANGELOG.md"), join(root, "history.md"));
  return root;
}

describe("the forms one item is named in", () => {
  const matches = itemMatcher({ repo: "octo-org/widgets", number: 12 });

  test.each<[string, boolean]>([
    ["works around octo-org/widgets#12 until it ships", true],
    ["see https://github.com/octo-org/widgets/issues/12", true],
    ["see https://github.com/octo-org/widgets/pull/12", true],
    ["widgets issue 12 draws the row twice", true],
    ["upstream widgets PR #12 landed", true],
    ["octo-org/widgets#120 is another item", false],
    ["issue 12 of some other project", false],
    ["#12 alone names nothing", false],
    ["octo-org/gadgets#12 is another repository", false],
    ["other-octo-org/widgets#12 is another owner's", false],
    ["other-org/widgets issue 12 is another owner's", false],
    ["https://github.com/other-octo-org/widgets/pull/12 too", false],
    ["https://github.com/a/octo-org/widgets/issues/12 is a path, not the item", false],
    ["https://enterprise.github.com/octo-org/widgets/issues/12 is another host", false],
    ["octo-org/widgets issue 12 names it by its own slug", true],
    ["fixed in widgets. issue 12 is the one", true],
    ["src/widgets.ts handles issue 12 of ours", false],
  ])("%s -> %s", (line, expected) => {
    expect(matches(line)).toBe(expected);
  });
});

describe("the local trace of items under a tree", () => {
  test("finds each line in file order, skipping lockfiles, changelogs, dependencies, and binaries", () => {
    const root = tree();
    const traces = traceItems(
      [root],
      [
        { repo: "octo-org/widgets", number: 12 },
        { repo: "octo-org/gadgets", number: 7 },
      ],
    );
    const base = root.split("/").at(-1) ?? "";
    expect([...traces.entries()]).toEqual([
      [
        "octo-org/gadgets#7",
        [
          {
            where: `${base}/README.md`,
            line: 1,
            text: "See https://github.com/octo-org/gadgets/pull/7 and https://github.com/octo-org/tools/issues/30.",
          },
        ],
      ],
      [
        "octo-org/widgets#12",
        [
          {
            where: `${base}/src/launch.sh`,
            line: 2,
            text: "# widgets issue 12 draws the provider row twice, so the row is deleted here",
          },
          {
            where: `${base}/src/watch.ts`,
            line: 1,
            text: "// works around octo-org/widgets#12 until it ships",
          },
        ],
      ],
    ]);
  });
});

describe("every item a repository names", () => {
  test("lists each once with the first place seen, and counts the files read", () => {
    const root = tree();
    const { references, scanned } = referencesOf(root);
    expect(references).toEqual([
      { repo: "octo-org/gadgets", number: 7, where: "README.md:1" },
      { repo: "octo-org/tools", number: 30, where: "README.md:1" },
      { repo: "octo-org/lamps", number: 3, where: "linked.md:1" },
      { repo: "octo-org/widgets", number: 12, where: "src/watch.ts:1" },
    ]);
    // README.md, linked.md, notes.txt, src/launch.sh, src/watch.ts: the lockfile, changelog, dependency, and
    // binary are not read; the linked file and directory are read once, at the first path that reaches them;
    // the link out of the tree, the link into node_modules, the dangling link, and the link to the
    // changelog are not followed.
    expect(scanned).toBe(5);
  });
});

describe("a tree the scan cannot read", () => {
  // root reads anything, so under it the refusals never happen and the case has nothing to show
  const asRoot = process.getuid?.() === 0;

  /** The broken block the run ends on: its fact, the system's own words under it, and its step. */
  function refusalOf(root: string): { fact: string; detail: readonly string[] } {
    try {
      referencesOf(root);
    } catch (error) {
      if (!(error instanceof SystemFailure)) throw error;

      expect(error.verdict).toBe("broken");
      expect(error.next).toBe("fix what the error names, then run again");
      return { fact: error.message, detail: error.detail };
    }
    throw new Error("the scan did not stop");
  }

  test.skipIf(asRoot)("a directory the scan cannot list breaks the run, named", () => {
    const root = temps.dir("upstream-sweep-locked-");
    mkdirSync(join(root, "locked"));
    writeFileSync(join(root, "locked", "note.md"), "see octo-org/widgets#12\n");
    chmodSync(join(root, "locked"), 0o000);
    try {
      const refusal = refusalOf(root);
      expect(refusal.fact).toMatch(/locked cannot be listed$/);
      expect(refusal.detail).toEqual([
        `EACCES: permission denied, scandir '${join(root, "locked")}'`,
      ]);
    } finally {
      chmodSync(join(root, "locked"), 0o755);
    }
  });

  test.skipIf(asRoot)(
    "a directory the scan can list but not search breaks the run at its first file, named",
    () => {
      const root = temps.dir("upstream-sweep-unsearchable-");
      mkdirSync(join(root, "shelf"));
      writeFileSync(join(root, "shelf", "note.md"), "see octo-org/widgets#12\n");
      chmodSync(join(root, "shelf"), 0o444);
      try {
        const refusal = refusalOf(root);
        expect(refusal.fact).toMatch(/shelf\/note\.md cannot be read$/);
        expect(refusal.detail).toEqual([
          `EACCES: permission denied, stat '${join(root, "shelf", "note.md")}'`,
        ]);
      } finally {
        chmodSync(join(root, "shelf"), 0o755);
      }
    },
  );

  test.skipIf(asRoot)("a file the scan cannot read breaks the run, named", () => {
    const root = temps.dir("upstream-sweep-sealed-");
    writeFileSync(join(root, "sealed.md"), "see octo-org/widgets#12\n");
    chmodSync(join(root, "sealed.md"), 0o000);
    try {
      const refusal = refusalOf(root);
      expect(refusal.fact).toMatch(/sealed\.md cannot be read$/);
      expect(refusal.detail).toEqual([
        `EACCES: permission denied, open '${join(root, "sealed.md")}'`,
      ]);
    } finally {
      chmodSync(join(root, "sealed.md"), 0o644);
    }
  });
});
