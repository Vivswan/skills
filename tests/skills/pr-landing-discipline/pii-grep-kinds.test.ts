import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  entryLine,
  entryOf,
  type Kind,
  needleId,
} from "../../../skills/pr-landing-discipline/scripts/needle-entries.mts";
import { git } from "../../helpers/scratch-repo";
import {
  closingBlock,
  EXIT_CLEAN,
  EXIT_HITS,
  EXIT_USAGE,
  hitLines,
  lines,
  NEW_FIXTURE,
  NEXT,
  needleFile,
  OLD_FIXTURE,
  PR_FLAGS,
  patch,
  piiGrepHarness,
  prRoutes,
  run,
  SHA_A,
  shaLine,
  tag,
  utf16,
} from "./harness";

// The typed needle file and the reading by kind: an identifier and a provenance phrase as whole
// tokens, the phrase in content and commit messages alone, a figure as a substring everywhere, the
// kinds a run declares, the pointer, and the file's shape.

const { temp, shim } = piiGrepHarness();

const JDOE = tag("handle", "jdoe");

/** A scratch repository with one file staged, holding `text`. */
function staged(text: string): string {
  const repo = temp.dir("pii-grep-kinds-");
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "note.txt"), text);
  git(repo, "add", "note.txt");
  return repo;
}

