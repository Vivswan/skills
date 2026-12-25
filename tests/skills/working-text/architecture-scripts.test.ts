// Contract tests for the architecture-page scripts of /working-text against a small fixture
// tree. Every CLI case asserts the whole outcome (exit code, full stdout, full
// stderr), so a message the SKILL.md quotes cannot drift unseen; each way the
// declaration or the page can be wrong is seen failing, and the matching tree
// and page are seen passing.

import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import pRetry from "p-retry";
import { ROOT } from "../../../scripts/lib.mts";
import { renderArchitectureMermaid } from "../../../skills/working-text/scripts/architecture/declaration.mts";
import {
  importSpecifiers,
  parseModule,
} from "../../../skills/working-text/scripts/architecture/sources.mts";
import { tempDirs } from "../../helpers/temp-dirs";

const temp = tempDirs();

const SCRIPTS = join(ROOT, "skills", "working-text", "scripts", "architecture");
const ARCH_LINT = join(SCRIPTS, "lint.mts");
const RENDER = join(SCRIPTS, "render-map.mts");
const CHECK_PAGE = join(SCRIPTS, "check-page.mts");
const CLI_TIMEOUT = 60_000;

// Nearly every case spawns a script, and the first spawn of a cold checkout installs and bundles, which
// passes bun's 5 s default under a loaded machine: the file's default is what the suite gives its CLIs.
setDefaultTimeout(CLI_TIMEOUT);

// How long a held run waits for the others, or for the test, before its shim exits 97 naming it.
const HOLD_CAP_S = 120;

// The tests that hold runs allow for the cap and for the installs and builds around it.
const HOLD_TIMEOUT = (HOLD_CAP_S + 60) * 1000;

// The declaration every lint and render case starts from; a variant rewrites one line of it.
const CONFIG = `layers:
  main: [src/main.ts]
  engine: [src/engine/]
  types: [src/types.ts]
exclude:
  - "src/**/*.test.ts"
  - "src/**/mock.ts"
edges:
  main: [engine]
  engine: [types]
`;

// What render-map writes for CONFIG, and what --mermaid prints.
const MAP = `graph TD
  main["src/main.ts"]
  engine["src/engine/"]
  types["src/types.ts"]
  main --> engine
  engine --> types`;

// The tree under CONFIG: an export alias, a default, a star-export cycle, a mock, a test.
const FILES: Record<string, string> = {
  "architecture.yml": CONFIG,
  "src/main.ts": 'import { run } from "./engine/run.ts";\nrun();\n',
  "src/engine/run.ts": [
    'import type { Config } from "../types.ts";',
    "export function run(config?: Config): void {",
    "  void config;",
    "}",
    "function oldName(): void {}",
    "export { oldName as newName };",
    "export const first = 1,",
    "  second = 2;",
    "/* export const hidden = 1; */",
    "export default function main(): void {}",
    "",
  ].join("\n"),
  "src/engine/index.ts": 'export * from "./run.ts";\nexport * as ns from "./mock.ts";\n',
  "src/engine/cycle-a.ts": 'export * from "./cycle-b.ts";\nexport const fromA = 1;\n',
  "src/engine/cycle-b.ts": 'export * from "./cycle-a.ts";\nexport const fromB = 1;\n',
  "src/engine/mock.ts": "export const mock = 1;\n",
  "src/engine/run.test.ts":
    'import { run } from "./run.ts";\nimport { helper } from "../../test/helper.ts";\nrun();\nvoid helper;\n',
  "src/types.ts": "export interface Config {\n  name: string;\n}\n",
  "test/helper.ts": "export const helper = 1;\n",
  "test/engine/run.test.ts": "export const covered = true;\n",
  "docs/.keep": "",
};

let scratch: string;
let fixture: string;

function writeTree(root: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), body);
  }
}

/** A copy of the fixture tree under `name`, with `files` written over it (a config variant, an extra source file). */
function variant(name: string, files: Record<string, string>): string {
  const root = join(scratch, name);
  cpSync(fixture, root, { recursive: true });
  writeTree(root, files);
  return root;
}

interface Outcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(
  script: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Outcome {
  const result = Bun.spawnSync([process.execPath, script, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1", ...env },
  });
  return {
    status: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

const USAGE = {
  lint: [
    "usage: lint.mts [--config <architecture.yml>] [--root <dir>] [--mermaid]",
    "  --config <file>  the layering declaration (default: <root>/architecture.yml)",
    "  --root <dir>     the repository root the paths are relative to (default: cwd)",
    "  --mermaid        print the module map instead of linting",
    "  --help, -h       as the first argument",
    "prints: ok: imports under <roots> match <declaration>",
    "        a problem per line, any detail under it, then refused: <n> problems",
    "exits:  0  the tree matches the declaration",
    "        1  problems: forbidden or stale edges, a file in no layer, a missing or unslashed path",
    "        2  usage, or an unreadable graph or declaration",
  ].join("\n"),
  render: [
    "usage: render-map.mts --page <path> [--config <architecture.yml>] [--root <dir>]",
    "         [--region <name>] [--check]",
    "  --page <path>    the markdown page carrying the generated region",
    "  --config <file>  the layering declaration (default: <root>/architecture.yml)",
    "  --root <dir>     the repository root (default: cwd)",
    "  --region <name>  the generated region's name (default: architecture-map)",
    "  --check          exit 1 when the committed region differs, instead of rewriting it",
    "  --help, -h       as the first argument",
    "prints: ok: wrote <page> region <name>",
    "        ok: <page> region <name> is current",
    "        refused: <page> region <name> differs from <declaration>, under --check",
    "exits:  0  written or already current",
    "        1  drift under --check",
    "        2  usage, a missing page, no region, or an unreadable declaration",
  ].join("\n"),
  page: [
    "usage: check-page.mts --page <path> [--root <dir>] [--repo-url <prefix>] [--expect-diagrams <n>]",
    "  --page <path>          the architecture page to check",
    "  --root <dir>           the repository root the label paths are relative to (default: cwd)",
    "  --repo-url <prefix>    the URL prefix an absolute demonstration link maps onto the root with",
    "                         for example https://github.com/owner/repo/blob/main/",
    "                         a relative link resolves from the page",
    "  --expect-diagrams <n>  the number of concept diagrams the page must carry",
    "  --help, -h             as the first argument",
    "prints: ok: <page> names real code, with the concept diagram count under it",
    "        a problem per line, any remedy under it, then refused: <n> problems in <page>",
    "exits:  0  the page names real code",
    "        1  problems",
    "        2  usage, or an unreadable page",
  ].join("\n"),
};

beforeAll(() => {
  scratch = temp.dir("working-text-");
  fixture = join(scratch, "fixture");
  mkdirSync(fixture);
  writeTree(fixture, FILES);
});

describe("--help", () => {
  test.each<[string, string, string]>([
    ["lint", ARCH_LINT, USAGE.lint],
    ["render-map", RENDER, USAGE.render],
    ["check-page", CHECK_PAGE, USAGE.page],
  ])(
    "%s prints the synopsis, the flag table, prints: and exits: one item per line",
    (_name, script, usage) => {
      expect(run(script, ["--help"], fixture)).toEqual({
        status: 0,
        stdout: `${usage}\n`,
        stderr: "",
      });
      for (const line of usage.split("\n")) expect(line.length).toBeLessThan(100);
    },
  );
});

describe("architecture/lint.mts", () => {
  const green = {
    status: 0,
    stdout: "ok: imports under src match architecture.yml\n",
    stderr: "",
  };

  test("a tree that matches its declaration passes, naming the scanned root", () => {
    expect(run(ARCH_LINT, [], fixture)).toEqual(green);
  });

  test("--config and --root from outside the tree behave the same", () => {
    expect(
      run(ARCH_LINT, ["--config", join(fixture, "architecture.yml"), "--root", fixture], scratch),
    ).toEqual(green);
  });

  test.each<[string, string, string]>([
    [
      "a forbidden import names both files",
      CONFIG.replace("engine: [types]", "engine: []"),
      "forbidden import from engine to types\n  src/engine/run.ts imports src/types.ts\n  move it or declare the edge",
    ],
    [
      "a stale allowance names the edge",
      `${CONFIG}  types: [engine]\n`,
      "stale allowance from types to engine: no file draws it\n  remove it from architecture.yml",
    ],
    [
      "an allowance written twice is one edge, so one stale finding",
      `${CONFIG}  types: [engine, engine]\n`,
      "stale allowance from types to engine: no file draws it\n  remove it from architecture.yml",
    ],
    [
      "a file outside every layer is reported, not dropped",
      CONFIG.replace("  main: [src/main.ts]\n", "").replace("  main: [engine]\n", ""),
      "src/main.ts belongs to no layer in architecture.yml",
    ],
    [
      "a layer path that does not exist is reported",
      CONFIG.replace("types: [src/types.ts]", "types: [src/types.ts, src/nowhere.ts]"),
      "layer types names src/nowhere.ts, which does not exist",
    ],
  ])("%s (exit 1)", (name, config, problem) => {
    const root = variant(name.replace(/\W+/g, "-"), { "architecture.yml": config });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 1,
      stdout: "",
      stderr: `${problem}\nrefused: 1 problem\n`,
    });
  });

  test("a type-only import is an edge: dropping it from the code makes the allowance stale", () => {
    const root = variant("type-only-edge", {
      "src/engine/run.ts": "export function run(): void {}\n",
    });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 1,
      stdout: "",
      stderr:
        "stale allowance from engine to types: no file draws it\n  remove it from architecture.yml\nrefused: 1 problem\n",
    });
  });

  test("an import into a file outside every layer names the importer under the problem", () => {
    const root = variant("import-into-unowned", {
      "architecture.yml": CONFIG.replace("  types: [src/types.ts]\n", "").replace(
        "  engine: [types]\n",
        "",
      ),
    });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 1,
      stdout: "",
      stderr: [
        "src/types.ts belongs to no layer in architecture.yml",
        "  imported by src/engine/run.ts",
        "src/types.ts belongs to no layer in architecture.yml",
        "refused: 2 problems",
        "",
      ].join("\n"),
    });
  });

  test("two edges whose layer names run together are told apart, so neither cancels the other", () => {
    const root = variant("edge-names-run-together", {
      "architecture.yml": [
        "layers:",
        "  a to b: [src/engine/]",
        "  c: [src/types.ts]",
        "  a: [src/main.ts]",
        "  b to c: [src/other.ts]",
        "exclude:",
        '  - "src/**/*.test.ts"',
        '  - "src/**/mock.ts"',
        "edges:",
        "  a: [a to b, b to c]",
        "",
      ].join("\n"),
      "src/other.ts": "export const other = 1;\n",
    });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 1,
      stdout: "",
      stderr: [
        "forbidden import from a to b to c",
        "  src/engine/run.ts imports src/types.ts",
        "  move it or declare the edge",
        "stale allowance from a to b to c: no file draws it",
        "  remove it from architecture.yml",
        "refused: 2 problems",
        "",
      ].join("\n"),
    });
  });

  test("two forbidden edges that print alike keep one order, whichever file is read first", () => {
    const root = variant("edges-print-alike", {
      "architecture.yml": [
        "layers:",
        "  a to b: [src/engine/]",
        "  c: [src/types.ts]",
        "  a: [src/app.ts, src/main.ts]",
        "  b to c: [src/other.ts]",
        "exclude:",
        '  - "src/**/*.test.ts"',
        '  - "src/**/mock.ts"',
        "edges:",
        "  a: [a to b]",
        "",
      ].join("\n"),
      "src/app.ts": 'import { other } from "./other.ts";\nvoid other;\n',
      "src/other.ts": "export const other = 1;\n",
    });
    // src/app.ts is read before src/engine/run.ts, so the pair order, not the read order, puts
    // the engine edge first.
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 1,
      stdout: "",
      stderr: [
        "forbidden import from a to b to c",
        "  src/engine/run.ts imports src/types.ts",
        "  move it or declare the edge",
        "forbidden import from a to b to c",
        "  src/app.ts imports src/other.ts",
        "  move it or declare the edge",
        "refused: 2 problems",
        "",
      ].join("\n"),
    });
  });

  test("an import that resolves to no file is a broken block naming what was tried", () => {
    const root = variant("unresolved-import", {
      "src/main.ts": 'import { x } from "./nowhere.ts";\nvoid x;\n',
    });
    const out = run(ARCH_LINT, [], root);
    expect([out.status, out.stdout]).toEqual([2, ""]);
    expect(out.stderr).toMatch(
      new RegExp(
        [
          '^broken: (.+)/src/main\\.ts imports "\\./nowhere\\.ts", which resolves to no file\\n',
          " {2}tried \\1/src/nowhere with \\.ts, \\.tsx, \\.mts, \\.cts, \\.js, \\.jsx, \\.mjs, \\.cjs\\n",
          " {2}tried \\1/src/nowhere\\.ts/index with the same\\n",
          "next: fix the specifier, or add the file it names\\n$",
        ].join(""),
      ),
    );
  });

  test("exclude drops a file as a SOURCE only: an import INTO an excluded file is still an edge", () => {
    const root = variant("import-into-excluded", {
      "src/main.ts": 'import { run } from "./engine/run.ts";\nimport "./engine/mock.ts";\nrun();\n',
      "architecture.yml": CONFIG.replace("main: [engine]", "main: []"),
    });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 1,
      stdout: "",
      stderr: [
        "forbidden import from main to engine",
        "  src/main.ts imports src/engine/run.ts",
        "  src/main.ts imports src/engine/mock.ts",
        "  move it or declare the edge",
        "refused: 1 problem",
        "",
      ].join("\n"),
    });
  });

  test("a computed dynamic import exits 2 naming file and line, never a dropped edge", () => {
    const root = variant("computed-import", {
      "src/engine/dyn.ts": 'const name = "./run.ts";\n\nexport const load = () => import(name);\n',
    });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 2,
      stdout: "",
      stderr:
        "broken: src/engine/dyn.ts:3 loads a module through a computed specifier\n  the import graph cannot follow it\nnext: use a string literal\n",
    });
  });

  test("an edge naming an undeclared layer is a declaration error (exit 2)", () => {
    const root = variant("typo-layer", {
      "architecture.yml": CONFIG.replace("main: [engine]", "main: [engin]"),
    });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 2,
      stdout: "",
      stderr: 'broken: architecture.yml: edges name "engin", which is not a layer\n',
    });
  });

  test.each<[string, string, string]>([
    [
      "a directory nested inside another layer's directory",
      CONFIG.replace("layers:\n", "layers:\n  all: [src/]\n"),
      "layers all and main overlap on src/main.ts\nnext: keep src/main.ts under one layer",
    ],
    [
      "the same path in two layers",
      CONFIG.replace("types: [src/types.ts]", "types: [src/types.ts, src/main.ts]"),
      "layers main and types overlap on src/main.ts\nnext: keep src/main.ts under one layer",
    ],
  ])("overlapping layers are a declaration error: %s (exit 2)", (name, config, message) => {
    const root = variant(name.replace(/\W+/g, "-"), { "architecture.yml": config });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 2,
      stdout: "",
      stderr: `broken: architecture.yml: ${message}\n`,
    });
  });

  test("--mermaid prints one node per layer and one arrow per declared edge", () => {
    expect(run(ARCH_LINT, ["--mermaid"], fixture)).toEqual({
      status: 0,
      stdout: `${MAP}\n`,
      stderr: "",
    });
  });

  test("an unknown argument exits 2 with the usage", () => {
    expect(run(ARCH_LINT, ["--bogus"], fixture)).toEqual({
      status: 2,
      stdout: "",
      stderr: [
        "usage: unknown argument: --bogus",
        "  lint.mts [--config <architecture.yml>] [--root <dir>] [--mermaid]",
        "next: rerun with --help",
        "",
      ].join("\n"),
    });
  });
});

