import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatPatch, parsePatch } from "diff";
import { ROOT } from "../../../scripts/lib.mts";
import {
  entryLine,
  entryOf,
  KINDS,
  type Kind,
  needleId,
} from "../../../skills/pr-landing-discipline/scripts/needle-entries.mts";
import { exitStatus } from "../../helpers/exit-status";
import { cleanEnv } from "../../helpers/scratch-repo";
import { type TempDirs, tempDirs } from "../../helpers/temp-dirs";

// The script is the one reader of what a change publishes. The test files beside this one pin the
// reads the page promises against the shortcuts that would lose one and the stops that must never
// print a clean verdict, and this file holds what they share: the gh shim first on PATH (no
// network, every call recorded), the PR routes, the runner. Every identifier is an example.

const SCRIPT = join(ROOT, "skills", "pr-landing-discipline", "scripts", "pii-grep.mts");

/** A needle as a test writes it: a kind and a value, or a bare value of the name kind. */
export type Spec = string | readonly [Kind, string];

const NEEDLES: readonly Spec[] = ["Real Name", "ExampleCorp", ["email", "real.name@example.net"]];

/** The needle clause a hit line carries for a kind and value: the kind and the id, never the value. */
export function tag(kind: Kind, value: string): string {
  return `${kind} ${needleId(kind, value)}`;
}

/** The clause for a whole met as UTF-16 in one byte order. */
export function utf16(kind: Kind, value: string, order: string): string {
  return `${tag(kind, value)} in UTF-16${order} bytes`;
}

/** The clause a hit on the ExampleCorp needle carries. */
export const CORP = tag("name", "ExampleCorp");

/** The clause a hit on the Real Name needle carries. */
export const REAL_NAME = tag("name", "Real Name");

/** The clause a hit on the email needle carries. */
export const EMAIL = tag("email", "real.name@example.net");

/** The closing block's declaration of the kinds read, every kind. */
export const KIND_LINE = `  kinds read: ${KINDS.join(", ")}`;

/** The closing block's line naming the needle file read, by its digest. */
export function shaLine(path: string): string {
  return `  needle file sha256 ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}
export const REPO = "octo/example";
export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);
export const SHA_C = "c".repeat(40);
export const SHA_M = "9".repeat(40);
export const BASE = "e".repeat(40);
export const MERGE_BASE = "f".repeat(40);
export const HEAD = "d".repeat(40);
export const OLD_FIXTURE = '{\n  "ratio": 0.123456,\n  "count": 12345,\n  "year": 2026\n}\n';
export const NEW_FIXTURE = '{\n  "ratio": 0.5,\n  "count": 12345,\n  "year": 2026\n}\n';
export const PROFILE = "profile#2.json";
export const FIXTURE_PATH = `tests/fixtures/${PROFILE}`;
export const OTHER = "other.json";
export const OTHER_PATH = `tests/fixtures/${OTHER}`;
export const OMICRON_SIGMA = "\u039f\u03a3";
export const OMICRON_SIGMA_ALPHA = "\u039f\u03a3\u0391";
export const ZOE = "Zo\u00eb";

export const DIFF = "application/vnd.github.diff";
export const RAW = "application/vnd.github.raw+json";

export const EXIT_CLEAN = 0;
export const EXIT_HITS = 1;
export const EXIT_USAGE = 2;
export const EXIT_BROKEN = 3;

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
  "// The fixture's rule: CLICOLOR_FORCE colors a reply even through a pipe, unless NO_COLOR is set.",
  'const forced = process.env.CLICOLOR_FORCE === "1" && process.env.NO_COLOR === undefined;',
  'const text = route.stdout ?? "";',
  'writeFileSync(1, route.base64 === undefined ? (forced ? "\\u001b[31m" + text + "\\u001b[0m" : text) : Buffer.from(route.base64, "base64"));',
  'writeFileSync(2, route.stderr ?? "");',
  "process.exit(route.exit ?? 0);",
  "",
].join("\n");

export interface Route {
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

/** Bytes no text holds: a PNG header with NULs among its bytes, git's own rule for a binary file. */
export const BINARY = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xd8, 0, 0xd8, 0xd8, 0, 0xd8, 0, 0x0a,
]);

// One owner of temp fixtures per test file, since bun:test binds afterAll to the file that
// registers it: each file calls this once and takes its `temp` and the gh shim from it.
export function piiGrepHarness(): { temp: TempDirs; shim: () => Shim } {
  const temp = tempDirs();
  /** The suite's gh, first on PATH: records every call and serves the canned reply filed under its last argument plus the Accept header it carried, else under the last argument alone. */
  const shim = (): Shim => {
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
  };
  return { temp, shim };
}

/** The typed needle file a case reads, one JSON entry per line; `prefix` goes before the first line (an editor's signature). */
export function needleFile(
  dir: string,
  needles: readonly Spec[] = NEEDLES,
  lineBreak = "\n",
  prefix = "",
): string {
  const path = join(dir, "needles.jsonl");
  const entries = needles.map((spec) =>
    typeof spec === "string" ? entryOf("name", spec) : entryOf(spec[0], spec[1]),
  );
  writeFileSync(path, prefix + entries.map((entry) => `${entryLine(entry)}${lineBreak}`).join(""));
  return path;
}

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function run(args: readonly string[], cwd: string, env: Record<string, string> = {}): Run {
  const argv = ["bun", SCRIPT, ...args];
  // The pointer a developer's shell may export must not reach a case that pins its absence.
  const { NEEDLE_FILE: _pointer, ...inherited } = cleanEnv();
  const result = Bun.spawnSync(argv, {
    cwd,
    env: { ...inherited, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = result.stderr.toString();
  return {
    code: exitStatus(result, argv, stderr),
    stdout: result.stdout.toString(),
    stderr,
  };
}

export function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

/** The closing block of a run: the verdict line and every line under it, the trailing newline kept, so a pin reads it whole or by a line of its own. */
export function closingBlock(stdout: string): string {
  const all = stdout.split("\n");
  const start = all.findIndex((line) => /^(ok|refused): /.test(line));
  return start === -1 ? "" : all.slice(start).join("\n");
}

/** The hit lines of a run: everything printed before the closing block. */
export function hitLines(stdout: string): string[] {
  const all = lines(stdout);
  const start = all.findIndex((line) => /^(ok|refused): /.test(line));
  return start === -1 ? all : all.slice(0, start);
}

/** The next step a refusal ends on. */
export const NEXT = "next: judge each hit by the page's dismissals";

/** The endpoints the shim served, with the Accept header each call carried. */
export function served(gh: Shim): string[] {
  return gh.calls().map((call) => {
    const header = call.indexOf("-H");
    const accept = header === -1 ? "" : (call[header + 1] ?? "").replace(/^Accept: /, "");
    return `${call.at(-1)} ${accept}`.trimEnd();
  });
}

// --- the PR, as the API renders it ----------------------------------------------------------

export const json = (value: unknown): Route => ({ stdout: JSON.stringify(value) });

/** One file's patch as the API renders it: a git header and one hunk of the removed then the added lines. */
export function patch(
  file: string,
  added: readonly string[],
  removed: readonly string[] = [],
): string {
  return formatPatch({
    isGit: true,
    oldFileName: `a/${file}`,
    newFileName: `b/${file}`,
    oldHeader: undefined,
    newHeader: undefined,
    hunks: [
      {
        oldStart: 1,
        oldLines: removed.length,
        newStart: 1,
        newLines: added.length,
        lines: [...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`)],
      },
    ],
  });
}

