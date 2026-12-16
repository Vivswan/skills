import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// pending-review.mts talks to GitHub only through gh. Each case runs the real script as a child
// with a gh shim first on PATH that records every call and plays canned replies in order. The
// shim serves every review of the PR, so which one revise picks is the script's selection, not
// the filter's.

const SCRIPT = join(ROOT, "skills", "reply-and-review-discipline", "scripts", "pending-review.mts");
const temp = tempDirs();

const EXIT_OK = 0;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;
const EXIT_BROKEN = 3;
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const PR = "repos/octocat/fetcher/pulls/123";
const HOST = "ghe.example.com";
const USAGE_HEAD = "usage: pending-review.mts stage --pr <n>";
const IS_ROOT = process.getuid?.() === 0;

const SUMMARY = {
  path: "src/fetch.ts",
  line: 12,
  side: "RIGHT",
  body: "Review summary (copy into the summary box)\n\n[comment, not approve yet]\n\n**Works:** ...",
};
const RANGED = {
  path: "src/fetch.ts",
  start_line: 40,
  start_side: "RIGHT",
  line: 44,
  side: "RIGHT",
  body: "[blocking] The retry loop never stops on a 4xx. Please break on any status under 500.",
};
const CROSS = {
  path: "src/fetch.ts",
  start_line: 90,
  start_side: "LEFT",
  line: 44,
  side: "RIGHT",
  body: "[question] Was dropping the whole retry budget intended? The removed lines kept one.",
};

const SHIM = [
  "#!/usr/bin/env bash",
  "# gh test double: record this call, play the next canned reply.",
  "set -u",
  'n=$(( $(cat "$GH_SHIM_DIR/count" 2>/dev/null || echo 0) + 1 ))',
  'printf "%s" "$n" > "$GH_SHIM_DIR/count"',
  'printf "%s\\n" "$@" > "$GH_SHIM_DIR/call-$n.argv"',
  'cat > "$GH_SHIM_DIR/call-$n.stdin"',
  'env | grep -E "^(NO_COLOR|CLICOLOR_FORCE)=" > "$GH_SHIM_DIR/call-$n.color" || true',
  "# the records stay readable under whatever umask the script runs with",
  'chmod 600 "$GH_SHIM_DIR/count" "$GH_SHIM_DIR/call-$n.argv" "$GH_SHIM_DIR/call-$n.stdin" "$GH_SHIM_DIR/call-$n.color"',
  'if [ ! -f "$GH_SHIM_DIR/reply-$n.out" ]; then',
  '  echo "gh shim: no reply planned for call $n: $*" >&2',
  "  exit 99",
  "fi",
  'cat "$GH_SHIM_DIR/reply-$n.out"',
  '[ -f "$GH_SHIM_DIR/reply-$n.err" ] && cat "$GH_SHIM_DIR/reply-$n.err" >&2',
  'exit "$(cat "$GH_SHIM_DIR/reply-$n.code")"',
  "",
].join("\n");

interface Reply {
  readonly out?: string;
  readonly err?: string;
  readonly code?: number;
}

/** One recorded gh call: its argv, its stdin, and the NO_COLOR and CLICOLOR_FORCE lines of its environment. */
interface Call {
  readonly argv: string[];
  readonly stdin: string;
  readonly color: string;
}

interface Run {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: Call[];
}

interface RunOptions {
  /** Extra variables for the script's environment. */
  readonly env?: Record<string, string>;

  /** Run the script under this umask, through sh. */
  readonly umask?: string;
}

/** A scratch dir holding the shim and the canned replies, in call order. */
function planned(replies: Reply[]): string {
  const dir = temp.dir("pending-review-");
  writeFileSync(join(dir, "gh"), SHIM);
  chmodSync(join(dir, "gh"), 0o755);
  replies.forEach((reply, index) => {
    const n = index + 1;
    writeFileSync(join(dir, `reply-${n}.out`), reply.out ?? "");
    writeFileSync(join(dir, `reply-${n}.code`), String(reply.code ?? 0));
    if (reply.err !== undefined) writeFileSync(join(dir, `reply-${n}.err`), reply.err);
  });
  return dir;
}

function callsIn(dir: string): Call[] {
  const calls: Call[] = [];
  for (let n = 1; existsSync(join(dir, `call-${n}.argv`)); n += 1) {
    const argv = readFileSync(join(dir, `call-${n}.argv`), "utf8").split("\n");
    argv.pop();
    calls.push({
      argv,
      stdin: readFileSync(join(dir, `call-${n}.stdin`), "utf8"),
      color: readFileSync(join(dir, `call-${n}.color`), "utf8"),
    });
  }
  return calls;
}

