import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import {
  entryLine,
  entryOf,
  type NeedleEntry,
} from "../../../skills/pr-landing-discipline/scripts/needle-entries.mts";
import { exitStatus } from "../../helpers/exit-status";
import { git } from "../../helpers/scratch-repo";
import { tempDirs } from "../../helpers/temp-dirs";

// The derivation: every source behind a shim on PATH with invented values, so no real identifier
// enters a fixture. Counts print and values never, and the file's bytes and digest are the same
// twice over.

/** The command under test. */
const SCRIPT = join(ROOT, "skills", "pr-landing-discipline", "scripts", "needle-file.mts");

/** Written. */
const EXIT_OK = 0;

/** A flag or a file argument was wrong. */
const EXIT_USAGE = 2;

/** The phrases the skill adds, as the file sorts them. */
const PHRASES = ["Co-Authored-By:", "Generated with", "measured from", "real logs"];

/** The file's temp fixtures, one owner per file. */
const temp = tempDirs();

/** What the shimmed machine answers: each command's output, or its absence from PATH. */
interface Machine {
  readonly host?: string;
  readonly gh?: string | "unauthenticated" | "failing" | "absent";
  readonly hf?:
    | { readonly cli: "hf" | "huggingface-cli"; readonly prints: string; readonly exit?: number }
    | "absent";
}

interface Case {
  readonly dir: string;
  readonly bin: string;
  readonly home: string;
  readonly out: string;
  readonly log: string;
}

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function shim(bin: string, name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$SHIM_LOG"\n${body}\n`, {
    mode: 0o755,
  });
}

/** A case's directories, its shim bin as the whole PATH (git by symlink), and the global git config with an include. */
function setUp(machine: Machine = {}): Case {
  const dir = temp.dir("needle-file-");
  const bin = join(dir, "bin");
  const home = join(dir, "home", "ada-home");
  mkdirSync(bin);
  mkdirSync(home, { recursive: true });
  symlinkSync(Bun.which("git") ?? "git", join(bin, "git"));
  shim(bin, "uname", `printf '%s\\n' '${machine.host ?? "ada-host.example"}'`);
  const gh = machine.gh ?? "ada-gh";
  if (gh === "unauthenticated") shim(bin, "gh", "echo 'gh: not logged in' >&2\nexit 4");
  else if (gh === "failing") shim(bin, "gh", "echo 'gh: HTTP 502' >&2\nexit 1");
  else if (gh !== "absent")
    shim(
      bin,
      "gh",
      `case "$*" in "api user --jq .login") printf '%s\\n' '${gh}' ;; *) exit 1 ;; esac`,
    );
  const hf = machine.hf ?? {
    cli: "hf",
    prints: "\u2713 Logged in\n  user: ada-hf\n  orgs: example",
  };
  if (hf !== "absent")
    shim(
      bin,
      hf.cli,
      `printf '%b\\n' '${hf.prints.replaceAll("\n", "\\n")}'\nexit ${hf.exit ?? 0}`,
    );
  writeFileSync(join(dir, "more.gitconfig"), "[user]\n\temail = ada@work.example\n");
  writeFileSync(
    join(dir, "gitconfig"),
    "[user]\n\tname = Ada Example\n\temail = ada@example.net\n[include]\n\tpath = more.gitconfig\n",
  );
  return { dir, bin, home, out: join(dir, "out", "needles.jsonl"), log: join(dir, "calls.log") };
}