describe("the reading by kind", () => {
  test("a whole token, read as written and decoded: punctuation, a CJK letter, an ANSI m behind its ESC, and a separator spelled as an escape or encoded bound it; a letter or digit however spelled, a label's [m, and an escaped backslash do not", () => {
    const repo = staged(
      [
        "mail: jdoe@example.net",
        "login jdoe, handle user-jdoe, path /home/jdoe/src",
        "not jdoes, not ajdoe, not jdoe2",
        "\u6f22\u5b57jdoe",
        "\u001b[31mjdoe\u001b[0m",
        "\u001b[38:5:10mjdoe\u001b[0m",
        "\u001b[38;2;255;0;0mjdoe",
        "^[[31mjdoe^[[0m",
        "\\x1b[31mjdoe",
        "\\x1B[31mjdoe",
        "\\e[1;31mjdoe",
        "\\033[0mjdoe",
        "[mjdoe](https://example.com)",
        "\\x1b[31Mjdoe",
        "\\\\x1b[31mjdoe",
        '{"log":"login:\\njdoe"}',
        '{"path":"C:\\\\njdoe"}',
        '{"x":"\\\\\\njdoe"}',
        '{"log":"login:\\Njdoe"}',
        "q=author%3Ajdoe",
        "q=author%3ajdoe",
        "q=author%0Ajdoe",
        "q=user%41jdoe",
        "q=user%5Ajdoe",
        "q=user%7ajdoe",
        "q=%E2%80%94jdoe",
        "q=%C3%A9jdoe",
        '{"user":"\\u4e2djdoe"}',
        '{"mail":"\\u003cjdoe\\u003e"}',
        '{"x":"\\u0041jdoe"}',
        "%6Adoe",
        "q=x%E9%20jdoe",
        "q=%E9%E2%80%94jdoe",
        "q=author%EF%BB%BFjdoe",
        "jdoe%41",
        "",
      ].join("\n"),
    );
    const result = run(["--staged", "--needles", needleFile(repo, [["handle", "jdoe"]])], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(hitLines(result.stdout).map((line) => line.replace(/^index:\d+: /, ""))).toEqual([
      `${JDOE}: +mail: jdoe@example.net`,
      `${JDOE}: +login jdoe, handle user-jdoe, path /home/jdoe/src`,
      `${JDOE}: +\u6f22\u5b57jdoe`,
      `${JDOE}: +\\033[31mjdoe\\033[0m`,
      `${JDOE}: +\\033[38:5:10mjdoe\\033[0m`,
      `${JDOE}: +\\033[38;2;255;0;0mjdoe`,
      `${JDOE}: +^[[31mjdoe^[[0m`,
      `${JDOE}: +\\x1b[31mjdoe`,
      `${JDOE}: +\\x1B[31mjdoe`,
      `${JDOE}: +\\e[1;31mjdoe`,
      `${JDOE}: +\\033[0mjdoe`,
      `${JDOE}: +{"log":"login:\\njdoe"}`,
      `${JDOE}: +{"x":"\\\\\\njdoe"}`,
      `${JDOE}: +q=author%3Ajdoe`,
      `${JDOE}: +q=author%3ajdoe`,
      `${JDOE}: +q=author%0Ajdoe`,
      `${JDOE}: +q=%E2%80%94jdoe`,
      `${JDOE}: +{"user":"\\u4e2djdoe"}`,
      `${JDOE}: +{"mail":"\\u003cjdoe\\u003e"}`,
      `${JDOE}: +%6Adoe`,
      `${JDOE}: +q=x%E9%20jdoe`,
      `${JDOE}: +q=%E9%E2%80%94jdoe`,
      `${JDOE}: +q=author%EF%BB%BFjdoe`,
      `${JDOE}: +jdoe%41`,
    ]);
  });

  test("each bounded kind's token rule: a Latin edge bounds, a phrase's or accented one too, a CJK edge does not, a figure runs in digits, an npm scope where one opens is no hit and a profile URL's is one, and an octal escape ends at \\377", () => {
    const cases: readonly [Kind, string, string, boolean][] = [
      ["name", "Ada Example", "by Ada Example.", true],
      ["name", "Ada Example", "by Ada Examples", false],
      ["email", "ada@example.net", "mailto:ada@example.net", true],
      ["email", "ada@example.net", "nada@example.net", false],
      ["handle", "ada", "user_ada_2", true],
      ["handle", "ada", "adapter", false],
      ["handle", "jdoe", 'import x from "@jdoe/verbatim";', false],
      ["handle", "jdoe", '"@jdoe/verbatim@1.2.3":', false],
      ["handle", "jdoe", "bun add @jdoe/verbatim", false],
      ["handle", "jdoe", "@jdoe/verbatim", false],
      ["handle", "jdoe", "cc @jdoe please", true],
      ["handle", "jdoe", "@jdoe", true],
      ["handle", "jdoe", "by jdoe today", true],
      ["handle", "jdoe", "/home/jdoe/src", true],
      ["handle", "jdoe", "mail jdoe@example.net", true],
      ["handle", "jdoe", "git@jdoe.example:org/repo.git", true],
      ["handle", "jdoe", "x@jdoe/verbatim", true],
      ["handle", "jdoe", "git clone ssh://user+@jdoe/repo.git", true],
      ["handle", "jdoe", '"node_modules/@jdoe/verbatim": {', false],
      ["handle", "jdoe", "https://registry.npmjs.org/@jdoe/verbatim/-/verbatim-1.0.0.tgz", false],
      ["handle", "jdoe", "  /@jdoe/verbatim@1.2.3:", false],
      ["handle", "jdoe", "installed \x1b[32m@jdoe/verbatim\x1b[0m", false],
      ["handle", "jdoe", "https://www.youtube.com/@jdoe/videos", true],
      ["handle", "jdoe", "git clone ssh://git@jdoe/repo/-/archive/main/repo-main.tar.gz", true],
      ["handle", "jdoe", "x\x1b[32m@jdoe/verbatim", true],
      ["handle", "jdoe", "@jdoe/\u017f", true],
      ["path", "/home/ada", "cd /home/ada/src", true],
      ["path", "/home/ada", "cd /home/adam", false],
      ["host", "box.example.net", "ssh box.example.net", true],
      ["host", "box.example.net", "ssh mybox.example.net", false],
      ["name", "\u4e2d\u6587", "\u4e2d\u6587\u540d", true],
      ["name", "Zo\u00eb", "Zo\u00eblle", false],
      ["handle", "0jdoe", "\\400jdoe", true],
      ["provenance", "Generated with", "Generated with ExampleBot", true],
      ["provenance", "Generated with", "The needle file was regenerated with its extras.", false],
      ["provenance", "Generated with", "Generated without any tool.", false],
      ["provenance", "Co-Authored-By:", "Co-Authored-By:ExampleBot <ci@example.com>", true],
      ["provenance", "Co-Authored-By:", "fooCo-Authored-By: ExampleBot <ci@example.com>", false],
      ["provenance", "real logs", "unreal logs", false],
      ["provenance", "real logs", "real logstash", false],
      ["provenance", "measured from", "\\x1b[31mmeasured from a run", true],
      ["figure", "12345", "build-123456", true],
    ];
    for (const [kind, value, text, hit] of cases) {
      const repo = staged(`${text}\n`);
      const result = run(["--staged", "--needles", needleFile(repo, [[kind, value]])], repo);
      expect({ kind, value, text, code: result.code }).toEqual({
        kind,
        value,
        text,
        code: hit ? EXIT_HITS : EXIT_CLEAN,
      });
    }
  });

  test("the repository's own coordinate is no hit on its owner's handle, in an install command, a clone URL, or a link to its own pull request; the handle elsewhere, another repository, a longer name, a path stay hits; none known, none exempt", () => {
    const ORIGIN = "https://github.com/jdoe/example.git";
    const cases: readonly [string, boolean][] = [
      ["npx skills add jdoe/example", false],
      ["https://github.com/jdoe/example/pull/42#discussion_r99", false],
      ["git@github.com:jdoe/example.git", false],
      ["[jdoe/example](https://github.com/jdoe/example)", false],
      ["See jdoe/example.", false],
      ["jdoe/example#42", false],
      ["https://api.github.com/repos/jdoe/example/pulls/42", false],
      ["installed \x1b[32mjdoe/example\x1b[0m", false],
      ["https://github.com/JDOE/Example/pull/42", false],
      ["ssh://git@github.com:22/jdoe/example.git", false],
      ["github.com/jdoe/example", false],
      ["cc @jdoe", true],
      ["by jdoe today", true],
      ["jdoe@example.com", true],
      ["jdoe/other", true],
      ["https://github.com/jdoe/other", true],
      ["jdoe/example-fork", true],
      ["jdoe/example2", true],
      ["jdoe/example.dev", true],
      ["/home/jdoe/example", true],
      ["team-jdoe/example", true],
      ["See https://github.com/jdoe/example/pull/42 (cc @jdoe)", true],
      ["q=jdoe%2Fexample", true],
      ["file:///home/jdoe/example", true],
      ["rename to jdoe/example/notes.txt", true],
      ["jdoe/example/notes.txt", true],
      ["https://github.com/jdoe/example/tree/main/notes.txt", false],
      ["github.com/jdoe/example/tree/main", false],
    ];
    for (const [text, hit] of cases) {
      const repo = staged(`${text}\n`);
      git(repo, "remote", "add", "origin", ORIGIN);
      const result = run(["--staged", "--needles", needleFile(repo, [["handle", "jdoe"]])], repo);
      expect({ text, code: result.code }).toEqual({ text, code: hit ? EXIT_HITS : EXIT_CLEAN });
    }

    // The block names the repository it exempted, and only when a needle is its owner.
    const named = staged("npx skills add jdoe/example\n");
    git(named, "remote", "add", "origin", ORIGIN);
    const needles = needleFile(named, [["handle", "jdoe"]]);
    const exempt = "\n  repository jdoe/example, its own coordinate no hit\n";
    expect(run(["--staged", "--needles", needles], named).stdout).toContain(exempt);
    const quiet = staged("npx skills add jdoe/example\n");
    git(quiet, "remote", "add", "origin", ORIGIN);
    const other = needleFile(quiet, [["handle", "octocat"]]);
    expect(run(["--staged", "--needles", other], quiet).stdout).not.toContain("repository");

    // No remote: nothing is exempt and the block says nothing of a repository; --repo names one.
    const bare = staged("npx skills add jdoe/example\n");
    const bareNeedles = needleFile(bare, [["handle", "jdoe"]]);
    const none = run(["--staged", "--needles", bareNeedles], bare);
    expect([none.code, none.stdout.includes("repository")]).toEqual([EXIT_HITS, false]);
    const told = run(["--staged", "--repo", "jdoe/example", "--needles", bareNeedles], bare);
    expect([told.code, told.stdout.includes(exempt)]).toEqual([EXIT_CLEAN, true]);

    // An scp-like remote names the repository too.
    const scp = staged("npx skills add jdoe/example\n");
    git(scp, "remote", "add", "origin", "git@github.com:jdoe/example.git");
    expect(run(["--staged", "--needles", needleFile(scp, [["handle", "jdoe"]])], scp).code).toBe(
      EXIT_CLEAN,
    );

    // --repo outranks the remote, and a fork's upstream outranks its origin.
    expect(
      run(["--staged", "--repo", "example-org/example", "--needles", needles], named).code,
    ).toBe(EXIT_HITS);
    git(named, "remote", "add", "upstream", "https://github.com/example-org/example.git");
    expect(run(["--staged", "--needles", needles], named).code).toBe(EXIT_HITS);
  });

  test("a provenance phrase is read in a diff and a commit message, never in the title, body, a review, or a comment, while a figure is read everywhere, the title included", () => {
    const gh = shim();
    gh.route(
      prRoutes({
        title: "fix: build 12345, measured from the rule's own words",
        body: "The rule quotes measured from and real logs.",
        commits: [
          {
            sha: SHA_A,
            message: "add the profile\n\nCo-Authored-By: bot <bot@example.com>\n",
            patch: patch("docs/profile.md", [
              "# values measured from a scratch corpus",
              "real logs: none",
            ]),
          },
        ],
        reviews: [{ id: 5, body: "is this measured from real logs?" }],
        issueComments: [{ id: 9, body: "real logs?" }],
      }),
    );
    const needles = needleFile(gh.dir, [
      ["provenance", "measured from"],
      ["provenance", "real logs"],
      ["provenance", "Co-Authored-By:"],
      ["figure", "12345"],
    ]);
    const result = run([...PR_FLAGS, "--needles", needles], gh.dir, gh.env);
    expect(result.code).toBe(EXIT_HITS);
    expect(hitLines(result.stdout)).toEqual([
      `title:1: ${tag("figure", "12345")}: fix: build 12345, measured from the rule's own words`,
      `commit ${SHA_A}:3: ${tag("provenance", "Co-Authored-By:")}: Co-Authored-By: bot <bot@example.com>`,
      `diff ${SHA_A}:5: ${tag("provenance", "measured from")}: +# values measured from a scratch corpus`,
      `diff ${SHA_A}:6: ${tag("provenance", "real logs")}: +real logs: none`,
    ]);
  });

  test("both spellings of one name are one needle, in a line and a UTF-16 whole; a mark belongs to the letter before it: a decomposed name is not met inside a longer name or under a mark, a marked CJK letter is no glue, a marked Latin one is", () => {
    const lines = [
      "by Zoe\u0308lle",
      "by Zoe\u0308 today",
      "by Zoe\u0308",
      "\u304b\u3099jdoe",
      "e\u0308jdoe",
      "by Zo\u00eb now",
    ];
    const repo = staged(`${lines.join("\n")}\n`);
    const needles = needleFile(repo, ["Zoe\u0308", "Zoe", ["handle", "jdoe"]]);
    const result = run(["--staged", "--needles", needles], repo);
    expect(result.code).toBe(EXIT_HITS);
    expect(hitLines(result.stdout)).toEqual([
      `index:8: ${tag("name", "Zoe\u0308")}: +by Zoe\u0308 today`,
      `index:9: ${tag("name", "Zoe\u0308")}: +by Zoe\u0308`,
      `index:10: ${JDOE}: +\u304b\u3099jdoe`,
      `index:12: ${tag("name", "Zoe\u0308")}: +by Zo\u00eb now`,
    ]);

    git(repo, "rm", "-q", "--cached", "note.txt");
    writeFileSync(join(repo, "bytes.txt"), Buffer.from("by Zoe\u0308 now\n", "utf16le"));
    git(repo, "add", "bytes.txt");
    const whole = run(["--staged", "--needles", needleFile(repo, ["Zo\u00eb"])], repo);
    expect(whole.code).toBe(EXIT_HITS);
    expect(hitLines(whole.stdout)).toEqual([
      `index:0: ${utf16("name", "Zo\u00eb", "LE")}: bytes.txt, a binary file not read as text`,
    ]);
  });

  test("a provenance phrase is read in the index, the staged message, and the whole replacement fixture", () => {
    const repo = temp.dir("pii-grep-kinds-");
    git(repo, "init", "-b", "main");
    writeFileSync(join(repo, "profile.json"), '{\n  "note": "measured from a session"\n}\n');
    git(repo, "add", "profile.json");
    git(repo, "commit", "-q", "-m", "a profile");
    writeFileSync(
      join(repo, "profile.json"),
      '{\n  "note": "measured from a session",\n  "v": 2\n}\n',
    );
    writeFileSync(join(repo, "note.txt"), "real logs were not used\n");
    git(repo, "add", "profile.json", "note.txt");
    const message = join(repo, "message.txt");
    writeFileSync(message, "feat: a profile\n\nGenerated with a scratch corpus\n");
    const needles = needleFile(repo, [
      ["provenance", "measured from"],
      ["provenance", "real logs"],
      ["provenance", "Generated with"],
    ]);
    const result = run(
      ["--staged", "--needles", needles, "--message", message, "--fixture", "profile.json"],
      repo,
    );
    expect(result.code).toBe(EXIT_HITS);
    const hits = hitLines(result.stdout);
    expect(hits).toContain(
      `message:3: ${tag("provenance", "Generated with")}: Generated with a scratch corpus`,
    );
    expect(hits).toContain(
      `fixture profile.json:2: ${tag("provenance", "measured from")}:   "note": "measured from a session",`,
    );
    expect(
      hits.some((line) =>
        new RegExp(
          `^index:\\d+: ${tag("provenance", "real logs")}: \\+real logs were not used$`,
        ).test(line),
      ),
    ).toBe(true);
    expect(closingBlock(result.stdout)).toContain("\n  no figure in profile.json\n");
  });

  test("a hit names its needles in the file's order, whatever batch met them: a provenance phrase first in the file leads the line, and leads a whole's UTF-16 hits", () => {
    const repo = staged("jdoe 12345 measured from\n");
    const needles = needleFile(repo, [
      ["provenance", "measured from"],
      ["figure", "12345"],
      ["handle", "jdoe"],
    ]);
    const line = run(["--staged", "--needles", needles], repo);
    expect(line.code).toBe(EXIT_HITS);
    expect(hitLines(line.stdout)).toEqual([
      `index:7: ${tag("provenance", "measured from")}, ${tag("figure", "12345")}, ${JDOE}: +jdoe 12345 measured from`,
    ]);

    git(repo, "rm", "-q", "--cached", "note.txt");
    writeFileSync(join(repo, "bytes.txt"), Buffer.from("jdoe 12345 measured from\n", "utf16le"));
    git(repo, "add", "bytes.txt");
    const whole = run(["--staged", "--needles", needles], repo);
    expect(whole.code).toBe(EXIT_HITS);
    const label = "bytes.txt, a binary file not read as text";
    expect(hitLines(whole.stdout)).toEqual([
      `index:0: ${utf16("provenance", "measured from", "LE")}: ${label}`,
      `index:0: ${utf16("figure", "12345", "LE")}: ${label}`,
      `index:0: ${utf16("handle", "jdoe", "LE")}: ${label}`,
    ]);
  });

  test("--kinds declares what the run reads: identifiers alone leave a figure and a phrase unread and the closing block says so, and a file with none of the kinds is usage", () => {
    const repo = staged("jdoe 12345 measured from\n");
    const needles = needleFile(repo, [
      ["handle", "jdoe"],
      ["figure", "12345"],
      ["provenance", "measured from"],
    ]);
    const all = run(["--staged", "--needles", needles], repo);
    expect(all.code).toBe(EXIT_HITS);
    expect(hitLines(all.stdout)).toEqual([
      `index:7: ${JDOE}, ${tag("figure", "12345")}, ${tag("provenance", "measured from")}: +jdoe 12345 measured from`,
    ]);

    const identifiers = run(
      ["--staged", "--needles", needles, "--kinds", "name,email,handle,path,host"],
      repo,
    );
    expect(identifiers.code).toBe(EXIT_HITS);
    expect(lines(identifiers.stdout)).toEqual([
      `index:7: ${JDOE}: +jdoe 12345 measured from`,
      "refused: 1 hit",
      "  3 lines from 1 source: 1 index",
      "  1 needle",
      "  kinds read: name, email, handle, path, host",
      shaLine(needles),
      NEXT,
    ]);

    const none = run(["--staged", "--needles", needles, "--kinds", "email"], repo);
    expect([none.code, none.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(none.stderr).toContain(`--needles ${needles} holds no entry of the kinds read, email`);
  });

  test("--kinds figure with --fixture reads the old fixture's figures from a file that holds no figure entry, and an old fixture with no figure leaves nothing to read", () => {
    const repo = temp.dir("pii-grep-kinds-");
    git(repo, "init", "-b", "main");
    writeFileSync(join(repo, "fixture.json"), OLD_FIXTURE);
    writeFileSync(join(repo, "plain.json"), '{\n  "note": "none"\n}\n');
    git(repo, "add", "fixture.json", "plain.json");
    git(repo, "commit", "-q", "-m", "fixtures");
    writeFileSync(join(repo, "fixture.json"), NEW_FIXTURE);
    writeFileSync(join(repo, "plain.json"), '{\n  "note": "kept"\n}\n');
    git(repo, "add", "fixture.json", "plain.json");
    const needles = needleFile(repo, ["ExampleCorp"]);

    const figures = run(
      ["--staged", "--needles", needles, "--kinds", "figure", "--fixture", "fixture.json"],
      repo,
    );
    expect(figures.code).toBe(EXIT_HITS);
    expect(hitLines(figures.stdout)).toEqual([
      `fixture fixture.json:3: ${tag("figure", "12345")}:   "count": 12345,`,
      `fixture fixture.json:4: ${tag("figure", "2026")}:   "year": 2026`,
    ]);
    expect(closingBlock(figures.stdout)).toContain(
      "\n  3 needles, 3 from 1 old fixture\n  kinds read: figure\n",
    );

    const none = run(
      ["--staged", "--needles", needles, "--kinds", "figure", "--fixture", "plain.json"],
      repo,
    );
    expect([none.code, none.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(none.stderr).toStartWith(
      `usage: --needles ${needles} holds no entry of the kinds read, and the replaced fixture adds no figure\n`,
    );
  });

  test("NEEDLE_FILE is the needle file when --needles is not given, and --needles wins over it", () => {
    const repo = staged("contact: ExampleCorp\n");
    const needles = needleFile(repo, ["ExampleCorp"]);
    const byPointer = run(["--staged"], repo, { NEEDLE_FILE: needles });
    expect(byPointer.code).toBe(EXIT_HITS);
    expect(closingBlock(byPointer.stdout)).toContain(`\n${shaLine(needles)}\n`);

    const other = needleFile(temp.dir("pii-grep-kinds-other-"), ["nobody"]);
    const byFlag = run(["--staged", "--needles", other], repo, { NEEDLE_FILE: needles });
    expect(byFlag.code).toBe(EXIT_CLEAN);
    expect(closingBlock(byFlag.stdout)).toContain(`\n${shaLine(other)}\n`);
  });

  test("the file's shape: a plain line, a list, an unknown kind, a wrong id, a 12-hex id, a stray field, a missing field, a repeat, an empty value, and a value with a line break are each usage naming the line", () => {
    const repo = staged("x\n");
    const good = entryLine(entryOf("handle", "jdoe"));
    const cases: readonly [string, string][] = [
      ["jdoe\n", "line 1 is not a JSON object"],
      [`${good}\n["handle","jdoe"]\n`, "line 2 is not a JSON object"],
      [
        '{"id":"00000000","kind":"person","value":"jdoe"}\n',
        'line 1 names the kind "person", which is none of the seven kinds',
      ],
      [
        '{"id":"00000000","kind":"handle","value":"jdoe"}\n',
        "line 1 names a handle whose id is not the sha256 of the kind and value",
      ],
      [
        `{"id":"${needleId("handle", "jdoe").slice(0, 12)}","kind":"handle","value":"jdoe"}\n`,
        "line 1 names a handle whose id is not the sha256 of the kind and value",
      ],
      [
        `{"id":"${needleId("handle", "jdoe")}","kind":"handle","value":"jdoe","note":"x"}\n`,
        'line 1 carries a field no entry has, "note"',
      ],
      ['{"kind":"handle","value":"jdoe"}\n', "line 1 has no id"],
      [`${good}\n\n${good}\n`, "line 3 repeats line 1"],
      ['{"id":"00000000","kind":"handle","value":""}\n', "line 1 has no value"],
      [
        '{"id":"00000000","kind":"handle","value":"a\\nb"}\n',
        "line 1 holds a line break in its value",
      ],
    ];
    for (const [text, fault] of cases) {
      const path = join(repo, "shape.jsonl");
      writeFileSync(path, text);
      const result = run(["--staged", "--needles", path], repo);
      expect({ text, code: result.code, stdout: result.stdout }).toEqual({
        text,
        code: EXIT_USAGE,
        stdout: "",
      });
      expect(result.stderr.split("\n")[0]).toBe(`usage: --needles ${path} ${fault}`);
    }
  });

  test("the id is the whole sha256 over the kind, a newline, and the value, 64 hex digits: the contract every holder names a hit by", () => {
    expect(needleId("handle", "octocat")).toBe(
      "3c1e14fb489b1a0aca907abdb76d603dee2d83c483cea26ff54368caf5fb4cc5",
    );
    expect(needleId("name", "octocat")).not.toBe(needleId("handle", "octocat"));
  });
});