describe("importSpecifiers", () => {
  test.each<[string, string, string[]]>([
    ["a runtime import", 'import { a } from "./a.js";', ["./a.js"]],
    ["a type-only import", 'import type { A } from "./a.js";', ["./a.js"]],
    ["an inline type import", 'import { type A, b } from "./a.js";', ["./a.js"]],
    ["a side-effect import", 'import "./a.js";', ["./a.js"]],
    ["a re-export", 'export { a } from "./a.js";', ["./a.js"]],
    ["a type re-export", 'export type { A } from "./a.js";', ["./a.js"]],
    ["a star re-export", 'export * from "./a.js";', ["./a.js"]],
    ["a namespace re-export", 'export * as ns from "./a.js";', ["./a.js"]],
    ["a require call", 'const a = require("./a.js");', ["./a.js"]],
    ["a parenthesized require", 'const a = (require)("./a.js");', ["./a.js"]],
    ["a non-null-asserted require", 'const a = require!("./a.js");', ["./a.js"]],
    ["a literal dynamic import", 'const a = await import("./a.js");', ["./a.js"]],
    ["a template-literal dynamic import", "const a = await import(`./a.js`);", ["./a.js"]],
    ["an import in a type position", 'export type A = import("./a.js").A;', ["./a.js"]],
    ["a typeof import in a type position", 'type A = typeof import("./a.js");', ["./a.js"]],
    ["a type-only import-equals", 'import type A = require("./a.js");', ["./a.js"]],
    ["an import-equals", 'import A = require("./a.js");', ["./a.js"]],
    ["an import with attributes", 'import d from "./d.json" with { type: "json" };', ["./d.json"]],
    ["an export ahead of its import", 'export { v };\nimport { v } from "./a.js";', ["./a.js"]],
    ["an optional-call require", 'require?.("./a.js");', ["./a.js"]],
    ["an optional member require", 'module?.require("./a.js");', ["./a.js"]],
    ["a fully optional require chain", 'module?.require?.("./a.js");', ["./a.js"]],
    ["a CommonJS file returning at top level", 'if (x) return;\nrequire("./a.js");', ["./a.js"]],
    ["a package import, which is not an edge", 'import { z } from "zod";', []],
    ["import.meta, which loads nothing", "const dir = import.meta.dir;", []],
    ["a member named import or require", 'o.import("./a.js"); require.resolve("./a.js");', []],
    ["an import inside a comment", '// import("./a.js")\n/* import x from "./b.js" */', []],
    [
      "an import inside a string or template",
      `const s = "import(\\"./a.js\\")"; const t = \`from "./b.js" \${s}\`;`,
      [],
    ],
    [
      "one file named several ways, once",
      'import type { A } from "./a.js"; export { b } from "./a.js"; import "../up.js";',
      ["./a.js", "../up.js"],
    ],
  ])("reads %s", (_case, text, specifiers) => {
    expect(importSpecifiers(text, "x.ts")).toEqual(specifiers);
  });

  test("reads a .tsx file, where JSX text is not code", () => {
    const text = 'import type { A } from "./a.js";\nexport const v = <p>import("./b.js")</p>;\n';
    expect(importSpecifiers(text, "x.tsx")).toEqual(["./a.js"]);
  });

  test.each<[string, string]>([
    ["a computed dynamic import", 'const m = "./a.js";\nawait import(m);'],
    ["a computed require", "const m = name();\nrequire(m);"],
    ["a substituted template specifier", `const x = 1;\nimport(\`./\${x}.js\`);`],
  ])("throws on %s rather than dropping the edge", (_case, text) => {
    expect(() => importSpecifiers(text, "x.ts")).toThrow(
      new Error(
        "x.ts:2 loads a module through a computed specifier\n  the import graph cannot follow it\nnext: use a string literal",
      ),
    );
  });

  test.each(["x.cjs", "x.js"])(
    "a CommonJS %s parses as a script: a strict-mode reserved word is a plain name there",
    (file) => {
      expect(importSpecifiers('const package = require("./a.js");', file)).toEqual(["./a.js"]);
    },
  );

  test("a .js file has no TypeScript grammar: `require < 0 > (x)` is a comparison, not a call", () => {
    expect(importSpecifiers('require < 0 > ("./a.js");', "x.js")).toEqual([]);
    expect(importSpecifiers('require < 0 > ("./a.js");', "x.ts")).toEqual(["./a.js"]);
  });

  test("an export ahead of its import still forwards the imported binding", () => {
    expect(parseModule("x.ts", 'export { v as w };\nimport { v } from "./a.js";').exports).toEqual([
      { name: "w", from: { request: "./a.js", imported: "v" } },
    ]);
  });

  test("a file that does not parse throws naming the line", () => {
    expect(() => importSpecifiers("const = ;", "x.ts")).toThrow(/^x\.ts:1 does not parse: /);
  });
});

