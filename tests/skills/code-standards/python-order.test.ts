import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import {
  checkFiles,
  escapeProperty,
  pythonFiles,
} from "../../../skills/code-standards/scripts/python-order.mts";
import { tempDirs } from "../../helpers/temp-dirs";

const CHECK = join(ROOT, "skills", "code-standards", "scripts", "python-order.mts");
const temp = tempDirs();

const LATE = "is assigned below the first def";
const FORWARD = "defined below";
const LATE_RULE = "module constants sit in one block after the imports";
const FORWARD_RULE = "a function sits above its callers";
const LATE_ROW = `${LATE} [${LATE_RULE}]`;
const FORWARD_ROW = `${FORWARD} [${FORWARD_RULE}]`;
const NEXT = "next: reorder where it reads better, readability and beauty come first";
const BROKEN =
  "broken: 1 file could not be read, so the run is incomplete\n  bad/broken.py:1: invalid syntax\nnext: fix what each line names, then rerun\n";

const IN_ORDER = `"""Transcribe a video."""
import json
from pathlib import Path

__all__ = ["transcribe"]

SEGMENTS: dict[tuple[str, str], list[str]] = {}
DEFAULT_MODEL = "base"

Window = tuple[float, float]


def read_cache(cache: Path) -> list[str] | None:
    if not cache.exists():
        return None

    return json.loads(cache.read_text())


def transcribe(video: Path, model: str = DEFAULT_MODEL) -> list[str]:
    key = (str(video), model)

    if key not in SEGMENTS:
        SEGMENTS[key] = read_cache(video) or []

    return SEGMENTS[key]


if __name__ == "__main__":
    transcribe(Path("a.mp4"))
`;

