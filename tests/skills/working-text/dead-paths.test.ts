import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import {
  checkPage,
  pathCandidate,
  scanPage,
} from "../../../skills/working-text/scripts/dead-paths.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// The command as a user runs it: the source path, so a spawn's first run self-builds.
const SCRIPT = join(ROOT, "skills", "working-text", "scripts", "dead-paths.mts");

// A spawned check's first run installs and bundles, which passed bun's 5 s default beside two other test processes and a typecheck, so every spawn gets what the suite gives its other CLIs.
const CLI_TIMEOUT = 60_000;

// Called at top level: bun:test binds the afterAll that removes the fixtures to the registering file.
const temp = tempDirs();

function repo(files: Record<string, string>): string {
  const root = temp.dir("dead-paths-");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function runCheck(cwd: string, ...args: string[]) {
  const proc = spawnSync("bun", [SCRIPT, ...args], { cwd, encoding: "utf8" });
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

describe("where a path is read from", () => {
  // The Markdown tree decides what renders as a code span or a link; each row is a shape a
  // line-based reading got wrong in review, with the tokens the tree yields for it.
  test.each([
    ["a fenced block is code, not a page naming a path", "```text\nsee `x/gone.ts`\n```\n", [], []],
    ["an indented block is code too", "    see `x/gone.ts`\n", [], []],
    ["a comment names nothing", "<!--\n`x/gone.ts`\n-->\n\nafter\n", [], []],
    ["a pre block names nothing", "<pre>\n`x/gone.ts`\n</pre>\n", [], []],
    [
      "a generated region goes with its markers",
      "before\n\n<!-- BEGIN GENERATED: m -->\n`x/gone.ts`\n<!-- END GENERATED: m -->\n\n`x/kept.ts`\n",
      [["x/kept.ts", 7]],
      [],
    ],
    [
      "a marker quoted in a fence is code and hides nothing",
      "```markdown\n<!-- BEGIN GENERATED: example -->\n```\n\n`x/kept.ts`\n",
      [["x/kept.ts", 5]],
      [],
    ],
    [
      "a BEGIN whose END carries another name, or none, hides nothing",
      "<!-- BEGIN GENERATED: a -->\n\n`x/kept.ts`\n\n<!-- END GENERATED: b -->\n",
      [["x/kept.ts", 3]],
      [],
    ],
    [
      "a comment that only begins like a marker opens no region (the page checker reads the same grammar)",
      "<!-- BEGIN GENERATED: m extra words -->\n\n`x/kept.ts`\n\n<!-- END GENERATED: m extra words -->\n",
      [["x/kept.ts", 3]],
      [],
    ],
    [
      "a marker pair under > is quoted text, as it is to the renderer that splices regions",
      "> <!-- BEGIN GENERATED: m -->\n> `x/kept.ts`\n> <!-- END GENERATED: m -->\n",
      [["x/kept.ts", 2]],
      [],
    ],
    [
      "a marker pair inside a paragraph is inline HTML, not a region: the code span between them is read",
      "before <!-- BEGIN GENERATED: m --> `x/kept.ts` <!-- END GENERATED: m --> after\n",
      [["x/kept.ts", 1]],
      [],
    ],
    [
      "front matter is blanked and the lines after it keep their numbers",
      "---\ntitle: x\n---\n\n`x/kept.ts`\n",
      [["x/kept.ts", 5]],
      [],
    ],
    [
      "a code span in a heading, a table cell, and a nested list item is read, with its line",
      "# `a/h.ts`\n\n| File |\n| --- |\n| `a/t.ts` |\n\n- outer\n  - `a/l.ts`\n",
      [
        ["a/h.ts", 1],
        ["a/t.ts", 5],
        ["a/l.ts", 8],
      ],
      [],
    ],
    [
      "a link's destination is read, a code span quoting one is a code span",
      "[b](b.md#top) and `[q](./gone.md)`\n",
      [["[q](./gone.md)", 1]],
      [["b.md#top", 1]],
    ],
  ])("%s", (_name, page, codespans, links) => {
    const scan = scanPage(page);
    expect(scan.codespans.map((c) => [c.text, c.line])).toEqual(codespans);
    expect(scan.links.map((l) => [l.href, l.line])).toEqual(links);
  });
});

describe("pathCandidate", () => {
  test.each([
    ["a slash path with an extension", "src/a.ts", "src/a.ts"],
    ["a long extension", "skills/gone.svelte", "skills/gone.svelte"],
    ["a line reference", "src/a.ts:12", "src/a.ts"],
    ["a line range followed by a comma", "src/a.ts:12-30,", "src/a.ts"],
    ["a page-relative path", "./x.md", "./x.md"],
    ["a directory with a trailing slash", "docs/", "docs"],
    ["a placeholder", "<skill-dir>/scripts/x.mts", null],
    ["a star glob", "src/**/*.ts", null],
    ["a character-class glob", "skills/[ab].ts", null],
    ["an owner/repo slug", "Vivswan/skills", null],
    ["a bare file name", "package.json", null],
    ["an absolute path", "/tmp/x.txt", null],
    ["a home path", "~/.codex/config.toml", null],
    ["a flag with a path argument", "--page docs/x.md", null],
    ["a URL", "https://example.com/a.md", null],
  ])("%s", (_name, token, expected) => {
    expect(pathCandidate(token)).toBe(expected);
  });
});

describe("the path check", () => {
  test("a missing path under a real top-level directory is a finding; an existing one and a foreign layout are not", () => {
    const root = repo({ "docs/page.md": "", "src/here.ts": "" });
    const page = "See `src/gone.ts`, `src/here.ts`, and `agents/openai.yaml` (another layout).\n";
    expect(checkPage(page, "docs/page.md", { root })).toEqual([
      { file: "docs/page.md", line: 1, message: "`src/gone.ts` does not exist" },
    ]);
  });

  test("a path resolves against the page's directory and every directory up to the root", () => {
    const root = repo({
      "skills/x/references/r.md": "",
      "skills/x/scripts/run.mts": "",
      "scripts/other.mts": "",
    });
    const page = "Run `scripts/run.mts`; `scripts/gone.mts` is not there.\n";
    expect(checkPage(page, "skills/x/references/r.md", { root }).map((f) => f.message)).toEqual([
      "`scripts/gone.mts` does not exist",
    ]);
  });

  test(
    "--base adds a tree a page's paths also resolve against; a path missing there is still a finding",
    () => {
      // A platform repository ships `.github/workflows/checks.yml` under files/base/ for OTHER
      // repositories, while its own `.github/` exists too, so the foreign-layout exemption cannot fire.
      const root = repo({
        "docs/page.md": "",
        ".github/workflows/ci.yml": "",
        "files/base/.github/workflows/checks.yml": "",
      });
      const page =
        "The sync writes `.github/workflows/checks.yml` and `.github/workflows/gone.yml`.\n";
      expect(checkPage(page, "docs/page.md", { root }).map((f) => f.message)).toEqual([
        "`.github/workflows/checks.yml` does not exist",
        "`.github/workflows/gone.yml` does not exist",
      ]);
      const base = join(root, "files", "base");
      expect(
        checkPage(page, "docs/page.md", { root, bases: [base] }).map((f) => f.message),
      ).toEqual(["`.github/workflows/gone.yml` does not exist"]);
      writeFileSync(join(root, "docs", "page.md"), page);
      const cli = runCheck(root, "--base", "files/base", "docs/page.md");
      expect([cli.status, cli.stdout, cli.stderr]).toEqual([
        1,
        "",
        "docs/page.md:1: `.github/workflows/gone.yml` does not exist\nrefused: 1 finding\nnext: fix each path, or drop it\n",
      ]);
    },
    CLI_TIMEOUT,
  );

  test("link destinations in every Markdown form are checked from the page; a link quoted in a code span, or a definition no reference uses, is not", () => {
    const root = repo({ "docs/a.md": "", "docs/b.md": "" });
    const page = [
      "[b](b.md#top), [angle](<b.md>), [titled](gone-1.md 'title'), [site](https://example.com/x.md), [here](#anchor), [ref][r], `[q](./gone-2.md)`.",
      "",
      "[r]: ../gone-3.md",
      "[unused]: ./gone-4.md",
    ].join("\n");
    expect(checkPage(page, "docs/a.md", { root }).map((f) => f.message)).toEqual([
      "link target gone-1.md does not exist",
      "link target ../gone-3.md does not exist",
    ]);
  });

  test("a query string and percent escapes still address the file", () => {
    const root = repo({ "docs/a.md": "", "docs/b.md": "" });
    const page = "[q](b.md?plain=1) [e](b%2Emd) [g](gone%2Emd)\n";
    expect(checkPage(page, "docs/a.md", { root }).map((f) => f.message)).toEqual([
      "link target gone.md does not exist",
    ]);
  });

  test("a bare web address in quotes, which the parser places on no line, stops nothing: the path after it is still checked", () => {
    const root = repo({ "docs/a.md": "" });
    const page = 'See "www.example.com" and `docs/gone.md`.\n';
    expect(checkPage(page, "docs/a.md", { root }).map((f) => [f.line, f.message])).toEqual([
      [1, "`docs/gone.md` does not exist"],
    ]);
  });

  test("a cell past the header's columns, which the renderer drops, is not checked", () => {
    const root = repo({ "docs/a.md": "" });
    const page = "| Method |\n| --- |\n| Baseline | [gone](gone.md) `docs/gone.md` |\n";
    expect(checkPage(page, "docs/a.md", { root })).toEqual([]);
  });

  test("a path in a table cell and a link in a heading are checked, each at its line", () => {
    const root = repo({ "docs/a.md": "", "src/here.ts": "" });
    const page =
      "# See [gone](gone.md)\n\n| File |\n| --- |\n| `src/gone.ts` |\n| `src/here.ts` |\n";
    expect(checkPage(page, "docs/a.md", { root }).map((f) => [f.line, f.message])).toEqual([
      [1, "link target gone.md does not exist"],
      [5, "`src/gone.ts` does not exist"],
    ]);
  });
});

describe("repository containment", () => {
  test("a path or link that resolves to an existing file outside the repository escapes, it does not pass", () => {
    const root = repo({ "docs/a.md": "" });
    const page =
      "See `../../../../../../../../etc/passwd` and [p](../../../../../../../../etc/passwd).\n";
    expect(checkPage(page, "docs/a.md", { root }).map((f) => f.message)).toEqual([
      "`../../../../../../../../etc/passwd` escapes the repository",
      "link target ../../../../../../../../etc/passwd escapes the repository",
    ]);
  });

  test("a directory whose name starts with two dots is inside the repository, not a parent escape", () => {
    const root = repo({ "docs/a.md": "", "..vendor/a.ts": "" });
    expect(checkPage("See `..vendor/a.ts`.\n", "docs/a.md", { root })).toEqual([]);
  });

  test("a link to the repository root itself is inside the repository", () => {
    const root = repo({ "docs/a.md": "" });
    expect(checkPage("[root](..)\n", "docs/a.md", { root })).toEqual([]);
  });
});

describe("the CLI", () => {
  test(
    "clean pages exit 0 with the count line; findings exit 1 as page:line: message relative to --root",
    () => {
      const root = repo({
        "README.md": "# R\n\nShort.\n",
        "docs/g.md": "# G\n\nSee `docs/gone.md` and [here](../README.md).\n\n[also](nowhere.md)\n",
      });
      const clean = runCheck(root, "README.md");
      expect([clean.status, clean.stdout]).toEqual([0, "ok: 1 page clean\n"]);
      const found = runCheck(root, "--root", root, "docs/g.md");
      expect(found.status).toBe(1);
      expect(found.stderr.split("\n")).toEqual([
        "docs/g.md:3: `docs/gone.md` does not exist",
        "docs/g.md:5: link target nowhere.md does not exist",
        "refused: 2 findings",
        "next: fix each path, or drop it",
        "",
      ]);
    },
    CLI_TIMEOUT,
  );

  test(
    "the usage line names the check's own file: a vendored copy prints its name, an importer does not print its own",
    () => {
      // A platform repository vendored the earlier probe as docs_probe.ts and its usage line still said docs-probe.mts.
      const usage = (name: string) =>
        [
          `usage: ${name} [--root <dir>] [--base <dir>]... <page.md>...`,
          "  --root <dir>  the repository root paths resolve against (default: cwd)",
          "  --base <dir>  a directory under the root that paths also resolve against, repeatable",
          "  --help, -h    as the first argument",
          "prints: ok: <n> pages clean",
          "        a finding per line as page:line: fact, then refused: <n> findings",
          "exits:  0  every page is clean",
          "        1  findings",
          "        2  usage, or an unreadable page",
        ].join("\n");
      const required = (name: string) =>
        [
          "usage: a page is required",
          `  ${name} [--root <dir>] [--base <dir>]... <page.md>...`,
          "next: rerun with --help",
        ].join("\n");
      // A vendored copy ships beside the skill's package.json, the pin list its dependencies install from.
      // --help is answered above the imports: a .ts copy never self-builds, so any other argument would load
      // its packages through bun's unpinned auto-install from the live registry.
      const root = repo({ "a.md": "" });
      copyFileSync(join(dirname(dirname(SCRIPT)), "package.json"), join(root, "package.json"));
      const copy = join(root, "scripts", "dead_paths.ts");
      mkdirSync(dirname(copy));
      copyFileSync(SCRIPT, copy);
      const renamed = spawnSync("bun", [copy, "--help"], { cwd: root, encoding: "utf8" });
      expect([renamed.status, renamed.stdout, renamed.stderr]).toEqual([
        0,
        `${usage("dead_paths.ts")}\n`,
        "",
      ]);
      const importer = spawnSync(
        "bun",
        ["-e", `import { parseArgs } from ${JSON.stringify(SCRIPT)}; parseArgs([]);`],
        { cwd: root, encoding: "utf8" },
      );
      // Bun prints its own stack frames around the thrown message; the usage block between them is the contract.
      const lines = importer.stderr.split("\n");
      const from = lines.findIndex((l) => l.startsWith("error: usage:"));
      const block = lines.slice(from, from + 3).join("\n");
      expect([importer.status, importer.stdout, block]).toEqual([
        1,
        "",
        `error: ${required("dead-paths.mts")}`,
      ]);
    },
    CLI_TIMEOUT,
  );

  test.each([
    ["a --root that is not a directory", ["--root", "package.json", "a.md"], /is not a directory/],
    ["a --base that is not a directory", ["--base", "package.json", "a.md"], /is not a directory/],
    ["a --base outside the root", ["--base", "..", "a.md"], /is outside the root/],
    ["a page that is a directory", ["docs"], /is not a readable file/],
    [
      "an option the check does not have",
      ["--shape-only", "a.md"],
      /Unknown option '--shape-only'/,
    ],
    ["no pages", [], /^usage: a page is required\n {2}dead-paths\.mts /],
  ])(
    "%s exits 2 and says why",
    (_name, args, message) => {
      const root = repo({ "a.md": "", "package.json": "{}", "docs/x.md": "" });
      const result = runCheck(root, ...args);
      expect([result.status, message.test(result.stderr)]).toEqual([2, true]);
    },
    CLI_TIMEOUT,
  );
});
