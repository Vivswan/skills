import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import {
  audit,
  readOwners,
  scanPage,
  termPattern,
} from "../../../skills/writing-loop/scripts/link-audit.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// The command as a user runs it: the source path, so a spawn's first run self-builds.
const SCRIPT = join(ROOT, "skills", "writing-loop", "scripts", "link-audit.mts");

// A spawned audit's first run installs and bundles, which passes bun's 5 s default under a loaded machine.
const CLI_TIMEOUT = 60_000;

// The command form every usage block prints under its fact.
const SYNOPSIS = "link-audit.mts --owners <map.md> [--root <dir>] <page.md | dir>...";

// The help: the skill page points at it instead of quoting it, so only this pin notices a line that broke the shape.
const HELP = [
  `usage: ${SYNOPSIS}`,
  "  a directory names every .md under it, less hidden entries, node_modules, and the map",
  "  --owners <map.md>  the owner map: a table with Concept, Aliases, and Owner columns",
  "  --root <dir>       the root for page labels, owner paths, and leading-slash links (default: cwd)",
  "  --help, -h         as the first argument",
  "prints: ok: <n> pages clean",
  "        a hit per line as page:line: kind: fact, then refused: <n> hits",
  '        warning: "<concept>" in <map> has no term long enough to match, on stderr',
  "exits:  0  every page is clean",
  "        1  hits",
  "        2  usage, an unreadable page, or a map that names no owner",
  "",
].join("\n");

/** A usage block as the command prints it: the fact, the detail, the synopsis, and the way to the help. */
function usage(fact: string, ...detail: string[]): string {
  const indented = [...detail, SYNOPSIS].map((line) => `  ${line}`);
  return [`usage: ${fact}`, ...indented, "next: rerun with --help", ""].join("\n");
}

// Called at top level: bun:test binds the afterAll that removes the fixtures to the registering file.
const temp = tempDirs();

// The owner map every case reads: a canonical name, its aliases, and the page that teaches it.
const OWNERS = [
  "# Owners",
  "",
  "| Concept | Aliases | Owner |",
  "| --- | --- | --- |",
  "| KV cache | key-value cache, kv-cache | kv.md |",
  "| paged attention | - | kv.md |",
  "| perplexity | PPL | [perplexity](eval/ppl.md) |",
  "| scaling law | - | https://example.com/scaling |",
  "| taught nowhere | - | --- |",
  "",
].join("\n");