describe("self-building scripts", () => {
  // The scripts bundle themselves with their dependencies into <skill>/.build/ on first run, from the pins in
  // the skill's package.json, so a consumer's project never gains a node_modules and the skill folder ends
  // with only the bundle. A scratch copy of the skill runs the real bun; a bun ahead on PATH that fails the
  // build step pins the failure path.
  const SKILL_DIR = join(ROOT, "skills", "working-text");

  function copiedSkill(name: string): string {
    const root = join(scratch, name);
    cpSync(join(SKILL_DIR, "scripts"), join(root, "scripts"), { recursive: true });
    cpSync(join(SKILL_DIR, "package.json"), join(root, "package.json"));
    writeTree(root, {
      "architecture.yml": "layers:\n  a: [src/a.ts]\n",
      "src/a.ts": "export const a = 1;\n",
    });
    return root;
  }

  const green = {
    status: 0,
    stdout: "ok: imports under src match architecture.yml\n",
    stderr: "",
  };
  const lint = (root: string, env?: Record<string, string>): Outcome =>
    run(join(root, "scripts", "architecture", "lint.mts"), [], root, env);

  /** The bundles `.build` holds for the entry `scripts/<entry>.mts`, by name: `<entry>.<fingerprint>.js`. */
  function bundlesOf(root: string, entry: string): string[] {
    const dir = join(root, ".build", entry, "..");
    const stem = `${basename(entry)}.`;
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => name.startsWith(stem) && /^[0-9a-f]{12}\.js$/.test(name.slice(stem.length)))
      .sort()
      .map((name) => join(dir, name));
  }

  test("the first run builds the bundle and runs it, the second runs it as is, an edit builds a new one beside it, and an hour-old one of another fingerprint goes in a later run, never the building one", () => {
    const root = copiedSkill("self-build");
    expect(bundlesOf(root, "architecture/lint")).toEqual([]);
    expect(lint(root)).toEqual(green);
    // Only the bundle is left behind: the install the build needed is gone, and no lockfile was written.
    expect(readdirSync(root).sort()).toEqual([
      ".build",
      "architecture.yml",
      "package.json",
      "scripts",
      "src",
    ]);
    const firstBundles = bundlesOf(root, "architecture/lint");
    expect(firstBundles).toHaveLength(1);
    const first = firstBundles[0] as string;
    expect(readdirSync(join(root, ".build"), { recursive: true }).sort()).toEqual([
      "architecture",
      join("architecture", basename(first)),
    ]);
    const { ino, mtimeMs: mtime } = statSync(first);

    expect(lint(root)).toEqual(green);
    expect(bundlesOf(root, "architecture/lint")).toEqual([first]);
    // The same file, touched: a start marks the bundle used, which is what pruning counts from.
    expect(statSync(first).ino).toBe(ino);
    expect(statSync(first).mtimeMs).toBeGreaterThanOrEqual(mtime);

    // Every script in scripts/ is an input, a sibling the entry imports included, and so is the pin list: a
    // bumped pin alone must not keep running the old package. An edit builds a new bundle beside the old one.
    appendFileSync(join(root, "scripts", "dead-paths.mts"), "\n// edited\n");
    expect(lint(root)).toEqual(green);
    const afterEdit = bundlesOf(root, "architecture/lint");
    expect(afterEdit).toHaveLength(2);
    expect(afterEdit).toContain(first);
    const second = afterEdit.find((bundle) => bundle !== first) as string;
    const manifest = join(root, "package.json");
    writeFileSync(
      manifest,
      readFileSync(manifest, "utf8").replace(
        '"private": true',
        '"private": true,\n  "description": "edited"',
      ),
    );
    expect(lint(root)).toEqual(green);
    const afterPin = bundlesOf(root, "architecture/lint");
    expect(afterPin).toHaveLength(3);
    const third = afterPin.find((bundle) => bundle !== first && bundle !== second) as string;

    // A bundle of another fingerprint goes only once it is over an hour old, and never in the run that builds
    // the current one: the first, aged, goes in a plain run; the second, aged before an edit, outlives the
    // build that edit causes and goes in the run after.
    const hoursAgo = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(first, hoursAgo, hoursAgo);
    expect(lint(root)).toEqual(green);
    expect(bundlesOf(root, "architecture/lint")).toEqual([second, third].sort());
    utimesSync(second, hoursAgo, hoursAgo);
    appendFileSync(join(root, "scripts", "dead-paths.mts"), "// edited again\n");
    expect(lint(root)).toEqual(green);
    expect(bundlesOf(root, "architecture/lint")).toHaveLength(3);
    expect(bundlesOf(root, "architecture/lint")).toContain(second);
    expect(lint(root)).toEqual(green);
    expect(bundlesOf(root, "architecture/lint")).toHaveLength(2);
    expect(bundlesOf(root, "architecture/lint")).not.toContain(second);

    // The current bundle, however old, is touched by its run and stays.
    const current = bundlesOf(root, "architecture/lint").find(
      (bundle) => bundle !== third,
    ) as string;
    utimesSync(current, hoursAgo, hoursAgo);
    expect(lint(root)).toEqual(green);
    expect(bundlesOf(root, "architecture/lint")).toContain(current);
    expect(statSync(current).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });

  /** The pid a spawned entry's bundle prints as its first line, or the entry's stderr as the failure. */
  async function bundlePidOf(proc: ReturnType<typeof Bun.spawn>): Promise<number> {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    let seen = "";
    while (!/bundle \d+\n/.test(seen)) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    const pid = Number(/bundle (\d+)/.exec(seen)?.[1]);
    if (pid > 0) return pid;
    throw new Error(
      `no bundle pid in ${JSON.stringify(seen)}: ${await new Response(proc.stderr as ReadableStream).text()}`,
    );
  }

  /** Whether `pid` is gone within `ms`. */
  async function gone(pid: number, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      await Bun.sleep(50);
    }
    return false;
  }

  function killQuietly(pid: number): void {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }

  test(
    "a signal to the source run reaches the bundle, which ends, and the run ends by the same signal",
    async () => {
      const root = copiedSkill("signal");
      // The entry carries dead-paths.mts's imports and block verbatim, through the guard; its program says its
      // pid and waits to be ended.
      const checkSource = readFileSync(join(root, "scripts", "dead-paths.mts"), "utf8");
      const guardComment = checkSource.indexOf("// Only the command builds");
      const guardEnd = checkSource.indexOf("\n", checkSource.indexOf("\n", guardComment) + 1) + 1;
      const entry = join(root, "scripts", "wait.mts");
      writeFileSync(
        entry,
        `${checkSource.slice(0, guardEnd)}\nconsole.log(\`bundle \${process.pid}\`);\nsetInterval(() => {}, 1000);\n`,
      );
      const proc = Bun.spawn([process.execPath, entry], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });
      let bundlePid = 0;
      try {
        bundlePid = await bundlePidOf(proc);
        proc.kill("SIGTERM");
        // A wrapper that swallowed the signal would wait forever: the bound turns that into a failure the finally cleans.
        const ended = await Promise.race([
          proc.exited,
          Bun.sleep(10_000).then(() => "still running"),
        ]);
        expect(ended).not.toBe("still running");
        expect(proc.signalCode).toBe("SIGTERM");
        expect(await gone(bundlePid, 5_000)).toBe(true);
      } finally {
        // Whatever the assertions did, neither process outlives the test.
        proc.kill("SIGKILL");
        if (bundlePid > 0) killQuietly(bundlePid);
      }
    },
    CLI_TIMEOUT,
  );

  test("an entry below scripts/ finds the skill root and bundles to the same path under .build", () => {
    const root = copiedSkill("nested-entry");
    const head = readFileSync(join(root, "scripts", "architecture", "sources.mts"), "utf8");
    const guard =
      "if (import.meta.main && (await ensureBuilt(import.meta.path))) process.exit();\n";
    const prefix = head.slice(0, head.indexOf(guard) + guard.length);
    const entry = join(root, "scripts", "nested", "entry.mts");
    mkdirSync(join(root, "scripts", "nested"));
    writeFileSync(
      entry,
      `${prefix}const { toString } = await import("mdast-util-to-string");\nconsole.log(toString({ type: "text", value: "nested" }));\n`,
    );
    expect(run(entry, [], root)).toEqual({ status: 0, stdout: "nested\n", stderr: "" });
    expect(bundlesOf(root, "nested/entry")).toHaveLength(1);
    expect(readdirSync(root).sort()).toEqual([
      ".build",
      "architecture.yml",
      "package.json",
      "scripts",
      "src",
    ]);
  });

  test("the source path asks the registry for nothing: a recording bun sees install, build, and the bundle run, while a static import where the source runs asks for the package manifest", async () => {
    // bun names paths as the kernel resolves them: on macOS the temp root is /private/var/..., not /var/....
    const root = realpathSync(copiedSkill("source-path"));
    const binDir = join(scratch, "recording-bun");
    const log = join(scratch, "recording-bun.log");
    mkdirSync(binDir, { recursive: true });
    // The recording bun leaves the bundle a build is asked for, which the block then moves into place.
    writeFileSync(
      join(binDir, "bun"),
      `#!/bin/sh\necho "$1" >> "${log}"\nwhile [ $# -gt 0 ]; do [ "$1" = --outfile ] && : > "$2"; shift; done\n`,
    );
    chmodSync(join(binDir, "bun"), 0o755);
    const cache = join(scratch, "empty-package-cache");

    // Every registry request bun makes lands on this loopback server, so the proof needs no network and no
    // publish on npm can change it. It is its own process: a server inside this one could not answer while
    // spawnSync blocks it, and a request the source path must never make would hang, not fail.
    const requests = join(scratch, "registry-requests.log");
    writeFileSync(
      join(scratch, "registry.ts"),
      [
        'import { appendFileSync } from "node:fs";',
        "const server = Bun.serve({",
        '  hostname: "127.0.0.1",',
        "  port: 0,",
        "  fetch(request) {",
        `    appendFileSync(${JSON.stringify(requests)}, \`\${request.method} \${new URL(request.url).pathname}\\n\`);`,
        '    return new Response("", { status: 404 });',
        "  },",
        "});",
        "console.log(server.port);",
        "",
      ].join("\n"),
    );
    const registry = Bun.spawn([process.execPath, join(scratch, "registry.ts")], {
      stdout: "pipe",
      stderr: "inherit",
    });
    const { value: portLine } = await registry.stdout.getReader().read();
    const url = `http://127.0.0.1:${new TextDecoder().decode(portLine).trim()}`;
    // The three names bun reads for the registry, each set, so none inherited from the shell sends a child to npm.
    const env = {
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      BUN_INSTALL_CACHE_DIR: cache,
      BUN_CONFIG_REGISTRY: url,
      NPM_CONFIG_REGISTRY: url,
      npm_config_registry: url,
    };
    const asked = () =>
      existsSync(requests) ? readFileSync(requests, "utf8").split("\n").filter(Boolean) : [];

    try {
      expect(lint(root, env)).toEqual({ status: 0, stdout: "", stderr: "" });
      expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
        "install",
        "build",
        bundlesOf(root, "architecture/lint")[0] as string,
      ]);
      expect(asked()).toEqual([]);
      expect(!existsSync(cache) || readdirSync(cache).length === 0).toBe(true);

      // The silence is evidence only with its control: a static import where the source runs does ask.
      writeFileSync(
        join(root, "scripts", "control.mts"),
        'import { toString } from "mdast-util-to-string";\nconsole.log(typeof toString);\n',
      );
      const control = run(join(root, "scripts", "control.mts"), [], root, env);
      expect([control.status, control.stdout, control.stderr.split("\n")[0]]).toEqual([
        1,
        "",
        `error: Cannot find package 'mdast-util-to-string' from '${join(root, "scripts", "control.mts")}'`,
      ]);
      expect(asked()).toEqual(["GET /mdast-util-to-string"]);
    } finally {
      registry.kill();
      await registry.exited;
    }
  });

  /** A PATH with no bun on it, whatever the host installed where: one empty directory. */
  function emptyPath(): string {
    const dir = join(scratch, "empty-path");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  test("with no bun on PATH, a cold run ends on a broken block that names the next step, never a crash", () => {
    const root = copiedSkill("no-bun");
    const out = lint(root, { PATH: emptyPath() });
    expect({ status: out.status, stdout: out.stdout }).toEqual({ status: 2, stdout: "" });
    expect(out.stderr).toMatch(
      /^broken: the skill's bundle did not build\n {2}bun could not run, [^\n]+\nnext: put bun on PATH\n$/,
    );
    expect(readdirSync(join(root, ".build"))).toEqual([]);
  });

  test("with no bun on PATH, a warm run ends on the bundle-start block, exit 1", () => {
    const root = copiedSkill("no-bun-warm");
    expect(lint(root).status).toBe(0);
    const out = lint(root, { PATH: emptyPath() });
    expect({ status: out.status, stdout: out.stdout }).toEqual({ status: 1, stdout: "" });
    expect(out.stderr).toMatch(
      /^broken: the bundle did not start, [^\n]+\nnext: put bun on PATH\n$/,
    );
  });

  test("a failing build exits 2 after bun's own error, leaving no bundle and no install behind", () => {
    const root = copiedSkill("failed-build");
    const binDir = join(scratch, "failing-bun");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(
      join(binDir, "bun"),
      `#!/bin/sh\nif [ "$1" = build ]; then echo "fake: build failed" >&2; exit 1; fi\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(binDir, "bun"), 0o755);
    const out = lint(root, { PATH: `${binDir}:${process.env.PATH ?? ""}` });
    expect(out).toEqual({
      status: 2,
      stdout: "",
      stderr:
        "broken: the skill's bundle did not build\n  bun build exited 1\n  fake: build failed\nnext: fix what bun names, then rerun\n",
    });
    // The scratch the build ran in is gone with it; .build holds nothing.
    expect(readdirSync(root).sort()).toEqual([
      ".build",
      "architecture.yml",
      "package.json",
      "scripts",
      "src",
    ]);
    expect(readdirSync(join(root, ".build"))).toEqual([]);
  });

  /**
   * The shell line a shim claims its rank with: the first of 1..8 whose marker it creates under `gate`.
   * The create is the shell's own, `set -C` opening `>` with O_EXCL, because a coreutils mkdir may exit 0
   * on a directory a racing shim just made (uutils 0.10.0, Ubuntu 26.04's). The subshell scopes the
   * option and keeps a failed redirect on a special builtin from ending the shim.
   */
  function claimRank(gate: string): string {
    return `rank=1; until (set -C; : > "${gate}/$rank") 2>/dev/null; do rank=$((rank + 1)); [ $rank -le 8 ] || exit 97; done`;
  }

  test.each<[string, (root: string) => void]>([
    ["first runs", () => {}],
    [
      "rebuilds of a stale bundle",
      (root) => {
        expect(lint(root)).toEqual(green);
        appendFileSync(join(root, "scripts", "dead-paths.mts"), "\n// edited\n");
      },
    ],
  ])(
    "four %s at once: every run is green, each builds with no node_modules under the skill folder, all four run the one new bundle, and no scratch is left",
    async (label, stale) => {
      // A run once renamed its bundle over the one another run had just published and was starting:
      // that run saw "lint.js (deleted)", or ran nothing and exited 0. The shim holds all four at their
      // build step, releases them half a second apart, and logs the inode each run's bundle has.
      const slug = label.replace(/\W+/g, "-");
      const root = realpathSync(copiedSkill(`concurrent-${slug}`));
      stale(root);
      const before = bundlesOf(root, "architecture/lint");
      const binDir = join(scratch, `watching-bun-${slug}`);
      const log = join(scratch, `watching-bun-${slug}.log`);
      const gate = join(scratch, `watching-bun-${slug}-gate`);
      mkdirSync(binDir, { recursive: true });
      mkdirSync(gate);
      writeFileSync(
        join(binDir, "bun"),
        [
          "#!/bin/sh",
          'case "$1" in',
          "  build)",
          `    if [ -e "${join(root, "node_modules")}" ]; then echo "build shared"; else echo "build own"; fi >> "${log}"`,
          `    ${claimRank(gate)}`,
          `    waited=0; until [ "$(ls "${gate}" | wc -l | tr -d ' ')" -ge 4 ]; do`,
          `      [ $waited -lt ${HOLD_CAP_S * 20} ] || { echo "watching-bun: four runs not at their build step within ${HOLD_CAP_S} s, ranks taken: $(ls "${gate}" | xargs)" >&2; exit 97; }`,
          "      sleep 0.05; waited=$((waited + 1)); done",
          "    turn=1; while [ $turn -lt $rank ]; do sleep 0.5; turn=$((turn + 1)); done ;;",
          `  "${join(root, ".build")}"/*) echo "run $(ls -i "$1" | awk '{ print $1 }')" >> "${log}" ;;`,
          "esac",
          `exec "${process.execPath}" "$@"`,
          "",
        ].join("\n"),
      );
      chmodSync(join(binDir, "bun"), 0o755);
      const env = { ...process.env, NO_COLOR: "1", PATH: `${binDir}:${process.env.PATH ?? ""}` };
      const entry = join(root, "scripts", "architecture", "lint.mts");
      const runs = Array.from({ length: 4 }, () =>
        Bun.spawn([process.execPath, entry], { cwd: root, env, stdout: "pipe", stderr: "pipe" }),
      );
      const outcomes = await Promise.all(
        runs.map(async (proc) => ({
          status: await proc.exited,
          stdout: await new Response(proc.stdout).text(),
          stderr: await new Response(proc.stderr).text(),
        })),
      );
      expect(outcomes).toEqual([green, green, green, green]);
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      expect(lines.filter((line) => line.startsWith("build "))).toEqual(Array(4).fill("build own"));
      const handed = lines
        .filter((line) => line.startsWith("run "))
        .map((line) => Number(line.slice(4)));
      expect(new Set(handed).size).toBe(1);
      const fresh = bundlesOf(root, "architecture/lint").filter(
        (bundle) => !before.includes(bundle),
      );
      expect(fresh).toHaveLength(1);
      expect(handed).toEqual(Array(4).fill(statSync(fresh[0] as string).ino));
      expect(run(fresh[0] as string, [], root)).toEqual(green);
      expect(readdirSync(root).sort()).toEqual([
        ".build",
        "architecture.yml",
        "package.json",
        "scripts",
        "src",
      ]);
      const bundles = bundlesOf(root, "architecture/lint").map((bundle) =>
        join("architecture", basename(bundle)),
      );
      expect(readdirSync(join(root, ".build"), { recursive: true }).sort()).toEqual(
        ["architecture", ...bundles].sort(),
      );
    },
    HOLD_TIMEOUT,
  );

  test("a mkdir that says yes to an existing directory cannot hand two runs one rank: four claims at once take ranks 1 to 4", async () => {
    // What uutils mkdir does under a lost race, made certain: every mkdir exits 0. The claim is the shell's
    // own exclusive create, so the ranks stay distinct whatever mkdir answers.
    const gate = join(scratch, "claim-gate");
    const binDir = join(scratch, "agreeable-mkdir");
    mkdirSync(gate);
    mkdirSync(binDir);
    writeFileSync(join(binDir, "mkdir"), '#!/bin/sh\ncommand -p mkdir -p "$@"\n');
    chmodSync(join(binDir, "mkdir"), 0o755);
    const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` };
    const claims = Array.from({ length: 4 }, () =>
      Bun.spawn(["sh", "-c", claimRank(gate)], { env, stdout: "ignore", stderr: "inherit" }),
    );
    expect(await Promise.all(claims.map((claim) => claim.exited))).toEqual([0, 0, 0, 0]);
    expect(readdirSync(gate).sort()).toEqual(["1", "2", "3", "4"]);
  });

  /**
   * A fixture whose shim bun holds each run at its build step, once it has copied its sources, until
   * `release(rank)`, ranks going by arrival; a run reaching its bundle logs the inode it was handed.
   */
  function heldRuns(name: string) {
    const root = realpathSync(copiedSkill(name));
    const binDir = join(scratch, `holding-bun-${name}`);
    const log = join(scratch, `holding-bun-${name}.log`);
    const gate = join(scratch, `holding-bun-${name}-gate`);
    mkdirSync(binDir, { recursive: true });
    mkdirSync(gate);
    writeFileSync(
      join(binDir, "bun"),
      [
        "#!/bin/sh",
        'case "$1" in',
        "  build)",
        `    ${claimRank(gate)}`,
        `    waited=0; until [ -e "${gate}/release-$rank" ]; do [ $waited -lt ${HOLD_CAP_S * 20} ] || { echo "holding-bun: run $rank not released within ${HOLD_CAP_S} s" >&2; exit 97; }; sleep 0.05; waited=$((waited + 1)); done ;;`,
        `  "${join(root, ".build")}"/*) echo "run $(ls -i "$1" | awk '{ print $1 }')" >> "${log}" ;;`,
        "esac",
        `exec "${process.execPath}" "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(join(binDir, "bun"), 0o755);
    const env = { ...process.env, NO_COLOR: "1", PATH: `${binDir}:${process.env.PATH ?? ""}` };
    const entry = join(root, "scripts", "architecture", "lint.mts");
    const start = () =>
      Bun.spawn([process.execPath, entry], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
    const outcome = async (proc: ReturnType<typeof start>): Promise<Outcome> => ({
      status: await proc.exited,
      stdout: await new Response(proc.stdout).text(),
      stderr: await new Response(proc.stderr).text(),
    });
    const atBuildStep = (rank: number): Promise<void> =>
      pRetry(
        () => {
          if (!existsSync(join(gate, String(rank)))) {
            throw new Error(`run ${rank} not at its build step within ${HOLD_CAP_S} s`);
          }
        },
        {
          retries: Number.POSITIVE_INFINITY,
          factor: 1,
          minTimeout: 50,
          maxTimeout: 50,
          maxRetryTime: HOLD_CAP_S * 1000,
        },
      );
    const release = (rank: number) => writeFileSync(join(gate, `release-${rank}`), "");
    return { root, entry, log, start, outcome, atBuildStep, release };
  }

  test(
    "an edit between two runs' copies: the first publishes its old build, the second its new one, and the next run uses the new one",
    async () => {
      // The first run has copied the old sources when the edit lands, the second copies the new ones, and the
      // first publishes first. A bundle reused for being newer than the edit would hand the second run, and
      // every run after it, the old code. The shim holds each run at its build step until released.
      const { root, entry, log, start, outcome, atBuildStep, release } =
        heldRuns("edit-between-copies");

      const first = start();
      let second: ReturnType<typeof start> | undefined;
      try {
        await atBuildStep(1);
        writeFileSync(
          entry,
          // The match line's template, not the help row that quotes its shape.
          readFileSync(entry, "utf8").replace("`ok: imports ${", "`ok: v2 imports ${"),
        );
        const edited = {
          ...green,
          stdout: green.stdout.replace("ok: imports", "ok: v2 imports"),
        };
        second = start();
        await atBuildStep(2);
        release(1);
        expect(await outcome(first)).toEqual(green);
        release(2);
        expect(await outcome(second)).toEqual(edited);
        expect(lint(root)).toEqual(edited);
        const bundles = bundlesOf(root, "architecture/lint");
        expect(bundles).toHaveLength(2);
        const handed = readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => Number(line.slice(4)));
        expect(new Set(handed)).toEqual(new Set(bundles.map((bundle) => statSync(bundle).ino)));
      } finally {
        // Whatever the assertions did, no held run outlives the test: released, it finishes on its own.
        release(1);
        release(2);
        await Promise.all([first.exited, second?.exited]);
      }
    },
    HOLD_TIMEOUT,
  );

  test(
    "a start that reaches an existing bundle through EEXIST touches it, so the next run's prune leaves it",
    async () => {
      // A held run found no bundle and copied its sources; another run then publishes the same fingerprint, so
      // the held run's link fails with EEXIST and it starts the winner's bundle. That start is a use: aged two
      // hours, the bundle comes out fresh, and the prune an edit's steady run performs leaves it.
      const held = heldRuns("eexist-touch");
      const run = held.start();
      try {
        await held.atBuildStep(1);
        expect(lint(held.root)).toEqual(green);
        const bundle = bundlesOf(held.root, "architecture/lint")[0] as string;
        const hoursAgo = new Date(Date.now() - 2 * 3_600_000);
        utimesSync(bundle, hoursAgo, hoursAgo);
        held.release(1);
        expect(await held.outcome(run)).toEqual(green);
        expect(statSync(bundle).mtimeMs).toBeGreaterThan(Date.now() - 60_000);

        appendFileSync(join(held.root, "scripts", "dead-paths.mts"), "\n// edited\n");
        expect(lint(held.root)).toEqual(green);
        expect(lint(held.root)).toEqual(green);
        expect(bundlesOf(held.root, "architecture/lint")).toHaveLength(2);
        expect(bundlesOf(held.root, "architecture/lint")).toContain(bundle);
      } finally {
        held.release(1);
        await run.exited;
      }
    },
    HOLD_TIMEOUT,
  );
});

const PAGE_HEAD = `# Architecture

## One concept

\`\`\`mermaid
flowchart LR
  a["src/engine/run.ts<br>run()"]
\`\`\`

- What the diagram cannot show.

Demonstrated by: [the run test](../test/engine/run.test.ts).

## The module map

`;

const REGION = `<!-- BEGIN GENERATED: architecture-map (bun render-map.mts; derived from architecture.yml) -->
<!-- END GENERATED: architecture-map -->
`;

const RENDERED_REGION = `<!-- BEGIN GENERATED: architecture-map (bun render-map.mts; derived from architecture.yml) -->
\`\`\`mermaid
${MAP}
\`\`\`
<!-- END GENERATED: architecture-map -->
`;

describe("architecture/render-map.mts", () => {
  test("writes the map into the region, then reports it current, then flags drift under --check", () => {
    const root = variant("render", { "docs/architecture.md": PAGE_HEAD + REGION });
    const page = join(root, "docs", "architecture.md");
    expect(run(RENDER, ["--page", page], root)).toEqual({
      status: 0,
      stdout: "ok: wrote docs/architecture.md region architecture-map\n",
      stderr: "",
    });
    expect(readFileSync(page, "utf8")).toBe(PAGE_HEAD + RENDERED_REGION);

    expect(run(RENDER, ["--page", page, "--check"], root)).toEqual({
      status: 0,
      stdout: "ok: docs/architecture.md region architecture-map is current\n",
      stderr: "",
    });

    writeFileSync(join(root, "architecture.yml"), `${CONFIG}  types: [engine]\n`);
    expect(run(RENDER, ["--page", page, "--check"], root)).toEqual({
      status: 1,
      stdout: "",
      stderr:
        "refused: docs/architecture.md region architecture-map differs from architecture.yml\nnext: run without --check to rewrite it\n",
    });
    expect(readFileSync(page, "utf8")).toBe(PAGE_HEAD + RENDERED_REGION);
  });

  test("a hand edit inside the region is drift, and the rewrite restores the map", () => {
    const root = variant("render-hand-edit", {
      "docs/architecture.md": (PAGE_HEAD + RENDERED_REGION).replace(
        "  engine --> types",
        "  engine --> types\n  types --> main",
      ),
    });
    const page = join(root, "docs", "architecture.md");
    expect(run(RENDER, ["--page", page, "--check"], root)).toEqual({
      status: 1,
      stdout: "",
      stderr:
        "refused: docs/architecture.md region architecture-map differs from architecture.yml\nnext: run without --check to rewrite it\n",
    });
    expect(run(RENDER, ["--page", page], root)).toEqual({
      status: 0,
      stdout: "ok: wrote docs/architecture.md region architecture-map\n",
      stderr: "",
    });
    expect(readFileSync(page, "utf8")).toBe(PAGE_HEAD + RENDERED_REGION);
  });

  test("a marker pair quoted inside a fence is text: the real pair renders and reads current", () => {
    const quoted = `Put this in the page:\n\n\`\`\`markdown\n${REGION}\`\`\`\n\n`;
    const root = variant("render-quoted-pair", {
      "docs/architecture.md": PAGE_HEAD + quoted + REGION,
    });
    const page = join(root, "docs", "architecture.md");
    expect(run(RENDER, ["--page", page], root)).toEqual({
      status: 0,
      stdout: "ok: wrote docs/architecture.md region architecture-map\n",
      stderr: "",
    });
    expect(readFileSync(page, "utf8")).toBe(PAGE_HEAD + quoted + RENDERED_REGION);
    expect(run(RENDER, ["--page", page, "--check"], root)).toEqual({
      status: 0,
      stdout: "ok: docs/architecture.md region architecture-map is current\n",
      stderr: "",
    });
  });

  test("a page whose only marker pair is fenced has no region (exit 2, counts 0 and 0)", () => {
    const root = variant("render-only-fenced", {
      "docs/architecture.md": `${PAGE_HEAD}\`\`\`markdown\n${REGION}\`\`\`\n`,
    });
    expect(run(RENDER, ["--page", join(root, "docs", "architecture.md")], root)).toEqual({
      status: 2,
      stdout: "",
      stderr:
        'broken: region "architecture-map" needs exactly one BEGIN and one END marker, found 0 and 0\n',
    });
  });

  test("a page without the region exits 2 naming the marker count", () => {
    const root = variant("render-no-region", { "docs/architecture.md": PAGE_HEAD });
    expect(run(RENDER, ["--page", join(root, "docs", "architecture.md")], root)).toEqual({
      status: 2,
      stdout: "",
      stderr:
        'broken: region "architecture-map" needs exactly one BEGIN and one END marker, found 0 and 0\n',
    });
  });

  test("a page that does not exist exits 2", () => {
    expect(run(RENDER, ["--page", "docs/missing.md"], fixture)).toEqual({
      status: 2,
      stdout: "",
      stderr: "broken: docs/missing.md does not exist\n",
    });
  });

  test("a flag that needs a value and gets another flag is a usage error, never a read of that flag as a path", () => {
    expect(run(RENDER, ["--page", "--check"], fixture)).toEqual({
      status: 2,
      stdout: "",
      stderr: [
        "usage: --page needs a value",
        "  render-map.mts --page <path> [--config <architecture.yml>] [--root <dir>]",
        "    [--region <name>] [--check]",
        "next: rerun with --help",
        "",
      ].join("\n"),
    });
  });

  test("a region name outside lowercase letters, digits, and dashes is a usage error, before any read", () => {
    expect(run(RENDER, ["--page", "docs/missing.md", "--region", "Bad_Name"], fixture)).toEqual({
      status: 2,
      stdout: "",
      stderr: [
        'usage: a region name is lowercase letters, digits, and dashes, not "Bad_Name"',
        "  render-map.mts --page <path> [--config <architecture.yml>] [--root <dir>]",
        "    [--region <name>] [--check]",
        "next: rerun with --help",
        "",
      ].join("\n"),
    });
  });

  test("--page is required", () => {
    expect(run(RENDER, [], fixture)).toEqual({
      status: 2,
      stdout: "",
      stderr: [
        "usage: --page is required",
        "  render-map.mts --page <path> [--config <architecture.yml>] [--root <dir>]",
        "    [--region <name>] [--check]",
        "next: rerun with --help",
        "",
      ].join("\n"),
    });
  });
});

describe("architecture/check-page.mts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const demo = "Demonstrated by: [the run test](../test/engine/run.test.ts).";
  const page = (label: string, tail = demo): string =>
    `# T\n\n\`\`\`mermaid\nflowchart LR\n  a["${label}"]\n\`\`\`\n\n${tail}\n\n## Next\n`;

  let caseIndex = 0;
  let current = "";
  function check(markdown: string, args: string[] = [], root = fixture): Outcome {
    caseIndex += 1;
    current = `docs/case-${caseIndex}.md`;
    writeFileSync(join(root, current), markdown);
    return run(CHECK_PAGE, ["--page", current, ...args], root);
  }

  function passing(diagrams: number): Outcome {
    return {
      status: 0,
      stdout: `ok: ${current} names real code\n  ${diagrams} concept diagram${diagrams === 1 ? "" : "s"}\n`,
      stderr: "",
    };
  }

  function failing(problems: string[]): Outcome {
    return {
      status: 1,
      stdout: "",
      stderr: `${problems.join("\n")}\nrefused: ${problems.length} problem${problems.length === 1 ? "" : "s"} in ${current}\n`,
    };
  }

  test("a real path with an exported symbol and a resolving relative link passes", () => {
    expect(check(page("src/engine/run.ts<br>run()"), ["--expect-diagrams", "1"])).toEqual(
      passing(1),
    );
  });

  test("a caption before the path, symbols across segments and commas, a re-exported type", () => {
    const label = "the runner<br>src/engine/run.ts run()<br>newName(), Config";
    const root = variant("page-types", {
      "src/engine/run.ts": `${FILES["src/engine/run.ts"]}export type { Config } from "../types.ts";\n`,
    });
    expect(check(page(label), [], root)).toEqual(passing(1));
  });

  test("exports are read from the module record: aliases, multi-declarator consts, not comments", () => {
    expect(check(page("src/engine/run.ts<br>newName() second"))).toEqual(passing(1));
    expect(check(page("src/engine/run.ts<br>oldName() hidden"))).toEqual(
      failing([
        '"src/engine/run.ts<br>oldName() hidden": src/engine/run.ts exports no oldName',
        '"src/engine/run.ts<br>oldName() hidden": src/engine/run.ts exports no hidden',
      ]),
    );
  });

  test("a default export is the name default, not the function's own name", () => {
    expect(check(page("src/engine/run.ts<br>default()"))).toEqual(passing(1));
    expect(check(page("src/engine/run.ts<br>main()"))).toEqual(
      failing(['"src/engine/run.ts<br>main()": src/engine/run.ts exports no main']),
    );
  });

  test("export * carries the target's names without its default; export * as ns is ns", () => {
    expect(check(page("src/engine/index.ts<br>run() newName second ns"))).toEqual(passing(1));
    expect(check(page("src/engine/index.ts<br>default() mock"))).toEqual(
      failing([
        '"src/engine/index.ts<br>default() mock": src/engine/index.ts exports no default',
        '"src/engine/index.ts<br>default() mock": src/engine/index.ts exports no mock',
      ]),
    );
  });

  test("an exported import-equals is a symbol of the file", () => {
    const root = variant("export-equals", {
      "src/engine/equals.ts": 'export import R = require("./run.ts");\n',
    });
    expect(check(page("src/engine/equals.ts<br>R"), [], root)).toEqual(passing(1));
  });

  test("a star re-export cycle resolves both files' names and terminates", () => {
    expect(check(page("src/engine/cycle-a.ts<br>fromA fromB"))).toEqual(passing(1));
    expect(check(page("src/engine/cycle-b.ts<br>fromA fromB"))).toEqual(passing(1));
  });

  test("a CRLF page is read line for line", () => {
    const crlf = page("src/engine/run.ts<br>run()").replace(/\n/g, "\r\n");
    expect(check(crlf, ["--expect-diagrams", "1"])).toEqual(passing(1));
  });

  test("a fence with a space before its info string is a diagram", () => {
    const spaced = `# T\n\n\`\`\` mermaid\nflowchart LR\n  a["src/engine/nowhere.ts"]\n\`\`\`\n\n${demo}\n`;
    expect(check(spaced, ["--expect-diagrams", "1"])).toEqual(
      failing(['"src/engine/nowhere.ts": src/engine/nowhere.ts does not exist']),
    );
  });

  test("a mermaid example nested inside a longer fence is that block's text, not a diagram", () => {
    const nested = [
      page("src/engine/run.ts<br>run()"),
      "Authoring example:",
      "",
      "````markdown",
      "```mermaid",
      'flowchart LR\n  a["src/engine/nowhere.ts<br>gone()"]',
      "```",
      "",
      "Demonstrated by: [x](../test/engine/nowhere.test.ts).",
      "````",
      "",
    ].join("\n");
    expect(check(nested, ["--expect-diagrams", "1"])).toEqual(passing(1));
  });

  test("a heading quoted inside a fence does not end the diagram's section", () => {
    const quotedHeading = [
      "# T",
      "",
      "```mermaid",
      "flowchart LR",
      '  a["src/engine/run.ts<br>run()"]',
      "```",
      "",
      "````markdown",
      "## Example",
      "````",
      "",
      demo,
      "",
      "## Next",
      "",
    ].join("\n");
    expect(check(quotedHeading, ["--expect-diagrams", "1"])).toEqual(passing(1));
  });

  test("a GENERATED marker quoted inside a fence opens no region: the diagram after it is a concept", () => {
    const quotedMarker = [
      "# T",
      "",
      "```markdown",
      "<!-- BEGIN GENERATED: architecture-map -->",
      "```",
      "",
      "```mermaid",
      "flowchart LR",
      '  a["src/engine/run.ts<br>run()"]',
      "```",
      "",
      "Some prose.",
      "",
    ].join("\n");
    expect(check(quotedMarker, ["--expect-diagrams", "1"])).toEqual(
      failing([
        'line 7: the diagram has no "Demonstrated by:" line before the next heading',
        '1 concept diagrams but 0 "Demonstrated by:" lines\n  one line per diagram',
      ]),
    );
  });

  test("the real region markers, outside any fence, still exempt and uncount their diagram", () => {
    const real = `${page("src/engine/run.ts<br>run()")}\n${RENDERED_REGION}`;
    expect(check(real, ["--expect-diagrams", "1"])).toEqual(passing(1));
    expect(check(`# T\n\n${RENDERED_REGION}`, ["--expect-diagrams", "0"])).toEqual(passing(0));
  });

  test.each<[string, string]>([
    ["a rectangle", 'a["L"]'],
    ["a round node", 'a("L")'],
    ["a circle", 'a(("L"))'],
    ["a rhombus", 'a{"L"}'],
    ["a hexagon", 'a{{"L"}}'],
    ["a parallelogram", 'a[/"L"/]'],
    ["a reverse parallelogram", 'a[\\"L"\\]'],
    ["a subroutine", 'a[["L"]]'],
    ["a flag", 'a>"L"]'],
    ["a stadium", 'a(["L"])'],
  ])("reads the label of %s", (_case, node) => {
    const shaped = node.replace("L", "src/engine/run.ts nothing()");
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n  ${shaped}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/run.ts nothing()": src/engine/run.ts exports no nothing']),
    );
  });

  test("edge-label text is not a node, in every label form", () => {
    const edges = [
      '  a["src/engine/run.ts run()"] -->|"run()"| b["src/engine/nowhere.ts"]',
      '  a -- goes to --> c["src/types.ts Config"]',
      "  a == and then ==> c",
      "  a -. or maybe .-> c",
      "  a -->|x>0| c",
    ].join("\n");
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n${edges}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/nowhere.ts": src/engine/nowhere.ts does not exist']),
    );
  });

  test.each<[string, string]>([
    ["dashed links", '  a --- b["src/engine/does-not-exist.ts"] --> c["src/engine/run.ts run()"]'],
    ["thick links", '  a === b["src/engine/does-not-exist.ts"] ==> c["src/engine/run.ts run()"]'],
  ])("a chain of bare %s holds no label: every node on it is read", (_case, line) => {
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n${line}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/does-not-exist.ts": src/engine/does-not-exist.ts does not exist']),
    );
  });

  test.each<[string, string]>([
    ["a dashed text label", '  a -- text --> b["src/engine/run.ts nothing()"]'],
    ["a thick text label", '  a == text ==> b["src/engine/run.ts nothing()"]'],
    ["a dotted text label", '  a -. text .-> b["src/engine/run.ts nothing()"]'],
  ])("%s is blanked and its target read", (_case, line) => {
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n${line}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/run.ts nothing()": src/engine/run.ts exports no nothing']),
    );
  });

  test("a | inside a quoted edge label does not end the label: the target node is still read", () => {
    const line = '  a -->|"left | right"| b["src/engine/does-not-exist.ts"]';
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n${line}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/does-not-exist.ts": src/engine/does-not-exist.ts does not exist']),
    );
  });

  test("a | inside a quoted node label opens no edge label: both nodes are read", () => {
    const line = '  a["left | right"] -->|label| b["src/engine/run.ts nothing()"]';
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n${line}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/run.ts nothing()": src/engine/run.ts exports no nothing']),
    );
  });

  test("an astral character earlier on the line does not shift the blanked span", () => {
    const line = '  a["\u{1F600}\u{1F600}"] -->|"text"| b["src/engine/does-not-exist.ts"]';
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n${line}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/does-not-exist.ts": src/engine/does-not-exist.ts does not exist']),
    );
    const blankedAfterEmoji =
      '  a["\u{1F600} caption"] -->|"run()"| b["src/engine/run.ts nothing()"]';
    expect(
      check(`# T\n\n\`\`\`mermaid\nflowchart LR\n${blankedAfterEmoji}\n\`\`\`\n\n${demo}\n`),
    ).toEqual(failing(['"src/engine/run.ts nothing()": src/engine/run.ts exports no nothing']));
  });

  test("an unquoted node beside a labelled edge is still reported", () => {
    const line = '  a["src/engine/run.ts run()"] -->|run()| b[src/engine/run.ts run()]';
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n${line}\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing([`node "${line.trim()}" has an unquoted label\n  quote it so the pins can read it`]),
    );
  });

  test("a node on a %% comment line is not drawn, so it is not checked", () => {
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n  a["src/engine/run.ts run()"]\n  %% b["src/engine/nowhere.ts"]\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(passing(1));
  });

  test("an absolute demonstration link resolves through --repo-url", () => {
    const tail = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;
    expect(check(page("src/engine/run.ts", tail), ["--repo-url", REPO_URL])).toEqual(passing(1));
  });

  test("a diagram inside a generated region needs no demonstration line and is not counted", () => {
    const markdown = `${page("src/engine/run.ts<br>run()")}\n${RENDERED_REGION}`;
    expect(check(markdown, ["--expect-diagrams", "1"])).toEqual(passing(1));
  });

  test("a fence with trailing spaces or four backticks is a diagram to every reader", () => {
    const four = `# T\n\n\`\`\`\`mermaid\nflowchart LR\n  a["src/engine/run.ts<br>run()"]\n\`\`\`\`\n\n${demo}\n`;
    const spaced = `# T\n\n\`\`\`mermaid  \nflowchart LR\n  a["src/engine/nowhere.ts"]\n\`\`\`\n\nSome prose.\n`;
    expect(check(four, ["--expect-diagrams", "1"])).toEqual(passing(1));
    expect(check(spaced, ["--expect-diagrams", "1"])).toEqual(
      failing([
        '"src/engine/nowhere.ts": src/engine/nowhere.ts does not exist',
        'line 3: the diagram has no "Demonstrated by:" line before the next heading',
        '1 concept diagrams but 0 "Demonstrated by:" lines\n  one line per diagram',
      ]),
    );
  });

  test("a node on the header line is read: only the flowchart direction is dropped", () => {
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR; a["src/engine/nowhere.ts"]\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing(['"src/engine/nowhere.ts": src/engine/nowhere.ts does not exist']),
    );
  });

  test.each<[string, string, string[]]>([
    [
      "a missing file",
      "src/engine/nowhere.ts<br>run()",
      ['"src/engine/nowhere.ts<br>run()": src/engine/nowhere.ts does not exist'],
    ],
    [
      "an unexported symbol",
      "src/engine/run.ts<br>fly()",
      ['"src/engine/run.ts<br>fly()": src/engine/run.ts exports no fly'],
    ],
    [
      "a symbol on a directory",
      "src/engine/<br>run()",
      ['"src/engine/<br>run()": src/engine/ is a directory, so it exports no run'],
    ],
    [
      "a caption after the path, which reads as symbols",
      "src/engine/run.ts<br>the runner",
      [
        '"src/engine/run.ts<br>the runner": src/engine/run.ts exports no the',
        '"src/engine/run.ts<br>the runner": src/engine/run.ts exports no runner',
      ],
    ],
    [
      "a token that is neither symbol nor path",
      "src/engine/run.ts run(); newName()",
      [
        '"src/engine/run.ts run(); newName()": "run();" is neither a symbol nor a path\n  after a path, a label lists only exported symbols',
      ],
    ],
    [
      "a mistyped directory hiding as a caption",
      "srcc/engine/run.ts<br>run()",
      [
        '"srcc/engine/run.ts<br>run()": "srcc/engine/run.ts" looks like code but reads as a caption\n  a code segment starts with a path under docs, src, test',
        '"srcc/engine/run.ts<br>run()": "run()" looks like code but reads as a caption\n  a code segment starts with a path under docs, src, test',
      ],
    ],
  ])("rejects %s", (_case, label, problems) => {
    expect(check(page(label))).toEqual(failing(problems));
  });

  test("rejects an unquoted node label", () => {
    const markdown = `# T\n\n\`\`\`mermaid\nflowchart LR\n  a[src/engine/run.ts run()]\n\`\`\`\n\n${demo}\n`;
    expect(check(markdown)).toEqual(
      failing([
        'node "a[src/engine/run.ts run()]" has an unquoted label\n  quote it so the pins can read it',
      ]),
    );
  });

  test("rejects a concept diagram without a demonstration line, and counts the missing line", () => {
    expect(check(page("src/engine/run.ts", "Some prose."))).toEqual(
      failing([
        'line 3: the diagram has no "Demonstrated by:" line before the next heading',
        '1 concept diagrams but 0 "Demonstrated by:" lines\n  one line per diagram',
      ]),
    );
  });

  test.each<[string, string, string[], string[]]>([
    [
      "a relative link to a missing file",
      "Demonstrated by: [x](../test/engine/nowhere.test.ts).",
      [],
      ['line 3: "../test/engine/nowhere.test.ts" names a file that does not exist'],
    ],
    [
      "a relative link to a directory",
      "Demonstrated by: [x](../test/engine/).",
      [],
      ['line 3: "../test/engine/" names a directory, not a test or scenario file'],
    ],
    [
      "no link at all",
      "Demonstrated by: the run test.",
      [],
      ['line 3: the "Demonstrated by:" line links nothing'],
    ],
    [
      "an absolute link with no --repo-url",
      `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`,
      [],
      [
        `line 3: "${REPO_URL}test/engine/run.test.ts" is an absolute link\n  pass --repo-url <prefix> so it can be resolved`,
      ],
    ],
    [
      "an absolute link outside the repository",
      "Demonstrated by: [x](https://example.com/test/engine/run.test.ts).",
      ["--repo-url", REPO_URL],
      [`line 3: "https://example.com/test/engine/run.test.ts" is not a ${REPO_URL} link`],
    ],
    [
      "an absolute link to a missing file",
      `Demonstrated by: [x](${REPO_URL}test/engine/nowhere.test.ts).`,
      ["--repo-url", REPO_URL],
      [`line 3: "${REPO_URL}test/engine/nowhere.test.ts" names a file that does not exist`],
    ],
  ])("rejects a demonstration with %s", (_case, tail, args, problems) => {
    expect(check(page("src/engine/run.ts", tail), args)).toEqual(failing(problems));
  });

  test("a wrong --expect-diagrams count fails naming both numbers", () => {
    expect(check(page("src/engine/run.ts"), ["--expect-diagrams", "2"])).toEqual(
      failing([
        "expected 2 concept diagrams, found 1\n  change --expect-diagrams only when a diagram was added or removed on purpose",
      ]),
    );
  });

  test("a page that does not exist exits 2", () => {
    expect(run(CHECK_PAGE, ["--page", "docs/missing.md"], fixture)).toEqual({
      status: 2,
      stdout: "",
      stderr: "broken: docs/missing.md does not exist\n",
    });
  });

  test("--page is required", () => {
    expect(run(CHECK_PAGE, [], fixture)).toEqual({
      status: 2,
      stdout: "",
      stderr: [
        "usage: --page is required",
        "  check-page.mts --page <path> [--root <dir>] [--repo-url <prefix>] [--expect-diagrams <n>]",
        "next: rerun with --help",
        "",
      ].join("\n"),
    });
  });
});