function tree(files: Record<string, string | Buffer>): string {
  const root = temp.dir("python-order-");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** CI sets GITHUB_ACTIONS, so only a case that asks passes it to the child. */
function runCheck(cwd: string, args: readonly string[], inActions = false) {
  const env = { ...process.env };
  delete env.GITHUB_ACTIONS;
  if (inActions) env.GITHUB_ACTIONS = "true";

  const proc = spawnSync("bun", [CHECK, ...args], { cwd, encoding: "utf8", env });
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** The whole result of a run, so every case asserts the exit, stdout, and stderr together. */
const outcome = (run: ReturnType<typeof runCheck>) => [run.status, run.stdout, run.stderr];

/** A finding as the analysis reads it: its line, the defect, and the rule it reads against. */
const messages = (root: string, ...files: string[]) =>
  checkFiles(files.map((f) => join(root, f))).findings.map(
    (f) => `${f.line}: ${f.message} [${f.rule}]`,
  );

describe("the two orderings Python reads for the reviewer", () => {
  // One axis varies: the module. Each row is a shape the analysis once read wrongly, or a scope rule Python owns.
  test.each<[string, string, string | Buffer, string[]]>([
    [
      "an assignment below the first def is named wherever it sits at module level, a walrus and the main guard's else branch included, the exact main guard's body excepted; a type alias or class above the defs is not",
      "late.py",
      [
        "import os",
        "",
        "Row = dict[str, int]",
        "",
        "class Point:",
        "    x: int",
        "",
        "def read() -> None:",
        "    local = 1",
        "    return None",
        "",
        'CACHE_DIR = os.environ.get("CACHE")',
        "SEEN: set[str] = set()",
        "",
        "try:",
        "    import tomllib",
        "except ImportError:",
        "    tomllib = None",
        "",
        "def main() -> None:",
        "    read()",
        "",
        "if (FLAG := os.getenv('FLAG')):",
        "    print(FLAG)",
        "",
        'if __name__ != "__main__":',
        "    IMPORTED = True",
        "",
        'if __name__ == "__main__":',
        "    args = main()",
        "else:",
        "    LOADED = True",
        "",
      ].join("\n"),
      [
        `12: CACHE_DIR ${LATE_ROW}`,
        `13: SEEN ${LATE_ROW}`,
        `18: tomllib ${LATE_ROW}`,
        `23: FLAG ${LATE_ROW}`,
        `27: IMPORTED ${LATE_ROW}`,
        `32: LOADED ${LATE_ROW}`,
      ],
    ],
    [
      "a function naming a later def is reported once per name, at the function's def line; a name the function binds itself is not",
      "forward.py",
      [
        "def main(items: list[str], flag: bool) -> None:",
        "    if flag:",
        "        parse(items)",
        "    parse(items)",
        "    handlers = [render]",
        "    import json as items",
        "    squares = [parse for parse in items]",
        "    return None",
        "",
        "def parse(items: list[str]) -> None:",
        "    return None",
        "",
        "def render(parse: str) -> str:",
        "    return parse",
        "",
        "def items() -> None:",
        "    return None",
        "",
      ].join("\n"),
      [`1: main uses parse, ${FORWARD_ROW}`, `1: main uses render, ${FORWARD_ROW}`],
    ],
    [
      "a read is the module's name only where Python says so: a comprehension variable, a lambda parameter, or an inner local of that name is passed over; an inner global declaration and a comprehension's iterable count",
      "scopes.py",
      [
        "def main(items: list[str]) -> None:",
        "    values = [helper for helper in items]",
        "    helper()",
        "    squares = [later for later in items]",
        "    f = lambda helper: helper + 1",
        "    g = (lambda: later(x) for x in items)",
        "    h = [fourth for fourth in fourth()]",
        "",
        "    def inner() -> None:",
        "        global third",
        "        third()",
        "",
        "    def shadow(third: int) -> int:",
        "        return third",
        "",
        "def helper() -> None:",
        "    return None",
        "",
        "def later(x: int) -> int:",
        "    return x",
        "",
        "def third() -> None:",
        "    return None",
        "",
        "def fourth() -> list[int]:",
        "    return []",
        "",
      ].join("\n"),
      [
        `1: main uses fourth, ${FORWARD_ROW}`,
        `1: main uses helper, ${FORWARD_ROW}`,
        `1: main uses later, ${FORWARD_ROW}`,
        `1: main uses third, ${FORWARD_ROW}`,
      ],
    ],
    [
      "a def inside a module-level if or try is a module function: it is ordered, and it starts the constants' deadline",
      "compound.py",
      [
        "import os",
        "",
        "if os.name == 'nt':",
        "    def first() -> None:",
        "        helper()",
        "",
        "LIMIT = 3",
        "",
        "def helper() -> None:",
        "    return None",
        "",
      ].join("\n"),
      [`4: first uses helper, ${FORWARD_ROW}`, `7: LIMIT ${LATE_ROW}`],
    ],
    [
      "the main guard closes the module: a def or any statement after it is named",
      "tail.py",
      [
        "def main() -> None:",
        "    return None",
        "",
        'if __name__ == "__main__":',
        "    main()",
        "",
        "def straggler() -> None:",
        "    return None",
        "",
      ].join("\n"),
      ['7: a statement follows the if __name__ == "__main__": block [the guard closes the module]'],
    ],
    [
      "a generic def (PEP 695) is ordered like any other",
      "generic.py",
      [
        "def first[T](item: T) -> T:",
        "    return helper(item)",
        "",
        "def helper[T](item: T) -> T:",
        "    return item",
        "",
      ].join("\n"),
      [`1: first uses helper, ${FORWARD_ROW}`],
    ],
    [
      "a top-level function is read whole, its nested def included; a method is not ordered",
      "nested.py",
      [
        "class Runner:",
        "    def run(self) -> None:",
        "        helper()",
        "",
        "def outer() -> None:",
        "    def inner() -> None:",
        "        helper()",
        "    inner()",
        "",
        "def helper() -> None:",
        "    return None",
        "",
      ].join("\n"),
      [`5: outer uses helper, ${FORWARD_ROW}`],
    ],
    [
      "a coding cookie is honored: Latin-1 source parses as Python itself would parse it",
      "latin.py",
      Buffer.concat([
        Buffer.from("# coding: latin-1\n", "ascii"),
        Buffer.from('LABEL = "Z\xfcrich"\n', "latin1"),
        Buffer.from(
          "def main() -> None:\n    later()\n\ndef later() -> None:\n    return None\n",
          "ascii",
        ),
      ]),
      [`3: main uses later, ${FORWARD_ROW}`],
    ],
  ])("%s", (_name, file, content, expected) => {
    const root = tree({ [file]: content });
    expect(messages(root, file)).toEqual(expected);
  });
});

describe("the command", () => {
  test("walks directories for .py files, skipping the environments, and prints file:line: message, then the closing block with the rule once, exit 0: a finding warns, never fails the run", () => {
    const root = tree({
      "pkg/a.py": "def f() -> None:\n    g()\n\ndef g() -> None:\n    return None\n",
      "pkg/sub/b.py": "X = 1\n",
      ".venv/lib/c.py": "def f() -> None:\n    g()\n\ndef g() -> None:\n    return None\n",
      "node_modules/d.py": "def f() -> None:\n    g()\n",
      "pkg/__pycache__/e.py": "def f() -> None:\n    g()\n",
      "pkg/notes.txt": "def f(): g()",
    });
    expect(pythonFiles([root]).map((f) => f.slice(root.length + 1))).toEqual([
      "pkg/a.py",
      "pkg/sub/b.py",
    ]);
    // Overlapping inputs name a file once, so a finding prints once.
    expect(pythonFiles([join(root, "pkg"), join(root, "pkg", "a.py")])).toHaveLength(2);

    const run = runCheck(root, ["pkg"]);
    expect(outcome(run)).toEqual([
      0,
      `pkg/a.py:1: f uses g, ${FORWARD}\n`,
      ["ok: 1 finding, a place to look", `  ${FORWARD_RULE}`, NEXT, ""].join("\n"),
    ]);
  });

  test("under GitHub Actions each finding is also a ::warning command on the file's absolute path, so the run shows annotations and stays green; a plain shell gets the plain lines alone", () => {
    // The runner rewrites an absolute file= under the workspace relative to it, so a step run from a subdirectory annotates the right file.
    // It splits the properties on commas and unescapes %25, so the path and the message carry the toolkit's escapes.
    const root = tree({
      "src,v2/a.py": [
        "def f() -> None:",
        "    g()",
        "",
        "TOTAL[100 % 7] = 1",
        "",
        "def e() -> None:",
        "    g()",
        "",
        "def g() -> None:",
        "    return None",
        "",
      ].join("\n"),
    });
    const forward = `f uses g, ${FORWARD}`;
    const late = `TOTAL[100 % 7] ${LATE}`;
    const second = `e uses g, ${FORWARD}`;

    // TMPDIR itself may contain a comma or a percent sign.
    const file = `${escapeProperty(root)}/src%2Cv2/a.py`;

    // Three findings under two rules: the closing block, on stderr, names each rule once, in the
    // order met, while stdout stays the findings alone for a tool to collect.
    const block = [
      "ok: 3 findings, places to look",
      `  ${FORWARD_RULE}`,
      `  ${LATE_RULE}`,
      NEXT,
      "",
    ].join("\n");

    const annotated = runCheck(root, ["src,v2"], true);
    expect(outcome(annotated)).toEqual([
      0,
      [
        `src,v2/a.py:1: ${forward}`,
        `::warning file=${file},line=1::${forward}: ${FORWARD_RULE}`,
        `src,v2/a.py:4: ${late}`,
        `::warning file=${file},line=4::TOTAL[100 %25 7] ${LATE}: ${LATE_RULE}`,
        `src,v2/a.py:6: ${second}`,
        `::warning file=${file},line=6::${second}: ${FORWARD_RULE}`,
        "",
      ].join("\n"),
      block,
    ]);

    const plain = runCheck(root, ["src,v2"]);
    expect(outcome(plain)).toEqual([
      0,
      [`src,v2/a.py:1: ${forward}`, `src,v2/a.py:4: ${late}`, `src,v2/a.py:6: ${second}`, ""].join(
        "\n",
      ),
      block,
    ]);
  });

  test("a file Python cannot parse outranks the findings: one run prints them, annotated under GitHub Actions, and still exits 2, so a broken file never hides behind a green run", () => {
    const root = tree({
      "pkg/a.py": "def f() -> None:\n    g()\n\ndef g() -> None:\n    return None\n",
      "bad/broken.py": "def (:\n",
      "bad/bytes.py": Buffer.from('X = 1\nY = "\xff"\n', "latin1"),
    });

    const run = runCheck(root, ["."], true);
    expect([run.status, run.stdout]).toEqual([
      2,
      `pkg/a.py:1: f uses g, ${FORWARD}\n::warning file=${escapeProperty(root)}/pkg/a.py,line=1::f uses g, ${FORWARD}: ${FORWARD_RULE}\n`,
    ]);
    // Undecodable bytes past the first line are a decode error, a per-file row like a syntax error,
    // in Python's own words, at line 0; the finding's rule still prints, under the broken verdict.
    const [verdict, syntax, bytes, label, rule, next, tail] = run.stderr.split("\n");
    expect([verdict, syntax, label, rule, next, tail]).toEqual([
      "broken: 2 files could not be read, so the run is incomplete",
      "  bad/broken.py:1: invalid syntax",
      "  rules behind the findings above:",
      `    ${FORWARD_RULE}`,
      "next: fix what each line names, then rerun",
      "",
    ]);
    expect(bytes).toMatch(/^ {2}bad\/bytes\.py:0: .*decode/);
  });

  test("a clean tree ends on one ok line, a tree with no .py file says so; a file Python cannot read ends broken, naming the line, exit 2", () => {
    const root = tree({ "ok.py": IN_ORDER, "bad/broken.py": "def (:\n", "empty/notes.txt": "" });

    const clean = runCheck(root, ["ok.py"]);
    expect(outcome(clean)).toEqual([0, "", "ok: 1 file in order\n"]);

    const none = runCheck(root, ["empty"]);
    expect(outcome(none)).toEqual([0, "", "ok: no .py file under the paths\n"]);

    const broken = runCheck(root, ["."]);
    expect(outcome(broken)).toEqual([2, "", BROKEN]);
  });

  test("a usage error ends on the synopsis and --help, never the whole help, naming the path as typed; an interpreter that cannot run or that exits ends broken; all exit 2", () => {
    const root = tree({ "ok.py": IN_ORDER, "notes.txt": "def f(): g()\n" });
    const usage = (fact: string) =>
      `usage: ${fact}\n  python-order.mts [--python <exe>] <path>...\nnext: rerun with --help\n`;

    expect(outcome(runCheck(root, []))).toEqual([2, "", usage("no path given")]);
    expect(outcome(runCheck(root, ["notes.txt"]))).toEqual([
      2,
      "",
      usage("notes.txt is not a .py file"),
    ]);
    expect(outcome(runCheck(root, ["gone.py"]))).toEqual([2, "", usage("gone.py does not exist")]);
    expect(outcome(runCheck(root, ["--python=", "ok.py"]))).toEqual([
      2,
      "",
      usage("--python needs an interpreter"),
    ]);

    // parseArgs words its own refusals. A quoted token is pinned to end the verdict, so a cut inside
    // it or an explanation after it fails; the ambiguous-option case is pinned by its option and by
    // the one-line shape, since its explanation follows a newline.
    for (const [args, token] of [
      [["--bogus", "ok.py"], "'--bogus'"],
      [["--python", "--bad", "ok.py"], "--python"],
      [["--Part'. Draft", "ok.py"], "'--Part'. Draft'"],
    ] as const) {
      const badFlag = runCheck(root, [...args]);
      const [verdict, ...rest] = badFlag.stderr.split("\n");
      expect([badFlag.status, badFlag.stdout]).toEqual([2, ""]);
      expect(verdict?.startsWith("usage: ")).toBe(true);
      expect(verdict).toContain(token);
      if (token.startsWith("'")) expect(verdict?.endsWith(token)).toBe(true);
      else expect(verdict?.endsWith(".")).toBe(false); // the runtime's sentence lost its period
      expect(rest).toEqual([
        "  python-order.mts [--python <exe>] <path>...",
        "next: rerun with --help",
        "",
      ]);
    }

    const noPython = runCheck(root, ["--python", "no-such-python-xyz", "ok.py"]);
    expect([noPython.status, noPython.stdout]).toEqual([2, ""]);
    expect(noPython.stderr).toMatch(
      /^broken: no-such-python-xyz could not run\n {2}[^\n]+\nnext: install python3, or pass --python <exe>\n$/,
    );

    const silent = runCheck(root, ["--python", "false", "ok.py"]);
    expect(outcome(silent)).toEqual([
      2,
      "",
      "broken: false exited 1\n  it printed nothing on stderr\n",
    ]);
  });
});