function repo(files: Record<string, string>): string {
  // Canonical, since the audit compares canonical paths and a temp dir may sit behind a symlink (macOS /var).
  const root = realpathSync(temp.dir("link-audit-"));
  for (const [path, content] of Object.entries({ "owners.md": OWNERS, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** The hits over the fixture's pages, as [file, line, kind, detail], under OWNERS or a map of the case's own. */
function hitsOf(root: string, pages: Record<string, string>, owners = OWNERS) {
  const scanned = Object.entries(pages).map(([file, text]) => ({
    file,
    path: join(root, file),
    scan: scanPage(text),
  }));
  return audit(scanned, readOwners(owners, root, root), root).map((h) => [
    h.file,
    h.line,
    h.kind,
    h.detail,
  ]);
}

function runAudit(cwd: string, ...args: string[]) {
  const proc = spawnSync("bun", [SCRIPT, ...args], { cwd, encoding: "utf8" });
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

describe("the owner map", () => {
  test("an owner path resolves from the map's directory before the root, a linked cell gives its destination, a URL stays a URL, and a row whose owner cell is a dash or dashes is no trigger", () => {
    // The map sits under docs/ and names kv.md: the docs/kv.md beside it wins over a kv.md at the root.
    const root = repo({ "docs/kv.md": "", "kv.md": "", "docs/eval/ppl.md": "" });
    expect(readOwners(OWNERS, join(root, "docs"), root)).toEqual([
      {
        concept: "KV cache",
        terms: ["KV cache", "key-value cache", "kv-cache"],
        target: join(root, "docs", "kv.md"),
      },
      {
        concept: "paged attention",
        terms: ["paged attention"],
        target: join(root, "docs", "kv.md"),
      },
      {
        concept: "perplexity",
        terms: ["perplexity", "PPL"],
        target: join(root, "docs", "eval", "ppl.md"),
      },
      { concept: "scaling law", terms: ["scaling law"], target: "https://example.com/scaling" },
    ]);
    // A path the map's directory lacks falls back to the root.
    expect(readOwners(OWNERS, join(root, "elsewhere"), root)[0]?.target).toBe(join(root, "kv.md"));
  });

  test("a leading slash in a link or an owner cell is the repository root, as GitHub reads it, never the filesystem root", () => {
    // The page sits under docs/, where a kv.md also exists: only root resolution reaches the owner at the root.
    const root = repo({ "docs/kv.md": "" });
    expect(hitsOf(root, { "docs/abs.md": "# T\n\nThe [KV cache](/kv.md) grows.\n" })).toEqual([]);
    const map =
      "| Concept | Aliases | Owner |\n| --- | --- | --- |\n| KV cache | - | /docs/kv.md |\n";
    expect(readOwners(map, join(root, "elsewhere"), root)[0]?.target).toBe(
      join(root, "docs", "kv.md"),
    );
  });

  test("a protocol-relative URL is a URL in an owner cell and in a link alike, never a path under the root", () => {
    const root = repo({});
    const map =
      "| Concept | Aliases | Owner |\n| --- | --- | --- |\n| scaling law | - | //example.com/scaling |\n";
    expect(
      hitsOf(root, { "p.md": "# T\n\nThe [scaling law](//example.com/scaling) paper.\n" }, map),
    ).toEqual([]);
    expect(hitsOf(root, { "q.md": "# T\n\nScaling law fits are noisy.\n" }, map)).toEqual([
      [
        "q.md",
        3,
        "missing",
        '"scaling law" is named with no link on the page to its owner //example.com/scaling',
      ],
    ]);
  });

  test("an owner cell's fragment is not part of the file, and a reference-style owner cell resolves through the map's definitions", () => {
    const map = [
      "| Concept | Aliases | Owner |",
      "| --- | --- | --- |",
      "| KV cache | - | [cache](kv.md#overview) |",
      "| paged attention | - | [paged][p] |",
      "",
      "[p]: serving.md",
    ].join("\n");
    expect(readOwners(map, "/repo", "/repo").map((o) => o.target)).toEqual([
      "/repo/kv.md",
      "/repo/serving.md",
    ]);
  });

  test(
    "the first table with a Concept and an Owner column is the map, a table before it notwithstanding, one headed Ownership status included;" +
      " a long concept name is a term like any other; one under three characters matches nothing unless it is an acronym; a cell of dashes names no alias; a first map with no owner is still the map",
    () => {
      const map = [
        "| Pass | Found |",
        "| --- | --- |",
        "| links | many |",
        "",
        "| Concept | Ownership status |",
        "| --- | --- |",
        "| KV cache | settled |",
        "",
        "| Concept | Aliases | Owner |",
        "| --- | --- | --- |",
        "| mixture of experts routing load balancing | - | routing.md |",
        "| dimension | d | dims.md |",
        "| KV | - | kv.md |",
        "| cache eviction | --- | evict.md |",
      ].join("\n");
      expect(readOwners(map, "/repo", "/repo").map((o) => o.terms)).toEqual([
        ["mixture of experts routing load balancing"],
        ["dimension"],
        ["KV"],
        ["cache eviction"],
      ]);
      // The first map is the map even when every row of it names no owner: a later table never takes over.
      const blank = [
        "| Concept | Owner |",
        "| --- | --- |",
        "| KV cache | --- |",
        "",
        "| Concept | Owner |",
        "| --- | --- |",
        "| perplexity | ppl.md |",
      ].join("\n");
      expect(readOwners(blank, "/repo", "/repo")).toEqual([]);
    },
  );

  test("a document with no table that has a Concept and an Owner column is no map", () => {
    expect(readOwners("| Name | Page |\n| --- | --- |\n| x | y.md |\n", "/tmp", "/tmp")).toEqual(
      [],
    );
  });
});

describe("termPattern", () => {
  test.each([
    ["a word matches any case", "KV cache", "the kv Cache fills", true],
    ["a capitalized word is a word, not an acronym", "Cache", "the cache fills", true],
    ["a hyphen and a space are one", "key-value cache", "the key value cache", true],
    ["a word inside another word is not a match", "cache", "the caches fill", false],
    ["a term's own punctuation is literal", "C++ cache", "a C++ cache", true],
    ["an all-caps acronym keeps its case", "PPL", "the ppl fell", false],
    [
      "an all-caps term past seven letters keeps its case too",
      "CPUFLAGS",
      "the cpuflags set",
      false,
    ],
    ["an acronym matches its own case", "PPL", "the PPL fell", true],
  ])("%s", (_name, term, text, expected) => {
    expect(termPattern(term).test(text)).toBe(expected);
  });
});

describe("hits", () => {
  test("a concept named with no link to its owner is missing, at the first mention's line, an alias saying which concept it names; the owner page's own mention is not", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "serve.md":
          "# Serving\n\nIntro.\n\nThe KV cache grows with the sequence.\n\nThe kv-cache again.\n",
        "alias.md": "# Eval\n\nThe PPL fell.\n",
        "kv.md": "# KV cache\n\nThe KV cache holds keys and values.\n",
      }),
    ).toEqual([
      ["serve.md", 5, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      [
        "alias.md",
        3,
        "missing",
        '"PPL" names perplexity with no link on the page to its owner eval/ppl.md',
      ],
    ]);
  });

  test("a late hit on an alias names the concept too, for the owner link and for a source link", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "late-alias.md": "# Eval\n\nThe PPL fell.\n\nSee [perplexity](eval/ppl.md).\n",
        "late-source.md":
          "# Eval\n\nThe [PPL](eval/ppl.md) fell.\n\nRead the [PPL paper](https://example.com/paper).\n",
      }),
    ).toEqual([
      [
        "late-alias.md",
        3,
        "late",
        '"PPL" names perplexity before its owner eval/ppl.md is linked at line 5',
      ],
      [
        "late-source.md",
        3,
        "late",
        '"PPL" names perplexity before its source is linked at line 5, https://example.com/paper',
      ],
    ]);
  });

  test("a concept named only inside another destination's link text is still named: missing with no owner link, late with one after it", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "only.md": "# T\n\nSee [KV cache](https://example.com/kv) for details.\n",
        "then.md":
          "# T\n\nSee [KV cache](https://example.com/kv).\n\nLater see [KV cache](kv.md).\n",
      }),
    ).toEqual([
      ["only.md", 3, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      ["then.md", 3, "late", '"KV cache" is named before its owner kv.md is linked at line 5'],
    ]);
  });

  test("two concepts one page owns share one obligation: one missing hit at the first mention of either, one late hit when the link comes after", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "two.md": "# T\n\nPaged attention reduces waste.\n\nThe KV cache grows.\n",
        "late.md": "# T\n\nPaged attention reduces waste.\n\nThe [KV cache](kv.md) grows.\n",
        "first.md": "# T\n\n[Paged attention](kv.md) reduces waste.\n\nThe KV cache grows.\n",
      }),
    ).toEqual([
      [
        "two.md",
        3,
        "missing",
        '"paged attention" is named with no link on the page to its owner kv.md',
      ],
      [
        "late.md",
        3,
        "late",
        '"paged attention" is named before its owner kv.md is linked at line 5',
      ],
    ]);
  });

  test("an owner linked after an earlier plain mention is late; one linked at the first mention is clean, a fragment on it included", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "late.md": "# T\n\nThe KV cache grows.\n\nSee the [KV cache](kv.md) page.\n",
        "clean.md": "# T\n\nThe [KV cache](kv.md#top) grows.\n\nThe KV cache again, plain.\n",
      }),
    ).toEqual([
      ["late.md", 3, "late", '"KV cache" is named before its owner kv.md is linked at line 5'],
    ]);
  });

  test("a mention split by bold, a hard break, or an inline tag reads whole, a <br> parts two words; words on either side of a code span, an image, or a link do not fuse; a mention after an owner link in the same paragraph is not late", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "bold.md": "# T\n\nThe **KV** cache grows. See the [KV cache](kv.md).\n",
        "break.md": "# T\n\nThe KV  \ncache grows.\n",
        "html.md":
          "# T\n\n| Metric | Note |\n| --- | --- |\n| perplexity<br>Lower is better. | the <b>KV</b> cache |\n",
        "code.md":
          "# T\n\nThe KV `x` cache, the KV ![icon](a.svg) cache, the KV ![icon][i] cache, the KV [x](https://example.com/x) cache.\n\n[i]: a.svg\n",
        "same.md": "# T\n\nSee the [KV cache](kv.md), then the KV cache again.\n",
      }),
    ).toEqual([
      ["bold.md", 3, "late", '"KV cache" is named before its owner kv.md is linked at line 3'],
      ["break.md", 3, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      ["html.md", 5, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      [
        "html.md",
        5,
        "missing",
        '"perplexity" is named with no link on the page to its owner eval/ppl.md',
      ],
    ]);
  });

  test("footnote definitions read at the foot of the page in the order of their first references; the first definition of a name is the one read, wherever it sits, and one nothing refers to is not read", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "fn.md": "# T\n\nIntro[^1].\n\n[^1]: [KV cache](kv.md)\n\nThe KV cache grows.\n",
        "order.md":
          "# T\n\nFirst[^b], then[^a].\n\n[^a]: [KV cache](kv.md)\n\n[^b]: The KV cache grows.\n",
        "unused.md": "# T\n\nText.\n\n[^x]: The KV cache grows.\n",
        "twice.md": "# T\n\nSee[^a].\n\n[^a]: The KV cache grows.\n\n[^a]: Other text.\n",
        "nested.md": "# T\n\nSee[^a].\n\n> [^a]: [KV cache](kv.md)\n\nThe KV cache grows.\n",
      }),
    ).toEqual([
      ["fn.md", 7, "late", '"KV cache" is named before its owner kv.md is linked at line 5'],
      ["order.md", 7, "late", '"KV cache" is named before its owner kv.md is linked at line 5'],
      ["twice.md", 5, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      ["nested.md", 7, "late", '"KV cache" is named before its owner kv.md is linked at line 5'],
    ]);
  });

  test("a link in a table cell past the header's columns, which the renderer drops, satisfies nothing", () => {
    const root = repo({});
    const page =
      "# T\n\n| Method |\n| --- |\n| Baseline | [KV cache](kv.md) |\n\nThe KV cache grows.\n";
    expect(hitsOf(root, { "cell.md": page })).toEqual([
      ["cell.md", 7, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
    ]);
  });

  test("a heading's mention is not the first mention, an owner link in a heading satisfies nothing and makes the body link no duplicate, a code span's mention is none, and a generated region is not read", () => {
    const root = repo({});
    const page = [
      "# KV cache",
      "",
      "See `KV cache` in code.",
      "",
      "<!-- BEGIN GENERATED: m -->",
      "The KV cache, generated.",
      "<!-- END GENERATED: m -->",
      "",
      "The [KV cache](kv.md) grows.",
      "",
    ].join("\n");
    expect(hitsOf(root, { "h.md": page })).toEqual([]);
    expect(hitsOf(root, { "hl.md": "# [KV cache](kv.md)\n\nThe KV cache grows.\n" })).toEqual([
      ["hl.md", 1, "heading", "a link in a heading"],
      ["hl.md", 3, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
    ]);
    expect(
      hitsOf(root, { "hb.md": "# [KV cache](kv.md)\n\nThe [KV cache](kv.md) grows.\n" }),
    ).toEqual([["hb.md", 1, "heading", "a link in a heading"]]);
  });

  test("a source link in a later block than the concept's first naming is late, whether that naming was plain or the owner link's text, on the owner page too; one beside the first naming is not", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "plain.md":
          "# T\n\nThe KV cache grows.\n\nSee the [KV cache paper](https://example.com/kv) and the [KV cache](kv.md) page.\n",
        "linked.md":
          "# T\n\nThe [KV cache](kv.md) holds keys.\n\nLater the KV cache is pruned as in [KV cache eviction](https://example.com/kv).\n",
        "beside.md":
          "# T\n\nThe [KV cache](kv.md) ([paper](https://example.com/kv)) holds keys.\n\nThe KV cache again.\n",
        "kv.md":
          "# KV cache\n\nThe KV cache grows.\n\nSee the [KV cache paper](https://example.com/kv).\n",
        "two.md":
          "# T\n\nThe [KV cache](kv.md) grows.\n\nA [KV cache benchmark](https://example.com/a).\n\nA [KV cache paper](https://example.com/b).\n",
        "hs.md": "# T\n\nThe [KV cache](kv.md) grows.\n\n## [KV cache](https://example.com/kv)\n",
        "alt.md":
          "# T\n\nThe [KV cache](kv.md) grows.\n\n[![KV cache](diagram.svg)](https://example.com/chart)\n",
        "gap.md":
          "# T\n\nThe [KV cache](kv.md) grows.\n\nSee the [KV `x` cache](https://example.com/chart) chart.\n",
      }),
    ).toEqual([
      ["plain.md", 3, "late", '"KV cache" is named before its owner kv.md is linked at line 5'],
      [
        "plain.md",
        3,
        "late",
        '"KV cache" is named before its source is linked at line 5, https://example.com/kv',
      ],
      [
        "linked.md",
        3,
        "late",
        '"KV cache" is named before its source is linked at line 5, https://example.com/kv',
      ],
      [
        "kv.md",
        3,
        "late",
        '"KV cache" is named before its source is linked at line 5, https://example.com/kv',
      ],
      [
        "two.md",
        3,
        "late",
        '"KV cache" is named before its source is linked at line 5, https://example.com/a',
      ],
      [
        "two.md",
        3,
        "late",
        '"KV cache" is named before its source is linked at line 7, https://example.com/b',
      ],
      ["hs.md", 5, "heading", "a link in a heading"],
    ]);
  });

  test("an owner that is a URL is linked like a page owner, and its late link is one hit", () => {
    const root = repo({});
    const page =
      "# T\n\nScaling law fits are noisy.\n\nThe [scaling law](https://example.com/scaling) paper.\n";
    expect(hitsOf(root, { "u.md": page })).toEqual([
      [
        "u.md",
        3,
        "late",
        '"scaling law" is named before its owner https://example.com/scaling is linked at line 5',
      ],
    ]);
  });

  test("an owner page reached through a symlinked directory is still its own page", () => {
    const root = repo({ "other/sub/kv.md": "# KV cache\n\nThe KV cache grows.\n" });
    mkdirSync(join(root, "docs"));
    symlinkSync(join(root, "other", "sub"), join(root, "docs", "sub"));
    const map =
      "| Concept | Aliases | Owner |\n| --- | --- | --- |\n| KV cache | - | sub/kv.md |\n";
    const owners = readOwners(map, join(root, "docs"), root);
    const page = {
      file: "docs/sub/kv.md",
      path: join(root, "other", "sub", "kv.md"),
      scan: scanPage("# KV cache\n\nThe KV cache grows.\n"),
    };
    expect(audit([page], owners, root)).toEqual([]);
  });

  test("a second body link to one owner or one URL is a duplicate; a fragment or trailing slash is the same destination, and a reference-style link counts like an inline one", () => {
    const root = repo({});
    const page = [
      "# T",
      "",
      "The [KV cache](kv.md) and again the [cache][k].",
      "",
      "A [paper](https://example.com/p/) and [it again](https://example.com/p#s).",
      "",
      "[k]: kv.md#top",
    ].join("\n");
    expect(hitsOf(root, { "d.md": page })).toEqual([
      ["d.md", 3, "duplicate", "a second link to kv.md, after the first at line 3"],
      ["d.md", 5, "duplicate", "a second link to https://example.com/p, after the first at line 5"],
    ]);
  });

  test("a links section is a hit, an inline comment or tag in its heading, a number before its name, or a colon after it notwithstanding", () => {
    const root = repo({});
    const page =
      "# T\n\nText.\n\n## References <!-- editorial note -->\n\n- [paper](https://example.com/p)\n\n## <b>See also</b>\n\n## Navigation\n\n## Further-reading\n\n## 8. References\n\n### 8.2 Sources\n\n## A) Bibliography\n\n## References:\n";
    expect(hitsOf(root, { "r.md": page })).toEqual([
      ["r.md", 5, "section", 'a "References" section'],
      ["r.md", 9, "section", 'a "See also" section'],
      ["r.md", 11, "section", 'a "Navigation" section'],
      ["r.md", 13, "section", 'a "Further-reading" section'],
      ["r.md", 15, "section", 'a "8. References" section'],
      ["r.md", 17, "section", 'a "8.2 Sources" section'],
      ["r.md", 19, "section", 'a "A) Bibliography" section'],
      ["r.md", 21, "section", 'a "References:" section'],
    ]);
  });

  test("every author-year citation whose own text carries no link is a hit at its line, in each of its forms, a table cell and a block with other links included; one that is a link's text, whose year is the link, or inside a code span, is not", () => {
    const root = repo({});
    const page = [
      "# T",
      "",
      "An introduction.",
      "Shown by (Smith et al., 2021) on a held-out set.",
      "",
      "Also shown (Jones and Lee, 2019; Park et al., 2022).",
      "",
      "Smith (2021) reports a gain, and Brown (2018) and Green et al. agree.",
      "",
      "See [the project](https://example.com/app); the [KV cache](kv.md) was analyzed by White et al., 2020.",
      "",
      "| Gain | Source |",
      "| --- | --- |",
      "| 21% | (Author et al., 2021) |",
      "",
      "Linked: [Smith et al., 2021](https://example.com/s) agrees, as does (Smith et al., [2021](https://example.com/s3)).",
      "",
      "Both ([Smith, 2021](https://example.com/s2); Jones, 2022) agree.",
      "",
      "Use `(Smith, 2021)` as the example.",
      "",
      "Reported by (Smith,",
      "2021) on the test set, and by Lee et",
      "al., 2019.",
      "",
      "Doubled  spaces: Smith  (2021) still cites.",
      "",
      "Two of one author: (Smith, 2021a) and (Smith, 2021b).",
      "",
      "Dates, not citations: London (1990s), Paris (2000s), sampling ended (June  2021) or (Jun 2021).",
      "",
      "A unit after a year is no suffix: Smith et al. 2020ms later.",
      "",
      "Month surnames cite: May (1976), (May, 1976), (March and Simon, 1958), (Anderson and May 1991), and May et al. (2021).",
      "",
      "Chaos (see [Lorenz 1963](https://example.com/l); May 1976; [Guckenheimer and Holmes 1983](https://example.com/g)).",
      "",
      "Chaos again (May 1976; [Guckenheimer and Holmes 1983](https://example.com/g2)), and (May 1976a) too.",
      "",
      "Following Smith (2021), [our implementation](code.md) uses a queue, and Lee (2020) `enqueue()` agrees.",
      "",
      "We used the method of Smith et al. ([2021](reports/2021.md) data only), as in Park et al. ([2022](https://example.com/p4)), Lee et al. ([2021**a**](https://example.com/p5)), and Cho et al. ([2019](https://example.com/p6); Kim, 2020).",
      "",
      "The year Smith et al. [2021](years/2021.md) was excluded, unlike Park et al. [2020](https://example.com/p7), and Lee et al. ([2018](https://example.com/p8), p. 4) agree; to Cho et al., [2019](https://example.com/p9) was the warmest.",
      "",
      "Per Lee et al., [2021](https://example.com/p10), [2022](https://example.com/p11) were hot; which did Kim et al. [2020](https://example.com/p12)? See (Smith et al., [2021](https://example.com/p13), p. 4).",
      "",
      "We followed Smith et al. [2024](years/2024.md), [2025](years/2025.md) were excluded (see Cho et al., [2021](https://example.com/p14), p. 4).",
      "",
      "(According to Lee et al., [2024](https://example.com/p15), [2025](https://example.com/p16) were hot.) " +
        "The method follows Park et al. ([2021](https://example.com/p17) and [2022](https://example.com/p18)), " +
        "as did Kim et al. ([2021](https://example.com/p19) and [2022](https://example.com/p20) data only).",
      "",
    ].join("\n");
    expect(hitsOf(root, { "c.md": page })).toEqual([
      ["c.md", 4, "citation", '"(Smith et al., 2021)" has no link of its own'],
      ["c.md", 6, "citation", '"(Jones and Lee, 2019; Park et al., 2022)" has no link of its own'],
      ["c.md", 8, "citation", '"Smith (2021)" has no link of its own'],
      ["c.md", 8, "citation", '"Brown (2018)" has no link of its own'],
      ["c.md", 8, "citation", '"Green et al." has no link of its own'],
      ["c.md", 10, "citation", '"White et al., 2020" has no link of its own'],
      ["c.md", 14, "citation", '"(Author et al., 2021)" has no link of its own'],
      ["c.md", 18, "citation", '"Jones, 2022" has no link of its own'],
      ["c.md", 22, "citation", '"(Smith, 2021)" has no link of its own'],
      ["c.md", 23, "citation", '"Lee et al., 2019" has no link of its own'],
      ["c.md", 26, "citation", '"Smith (2021)" has no link of its own'],
      ["c.md", 28, "citation", '"(Smith, 2021a)" has no link of its own'],
      ["c.md", 28, "citation", '"(Smith, 2021b)" has no link of its own'],
      ["c.md", 32, "citation", '"Smith et al." has no link of its own'],
      ["c.md", 34, "citation", '"May (1976)" has no link of its own'],
      ["c.md", 34, "citation", '"(May, 1976)" has no link of its own'],
      ["c.md", 34, "citation", '"(March and Simon, 1958)" has no link of its own'],
      ["c.md", 34, "citation", '"(Anderson and May 1991)" has no link of its own'],
      ["c.md", 34, "citation", '"May et al. (2021)" has no link of its own'],
      ["c.md", 36, "citation", '"May 1976" has no link of its own'],
      ["c.md", 38, "citation", '"May 1976" has no link of its own'],
      ["c.md", 38, "citation", '"(May 1976a)" has no link of its own'],
      ["c.md", 40, "citation", '"Smith (2021)" has no link of its own'],
      ["c.md", 40, "citation", '"Lee (2020)" has no link of its own'],
      ["c.md", 42, "citation", '"Smith et al." has no link of its own'],
      ["c.md", 42, "citation", '"Kim, 2020" has no link of its own'],
      ["c.md", 44, "citation", '"Smith et al." has no link of its own'],
      ["c.md", 44, "citation", '"Cho et al." has no link of its own'],
      ["c.md", 46, "citation", '"Lee et al." has no link of its own'],
      ["c.md", 48, "citation", '"Smith et al." has no link of its own'],
      ["c.md", 50, "citation", '"Lee et al." has no link of its own'],
      ["c.md", 50, "citation", '"Kim et al." has no link of its own'],
    ]);
  });

  test("a long grouped citation whose last entry is linked reads every other entry as a hit, with no backtracking blow-up", () => {
    const root = repo({});
    const group = Array.from({ length: 26 }, (_, i) => `Smith ${1990 + i}`).join("; ");
    const page = `# T\n\nSee (${group}; [Jones 2019](https://example.com/j)). Lee (2024) agrees.\n`;
    expect(hitsOf(root, { "g.md": page })).toEqual([
      ...Array.from({ length: 26 }, (_, i) => [
        "g.md",
        3,
        "citation",
        `"Smith ${1990 + i}" has no link of its own`,
      ]),
      ["g.md", 3, "citation", '"Lee (2024)" has no link of its own'],
    ]);
  });

  test("a bare web address in quotes, which the parser places on no line, stops nothing: the mention after it is read at its line, in a later paragraph or later in the same one", () => {
    const root = repo({});
    expect(
      hitsOf(root, {
        "www.md": '# T\n\nSee "www.example.com" for details.\n\nThe KV cache grows.\n',
        "same.md": '# T\n\nline 3\nSee "www.example.com" here.\nThe KV cache grows.\n',
        "hard.md": '# T\n\nIntro.  \nSee "www.example.com" for the KV cache.\n',
        "span.md": '# T\n\nUse `a\nb` and "www.example.com" for the KV cache.\n',
        "dest.md": '# T\n\n[page](\n  other.md) and "www.example.com" for the KV cache.\n',
      }),
    ).toEqual([
      ["www.md", 5, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      ["same.md", 5, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      ["hard.md", 4, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      ["span.md", 4, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
      ["dest.md", 4, "missing", '"KV cache" is named with no link on the page to its owner kv.md'],
    ]);
  });

  test("every term of the map is a trigger, on every page it is named on", () => {
    const root = repo({});
    const pages: Record<string, string> = {};
    for (let i = 0; i < 9; i++) pages[`p${i}.md`] = `# T\n\nPerplexity fell on page ${i}.\n`;
    expect(hitsOf(root, pages).map((h) => [h[0], h[2]])).toEqual(
      Object.keys(pages).map((file) => [file, "missing"]),
    );
  });
});

describe("the CLI", () => {
  test(
    "clean pages exit 0 on the ok line; hits exit 1 as page:line: kind: fact under --root, then the refused block, and the map itself is never a page",
    () => {
      const root = repo({
        "docs/kv.md": "# KV cache\n\nKeys and values.\n",
        "docs/plain.md": "# Plain\n\nNo concept here.\n",
        "docs/s.md": "# S\n\nThe KV cache grows.\n",
        "docs/owners.md": OWNERS,
      });
      const docs = join(root, "docs");
      const clean = runAudit(docs, "--owners", "owners.md", "kv.md", "plain.md", "owners.md");
      expect([clean.status, clean.stdout, clean.stderr]).toEqual([0, "ok: 2 pages clean\n", ""]);
      // Labels are relative to --root, not to the working directory.
      const found = runAudit(docs, "--owners", "owners.md", "--root", root, "s.md");
      expect([found.status, found.stdout, found.stderr]).toEqual([
        1,
        "",
        [
          'docs/s.md:3: missing: "KV cache" is named with no link on the page to its owner docs/kv.md',
          "refused: 1 hit",
          "next: fix each hit, or note why it stays",
          "",
        ].join("\n"),
      ]);
    },
    CLI_TIMEOUT,
  );

  test(
    "a directory names every page under it at any depth, in path order, less the map, hidden entries (a dot-named file or directory), node_modules, a directory named like a page, and a dangling symlink",
    () => {
      const root = repo({
        "docs/owners.md": OWNERS,
        "docs/kv.md": "# KV cache\n\nKeys and values.\n",
        "docs/a.md": "# A\n\nThe KV cache grows.\n",
        "docs/topics/cache/deep.md": "# Deep\n\nThe KV cache again.\n",
        "docs/archive.md/chapter.md": "# Chapter\n\nThe KV cache once more.\n",
        "docs/.drafts/hidden.md": "# Hidden\n\nThe KV cache.\n",
        "docs/.scratch.md": "# Scratch\n\nThe KV cache.\n",
        "docs/node_modules/dep/README.md": "# Dep\n\nThe KV cache.\n",
        "docs/notes.txt": "The KV cache.\n",
      });
      // A dangling symlink named like a page is no file, so it is skipped rather than read.
      symlinkSync("missing.md", join(root, "docs", "gone.md"));
      const result = runAudit(root, "--owners", "docs/owners.md", "docs");
      expect([result.status, result.stdout, result.stderr]).toEqual([
        1,
        "",
        [
          'docs/a.md:3: missing: "KV cache" is named with no link on the page to its owner docs/kv.md',
          'docs/archive.md/chapter.md:3: missing: "KV cache" is named with no link on the page to its owner docs/kv.md',
          'docs/topics/cache/deep.md:3: missing: "KV cache" is named with no link on the page to its owner docs/kv.md',
          "refused: 3 hits",
          "next: fix each hit, or note why it stays",
          "",
        ].join("\n"),
      ]);
    },
    CLI_TIMEOUT,
  );

  test(
    "a concept with no term long enough to match is a warning on stderr naming the map, and the run goes on",
    () => {
      const root = repo({
        "a.md": "# A\n\nPlain.\n",
        "short.md": "| Concept | Aliases | Owner |\n| --- | --- | --- |\n| d | - | dims.md |\n",
      });
      const result = runAudit(root, "--owners", "short.md", "a.md");
      expect([result.status, result.stdout, result.stderr]).toEqual([
        0,
        "ok: 1 page clean\n",
        'warning: "d" in short.md has no term long enough to match\n',
      ]);
    },
    CLI_TIMEOUT,
  );

  test(
    "--help prints the help whole on stdout and exits 0",
    () => {
      const result = runAudit(repo({}), "--help");
      expect([result.status, result.stdout, result.stderr]).toEqual([0, HELP, ""]);
    },
    CLI_TIMEOUT,
  );

  const noPage = () =>
    usage(
      "no page to audit",
      "a directory names every .md under it, less hidden entries, node_modules, and the map",
    );
  test.each<[string, string[], (root: string) => string]>([
    ["no --owners", ["a.md"], () => usage("--owners is required")],
    ["no pages", ["--owners", "owners.md"], () => usage("a page is required")],
    ["only the map as a page", ["--owners", "owners.md", "owners.md"], noPage],
    ["a directory with no page", ["--owners", "owners.md", "empty"], noPage],
    [
      "an unknown option",
      ["--owners", "owners.md", "--papers", "a.md"],
      () => usage("Unknown option '--papers'"),
    ],
    [
      "a --root that is not a directory",
      ["--owners", "owners.md", "--root", "a.md", "a.md"],
      (root) => usage(`--root ${join(root, "a.md")} is not a directory`),
    ],
    [
      "a map that does not exist",
      ["--owners", "none.md", "a.md"],
      (root) => usage(`--owners ${join(root, "none.md")} is not a readable file`),
    ],
    // A path through a regular file is ENOTDIR to the filesystem, and nothing is at it all the same.
    [
      "a map named through a file",
      ["--owners", "a.md/none.md", "a.md"],
      (root) => usage(`--owners ${join(root, "a.md", "none.md")} is not a readable file`),
    ],
    [
      "a --root named through a file",
      ["--owners", "owners.md", "--root", "a.md/sub", "a.md"],
      (root) => usage(`--root ${join(root, "a.md", "sub")} is not a directory`),
    ],
  ])(
    "%s exits 2 on the usage block: the fact, the synopsis, and the way to the help, never the flag table",
    (_name, args, expected) => {
      const root = repo({ "a.md": "# A\n\nPlain.\n", "docs/x.md": "", "empty/notes.txt": "" });
      const result = runAudit(root, ...args);
      expect([result.status, result.stdout, result.stderr]).toEqual([2, "", expected(root)]);
    },
    CLI_TIMEOUT,
  );

  test.each([
    [
      "a map that names no owner",
      ["--owners", "a.md", "docs/x.md"],
      [
        "broken: a.md names no owner",
        "  an owner map is a table with Concept and Owner columns",
        "  a row whose Owner cell is blank or dashes names none",
        "next: point --owners at the owner map",
        "",
      ].join("\n"),
    ],
    [
      "a page that does not exist",
      ["--owners", "owners.md", "none.md"],
      "broken: none.md is not a readable file\nnext: name a page that exists, or a directory of pages\n",
    ],
    // A page path through a file, or a file named with a trailing slash, keeps the runtime's ENOTDIR:
    // the audit never reads `a.md/` as `a.md`.
    [
      "a page named through a file",
      ["--owners", "owners.md", "a.md/none.md"],
      "broken: ENOTDIR: not a directory, stat 'a.md/none.md'\nnext: fix what the error names, then rerun\n",
    ],
    [
      "a page named with a trailing slash",
      ["--owners", "owners.md", "a.md/"],
      "broken: ENOTDIR: not a directory, stat 'a.md/'\nnext: fix what the error names, then rerun\n",
    ],
  ])(
    "%s exits 2 on the broken block",
    (_name, args, expected) => {
      const root = repo({ "a.md": "# A\n\nPlain.\n", "docs/x.md": "" });
      const result = runAudit(root, ...args);
      expect([result.status, result.stdout, result.stderr]).toEqual([2, "", expected]);
    },
    CLI_TIMEOUT,
  );
});
