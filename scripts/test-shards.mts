#!/usr/bin/env bun
// The CI test matrix behind checks.yml, one JSON line for the workflow's fromJSON: one shard per
// directory that owns test files, tests/repo or a tests/skills/<skill> holding one. A new skill's
// tests get a job with no workflow edit. A skill without tests gets none. Each shard runs by its
// path, so a test file under tests/ outside every shard would never run in CI: it is exit 2 here,
// named, and the shards job goes red.
//   test-shards.mts [--root <dir>]    one JSON line: [{"name":"repo","path":"tests/repo"},...]

import { statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { errorMessage, ROOT } from "./lib.mts";

const USAGE = `usage: test-shards.mts [--root <dir>]
  --root  the repository root to read (default: this checkout)
prints: the CI test shards as one JSON line, sorted by path:
        [{"name": "repo", "path": "tests/repo"}, {"name": "<skill>", "path": "tests/skills/<skill>"}, ...]
        tests/repo and every tests/skills/<skill> that holds a test file, however deep
        a test file is what bun test discovers: *.test.*, *_test.*, *.spec.*, *_spec.* in a JavaScript-like
        extension, in any case, dot-files included, a symlink to one counted where the link sits
        one in a hidden directory, which bun test skips, counts as outside every shard
exits: 0 the shards were printed
       2 a bad argument (an unknown flag, a --root that is no directory), no test file under tests/ at all,
         or a test file under tests/ that no shard covers (tests/x.test.ts, tests/helpers/x_test.ts,
         tests/skills/x.spec.ts, tests/.x.test.ts, tests/repo/.hidden/x.test.ts), each named on stderr`;

const TEST_TREE = new Bun.Glob("tests/**/*");
const TEST_FILE = /(\.test|_test|\.spec|_spec)\.(js|jsx|ts|tsx|mjs|cjs|mts|cts)$/i;
const HIDDEN_DIR = /(^|\/)\.[^/]+\//;
const REPO_TEST = /^tests\/repo\//;
const SKILL_TEST = /^tests\/skills\/([^/]+)\//;

/** One job of the matrix: `name` is its label in the checks list, `path` what `bun run test` gets. */
interface Shard {
  readonly name: string;
  readonly path: string;
}

/** The shard a test file belongs to. A hidden directory, which bun test skips, yields none. */
function shardOf(testPath: string): Shard | undefined {
  if (HIDDEN_DIR.test(testPath)) return undefined;
  if (REPO_TEST.test(testPath)) return { name: "repo", path: "tests/repo" };

  const skill = SKILL_TEST.exec(testPath)?.[1];
  if (skill !== undefined) return { name: skill, path: `tests/skills/${skill}` };

  return undefined;
}

/**
 * The shards of a checkout and the test files under tests/ outside every shard. A test file is what
 * bun test discovers, dot-files and symlinked files included. Hidden entries are scanned as well, so
 * a test under a hidden directory is a named stray, never a silent miss.
 */
function shardsOf(root: string): { shards: Shard[]; strays: string[] } {
  const byPath = new Map<string, Shard>();
  const strays: string[] = [];

  const scan = { cwd: root, onlyFiles: true, dot: true, followSymlinks: true };
  for (const path of TEST_TREE.scanSync(scan)) {
    if (!TEST_FILE.test(path)) continue;

    const shard = shardOf(path);
    if (shard === undefined) strays.push(path);
    else byPath.set(shard.path, shard);
  }

  // Test order is not shard order: `a-b/` sorts before `a/`, while `tests/skills/a` sorts before `tests/skills/a-b`.
  const shards = [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  return { shards, strays: strays.sort() };
}

/** The flags. Throws on a bad flag, or on a --root that is no directory. */
function readArgs(argv: readonly string[]): { root: string; help: boolean } {
  const { values } = parseArgs({
    args: [...argv],
    options: { root: { type: "string" }, help: { type: "boolean", short: "h" } },
    allowPositionals: false,
    strict: true,
  });
  if (values.help === true) return { root: ROOT, help: true };

  const root = values.root === undefined ? ROOT : resolve(values.root);
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`--root ${root}: not a directory`);
  }

  return { root, help: false };
}

if (import.meta.main) {
  let args: { root: string; help: boolean };
  try {
    args = readArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`test-shards: ${errorMessage(error)}\n${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }

  const { shards, strays } = shardsOf(args.root);
  if (strays.length > 0) {
    const fix = "move each under tests/repo/ or tests/skills/<skill>/, outside hidden directories";
    console.error(`test-shards: ${strays.length} test file(s) outside every shard; ${fix}:`);
    for (const stray of strays) console.error(`  ${stray}`);
    process.exit(2);
  }

  if (shards.length === 0) {
    console.error("test-shards: no test file under tests/; an empty matrix would test nothing.");
    process.exit(2);
  }

  console.log(JSON.stringify(shards));
}
