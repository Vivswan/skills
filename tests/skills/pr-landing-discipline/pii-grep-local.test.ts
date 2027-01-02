import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { git } from "../../helpers/scratch-repo";
import {
  BINARY,
  CORP,
  closingBlock,
  EMAIL,
  EXIT_BROKEN,
  EXIT_CLEAN,
  EXIT_HITS,
  EXIT_USAGE,
  hitLines,
  json,
  KIND_LINE,
  lines,
  NEW_FIXTURE,
  NEXT,
  needleFile,
  OLD_FIXTURE,
  OMICRON_SIGMA,
  OMICRON_SIGMA_ALPHA,
  PR_FLAGS,
  piiGrepHarness,
  prRoutes,
  RAW,
  REPO,
  run,
  SHA_A,
  shaLine,
  tag,
  utf16,
  ZOE,
} from "./harness";

// The local forms, --range and --staged, on a scratch repository, and the usage exits.

/** The file's temp fixtures and the gh shim, one owner per file. */
const { temp, shim } = piiGrepHarness();

/** An added contact line met by the ExampleCorp needle, the hit the staged cases share. */
const CONTACT = new RegExp(`^index:[0-9]+: ${CORP}: \\+contact: ExampleCorp$`);

/** The clause a hit on the old fixture's count carries. */
const FIGURE_12345 = tag("figure", "12345");

/** The clause a whole read as UTF-16LE carries when it meets ExampleCorp. */
const CORP_LE = utf16("name", "ExampleCorp", "LE");

// --- the local forms, on a scratch repository ------------------------------------------------

/** main holds a fixture, a symlink to it, a page, a directory, and two attribute files for the narrowing rows; `feature` adds a needle, removes it, and replaces the fixture; main then moves on with needles of its own. */
function scratch(): { repo: string; shas: { added: string; dropped: string; replaced: string } } {
  const repo = temp.dir("pii-grep-repo-");
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "fixture.json"), OLD_FIXTURE);
  symlinkSync("fixture.json", join(repo, "link.json"));
  writeFileSync(join(repo, "notes.md"), "clean\n");
  mkdirSync(join(repo, "data"));
  writeFileSync(join(repo, "data", "keep.txt"), "kept\n");
  writeFileSync(join(repo, "attrs-hide"), "*.md diff=hide\n");
  writeFileSync(join(repo, "attrs-nodiff"), "*.md -diff\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "initial");
  git(repo, "checkout", "-q", "-b", "feature");
  writeFileSync(join(repo, "notes.md"), "clean\ncontact: ExampleCorp\n");
  git(repo, "commit", "-q", "-am", "add a contact");
  const added = git(repo, "rev-parse", "HEAD").trim();
  writeFileSync(join(repo, "notes.md"), "clean\n");
  git(repo, "commit", "-q", "-am", "drop the contact for real.name@example.net");
  const dropped = git(repo, "rev-parse", "HEAD").trim();
  writeFileSync(
    join(repo, "fixture.json"),
    '{\n  "ratio": 0.5,\n  "count": 12345,\n  "extra": 77777\n}\n',
  );
  git(repo, "commit", "-q", "-am", `replace the fixture for ${ZOE}`);
  const replaced = git(repo, "rev-parse", "HEAD").trim();
  git(repo, "checkout", "-q", "main");
  writeFileSync(join(repo, "fixture.json"), '{\n  "ratio": 0.9,\n  "count": 77777\n}\n');
  writeFileSync(join(repo, "notes.md"), "clean\nReal Name\n");
  git(repo, "commit", "-q", "-am", "main moves on: Real Name");
  return { repo, shas: { added, dropped, replaced } };
}

/** Git configs for a spawn, as a user's own config may set them. */
function gitConfig(...entries: [string, string][]): Record<string, string> {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

/**
 * The configs that narrow or empty a patch unless the script asks for the raw one: a patch
 * relative to the working directory, a textconv filter keeping a page's first line, every file
 * over one byte classed binary, a -diff attribute on the pages. The attribute rows use
 * core.attributesFile, which an in-tree .gitattributes would outrank.
 */
function patchNarrowing(repo: string): Record<string, string>[] {
  return [
    gitConfig(["diff.relative", "true"]),
    gitConfig(
      ["core.attributesFile", join(repo, "attrs-hide")],
      ["diff.hide.textconv", "head -n 1"],
    ),
    gitConfig(["core.bigFileThreshold", "1"]),
    gitConfig(["core.attributesFile", join(repo, "attrs-nodiff")]),
  ];
}

describe("--range", () => {
  test("the base names the repository: a local branch's upstream remote outranks the upstream remote, and a sha base falls back to it", () => {
    const repo = temp.dir("pii-grep-repo-");
    git(repo, "init", "-b", "main");
    writeFileSync(join(repo, "notes.md"), "clean\n");
    git(repo, "add", "notes.md");
    git(repo, "commit", "-q", "-m", "initial");
    git(repo, "checkout", "-q", "-b", "feature");
    writeFileSync(join(repo, "notes.md"), "clean\nnpx skills add jdoe/example\n");
    git(repo, "commit", "-q", "-am", "name the install");
    git(repo, "remote", "add", "origin", "https://github.com/jdoe/example.git");
    git(repo, "remote", "add", "upstream", "https://github.com/example-org/example.git");
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(repo, "branch", "--set-upstream-to=origin/main", "main");
    const needles = needleFile(repo, [["handle", "jdoe"]]);
    const exempt = "\n  repository jdoe/example, its own coordinate no hit\n";
    for (const base of ["main", "refs/heads/main"]) {
      const tracked = run(["--range", `${base}...feature`, "--needles", needles], repo);
      expect([base, tracked.code, tracked.stdout.includes(exempt)]).toEqual([
        base,
        EXIT_CLEAN,
        true,
      ]);
    }
    const sha = git(repo, "rev-parse", "main").trim();
    const bySha = run(["--range", `${sha}...feature`, "--needles", needles], repo);
    expect([bySha.code, bySha.stdout.includes("repository")]).toEqual([EXIT_HITS, false]);
  });

  test("reads each commit's message and own added lines since the merge base, never the base's own commits", () => {
    const { repo, shas } = scratch();
    const result = run(["--range", "main...feature", "--needles", needleFile(repo)], repo);
    expect(result.code).toBe(EXIT_HITS);
    const out = lines(result.stdout);
    expect(out).toHaveLength(8);
    expect(out[0]).toMatch(
      new RegExp(`^diff ${shas.added}:\\d+: ${CORP}: \\+contact: ExampleCorp$`),
    );
    expect(out[1]).toBe(
      `commit ${shas.dropped}:1: ${EMAIL}: drop the contact for real.name@example.net`,
    );
    expect(closingBlock(result.stdout)).toMatch(
      /^refused: 2 hits\n {2}\d+ lines from 6 sources: 3 commits, 3 diffs\n {2}3 needles\n {2}kinds read: [a-z, ]+\n {2}needle file sha256 [0-9a-f]{64}\nnext: /,
    );
    expect(result.stdout).not.toContain("Real Name");
  });

  test("reads the raw patches of the whole tree from a subdirectory, whatever config narrows a diff or a log: relative paths, a textconv filter, a binary size threshold, a -diff attribute", () => {
    const { repo } = scratch();
    for (const env of patchNarrowing(repo)) {
      const result = run(
        ["--range", "main...feature", "--needles", needleFile(repo)],
        join(repo, "data"),
        env,
      );
      expect({ env, code: result.code }).toEqual({ env, code: EXIT_HITS });
      expect(result.stdout).toContain("+contact: ExampleCorp");
    }
  });

  test("--fixture takes the old figures from the merge base, not the base's tip, and reads the new file at the head whole", () => {
    const { repo } = scratch();
    const result = run(
      ["--range", "main...feature", "--needles", needleFile(repo), "--fixture", "fixture.json"],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    const out = lines(result.stdout);
    expect(out).toContain(`fixture fixture.json:3: ${FIGURE_12345}:   "count": 12345,`);
    expect(out.some((line) => line.includes('"extra": 77777'))).toBe(false);
    expect(closingBlock(result.stdout)).toMatch(
      /\n {2}\d+ lines from 7 sources: 3 commits, 3 diffs, 1 fixture\n {2}6 needles, 3 from 1 old fixture\n/,
    );
  });

  test("a --fixture that is a directory, a symlink, or absent is a stop: exit 3, nothing of it is grepped", () => {
    const { repo } = scratch();
    for (const [path, why] of [
      ["data", "mode 040000 entry"],
      ["link.json", "mode 120000 entry"],
      ["data/absent.json", "no data/absent.json"],
    ]) {
      const result = run(
        ["--range", "main...feature", "--needles", needleFile(repo), "--fixture", path ?? ""],
        repo,
      );
      expect(result.code).toBe(EXIT_BROKEN);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(why ?? "");
    }
  });

  test("a commit message is read as UTF-8 whatever the user's log output encoding", () => {
    const { repo, shas } = scratch();
    const needles = needleFile(repo, [ZOE]);
    const result = run(
      ["--range", "main...feature", "--needles", needles],
      repo,
      gitConfig(["i18n.logOutputEncoding", "ISO-8859-1"]),
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `commit ${shas.replaced}:1: ${tag("name", ZOE)}: replace the fixture for ${ZOE}`,
      "refused: 1 hit",
      "  9 lines from 6 sources: 3 commits, 3 diffs",
      "  1 needle",
      KIND_LINE,
      shaLine(needles),
      NEXT,
    ]);
  });

  test("a root commit's patch is read whole whatever log.showRoot says", () => {
    const { repo } = scratch();
    git(repo, "checkout", "-q", "--orphan", "orphan");
    git(repo, "rm", "-q", "-rf", ".");
    writeFileSync(join(repo, "b.txt"), "contact: ExampleCorp\n");
    git(repo, "add", "b.txt");
    git(repo, "commit", "-q", "-m", "a root of its own");
    const result = run(
      ["--range", "main...orphan", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
      gitConfig(["log.showRoot", "false"]),
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(result.stdout).toContain("+contact: ExampleCorp");
  });

  test("a shallow repository is a stop: exit 3, since its log ends at the cut with a clean exit", () => {
    const { repo } = scratch();
    const shallow = temp.dir("pii-grep-shallow-");
    git(shallow, "clone", "-q", "--depth", "1", "--no-single-branch", `file://${repo}`, "clone");
    const result = run(
      ["--range", "origin/main...origin/feature", "--needles", needleFile(repo)],
      join(shallow, "clone"),
    );
    expect(result.code).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("the repository is shallow");
  });

  test("a ref that does not resolve is a stop: exit 3", () => {
    const { repo } = scratch();
    const result = run(["--range", "main...nope", "--needles", needleFile(repo)], repo);
    expect(result.code).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("nope^{commit}");
  });

  test("a range endpoint that names two refs is a stop, never git's own pick: a local branch named origin/main beside the remote-tracking ref, while the full name reads", () => {
    const { repo, shas } = scratch();
    git(repo, "update-ref", "refs/remotes/origin/main", "main~1");
    git(repo, "branch", "origin/main", "feature");
    const ambiguous = run(
      ["--range", "origin/main...feature", "--needles", needleFile(repo)],
      repo,
    );
    expect(ambiguous.code).toBe(EXIT_BROKEN);
    expect(ambiguous.stdout).toBe("");
    expect(ambiguous.stderr).toContain("origin/main is ambiguous");
    const full = run(
      ["--range", "refs/remotes/origin/main...feature", "--needles", needleFile(repo)],
      repo,
    );
    expect(full.code).toBe(EXIT_HITS);
    expect(lines(full.stdout).some((line) => line.startsWith(`diff ${shas.added}:`))).toBe(true);
  });

  test("a local merge commit is read against its first parent: the side's content shows under the merge's own diff, and a line typed in while resolving a conflict is the merge's own", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "topic.txt"), "clean\n");
    git(repo, "add", "topic.txt");
    git(repo, "commit", "-q", "-m", "a topic");
    const base = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "checkout", "-q", "-b", "side");
    writeFileSync(join(repo, "topic.txt"), "clean\ncontact: ExampleCorp\n");
    git(repo, "commit", "-q", "-am", "the side adds a contact");
    const side = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "checkout", "-q", "main");
    git(repo, "merge", "-q", "--no-ff", "-m", "merge the side", "side");
    const merge = git(repo, "rev-parse", "HEAD").trim();
    const taken = run(
      ["--range", `${base}...HEAD`, "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(taken.code).toBe(EXIT_HITS);
    for (const sha of [side, merge])
      expect(
        lines(taken.stdout).some((line) =>
          new RegExp(`^diff ${sha}:\\d+: ${CORP}: \\+contact: ExampleCorp$`).test(line),
        ),
      ).toBe(true);

    git(repo, "checkout", "-q", "-b", "side-two");
    writeFileSync(join(repo, "topic.txt"), "clean\ncontact: ExampleCorp\nside two\n");
    git(repo, "commit", "-q", "-am", "side two");
    git(repo, "checkout", "-q", "main");
    writeFileSync(join(repo, "topic.txt"), "clean\ncontact: ExampleCorp\nmain two\n");
    git(repo, "commit", "-q", "-am", "main two");
    const first = git(repo, "rev-parse", "HEAD").trim();
    expect(() => git(repo, "merge", "side-two")).toThrow();
    writeFileSync(
      join(repo, "topic.txt"),
      "clean\ncontact: ExampleCorp\nresolved for ExampleCorp\n",
    );
    git(repo, "add", "topic.txt");
    git(repo, "commit", "-q", "-m", "merge side two, resolved");
    const resolved = git(repo, "rev-parse", "HEAD").trim();
    const conflict = run(
      ["--range", `${first}...HEAD`, "--needles", needleFile(repo, ["resolved for"])],
      repo,
    );
    expect(conflict.code).toBe(EXIT_HITS);
    expect(
      lines(conflict.stdout).some((line) =>
        new RegExp(
          `^diff ${resolved}:\\d+: ${tag("name", "resolved for")}: \\+resolved for ExampleCorp$`,
        ).test(line),
      ),
    ).toBe(true);
  });

  test("a graft is a local rewrite the reading ignores: a .git/info/grafts line that hides the commit adding the needle leaves --range reading it", () => {
    const { repo, shas } = scratch();
    const main = git(repo, "rev-parse", "main").trim();
    writeFileSync(join(repo, ".git", "info", "grafts"), `${shas.dropped} ${main}\n`);
    const result = run(
      ["--range", "main...feature", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout).some((line) => line.startsWith(`diff ${shas.added}:`))).toBe(true);
  });

  test("a replacement ref is a local rewrite the reading ignores: the commit the branch publishes is the one read", () => {
    const { repo } = scratch();
    git(repo, "checkout", "-q", "-b", "published", "main");
    writeFileSync(join(repo, "contact.txt"), "contact: ExampleCorp\n");
    git(repo, "add", "contact.txt");
    git(repo, "commit", "-q", "-m", "a contact");
    const published = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "checkout", "-q", "-b", "clean", "main");
    writeFileSync(join(repo, "contact.txt"), "clean\n");
    git(repo, "add", "contact.txt");
    git(repo, "commit", "-q", "-m", "a clean one");
    git(repo, "replace", published, git(repo, "rev-parse", "HEAD").trim());
    const result = run(
      ["--range", "main...published", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(
      lines(result.stdout).some(
        (line) => line.startsWith(`diff ${published}:`) && line.endsWith(": +contact: ExampleCorp"),
      ),
    ).toBe(true);
  });

  test("two commits publish one binary path: the closing block names each revision as <sha>:<path>, so a clean replacement hides no earlier one, and the earlier one's UTF-16 needle is still met", () => {
    const { repo } = scratch();
    const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a]);
    writeFileSync(
      join(repo, "logo.png"),
      Buffer.concat([header, Buffer.from("ExampleCorp", "utf16le")]),
    );
    git(repo, "add", "logo.png");
    git(repo, "commit", "-q", "-m", "a logo with a name");
    const named = git(repo, "rev-parse", "HEAD").trim();
    writeFileSync(join(repo, "logo.png"), BINARY);
    git(repo, "commit", "-q", "-am", "a clean logo");
    const clean = git(repo, "rev-parse", "HEAD").trim();
    const result = run(
      ["--range", "HEAD~2...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `diff ${named}:0: ${CORP_LE}: logo.png, a binary file not read as text`,
    );
    expect(closingBlock(result.stdout)).toContain(
      `\n  binary file not read: ${named}:logo.png\n  binary file not read: ${clean}:logo.png\n`,
    );
  });
});