function run(dir: string, args: string[], options: RunOptions = {}): Run {
  const command = ["bun", SCRIPT, ...args];
  const argv =
    options.umask === undefined
      ? command
      : ["sh", "-c", 'umask "$0"; exec "$@"', options.umask, ...command];
  const child = Bun.spawnSync(argv, {
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GH_SHIM_DIR: dir,
      ...options.env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.exitCode === null) throw new Error(`the script was killed by ${child.signalCode}`);
  return {
    status: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
    calls: callsIn(dir),
  };
}

/** The diagnostic a usage error prints ahead of the usage text. */
function diagnostic(result: Run): string {
  return result.stderr.split(`\n\n${USAGE_HEAD}`)[0] as string;
}

function commentsFile(dir: string, content: unknown): string {
  const path = join(dir, "comments.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function stage(dir: string, file: string, env?: Record<string, string>): Run {
  return run(dir, ["stage", "--pr", "123", "--repo", "octocat/fetcher", "--comments", file], {
    env,
  });
}

function revise(dir: string, out: string = join(dir, "saved.json"), options?: RunOptions): Run {
  return run(dir, ["revise", "--pr", "123", "--repo", "octocat/fetcher", "--out", out], options);
}

function savedIn(dir: string): unknown {
  return JSON.parse(readFileSync(join(dir, "saved.json"), "utf8"));
}

/** The argv of a paginated read of `path`, whatever the projection passed to --jq. */
function pagedRead(path: string, host?: string): string[] {
  const anyFilter = expect.any(String) as unknown as string;
  const hostArgs = host === undefined ? [] : ["--hostname", host];
  return ["api", ...hostArgs, "--paginate", path, "--jq", anyFilter];
}

const headRead: Reply = { out: `${HEAD}\n` };
const posted: Reply = { out: `{"id": 1001, "state": "PENDING", "commit_id": "${HEAD}"}\n` };
const checkout: Reply = {
  out: `{"nameWithOwner":"octocat/fetcher","url":"https://${HOST}/octocat/fetcher"}\n`,
};

describe("stage", () => {
  test("reads the head SHA, then POSTs commit_id and the comments on stdin with no event", () => {
    const dir = planned([headRead, posted]);

    const result = stage(dir, commentsFile(dir, [SUMMARY]));

    expect(result.stderr).toBe("");
    expect(result.status).toBe(EXIT_OK);
    expect(result.stdout).toBe(`staged pending review 1001 with 1 comment at ${HEAD}\n`);
    expect(result.calls.map((call) => call.argv)).toEqual([
      ["api", PR, "--jq", ".head.sha"],
      ["api", "-X", "POST", `${PR}/reviews`, "--input", "-"],
    ]);
    expect(JSON.parse((result.calls[1] as Call).stdin)).toEqual({
      commit_id: HEAD,
      comments: [SUMMARY],
    });
  });

  test("a ranged comment keeps its start fields, and a range across sides is not ordered by line", () => {
    const dir = planned([headRead, posted]);

    const result = stage(dir, commentsFile(dir, [SUMMARY, RANGED, CROSS]));

    expect(result.status).toBe(EXIT_OK);
    expect(result.stdout).toBe(`staged pending review 1001 with 3 comments at ${HEAD}\n`);
    expect(JSON.parse((result.calls[1] as Call).stdin)).toEqual({
      commit_id: HEAD,
      comments: [SUMMARY, RANGED, CROSS],
    });
  });

  test("a --repo with a host puts --hostname on every api call", () => {
    const dir = planned([headRead, posted]);
    const file = commentsFile(dir, [SUMMARY]);

    const result = run(dir, [
      "stage",
      "--pr",
      "123",
      "--repo",
      `${HOST}/octocat/fetcher`,
      "--comments",
      file,
    ]);

    expect(result.status).toBe(EXIT_OK);
    expect(result.calls.map((call) => call.argv)).toEqual([
      ["api", "--hostname", HOST, PR, "--jq", ".head.sha"],
      ["api", "--hostname", HOST, "-X", "POST", `${PR}/reviews`, "--input", "-"],
    ]);
  });

  test("without --repo the checkout's repository and host come from one gh repo view, never the default host", () => {
    const dir = planned([checkout, headRead, posted]);
    const file = commentsFile(dir, [SUMMARY]);

    const result = run(dir, ["stage", "--pr", "7", "--comments", file]);

    expect(result.status).toBe(EXIT_OK);
    expect(result.calls.map((call) => call.argv)).toEqual([
      ["repo", "view", "--json", "nameWithOwner,url"],
      ["api", "--hostname", HOST, "repos/octocat/fetcher/pulls/7", "--jq", ".head.sha"],
      [
        "api",
        "--hostname",
        HOST,
        "-X",
        "POST",
        "repos/octocat/fetcher/pulls/7/reviews",
        "--input",
        "-",
      ],
    ]);
  });

  test.each([
    [
      "fails",
      { code: 1, err: "gh: not a git repository\n" },
      "the repository read: gh exited 1: gh: not a git repository",
    ],
    [
      "answers without a url",
      { out: '{"nameWithOwner":"octocat/fetcher"}\n' },
      "the repository read: answered without nameWithOwner and url",
    ],
    [
      "answers with a url that names no host",
      { out: '{"nameWithOwner":"octocat/fetcher","url":"file:///repo"}\n' },
      "the repository read: url file:///repo names no host",
    ],
  ])("a repository read that %s exits 3 before any api call", (_, reply, message) => {
    const dir = planned([reply]);
    const file = commentsFile(dir, [SUMMARY]);

    const result = run(dir, ["stage", "--pr", "7", "--comments", file]);

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`BROKEN: ${message}`);
    expect(result.calls).toHaveLength(1);
  });

  test("without --repo a malformed comments file is still refused before the repository read", () => {
    const dir = planned([]);
    const file = commentsFile(dir, "{");

    const result = run(dir, ["stage", "--pr", "7", "--comments", file]);

    expect(result.status).toBe(EXIT_USAGE);
    expect(result.stdout).toBe("");
    expect(diagnostic(result)).toContain("comments.json: JSON Parse error");
    expect(result.calls).toHaveLength(0);
  });

  test("gh runs with NO_COLOR set and CLICOLOR_FORCE unset, whatever the caller exported", () => {
    const dir = planned([headRead, posted]);

    const result = stage(dir, commentsFile(dir, [SUMMARY]), { CLICOLOR_FORCE: "1" });

    expect(result.status).toBe(EXIT_OK);
    expect(result.calls.map((call) => call.color)).toEqual(["NO_COLOR=1\n", "NO_COLOR=1\n"]);
  });

  test("a failed POST exits 3 with gh's message and GitHub's reply, and prints no review id", () => {
    const dir = planned([
      headRead,
      {
        code: 1,
        err: "gh: Validation Failed (HTTP 422)\n",
        out: '{"message":"Validation Failed","errors":[{"message":"Line could not be found in the diff"}]}\n',
      },
    ]);

    const result = stage(dir, commentsFile(dir, [SUMMARY]));

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "BROKEN: the POST of the pending review: gh exited 1: gh: Validation Failed",
    );
    expect(result.stderr).toContain("; reply: ");
    expect(result.stderr).toContain("Line could not be found in the diff");
  });

  test("a failed head SHA read exits 3 before anything is POSTed", () => {
    const dir = planned([{ code: 1, err: "gh: Not Found (HTTP 404)\n" }]);

    const result = stage(dir, commentsFile(dir, [SUMMARY]));

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("BROKEN: the head SHA read: gh exited 1: gh: Not Found");
    expect(result.calls).toHaveLength(1);
  });

  test("a POST answered with a state other than PENDING exits 3 saying it published", () => {
    const dir = planned([headRead, { out: '{"id": 1002, "state": "COMMENTED"}\n' }]);

    const result = stage(dir, commentsFile(dir, [SUMMARY]));

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("review 1002 is COMMENTED, not PENDING: it published");
  });

  test("a POST answered with colored, unparsable text exits 3 rather than crashing", () => {
    const dir = planned([headRead, { out: '\u001b[1;39m{\u001b[0m"id": 1003}\n' }]);

    const result = stage(dir, commentsFile(dir, [SUMMARY]));

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("BROKEN: the POST of the pending review: not JSON");
  });

  test.each([
    ["not JSON", "{", "comments.json: JSON Parse error"],
    ["an object, not an array", { comments: [] }, "not a JSON array"],
    ["an empty array", [], "holds no comment"],
    [
      "a comment without a side",
      [{ path: "a.ts", line: 1, body: "x" }],
      "side is not LEFT or RIGHT",
    ],
    ["a comment with an empty path", [{ ...SUMMARY, path: "" }], "path is not a non-empty string"],
    [
      "a comment whose body is a number",
      [{ ...SUMMARY, body: 7 }],
      "body is not a non-empty string",
    ],
    [
      "a same-side start_line at or past line",
      [{ ...RANGED, start_line: 44 }],
      "comment 1: start_line is not below line on the same side",
    ],
    ["a start_line without start_side", [{ ...SUMMARY, start_line: 3 }], "start_side"],
    ["a position key", [{ ...SUMMARY, position: 4 }], "unknown key position"],
  ])("a comments file that is %s is refused before any gh call", (_, content, problem) => {
    const dir = planned([]);

    const result = stage(dir, commentsFile(dir, content));

    expect(result.status).toBe(EXIT_USAGE);
    expect(result.stdout).toBe("");
    expect(diagnostic(result)).toContain(problem);
    expect(result.calls).toHaveLength(0);
  });
});

