import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BASE,
  BINARY,
  blobOf,
  CLEAN_COMMITS,
  CORP,
  type Commit,
  closingBlock,
  DIFF,
  EMAIL,
  EXIT_BROKEN,
  EXIT_CLEAN,
  EXIT_HITS,
  FIXTURE_FLAGS,
  FIXTURE_PATH,
  type Fixture,
  HEAD,
  hitLines,
  json,
  KIND_LINE,
  lines,
  MERGE_BASE,
  NEXT,
  needleFile,
  OTHER,
  OTHER_PATH,
  PR_FLAGS,
  PROFILE,
  PROFILE_FIXTURE,
  type PrSpec,
  patch,
  piiGrepHarness,
  prRoutes,
  RAW,
  REAL_NAME,
  REPO,
  type Route,
  run,
  SHA_A,
  SHA_B,
  SHA_C,
  SHA_M,
  served,
  shaLine,
  tag,
  utf16,
  ZOE,
} from "./harness";

// The --pr form: every source read through gh's API, the shim serving each route.

const { shim } = piiGrepHarness();

const OTHER_FIXTURE: Fixture = {
  name: OTHER,
  old: '{\n  "id": 55555\n}\n',
  new: '{\n  "id": 55555,\n  "note": "kept"\n}\n',
};