/** A PR commit as the shim lists it: parents first parent first, two parents a merge read through the compare endpoint, and `moved` the decoded destinations of the patch's rename and copy sections, stated by the case. */
export interface Commit {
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
export interface Fixture {
  readonly name: string;
  readonly old: string;
  readonly new: string;
  readonly oldMode?: string;
}

/** A PR as the shim serves it. The PR object's counts follow the lists given, unless `counts` says otherwise. */
export interface PrSpec {
  readonly repo?: string;
  /** What the pull request's base names as its repository, `owner/repo`; the API's full name, whatever --repo said. */
  readonly baseRepo?: string;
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
export const blobOf = (ref: string, name: string) => `blob-${ref.slice(0, 4)}-${name}`;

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

/**
 * The files a commit's patch publishes a post-image of: one with hunks that is neither a rename nor a
 * copy, by its unquoted path, holds its added lines, all a test's blob needs. A rename's or copy's
 * destination comes decoded from the case and holds nothing.
 */
function patchFiles(commit: Commit): Map<string, string> {
  const files = new Map<string, string>();
  for (const moved of commit.moved ?? []) files.set(moved, "");
  for (const file of parsePatch(commit.patch)) {
    if (file.hunks.length === 0 || file.isRename || file.isCopy) continue;
    const name = file.newFileName === "/dev/null" ? file.oldFileName : file.newFileName;
    if (name === undefined) continue;
    const added = file.hunks.flatMap((hunk) =>
      hunk.lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1)),
    );
    files.set(name.replace(/^[ab]\//, ""), `${added.join("\n")}\n`);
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
    base: { sha: BASE, repo: { full_name: spec.baseRepo ?? REPO } },
  });
}

/** Every route the --pr form reads for PR 42, keyed by endpoint (plus Accept header); a case overrides the ones it breaks. */
export function prRoutes(spec: PrSpec): Record<string, Route> {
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

export const CLEAN_COMMITS: readonly Commit[] = [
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

export const PROFILE_FIXTURE: Fixture = { name: PROFILE, old: OLD_FIXTURE, new: NEW_FIXTURE };

export const FIXTURE_FLAGS = ["--fixture", FIXTURE_PATH];

export const PR_FLAGS = ["--pr", "42", "--repo", REPO];