describe("--staged", () => {
  test("reads the index's added lines, not the working tree's, under any narrowing config, plus --message and the --fixture copies at HEAD and in the index", () => {
    const { repo } = scratch();
    git(repo, "checkout", "-q", "-b", "patch", "main~1");
    writeFileSync(join(repo, "notes.md"), "clean\nReal Name\nmail real.name@example.net\n");
    writeFileSync(join(repo, "fixture.json"), NEW_FIXTURE);
    git(repo, "add", "notes.md", "fixture.json");
    writeFileSync(
      join(repo, "notes.md"),
      "clean\nReal Name\nmail real.name@example.net\nExampleCorp, unstaged\n",
    );
    const message = join(repo, "message.txt");
    writeFileSync(message, "fix: the ExampleCorp login\n\nA body.\n");
    const needles = needleFile(repo, [["email", "real.name@example.net"], "ExampleCorp"]);

    const index = run(["--staged", "--needles", needles], repo);
    expect(index.code).toBe(EXIT_HITS);
    const out = lines(index.stdout);
    expect(out).toHaveLength(7);
    expect(out[0]).toMatch(new RegExp(`^index:\\d+: ${EMAIL}: \\+mail real\\.name@example\\.net$`));
    expect(closingBlock(index.stdout)).toMatch(
      /^refused: 1 hit\n {2}\d+ lines from 1 source: 1 index\n {2}2 needles\n {2}kinds read: [a-z, ]+\n {2}needle file sha256 [0-9a-f]{64}\nnext: /,
    );

    for (const env of patchNarrowing(repo)) {
      expect(
        lines(run(["--staged", "--needles", needles], join(repo, "data"), env).stdout),
      ).toEqual(out);
    }

    const withMessage = run(["--staged", "--needles", needles, "--message", message], repo);
    expect(withMessage.code).toBe(EXIT_HITS);
    expect(lines(withMessage.stdout)).toContain(`message:1: ${CORP}: fix: the ExampleCorp login`);
    expect(closingBlock(withMessage.stdout)).toMatch(
      /\n {2}\d+ lines from 2 sources: 1 index, 1 message\n {2}2 needles\n/,
    );

    const withFixture = run(
      ["--staged", "--needles", needles, "--fixture", "fixture.json"],
      join(repo, "data"),
    );
    expect(withFixture.code).toBe(EXIT_HITS);
    expect(lines(withFixture.stdout)).toContain(
      `fixture fixture.json:3: ${FIGURE_12345}:   "count": 12345,`,
    );
    expect(lines(withFixture.stdout)).toContain(
      `fixture fixture.json:4: ${tag("figure", "2026")}:   "year": 2026`,
    );
    expect(closingBlock(withFixture.stdout)).toContain("\n  5 needles, 3 from 1 old fixture\n");

    const symlink = run(["--staged", "--needles", needles, "--fixture", "link.json"], repo);
    expect(symlink.code).toBe(EXIT_BROKEN);
    expect(symlink.stderr).toContain(
      "link.json at HEAD is a mode 120000 entry, not a regular file",
    );
  });

  test("a path publishes too: a rename's destination with git's quoting undone, and the name of a new file even when it is empty", () => {
    const { repo } = scratch();
    git(repo, "mv", "data/keep.txt", `data/${ZOE}.txt`);
    writeFileSync(join(repo, "real.name@example.net.txt"), "");
    git(repo, "add", "real.name@example.net.txt");
    const needles = needleFile(repo, [["email", "real.name@example.net"], ZOE]);
    const result = run(["--staged", "--needles", needles], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `index:4: ${tag("name", ZOE)}: rename to data/${ZOE}.txt`,
      `index:5: ${EMAIL}: new file real.name@example.net.txt`,
      "refused: 2 hits",
      "  2 lines from 1 source: 1 index",
      "  2 needles",
      KIND_LINE,
      shaLine(needles),
      NEXT,
    ]);
  });

  test("git's header shapes: a hunk line that looks like a file header is content, a quoted path keeps its literal characters, configured prefixes do not move a created file's name", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "notes.md"), 'clean\n++ "team" ExampleCorp\n');
    git(repo, "add", "notes.md");
    const hunk = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(hunk.code).toBe(EXIT_HITS);
    expect(
      lines(hunk.stdout).some((line) =>
        new RegExp(`^index:\\d+: ${CORP}: \\+\\+\\+ "team" ExampleCorp$`).test(line),
      ),
    ).toBe(true);

    git(repo, "mv", "data/keep.txt", 'data/\u4e2d"report.txt');
    const quoted = run(
      ["--staged", "--needles", needleFile(repo, ["\u4e2d"])],
      repo,
      gitConfig(["core.quotePath", "false"]),
    );
    expect(quoted.code).toBe(EXIT_HITS);
    expect(
      lines(quoted.stdout).some((line) =>
        new RegExp(
          `^index:\\d+: ${tag("name", "\u4e2d")}: rename to data/\u4e2d"report\\.txt$`,
        ).test(line),
      ),
    ).toBe(true);

    writeFileSync(join(repo, "memo-ExampleCorp"), "");
    git(repo, "add", "memo-ExampleCorp");
    for (const env of [
      gitConfig(["diff.srcPrefix", "original/"], ["diff.dstPrefix", "b/"]),
      gitConfig(["diff.noPrefix", "true"]),
      gitConfig(["diff.mnemonicPrefix", "true"]),
    ]) {
      const created = run(
        ["--staged", "--needles", needleFile(repo, ["memo-ExampleCorp"])],
        repo,
        env,
      );
      expect({ env, code: created.code }).toEqual({ env, code: EXIT_HITS });
      expect(created.stdout).toContain("new file memo-ExampleCorp");
    }
  });

  test("a --fixture path is taken literally: glob characters name that file alone, a leading colon is no pathspec magic, a tab is part of the name and quoted as git quotes it", () => {
    const { repo } = scratch();
    const odd = ["tests/[A].json", ":colon.json", "tab\tname.json"];
    mkdirSync(join(repo, "tests"));
    writeFileSync(join(repo, "tests", "A.json"), "{}\n");
    for (const path of odd) writeFileSync(join(repo, path), OLD_FIXTURE);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "odd fixtures");
    for (const path of odd) writeFileSync(join(repo, path), NEW_FIXTURE);
    git(repo, "add", "-A");
    const result = run(
      [
        "--staged",
        "--needles",
        needleFile(repo, ["ExampleCorp"]),
        ...odd.flatMap((path) => ["--fixture", path]),
      ],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    for (const path of odd)
      expect(lines(result.stdout)).toContain(
        `fixture ${path === "tab\tname.json" ? '"tab\\tname.json"' : path}:3: ${FIGURE_12345}:   "count": 12345,`,
      );
    expect(closingBlock(result.stdout)).toContain("\n  4 needles, 3 from 3 old fixtures\n");
  });

  test("a repository root ending in a space is used as git prints it, so --fixture reads HEAD and the index of that checkout", () => {
    const repo = join(temp.dir("pii-grep-root-"), "example ");
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    writeFileSync(join(repo, "fixture.json"), OLD_FIXTURE);
    git(repo, "add", "fixture.json");
    git(repo, "commit", "-q", "-m", "fixture");
    writeFileSync(join(repo, "fixture.json"), NEW_FIXTURE);
    git(repo, "add", "fixture.json");
    const result = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"]), "--fixture", "fixture.json"],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `fixture fixture.json:3: ${FIGURE_12345}:   "count": 12345,`,
    );
  });

  test("a submodule entry's path publishes under any submodule config, where diff.ignoreSubmodules=all or diff.submodule=log would show no header", () => {
    const { repo } = scratch();
    const sha = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${sha},vendor/ExampleCorp`);
    for (const env of [
      gitConfig(["diff.ignoreSubmodules", "all"]),
      gitConfig(["diff.submodule", "log"]),
      gitConfig(["diff.submodule", "diff"]),
    ]) {
      const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo, env);
      expect({ env, code: result.code }).toEqual({ env, code: EXIT_HITS });
      expect(result.stdout).toContain("new file vendor/ExampleCorp");
    }
  });

  test("a newline inside a quoted path splits the published line under one number, so every piece carries its label", () => {
    const { repo } = scratch();
    const name = "one\nExampleCorp.txt";
    writeFileSync(join(repo, name), "");
    git(repo, "add", "--", name);
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(`index:1: ${CORP}: ExampleCorp.txt`);
    for (const line of lines(result.stdout))
      expect(line).toMatch(/^(index:[0-9]+: |refused: | {2}|next: )/);
  });

  test("UTF-16 with a BOM is a stop naming the file; BOM-less UTF-16 of every shape (ASCII or beyond, CJK, marks, a pair on the probe's edge, controls, a NUL code unit, tab and CRLF) is counted as binary, its needle met whole", () => {
    const { repo } = scratch();
    const text = `contact: ${ZOE} at ExampleCorp\n`;
    const shapes: [string, Buffer][] = [
      ["bom-le.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])],
      [
        "bom-be.txt",
        Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]),
      ],
      ["ascii.txt", Buffer.from("contact: ExampleCorp\n", "utf16le")],
      ["beyond.txt", Buffer.from(text, "utf16le")],
      [
        "cjk.txt",
        Buffer.concat([Buffer.from('"o'.repeat(240)), Buffer.from("ExampleCorp\n", "utf16le")]),
      ],
      [
        "marks.txt",
        Buffer.concat([
          Buffer.from(Array.from({ length: 8 }, () => [0x65, 0, 1, 3]).flat()),
          Buffer.from(" ExampleCorp\n", "utf16le"),
        ]),
      ],
      [
        "pair.txt",
        Buffer.concat([
          Buffer.from("A".repeat(3999), "utf16le"),
          Buffer.from([0x3d, 0xd8, 0x00, 0xde]),
          Buffer.from("ExampleCorp\n", "utf16le"),
        ]),
      ],
      ["feed-le.txt", Buffer.from("\u4ed8\u9332\u000cExampleCorp\n", "utf16le")],
      ["feed-be.txt", Buffer.from("\u4ed8\u9332\u000cExampleCorp\n", "utf16le").swap16()],
      ["tab.txt", Buffer.from("contact:\tExampleCorp", "utf16le")],
      ["tab-crlf.txt", Buffer.from("contact:\tExampleCorp\r\n", "utf16le")],
      ["plain-be.txt", Buffer.from("contact: ExampleCorp\n", "utf16le").swap16()],
      ["esc-le.txt", Buffer.from("\u00d8 \u001b[31mExampleCorp\u001b[0m\n", "utf16le")],
      ["esc-be.txt", Buffer.from("\u00d8 \u001b[31mExampleCorp\u001b[0m\n", "utf16le").swap16()],
      ["oslash-feed-le.txt", Buffer.from("\u00d8\u000cExampleCorp\n", "utf16le")],
      ["oslash-feed-be.txt", Buffer.from("\u00d8\u000cExampleCorp\n", "utf16le").swap16()],
      ["nul-unit-le.txt", Buffer.from("hello\u0000ExampleCorp\n", "utf16le")],
      ["nul-unit-be.txt", Buffer.from("hello\u0000ExampleCorp\n", "utf16le").swap16()],
      ["nel-le.txt", Buffer.from("\u00d8\u0085ExampleCorp\n", "utf16le")],
      ["nel-be.txt", Buffer.from("\u00d8\u0085ExampleCorp\n", "utf16le").swap16()],
      ["title-le.txt", Buffer.from("\u00d8\u001b]0;title\u0007ExampleCorp\n", "utf16le")],
      ["title-be.txt", Buffer.from("\u00d8\u001b]0;title\u0007ExampleCorp\n", "utf16le").swap16()],
      ["records.bin", Buffer.from("ABC\u0000DEF\u0000", "latin1")],
    ];
    for (const [name, bytes] of shapes) {
      writeFileSync(join(repo, name), bytes);
      git(repo, "add", name);
      const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
      if (name.startsWith("bom-")) {
        expect({ name, code: result.code }).toEqual({ name, code: EXIT_BROKEN });
        expect(result.stderr).toContain(`index: ${name} is UTF-16 text`);
      } else if (name === "records.bin") {
        expect({ name, code: result.code }).toEqual({ name, code: EXIT_CLEAN });
        expect(closingBlock(result.stdout)).toContain("\n  binary file not read: records.bin\n");
      } else {
        const order = name.endsWith("-be.txt") ? "BE" : "LE";
        expect({ name, code: result.code }).toEqual({ name, code: EXIT_HITS });
        expect(lines(result.stdout)).toContain(
          `index:0: ${utf16("name", "ExampleCorp", order)}: ${name}, a binary file not read as text`,
        );
        expect(closingBlock(result.stdout)).toContain("\n  binary file not read: ");
      }
      git(repo, "rm", "-q", "--cached", name);
    }
  });

  test("a binary file is counted, never read as UTF-8 text, in the index and in a commit: its bytes are no text, its name still publishes, the exit is the hits', and its deletion counts nothing", () => {
    const { repo } = scratch();
    const png = BINARY;
    writeFileSync(join(repo, "ExampleCorp.png"), png);
    writeFileSync(join(repo, "contact.txt"), "contact: ExampleCorp\n");
    git(repo, "add", "ExampleCorp.png", "contact.txt");
    const needles = needleFile(repo, ["ExampleCorp"]);
    const staged = run(["--staged", "--needles", needles], repo);
    expect(staged.code).toBe(EXIT_HITS);
    expect(lines(staged.stdout)).toContain(`index:1: ${CORP}: new file ExampleCorp.png`);
    expect(lines(staged.stdout).some((line) => CONTACT.test(line))).toBe(true);
    expect(closingBlock(staged.stdout)).toContain(
      `\n  1 needle\n${KIND_LINE}\n${shaLine(needles)}\n  binary file not read: ExampleCorp.png\n`,
    );

    git(repo, "commit", "-q", "-m", "an image and a contact");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(closingBlock(range.stdout)).toMatch(
      /\n {2}binary file not read: [0-9a-f]{40}:ExampleCorp\.png\n/,
    );

    git(repo, "rm", "-q", "ExampleCorp.png");
    const two = needleFile(repo, ["ExampleCorp", "dev"]);
    const dropped = run(["--staged", "--needles", two], repo);
    expect(dropped.code).toBe(EXIT_CLEAN);
    expect(dropped.stdout).toBe(
      `ok: no hits\n  0 lines from 1 source: 1 index\n  2 needles\n${KIND_LINE}\n${shaLine(two)}\n`,
    );
  });

  test("the removed side is never read: a binary file replaced by text publishes the text with a hit, and Latin-1 text replaced by clean UTF-8 is clean, in the index and in a commit", () => {
    const { repo } = scratch();
    const png = BINARY;
    writeFileSync(join(repo, "data.bin"), png);
    writeFileSync(join(repo, "legacy.txt"), Buffer.from(`contact: ${ZOE}\n`, "latin1"));
    git(repo, "add", "data.bin", "legacy.txt");
    git(repo, "commit", "-q", "-m", "a binary and a Latin-1 page");
    writeFileSync(join(repo, "legacy.txt"), "clean\n");
    git(repo, "add", "legacy.txt");
    const redacted = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(redacted.code).toBe(EXIT_CLEAN);
    expect(redacted.stdout).not.toContain("not read");

    writeFileSync(join(repo, "data.bin"), "contact: ExampleCorp\n");
    git(repo, "add", "data.bin");
    const staged = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(staged.code).toBe(EXIT_HITS);
    expect(lines(staged.stdout).some((line) => CONTACT.test(line))).toBe(true);
    expect(staged.stdout).not.toContain("not read");

    git(repo, "commit", "-q", "-m", "now text");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(range.stdout).not.toContain("not read");
  });

  test("the needle file and the old fixture go through the one decoder: UTF-16 without a BOM, NUL-interleaved as UTF-8, is exit 3 naming the input, never needles or figures that match nothing", () => {
    const { repo } = scratch();
    const needles = join(repo, "utf16-needles.txt");
    writeFileSync(needles, Buffer.from("ExampleCorp\n", "utf16le"));
    const needle = run(["--staged", "--needles", needles], repo);
    expect(needle.code).toBe(EXIT_BROKEN);
    expect(needle.stdout).toBe("");
    expect(needle.stderr).toContain(`--needles ${needles} holds a NUL byte`);

    writeFileSync(join(repo, "fixture.json"), Buffer.from('{\n  "count": 12345\n}\n', "utf16le"));
    git(repo, "add", "fixture.json");
    git(repo, "commit", "-q", "-m", "a UTF-16 fixture");
    writeFileSync(join(repo, "fixture.json"), '{\n  "count": 12345\n}\n');
    git(repo, "add", "fixture.json");
    const fixture = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"]), "--fixture", "fixture.json"],
      repo,
    );
    expect(fixture.code).toBe(EXIT_BROKEN);
    expect(fixture.stdout).toBe("");
    expect(fixture.stderr).toContain("--fixture fixture.json at HEAD holds a NUL byte");
    // Under --range the old file sits at a commit: the fact names it at seven hex digits.
    git(repo, "commit", "-q", "-m", "the replacement");
    const ranged = run(
      [
        "--range",
        "HEAD~1...HEAD",
        "--needles",
        needleFile(repo, ["ExampleCorp"]),
        "--fixture",
        "fixture.json",
      ],
      repo,
    );
    expect(ranged.code).toBe(EXIT_BROKEN);
    expect(ranged.stderr).toMatch(
      /^broken: --fixture fixture\.json at [0-9a-f]{7} holds a NUL byte/,
    );
    expect(ranged.stderr).not.toMatch(/[0-9a-f]{40}/);
  });

  test("a binary file named with a newline is counted under the path quoted as git quotes it, so its closing line stays one line", () => {
    const { repo } = scratch();
    const name = "one\nlogo.png";
    writeFileSync(join(repo, name), BINARY);
    git(repo, "add", "--", name);
    const needles = needleFile(repo, ["ExampleCorp"]);
    const result = run(["--staged", "--needles", needles], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(lines(result.stdout)).toEqual([
      "ok: no hits",
      "  4 lines from 1 source: 1 index",
      "  1 needle",
      KIND_LINE,
      shaLine(needles),
      '  binary file not read: "one\\nlogo.png"',
    ]);
  });

  test("a path with a space loses the tab git appends to its header line, in a hit and in the count", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "my logo.png"), BINARY);
    writeFileSync(join(repo, "my notes.txt"), "clean\n");
    git(repo, "add", "my logo.png", "my notes.txt");
    const result = run(["--staged", "--needles", needleFile(repo, ["my notes"])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(
      lines(result.stdout).some((line) =>
        new RegExp(`^index:[0-9]+: ${tag("name", "my notes")}: \\+\\+\\+ b/my notes\\.txt$`).test(
          line,
        ),
      ),
    ).toBe(true);
    expect(closingBlock(result.stdout)).toContain("\n  binary file not read: my logo.png\n");
  });

  test("an unmerged path in the index is a stop naming it, whatever sorts before it in the diff: git shows no hunk of it, so nothing of it was read", () => {
    const { repo } = scratch();
    git(repo, "checkout", "-q", "-b", "left", "main~1");
    writeFileSync(join(repo, "notes.md"), "left\n");
    git(repo, "commit", "-q", "-am", "left");
    git(repo, "checkout", "-q", "-b", "right", "main~1");
    writeFileSync(join(repo, "notes.md"), "right\n");
    git(repo, "commit", "-q", "-am", "right");
    expect(() => git(repo, "merge", "left")).toThrow();
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("the index is unmerged, so nothing of it was read\n  notes.md");

    writeFileSync(join(repo, "aaa.txt"), "ok\n");
    git(repo, "add", "aaa.txt");
    const sorted = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(sorted.code).toBe(EXIT_BROKEN);
    expect(sorted.stdout).toBe("");
    expect(sorted.stderr).toContain("notes.md");
  });

  test("a binary file's lines are never read as UTF-8 text: an added line inside it, clean text or not, is skipped, and the file is counted in the index and at each commit that published it", () => {
    const { repo } = scratch();
    const body = Buffer.from(Array.from({ length: 40 }, (_, i) => `line ${i}\n`).join(""));
    writeFileSync(join(repo, "mixed.bin"), Buffer.concat([BINARY, body, Buffer.from("tail\n")]));
    git(repo, "add", "mixed.bin");
    git(repo, "commit", "-q", "-m", "mixed");
    const contact = Buffer.from("contact: ExampleCorp\n");
    writeFileSync(join(repo, "mixed.bin"), Buffer.concat([BINARY, body, contact]));
    git(repo, "add", "mixed.bin");
    const needles = needleFile(repo, ["ExampleCorp"]);
    const staged = run(["--staged", "--needles", needles], repo);
    expect(staged.code).toBe(EXIT_CLEAN);
    expect(lines(staged.stdout)).toEqual([
      "ok: no hits",
      "  1 line from 1 source: 1 index",
      "  1 needle",
      KIND_LINE,
      shaLine(needles),
      "  binary file not read: mixed.bin",
    ]);

    git(repo, "commit", "-q", "-m", "a contact inside a binary");
    const first = git(repo, "rev-parse", "HEAD~1").trim();
    const second = git(repo, "rev-parse", "HEAD").trim();
    const one = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(one.code).toBe(EXIT_CLEAN);
    expect(closingBlock(one.stdout)).toContain(`\n  binary file not read: ${second}:mixed.bin\n`);
    const two = run(
      ["--range", "HEAD~2...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(two.code).toBe(EXIT_CLEAN);
    expect(closingBlock(two.stdout)).toContain(
      `\n  binary file not read: ${first}:mixed.bin\n  binary file not read: ${second}:mixed.bin\n`,
    );
  });

  test("a removed file's name is never decoded: deleting a file whose name is not UTF-8 publishes nothing and stops nothing, under core.quotePath=false too", () => {
    const { repo } = scratch();
    const name = Buffer.concat([
      Buffer.from(`${repo}/Zo`),
      Buffer.from([0xeb]),
      Buffer.from(".txt"),
    ]);
    writeFileSync(name, "gone\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "a Latin-1 name");
    git(repo, "rm", "-q", "-r", "--cached", ".");
    for (const env of [{}, gitConfig(["core.quotePath", "false"])]) {
      const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo, env);
      expect({ env, code: result.code }).toEqual({ env, code: EXIT_CLEAN });
      expect(result.stdout).not.toContain("not read");
    }
  });

  test("a fixture path with a newline is quoted as git quotes it, in the hit's label and in the closing block, so every line stays one line", () => {
    const { repo } = scratch();
    const name = "f\nx.json";
    writeFileSync(join(repo, name), "{}\n");
    git(repo, "add", "--", name);
    git(repo, "commit", "-q", "-m", "a figureless fixture");
    writeFileSync(join(repo, name), "contact: ExampleCorp\n");
    git(repo, "add", "--", name);
    const result = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"]), "--fixture", name],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(`fixture "f\\nx.json":1: ${CORP}: contact: ExampleCorp`);
    expect(closingBlock(result.stdout)).toContain('\n  no figure in "f\\nx.json"\n');
    for (const line of lines(result.stdout))
      expect(line).toMatch(/^(index:[0-9]+: |fixture "f\\nx\.json":|refused: | {2}|next: )/);
  });

  test("a copied file publishes its content whatever diff.renames says: under copies, git would show a copy header and no hunk", () => {
    const { repo } = scratch();
    const original = "line 1\nline 2\ncontact: ExampleCorp\nline 4\nline 5\n";
    writeFileSync(join(repo, "orig.txt"), original);
    git(repo, "add", "orig.txt");
    git(repo, "commit", "-q", "-m", "original");
    writeFileSync(join(repo, "orig.txt"), "line 1\nline 2\nline 4\nline 5\n");
    writeFileSync(join(repo, "copy.txt"), original);
    git(repo, "add", "orig.txt", "copy.txt");
    const result = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
      gitConfig(["diff.renames", "copies"]),
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout).some((line) => CONTACT.test(line))).toBe(true);
  });

  test("a binary of ASCII and NUL padding, a tar header say, is counted, not a stop: a NUL among its first bytes is git's own rule", () => {
    const { repo } = scratch();
    const tar = Buffer.concat([
      Buffer.from("SKILL.md"),
      Buffer.alloc(92),
      Buffer.from("0000644"),
      Buffer.alloc(405),
    ]);
    writeFileSync(join(repo, "archive.tar"), tar);
    git(repo, "add", "archive.tar");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(closingBlock(result.stdout)).toContain("\n  binary file not read: archive.tar\n");
  });

  test("BOM-less UTF-16 whose bytes read as UTF-8 passes as text, so the needle is met in the whole-file UTF-16 reading, naming the file and the form; the same text in UTF-8 hits by its own text; the other byte order is a stop", () => {
    const { repo } = scratch();
    const needle = "\u80cc\u666f";
    writeFileSync(join(repo, "le.txt"), Buffer.from(needle, "utf16le"));
    git(repo, "add", "le.txt");
    const le = run(["--staged", "--needles", needleFile(repo, [needle])], repo);
    expect(le.code).toBe(EXIT_HITS);
    expect(lines(le.stdout)).toContain(
      `index:0: ${utf16("name", needle, "LE")}: le.txt read whole as UTF-16`,
    );
    git(repo, "rm", "-q", "--cached", "le.txt");

    writeFileSync(join(repo, "utf8.txt"), `${needle}\n`);
    git(repo, "add", "utf8.txt");
    const utf8 = run(["--staged", "--needles", needleFile(repo, [needle])], repo);
    expect(utf8.code).toBe(EXIT_HITS);
    expect(
      lines(utf8.stdout).some(
        (line) => line === `index:${line.split(":")[1]}: ${tag("name", needle)}: +${needle}`,
      ),
    ).toBe(true);
    git(repo, "rm", "-q", "--cached", "utf8.txt");

    writeFileSync(join(repo, "be.txt"), Buffer.from(needle, "utf16le").swap16());
    git(repo, "add", "be.txt");
    const be = run(["--staged", "--needles", needleFile(repo, [needle])], repo);
    expect(be.code).toBe(EXIT_BROKEN);
    expect(be.stderr).toContain("index: be.txt is text in an encoding that is not UTF-8");
  });

  test("a real PNG and a real tar holding the needle in ASCII are counted, never read as UTF-8 text (the UTF-16 reading finds nothing in them): the chain this replaces grepped no binary file", () => {
    const { repo } = scratch();
    // A 1x1 grayscale PNG: the signature, IHDR, and one IDAT pixel, then a tEXt chunk holding the needle, then IEND, each chunk with its CRC.
    const image =
      "89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b550000000a49444154785e6360000000020001de9e8fbf";
    const text = "0000001c74455874436f6d6d656e7400636f6e746163743a204578616d706c65436f7270d39a9e01";
    const end = "0000000049454e44ae426082";
    writeFileSync(join(repo, "logo.png"), Buffer.from(image + text + end, "hex"));
    const inside = temp.dir("pii-grep-tar-");
    writeFileSync(join(inside, "contacts.txt"), "contact: ExampleCorp\n");
    const tar = Bun.spawnSync([
      "tar",
      "cf",
      join(repo, "bundle.tar"),
      "-C",
      inside,
      "contacts.txt",
    ]);
    expect(tar.exitCode).toBe(0);
    git(repo, "add", "logo.png", "bundle.tar");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(closingBlock(result.stdout)).toContain(
      "\n  binary file not read: bundle.tar\n  binary file not read: logo.png\n",
    );
  });

  test("a mode-only change publishes nothing, as the chain this replaces skipped it (recorded, not built)", () => {
    const { repo } = scratch();
    git(repo, "update-index", "--chmod=+x", "notes.md");
    const needles = needleFile(repo, ["notes"]);
    const result = run(["--staged", "--needles", needles], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(result.stdout).toBe(
      `ok: no hits\n  0 lines from 1 source: 1 index\n  1 needle\n${KIND_LINE}\n${shaLine(needles)}\n`,
    );
  });

  test("a needle whose UTF-16 bytes hold a line feed or a carriage return is met all the same: the file is read whole, not line by line", () => {
    const { repo } = scratch();
    for (const [name, needle] of [
      ["feed.txt", "\u80cc\u4e0a"],
      ["return.txt", "\u80cc\u4e0d"],
    ] as const) {
      writeFileSync(join(repo, name), Buffer.from(needle, "utf16le"));
      git(repo, "add", name);
      const result = run(["--staged", "--needles", needleFile(repo, [needle])], repo);
      expect({ name, code: result.code }).toEqual({ name, code: EXIT_HITS });
      expect(lines(result.stdout)).toContain(
        `index:0: ${utf16("name", needle, "LE")}: ${name} read whole as UTF-16`,
      );
      git(repo, "rm", "-q", "--cached", name);
    }
  });

  test("the UTF-16 reading folds case as the text reading does: a needle in lowercase Cyrillic meets its uppercase in BOM-less UTF-16LE that reads as UTF-8", () => {
    const { repo } = scratch();
    writeFileSync(
      join(repo, "mixed.txt"),
      Buffer.from("\u80cc\u666f\u0418\u0432\u0430\u043d", "utf16le"),
    );
    git(repo, "add", "mixed.txt");
    const result = run(
      ["--staged", "--needles", needleFile(repo, ["\u80cc\u666f\u0438\u0432\u0430\u043d"])],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout).some((line) => / in UTF-16LE bytes: /.test(line))).toBe(true);
  });

  test("a binary file the reading misses as text is still searched as UTF-16: a hit at line 0 naming the file and the form, and the file still counted", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "log.txt"), Buffer.from("\u00d8\u0008ExampleCorp\n", "utf16le"));
    git(repo, "add", "log.txt");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `index:0: ${CORP_LE}: log.txt, a binary file not read as text`,
    );
    expect(closingBlock(result.stdout)).toContain("\n  binary file not read: log.txt\n");
  });

  test("a gzip archive is counted, not a stop: the NULs in its header are git's own rule", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "contact.txt.gz"), gzipSync(Buffer.from("contact: ExampleCorp\n")));
    git(repo, "add", "contact.txt.gz");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(closingBlock(result.stdout)).toContain("\n  binary file not read: contact.txt.gz\n");
  });

  test("a needle whose UTF-16 bytes end in git's final line feed, run from context into an added line, or sit wholly in unchanged context is met: the file is read whole, diff context being no guide", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "be.txt"), Buffer.from([0xcc, 0x80, 0x67, 0x51, 0x4e, 0x0a]));
    git(repo, "add", "be.txt");
    const final = run(["--staged", "--needles", needleFile(repo, ["\u6751\u4e0a"])], repo);
    expect(final.code).toBe(EXIT_HITS);
    expect(lines(final.stdout).some((line) => / in UTF-16BE bytes: /.test(line))).toBe(true);
    git(repo, "rm", "-q", "--cached", "be.txt");

    writeFileSync(join(repo, "le.txt"), Buffer.from([0xcc, 0x80, 0x0a, 0x4f]));
    git(repo, "add", "le.txt");
    git(repo, "commit", "-q", "-m", "almost");
    writeFileSync(join(repo, "le.txt"), Buffer.from([0xcc, 0x80, 0x0a, 0x4e]));
    git(repo, "add", "le.txt");
    const crossing = run(["--staged", "--needles", needleFile(repo, ["\u80cc\u4e0a"])], repo);
    expect(crossing.code).toBe(EXIT_HITS);
    expect(lines(crossing.stdout)).toContain(
      `index:0: ${utf16("name", "\u80cc\u4e0a", "LE")}: le.txt read whole as UTF-16`,
    );
    writeFileSync(join(repo, "le.txt"), Buffer.from([0xcc, 0x80, 0x0a, 0x4e, 0x0a]));
    git(repo, "add", "le.txt");
    git(repo, "commit", "-q", "-m", "the needle, its line terminated");
    writeFileSync(join(repo, "le.txt"), Buffer.from([0xcc, 0x80, 0x0a, 0x4e, 0x0a, 0x78, 0x0a]));
    git(repo, "add", "le.txt");
    const context = run(["--staged", "--needles", needleFile(repo, ["\u80cc\u4e0a"])], repo);
    expect(context.code).toBe(EXIT_HITS);
  });

  test("every piece of a line and every binary file is its own hit: a permitted port on one piece never hides the identifier on the next, and two binaries holding a needle are two hits", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "ports.txt"), "port 8080\rcontact: ExampleCorp\r");
    git(repo, "add", "ports.txt");
    const pieces = run(
      ["--staged", "--needles", needleFile(repo, [["figure", "8080"], "ExampleCorp"])],
      repo,
    );
    expect(pieces.code).toBe(EXIT_HITS);
    expect(lines(pieces.stdout)).toContain(`index:7: ${tag("figure", "8080")}: +port 8080`);
    expect(lines(pieces.stdout)).toContain(`index:7: ${CORP}: contact: ExampleCorp`);
    git(repo, "rm", "-q", "--cached", "ports.txt");

    const hidden = Buffer.from("\u00d8\u0008ExampleCorp\n", "utf16le");
    writeFileSync(join(repo, "one.bin"), hidden);
    writeFileSync(join(repo, "two.bin"), hidden);
    git(repo, "add", "one.bin", "two.bin");
    const binaries = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(binaries.code).toBe(EXIT_HITS);
    for (const name of ["one.bin", "two.bin"])
      expect(lines(binaries.stdout)).toContain(
        `index:0: ${CORP_LE}: ${name}, a binary file not read as text`,
      );
  });

  test("a binary file named with a newline is one hit line when its bytes hold a needle, the path quoted as git quotes it", () => {
    const { repo } = scratch();
    const name = "one\nlogo.bin";
    writeFileSync(join(repo, name), Buffer.from("\u00d8\u0008ExampleCorp\n", "utf16le"));
    git(repo, "add", "--", name);
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `index:0: ${CORP_LE}: "one\\nlogo.bin", a binary file not read as text`,
    );
  });

  test("a one-byte NUL file and two gzip archives, 35 and 38 bytes, are binary by git's own rule, counted", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "zero.bin"), Buffer.from([0]));
    writeFileSync(
      join(repo, "test.txt.gz"),
      Buffer.from("1f8b0808808574670003746573742e74787400cb48cdc9c9e7020020303a3606000000", "hex"),
    );
    writeFileSync(
      join(repo, "a.txt.gz"),
      Buffer.from(
        "1f8b0808808574670203612e74787400cb48cdc9c95728cf2fca49e102002d3b08af0c000000",
        "hex",
      ),
    );
    git(repo, "add", "zero.bin", "test.txt.gz", "a.txt.gz");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(closingBlock(result.stdout)).toContain(
      [
        "",
        "  binary file not read: a.txt.gz",
        "  binary file not read: test.txt.gz",
        "  binary file not read: zero.bin",
        "",
      ].join("\n"),
    );
  });

  test("a changed symlink is an ordinary file of the patch: its target is the published text, scanned without being followed, locally and on the API", () => {
    const { repo } = scratch();
    symlinkSync("ExampleCorp", join(repo, "link"));
    git(repo, "add", "link");
    const local = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(local.code).toBe(EXIT_HITS);
    expect(
      lines(local.stdout).some((line) =>
        new RegExp(`^index:[0-9]+: ${CORP}: \\+ExampleCorp$`).test(line),
      ),
    ).toBe(true);

    const gh = shim();
    const patch = [
      "diff --git a/link b/link",
      "new file mode 120000",
      "index 0000000..d12aaf4",
      "--- /dev/null",
      "+++ b/link",
      "@@ -0,0 +1 @@",
      "+ExampleCorp",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const api = (endpoint: string) => `repos/${REPO}/${endpoint}`;
    gh.route({
      ...prRoutes({ commits: [{ sha: SHA_A, message: "a link\n", patch }] }),
      [api(`git/commits/${SHA_A}`)]: json({ tree: { sha: "root-link" } }),
      [api("git/trees/root-link")]: json({
        tree: [{ path: "link", mode: "120000", type: "blob", sha: "blob-link" }],
      }),
      [`${api("git/blobs/blob-link")} ${RAW}`]: { stdout: "ExampleCorp" },
    });
    const remote = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(remote.code).toBe(EXIT_HITS);
    expect(lines(remote.stdout)).toContain(`diff ${SHA_A}:7: ${CORP}: +ExampleCorp`);
  });

  test("a rename with no hunk still has its post-image read whole, its path being published: a renamed BOM-less UTF-16 file holding the needle is counted and met, in the index and in a commit", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "draft.txt"), Buffer.from("ExampleCorp\n", "utf16le"));
    git(repo, "add", "draft.txt");
    git(repo, "commit", "-q", "-m", "a draft");
    git(repo, "mv", "draft.txt", "public.txt");
    const staged = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(staged.code).toBe(EXIT_HITS);
    expect(lines(staged.stdout)).toContain(
      `index:0: ${CORP_LE}: public.txt, a binary file not read as text`,
    );
    expect(closingBlock(staged.stdout)).toContain("\n  binary file not read: public.txt\n");
    git(repo, "commit", "-q", "-m", "published");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(
      lines(range.stdout).some((line) =>
        new RegExp(
          `^diff [0-9a-f]{40}:0: ${CORP_LE}: public\\.txt, a binary file not read as text$`,
        ).test(line),
      ),
    ).toBe(true);
  });

  test("a byte order mark stays in the bytes read as UTF-16: a message file or an unchanged fixture of ef bb bf 4e meets the needle those four bytes spell in UTF-16LE", () => {
    const { repo } = scratch();
    const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x4e]);
    const needle = "\ubbef\u4ebf";
    const message = join(repo, "message.txt");
    writeFileSync(message, bytes);
    const asMessage = run(
      ["--staged", "--needles", needleFile(repo, [needle]), "--message", message],
      repo,
    );
    expect(asMessage.code).toBe(EXIT_HITS);
    expect(lines(asMessage.stdout)).toContain(
      `message:0: ${utf16("name", needle, "LE")}: read whole as UTF-16`,
    );

    writeFileSync(join(repo, "marked.json"), bytes);
    git(repo, "add", "marked.json");
    git(repo, "commit", "-q", "-m", "a fixture with a byte order mark");
    const asFixture = run(
      ["--staged", "--needles", needleFile(repo, [needle]), "--fixture", "marked.json"],
      repo,
    );
    expect(asFixture.code).toBe(EXIT_HITS);
    expect(lines(asFixture.stdout)).toContain(
      `fixture marked.json:0: ${utf16("name", needle, "LE")}: read whole as UTF-16`,
    );
  });

  test("the UTF-16 reading at the odd alignment, inside a real archive, and across a message: each a hit at line 0", () => {
    const { repo } = scratch();
    writeFileSync(
      join(repo, "odd.bin"),
      Buffer.concat([Buffer.from([0x41]), Buffer.from("ExampleCorp\n", "utf16le")]),
    );
    git(repo, "add", "odd.bin");
    const odd = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(odd.code).toBe(EXIT_HITS);
    expect(lines(odd.stdout)).toContain(
      `index:0: ${CORP_LE}: odd.bin, a binary file not read as text`,
    );
    git(repo, "rm", "-q", "--cached", "odd.bin");

    const inside = temp.dir("pii-grep-tar-utf16-");
    writeFileSync(join(inside, "contacts.txt"), Buffer.from("contact: ExampleCorp\n", "utf16le"));
    expect(
      Bun.spawnSync(["tar", "cf", join(repo, "bundle.tar"), "-C", inside, "contacts.txt"]).exitCode,
    ).toBe(0);
    git(repo, "add", "bundle.tar");
    const archive = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(archive.code).toBe(EXIT_HITS);
    expect(lines(archive.stdout)).toContain(
      `index:0: ${CORP_LE}: bundle.tar, a binary file not read as text`,
    );
    expect(closingBlock(archive.stdout)).toContain("\n  binary file not read: bundle.tar\n");
    git(repo, "rm", "-q", "--cached", "bundle.tar");

    const message = join(repo, "message.txt");
    writeFileSync(message, "Name the folder\n");
    const asMessage = run(
      ["--staged", "--needles", needleFile(repo, ["\u614e"]), "--message", message],
      repo,
    );
    expect(asMessage.code).toBe(EXIT_HITS);
    expect(lines(asMessage.stdout)).toContain(
      `message:0: ${utf16("name", "\u614e", "LE")}: read whole as UTF-16`,
    );
  });

  test("git's probe is the first 8000 bytes exactly: a NUL at offset 7999 makes a binary file, counted, and one at offset 8000 leaves a text file whose added line with the NUL is a stop", () => {
    const { repo } = scratch();
    const tail = Buffer.from("\u0000contact: ExampleCorp\n");
    writeFileSync(join(repo, "within.txt"), Buffer.concat([Buffer.alloc(7999, 0x61), tail]));
    git(repo, "add", "within.txt");
    const within = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(within.code).toBe(EXIT_CLEAN);
    expect(closingBlock(within.stdout)).toContain("\n  binary file not read: within.txt\n");
    git(repo, "rm", "-q", "--cached", "within.txt");

    writeFileSync(join(repo, "beyond.txt"), Buffer.concat([Buffer.alloc(8000, 0x61), tail]));
    git(repo, "add", "beyond.txt");
    const beyond = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(beyond.code).toBe(EXIT_BROKEN);
    expect(beyond.stderr).toContain("index: beyond.txt is text in an encoding that is not UTF-8");
  });

  test("removed content is never read, UTF-16 included: deleting a BOM-less UTF-16 file holding the needle is clean and counts nothing", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "gone.txt"), Buffer.from("ExampleCorp\n", "utf16le"));
    git(repo, "add", "gone.txt");
    git(repo, "commit", "-q", "-m", "to be removed");
    git(repo, "rm", "-q", "gone.txt");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(result.stdout).not.toContain("not read");
  });

  test("a quoted path keeps a leading byte order mark: the renamed file is found under it on the API and in the index", () => {
    const gh = shim();
    const bom = "\ufeff";
    const patch = [
      'diff --git a/old.txt "b/\\357\\273\\277notes.txt"',
      "similarity index 60%",
      "rename from old.txt",
      'rename to "\\357\\273\\277notes.txt"',
      "index 1111111..2222222 100644",
      "--- a/old.txt",
      '+++ "b/\\357\\273\\277notes.txt"',
      "@@ -1 +1,2 @@",
      " clean",
      "+contact: ExampleCorp",
      "",
    ].join("\n");
    gh.route(
      prRoutes({
        commits: [{ sha: SHA_A, message: "rename\n", patch, moved: [`${bom}notes.txt`] }],
      }),
    );
    const api = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir, ["ExampleCorp", `${bom}notes`])],
      gh.dir,
      gh.env,
    );
    expect(api.code).toBe(EXIT_HITS);
    expect(lines(api.stdout)).toContain(
      `diff ${SHA_A}:4: ${tag("name", `${bom}notes`)}: rename to ${bom}notes.txt`,
    );
    expect(lines(api.stdout)).toContain(`diff ${SHA_A}:10: ${CORP}: +contact: ExampleCorp`);

    const { repo } = scratch();
    writeFileSync(join(repo, "draft.txt"), Buffer.from("ExampleCorp\n", "utf16le"));
    git(repo, "add", "draft.txt");
    git(repo, "commit", "-q", "-m", "a draft");
    git(repo, "mv", "draft.txt", `${bom}notes.txt`);
    const index = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(index.code).toBe(EXIT_HITS);
    expect(lines(index.stdout)).toContain(
      `index:0: ${CORP_LE}: ${bom}notes.txt, a binary file not read as text`,
    );
  });

  test("a moved file's blob is found by its entry, never as `:<path>`: a UTF-16 draft moved to `0:notes` beside a clean `notes` is read as itself, in the index and in a commit", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "notes"), "clean\n");
    writeFileSync(join(repo, "draft.txt"), Buffer.from("ExampleCorp\n", "utf16le"));
    git(repo, "add", "notes", "draft.txt");
    git(repo, "commit", "-q", "-m", "a draft beside notes");
    git(repo, "mv", "draft.txt", "0:notes");
    const staged = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(staged.code).toBe(EXIT_HITS);
    expect(lines(staged.stdout)).toContain(
      `index:0: ${CORP_LE}: 0:notes, a binary file not read as text`,
    );
    git(repo, "commit", "-q", "-m", "moved");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(
      lines(range.stdout).some((line) =>
        new RegExp(
          `^diff [0-9a-f]{40}:0: ${CORP_LE}: 0:notes, a binary file not read as text$`,
        ).test(line),
      ),
    ).toBe(true);
  });

  test("a submodule moved alone, locally: the index entry's mode says gitlink, its path publishes, no blob is read, in the index and in a commit", () => {
    const { repo } = scratch();
    const sha = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${sha},sub`);
    git(repo, "commit", "-q", "-m", "a submodule");
    git(repo, "rm", "-q", "--cached", "sub");
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${sha},ExampleCorp-module`);
    const staged = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(staged.code).toBe(EXIT_HITS);
    expect(lines(staged.stdout)).toContain(`index:4: ${CORP}: rename to ExampleCorp-module`);
    expect(staged.stdout).not.toContain("not read");
    git(repo, "commit", "-q", "-m", "moved");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(
      lines(range.stdout).some((line) =>
        new RegExp(`^diff [0-9a-f]{40}:4: ${CORP}: rename to ExampleCorp-module$`).test(line),
      ),
    ).toBe(true);
    expect(range.stdout).not.toContain("not read");
  });

  test("the needle file's UTF-8 signature is no part of the first needle, and a needle past the pattern cap by itself is usage, never a pattern the engine refuses", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "contact.txt"), "contact: ExampleCorp\n");
    git(repo, "add", "contact.txt");
    const signed = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"], "\n", "\uFEFF")],
      repo,
    );
    expect(signed.code).toBe(EXIT_HITS);
    expect(lines(signed.stdout)).toContain(`index:7: ${CORP}: +contact: ExampleCorp`);
    const oversized = run(
      ["--staged", "--needles", needleFile(repo, ["x".repeat(65537), "ExampleCorp"])],
      repo,
    );
    expect(oversized.code).toBe(EXIT_USAGE);
    expect(oversized.stderr).toContain("characters escaped is past the pattern cap of 65536");
    // One the engine itself would refuse still meets the cap's usage error first, never exit 3.
    const huge = run(
      [
        "--staged",
        "--needles",
        needleFile(repo, [["handle", "x".repeat(1_100_000)], "ExampleCorp"]),
      ],
      repo,
    );
    expect(huge.code).toBe(EXIT_USAGE);
    expect(huge.stderr).toContain("characters escaped is past the pattern cap of 65536");
  });

  test("a hit's text prints a control character as git's escape, the tab aside: an ANSI-colored line cannot steer the terminal, an indented one keeps its tab", () => {
    const { repo } = scratch();
    writeFileSync(
      join(repo, "log.txt"),
      "\u001b[31mExampleCorp\u001b[0m\u0007\n\tcontact: ExampleCorp\u0085now\n",
    );
    git(repo, "add", "log.txt");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(`index:7: ${CORP}: +\\033[31mExampleCorp\\033[0m\\a`);
    expect(lines(result.stdout)).toContain(
      `index:8: ${CORP}: +\tcontact: ExampleCorp\\302\\205now`,
    );
    expect(result.stdout).not.toContain("\u001b");
  });

  test("a path in a diagnostic, a label, or the closing block is quoted with git's escapes, C1 and a newline included: a UTF-16 file named with ESC stops with its name on one line, a figureless fixture named with NEL labels and counts escaped", () => {
    const { repo } = scratch();
    const utf16 = Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      Buffer.from("ExampleCorp\n", "utf16le").swap16(),
    ]);
    const named: [string, string][] = [
      ["sample\u001b[31mred\u001b[0m.txt", '"sample\\033[31mred\\033[0m.txt"'],
      ["bad\nname\u001b.txt", '"bad\\nname\\033.txt"'],
    ];
    for (const [name, label] of named) {
      writeFileSync(join(repo, name), utf16);
      git(repo, "add", name);
      const staged = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
      expect({ label, code: staged.code }).toEqual({ label, code: EXIT_BROKEN });
      expect(staged.stderr).not.toContain("\u001b");
      // The fact names the file on one line; the reason sits under it.
      expect(staged.stderr.trim().split("\n")).toHaveLength(2);
      expect(staged.stderr).toStartWith(`broken: index: ${label} is UTF-16 text\n`);
      git(repo, "rm", "-q", "--cached", name);
    }
    writeFileSync(join(repo, "late.txt"), utf16);
    git(repo, "add", "late.txt");
    git(repo, "commit", "-q", "-m", "a UTF-16 file");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_BROKEN);
    expect(range.stderr).toContain(": late.txt is UTF-16 text");

    const fixture = "f\u0085x.json";
    writeFileSync(join(repo, fixture), "{}\n");
    git(repo, "add", fixture);
    git(repo, "commit", "-q", "-m", "a figureless fixture named with a NEL");
    writeFileSync(join(repo, fixture), '{"contact": "ExampleCorp"}\n');
    git(repo, "add", fixture);
    const needles = needleFile(repo, ["ExampleCorp"]);
    const labeled = run(["--staged", "--needles", needles, "--fixture", fixture], repo);
    expect(labeled.code).toBe(EXIT_HITS);
    expect(lines(labeled.stdout)).toContain(
      `fixture "f\\302\\205x.json":1: ${CORP}: {"contact": "ExampleCorp"}`,
    );
    expect(closingBlock(labeled.stdout)).toContain(
      `\n  1 needle, 0 from 1 old fixture\n${KIND_LINE}\n${shaLine(needles)}\n  no figure in "f\\302\\205x.json"\n`,
    );
    expect(labeled.stdout).not.toContain("\u0085");
  });

  test("an input file named with a newline is diagnosed on one line, quoted: a needle or message file holding a NUL stops, a missing needle file is usage naming it", () => {
    const { repo } = scratch();
    const name = join(repo, "bad\nname");
    writeFileSync(name, "Example\u0000Corp\n");
    for (const flag of ["--needles", "--message"]) {
      const args =
        flag === "--needles"
          ? ["--staged", "--needles", name]
          : ["--staged", "--needles", needleFile(repo, ["ExampleCorp"]), "--message", name];
      const result = run(args, repo);
      expect({ flag, code: result.code }).toEqual({ flag, code: EXIT_BROKEN });
      // The fact names the file on one line; the reason sits under it.
      expect(result.stderr.trim().split("\n")).toHaveLength(2);
      expect(result.stderr).toStartWith(`broken: ${flag} "${repo}/bad\\nname" holds a NUL byte`);
    }
    const missing = run(["--staged", "--needles", join(repo, "missing\nname")], repo);
    expect(missing.code).toBe(EXIT_USAGE);
    const first = missing.stderr.split("\n")[0] ?? "";
    expect(first).toContain('/missing\\nname" does not exist');
  });

  test("a whole read as UTF-16 reports one hit per needle met per whole, each naming the needle and the first byte order that met it: two needles in one blob are two lines, so dismissing one never clears the other", () => {
    const { repo } = scratch();
    writeFileSync(
      join(repo, "both.bin"),
      Buffer.from("contact: ExampleCorp at Example Street\n", "utf16le"),
    );
    git(repo, "add", "both.bin");
    const result = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp", "Example Street"])],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(hitLines(result.stdout)).toEqual([
      `index:0: ${CORP_LE}: both.bin, a binary file not read as text`,
      `index:0: ${utf16("name", "Example Street", "LE")}: both.bin, a binary file not read as text`,
    ]);
    expect(closingBlock(result.stdout).startsWith("refused: 2 hits\n")).toBe(true);
  });

  test("overlapping needles in a whole read as UTF-16 are each reported: 2026 and 20261234 in one BOM-less blob are two lines, in either byte order", () => {
    const { repo } = scratch();
    for (const [name, bytes, order] of [
      ["le.bin", Buffer.from("figure 20261234\n", "utf16le"), "LE"],
      ["be.bin", Buffer.from("figure 20261234\n", "utf16le").swap16(), "BE"],
    ] as const) {
      writeFileSync(join(repo, name), bytes);
      git(repo, "add", name);
      const result = run(
        [
          "--staged",
          "--needles",
          needleFile(repo, [
            ["figure", "2026"],
            ["figure", "20261234"],
          ]),
        ],
        repo,
      );
      expect({ name, code: result.code }).toEqual({ name, code: EXIT_HITS });
      expect(hitLines(result.stdout)).toEqual([
        `index:0: ${utf16("figure", "2026", order)}: ${name}, a binary file not read as text`,
        `index:0: ${utf16("figure", "20261234", order)}: ${name}, a binary file not read as text`,
      ]);
      git(repo, "rm", "-q", "--cached", name);
    }
  });

  test("inherited GIT_DIR, GIT_WORK_TREE, and GIT_INDEX_FILE never redirect the scan: pointed at a clean repository, --staged still reads the checkout it runs in", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "contact.txt"), "contact: ExampleCorp\n");
    git(repo, "add", "contact.txt");
    const clean = temp.dir("pii-grep-clean-");
    git(clean, "init", "-q", "-b", "main");
    writeFileSync(join(clean, "readme.txt"), "clean\n");
    git(clean, "add", "readme.txt");
    git(clean, "commit", "-q", "-m", "clean");
    const redirected = {
      GIT_DIR: join(clean, ".git"),
      GIT_WORK_TREE: clean,
      GIT_INDEX_FILE: join(clean, ".git", "index"),
    };
    const result = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
      redirected,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(`index:7: ${CORP}: +contact: ExampleCorp`);
  });

  test("the user's git config still holds: a repository under foreign ownership reads with its safe.directory entry in the global config, and stops naming dubious ownership without it", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "contact.txt"), "contact: ExampleCorp\n");
    git(repo, "add", "contact.txt");
    const foreign = { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" };
    const refused = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
      foreign,
    );
    expect(refused.code).toBe(EXIT_BROKEN);
    expect(refused.stderr).toContain("dubious ownership");
    const global = join(temp.dir("pii-grep-gitconfig-"), "config");
    writeFileSync(global, `[safe]\n\tdirectory = ${repo}\n`);
    const allowed = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo, {
      ...foreign,
      GIT_CONFIG_GLOBAL: global,
    });
    expect(allowed.code).toBe(EXIT_HITS);
    expect(lines(allowed.stdout)).toContain(`index:7: ${CORP}: +contact: ExampleCorp`);
  });

  test("a Git LFS pointer is the three-line text it is, read like any text, as the chain it replaces grepped it", () => {
    const { repo } = scratch();
    writeFileSync(
      join(repo, "model.bin"),
      `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 12345\n`,
    );
    git(repo, "add", "model.bin");
    const result = run(["--staged", "--needles", needleFile(repo, [["figure", "12345"]])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(
      lines(result.stdout).some((line) =>
        new RegExp(`^index:[0-9]+: ${FIGURE_12345}: \\+size 12345$`).test(line),
      ),
    ).toBe(true);
  });

  test("bytes that are not UTF-8, in an added line or in the needle file, are a stop naming the source: exit 3, never a replacement character that matches nothing", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "latin1.txt"), Buffer.from(`contact: ${ZOE}\n`, "latin1"));
    git(repo, "add", "latin1.txt");
    const added = run(["--staged", "--needles", needleFile(repo, [ZOE])], repo);
    expect(added.code).toBe(EXIT_BROKEN);
    expect(added.stdout).toBe("");
    expect(added.stderr).toContain("index: latin1.txt is text in an encoding that is not UTF-8");

    const latin1Needles = join(repo, "latin1-needles.txt");
    writeFileSync(latin1Needles, Buffer.from(`${ZOE}\n`, "latin1"));
    const needles = run(["--staged", "--needles", latin1Needles], repo);
    expect(needles.code).toBe(EXIT_BROKEN);
    expect(needles.stdout).toBe("");
    expect(needles.stderr).toContain(`--needles ${latin1Needles} is not valid UTF-8`);
  });

  test("a bare CR is a line break, in an added line, in the message, and in the needle file", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "cr.txt"), "alpha\rcontact: ExampleCorp\rbeta\r");
    git(repo, "add", "cr.txt");
    const message = join(repo, "message.txt");
    writeFileSync(message, "line one\rExampleCorp again\rline three\rline four\r");
    const needles = needleFile(repo, ["ExampleCorp", "Real Name"], "\r");
    const result = run(["--staged", "--needles", needles, "--message", message], repo);
    expect(result.code).toBe(EXIT_HITS);
    const out = lines(result.stdout);
    expect(out).toContain(`message:2: ${CORP}: ExampleCorp again`);
    expect(
      out.some((line) => new RegExp(`^index:\\d+: ${CORP}: contact: ExampleCorp$`).test(line)),
    ).toBe(true);
    expect(closingBlock(result.stdout)).toBe(
      [
        "refused: 2 hits",
        "  9 lines from 2 sources: 1 index, 1 message",
        "  2 needles",
        KIND_LINE,
        shaLine(needles),
        NEXT,
        "",
      ].join("\n"),
    );
  });

  test("matching is case-insensitive by Unicode folding (a lowercase needle, a final sigma lowercasing would fold apart), and a CRLF is one break", () => {
    const { repo } = scratch();
    const message = join(repo, "message.txt");
    writeFileSync(message, `${OMICRON_SIGMA_ALPHA}\r\nby EXAMPLECORP\r\n`);
    const needles = needleFile(repo, [OMICRON_SIGMA, "examplecorp"]);
    const result = run(["--staged", "--needles", needles, "--message", message], repo);
    expect(result).toEqual({
      code: EXIT_HITS,
      stdout: [
        `message:1: ${tag("name", OMICRON_SIGMA)}: ${OMICRON_SIGMA_ALPHA}`,
        `message:2: ${tag("name", "examplecorp")}: by EXAMPLECORP`,
        "refused: 2 hits",
        "  2 lines from 2 sources: 1 index, 1 message",
        "  2 needles",
        KIND_LINE,
        shaLine(needles),
        NEXT,
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  test("a needle set larger than one pattern may hold is still one reading: every needle matched, exit 1 on the hit", () => {
    const { repo } = scratch();
    const message = join(repo, "message.txt");
    writeFileSync(message, "the figure 299999 rides along\n");
    const needles = needleFile(
      repo,
      Array.from({ length: 200_000 }, (_, i) => ["figure", String(100_000 + i)] as const),
    );
    const result = run(["--staged", "--needles", needles, "--message", message], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `message:1: ${tag("figure", "299999")}: the figure 299999 rides along`,
      "refused: 1 hit",
      "  1 line from 2 sources: 1 index, 1 message",
      "  200000 needles",
      KIND_LINE,
      shaLine(needles),
      NEXT,
    ]);
  });

  test("a clean index is exit 0 with the closing block alone, --flag=value read like --flag value", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "notes.md"), "clean\nReal Name\nanother line\n");
    git(repo, "add", "notes.md");
    const needles = needleFile(repo, ["ExampleCorp"]);
    const result = run(["--staged", `--needles=${needles}`], repo);
    expect(result).toEqual({
      code: EXIT_CLEAN,
      stdout: `ok: no hits\n  2 lines from 1 source: 1 index\n  1 needle\n${KIND_LINE}\n${shaLine(needles)}\n`,
      stderr: "",
    });
  });
});

describe("usage", () => {
  // Every refusal before a read is pinned whole: the fact, the three forms, and the way to the
  // help. parseArgs words the unknown option, the dash-led value, and the positional; the script's
  // own quoting keeps a value on one line.
  const SYNOPSIS = [
    "  pii-grep.mts --pr <n> [--repo <owner/repo>] [--needles <file>] [--fixture <path>]...",
    "  pii-grep.mts --range <base>...<head> [--needles <file>] [--fixture <path>]...",
    "  pii-grep.mts --staged [--message <file>] [--needles <file>] [--fixture <path>]...",
    "  every form also takes --repo <owner/repo> and --kinds <list>",
    "next: rerun with --help",
    "",
  ];
  const cases: readonly [
    string,
    (needles: string, dir: string) => string[],
    (needles: string, dir: string) => string,
  ][] = [
    [
      "no --needles and no NEEDLE_FILE",
      () => ["--pr", "42"],
      () => "--needles is required when NEEDLE_FILE is not set",
    ],
    [
      "a --kinds name that is no kind",
      (needles) => ["--staged", "--needles", needles, "--kinds", "name,person"],
      () => "--kinds names person, which is none of the seven kinds",
    ],
    [
      "--fixture under --kinds without figure",
      (needles) => ["--staged", "--needles", needles, "--kinds", "name", "--fixture", "a.json"],
      () => "--fixture adds figures, so --kinds must include figure",
    ],
    [
      "two forms",
      (needles) => ["--pr", "42", "--range", "a...b", "--needles", needles],
      () => "one form at a time, got --pr, --range",
    ],
    [
      "three forms",
      (needles) => ["--pr", "42", "--range", "a...b", "--staged", "--needles", needles],
      () => "one form at a time, got --pr, --range, --staged",
    ],
    [
      "--repo that is no owner/repo",
      (needles) => ["--staged", "--repo", "example", "--needles", needles],
      () => "--repo needs <owner>/<repo>, got example",
    ],
    [
      "--message without --staged",
      (needles) => ["--pr", "42", "--message", "m.txt", "--needles", needles],
      () => "--message goes with --staged",
    ],
    [
      "a PR number that is not one",
      (needles) => ["--pr", "forty", "--needles", needles],
      () => "--pr needs a pull request number, got forty",
    ],
    [
      "an empty flag value, shown as two quotes",
      (needles) => ["--pr=", "--needles", needles],
      () => '--pr needs a pull request number, got ""',
    ],
    [
      "a range without three dots",
      (needles) => ["--range", "main..feature", "--needles", needles],
      () => "--range needs <base>...<head>, got main..feature",
    ],
    [
      "a flag given twice",
      (needles) => ["--staged", "--needles", needles, "--needles", needles],
      () => "--needles given twice",
    ],
    [
      "a flag parseArgs rejects",
      (needles) => ["--staged", "--needles", needles, "--bogus"],
      () => "Unknown option '--bogus'",
    ],
    [
      "a flag whose value parseArgs reads as another flag, cut to its first line",
      (needles) => ["--pr", "--staged", "--needles", needles],
      () => "Option '--pr' argument is ambiguous",
    ],
    [
      "a positional, cut before parseArgs's explanation whatever punctuation it holds",
      (needles) => ["--staged", "--needles", needles, "Part'. Draft.md"],
      () => "Unexpected argument 'Part'. Draft.md'",
    ],
    [
      "a --fixture path from the working directory",
      (needles) => ["--staged", "--needles", needles, "--fixture", "./fixture.json"],
      () => "--fixture needs a path from the repository root, got ./fixture.json",
    ],
    [
      "an absolute --fixture path",
      (needles) => ["--staged", "--needles", needles, "--fixture", "/repo/fixture.json"],
      () => "--fixture needs a path from the repository root, got /repo/fixture.json",
    ],
    [
      "one --fixture path twice",
      (needles) => ["--staged", "--needles", needles, "--fixture", "a.json", "--fixture", "a.json"],
      () => "--fixture names one path twice",
    ],
    [
      "a missing needle file",
      (_, dir) => ["--staged", "--needles", join(dir, "absent.txt")],
      (_, dir) => `--needles ${join(dir, "absent.txt")} does not exist`,
    ],
    [
      "a --message file that does not exist",
      (needles, dir) => ["--staged", "--needles", needles, "--message", join(dir, "absent.txt")],
      (_, dir) => `--message ${join(dir, "absent.txt")} does not exist`,
    ],
  ];
  for (const [name, argv, fact] of cases) {
    test(`${name}: exit 2 with the usage block on stderr, nothing on stdout`, () => {
      const dir = temp.dir("pii-grep-usage-");
      const needles = needleFile(dir);
      const result = run(argv(needles, dir), dir);
      expect([result.code, result.stdout]).toEqual([EXIT_USAGE, ""]);
      expect(result.stderr).toBe([`usage: ${fact(needles, dir)}`, ...SYNOPSIS].join("\n"));
    });
  }

  test("an empty needle file is exit 2: no needle is a question never asked", () => {
    const dir = temp.dir("pii-grep-usage-");
    const empty = join(dir, "empty.txt");
    writeFileSync(empty, "\n \n\t\n");
    const result = run(["--staged", "--needles", empty], dir);
    expect(result.code).toBe(EXIT_USAGE);
    expect(result.stderr).toContain("holds no entry");
  });

  test("a needle file that exists but cannot be read, a directory, is a failed read: exit 3", () => {
    const dir = temp.dir("pii-grep-usage-");
    const result = run(["--staged", "--needles", dir], dir);
    expect(result.code).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("EISDIR");
  });

  test("--help and -h win over whatever else sits on the line: usage on stdout, exit 0", () => {
    const dir = temp.dir("pii-grep-usage-");
    const reference = run(["--staged", "--help"], dir);
    expect({ code: reference.code, stderr: reference.stderr }).toEqual({
      code: EXIT_CLEAN,
      stderr: "",
    });
    expect(reference.stdout.startsWith("usage: pii-grep.mts")).toBe(true);
    for (const argv of [
      ["--pr", "-h"],
      ["--bogus", "--help"],
      ["--help", "--help"],
    ]) {
      expect(run(argv, dir)).toEqual(reference);
    }
  });
});
