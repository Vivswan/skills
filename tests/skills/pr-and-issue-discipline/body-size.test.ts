import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { measurePartOne } from "../../../skills/pr-and-issue-discipline/scripts/body-size.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// The size check is the gate the skill page runs before every publish, and what would drift
// silently is the count: the cap the page states (150 words, 200 for the measured shape), where
// part one ends, what a fence or a comment hides, and the exit a gate chains on. Fixtures are
// hand-written example text. A fake `gh` first on the child's PATH records the exact invocation
// and serves a hand-written reply, so no test reaches the network.

const SCRIPT = join(ROOT, "skills", "pr-and-issue-discipline", "scripts", "body-size.mts");
const CAP = 150;
const CAP_MEASURED = 200;

const FAKE_GH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_FAKE_LOG"
if [ -n "$GH_FAKE_FAIL" ]; then echo "$GH_FAKE_FAIL" >&2; exit 1; fi
cat "$GH_FAKE_REPLY"
`;

const temps = tempDirs();
const binDir = temps.dir("body-size-bin-");
writeFileSync(join(binDir, "gh"), FAKE_GH);
chmodSync(join(binDir, "gh"), 0o755);

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface Stub {
  readonly input?: string;
  readonly env?: Record<string, string>;
}

/** n words of example prose, each a token with a digit. */
function prose(n: number): string {
  return Array.from({ length: n }, (_, i) => `word${i + 1}`).join(" ");
}

/** A before/after body of n words: a heading, a fence, a comment, prose, then a part two of 40 words. */
function body(n: number): string {
  return [
    "## Before",
    "",
    "```text",
    "$ example-tool run",
    "fenced output words never count",
    "```",
    "",
    "<!-- a template instruction that is not prose -->",
    prose(n - 1),
    "",
    "<details>",
    "<summary>Technical details</summary>",
    "",
    prose(40),
    "",
    "</details>",
    "",
  ].join("\n");
}