const SUBMITTED = '{"id":2001,"state":"COMMENTED","body":"Earlier review, already published"}';
const listing: Reply = { out: `${SUBMITTED}\n{"id":2002,"state":"PENDING","body":null}\n` };
const commentLines: Reply = {
  out: [
    JSON.stringify({ ...SUMMARY, start_line: null, start_side: null, in_reply_to_id: null }),
    JSON.stringify({ ...RANGED, in_reply_to_id: null }),
    "",
  ].join("\n"),
};
const deleted: Reply = { out: '{"id": 2002, "state": "PENDING"}\n' };
const nonePending: Reply = { out: `${SUBMITTED}\n` };

describe("revise", () => {
  test("picks the pending review among the PR's reviews, saves its comments, deletes it, confirms none remains", () => {
    const dir = planned([listing, commentLines, deleted, nonePending]);

    const result = revise(dir);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(EXIT_OK);
    expect(savedIn(dir)).toEqual([SUMMARY, RANGED]);
    expect(statSync(join(dir, "saved.json")).mode & 0o777).toBe(0o600);
    expect(result.stdout).toBe(
      `saved 2 comments of pending review 2002 to ${join(dir, "saved.json")} and deleted it; 0 pending reviews remain\n`,
    );
    expect(result.calls.map((call) => call.argv)).toEqual([
      pagedRead(`${PR}/reviews`),
      pagedRead(`${PR}/reviews/2002/comments`),
      ["api", "-X", "DELETE", `${PR}/reviews/2002`],
      pagedRead(`${PR}/reviews`),
    ]);
  });

  test("a --repo with a host puts --hostname on all four api calls", () => {
    const dir = planned([listing, commentLines, deleted, nonePending]);
    const out = join(dir, "saved.json");

    const result = run(dir, [
      "revise",
      "--pr",
      "123",
      "--repo",
      `${HOST}/octocat/fetcher`,
      "--out",
      out,
    ]);

    expect(result.status).toBe(EXIT_OK);
    expect(result.calls.map((call) => call.argv)).toEqual([
      pagedRead(`${PR}/reviews`, HOST),
      pagedRead(`${PR}/reviews/2002/comments`, HOST),
      ["api", "--hostname", HOST, "-X", "DELETE", `${PR}/reviews/2002`],
      pagedRead(`${PR}/reviews`, HOST),
    ]);
  });

  test("the saved file is a stage comments file: it round-trips into the next POST", () => {
    const dir = planned([listing, commentLines, deleted, nonePending, headRead, posted]);
    revise(dir);

    const staged = stage(dir, join(dir, "saved.json"));

    expect(staged.status).toBe(EXIT_OK);
    expect(JSON.parse((staged.calls[5] as Call).stdin)).toEqual({
      commit_id: HEAD,
      comments: [SUMMARY, RANGED],
    });
  });

  test("with only submitted reviews it exits 1 and deletes nothing", () => {
    const dir = planned([nonePending]);

    const result = revise(dir);

    expect(result.status).toBe(EXIT_REFUSED);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("no pending review on PR #123\n");
    expect(result.calls).toHaveLength(1);
  });

  test.each([
    [
      "a review body",
      [{ out: '{"id":2002,"state":"PENDING","body":"Typed in the web dialog"}\n' }],
      1,
      "pending review 2002 carries a review body, which stage cannot rebuild; nothing was deleted",
    ],
    [
      "a reply comment",
      [listing, { out: `${JSON.stringify({ ...SUMMARY, in_reply_to_id: 77 })}\n` }],
      2,
      "pending review 2002: comment 1 replies to comment 77, which stage cannot rebuild; nothing was deleted",
    ],
    [
      "a comment a push left without a line",
      [listing, { out: `${JSON.stringify({ ...SUMMARY, line: null, in_reply_to_id: null })}\n` }],
      2,
      "pending review 2002: comment 1 has no current line, which stage cannot rebuild; nothing was deleted",
    ],
    [
      "no comment",
      [listing, { out: "" }],
      2,
      "pending review 2002 has no comment for stage to rebuild; nothing was deleted",
    ],
  ])(
    "a pending review with %s is refused, exit 1, nothing deleted",
    (_, replies, calls, message) => {
      const dir = planned(replies);

      const result = revise(dir);

      expect(result.status).toBe(EXIT_REFUSED);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(`${message}\n`);
      expect(result.calls).toHaveLength(calls);
      expect(existsSync(join(dir, "saved.json"))).toBe(false);
    },
  );

  test("a review body that is not text exits 3 rather than passing as empty", () => {
    const dir = planned([{ out: '{"id":2002,"state":"PENDING","body":7}\n' }]);

    const result = revise(dir);

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("review 2002 has a body that is not text: 7");
    expect(result.calls).toHaveLength(1);
  });

  test("a failed confirmation read exits 3 with the comments already saved", () => {
    const dir = planned([
      listing,
      commentLines,
      deleted,
      { code: 1, err: "gh: error connecting to api.github.com\n" },
    ]);

    const result = revise(dir);

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(savedIn(dir)).toEqual([SUMMARY, RANGED]);
    expect(result.stderr).toContain(
      "BROKEN: the confirmation read after deleting review 2002: gh exited 1",
    );
    expect(result.calls).toHaveLength(4);
  });

  test("a failed delete exits 3 with the comments already saved and no confirmation read", () => {
    const dir = planned([listing, commentLines, { code: 1, err: "gh: Forbidden (HTTP 403)\n" }]);

    const result = revise(dir);

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(savedIn(dir)).toEqual([SUMMARY, RANGED]);
    expect(result.stderr).toContain("BROKEN: the delete of review 2002: gh exited 1");
    expect(result.calls).toHaveLength(3);
  });

  test("a pending review still listed after the delete exits 3 naming it", () => {
    const dir = planned([listing, commentLines, deleted, listing]);

    const result = revise(dir);

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("1 pending review(s) remain after deleting 2002: 2002");
  });

  test("two pending reviews in the listing exit 3 rather than deleting either", () => {
    const dir = planned([
      {
        out: '{"id":2002,"state":"PENDING","body":null}\n{"id":2003,"state":"PENDING","body":null}\n',
      },
    ]);

    const result = revise(dir);

    expect(result.status).toBe(EXIT_BROKEN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("2 pending reviews on PR #123 (2002, 2003); expected one");
    expect(result.calls).toHaveLength(1);
  });

  test.skipIf(IS_ROOT)(
    "a saved copy the script cannot read back exits 3 in one line, with no delete (root can bypass mode checks)",
    () => {
      const dir = planned([listing, commentLines]);

      const result = revise(dir, join(dir, "saved.json"), { umask: "0444" });

      expect(result.status).toBe(EXIT_BROKEN);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(
        /^BROKEN: the saved copy at [^\n]+ could not be read back: EACCES[^\n]*\n$/,
      );
      expect(result.calls).toHaveLength(2);
    },
  );

  test.each([
    ["is empty", () => "", "--out is required for revise"],
    ["ends in a slash", () => "missing/", "names a directory, not a file"],
    ["exists", (dir: string) => commentsFile(dir, []), "exists; revise writes a new file"],
    [
      "sits in a missing directory",
      (dir: string) => join(dir, "missing", "saved.json"),
      "its directory does not exist",
    ],
    [
      "has a file for a parent",
      (dir: string) => join(dir, "gh", "saved.json"),
      "its directory is not a directory",
    ],
    [
      "has a file above its parent",
      (dir: string) => join(dir, "gh", "sub", "saved.json"),
      "its directory does not exist",
    ],
  ])("an --out that %s is refused before any gh call", (_, out, problem) => {
    const dir = planned([]);

    const result = revise(dir, out(dir));

    expect(result.status).toBe(EXIT_USAGE);
    expect(result.stdout).toBe("");
    expect(diagnostic(result)).toContain(problem);
    expect(result.calls).toHaveLength(0);
  });

  test.skipIf(IS_ROOT).each([
    ["is a directory nobody may enter", "saved.json", "cannot be written into: EACCES"],
    [
      "sits under a directory nobody may enter",
      join("inner", "saved.json"),
      "cannot be used: EACCES",
    ],
  ])(
    "an --out whose parent %s is refused as usage before any gh call (root can bypass mode checks)",
    (_, below, problem) => {
      const dir = planned([]);
      const locked = join(dir, "locked");
      mkdirSync(locked);
      chmodSync(locked, 0o000);

      try {
        const result = revise(dir, join(locked, below));

        expect(result.status).toBe(EXIT_USAGE);
        expect(result.stdout).toBe("");
        expect(diagnostic(result)).toMatch(
          new RegExp(`^--out [^\\n]+: its directory ${problem}[^\\n]*$`),
        );
        expect(result.calls).toHaveLength(0);
      } finally {
        chmodSync(locked, 0o755);
      }
    },
  );
});

describe("usage", () => {
  test.each([
    ["no arguments", [], "expected stage or revise, got nothing"],
    ["an unknown verb", ["publish", "--pr", "1"], "expected stage or revise, got publish"],
    [
      "a missing --pr",
      ["revise", "--repo", "octocat/fetcher", "--out", "x.json"],
      "--pr is required",
    ],
    [
      "a --pr that is not a number",
      ["revise", "--pr", "abc", "--out", "x.json"],
      "--pr abc: not a pull request number",
    ],
    [
      "a --repo without a slash",
      ["revise", "--pr", "1", "--repo", "fetcher", "--out", "x.json"],
      "--repo fetcher: not [host/]owner/repo",
    ],
    [
      "a --repo walking the path",
      ["revise", "--pr", "1", "--repo", "../fetcher", "--out", "x.json"],
      "--repo ../fetcher: not [host/]owner/repo",
    ],
    [
      "a --repo with an empty host",
      ["revise", "--pr", "1", "--repo", "/octocat/fetcher", "--out", "x.json"],
      "--repo /octocat/fetcher: not [host/]owner/repo",
    ],
    [
      "a --repo with four parts",
      ["revise", "--pr", "1", "--repo", "a/b/c/d", "--out", "x.json"],
      "--repo a/b/c/d: not [host/]owner/repo",
    ],
    ["--comments under revise", ["revise", "--pr", "1", "--comments", "c.json"], "'--comments'"],
    ["--out under stage", ["stage", "--pr", "1", "--out", "x.json"], "'--out'"],
    ["stage without --comments", ["stage", "--pr", "1"], "--comments is required for stage"],
    [
      "stage with an empty --comments",
      ["stage", "--pr", "1", "--comments", ""],
      "--comments is required for stage",
    ],
    ["revise without --out", ["revise", "--pr", "1"], "--out is required for revise"],
    ["a flag without a value", ["revise", "--pr"], "'--pr <value>' argument missing"],
    [
      "--help where a flag's value goes",
      ["stage", "--pr", "1", "--comments", "--help"],
      "'--comments'",
    ],
    ["a stray positional", ["revise", "123", "--pr", "1"], "'123'"],
  ])(
    "%s exits 2 with the diagnostic, then the usage text, and calls gh never",
    (_, args, problem) => {
      const dir = planned([]);

      const result = run(dir, args);

      expect(result.status).toBe(EXIT_USAGE);
      expect(result.stdout).toBe("");
      expect(diagnostic(result)).toContain(problem);
      expect(result.stderr).toContain(`\n\n${USAGE_HEAD}`);
      expect(result.calls).toHaveLength(0);
    },
  );

  test("--help and -h, alone, after the verb, or among the flags, print the same usage text on stdout and exit 0", () => {
    const dir = planned([]);

    const long = run(dir, ["--help"]);
    const forms = [
      run(dir, ["-h"]),
      run(dir, ["revise", "--help"]),
      run(dir, ["stage", "-h"]),
      run(dir, ["stage", "--pr", "1", "--comments", "x.json", "--help"]),
    ];

    expect(long.status).toBe(EXIT_OK);
    expect(long.stderr).toBe("");
    expect(long.stdout.startsWith(USAGE_HEAD)).toBe(true);
    for (const form of forms) expect(form).toEqual({ ...long, calls: [] });
  });
});