describe("review findings on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";

  test("an edge naming a prototype property (constructor) is a declaration error, not a node", () => {
    const root = variant("constructor-edge", {
      "architecture.yml":
        "layers:\n  main: [src/main.ts]\n  engine: [src/engine/]\nedges:\n  main: [constructor]\n",
    });
    const out = run(ARCH_LINT, [], root);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain('edges name "constructor", which is not a layer');
  });

  test("two layer names that collapse to one mermaid id get distinct ids", () => {
    const map = renderArchitectureMermaid({
      layers: { "api-v1": ["src/a/"], api_v1: ["src/b/"] },
      exclude: [],
      edges: { "api-v1": ["api_v1"] },
    });
    expect(map).toContain('api_v1["src/a/"]');
    expect(map).toContain('api_v1_2["src/b/"]');
    expect(map).toContain("api_v1 --> api_v1_2");
  });

  test("an export named with $ is a symbol, as ECMAScript allows", () => {
    const root = variant("dollar-export", {
      "src/engine/dollar.ts": "export const $run = 1;\n",
      "docs/dollar.md": [
        "# T",
        "",
        "```mermaid",
        "flowchart LR",
        '  a["src/engine/dollar.ts<br>$run"]',
        "```",
        "",
        `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`,
        "",
      ].join("\n"),
    });
    const out = run(CHECK_PAGE, ["--page", "docs/dollar.md", "--repo-url", REPO_URL], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });

  test("one demonstration line proves one diagram: two fences under one heading need two lines", () => {
    const fence = '```mermaid\nflowchart LR\n  a["src/engine/run.ts<br>run()"]\n```';
    const root = variant("shared-demo", {
      "docs/shared.md": `# T\n\n${fence}\n\n${fence}\n\nDemonstrated by: [x](${REPO_URL}test/engine/run.test.ts).\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/shared.md", "--repo-url", REPO_URL], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain(
      'line 8: the diagram has no "Demonstrated by:" line before the next heading',
    );
  });
});

describe("second Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";

  test("a declaration of root-level files alone passes naming those files as the scanned place", () => {
    const root = variant("root-level-only", {
      "architecture.yml": "layers:\n  app: [main.ts]\n",
      "main.ts": "export const main = 1;\n",
    });
    expect(run(ARCH_LINT, [], root)).toEqual({
      status: 0,
      stdout: "ok: imports in the declared root-level files match architecture.yml\n",
      stderr: "",
    });
  });

  test("a root-level file a layer owns is scanned, so its undeclared import is forbidden", () => {
    const root = variant("root-level-file", {
      "architecture.yml": "layers:\n  app: [main.ts]\n  lib: [src/lib.ts]\nedges: {}\n",
      "main.ts": 'import { x } from "./src/lib.ts";\nvoid x;\n',
      "src/lib.ts": "export const x = 1;\n",
    });
    const out = run(ARCH_LINT, [], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("forbidden import from app to lib\n  main.ts imports src/lib.ts");
  });

  test("a demonstration link with a title resolves to its destination, not to the title", () => {
    const root = variant("titled-demo", {
      "docs/titled.md": [
        "# T",
        "",
        "```mermaid",
        "flowchart LR",
        '  a["src/engine/run.ts<br>run()"]',
        "```",
        "",
        `Demonstrated by: [case](${REPO_URL}test/engine/run.test.ts "scenario").`,
        "",
      ].join("\n"),
    });
    const out = run(CHECK_PAGE, ["--page", "docs/titled.md", "--repo-url", REPO_URL], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });
});