function run(args: string[], stub: Stub = {}): Run {
  const proc = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    input: stub.input,
    env: { ...process.env, ...stub.env },
    stdio: [stub.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

function fileWith(text: string): string {
  const file = join(temps.dir("body-size-body-"), "body.md");
  writeFileSync(file, text);
  return file;
}

/** The environment a `--pr` run sees: the fake first on PATH, its reply, and where it logs its arguments. */
function ghEnv(reply: string, fail = ""): { env: Record<string, string>; log: string } {
  const dir = temps.dir("body-size-gh-");
  const log = join(dir, "calls.log");
  const replyFile = join(dir, "reply.json");
  writeFileSync(log, "");
  writeFileSync(replyFile, reply);
  return {
    env: {
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      GH_FAKE_LOG: log,
      GH_FAKE_REPLY: replyFile,
      GH_FAKE_FAIL: fail,
    },
    log,
  };
}

describe("the cap the page states, through --file", () => {
  test.each<[string, number, string[], number, string]>([
    [
      "one under passes",
      CAP - 1,
      [],
      0,
      `part one: 149 words, cap 150, ends at line 11 (<details>)`,
    ],
    ["at the cap passes", CAP, [], 0, `part one: 150 words, cap 150, ends at line 11 (<details>)`],
    [
      "one over fails, and the line still goes to stdout",
      CAP + 1,
      [],
      1,
      `part one: 151 words, cap 150, over by 1, ends at line 11 (<details>)`,
    ],
    [
      "the measured shape's cap",
      CAP_MEASURED,
      ["--measured"],
      0,
      `part one: 200 words, cap 200, ends at line 11 (<details>)`,
    ],
    [
      "one over the measured cap",
      CAP_MEASURED + 1,
      ["--measured"],
      1,
      `part one: 201 words, cap 200, over by 1, ends at line 11 (<details>)`,
    ],
  ])("%s", (_name, words, flags, status, line) => {
    const result = run(["--file", fileWith(body(words)), ...flags]);
    expect(result).toEqual({ status, stdout: `${line}\n`, stderr: "" });
  });

  test("a body with no <details> tag is part one to its last line", () => {
    const text = ["## What this changes", "", prose(5), "```text", "x", "```", ""].join("\n");
    expect(run(["--file", fileWith(text)])).toEqual({
      status: 0,
      stdout: "part one: 8 words, cap 150, ends at line 6 (no <details>: the whole body)\n",
      stderr: "",
    });
  });
});

describe("what counts as prose", () => {
  // Each row is a rule the page states or a shape a template body carries. The awk block the
  // script replaced counted them the same way, save the three rows that name their difference.
  test.each<[string, string, ReturnType<typeof measurePartOne>]>([
    [
      "a token without a letter or digit is not a word",
      "## Heading - item | cell -> next 42",
      { words: 5, endLine: 1, boundary: "end" },
    ],
    [
      "a four-backtick fence quotes a three-backtick one whole",
      "````markdown\n```bash\ninner words\n```\nstill fenced\n````\nafter two",
      { words: 2, endLine: 7, boundary: "end" },
    ],
    [
      "a tilde fence closes only on tildes",
      "~~~\n```\nwords inside\n~~~\nout one",
      { words: 2, endLine: 5, boundary: "end" },
    ],
    [
      "a closing fence is the marker alone",
      "```\nwords\n``` not a closer\nmore\n```\nout",
      { words: 1, endLine: 6, boundary: "end" },
    ],
    [
      "a comment hides its text, a fence marker and a tag inside it; prose after its closer counts",
      "before <!-- hidden\n```\n<details>\nstill hidden --> after\nlast",
      { words: 3, endLine: 5, boundary: "end" },
    ],
    [
      "an inline comment is cut and the words around it count",
      "left <!-- cut away --> right",
      { words: 2, endLine: 1, boundary: "end" },
    ],
    [
      "a comment runs to the next closer, past a -- inside it (the awk block read to the line's end)",
      "left <!-- a -- b --> right <!-- c --> end",
      { words: 3, endLine: 1, boundary: "end" },
    ],
    [
      "a <details> tag inside a fence does not end part one",
      "```\n<details>\n```\nreal words\n<details>\nhidden",
      { words: 2, endLine: 5, boundary: "details" },
    ],
    [
      "CRLF line endings close a fence, so the prose after it counts (the awk block never closed one)",
      "one two\r\n```\r\nx\r\n```\r\nthree four\r\n<details>\r\n",
      { words: 4, endLine: 6, boundary: "details" },
    ],
    [
      "a no-break space joins a token, as awk's blanks do",
      "one\u00a0two three",
      { words: 2, endLine: 1, boundary: "end" },
    ],
    [
      "a fraction sign is neither a letter nor a digit",
      "half \u00bd done",
      { words: 2, endLine: 1, boundary: "end" },
    ],
    [
      "letters and decimal digits of any script count (awk's C locale counted ASCII alone)",
      "\u00e9t\u00e9 \u65e5\u672c\u8a9e \u0663",
      { words: 3, endLine: 1, boundary: "end" },
    ],
    ["an empty body", "", { words: 0, endLine: 0, boundary: "end" }],
  ])("%s", (_name, text, expected) => {
    expect(measurePartOne(text)).toEqual(expected);
  });
});

describe("the input forms", () => {
  test("with no flag the body comes from stdin, the same heredoc that feeds gh", () => {
    expect(run([], { input: body(3) })).toEqual({
      status: 0,
      stdout: "part one: 3 words, cap 150, ends at line 11 (<details>)\n",
      stderr: "",
    });
  });

  test("--pr reads the body field of `gh pr view <n> --json body`", () => {
    const gh = ghEnv(JSON.stringify({ body: body(7) }));
    expect(run(["--pr", "12"], { env: gh.env })).toEqual({
      status: 0,
      stdout: "part one: 7 words, cap 150, ends at line 11 (<details>)\n",
      stderr: "",
    });
    expect(readFileSync(gh.log, "utf8")).toBe("pr view 12 --json body\n");
  });

  test("--repo goes to gh after the number", () => {
    const gh = ghEnv(JSON.stringify({ body: body(1) }));
    expect(run(["--pr", "12", "--repo", "octocat/repo"], { env: gh.env }).status).toBe(0);
    expect(readFileSync(gh.log, "utf8")).toBe("pr view 12 --json body --repo octocat/repo\n");
  });

  test.each<[string, Record<string, string>, string]>([
    [
      "a failed gh read exits 3 with gh's message, never a count of zero",
      ghEnv("", "GraphQL: Could not resolve to a PullRequest with the number of 12.").env,
      "gh pr view 12 failed (exit 1): GraphQL: Could not resolve to a PullRequest",
    ],
    [
      "a reply without a body field exits 3",
      ghEnv(JSON.stringify({ number: 12 })).env,
      "gh pr view 12 returned no body field",
    ],
    ["a reply that is not JSON exits 3", ghEnv("not json").env, "gh pr view 12 printed no JSON"],
    ["no gh on PATH exits 3", { PATH: temps.dir("body-size-nobin-") }, "gh: "],
  ])("%s", (_name, env, message) => {
    const result = run(["--pr", "12"], { env });
    expect(result.status).toBe(3);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
  });

  test("a missing file exits 3, naming it", () => {
    const missing = join(temps.dir("body-size-missing-"), "absent.md");
    const result = run(["--file", missing]);
    expect(result.status).toBe(3);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(missing);
    expect(result.stderr).toContain("ENOENT");
  });
});

describe("usage", () => {
  // The script's own refusals are quoted whole; a refusal parseArgs raises is pinned by the token it
  // names, since its wording is the runtime's.
  test.each<[string[], string]>([
    [["--pr"], "--pr"],
    [["--pr", "abc"], "--pr needs a pull request number, got 'abc'"],
    [["--repo", "octocat/repo"], "--repo goes with --pr"],
    [["--pr", "12", "--repo", ""], "--repo needs [host/]owner/repo, got ''"],
    [["--pr", "12", "--repo", "not-a-slug"], "--repo needs [host/]owner/repo, got 'not-a-slug'"],
    [["--pr", "1", "--file", "x"], "--pr and --file are two input forms; give one"],
    [["--file", ""], "--file needs a path"],
    [["--file", "a", "b"], "'b'"],
    [["--bogus"], "--bogus"],
  ])("%j exits 2 with the reason and the usage", (args, reason) => {
    const result = run(args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    const diagnostic = result.stderr.slice(0, result.stderr.indexOf("\n\n"));
    expect(diagnostic.startsWith("body-size.mts: ")).toBe(true);
    expect(diagnostic).toContain(reason);
    expect(result.stderr).toContain("\n\nusage: body-size.mts ");
  });

  test("--help and -h print the usage to stdout, exit 0, and agree, wherever they sit", () => {
    const long = run(["--help"]);
    expect({ status: long.status, stderr: long.stderr }).toEqual({ status: 0, stderr: "" });
    expect(long.stdout.startsWith("usage: body-size.mts ")).toBe(true);
    for (const named of ["--pr <n>", "--repo", "--file", "--measured", "exits:"]) {
      expect(long.stdout).toContain(named);
    }
    expect(run(["-h"])).toEqual(long);
    expect(run(["--pr", "12", "--help"])).toEqual(long);
  });
});