describe("--pr", () => {
  test("the repository's own links in a review are no hit on its owner's handle, by the name the pull request's base gives and not --repo's, while a link under its old name and a bare mention stay hits", () => {
    const gh = shim();
    const links = [1, 2, 3].map(
      (n) => `- [finding ${n}](https://github.com/octo/renamed/pull/42#discussion_r${n})`,
    );
    gh.route(
      prRoutes({
        baseRepo: "octo/renamed",
        commits: CLEAN_COMMITS,
        reviews: [
          {
            id: 5,
            body: [...links, "- [old](https://github.com/octo/example/pull/1)", "cc @octo"].join(
              "\n",
            ),
          },
        ],
      }),
    );
    const needles = needleFile(gh.dir, [["handle", "octo"]]);
    const result = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect([result.code, hitLines(result.stdout)]).toEqual([
      EXIT_HITS,
      [
        `review 5:4: ${tag("handle", "octo")}: - [old](https://github.com/octo/example/pull/1)`,
        `review 5:5: ${tag("handle", "octo")}: cc @octo`,
      ],
    ]);
    expect(closingBlock(result.stdout)).toContain(
      "\n  repository octo/renamed, its own coordinate no hit\n",
    );
  });

  test("a clean PR: every source is read once through gh, an issue comment without a body reads as empty, nothing matches, exit 0", () => {
    const gh = shim();
    const routes = prRoutes({
      commits: CLEAN_COMMITS,
      reviews: [{ id: 5, body: "LGTM" }],
      reviewComments: [{ id: 7, body: "nit: a comma" }],
      issueComments: [{ id: 9, body: "ci: all green" }, { id: 10 }],
      commitComments: { [SHA_B]: [{ id: 11, body: "noted" }] },
    });
    gh.route(routes);
    const needles = needleFile(gh.dir);
    const result = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(result).toEqual({
      code: EXIT_CLEAN,
      stdout: `ok: no hits\n  14 lines from 11 sources: 1 title, 1 body, 2 commits, 2 diffs, 1 review, 4 comments\n  3 needles\n${KIND_LINE}\n${shaLine(needles)}\n`,
      stderr: "",
    });
    expect(served(gh).sort()).toEqual(Object.keys(routes).sort());
    expect(
      gh.calls().find((call) => call.at(-1)?.endsWith("pulls/42/commits?per_page=100")),
    ).toEqual(["api", "--paginate", "--slurp", `repos/${REPO}/pulls/42/commits?per_page=100`]);
  });

  test("an issue comment whose body is null is a failed read, since the schema lets the field be absent, never null: exit 3 naming the comment", () => {
    const gh = shim();
    gh.route(prRoutes({ commits: CLEAN_COMMITS, issueComments: [{ id: 9, body: null }] }));
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("broken: body is null in the reply\n  from comment 9\n");
  });

  test("without --repo the endpoints name {owner}/{repo} for gh to resolve", () => {
    const gh = shim();
    gh.route(prRoutes({ repo: "{owner}/{repo}", commits: CLEAN_COMMITS }));
    const result = run(["--pr", "42", "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(gh.calls()[0]).toEqual(["api", "repos/{owner}/{repo}/pulls/42"]);
  });

  test("a needle in a commit's own added line that the next commit removed is a hit the net diff lost, as is one in any comment, as is a rename's quoted destination", () => {
    const gh = shim();
    gh.route(
      prRoutes({
        commits: [
          {
            sha: SHA_A,
            message: "add a contact\n",
            patch: patch("docs/page.md", ["contact: Real Name"]),
          },
          {
            sha: SHA_B,
            message: "drop the contact\n",
            patch: patch("docs/page.md", [], ["contact: Real Name"]),
            parents: [SHA_A],
          },
          {
            sha: SHA_C,
            message: "rename the page\n",
            patch: [
              'diff --git a/docs/page.md "b/docs/Zo\\303\\253 real.name@example.net.md"',
              "similarity index 100%",
              "rename from docs/page.md",
              'rename to "docs/Zo\\303\\253 real.name@example.net.md"',
              "",
            ].join("\n"),
            parents: [SHA_B],
            moved: [`docs/${ZOE} real.name@example.net.md`],
          },
        ],
        reviews: [{ id: 5, body: "LGTM" }],
        reviewComments: [{ id: 7, body: "this figure came from ExampleCorp" }],
        issueComments: [{ id: 9, body: "ci: all green" }],
        commitComments: { [SHA_B]: [{ id: 11, body: "noted" }] },
      }),
    );
    const needles = needleFile(gh.dir);
    const result = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `diff ${SHA_A}:5: ${REAL_NAME}: +contact: Real Name`,
      `diff ${SHA_C}:4: ${EMAIL}: rename to docs/${ZOE} real.name@example.net.md`,
      `comment 7:1: ${CORP}: this figure came from ExampleCorp`,
      "refused: 3 hits",
      "  13 lines from 12 sources: 1 title, 1 body, 3 commits, 3 diffs, 1 review, 3 comments",
      "  3 needles",
      KIND_LINE,
      shaLine(needles),
      NEXT,
    ]);
  });

  test("a quoted path in an API patch keeps its literal characters and unescapes a quote: a rename to a name with both is a hit under its decoded name", () => {
    const gh = shim();
    const name = 'docs/\u4e2d"report.txt';
    // The sample holds one quote; replaceAll escapes every one all the same, as git's quoting does.
    const quotedName = `"${name.replaceAll('"', '\\"')}"`;
    const patch = [
      `diff --git a/docs/page.md ${quotedName.replace('"docs/', '"b/docs/')}`,
      "similarity index 100%",
      "rename from docs/page.md",
      `rename to ${quotedName}`,
      "",
    ].join("\n");
    gh.route(prRoutes({ commits: [{ sha: SHA_A, message: "rename\n", patch, moved: [name] }] }));
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir, ["\u4e2d"])], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)[0]).toBe(
      `diff ${SHA_A}:4: ${tag("name", "\u4e2d")}: rename to ${name}`,
    );
  });

  test("the API's binary marker on a path that ends in ' and /dev/null' is no deletion: the deleted file mode header decides, and the post-image is read whole", () => {
    const gh = shim();
    const path = "notes and /dev/null";
    const patch = [
      `diff --git a/${path} b/${path}`,
      "index 0000000..d12aaf4 100644",
      `Binary files a/${path} and b/${path} differ`,
      "",
    ].join("\n");
    const api = (endpoint: string) => `repos/${REPO}/${endpoint}`;
    gh.route({
      ...prRoutes({ commits: [{ sha: SHA_A, message: "notes\n", patch }] }),
      [api(`git/commits/${SHA_A}`)]: json({ tree: { sha: "root-a" } }),
      [api("git/trees/root-a")]: json({
        tree: [{ path: "notes and ", mode: "040000", type: "tree", sha: "t1" }],
      }),
      [api("git/trees/t1")]: json({
        tree: [{ path: "dev", mode: "040000", type: "tree", sha: "t2" }],
      }),
      [api("git/trees/t2")]: json({
        tree: [{ path: "null", mode: "100644", type: "blob", sha: "blob-null" }],
      }),
      [`${api("git/blobs/blob-null")} ${RAW}`]: {
        stdout: Buffer.from("contact: ExampleCorp\n", "utf16le").toString("latin1"),
      },
    });
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `diff ${SHA_A}:0: ${utf16("name", "ExampleCorp", "LE")}: ${path}, a binary file not read as text`,
    );
  });

  test("two files the API marks binary whose blobs are text are each read whole and each reported under its own path: the same first line number never merges them", () => {
    const gh = shim();
    const marked = (path: string) =>
      [
        `diff --git a/${path} b/${path}`,
        "index 0000000..d12aaf4 100644",
        `Binary files a/${path} and b/${path} differ`,
      ].join("\n");
    const api = (endpoint: string) => `repos/${REPO}/${endpoint}`;
    gh.route({
      ...prRoutes({
        commits: [
          { sha: SHA_A, message: "two\n", patch: `${marked("a.txt")}\n${marked("b.txt")}\n` },
        ],
      }),
      [api(`git/commits/${SHA_A}`)]: json({ tree: { sha: "root-two" } }),
      [api("git/trees/root-two")]: json({
        tree: [
          { path: "a.txt", mode: "100644", type: "blob", sha: "blob-a" },
          { path: "b.txt", mode: "100644", type: "blob", sha: "blob-b" },
        ],
      }),
      [`${api("git/blobs/blob-a")} ${RAW}`]: { stdout: "port 8080\n" },
      [`${api("git/blobs/blob-b")} ${RAW}`]: { stdout: "contact: ExampleCorp\n" },
    });
    const result = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir, [["figure", "8080"], "ExampleCorp"])],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `diff ${SHA_A}:a.txt:1: ${tag("figure", "8080")}: port 8080`,
    );
    expect(lines(result.stdout)).toContain(`diff ${SHA_A}:b.txt:1: ${CORP}: contact: ExampleCorp`);
  });

  test("a review comment is read as UTF-16 too: ASCII whose byte pairs spell the needle is a hit at line 0 naming the comment", () => {
    const gh = shim();
    gh.route(
      prRoutes({ commits: CLEAN_COMMITS, reviewComments: [{ id: 7, body: "Name the folder" }] }),
    );
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir, ["\u614e"])], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `comment 7:0: ${utf16("name", "\u614e", "LE")}: read whole as UTF-16`,
    );
  });

  test("a submodule moved alone publishes its path and reads no blob: the patch carries no mode, and the tree's mode 160000 says so", () => {
    const gh = shim();
    const api = (endpoint: string) => `repos/${REPO}/${endpoint}`;
    const patch = [
      "diff --git a/sub b/ExampleCorp-module",
      "similarity index 100%",
      "rename from sub",
      "rename to ExampleCorp-module",
      "",
    ].join("\n");
    gh.route({
      ...prRoutes({ commits: [{ sha: SHA_A, message: "move the module\n", patch }] }),
      [api(`git/commits/${SHA_A}`)]: json({ tree: { sha: "root-sub" } }),
      [api("git/trees/root-sub")]: json({
        tree: [{ path: "ExampleCorp-module", mode: "160000", type: "commit", sha: SHA_B }],
      }),
    });
    const result = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir, ["ExampleCorp"])],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `diff ${SHA_A}:4: ${CORP}: rename to ExampleCorp-module`,
    );
    expect(result.stdout).not.toContain("not read");
  });

  test("a rename or a copy with no hunk on the API reads its destination's post-image: a BOM-less UTF-16 blob under either header is counted and its needle met at line 0", () => {
    for (const verb of ["rename", "copy"]) {
      const gh = shim();
      const patch = [
        "diff --git a/draft.txt b/public.txt",
        "similarity index 100%",
        `${verb} from draft.txt`,
        `${verb} to public.txt`,
        "",
      ].join("\n");
      gh.route({
        ...prRoutes({
          commits: [{ sha: SHA_A, message: `${verb} the draft\n`, patch, moved: ["public.txt"] }],
        }),
        [`repos/${REPO}/git/blobs/blob-${SHA_A.slice(0, 4)}-public.txt ${RAW}`]: {
          stdout: Buffer.from("ExampleCorp\n", "utf16le").toString("latin1"),
        },
      });
      const result = run(
        [...PR_FLAGS, "--needles", needleFile(gh.dir, ["ExampleCorp"])],
        gh.dir,
        gh.env,
      );
      expect({ verb, code: result.code }).toEqual({ verb, code: EXIT_HITS });
      expect(lines(result.stdout)).toContain(
        `diff ${SHA_A}:0: ${utf16("name", "ExampleCorp", "LE")}: public.txt, a binary file not read as text`,
      );
      expect(closingBlock(result.stdout)).toContain(
        `\n  binary file not read: ${SHA_A}:public.txt\n`,
      );
    }
  });

  test("every raw read through gh (a diff, a blob, a fixture at either end) asks for escape sequences, since gh (2.97 and later) refuses a text body holding ESC otherwise: an ISO-2022-JP page renamed alone is read and its path published", () => {
    const gh = shim();
    const patch = [
      "diff --git a/page.txt b/ISO-2022-JP.txt",
      "similarity index 100%",
      "rename from page.txt",
      "rename to ISO-2022-JP.txt",
      "",
    ].join("\n");
    gh.route({
      ...prRoutes({
        commits: [{ sha: SHA_A, message: "rename the page\n", patch, moved: ["ISO-2022-JP.txt"] }],
        fixtures: [PROFILE_FIXTURE],
      }),
      [`repos/${REPO}/git/blobs/blob-${SHA_A.slice(0, 4)}-ISO-2022-JP.txt ${RAW}`]: {
        stdout: "\u001b$B$O$l$R$[$U\u001b(B\n",
      },
    });
    const result = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir, ["ISO-2022-JP"]), ...FIXTURE_FLAGS],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      `diff ${SHA_A}:4: ${tag("name", "ISO-2022-JP")}: rename to ISO-2022-JP.txt`,
    );
    const raw = gh.calls().filter((call) => call.includes("-H"));
    for (const end of [MERGE_BASE, HEAD])
      expect(
        raw.some((call) => call.at(-1) === `repos/${REPO}/git/blobs/${blobOf(end, PROFILE)}`),
      ).toBe(true);
    expect(raw.length).toBeGreaterThan(3);
    for (const call of raw) expect(call.slice(0, 2)).toEqual(["api", "--allow-escape-sequences"]);
  });

  test("colors the caller forces never reach a reply: every child runs with NO_COLOR set and CLICOLOR_FORCE and GH_FORCE_TTY cleared, since gh honors them through a pipe and colored JSON parses as nothing", () => {
    const gh = shim();
    gh.route(prRoutes({ commits: CLEAN_COMMITS }));
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, {
      ...gh.env,
      CLICOLOR_FORCE: "1",
      GH_FORCE_TTY: "1",
    });
    expect(result.code).toBe(EXIT_CLEAN);
    expect(JSON.parse(readFileSync(join(gh.dir, "env.json"), "utf8"))).toEqual({
      NO_COLOR: "1",
      CLICOLOR_FORCE: "0",
    });
  });

  test("each conversation source carries its text to the matcher: the title, the body, a review, an issue comment, and a commit comment, each alone holding the needle, is the one hit, named", () => {
    const cases: [string, Partial<PrSpec>][] = [
      [`title:1: ${CORP}: a title for ExampleCorp`, { title: "a title for ExampleCorp" }],
      [`body:1: ${CORP}: a body for ExampleCorp`, { body: "a body for ExampleCorp" }],
      [
        `review 5:1: ${CORP}: a review for ExampleCorp`,
        { reviews: [{ id: 5, body: "a review for ExampleCorp" }] },
      ],
      [
        `comment 9:1: ${CORP}: an issue comment for ExampleCorp`,
        { issueComments: [{ id: 9, body: "an issue comment for ExampleCorp" }] },
      ],
      [
        `comment 11:1: ${CORP}: a commit comment for ExampleCorp`,
        { commitComments: { [SHA_A]: [{ id: 11, body: "a commit comment for ExampleCorp" }] } },
      ],
    ];
    for (const [expected, spec] of cases) {
      const gh = shim();
      gh.route(prRoutes({ commits: CLEAN_COMMITS, ...spec }));
      const result = run(
        [...PR_FLAGS, "--needles", needleFile(gh.dir, ["ExampleCorp"])],
        gh.dir,
        gh.env,
      );
      expect({ expected, code: result.code }).toEqual({ expected, code: EXIT_HITS });
      expect(hitLines(result.stdout)).toEqual([expected]);
    }
  });

  test("a name gh may respell is a stop through the API, never a guess: ESC, NEL, or a literal \\u001b stops, an entry reading like a respelling stops, two entries alike stop, a plain name or a printable escape reads", () => {
    const api = (endpoint: string) => `repos/${REPO}/${endpoint}`;
    const cases: [string, string, string, string][] = [
      ['"f\\033x"', "f^[x", "holds a character gh may respell", ""],
      ['"n\\302\\205x"', "n^Ex", "holds a character gh may respell", ""],
      ['"f\\\\u001bx"', "f\\^[x", "holds a character gh may respell", ""],
      ["f^[x", "f^[x", "may be gh's respelling of another name", ""],
      ["plain.txt", "plain.txt", "", "plain.txt"],
      ['"f\\\\u0041"', "f\\u0041", "", '"f\\\\u0041"'],
      ['"f\\\\u00e9"', "f\\u00e9", "", '"f\\\\u00e9"'],
      ['"f\\\\u001Bx"', "f\\^[x", "holds a character gh may respell", ""],
      ["f^?", "f^?", "", "f^?"],
      ['"f\\\\^2"', "f\\^2", "", '"f\\\\^2"'],
    ];
    for (const [destination, delivered, stop, label] of cases) {
      const gh = shim();
      const header = destination.startsWith('"')
        ? `"b/${destination.slice(1)}`
        : `b/${destination}`;
      const patch = [
        `diff --git a/draft.txt ${header}`,
        "similarity index 100%",
        "rename from draft.txt",
        `rename to ${destination}`,
        "",
      ].join("\n");
      gh.route({
        ...prRoutes({ commits: [{ sha: SHA_A, message: "rename\n", patch }] }),
        [api(`git/commits/${SHA_A}`)]: json({ tree: { sha: "root-gh" } }),
        [api("git/trees/root-gh")]: json({
          tree: [{ path: delivered, mode: "100644", type: "blob", sha: "blob-moved" }],
        }),
        [`${api("git/blobs/blob-moved")} ${RAW}`]: {
          stdout: Buffer.from("ExampleCorp\n", "utf16le").toString("latin1"),
        },
      });
      const result = run(
        [...PR_FLAGS, "--needles", needleFile(gh.dir, ["ExampleCorp"])],
        gh.dir,
        gh.env,
      );
      if (stop === "") {
        expect({ destination, code: result.code }).toEqual({ destination, code: EXIT_HITS });
        expect(lines(result.stdout)).toContain(
          `diff ${SHA_A}:0: ${utf16("name", "ExampleCorp", "LE")}: ${label}, a binary file not read as text`,
        );
      } else {
        expect({ destination, code: result.code }).toEqual({ destination, code: EXIT_BROKEN });
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain(stop);
        expect(result.stderr).toContain("read the change locally with --range");
      }
    }

    const gh = shim();
    const patch = [
      "diff --git a/draft.txt b/twin.txt",
      "similarity index 100%",
      "rename from draft.txt",
      "rename to twin.txt",
      "",
    ].join("\n");
    gh.route({
      ...prRoutes({ commits: [{ sha: SHA_A, message: "rename\n", patch }] }),
      [api(`git/commits/${SHA_A}`)]: json({ tree: { sha: "root-twins" } }),
      [api("git/trees/root-twins")]: json({
        tree: [
          { path: "twin.txt", mode: "100644", type: "blob", sha: "blob-one" },
          { path: "twin.txt", mode: "100644", type: "blob", sha: "blob-two" },
        ],
      }),
    });
    const twins = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir, ["ExampleCorp"])],
      gh.dir,
      gh.env,
    );
    expect(twins.code).toBe(EXIT_BROKEN);
    expect(twins.stderr).toContain(`twin.txt: twin.txt names 2 entries at ${SHA_A.slice(0, 7)}\n`);
    expect(twins.stderr).toContain("read the change locally with --range");
  });

  test("a merge commit's own added lines are read against its first parent through the compare endpoint", () => {
    const gh = shim();
    gh.route(
      prRoutes({
        commits: [
          { sha: SHA_A, message: "add the page\n", patch: patch("docs/page.md", ["# Page"]) },
          {
            sha: SHA_M,
            message: "merge main\n",
            patch: patch("docs/page.md", ["contact: Real Name"]),
            parents: [SHA_A, SHA_C],
          },
        ],
      }),
    );
    const needles = needleFile(gh.dir);
    const result = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `diff ${SHA_M}:5: ${REAL_NAME}: +contact: Real Name`,
      "refused: 1 hit",
      "  8 lines from 6 sources: 1 title, 1 body, 2 commits, 2 diffs",
      "  3 needles",
      KIND_LINE,
      shaLine(needles),
      NEXT,
    ]);
    const endpoints = served(gh);
    expect(endpoints).toContain(`repos/${REPO}/compare/${SHA_A}...${SHA_M} ${DIFF}`);
    expect(endpoints).toContain(`repos/${REPO}/commits/${SHA_A} ${DIFF}`);
    expect(endpoints).not.toContain(`repos/${REPO}/commits/${SHA_M} ${DIFF}`);
  });

  test("a figure of the old fixture at the merge base riding on an unchanged line of the new fixture is a hit, both files read by tree entry and blob", () => {
    const gh = shim();
    gh.route(prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE] }));
    const needles = needleFile(gh.dir);
    const result = run([...PR_FLAGS, "--needles", needles, ...FIXTURE_FLAGS], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `fixture ${FIXTURE_PATH}:3: ${tag("figure", "12345")}:   "count": 12345,`,
      `fixture ${FIXTURE_PATH}:4: ${tag("figure", "2026")}:   "year": 2026`,
      "refused: 2 hits",
      "  15 lines from 7 sources: 1 title, 1 body, 2 commits, 2 diffs, 1 fixture",
      "  6 needles, 3 from 1 old fixture",
      KIND_LINE,
      shaLine(needles),
      NEXT,
    ]);
    const endpoints = served(gh);
    expect(endpoints).toContain(`repos/${REPO}/compare/${BASE}...${HEAD}`);
    expect(endpoints).toContain(`repos/${REPO}/git/commits/${MERGE_BASE}`);
    expect(endpoints).toContain(`repos/${REPO}/git/blobs/${blobOf(MERGE_BASE, PROFILE)} ${RAW}`);
    expect(endpoints).toContain(`repos/${REPO}/git/blobs/${blobOf(HEAD, PROFILE)} ${RAW}`);
  });

  test("two --fixture flags: each old file adds its figures and each new file is read whole", () => {
    const gh = shim();
    gh.route(prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE, OTHER_FIXTURE] }));
    const needles = needleFile(gh.dir);
    const result = run(
      [...PR_FLAGS, "--needles", needles, ...FIXTURE_FLAGS, "--fixture", OTHER_PATH],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `fixture ${FIXTURE_PATH}:3: ${tag("figure", "12345")}:   "count": 12345,`,
      `fixture ${FIXTURE_PATH}:4: ${tag("figure", "2026")}:   "year": 2026`,
      `fixture ${OTHER_PATH}:2: ${tag("figure", "55555")}:   "id": 55555,`,
      "refused: 3 hits",
      "  19 lines from 8 sources: 1 title, 1 body, 2 commits, 2 diffs, 2 fixtures",
      "  7 needles, 4 from 2 old fixtures",
      KIND_LINE,
      shaLine(needles),
      NEXT,
    ]);
  });

  test("a long source census wraps under 100 columns, the continuation indented under the lead", () => {
    const gh = shim();
    const commits: Commit[] = Array.from({ length: 10 }, (_, i) => ({
      sha: (i + 1).toString(16).padStart(2, "0").repeat(20),
      message: `chore: step ${i + 1}\n`,
      patch: patch(`docs/step-${i + 1}.md`, [`# Step ${i + 1}`]),
    }));
    gh.route(
      prRoutes({
        commits,
        reviews: [
          { id: 5, body: "LGTM" },
          { id: 6, body: "LGTM" },
        ],
        issueComments: Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, body: "noted" })),
        fixtures: [PROFILE_FIXTURE, OTHER_FIXTURE],
      }),
    );
    const result = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir), ...FIXTURE_FLAGS, "--fixture", OTHER_PATH],
      gh.dir,
      gh.env,
    );
    expect([result.code, result.stderr]).toEqual([EXIT_HITS, ""]);
    const block = lines(closingBlock(result.stdout));
    expect(block.slice(0, 3)).toEqual([
      "refused: 3 hits",
      expect.stringMatching(
        /^ {2}53 lines from 36 sources: 1 title, 1 body, 10 commits, 10 diffs, 2 reviews, 10 comments,$/,
      ),
      "    2 fixtures",
    ]);
    for (const line of block) expect(line.length).toBeLessThan(100);
  });

  test("an old fixture with no figure is named in the closing block, since the page sends that replacement to a read by eye", () => {
    const gh = shim();
    const plain: Fixture = {
      name: "plain.json",
      old: '{\n  "note": "none"\n}\n',
      new: '{\n  "note": "kept"\n}\n',
    };
    gh.route(prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE, plain] }));
    const needles = needleFile(gh.dir);
    const result = run(
      [
        ...PR_FLAGS,
        "--needles",
        needles,
        ...FIXTURE_FLAGS,
        "--fixture",
        "tests/fixtures/plain.json",
      ],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(closingBlock(result.stdout)).toBe(
      [
        "refused: 2 hits",
        "  18 lines from 8 sources: 1 title, 1 body, 2 commits, 2 diffs, 2 fixtures",
        "  6 needles, 3 from 2 old fixtures",
        KIND_LINE,
        shaLine(needles),
        "  no figure in tests/fixtures/plain.json",
        NEXT,
        "",
      ].join("\n"),
    );
  });

  test("a fixture path whose tree entry is a directory or a symlink is a stop: exit 3, nothing of it is grepped", () => {
    for (const oldMode of ["040000", "120000"]) {
      const gh = shim();
      gh.route(prRoutes({ commits: CLEAN_COMMITS, fixtures: [{ ...PROFILE_FIXTURE, oldMode }] }));
      const result = run(
        [...PR_FLAGS, "--needles", needleFile(gh.dir), ...FIXTURE_FLAGS],
        gh.dir,
        gh.env,
      );
      expect(result.code).toBe(EXIT_BROKEN);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        `${FIXTURE_PATH} at ${MERGE_BASE.slice(0, 7)} is a mode ${oldMode} entry, not a regular file`,
      );
      expect(served(gh)).not.toContain(
        `repos/${REPO}/git/blobs/${blobOf(MERGE_BASE, PROFILE)} ${RAW}`,
      );
    }
  });

  test("a listing short of the count the PR object carries, or repeating a commit, is a stop: exit 3 and no verdict", () => {
    const cases: readonly [string, PrSpec, string][] = [
      [
        "commits",
        { commits: CLEAN_COMMITS, counts: { commits: 3 } },
        "pull request 42 lists 2 of its 3 commits",
      ],
      [
        "issue comments",
        {
          commits: CLEAN_COMMITS,
          issueComments: [{ id: 9, body: "one" }],
          counts: { comments: 2 },
        },
        "pull request 42 lists 1 of its 2 issue comments",
      ],
      [
        "review comments",
        { commits: CLEAN_COMMITS, reviewComments: [], counts: { review_comments: 1 } },
        "pull request 42 lists 0 of its 1 review comment",
      ],
      [
        "a repeated commit",
        { commits: [CLEAN_COMMITS[0] as Commit, CLEAN_COMMITS[0] as Commit] },
        "the commit listing of pull request 42 repeats a sha",
      ],
    ];
    for (const [name, spec, message] of cases) {
      const gh = shim();
      gh.route(prRoutes(spec));
      const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
      expect({ name, code: result.code, stdout: result.stdout }).toEqual({
        name,
        code: EXIT_BROKEN,
        stdout: "",
      });
      expect(result.stderr).toContain(message);
    }
  });

  test("a failed read, a required body missing, or a reply that is not JSON, is a stop: exit 3 and no verdict, whichever read it was", () => {
    const gh = shim();
    const broken = prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE] });
    broken[`repos/${REPO}/pulls/42/reviews?per_page=100`] = {
      exit: 1,
      stderr: "gh: HTTP 502: Bad Gateway\n",
    };
    gh.route(broken);
    const reviews = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(reviews.code).toBe(EXIT_BROKEN);
    expect(reviews.stdout).toBe("");
    expect(reviews.stderr).toContain("HTTP 502");

    const missing = prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE] });
    missing[`repos/${REPO}/git/commits/${MERGE_BASE}`] = {
      exit: 1,
      stderr: "gh: HTTP 404: Not Found\n",
    };
    gh.route(missing);
    const fixture = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir), ...FIXTURE_FLAGS],
      gh.dir,
      gh.env,
    );
    expect(fixture.code).toBe(EXIT_BROKEN);
    expect(fixture.stdout).toBe("");
    expect(fixture.stderr).toContain("HTTP 404");

    const gh2 = shim();
    gh2.route(prRoutes({ commits: CLEAN_COMMITS, reviews: [{ id: 5 }] }));
    const noBody = run([...PR_FLAGS, "--needles", needleFile(gh2.dir)], gh2.dir, gh2.env);
    expect(noBody.code).toBe(EXIT_BROKEN);
    expect(noBody.stdout).toBe("");
    expect(noBody.stderr).toContain("broken: no body in the reply\n  from review 5\n");

    const html = prRoutes({ commits: CLEAN_COMMITS });
    html[`repos/${REPO}/pulls/42`] = { stdout: "<html>a sign-in page</html>" };
    gh.route(html);
    const notJson = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(notJson.code).toBe(EXIT_BROKEN);
    expect(notJson.stdout).toBe("");
    expect(notJson.stderr).toContain("broken: a reply is not JSON\n  from pull request 42\n");
  });

  test("a file the API's diff marks binary is classed on its post-image blob: binary counted with its name published, BOM-less UTF-16 counted and its needle met whole, text read whole by file line, a deletion counting nothing", () => {
    const gh = shim();
    const marked = (sides: string, mode?: string) =>
      [
        "diff --git a/notes.txt b/notes.txt",
        ...(mode === undefined ? [] : [mode]),
        "index 0000000..d12aaf4",
        `Binary files ${sides} differ`,
        "",
      ].join("\n");
    const added = marked("/dev/null and b/notes.txt", "new file mode 100644");
    const routes = (blob: Route, patch = added): Record<string, Route> => ({
      ...prRoutes({ commits: [{ sha: SHA_A, message: "notes\n", patch }] }),
      [`repos/${REPO}/git/commits/${SHA_A}`]: json({ tree: { sha: "root-a" } }),
      [`repos/${REPO}/git/trees/root-a`]: json({
        tree: [{ path: "notes.txt", mode: "100644", type: "blob", sha: "blob-notes" }],
      }),
      [`repos/${REPO}/git/blobs/blob-notes ${RAW}`]: blob,
    });
    gh.route(routes({ base64: BINARY.toString("base64") }));
    const needles = needleFile(gh.dir);
    const counted = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(counted.code).toBe(EXIT_CLEAN);
    expect(counted.stdout).toBe(
      `ok: no hits\n  4 lines from 4 sources: 1 title, 1 body, 1 commit, 1 diff\n  3 needles\n${KIND_LINE}\n${shaLine(needles)}\n  binary file not read: ${SHA_A}:notes.txt\n`,
    );

    const named = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir, ["notes.txt"])],
      gh.dir,
      gh.env,
    );
    expect(named.code).toBe(EXIT_HITS);
    expect(lines(named.stdout)[0]).toBe(
      `diff ${SHA_A}:1: ${tag("name", "notes.txt")}: new file notes.txt`,
    );

    gh.route(
      routes({ stdout: Buffer.from("contact: ExampleCorp\n", "utf16le").toString("latin1") }),
    );
    // The named run above rewrote the file at this path, so the default needles go back first.
    needleFile(gh.dir);
    const asUtf16 = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(asUtf16.code).toBe(EXIT_HITS);
    expect(lines(asUtf16.stdout)).toContain(
      `diff ${SHA_A}:0: ${utf16("name", "ExampleCorp", "LE")}: notes.txt, a binary file not read as text`,
    );
    expect(closingBlock(asUtf16.stdout)).toContain(
      `\n  binary file not read: ${SHA_A}:notes.txt\n`,
    );

    gh.route(routes({ stdout: "contact: ExampleCorp\n" }, marked("a/notes.txt and b/notes.txt")));
    const whole = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(whole.code).toBe(EXIT_HITS);
    expect(lines(whole.stdout)[0]).toBe(`diff ${SHA_A}:notes.txt:1: ${CORP}: contact: ExampleCorp`);

    const deleted = marked("a/notes.txt and /dev/null", "deleted file mode 100644");
    gh.route(prRoutes({ commits: [{ sha: SHA_A, message: "drop notes\n", patch: deleted }] }));
    const clean = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(clean.code).toBe(EXIT_CLEAN);
    expect(clean.stdout).toBe(
      `ok: no hits\n  3 lines from 4 sources: 1 title, 1 body, 1 commit, 1 diff\n  3 needles\n${KIND_LINE}\n${shaLine(needles)}\n`,
    );
  });
});