describe("third Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const mermaid = (fence: string, label: string) =>
    `${fence}mermaid\nflowchart LR\n  a["${label}"]\n${fence}`;

  test("module.require loads a module, so its undeclared edge is forbidden", () => {
    const root = variant("module-require", { "src/main.ts": 'module.require("./types.ts");\n' });
    const out = run(ARCH_LINT, [], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain(
      "forbidden import from main to types\n  src/main.ts imports src/types.ts",
    );
  });

  test("a tilde-fenced diagram is a diagram: its missing path is reported and it is counted", () => {
    const root = variant("tilde-fence", {
      "docs/tilde.md": `# T\n\n${mermaid("~~~", "src/engine/nowhere.ts")}\n\nDemonstrated by: [x](${REPO_URL}test/engine/run.test.ts).\n`,
    });
    const out = run(
      CHECK_PAGE,
      ["--page", "docs/tilde.md", "--repo-url", REPO_URL, "--expect-diagrams", "1"],
      root,
    );
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("src/engine/nowhere.ts does not exist");
    expect(out.stderr).not.toContain("expected 1 concept diagrams");
  });

  test("a demonstration link with a query or percent escapes resolves to the file", () => {
    const root = variant("query-demo", {
      "docs/query.md": `# T\n\n${mermaid("```", "src/engine/run.ts<br>run()")}\n\nDemonstrated by: [a](${REPO_URL}test/engine/run.test.ts?plain=1), [b](${REPO_URL}test/engine/run%2Etest.ts).\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/query.md", "--repo-url", REPO_URL], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });

  test("a Setext heading closes a section, so a demonstration under it does not prove the diagram above", () => {
    const root = variant("setext-section", {
      "docs/setext.md": `# T\n\n${mermaid("```", "src/engine/run.ts<br>run()")}\n\nNext section\n------------\n\nDemonstrated by: [x](${REPO_URL}test/engine/run.test.ts).\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/setext.md", "--repo-url", REPO_URL], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain(
      'line 3: the diagram has no "Demonstrated by:" line before the next heading',
    );
  });
});

describe("fourth Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const diagram = (label: string) => `\`\`\`mermaid\nflowchart LR\n  a["${label}"]\n\`\`\``;
  const demo = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;

  test("a directory named without its trailing slash is a finding, not an empty layer", () => {
    const root = variant("dir-no-slash", {
      "architecture.yml":
        "layers:\n  main: [src/main.ts]\n  engine: [src/engine]\n  types: [src/types.ts]\nedges:\n  main: [engine]\n  engine: [types]\n",
    });
    const out = run(ARCH_LINT, [], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain(
      "layer engine names src/engine, a directory\n  write it as src/engine/ so its files are scanned",
    );
  });

  test("a four-space-indented mermaid fence is quoted code, not a diagram", () => {
    const root = variant("indented-fence", {
      "docs/indented.md": `# T\n\n    ${diagram("src/engine/nowhere.ts").split("\n").join("\n    ")}\n\n${diagram("src/engine/run.ts<br>run()")}\n\n${demo}\n`,
    });
    const out = run(
      CHECK_PAGE,
      ["--page", "docs/indented.md", "--repo-url", REPO_URL, "--expect-diagrams", "1"],
      root,
    );
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });

  test("a box path or a demonstration link that resolves outside the repository is a finding", () => {
    const root = variant("escape", {
      "docs/escape.md": `# T\n\n${diagram("src/../../etc/passwd")}\n\nDemonstrated by: [x](../../../../../../../../etc/passwd).\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/escape.md", "--repo-url", REPO_URL], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("src/../../etc/passwd escapes the repository");
    expect(out.stderr).toContain("resolves outside the repository");
  });

  test("an unmatched BEGIN GENERATED marker is reported instead of hiding every later diagram", () => {
    const root = variant("unmatched-region", {
      "docs/region.md": `# T\n\n<!-- BEGIN GENERATED: typo -->\n\n${diagram("src/engine/run.ts<br>run()")}\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/region.md", "--repo-url", REPO_URL], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("line 3: BEGIN GENERATED: typo is never closed");
  });
});

describe("sixth Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const diagram = (label: string) => `\`\`\`mermaid\nflowchart LR\n  a["${label}"]\n\`\`\``;
  const demo = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;

  test("a root-level file is a path: a box naming a missing main.ts is a finding", () => {
    const root = variant("root-file-box", {
      "docs/root.md": `# T\n\n${diagram("missing-main.ts")}\n\n${demo}\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/root.md", "--repo-url", REPO_URL], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("missing-main.ts does not exist");
  });

  test("a reference-style demonstration link resolves through its definition", () => {
    const root = variant("ref-demo", {
      "docs/ref.md": `# T\n\n${diagram("src/engine/run.ts<br>run()")}\n\nDemonstrated by: [case][run].\n\n[run]: ${REPO_URL}test/engine/run.test.ts\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/ref.md", "--repo-url", REPO_URL], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });

  test("an absolute demonstration URL that traverses past the prefix is a finding", () => {
    const root = variant("url-traverse", {
      "docs/url.md": `# T\n\n${diagram("src/engine/run.ts<br>run()")}\n\nDemonstrated by: [x](${REPO_URL}../../../../../../../../etc/passwd).\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/url.md", "--repo-url", REPO_URL], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("resolves outside the repository");
  });

  test("a name two star re-exports both carry is ambiguous, so a box naming it is a finding", () => {
    const root = variant("star-ambiguity", {
      "src/engine/a.ts": "export const value = 1;\n",
      "src/engine/b.ts": "export const value = 2;\n",
      "src/engine/both.ts": 'export * from "./a.ts";\nexport * from "./b.ts";\n',
      "docs/star.md": `# T\n\n${diagram("src/engine/both.ts<br>value")}\n\n${demo}\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/star.md", "--repo-url", REPO_URL], root);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("src/engine/both.ts exports no value");
  });
});

describe("seventh Copilot round on the moved scripts", () => {
  test("a layer path with a parent segment or a leading slash is a declaration error", () => {
    const root = variant("escaping-layer", {
      "architecture.yml": "layers:\n  main: [src/main.ts]\n  shared: [../shared/]\nedges: {}\n",
    });
    const out = run(ARCH_LINT, [], root);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain(
      "layer shared names ../shared/, which leaves the repository\nnext: write it relative to the repository root",
    );
  });
});

describe("eighth Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const diagram = (label: string) => `\`\`\`mermaid\nflowchart LR\n  a["${label}"]\n\`\`\``;
  const demo = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;

  test("a named re-export and an imported-then-exported name keep the binding they forward", () => {
    const root = variant("named-reexport-binding", {
      "src/engine/a.ts": "export const value = 1;\n",
      "src/engine/b.ts": 'export { value } from "./a.ts";\n',
      "src/engine/c.ts": 'import { value } from "./a.ts";\nexport { value };\n',
      "src/engine/both.ts":
        'export * from "./a.ts";\nexport * from "./b.ts";\nexport * from "./c.ts";\n',
      "docs/named.md": `# T\n\n${diagram("src/engine/both.ts<br>value")}\n\n${demo}\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/named.md", "--repo-url", REPO_URL], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });

  test("two star paths to the same binding are one export, not an ambiguity", () => {
    const root = variant("star-same-binding", {
      "src/engine/a.ts": "export const value = 1;\n",
      "src/engine/b.ts": 'export * from "./a.ts";\n',
      "src/engine/both.ts": 'export * from "./a.ts";\nexport * from "./b.ts";\n',
      "docs/star.md": `# T\n\n${diagram("src/engine/both.ts<br>value")}\n\n${demo}\n`,
    });
    const out = run(CHECK_PAGE, ["--page", "docs/star.md", "--repo-url", REPO_URL], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });
});

describe("ninth Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const demo = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;

  test("a layer path with a . segment is a declaration error, since the scanner never emits one", () => {
    const root = variant("dot-segment", {
      "architecture.yml":
        "layers:\n  main: [./src/main.ts]\n  engine: [src/engine/]\nedges:\n  main: [engine]\n",
    });
    const out = run(ARCH_LINT, [], root);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain(
      "layer main names ./src/main.ts\nnext: write it without the . segment",
    );
  });

  test("a fence inside a block quote, and a four-space-indented fence-like line inside a fence, are both quoted text", () => {
    const quoted =
      "> ```markdown\n> <!-- BEGIN GENERATED: architecture-map -->\n> <!-- END GENERATED: architecture-map -->\n> ```";
    const nested =
      "````markdown\n    ```\n<!-- BEGIN GENERATED: architecture-map -->\n<!-- END GENERATED: architecture-map -->\n````";
    const root = variant("quoted-fences", {
      "docs/quoted.md": `# T\n\n${quoted}\n\n${nested}\n\n\`\`\`mermaid\nflowchart LR\n  a["src/engine/run.ts<br>run()"]\n\`\`\`\n\n${demo}\n\n## Map\n\n<!-- BEGIN GENERATED: architecture-map -->\n<!-- END GENERATED: architecture-map -->\n`,
    });
    const page = run(
      CHECK_PAGE,
      ["--page", "docs/quoted.md", "--repo-url", REPO_URL, "--expect-diagrams", "1"],
      root,
    );
    expect([page.status, page.stderr]).toEqual([0, ""]);
    const rendered = run(RENDER, ["--page", "docs/quoted.md"], root);
    expect([rendered.status, rendered.stderr]).toEqual([0, ""]);
  });
});

describe("eleventh Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const demo = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;

  test("a block-quoted fence closes on a > line without the optional space, so the page after it is read", () => {
    const quoted = '> ```mermaid\n> flowchart LR\n>   a["src/engine/nowhere.ts"]\n>```';
    const root = variant("quote-closer", {
      "docs/closer.md": `# T\n\n${quoted}\n\n\`\`\`mermaid\nflowchart LR\n  a["src/engine/run.ts<br>run()"]\n\`\`\`\n\n${demo}\n`,
    });
    const out = run(
      CHECK_PAGE,
      ["--page", "docs/closer.md", "--repo-url", REPO_URL, "--expect-diagrams", "2"],
      root,
    );
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("src/engine/nowhere.ts does not exist");
    expect(out.stderr).not.toContain("expected 2 concept diagrams");
  });
});

describe("twelfth Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const diagram = '```mermaid\nflowchart LR\n  a["src/engine/run.ts<br>run()"]\n```';
  const demo = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;

  test("an indented ATX heading closes the section, so a demonstration under it does not prove the diagram above", () => {
    const root = variant("indented-heading", {
      "docs/indented-heading.md": `# T\n\n${diagram}\n\n  ## Next\n\n${demo}\n`,
    });
    const out = run(
      CHECK_PAGE,
      ["--page", "docs/indented-heading.md", "--repo-url", REPO_URL],
      root,
    );
    expect(out.status).toBe(1);
    expect(out.stderr).toContain(
      'line 3: the diagram has no "Demonstrated by:" line before the next heading',
    );
  });

  test("a block-quoted marker pair is page text to the renderer; the one real pair renders", () => {
    const quoted =
      "> <!-- BEGIN GENERATED: architecture-map -->\n> <!-- END GENERATED: architecture-map -->";
    const root = variant("quoted-markers", {
      "docs/quoted-markers.md": `# T\n\n${quoted}\n\n## Map\n\n<!-- BEGIN GENERATED: architecture-map -->\n<!-- END GENERATED: architecture-map -->\n`,
    });
    const out = run(RENDER, ["--page", "docs/quoted-markers.md"], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });
});

describe("thirteenth Copilot round on the moved scripts", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const diagram = '```mermaid\nflowchart LR\n  a["src/engine/run.ts<br>run()"]\n```';
  const demo = `Demonstrated by: [x](${REPO_URL}test/engine/run.test.ts).`;

  test("a layer named end gets an id mermaid can parse", () => {
    const map = renderArchitectureMermaid({
      layers: { end: ["src/end/"] },
      exclude: [],
      edges: {},
    });
    expect(map).toContain('end_["src/end/"]');
    expect(map).not.toMatch(/^ {2}end\[/m);
  });

  test("indented markers are markers to the page check too: an unmatched one is reported and a matched pair hides its map", () => {
    const root = variant("indented-markers", {
      "docs/unmatched.md": `# T\n\n  <!-- BEGIN GENERATED: typo -->\n\n${diagram}\n\n${demo}\n`,
      "docs/matched.md": `# T\n\n${diagram}\n\n${demo}\n\n## Map\n\n  <!-- BEGIN GENERATED: architecture-map -->\n${diagram}\n  <!-- END GENERATED: architecture-map -->\n`,
    });
    const unmatched = run(
      CHECK_PAGE,
      ["--page", "docs/unmatched.md", "--repo-url", REPO_URL],
      root,
    );
    expect(unmatched.stderr).toContain("line 3: BEGIN GENERATED: typo is never closed");
    const matched = run(
      CHECK_PAGE,
      ["--page", "docs/matched.md", "--repo-url", REPO_URL, "--expect-diagrams", "1"],
      root,
    );
    expect([matched.status, matched.stderr]).toEqual([0, ""]);
  });

  test("CRLF marker lines render", () => {
    const root = variant("crlf-markers", {
      "docs/crlf.md":
        "# T\r\n\r\n<!-- BEGIN GENERATED: architecture-map -->\r\n<!-- END GENERATED: architecture-map -->\r\n",
    });
    const out = run(RENDER, ["--page", "docs/crlf.md"], root);
    expect([out.status, out.stderr]).toEqual([0, ""]);
  });
});

describe("codex round on the tree reading", () => {
  const REPO_URL = "https://github.com/octo/example/blob/main/";
  const diagram = '```mermaid\nflowchart LR\n  a["src/engine/run.ts<br>run()"]\n```';

  test("a marker is one line: a comment whose hint spans lines is no region to the renderer or the page check", () => {
    const comments = `<!-- BEGIN GENERATED: architecture-map (\na note\n) -->\n\n${diagram}\n\n<!-- END GENERATED: architecture-map (\na note\n) -->\n`;
    const root = variant("multiline-comment", { "docs/multi.md": `# T\n\n${comments}` });
    expect(run(RENDER, ["--page", "docs/multi.md"], root)).toEqual({
      status: 2,
      stdout: "",
      stderr:
        'broken: region "architecture-map" needs exactly one BEGIN and one END marker, found 0 and 0\n',
    });
    const page = run(CHECK_PAGE, ["--page", "docs/multi.md", "--repo-url", REPO_URL], root);
    expect(page.status).toBe(1);
    expect(page.stderr).toContain(
      'line 7: the diagram has no "Demonstrated by:" line before the next heading',
    );
  });
});
