import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { ROOT } from "../../../scripts/lib.mts";
import { cleanEnv, git } from "../../helpers/scratch-repo";
import { tempDirs } from "../../helpers/temp-dirs";

// The script is the one reader of what a change publishes. These cases pin the reads the page
// promises against the shortcuts that would silently lose one, and the stops that must never print
// a clean verdict. gh is a shim first on PATH: no network, and every call is recorded. Every
// identifier is an example, never a needle. BINARY is bytes no text holds: a PNG header with NULs
// among its bytes, which is git's own rule for a binary file.

const SCRIPT = join(ROOT, "skills", "pr-landing-discipline", "scripts", "pii-grep.mts");
const temp = tempDirs();

const NEEDLES = ["Real Name", "ExampleCorp", "real.name@example.net"];
const REPO = "octo/example";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const SHA_M = "9".repeat(40);
const BASE = "e".repeat(40);
const MERGE_BASE = "f".repeat(40);
const HEAD = "d".repeat(40);
const OLD_FIXTURE = '{\n  "ratio": 0.123456,\n  "count": 12345,\n  "year": 2026\n}\n';
const NEW_FIXTURE = '{\n  "ratio": 0.5,\n  "count": 12345,\n  "year": 2026\n}\n';
const PROFILE = "profile#2.json";
const FIXTURE_PATH = `tests/fixtures/${PROFILE}`;
const OTHER = "other.json";
const OTHER_PATH = `tests/fixtures/${OTHER}`;
const OMICRON_SIGMA = "\u039f\u03a3";
const OMICRON_SIGMA_ALPHA = "\u039f\u03a3\u0391";
const ZOE = "Zo\u00eb";

const DIFF = "application/vnd.github.diff";
const RAW = "application/vnd.github.raw+json";

const BINARY = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xd8, 0, 0xd8, 0xd8, 0, 0xd8, 0, 0x0a,
]);

const EXIT_CLEAN = 0;
const EXIT_HITS = 1;
const EXIT_USAGE = 2;
const EXIT_BROKEN = 3;

const GH_SHIM = [
  "#!/usr/bin/env bun",
  'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'const dir = process.env.GH_SHIM_DIR ?? "";',
  "const args = process.argv.slice(2);",
  'appendFileSync(join(dir, "calls.jsonl"), JSON.stringify(args) + "\\n");',
  'const routes = JSON.parse(readFileSync(join(dir, "routes.json"), "utf8"));',
  'const endpoint = args.at(-1) ?? "";',
  'const header = args.indexOf("-H");',
  'const accept = header === -1 ? "" : (args[header + 1] ?? "").replace(/^Accept: /, "");',
  'const route = routes[endpoint + " " + accept] ?? routes[endpoint];',
  "if (route === undefined) {",
  '  console.error("gh shim: no route for " + args.join(" "));',
  "  process.exit(1);",
  "}",
  'writeFileSync(join(dir, "env.json"), JSON.stringify({ NO_COLOR: process.env.NO_COLOR, CLICOLOR_FORCE: process.env.CLICOLOR_FORCE, GH_FORCE_TTY: process.env.GH_FORCE_TTY }));',
  "// As gh does: CLICOLOR_FORCE colors a reply even through a pipe, unless NO_COLOR says otherwise.",
  'const forced = process.env.CLICOLOR_FORCE === "1" && process.env.NO_COLOR === undefined;',
  'const text = route.stdout ?? "";',
  'writeFileSync(1, route.base64 === undefined ? (forced ? "\\u001b[31m" + text + "\\u001b[0m" : text) : Buffer.from(route.base64, "base64"));',
  'writeFileSync(2, route.stderr ?? "");',
  "process.exit(route.exit ?? 0);",
  "",
].join("\n");

interface Route {
  readonly stdout?: string;
  readonly base64?: string;
  readonly stderr?: string;
  readonly exit?: number;
}

interface Shim {
  readonly dir: string;
  readonly env: Record<string, string>;
  route(routes: Record<string, Route>): void;
  calls(): string[][];
}

/** The suite's gh, first on PATH: records every call and serves the canned reply filed under its last argument plus the Accept header it carried, else under the last argument alone. */
function shim(): Shim {
  const dir = temp.dir("pii-grep-gh-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), GH_SHIM, { mode: 0o755 });
  const log = join(dir, "calls.jsonl");
  return {
    dir,
    env: { PATH: `${bin}:${process.env.PATH ?? ""}`, GH_SHIM_DIR: dir },
    route: (routes) => writeFileSync(join(dir, "routes.json"), JSON.stringify(routes)),
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as string[])
        : [],
  };
}