/** The script under the case's machine: PATH is the shim bin alone, HOME the invented home, and git reads the case's global config. */
function run(c: Case, args: readonly string[], cwd = c.dir, env: Record<string, string> = {}): Run {
  const argv = [process.execPath, SCRIPT, ...args];
  const result = Bun.spawnSync(argv, {
    cwd,
    env: {
      PATH: c.bin,
      HOME: c.home,
      SHIM_LOG: c.log,
      GIT_CONFIG_GLOBAL: join(c.dir, "gitconfig"),
      GIT_CONFIG_SYSTEM: "/dev/null",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = result.stderr.toString();
  return { code: exitStatus(result, argv, stderr), stdout: result.stdout.toString(), stderr };
}

function calls(c: Case): string[] {
  return existsSync(c.log) ? readFileSync(c.log, "utf8").trim().split("\n") : [];
}

function fileOf(entries: readonly NeedleEntry[]): string {
  return `${entries.map(entryLine).join("\n")}\n`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A scratch repository whose local config repeats the global email: git lists it twice, the file once. */
function repoWithLocalEmail(c: Case): string {
  const repo = join(c.dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "ada@example.net");
  return repo;
}

describe("needle-file.mts", () => {
  test("every source once each into one sorted file: counts print by kind and no value does, the file is the owner's alone, and a rebuild writes the same bytes, an inherited GIT_CONFIG or GIT_DIR notwithstanding", () => {
    const c = setUp();
    const repo = repoWithLocalEmail(c);
    const extras = join(c.dir, "extras.jsonl");
    writeFileSync(
      extras,
      '{"kind":"handle","value":"carol-example"}\n{"kind":"host","value":"carol-box"}\n',
    );
    const first = run(c, ["--out", c.out, "--extras", extras], repo);
    expect([first.code, first.stderr]).toEqual([EXIT_OK, ""]);

    const expected = fileOf([
      entryOf("name", "Ada Example"),
      entryOf("email", "ada@example.net"),
      entryOf("email", "ada@work.example"),
      entryOf("handle", "ada-gh"),
      entryOf("handle", "ada-hf"),
      entryOf("handle", "carol-example"),
      entryOf("path", c.home),
      entryOf("host", "ada-host"),
      entryOf("host", "ada-host.example"),
      entryOf("host", "carol-box"),
      ...PHRASES.map((phrase) => entryOf("provenance", phrase)),
    ]);
    expect(readFileSync(c.out, "utf8")).toBe(expected);
    expect(statSync(c.out).mode & 0o777).toBe(0o600);
    expect(readdirSync(dirname(c.out))).toEqual(["needles.jsonl"]);
    expect(first.stdout).toBe(
      [
        "git          1 name, 2 emails",
        "machine      1 path, 2 hosts",
        "github       1 handle",
        "huggingface  1 handle",
        "skill        4 phrases",
        "extras       1 handle, 1 host",
        "ok: 14 needles written",
        `  sha256 ${sha256(expected)}`,
        "",
      ].join("\n"),
    );
    for (const value of [
      "Ada Example",
      "ada@example.net",
      "ada@work.example",
      "ada-gh",
      "ada-hf",
      "carol-example",
      c.home,
      "ada-host.example",
      "ada-host",
      "carol-box",
      ...PHRASES,
    ])
      expect(first.stdout + first.stderr).not.toContain(value);
    expect(calls(c)).toContain("gh api user --jq .login");
    expect(calls(c)).toContain("hf auth whoami");

    const second = run(c, ["--out", c.out, "--extras", extras], repo, {
      GIT_CONFIG: "/dev/null",
      GIT_DIR: join(c.dir, "nowhere"),
    });
    expect(second.code).toBe(EXIT_OK);
    expect(readFileSync(c.out, "utf8")).toBe(expected);
    expect(second.stdout).toBe(first.stdout);
  });

  test("each optional source says why it gave none, and the Hugging Face CLI's three output forms each name the user", () => {
    const cases: readonly [string, Machine, string, string | null][] = [
      ["gh absent", { gh: "absent" }, "github       none, gh is not installed", null],
      [
        "gh unauthenticated",
        { gh: "unauthenticated" },
        "github       none, gh is not authenticated",
        null,
      ],
      ["hf absent", { hf: "absent" }, "huggingface  none, hf is not installed", null],
      [
        "hf not logged in",
        { hf: { cli: "hf", prints: "Not logged in", exit: 1 } },
        "huggingface  none, hf is not logged in",
        null,
      ],
      [
        "hf's form under a coding agent",
        { hf: { cli: "hf", prints: "user=ada-agent orgs=example" } },
        "huggingface  1 handle",
        "ada-agent",
      ],
      [
        "the older first-line form",
        { hf: { cli: "huggingface-cli", prints: "ada-legacy\norgs:  example" } },
        "huggingface  1 handle",
        "ada-legacy",
      ],
      [
        "no user named, exit 0",
        { hf: { cli: "hf", prints: "Not logged in" } },
        "huggingface  none, hf named no user",
        null,
      ],
    ];
    for (const [name, machine, line, handle] of cases) {
      const c = setUp(machine);
      const result = run(c, ["--out", c.out]);
      expect({ name, code: result.code }).toEqual({ name, code: EXIT_OK });
      expect({ name, lines: result.stdout.split("\n") }).toEqual({
        name,
        lines: expect.arrayContaining([line]),
      });
      if (handle !== null)
        expect(readFileSync(c.out, "utf8")).toContain(`${entryLine(entryOf("handle", handle))}\n`);
    }
  });

  test("a read that did not happen is a stop and writes nothing: gh failing, hf failing without saying not logged in or not starting, git refusing the repository, its path saying otherwise or not", () => {
    const cases: readonly [string, Machine, Record<string, string>, string][] = [
      [
        "gh failing",
        { gh: "failing" },
        {},
        "broken: gh exited 1, so the GitHub login could not be read\n",
      ],
      [
        "hf failing",
        { hf: { cli: "hf", prints: "connection refused", exit: 1 } },
        {},
        "broken: hf exited 1, so the Hugging Face login could not be read\n",
      ],
      [
        "git refusing the repository",
        {},
        { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" },
        "broken: git exited 128, so the repository could not be read\n",
      ],
    ];
    for (const [name, machine, env, fact] of cases) {
      const c = setUp(machine);
      const repo = repoWithLocalEmail(c);
      const result = run(c, ["--out", c.out], repo, env);
      expect({ name, code: result.code, stdout: result.stdout }).toEqual({
        name,
        code: 3,
        stdout: "",
      });
      expect(result.stderr).toStartWith(fact);
      expect(existsSync(c.out)).toBe(false);
    }

    const c = setUp();
    writeFileSync(join(c.bin, "hf"), "#!/nonexistent/interpreter\n", { mode: 0o755 });
    const unlaunched = run(c, ["--out", c.out]);
    expect([unlaunched.code, unlaunched.stdout]).toEqual([3, ""]);
    expect(unlaunched.stderr).toStartWith("broken: hf is on PATH and did not start\n");
    expect(existsSync(c.out)).toBe(false);

    const odd = join(c.dir, "x\nfatal: not a git repository", "project");
    mkdirSync(odd, { recursive: true });
    git(odd, "init", "-b", "main");
    writeFileSync(join(c.bin, "hf"), "#!/bin/sh\nprintf 'user: ada-hf\\n'\n", { mode: 0o755 });
    const refused = run(c, ["--out", c.out], odd, { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" });
    expect([refused.code, refused.stdout]).toEqual([3, ""]);
    expect(refused.stderr).toStartWith(
      "broken: git exited 128, so the repository could not be read\n",
    );
    expect(existsSync(c.out)).toBe(false);
  });

  test("the command runs from a .git directory or a bare repository as from a work tree: the repository's own identities are read there and the file is written outside", () => {
    const c = setUp();
    const repo = repoWithLocalEmail(c);
    git(repo, "config", "--add", "user.email", "ada@repo.example");
    const fromGitDir = run(c, ["--out", c.out], join(repo, ".git"));
    expect([fromGitDir.code, fromGitDir.stderr]).toEqual([EXIT_OK, ""]);
    expect(fromGitDir.stdout).toStartWith("git          1 name, 3 emails\n");
    expect(readFileSync(c.out, "utf8")).toContain(
      `${entryLine(entryOf("email", "ada@repo.example"))}\n`,
    );

    const bare = join(c.dir, "bare.git");
    git(c.dir, "init", "-q", "--bare", "bare.git");
    git(bare, "config", "user.email", "ada@bare.example");
    const fromBare = run(c, ["--out", c.out], bare);
    expect([fromBare.code, fromBare.stderr]).toEqual([EXIT_OK, ""]);
    expect(fromBare.stdout).toStartWith("git          1 name, 3 emails\n");
    expect(readFileSync(c.out, "utf8")).toContain(
      `${entryLine(entryOf("email", "ada@bare.example"))}\n`,
    );
  });

  test("a .. after a link in the path is read as the OS reads it: the file lands where the grep will open it, never beside the link", () => {
    const c = setUp();
    mkdirSync(join(c.dir, "sub", "work"), { recursive: true });
    symlinkSync(join(c.dir, "sub", "work"), join(c.dir, "alias"));
    const through = `${c.dir}/alias/../needles.jsonl`;
    const result = run(c, ["--out", through]);
    expect([result.code, result.stderr]).toEqual([EXIT_OK, ""]);
    expect(existsSync(join(c.dir, "sub", "needles.jsonl"))).toBe(true);
    expect(existsSync(join(c.dir, "needles.jsonl"))).toBe(false);
    expect(readFileSync(through, "utf8")).toContain('"kind":"handle"');

    const clash = run(c, ["--out", through, "--extras", through]);
    expect([clash.code, clash.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(clash.stderr).toContain("is the --extras file");

    const slash = run(c, ["--out", `${c.dir}/sub/needles.jsonl/`]);
    expect([slash.code, slash.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(slash.stderr).toStartWith(`usage: --out ${c.dir}/sub/needles.jsonl/ names no file\n`);

    writeFileSync(join(c.dir, "plain.txt"), "a file\n");
    symlinkSync(join(c.dir, "sub", "missing"), join(c.dir, "dangling"));
    for (const from of ["missing", "plain.txt", "dangling"]) {
      const climbed = `${c.dir}/${from}/../needles.jsonl`;
      const out = run(c, ["--out", climbed]);
      expect({ from, code: out.code, stdout: out.stdout }).toEqual({
        from,
        code: EXIT_USAGE,
        stdout: "",
      });
      expect(out.stderr).toStartWith(
        `usage: --out ${climbed} climbs with .. from what is not a directory\n`,
      );
      const extras = run(c, ["--out", c.out, "--extras", `${c.dir}/${from}/../extras.jsonl`]);
      expect({ from, code: extras.code }).toEqual({ from, code: EXIT_USAGE });
      expect(extras.stderr).toContain("climbs with .. from what is not a directory");
    }
    expect(existsSync(join(c.dir, "needles.jsonl"))).toBe(false);
  });

  test("a failed rename leaves no partial file behind: --out naming an existing directory is a stop, and nothing of the identifiers stays beside it", () => {
    const c = setUp();
    mkdirSync(c.out, { recursive: true });
    const result = run(c, ["--out", c.out]);
    expect([result.code, result.stdout]).toEqual([3, ""]);
    expect(result.stderr).toStartWith(`broken: ${c.out} could not be written\n`);
    expect(readdirSync(dirname(c.out))).toEqual(["needles.jsonl"]);
  });

  test("the output path: refused inside any git repository, as a link, and as the extras file; NEEDLE_FILE as the default, --out over it, neither is usage; never echoed on success", () => {
    const c = setUp();
    const repo = repoWithLocalEmail(c);
    const inside = run(c, ["--out", "needles.jsonl"], repo);
    expect([inside.code, inside.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(inside.stderr).toStartWith(
      `usage: --out ${join(repo, "needles.jsonl")} is inside a git repository\n`,
    );
    expect(existsSync(join(repo, "needles.jsonl"))).toBe(false);

    const intoGitDir = run(c, ["--out", join(repo, ".git", "needles.jsonl")]);
    expect([intoGitDir.code, intoGitDir.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(intoGitDir.stderr).toStartWith(
      `usage: --out ${join(repo, ".git", "needles.jsonl")} is inside a git repository\n`,
    );
    writeFileSync(join(c.dir, "plain.txt"), "a file\n");
    const underFile = run(c, ["--out", join(c.dir, "plain.txt", "needles.jsonl")]);
    expect([underFile.code, underFile.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(underFile.stderr).toStartWith(
      `usage: --out ${join(c.dir, "plain.txt", "needles.jsonl")} sits under a file, not a directory\n`,
    );

    const fromElsewhere = run(c, ["--out", join(repo, "made", "needles.jsonl")]);
    expect([fromElsewhere.code, fromElsewhere.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(fromElsewhere.stderr).toStartWith(
      `usage: --out ${join(repo, "made", "needles.jsonl")} is inside a git repository\n`,
    );
    expect(existsSync(join(repo, "made"))).toBe(false);

    const below = run(c, ["--out", "made/here/needles.jsonl"], repo);
    expect(below.code).toBe(EXIT_USAGE);
    expect(existsSync(join(repo, "made"))).toBe(false);

    const linked = join(c.dir, "link-into-repo");
    symlinkSync(repo, linked);
    const throughLink = run(c, ["--out", join(linked, "deep", "needles.jsonl")], repo);
    expect(throughLink.code).toBe(EXIT_USAGE);
    expect(existsSync(join(repo, "deep"))).toBe(false);

    const target = join(c.dir, "target.jsonl");
    writeFileSync(target, "kept\n");
    const link = join(c.dir, "linked.jsonl");
    symlinkSync(target, link);
    const viaLink = run(c, ["--out", link]);
    expect([viaLink.code, viaLink.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(viaLink.stderr).toStartWith(
      `usage: --out ${link} is a symbolic link, so name the file itself\n`,
    );
    expect(readFileSync(target, "utf8")).toBe("kept\n");

    const sibling = join(c.dir, "sibling");
    git(repo, "commit", "-q", "--allow-empty", "-m", "a root");
    git(repo, "worktree", "add", "-q", sibling, "-b", "side");
    const intoMain = run(c, ["--out", join(repo, "needles.jsonl")], sibling);
    expect([intoMain.code, intoMain.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(intoMain.stderr).toStartWith(
      `usage: --out ${join(repo, "needles.jsonl")} is inside a git repository\n`,
    );
    const intoSibling = run(c, ["--out", join(sibling, "needles.jsonl")], repo);
    expect(intoSibling.code).toBe(EXIT_USAGE);

    const extras = join(c.dir, "extras.jsonl");
    writeFileSync(extras, '{"kind":"handle","value":"carol-example"}\n');
    const clash = run(c, ["--out", extras, "--extras", extras]);
    expect([clash.code, clash.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(clash.stderr).toStartWith(
      `usage: --out ${extras} is the --extras file, which the write would replace\n`,
    );
    expect(readFileSync(extras, "utf8")).toBe('{"kind":"handle","value":"carol-example"}\n');

    const odd = run(c, ["--out", "a\nb.jsonl"], repo);
    expect(odd.code).toBe(EXIT_USAGE);
    expect(odd.stderr.split("\n")[0]).toBe(
      `usage: --out "${join(repo, "a")}\\nb.jsonl" is inside a git repository`,
    );

    const neither = run(c, []);
    expect([neither.code, neither.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(neither.stderr).toStartWith("usage: --out is required when NEEDLE_FILE is not set\n");

    const pointed = run(c, [], c.dir, { NEEDLE_FILE: c.out });
    expect(pointed.code).toBe(EXIT_OK);
    expect(pointed.stdout).toContain("ok: 12 needles written\n");
    expect(pointed.stdout).not.toContain(c.out);

    const other = join(c.dir, "other", "needles.jsonl");
    const flagged = run(c, ["--out", other], c.dir, { NEEDLE_FILE: c.out });
    expect(flagged.code).toBe(EXIT_OK);
    expect(flagged.stdout).toContain("ok: 12 needles written\n");
    expect(existsSync(other)).toBe(true);
    expect(flagged.stdout).toContain(`  sha256 ${sha256(readFileSync(other, "utf8"))}\n`);
  });

  test("the author and committer identities join git's, from config and environment, EMAIL too, once each and never blank; the root is no home path and a trailing slash no part of one; bytes that are not UTF-8 stop the run", () => {
    const c = setUp();
    const config = join(c.dir, "gitconfig");
    writeFileSync(
      config,
      `${readFileSync(config, "utf8")}[author]\n\temail = ada@author.example\n[committer]\n\tname = Ada Configured\n`,
    );
    const withEnv = run(c, ["--out", c.out], c.dir, {
      GIT_AUTHOR_EMAIL: "ada@ci.example",
      GIT_COMMITTER_NAME: "Ada Committer",
      GIT_AUTHOR_NAME: "   ",
      GIT_COMMITTER_EMAIL: "ada@example.net",
      EMAIL: "ada@mail.example",
    });
    expect(withEnv.code).toBe(EXIT_OK);
    expect(withEnv.stdout).toContain("git          3 names, 5 emails\n");
    const written = readFileSync(c.out, "utf8");
    for (const email of ["ada@ci.example", "ada@author.example", "ada@mail.example"])
      expect(written).toContain(`${entryLine(entryOf("email", email))}\n`);
    for (const name of ["Ada Committer", "Ada Configured"])
      expect(written).toContain(`${entryLine(entryOf("name", name))}\n`);

    const rootHome = run(c, ["--out", c.out], c.dir, { HOME: "/" });
    expect(rootHome.code).toBe(EXIT_OK);
    expect(rootHome.stdout).toContain("machine      2 hosts\n");

    expect(readFileSync(c.out, "utf8")).not.toContain('"kind":"path"');

    const slashed = run(c, ["--out", c.out], c.dir, { HOME: `${c.home}//` });
    expect(slashed.code).toBe(EXIT_OK);
    expect(slashed.stdout).toContain("machine      1 path, 2 hosts\n");
    expect(readFileSync(c.out, "utf8")).toContain(`${entryLine(entryOf("path", c.home))}\n`);

    const latin1 = setUp();
    writeFileSync(
      join(latin1.dir, "gitconfig"),
      Buffer.concat([
        Buffer.from("[user]\n\tname = Zo"),
        Buffer.from([0xeb]),
        Buffer.from(" Example\n\temail = zoe@example.net\n"),
      ]),
    );
    const bytes = run(latin1, ["--out", latin1.out]);
    expect([bytes.code, bytes.stdout]).toEqual([3, ""]);
    expect(bytes.stderr).toStartWith("broken: git printed bytes that are not UTF-8\n");
    expect(existsSync(latin1.out)).toBe(false);
  });

  test("a plain host of letters alone, in any script and spelling, is no needle, one with a character that is no letter is, and a dotted one is whole with its first label judged the same way", () => {
    const word = setUp({ host: "main" });
    const wordRun = run(word, ["--out", word.out], word.dir);
    expect([wordRun.code, wordRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(wordRun.stdout).toContain("machine      1 path\n");
    expect(readFileSync(word.out, "utf8")).not.toContain('"kind":"host"');

    const otherScript = setUp({ host: "\u03b1\u03b2\u03b3.example.net" });
    const otherScriptRun = run(otherScript, ["--out", otherScript.out], otherScript.dir);
    expect([otherScriptRun.code, otherScriptRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(otherScriptRun.stdout).toContain("machine      1 path, 1 host\n");
    expect(readFileSync(otherScript.out, "utf8")).not.toContain('"value":"\u03b1\u03b2\u03b3"');

    const decomposed = setUp({ host: "Zoe\u0308" });
    const decomposedRun = run(decomposed, ["--out", decomposed.out], decomposed.dir);
    expect([decomposedRun.code, decomposedRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(decomposedRun.stdout).toContain("machine      1 path\n");
    expect(readFileSync(decomposed.out, "utf8")).not.toContain('"kind":"host"');

    const marked = setUp({ host: "\u0926\u093f\u0932\u094d\u0932\u0940" });
    const markedRun = run(marked, ["--out", marked.out], marked.dir);
    expect([markedRun.code, markedRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(markedRun.stdout).toContain("machine      1 path\n");
    expect(readFileSync(marked.out, "utf8")).not.toContain('"kind":"host"');

    const bare = setUp({ host: "Runner" });
    const bareRun = run(bare, ["--out", bare.out], bare.dir, { HOME: "/" });
    expect([bareRun.code, bareRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(bareRun.stdout).toContain(
      "machine      none, no home path, and the host name is letters alone\n",
    );

    const silent = setUp({ host: "" });
    const silentRun = run(silent, ["--out", silent.out], silent.dir, { HOME: "/" });
    expect([silentRun.code, silentRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(silentRun.stdout).toContain("machine      none, no home path, or host name\n");

    const machine = setUp({ host: "coder-alice-gpu" });
    const machineRun = run(machine, ["--out", machine.out], machine.dir);
    expect([machineRun.code, machineRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(machineRun.stdout).toContain("machine      1 path, 1 host\n");
    expect(readFileSync(machine.out, "utf8")).toContain(
      `${entryLine(entryOf("host", "coder-alice-gpu"))}\n`,
    );

    const dotted = setUp({ host: "dev.example.net" });
    const dottedRun = run(dotted, ["--out", dotted.out], dotted.dir);
    expect([dottedRun.code, dottedRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(dottedRun.stdout).toContain("machine      1 path, 1 host\n");
    const dottedFile = readFileSync(dotted.out, "utf8");
    expect(dottedFile).toContain(`${entryLine(entryOf("host", "dev.example.net"))}\n`);
    expect(dottedFile).not.toContain('"value":"dev"');
    expect(dottedFile).not.toContain('"value":"@dev"');

    const underscored = setUp({ host: "dev_box" });
    const underscoredRun = run(underscored, ["--out", underscored.out], underscored.dir);
    expect([underscoredRun.code, underscoredRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(readFileSync(underscored.out, "utf8")).toContain(
      `${entryLine(entryOf("host", "dev_box"))}\n`,
    );

    const digits = setUp({ host: "gpu7" });
    const digitsRun = run(digits, ["--out", digits.out], digits.dir);
    expect([digitsRun.code, digitsRun.stderr]).toEqual([EXIT_OK, ""]);
    expect(readFileSync(digits.out, "utf8")).toContain(`${entryLine(entryOf("host", "gpu7"))}\n`);
  });

  test("a derived value holding a line break is left out with a notice and out of its step line, so the file stays one pii-grep.mts reads", () => {
    const c = setUp();
    const result = run(c, ["--out", c.out], c.dir, { HOME: join(c.dir, "home", "two\nlines") });
    expect(result.code).toBe(EXIT_OK);
    expect(result.stdout).toContain("machine      2 hosts\n");
    expect(result.stderr).toBe(
      "warning: 1 value holding a line break left out, none can match a line\n",
    );
    expect(readFileSync(c.out, "utf8")).not.toContain('"kind":"path"');
  });

  test("a bad extras line is usage naming the line, a missing extras file is usage, and neither writes the file", () => {
    const c = setUp();
    const extras = join(c.dir, "extras.jsonl");
    writeFileSync(
      extras,
      '{"kind":"handle","value":"carol-example"}\n{"id":"00000000","kind":"handle","value":"dan"}\n',
    );
    const withId = run(c, ["--out", c.out, "--extras", extras]);
    expect([withId.code, withId.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(withId.stderr).toStartWith(
      `usage: --extras ${extras} line 2 carries a field no entry has, "id"\n`,
    );

    const utf16 = join(c.dir, "utf16.jsonl");
    writeFileSync(utf16, Buffer.from('{"kind":"handle","value":"x"}\n', "utf16le"));
    const nul = run(c, ["--out", c.out, "--extras", utf16]);
    expect([nul.code, nul.stdout]).toEqual([3, ""]);
    expect(nul.stderr).toStartWith(`broken: --extras ${utf16} holds a NUL byte`);

    const missing = run(c, ["--out", c.out, "--extras", join(c.dir, "absent.jsonl")]);
    expect([missing.code, missing.stdout]).toEqual([EXIT_USAGE, ""]);
    expect(missing.stderr).toStartWith(
      `usage: --extras ${join(c.dir, "absent.jsonl")} does not exist\n`,
    );
    expect(existsSync(c.out)).toBe(false);
  });

  test("--help and -h print the usage block on stdout, exit 0, and win over a bad flag", () => {
    const c = setUp();
    const reference = run(c, ["--help"]);
    expect({ code: reference.code, stderr: reference.stderr }).toEqual({
      code: EXIT_OK,
      stderr: "",
    });
    expect(reference.stdout.startsWith("usage: needle-file.mts")).toBe(true);
    expect(run(c, ["--bogus", "-h"])).toEqual(reference);
  });
});