function needleFile(dir: string, needles: readonly string[] = NEEDLES, lineBreak = "\n"): string {
  const path = join(dir, "needles.txt");
  writeFileSync(path, needles.map((needle) => `${needle}${lineBreak}`).join(""));
  return path;
}

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function run(args: readonly string[], cwd: string, env: Record<string, string> = {}): Run {
  const result = Bun.spawnSync(["bun", SCRIPT, ...args], {
    cwd,
    env: { ...cleanEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

/** The endpoints the shim served, with the Accept header each call carried. */
function served(gh: Shim): string[] {
  return gh.calls().map((call) => {
    const header = call.indexOf("-H");
    const accept = header === -1 ? "" : (call[header + 1] ?? "").replace(/^Accept: /, "");
    return `${call.at(-1)} ${accept}`.trimEnd();
  });
}

// --- the PR, as the API renders it ----------------------------------------------------------

const json = (value: unknown): Route => ({ stdout: JSON.stringify(value) });

function patch(file: string, added: readonly string[], removed: readonly string[] = []): string {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    "",
  ].join("\n");
}

/** A PR commit as the shim lists it: parents first parent first, two parents a merge read through the compare endpoint, and `moved` the decoded destinations of the patch's rename and copy sections, stated by the case. */
interface Commit {
  readonly sha: string;
  readonly message: string;
  readonly patch: string;
  readonly parents?: readonly string[];
  readonly moved?: readonly string[];
}

interface Comment {
  readonly id: number;
  readonly body?: string | null;
}

/** A replaced fixture under tests/fixtures: its file name, the texts at both ends, and the tree entry's mode at the merge base, a regular file unless a case says otherwise. */
interface Fixture {
  readonly name: string;
  readonly old: string;
  readonly new: string;
  readonly oldMode?: string;
}

/** A PR as the shim serves it. The PR object's counts follow the lists given, unless `counts` says otherwise. */
interface PrSpec {
  readonly repo?: string;
  readonly title?: string;
  readonly body?: string | null;
  readonly commits: readonly Commit[];
  readonly counts?: {
    readonly commits?: number;
    readonly comments?: number;
    readonly review_comments?: number;
  };
  readonly reviews?: readonly Comment[];
  readonly reviewComments?: readonly Comment[];
  readonly issueComments?: readonly Comment[];
  readonly commitComments?: Readonly<Record<string, readonly Comment[]>>;
  readonly fixtures?: readonly Fixture[];
}

/** The blob sha the fixture test expects for one file at one end. */
const blobOf = (ref: string, name: string) => `blob-${ref.slice(0, 4)}-${name}`;

/** The commit, the trees down to tests/fixtures, and one blob per fixture, for one end. */
function treeRoutes(
  api: (path: string) => string,
  ref: string,
  fixtures: readonly Fixture[],
): Record<string, Route> {
  const root = `root-${ref.slice(0, 4)}`;
  const tests = `tests-${ref.slice(0, 4)}`;
  const dir = `fixtures-${ref.slice(0, 4)}`;
  const routes: Record<string, Route> = {
    [api(`git/commits/${ref}`)]: json({ tree: { sha: root } }),
    [api(`git/trees/${root}`)]: json({
      tree: [
        { path: "README.md", mode: "100644", type: "blob", sha: "readme" },
        { path: "tests", mode: "040000", type: "tree", sha: tests },
      ],
    }),
    [api(`git/trees/${tests}`)]: json({
      tree: [{ path: "fixtures", mode: "040000", type: "tree", sha: dir }],
    }),
    [api(`git/trees/${dir}`)]: json({
      tree: fixtures.map((fixture) => {
        const mode = ref === MERGE_BASE ? (fixture.oldMode ?? "100644") : "100644";
        return {
          path: fixture.name,
          mode,
          type: mode === "040000" ? "tree" : "blob",
          sha: blobOf(ref, fixture.name),
        };
      }),
    }),
  };
  for (const fixture of fixtures) {
    routes[`${api(`git/blobs/${blobOf(ref, fixture.name)}`)} ${RAW}`] = {
      stdout: ref === MERGE_BASE ? fixture.old : fixture.new,
    };
  }
  return routes;
}

/** The files a commit's patch publishes a post-image of: one with hunks, by unquoted path with both halves alike, holds its added lines, all a test's blob needs. A rename's or copy's destination comes decoded from the case and holds nothing. */
function patchFiles(commit: Commit): Map<string, string> {
  const files = new Map<string, string>();
  for (const moved of commit.moved ?? []) files.set(moved, "");
  for (const section of commit.patch.split(/^(?=diff --git )/m)) {
    const header = /^diff --git a\/(.+) b\/(.+)$/m.exec(section);
    if (header === null || header[1] !== header[2] || !section.includes("\n@@")) continue;
    const added = section
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
      .map((line) => line.slice(1));
    files.set(header[1] as string, `${added.join("\n")}\n`);
  }
  return files;
}

interface TreeEntry {
  readonly path: string;
  readonly mode: string;
  readonly type: string;
  readonly sha: string;
}

/** One entry in one tree, once, however many files share the directory. */
function listEntry(trees: Map<string, TreeEntry[]>, dir: string, entry: TreeEntry): void {
  const list = trees.get(dir) ?? [];
  trees.set(dir, list);
  if (!list.some((existing) => existing.path === entry.path)) list.push(entry);
}

/** The trees down to each file and its blob, as the script walks them from the commit's root tree. */
function treeWalk(
  api: (path: string) => string,
  short: string,
  files: ReadonlyMap<string, string>,
): Record<string, Route> {
  const trees = new Map<string, TreeEntry[]>();
  const routes: Record<string, Route> = {};
  for (const [path, content] of files) {
    const segments = path.split("/");
    segments.forEach((segment, index) => {
      const last = index === segments.length - 1;
      const sha = last
        ? `blob-${short}-${path}`
        : `tree-${short}-${segments.slice(0, index + 1).join("/")}`;
      listEntry(trees, segments.slice(0, index).join("/"), {
        path: segment,
        mode: last ? "100644" : "040000",
        type: last ? "blob" : "tree",
        sha,
      });
      if (last) routes[`${api(`git/blobs/${sha}`)} ${RAW}`] = { stdout: content };
    });
  }
  for (const [dir, list] of trees)
    routes[api(`git/trees/${dir === "" ? `tree-${short}` : `tree-${short}-${dir}`}`)] = json({
      tree: list,
    });
  return routes;
}

/** The commit, its trees, and one blob per file a commit's patch publishes, hunks or a rename, since the script reads every such file's post-image whole. A case that names its own routes after these overrides them. */
function postImageRoutes(api: (path: string) => string, commit: Commit): Record<string, Route> {
  const files = patchFiles(commit);
  if (files.size === 0) return {};
  const short = commit.sha.slice(0, 4);
  return {
    [api(`git/commits/${commit.sha}`)]: json({ tree: { sha: `tree-${short}` } }),
    ...treeWalk(api, short, files),
  };
}

/** The PR object: its counts follow the lists given, unless `counts` says otherwise. */
function prObject(spec: PrSpec): Route {
  return json({
    title: spec.title ?? "feat: a clean change",
    body: spec.body === undefined ? "Opened by example-user@example.com." : spec.body,
    commits: spec.counts?.commits ?? spec.commits.length,
    comments: spec.counts?.comments ?? (spec.issueComments ?? []).length,
    review_comments: spec.counts?.review_comments ?? (spec.reviewComments ?? []).length,
    head: { sha: HEAD },
    base: { sha: BASE },
  });
}

/** Every route the --pr form reads for PR 42, keyed by endpoint (plus Accept header); a case overrides the ones it breaks. */
function prRoutes(spec: PrSpec): Record<string, Route> {
  const api = (path: string) => `repos/${spec.repo ?? REPO}/${path}`;
  const routes: Record<string, Route> = {
    [api("pulls/42")]: prObject(spec),
    [api("pulls/42/commits?per_page=100")]: json([
      spec.commits.map((commit) => ({
        sha: commit.sha,
        commit: { message: commit.message },
        parents: (commit.parents ?? [BASE]).map((sha) => ({ sha })),
      })),
    ]),
    [api("pulls/42/reviews?per_page=100")]: json([spec.reviews ?? []]),
    [api("pulls/42/comments?per_page=100")]: json([spec.reviewComments ?? []]),
    [api("issues/42/comments?per_page=100")]: json([spec.issueComments ?? []]),
  };
  for (const commit of spec.commits) {
    const parents = commit.parents ?? [BASE];
    const diff =
      parents.length > 1 ? `compare/${parents[0]}...${commit.sha}` : `commits/${commit.sha}`;
    routes[`${api(diff)} ${DIFF}`] = { stdout: commit.patch };
    routes[api(`commits/${commit.sha}/comments?per_page=100`)] = json([
      spec.commitComments?.[commit.sha] ?? [],
    ]);
    Object.assign(routes, postImageRoutes(api, commit));
  }
  if (spec.fixtures !== undefined) {
    routes[api(`compare/${BASE}...${HEAD}`)] = json({ merge_base_commit: { sha: MERGE_BASE } });
    Object.assign(
      routes,
      treeRoutes(api, MERGE_BASE, spec.fixtures),
      treeRoutes(api, HEAD, spec.fixtures),
    );
  }
  return routes;
}

const CLEAN_COMMITS: readonly Commit[] = [
  {
    sha: SHA_A,
    message: "feat: add the page\n\nA body.\n",
    patch: patch("docs/page.md", ["# Page"]),
  },
  {
    sha: SHA_B,
    message: "fix: a typo\n",
    patch: patch("docs/page.md", ["# The page"], ["# Page"]),
    parents: [SHA_A],
  },
];

const PROFILE_FIXTURE: Fixture = { name: PROFILE, old: OLD_FIXTURE, new: NEW_FIXTURE };

const FIXTURE_FLAGS = ["--fixture", FIXTURE_PATH];

const PR_FLAGS = ["--pr", "42", "--repo", REPO];

describe("--pr", () => {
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
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(result).toEqual({
      code: EXIT_CLEAN,
      stdout:
        "pii-grep: no hits; 14 lines from 11 sources (1 title, 1 body, 2 commits, 2 diffs, 1 review, 4 comments) against 3 needles\n",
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
    expect(result.stderr).toContain("comment 9: body is null");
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
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `diff ${SHA_A}:5: +contact: Real Name`,
      `diff ${SHA_C}:4: rename to docs/${ZOE} real.name@example.net.md`,
      "comment 7:1: this figure came from ExampleCorp",
      "pii-grep: 3 hits; 13 lines from 12 sources (1 title, 1 body, 3 commits, 3 diffs, 1 review, 3 comments) against 3 needles",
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
    expect(lines(result.stdout)[0]).toBe(`diff ${SHA_A}:4: rename to ${name}`);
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
      `diff ${SHA_A}:0: ${path}, a binary file not read as text (ExampleCorp in UTF-16LE bytes)`,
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
      [...PR_FLAGS, "--needles", needleFile(gh.dir, ["8080", "ExampleCorp"])],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(`diff ${SHA_A}:a.txt:1: port 8080`);
    expect(lines(result.stdout)).toContain(`diff ${SHA_A}:b.txt:1: contact: ExampleCorp`);
  });

  test("a review comment is read as UTF-16 too: ASCII whose byte pairs spell the needle is a hit at line 0 naming the comment", () => {
    const gh = shim();
    gh.route(
      prRoutes({ commits: CLEAN_COMMITS, reviewComments: [{ id: 7, body: "Name the folder" }] }),
    );
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir, ["\u614e"])], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      "comment 7:0: read whole as UTF-16 (\u614e in UTF-16LE bytes)",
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
    expect(lines(result.stdout)).toContain(`diff ${SHA_A}:4: rename to ExampleCorp-module`);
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
        `diff ${SHA_A}:0: public.txt, a binary file not read as text (ExampleCorp in UTF-16LE bytes)`,
      );
      expect(lines(result.stdout).at(-1)).toEndWith(
        `; 1 binary file not read: ${SHA_A}:public.txt`,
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
    expect(lines(result.stdout)).toContain(`diff ${SHA_A}:4: rename to ISO-2022-JP.txt`);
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
      ["title:1: a title for ExampleCorp", { title: "a title for ExampleCorp" }],
      ["body:1: a body for ExampleCorp", { body: "a body for ExampleCorp" }],
      [
        "review 5:1: a review for ExampleCorp",
        { reviews: [{ id: 5, body: "a review for ExampleCorp" }] },
      ],
      [
        "comment 9:1: an issue comment for ExampleCorp",
        { issueComments: [{ id: 9, body: "an issue comment for ExampleCorp" }] },
      ],
      [
        "comment 11:1: a commit comment for ExampleCorp",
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
      expect(lines(result.stdout).slice(0, -1)).toEqual([expected]);
    }
  });

  test("a name gh may respell is a stop through the API, never a guess: ESC, NEL, or a literal \\u001b stops, an entry reading like a respelling stops, two entries alike stop, a plain name or a printable escape reads", () => {
    const api = (endpoint: string) => `repos/${REPO}/${endpoint}`;
    const cases: [string, string, string, string][] = [
      ['"f\\033x"', "f^[x", "holds a control character, which gh respells", ""],
      ['"n\\302\\205x"', "n^Ex", "holds a control character, which gh respells", ""],
      ['"f\\\\u001bx"', "f\\^[x", "holds a control character, which gh respells", ""],
      ["f^[x", "f^[x", "may be gh's respelling of another name", ""],
      ["plain.txt", "plain.txt", "", "plain.txt"],
      ['"f\\\\u0041"', "f\\u0041", "", '"f\\\\u0041"'],
      ['"f\\\\u00e9"', "f\\u00e9", "", '"f\\\\u00e9"'],
      ['"f\\\\u001Bx"', "f\\^[x", "holds a control character, which gh respells", ""],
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
          `diff ${SHA_A}:0: ${label}, a binary file not read as text (ExampleCorp in UTF-16LE bytes)`,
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
    expect(twins.stderr).toContain(`twin.txt: twin.txt names 2 entries at ${SHA_A}`);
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
    const result = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `diff ${SHA_M}:5: +contact: Real Name`,
      "pii-grep: 1 hit; 8 lines from 6 sources (1 title, 1 body, 2 commits, 2 diffs) against 3 needles",
    ]);
    const endpoints = served(gh);
    expect(endpoints).toContain(`repos/${REPO}/compare/${SHA_A}...${SHA_M} ${DIFF}`);
    expect(endpoints).toContain(`repos/${REPO}/commits/${SHA_A} ${DIFF}`);
    expect(endpoints).not.toContain(`repos/${REPO}/commits/${SHA_M} ${DIFF}`);
  });

  test("a figure of the old fixture at the merge base riding on an unchanged line of the new fixture is a hit, both files read by tree entry and blob", () => {
    const gh = shim();
    gh.route(prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE] }));
    const result = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir), ...FIXTURE_FLAGS],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `fixture ${FIXTURE_PATH}:3:   "count": 12345,`,
      `fixture ${FIXTURE_PATH}:4:   "year": 2026`,
      "pii-grep: 2 hits; 15 lines from 7 sources (1 title, 1 body, 2 commits, 2 diffs, 1 fixture) against 6 needles (3 from 1 old fixture)",
    ]);
    const endpoints = served(gh);
    expect(endpoints).toContain(`repos/${REPO}/compare/${BASE}...${HEAD}`);
    expect(endpoints).toContain(`repos/${REPO}/git/commits/${MERGE_BASE}`);
    expect(endpoints).toContain(`repos/${REPO}/git/blobs/${blobOf(MERGE_BASE, PROFILE)} ${RAW}`);
    expect(endpoints).toContain(`repos/${REPO}/git/blobs/${blobOf(HEAD, PROFILE)} ${RAW}`);
  });

  test("two --fixture flags: each old file adds its figures and each new file is read whole", () => {
    const gh = shim();
    const other: Fixture = {
      name: OTHER,
      old: '{\n  "id": 55555\n}\n',
      new: '{\n  "id": 55555,\n  "note": "kept"\n}\n',
    };
    gh.route(prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE, other] }));
    const result = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir), ...FIXTURE_FLAGS, "--fixture", OTHER_PATH],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `fixture ${FIXTURE_PATH}:3:   "count": 12345,`,
      `fixture ${FIXTURE_PATH}:4:   "year": 2026`,
      `fixture ${OTHER_PATH}:2:   "id": 55555,`,
      "pii-grep: 3 hits; 19 lines from 8 sources (1 title, 1 body, 2 commits, 2 diffs, 2 fixtures) against 7 needles (4 from 2 old fixtures)",
    ]);
  });

  test("an old fixture with no figure is named in the summary, since the page sends that replacement to a read by eye", () => {
    const gh = shim();
    const plain: Fixture = {
      name: "plain.json",
      old: '{\n  "note": "none"\n}\n',
      new: '{\n  "note": "kept"\n}\n',
    };
    gh.route(prRoutes({ commits: CLEAN_COMMITS, fixtures: [PROFILE_FIXTURE, plain] }));
    const result = run(
      [
        ...PR_FLAGS,
        "--needles",
        needleFile(gh.dir),
        ...FIXTURE_FLAGS,
        "--fixture",
        "tests/fixtures/plain.json",
      ],
      gh.dir,
      gh.env,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout).at(-1)).toBe(
      "pii-grep: 2 hits; 18 lines from 8 sources (1 title, 1 body, 2 commits, 2 diffs, 2 fixtures) against 6 needles (3 from 2 old fixtures, none from tests/fixtures/plain.json)",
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
        `${FIXTURE_PATH} at ${MERGE_BASE} is a mode ${oldMode} entry, not a regular file`,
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
        "lists 2 of pull request 42's 3 commits",
      ],
      [
        "issue comments",
        {
          commits: CLEAN_COMMITS,
          issueComments: [{ id: 9, body: "one" }],
          counts: { comments: 2 },
        },
        "lists 1 of pull request 42's 2 comments",
      ],
      [
        "review comments",
        { commits: CLEAN_COMMITS, reviewComments: [], counts: { review_comments: 1 } },
        "lists 0 of pull request 42's 1 review_comments",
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
    expect(noBody.stderr).toContain("review 5: no body in the reply");

    const html = prRoutes({ commits: CLEAN_COMMITS });
    html[`repos/${REPO}/pulls/42`] = { stdout: "<html>a sign-in page</html>" };
    gh.route(html);
    const notJson = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(notJson.code).toBe(EXIT_BROKEN);
    expect(notJson.stdout).toBe("");
    expect(notJson.stderr).toContain("pull request 42: the reply is not JSON");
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
    const counted = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(counted.code).toBe(EXIT_CLEAN);
    expect(counted.stdout).toBe(
      `pii-grep: no hits; 4 lines from 4 sources (1 title, 1 body, 1 commit, 1 diff) against 3 needles; 1 binary file not read: ${SHA_A}:notes.txt\n`,
    );

    const named = run(
      [...PR_FLAGS, "--needles", needleFile(gh.dir, ["notes.txt"])],
      gh.dir,
      gh.env,
    );
    expect(named.code).toBe(EXIT_HITS);
    expect(lines(named.stdout)[0]).toBe(`diff ${SHA_A}:1: new file notes.txt`);

    gh.route(
      routes({ stdout: Buffer.from("contact: ExampleCorp\n", "utf16le").toString("latin1") }),
    );
    const utf16 = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(utf16.code).toBe(EXIT_HITS);
    expect(lines(utf16.stdout)).toContain(
      `diff ${SHA_A}:0: notes.txt, a binary file not read as text (ExampleCorp in UTF-16LE bytes)`,
    );
    expect(lines(utf16.stdout).at(-1)).toEndWith(`; 1 binary file not read: ${SHA_A}:notes.txt`);

    gh.route(routes({ stdout: "contact: ExampleCorp\n" }, marked("a/notes.txt and b/notes.txt")));
    const whole = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(whole.code).toBe(EXIT_HITS);
    expect(lines(whole.stdout)[0]).toBe(`diff ${SHA_A}:notes.txt:1: contact: ExampleCorp`);

    const deleted = marked("a/notes.txt and /dev/null", "deleted file mode 100644");
    gh.route(prRoutes({ commits: [{ sha: SHA_A, message: "drop notes\n", patch: deleted }] }));
    const clean = run([...PR_FLAGS, "--needles", needleFile(gh.dir)], gh.dir, gh.env);
    expect(clean.code).toBe(EXIT_CLEAN);
    expect(clean.stdout).toBe(
      "pii-grep: no hits; 3 lines from 4 sources (1 title, 1 body, 1 commit, 1 diff) against 3 needles\n",
    );
  });
});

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
  test("reads each commit's message and own added lines since the merge base, never the base's own commits", () => {
    const { repo, shas } = scratch();
    const result = run(["--range", "main...feature", "--needles", needleFile(repo)], repo);
    expect(result.code).toBe(EXIT_HITS);
    const out = lines(result.stdout);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(new RegExp(`^diff ${shas.added}:\\d+: \\+contact: ExampleCorp$`));
    expect(out[1]).toBe(`commit ${shas.dropped}:1: drop the contact for real.name@example.net`);
    expect(out[2]).toMatch(
      /^pii-grep: 2 hits; \d+ lines from 6 sources \(3 commits, 3 diffs\) against 3 needles$/,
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
    expect(out).toContain('fixture fixture.json:3:   "count": 12345,');
    expect(out).not.toContain('fixture fixture.json:4:   "extra": 77777');
    expect(out.at(-1)).toMatch(
      /7 sources \(3 commits, 3 diffs, 1 fixture\) against 6 needles \(3 from 1 old fixture\)$/,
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
    const result = run(
      ["--range", "main...feature", "--needles", needleFile(repo, [ZOE])],
      repo,
      gitConfig(["i18n.logOutputEncoding", "ISO-8859-1"]),
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `commit ${shas.replaced}:1: replace the fixture for ${ZOE}`,
      "pii-grep: 1 hit; 9 lines from 6 sources (3 commits, 3 diffs) against 1 needle",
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
          new RegExp(`^diff ${sha}:\\d+: \\+contact: ExampleCorp$`).test(line),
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
        new RegExp(`^diff ${resolved}:\\d+: \\+resolved for ExampleCorp$`).test(line),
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

  test("two commits publish one binary path: the summary names each revision as <sha>:<path>, so a clean replacement hides no earlier one, and the earlier one's UTF-16 needle is still met", () => {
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
      `diff ${named}:0: logo.png, a binary file not read as text (ExampleCorp in UTF-16LE bytes)`,
    );
    expect(lines(result.stdout).at(-1)).toEndWith(
      `; 2 binary files not read: ${named}:logo.png, ${clean}:logo.png`,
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
    const needles = needleFile(repo, ["real.name@example.net", "ExampleCorp"]);

    const index = run(["--staged", "--needles", needles], repo);
    expect(index.code).toBe(EXIT_HITS);
    const out = lines(index.stdout);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^index:\d+: \+mail real\.name@example\.net$/);
    expect(out[1]).toMatch(
      /^pii-grep: 1 hit; \d+ lines from 1 source \(1 index\) against 2 needles$/,
    );

    for (const env of patchNarrowing(repo)) {
      expect(
        lines(run(["--staged", "--needles", needles], join(repo, "data"), env).stdout),
      ).toEqual(out);
    }

    const withMessage = run(["--staged", "--needles", needles, "--message", message], repo);
    expect(withMessage.code).toBe(EXIT_HITS);
    expect(lines(withMessage.stdout)).toContain("message:1: fix: the ExampleCorp login");
    expect(lines(withMessage.stdout).at(-1)).toMatch(
      /2 sources \(1 index, 1 message\) against 2 needles$/,
    );

    const withFixture = run(
      ["--staged", "--needles", needles, "--fixture", "fixture.json"],
      join(repo, "data"),
    );
    expect(withFixture.code).toBe(EXIT_HITS);
    expect(lines(withFixture.stdout)).toContain('fixture fixture.json:3:   "count": 12345,');
    expect(lines(withFixture.stdout)).toContain('fixture fixture.json:4:   "year": 2026');
    expect(lines(withFixture.stdout).at(-1)).toMatch(/against 5 needles \(3 from 1 old fixture\)$/);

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
    const result = run(
      ["--staged", "--needles", needleFile(repo, ["real.name@example.net", ZOE])],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      `index:4: rename to data/${ZOE}.txt`,
      "index:5: new file real.name@example.net.txt",
      "pii-grep: 2 hits; 2 lines from 1 source (1 index) against 2 needles",
    ]);
  });

  test("git's header shapes: a hunk line that looks like a file header is content, a quoted path keeps its literal characters, configured prefixes do not move a created file's name", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "notes.md"), 'clean\n++ "team" ExampleCorp\n');
    git(repo, "add", "notes.md");
    const hunk = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(hunk.code).toBe(EXIT_HITS);
    expect(
      lines(hunk.stdout).some((line) => /^index:\d+: \+\+\+ "team" ExampleCorp$/.test(line)),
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
        /^index:\d+: rename to data\/\u4e2d"report\.txt$/.test(line),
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
        `fixture ${path === "tab\tname.json" ? '"tab\\tname.json"' : path}:3:   "count": 12345,`,
      );
    expect(lines(result.stdout).at(-1)).toMatch(/against 4 needles \(3 from 3 old fixtures\)$/);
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
    expect(lines(result.stdout)).toContain('fixture fixture.json:3:   "count": 12345,');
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
    expect(lines(result.stdout)).toContain("index:1: ExampleCorp.txt");
    for (const line of lines(result.stdout)) expect(line).toMatch(/^(index:[0-9]+: |pii-grep: )/);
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
          Buffer.from("ExampleCorp\n", "utf16le"),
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
        expect(lines(result.stdout).at(-1)).toMatch(/; 1 binary file not read: records\.bin$/);
      } else {
        const order = name.endsWith("-be.txt") ? "BE" : "LE";
        expect({ name, code: result.code }).toEqual({ name, code: EXIT_HITS });
        expect(lines(result.stdout)).toContain(
          `index:0: ${name}, a binary file not read as text (ExampleCorp in UTF-16${order} bytes)`,
        );
        expect(lines(result.stdout).at(-1)).toMatch(/; 1 binary file not read: /);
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
    const staged = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(staged.code).toBe(EXIT_HITS);
    expect(lines(staged.stdout)).toContain("index:1: new file ExampleCorp.png");
    expect(
      lines(staged.stdout).some((line) => /^index:[0-9]+: \+contact: ExampleCorp$/.test(line)),
    ).toBe(true);
    expect(lines(staged.stdout).at(-1)).toMatch(
      /against 1 needle; 1 binary file not read: ExampleCorp\.png$/,
    );

    git(repo, "commit", "-q", "-m", "an image and a contact");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(lines(range.stdout).at(-1)).toMatch(
      /; 1 binary file not read: [0-9a-f]{40}:ExampleCorp\.png$/,
    );

    git(repo, "rm", "-q", "ExampleCorp.png");
    const dropped = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp", "dev"])], repo);
    expect(dropped.code).toBe(EXIT_CLEAN);
    expect(dropped.stdout).toBe(
      "pii-grep: no hits; 0 lines from 1 source (1 index) against 2 needles\n",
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
    expect(
      lines(staged.stdout).some((line) => /^index:[0-9]+: \+contact: ExampleCorp$/.test(line)),
    ).toBe(true);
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
    expect(needle.stderr).toContain(`--needles ${needles}: a NUL byte`);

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
    expect(fixture.stderr).toContain("--fixture fixture.json at HEAD: a NUL byte");
  });

  test("a binary file named with a newline is counted under the path quoted as git quotes it, so the summary stays one line", () => {
    const { repo } = scratch();
    const name = "one\nlogo.png";
    writeFileSync(join(repo, name), BINARY);
    git(repo, "add", "--", name);
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(lines(result.stdout)).toEqual([
      'pii-grep: no hits; 4 lines from 1 source (1 index) against 1 needle; 1 binary file not read: "one\\nlogo.png"',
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
      lines(result.stdout).some((line) => /^index:[0-9]+: \+\+\+ b\/my notes\.txt$/.test(line)),
    ).toBe(true);
    expect(lines(result.stdout).at(-1)).toMatch(/; 1 binary file not read: my logo\.png$/);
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
    expect(result.stderr).toContain("index: unmerged, so nothing of it was read: notes.md");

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
    const staged = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(staged.code).toBe(EXIT_CLEAN);
    expect(lines(staged.stdout)).toEqual([
      "pii-grep: no hits; 1 line from 1 source (1 index) against 1 needle; 1 binary file not read: mixed.bin",
    ]);

    git(repo, "commit", "-q", "-m", "a contact inside a binary");
    const first = git(repo, "rev-parse", "HEAD~1").trim();
    const second = git(repo, "rev-parse", "HEAD").trim();
    const one = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(one.code).toBe(EXIT_CLEAN);
    expect(lines(one.stdout).at(-1)).toEndWith(`; 1 binary file not read: ${second}:mixed.bin`);
    const two = run(
      ["--range", "HEAD~2...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(two.code).toBe(EXIT_CLEAN);
    expect(lines(two.stdout).at(-1)).toEndWith(
      `; 2 binary files not read: ${first}:mixed.bin, ${second}:mixed.bin`,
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

  test("a fixture path with a newline is quoted as git quotes it, in the hit's label and in the summary, so every line stays one line", () => {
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
    expect(lines(result.stdout)).toContain('fixture "f\\nx.json":1: contact: ExampleCorp');
    expect(lines(result.stdout).at(-1)).toMatch(/none from "f\\nx\.json"\)$/);
    for (const line of lines(result.stdout))
      expect(line).toMatch(/^(index:[0-9]+: |fixture "f\\nx\.json":|pii-grep: )/);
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
    expect(
      lines(result.stdout).some((line) => /^index:[0-9]+: \+contact: ExampleCorp$/.test(line)),
    ).toBe(true);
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
    expect(lines(result.stdout).at(-1)).toMatch(/; 1 binary file not read: archive\.tar$/);
  });

  test("BOM-less UTF-16 whose bytes read as UTF-8 passes as text, so the needle is met in the whole-file UTF-16 reading, naming the file and the form; the same text in UTF-8 hits by its own text; the other byte order is a stop", () => {
    const { repo } = scratch();
    const needle = "\u80cc\u666f";
    writeFileSync(join(repo, "le.txt"), Buffer.from(needle, "utf16le"));
    git(repo, "add", "le.txt");
    const le = run(["--staged", "--needles", needleFile(repo, [needle])], repo);
    expect(le.code).toBe(EXIT_HITS);
    expect(lines(le.stdout)).toContain(
      "index:0: le.txt read whole as UTF-16 (\u80cc\u666f in UTF-16LE bytes)",
    );
    git(repo, "rm", "-q", "--cached", "le.txt");

    writeFileSync(join(repo, "utf8.txt"), `${needle}\n`);
    git(repo, "add", "utf8.txt");
    const utf8 = run(["--staged", "--needles", needleFile(repo, [needle])], repo);
    expect(utf8.code).toBe(EXIT_HITS);
    expect(
      lines(utf8.stdout).some((line) => line === `index:${line.split(":")[1]}: +${needle}`),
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
    expect(lines(result.stdout).at(-1)).toMatch(
      /; 2 binary files not read: bundle\.tar, logo\.png$/,
    );
  });

  test("a mode-only change publishes nothing, as the chain this replaces skipped it (recorded, not built)", () => {
    const { repo } = scratch();
    git(repo, "update-index", "--chmod=+x", "notes.md");
    const result = run(["--staged", "--needles", needleFile(repo, ["notes"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(result.stdout).toBe(
      "pii-grep: no hits; 0 lines from 1 source (1 index) against 1 needle\n",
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
        `index:0: ${name} read whole as UTF-16 (${needle} in UTF-16LE bytes)`,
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
    expect(lines(result.stdout).some((line) => / in UTF-16LE bytes\)$/.test(line))).toBe(true);
  });

  test("a binary file the reading misses as text is still searched as UTF-16: a hit at line 0 naming the file and the form, and the file still counted", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "log.txt"), Buffer.from("\u00d8\u0008ExampleCorp\n", "utf16le"));
    git(repo, "add", "log.txt");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toContain(
      "index:0: log.txt, a binary file not read as text (ExampleCorp in UTF-16LE bytes)",
    );
    expect(lines(result.stdout).at(-1)).toMatch(/; 1 binary file not read: log\.txt$/);
  });

  test("a gzip archive is counted, not a stop: the NULs in its header are git's own rule", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "contact.txt.gz"), gzipSync(Buffer.from("contact: ExampleCorp\n")));
    git(repo, "add", "contact.txt.gz");
    const result = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(result.code).toBe(EXIT_CLEAN);
    expect(lines(result.stdout).at(-1)).toMatch(/; 1 binary file not read: contact\.txt\.gz$/);
  });

  test("a needle whose UTF-16 bytes end in git's final line feed, run from context into an added line, or sit wholly in unchanged context is met: the file is read whole, diff context being no guide", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "be.txt"), Buffer.from([0xcc, 0x80, 0x67, 0x51, 0x4e, 0x0a]));
    git(repo, "add", "be.txt");
    const final = run(["--staged", "--needles", needleFile(repo, ["\u6751\u4e0a"])], repo);
    expect(final.code).toBe(EXIT_HITS);
    expect(lines(final.stdout).some((line) => / in UTF-16BE bytes\)$/.test(line))).toBe(true);
    git(repo, "rm", "-q", "--cached", "be.txt");

    writeFileSync(join(repo, "le.txt"), Buffer.from([0xcc, 0x80, 0x0a, 0x4f]));
    git(repo, "add", "le.txt");
    git(repo, "commit", "-q", "-m", "almost");
    writeFileSync(join(repo, "le.txt"), Buffer.from([0xcc, 0x80, 0x0a, 0x4e]));
    git(repo, "add", "le.txt");
    const crossing = run(["--staged", "--needles", needleFile(repo, ["\u80cc\u4e0a"])], repo);
    expect(crossing.code).toBe(EXIT_HITS);
    expect(lines(crossing.stdout)).toContain(
      "index:0: le.txt read whole as UTF-16 (\u80cc\u4e0a in UTF-16LE bytes)",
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
    const pieces = run(["--staged", "--needles", needleFile(repo, ["8080", "ExampleCorp"])], repo);
    expect(pieces.code).toBe(EXIT_HITS);
    expect(lines(pieces.stdout)).toContain("index:7: +port 8080");
    expect(lines(pieces.stdout)).toContain("index:7: contact: ExampleCorp");
    git(repo, "rm", "-q", "--cached", "ports.txt");

    const hidden = Buffer.from("\u00d8\u0008ExampleCorp\n", "utf16le");
    writeFileSync(join(repo, "one.bin"), hidden);
    writeFileSync(join(repo, "two.bin"), hidden);
    git(repo, "add", "one.bin", "two.bin");
    const binaries = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(binaries.code).toBe(EXIT_HITS);
    for (const name of ["one.bin", "two.bin"])
      expect(lines(binaries.stdout)).toContain(
        `index:0: ${name}, a binary file not read as text (ExampleCorp in UTF-16LE bytes)`,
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
      'index:0: "one\\nlogo.bin", a binary file not read as text (ExampleCorp in UTF-16LE bytes)',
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
    expect(lines(result.stdout).at(-1)).toMatch(
      /; 3 binary files not read: a\.txt\.gz, test\.txt\.gz, zero\.bin$/,
    );
  });

  test("a changed symlink is an ordinary file of the patch: its target is the published text, scanned without being followed, locally and on the API", () => {
    const { repo } = scratch();
    symlinkSync("ExampleCorp", join(repo, "link"));
    git(repo, "add", "link");
    const local = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(local.code).toBe(EXIT_HITS);
    expect(lines(local.stdout).some((line) => /^index:[0-9]+: \+ExampleCorp$/.test(line))).toBe(
      true,
    );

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
    expect(lines(remote.stdout)).toContain(`diff ${SHA_A}:7: +ExampleCorp`);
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
      "index:0: public.txt, a binary file not read as text (ExampleCorp in UTF-16LE bytes)",
    );
    expect(lines(staged.stdout).at(-1)).toMatch(/; 1 binary file not read: public\.txt$/);
    git(repo, "commit", "-q", "-m", "published");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(
      lines(range.stdout).some((line) =>
        /^diff [0-9a-f]{40}:0: public\.txt, a binary file not read as text \(ExampleCorp in UTF-16LE bytes\)$/.test(
          line,
        ),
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
      "message:0: read whole as UTF-16 (\ubbef\u4ebf in UTF-16LE bytes)",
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
      "fixture marked.json:0: read whole as UTF-16 (\ubbef\u4ebf in UTF-16LE bytes)",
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
      "index:0: odd.bin, a binary file not read as text (ExampleCorp in UTF-16LE bytes)",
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
      "index:0: bundle.tar, a binary file not read as text (ExampleCorp in UTF-16LE bytes)",
    );
    expect(lines(archive.stdout).at(-1)).toMatch(/; 1 binary file not read: bundle\.tar$/);
    git(repo, "rm", "-q", "--cached", "bundle.tar");

    const message = join(repo, "message.txt");
    writeFileSync(message, "Name the folder\n");
    const asMessage = run(
      ["--staged", "--needles", needleFile(repo, ["\u614e"]), "--message", message],
      repo,
    );
    expect(asMessage.code).toBe(EXIT_HITS);
    expect(lines(asMessage.stdout)).toContain(
      "message:0: read whole as UTF-16 (\u614e in UTF-16LE bytes)",
    );
  });

  test("git's probe is the first 8000 bytes exactly: a NUL at offset 7999 makes a binary file, counted, and one at offset 8000 leaves a text file whose added line with the NUL is a stop", () => {
    const { repo } = scratch();
    const tail = Buffer.from("\u0000contact: ExampleCorp\n");
    writeFileSync(join(repo, "within.txt"), Buffer.concat([Buffer.alloc(7999, 0x61), tail]));
    git(repo, "add", "within.txt");
    const within = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(within.code).toBe(EXIT_CLEAN);
    expect(lines(within.stdout).at(-1)).toMatch(/; 1 binary file not read: within\.txt$/);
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
    expect(lines(api.stdout)).toContain(`diff ${SHA_A}:4: rename to ${bom}notes.txt`);
    expect(lines(api.stdout)).toContain(`diff ${SHA_A}:10: +contact: ExampleCorp`);

    const { repo } = scratch();
    writeFileSync(join(repo, "draft.txt"), Buffer.from("ExampleCorp\n", "utf16le"));
    git(repo, "add", "draft.txt");
    git(repo, "commit", "-q", "-m", "a draft");
    git(repo, "mv", "draft.txt", `${bom}notes.txt`);
    const index = run(["--staged", "--needles", needleFile(repo, ["ExampleCorp"])], repo);
    expect(index.code).toBe(EXIT_HITS);
    expect(lines(index.stdout)).toContain(
      `index:0: ${bom}notes.txt, a binary file not read as text (ExampleCorp in UTF-16LE bytes)`,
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
      "index:0: 0:notes, a binary file not read as text (ExampleCorp in UTF-16LE bytes)",
    );
    git(repo, "commit", "-q", "-m", "moved");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(
      lines(range.stdout).some((line) =>
        /^diff [0-9a-f]{40}:0: 0:notes, a binary file not read as text \(ExampleCorp in UTF-16LE bytes\)$/.test(
          line,
        ),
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
    expect(lines(staged.stdout)).toContain("index:4: rename to ExampleCorp-module");
    expect(staged.stdout).not.toContain("not read");
    git(repo, "commit", "-q", "-m", "moved");
    const range = run(
      ["--range", "HEAD~1...HEAD", "--needles", needleFile(repo, ["ExampleCorp"])],
      repo,
    );
    expect(range.code).toBe(EXIT_HITS);
    expect(
      lines(range.stdout).some((line) =>
        /^diff [0-9a-f]{40}:4: rename to ExampleCorp-module$/.test(line),
      ),
    ).toBe(true);
    expect(range.stdout).not.toContain("not read");
  });

  test("the needle file's UTF-8 signature is no part of the first needle, and a needle past the 64 KiB cap by itself is usage, never a pattern the engine refuses", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "contact.txt"), "contact: ExampleCorp\n");
    git(repo, "add", "contact.txt");
    const signed = run(["--staged", "--needles", needleFile(repo, ["\uFEFFExampleCorp"])], repo);
    expect(signed.code).toBe(EXIT_HITS);
    expect(lines(signed.stdout)).toContain("index:7: +contact: ExampleCorp");
    const oversized = run(
      ["--staged", "--needles", needleFile(repo, ["x".repeat(65537), "ExampleCorp"])],
      repo,
    );
    expect(oversized.code).toBe(EXIT_USAGE);
    expect(oversized.stderr).toContain("characters escaped is past the 64 KiB pattern cap");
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
    expect(lines(result.stdout)).toContain("index:7: +\\033[31mExampleCorp\\033[0m\\a");
    expect(lines(result.stdout)).toContain("index:8: +\tcontact: ExampleCorp\\302\\205now");
    expect(result.stdout).not.toContain("\u001b");
  });

  test("a path in a diagnostic, a label, or the summary is quoted with git's escapes, C1 and a newline included: a UTF-16 file named with ESC stops on one line, a figureless fixture named with NEL labels and sums escaped", () => {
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
      expect(staged.stderr).toContain(`index: ${label} is UTF-16 text`);
      expect(staged.stderr).not.toContain("\u001b");
      expect(staged.stderr.trim().split("\n")).toHaveLength(1);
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
    const labeled = run(
      ["--staged", "--needles", needleFile(repo, ["ExampleCorp"]), "--fixture", fixture],
      repo,
    );
    expect(labeled.code).toBe(EXIT_HITS);
    expect(lines(labeled.stdout)).toContain(
      'fixture "f\\302\\205x.json":1: {"contact": "ExampleCorp"}',
    );
    expect(lines(labeled.stdout).at(-1)).toContain(
      '(0 from 1 old fixture, none from "f\\302\\205x.json")',
    );
    expect(labeled.stdout).not.toContain("\u0085");
  });

  test("an input file named with a newline is diagnosed on one line, quoted: a needle or message file holding a NUL stops, a missing needle file is usage, the filesystem's own message rendered", () => {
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
      expect(result.stderr.trim().split("\n")).toHaveLength(1);
      expect(result.stderr).toContain(`${flag} "${repo}/bad\\nname"`);
    }
    const missing = run(["--staged", "--needles", join(repo, "missing\nname")], repo);
    expect(missing.code).toBe(EXIT_USAGE);
    const first = missing.stderr.split("\n")[0] ?? "";
    expect(first).toContain('/missing\\nname"');
    expect(first).toContain("ENOENT");
    expect(first).toContain("missing\\nname'");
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
    expect(lines(result.stdout).slice(0, -1)).toEqual([
      "index:0: both.bin, a binary file not read as text (ExampleCorp in UTF-16LE bytes)",
      "index:0: both.bin, a binary file not read as text (Example Street in UTF-16LE bytes)",
    ]);
    expect(lines(result.stdout).at(-1)).toContain("2 hits;");
  });

  test("overlapping needles in a whole read as UTF-16 are each reported: 2026 and 20261234 in one BOM-less blob are two lines, in either byte order", () => {
    const { repo } = scratch();
    for (const [name, bytes, order] of [
      ["le.bin", Buffer.from("figure 20261234\n", "utf16le"), "LE"],
      ["be.bin", Buffer.from("figure 20261234\n", "utf16le").swap16(), "BE"],
    ] as const) {
      writeFileSync(join(repo, name), bytes);
      git(repo, "add", name);
      const result = run(["--staged", "--needles", needleFile(repo, ["2026", "20261234"])], repo);
      expect({ name, code: result.code }).toEqual({ name, code: EXIT_HITS });
      expect(lines(result.stdout).slice(0, -1)).toEqual([
        `index:0: ${name}, a binary file not read as text (2026 in UTF-16${order} bytes)`,
        `index:0: ${name}, a binary file not read as text (20261234 in UTF-16${order} bytes)`,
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
    expect(lines(result.stdout)).toContain("index:7: +contact: ExampleCorp");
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
    expect(lines(allowed.stdout)).toContain("index:7: +contact: ExampleCorp");
  });

  test("a Git LFS pointer is the three-line text it is, read like any text, as the chain it replaces grepped it", () => {
    const { repo } = scratch();
    writeFileSync(
      join(repo, "model.bin"),
      `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 12345\n`,
    );
    git(repo, "add", "model.bin");
    const result = run(["--staged", "--needles", needleFile(repo, ["12345"])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout).some((line) => /^index:[0-9]+: \+size 12345$/.test(line))).toBe(
      true,
    );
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
    expect(needles.stderr).toContain(`--needles ${latin1Needles}: not valid UTF-8`);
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
    expect(out).toContain("message:2: ExampleCorp again");
    expect(out.some((line) => /^index:\d+: contact: ExampleCorp$/.test(line))).toBe(true);
    expect(out.at(-1)).toMatch(
      /^pii-grep: 2 hits; 9 lines from 2 sources \(1 index, 1 message\) against 2 needles$/,
    );
  });

  test("matching is case-insensitive by Unicode folding (a lowercase needle, a final sigma lowercasing would fold apart), and a CRLF is one break", () => {
    const { repo } = scratch();
    const message = join(repo, "message.txt");
    writeFileSync(message, `${OMICRON_SIGMA_ALPHA}\r\nby EXAMPLECORP\r\n`);
    const result = run(
      [
        "--staged",
        "--needles",
        needleFile(repo, [OMICRON_SIGMA, "examplecorp"]),
        "--message",
        message,
      ],
      repo,
    );
    expect(result).toEqual({
      code: EXIT_HITS,
      stdout: `message:1: ${OMICRON_SIGMA_ALPHA}\nmessage:2: by EXAMPLECORP\npii-grep: 2 hits; 2 lines from 2 sources (1 index, 1 message) against 2 needles\n`,
      stderr: "",
    });
  });

  test("a needle set larger than one pattern may hold is still one reading: every needle matched, exit 1 on the hit", () => {
    const { repo } = scratch();
    const message = join(repo, "message.txt");
    writeFileSync(message, "the figure 299999 rides along\n");
    const needles = join(repo, "big-needles.txt");
    writeFileSync(needles, Array.from({ length: 200_000 }, (_, i) => `${100_000 + i}\n`).join(""));
    const result = run(["--staged", "--needles", needles, "--message", message], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(lines(result.stdout)).toEqual([
      "message:1: the figure 299999 rides along",
      "pii-grep: 1 hit; 1 line from 2 sources (1 index, 1 message) against 200000 needles",
    ]);
  });

  test("a clean index is exit 0 with the summary alone, --flag=value read like --flag value", () => {
    const { repo } = scratch();
    writeFileSync(join(repo, "notes.md"), "clean\nReal Name\nanother line\n");
    git(repo, "add", "notes.md");
    const result = run(["--staged", `--needles=${needleFile(repo, ["ExampleCorp"])}`], repo);
    expect(result).toEqual({
      code: EXIT_CLEAN,
      stdout: "pii-grep: no hits; 2 lines from 1 source (1 index) against 1 needle\n",
      stderr: "",
    });
  });
});

describe("usage", () => {
  const cases: readonly [string, (needles: string, dir: string) => string[]][] = [
    ["no --needles", () => ["--pr", "42"]],
    ["two forms", (needles) => ["--pr", "42", "--range", "a...b", "--needles", needles]],
    ["--repo without --pr", (needles) => ["--staged", "--repo", REPO, "--needles", needles]],
    [
      "--message without --staged",
      (needles) => ["--pr", "42", "--message", "m.txt", "--needles", needles],
    ],
    ["a PR number that is not one", (needles) => ["--pr", "forty", "--needles", needles]],
    ["a range without three dots", (needles) => ["--range", "main..feature", "--needles", needles]],
    ["a flag given twice", (needles) => ["--staged", "--needles", needles, "--needles", needles]],
    [
      "a flag parseArgs rejects, which the script turns into its own usage exit",
      (needles) => ["--staged", "--needles", needles, "--bogus"],
    ],
    [
      "a --fixture path from the working directory",
      (needles) => ["--staged", "--needles", needles, "--fixture", "./fixture.json"],
    ],
    [
      "an absolute --fixture path",
      (needles) => ["--staged", "--needles", needles, "--fixture", "/repo/fixture.json"],
    ],
    [
      "one --fixture path twice",
      (needles) => ["--staged", "--needles", needles, "--fixture", "a.json", "--fixture", "a.json"],
    ],
    ["a missing needle file", (_, dir) => ["--staged", "--needles", join(dir, "absent.txt")]],
    [
      "a --message file that does not exist",
      (needles, dir) => ["--staged", "--needles", needles, "--message", join(dir, "absent.txt")],
    ],
  ];
  for (const [name, argv] of cases) {
    test(`${name}: exit 2 with the usage on stderr, nothing on stdout`, () => {
      const dir = temp.dir("pii-grep-usage-");
      const result = run(argv(needleFile(dir), dir), dir);
      expect(result.code).toBe(EXIT_USAGE);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("usage: pii-grep.mts");
    });
  }

  test("an empty needle file is exit 2: no needle is a question never asked", () => {
    const dir = temp.dir("pii-grep-usage-");
    const empty = join(dir, "empty.txt");
    writeFileSync(empty, "\n \n\t\n");
    const result = run(["--staged", "--needles", empty], dir);
    expect(result.code).toBe(EXIT_USAGE);
    expect(result.stderr).toContain("holds no needle");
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
