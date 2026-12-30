import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { ROOT } from "../../scripts/lib.mts";
import { exitStatus } from "../helpers/exit-status";
import { tempDirs } from "../helpers/temp-dirs";

// scripts/install-hooks.mts (`bun run hooks`, once per clone) copies the
// dispatcher into the repository's hooks directory and removes any stale
// core.hooksPath, so hooks work identically in the main checkout and every
// linked worktree, and a checkout without hook logic fails closed at commit
// time instead of silently skipping (a checkout-relative core.hooksPath
// would do exactly that).

const temp = tempDirs();
const SCRIPT = join(ROOT, "scripts", "install-hooks.mts");
const DISPATCHER = readFileSync(join(ROOT, ".githooks", "pre-commit"), "utf-8");

function sh(cwd: string, ...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const raw = result.stdout.toString();
  const stderr = result.stderr.toString();
  return {
    code: exitStatus(result, cmd, stderr),
    stdout: raw.trim(),
    raw,
    stderr,
  };
}

function makeRepo(): string {
  const dir = temp.dir("install-hooks-test-");
  expect(sh(dir, "git", "init", "-q", "-b", "main").code).toBe(0);
  return dir;
}

// Every install runs against an isolated HOME/XDG_CONFIG_HOME: the
// installer deliberately scrubs ALL GIT_* selectors (they are transient and
// diverge from what unmasked commits see), so global-scope fixtures are
// injected the way real machines carry them - as files under HOME.

const cleanHome = temp.dir("install-hooks-home-");

function homeEnv(home: string): Record<string, string> {
  return { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
}

function install(cwd: string, env: Record<string, string> = {}) {
  const argv = [process.execPath, SCRIPT];
  const result = Bun.spawnSync(argv, {
    cwd,
    env: { ...process.env, ...homeEnv(cleanHome), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = result.stderr.toString();
  return {
    code: exitStatus(result, argv, stderr),
    stdout: result.stdout.toString().trim(),
    stderr,
  };
}

describe("install-hooks", () => {
  test("installs the dispatcher into .git/hooks, executable, byte-identical", () => {
    const repo = makeRepo();
    expect(install(repo).code).toBe(0);
    const installed = join(repo, ".git", "hooks", "pre-commit");
    expect(readFileSync(installed, "utf-8")).toBe(DISPATCHER);
    expect(statSync(installed).mode & 0o111).not.toBe(0);
  });

  const huskyHooksPaths = [
    {
      id: "relative",
      value: ".husky/_",
      reason: "husky's relative default; a hooks dir resolved through hooksPath lands here",
    },
    {
      id: "absolute",
      value: "/somewhere/.husky/_",
      reason: "husky's absolute form (husky writes both); must migrate identically",
    },
  ];
  test.each(huskyHooksPaths)(
    "removes a stale husky hooksPath and still installs into the DEFAULT hooks dir: $id ($reason)",
    ({ id, value }) => {
      // Regression, observed live: `--git-path hooks` honors core.hooksPath, so
      // resolving the hooks dir before the unset published into the stale husky
      // dir and left .git/hooks empty; the two reads below tell those apart.
      const repo = makeRepo();
      expect(sh(repo, "git", "config", "core.hooksPath", value).code, id).toBe(0);
      expect(install(repo).code, id).toBe(0);
      expect(sh(repo, "git", "config", "core.hooksPath").code, id).toBe(1); // unset
      // Only the relative shape can land under the repo; checked first so a
      // misdirected install reads as such, not as a missing dispatcher.
      if (!isAbsolute(value)) {
        expect(existsSync(join(repo, value, "pre-commit")), id).toBe(false);
      }
      expect(readFileSync(join(repo, ".git", "hooks", "pre-commit"), "utf-8"), id).toBe(DISPATCHER);
    },
  );

  test("a local hooksPath this repo did not write aborts the install untouched", () => {
    // Only the known husky value is ours to migrate; anything else is the
    // contributor's intentional configuration. Sneaky near-husky shapes -
    // relative paths merely ENDING in /.husky/_ - are not ours either.
    const repo = makeRepo();
    for (const value of ["my-custom-hooks", "custom/.husky/_", "../.husky/_"]) {
      expect(sh(repo, "git", "config", "core.hooksPath", value).code, value).toBe(0);
      const r = install(repo);
      expect(r.code, value).toBe(1);
      expect(r.stderr, value).toContain("something this repo did not write");
      expect(r.stderr, value).toContain(value);
      expect(sh(repo, "git", "config", "core.hooksPath").stdout, value).toBe(value);
      expect(existsSync(join(repo, ".git", "hooks", "pre-commit")), value).toBe(false);
    }
  });

  test("an EMPTY local hooksPath value aborts the install untouched", () => {
    // An empty value is a real configuration state (it disables hooks
    // entirely) and it is not husky's; it must abort like any other foreign
    // value instead of vanishing in a filter and passing vacuously.
    const repo = makeRepo();
    expect(sh(repo, "git", "config", "core.hooksPath", "").code).toBe(0);
    const r = install(repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("something this repo did not write");
    expect(r.stderr).toContain('""'); // the offending value, JSON-quoted
    // The empty value prints as one blank line; .trim() would erase it.
    const after = sh(repo, "git", "config", "--get-all", "core.hooksPath");
    expect(after.code).toBe(0);
    expect(after.raw).toBe("\n");
    expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  test("a local hooksPath value CONTAINING a newline aborts as ONE foreign value", () => {
    // Line-splitting laundered this single non-husky value into two
    // valid-looking ".husky/_" lines and migrated it, defeating the
    // value-exact parsing claim; the -z read must see one foreign value and
    // abort with everything untouched.
    const repo = makeRepo();
    const value = ".husky/_\n.husky/_";
    expect(sh(repo, "git", "config", "core.hooksPath", value).code).toBe(0);
    const r = install(repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("something this repo did not write");
    const after = sh(repo, "git", "config", "--get-all", "core.hooksPath");
    expect(after.code).toBe(0);
    expect(after.raw).toBe(`${value}\n`);
    expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  test("a husky value plus an empty value still aborts", () => {
    const repo = makeRepo();
    expect(sh(repo, "git", "config", "core.hooksPath", ".husky/_").code).toBe(0);
    expect(sh(repo, "git", "config", "--add", "core.hooksPath", "").code).toBe(0);
    const before = sh(repo, "git", "config", "--get-all", "core.hooksPath");
    expect(before.code).toBe(0);
    // Untrimmed: the empty value is a trailing blank line that .trim()
    // would erase, making a comparison blind to exactly the value whose
    // survival this test exists to prove.
    expect(before.raw).toBe(".husky/_\n\n");
    const r = install(repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("something this repo did not write");
    // The mixed configuration survives the aborted install untouched.
    const after = sh(repo, "git", "config", "--get-all", "core.hooksPath");
    expect(after.code).toBe(0);
    expect(after.raw).toBe(before.raw);
    expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  const foreignHooks = [
    {
      id: "plain user hook",
      body: "#!/bin/sh\necho user-managed hook\n",
      reason: "husky's hooksPath BYPASSED this file; the migration must not DELETE it",
    },
    {
      id: "wrapper invoking the installer",
      body: "#!/bin/sh\nbun scripts/install-hooks.mts # user wrapper\n",
      reason: "mentioning the script's path is not ownership; only the marker line is",
    },
    {
      id: "marker quoted inside a longer line",
      body:
        "#!/bin/sh\n" +
        'echo "replaces: # managed-by: Vivswan/skills scripts/install-hooks.ts - do not edit the installed copy"\n',
      reason: "the marker is matched as a whole line; embedded, it is a quotation",
    },
  ];
  test.each(foreignHooks)(
    "a pre-existing hook not written by this repo aborts the install untouched: $id ($reason)",
    ({ id, body }) => {
      const repo = makeRepo();
      const target = join(repo, ".git", "hooks", "pre-commit");
      writeFileSync(target, body);
      const r = install(repo);
      expect(r.code, id).toBe(1);
      expect(r.stderr, id).toContain("refusing to overwrite");
      expect(readFileSync(target, "utf-8"), id).toBe(body);
    },
  );

  test("an abort AFTER validation leaves the husky wiring fully intact", () => {
    // Ordering invariant: a checkout with a migratable husky hooksPath AND a
    // foreign pre-existing hook must abort with the hooksPath STILL SET -
    // unsetting first would leave husky unwired with no dispatcher
    // installed, a hook-less state from a refused install.
    const repo = makeRepo();
    expect(sh(repo, "git", "config", "core.hooksPath", ".husky/_").code).toBe(0);
    const target = join(repo, ".git", "hooks", "pre-commit");
    writeFileSync(target, "#!/bin/sh\necho user-managed hook\n");
    const r = install(repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("refusing to overwrite");
    expect(sh(repo, "git", "config", "core.hooksPath").stdout).toBe(".husky/_");
    expect(readFileSync(target, "utf-8")).toBe("#!/bin/sh\necho user-managed hook\n");
  });

  test("a symlinked pre-commit aborts without following it", () => {
    // lstat, not stat: a DANGLING symlink looks absent through stat, and a
    // copy would follow it and create the linked-to file outside the hooks
    // directory.
    const repo = makeRepo();
    const target = join(repo, ".git", "hooks", "pre-commit");
    const linkedTo = join(repo, "somewhere-else");
    symlinkSync(linkedTo, target);
    const r = install(repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("not a regular file");
    expect(lstatSync(target).isSymbolicLink()).toBe(true);
    expect(existsSync(linkedTo)).toBe(false); // never created through the link
  });

  test("a foreign hooksPath reached through a local include aborts untouched", () => {
    // Scoped reads skip include.path by default, but commit-time git follows
    // it: an included hooksPath that slipped past validation would shadow
    // the dispatcher. The installer reads the local scope with --includes.
    const repo = makeRepo();
    const included = join(repo, "included.gitconfig");
    writeFileSync(included, "[core]\n\thooksPath = included-hooks\n");
    expect(sh(repo, "git", "config", "include.path", included).code).toBe(0);
    const r = install(repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("something this repo did not write");
    expect(r.stderr).toContain("included-hooks");
    expect(readFileSync(included, "utf-8")).toContain("included-hooks");
    expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  test("a husky hooksPath living in an include survives the unset and fails the install", () => {
    // The one state the pre-checks cannot rule out: direct .husky/_ plus an
    // INCLUDED .husky/_ both pass validation, and --unset-all removes only
    // the direct one and exits 0. The installer must verify after the unset
    // and fail loudly; publish-first ordering means the surviving husky path
    // keeps commits checked meanwhile.
    const repo = makeRepo();
    const included = join(repo, "included.gitconfig");
    writeFileSync(included, "[core]\n\thooksPath = .husky/_\n");
    expect(sh(repo, "git", "config", "include.path", included).code).toBe(0);
    expect(sh(repo, "git", "config", "core.hooksPath", ".husky/_").code).toBe(0);
    const r = install(repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("still resolves in the local scope after migration");
    // Exactly the include-carried value survives, and the direct one is gone
    // (the raw read alone cannot tell that from a deleted include).
    expect(
      sh(repo, "git", "config", "-z", "--local", "--includes", "--get-all", "core.hooksPath").raw,
    ).toBe(".husky/_\0");
    expect(sh(repo, "git", "config", "--local", "--get-all", "core.hooksPath").code).toBe(1);
    // Publish-first: the dispatcher landed before the verify step failed.
    expect(readFileSync(join(repo, ".git", "hooks", "pre-commit"), "utf-8")).toBe(DISPATCHER);
  });

  const brokenGitEntries = [
    {
      id: "dangling symlink",
      plant: (dir: string) => symlinkSync(join(dir, "missing-target"), join(dir, ".git")),
      reason: "lstat, not stat: stat follows it into 'no entry here' and would skip",
    },
    {
      id: "unreadable gitdir pointer",
      plant: (dir: string) => writeFileSync(join(dir, ".git"), "not a gitdir pointer\n"),
      reason: "skipping is only for genuine non-repositories; a broken checkout must fail",
    },
  ];
  test.each(brokenGitEntries)(
    "a .git entry git cannot read fails the install instead of skipping: $id ($reason)",
    ({ id, plant }) => {
      const dir = temp.dir("install-hooks-broken-");
      plant(dir);
      const r = install(dir);
      expect(r.code, id).toBe(1);
      expect(r.stderr, id).toContain("git cannot read the repository");
    },
  );

  test("a previous install of our own dispatcher is overwritten (upgrade path)", () => {
    const repo = makeRepo();
    const target = join(repo, ".git", "hooks", "pre-commit");
    // An older dispatcher version: recognizable by the exact marker line.
    writeFileSync(
      target,
      "#!/bin/sh\n# managed-by: Vivswan/skills scripts/install-hooks.ts - do not edit the installed copy\n# old version\n",
    );
    expect(install(repo).code).toBe(0);
    expect(readFileSync(target, "utf-8")).toBe(DISPATCHER);
  });

  test("a linked worktree installs into the shared hooks directory", () => {
    const repo = makeRepo();
    expect(sh(repo, "git", "commit", "-q", "--allow-empty", "-m", "initial").code).toBe(0);
    const worktree = join(repo, "linked-wt");
    expect(sh(repo, "git", "worktree", "add", "-q", worktree).code).toBe(0);
    expect(install(worktree).code).toBe(0);
    // One shared hooks dir serves every worktree; each checkout's own
    // .githooks/pre-commit.mts is what the dispatcher runs.
    expect(readFileSync(join(repo, ".git", "hooks", "pre-commit"), "utf-8")).toBe(DISPATCHER);
  });

  test("a hooksPath surviving in an outer scope aborts the install untouched", () => {
    // A local unset cannot remove a global/system/include/worktree value;
    // installing anyway would be shadowed at commit time - or clobber the
    // user-wide hook location the config points at. The installer must
    // refuse and name the survivor. The fixture lives where a real machine
    // carries it: in HOME/.gitconfig.
    const repo = makeRepo();
    const home = temp.dir("install-hooks-global-");
    writeFileSync(join(home, ".gitconfig"), "[core]\n\thooksPath = /somewhere/user-hooks\n");
    const r = install(repo, homeEnv(home));
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("core.hooksPath is still set outside the repository scope");
    expect(r.stderr).toContain("global");
    expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  test("a transient GIT_CONFIG_GLOBAL mask cannot hide the global hooksPath", () => {
    // The reported bypass: `GIT_CONFIG_GLOBAL=/dev/null bun run hooks` would
    // blind the survivor check while every later UNMASKED commit still
    // resolves ~/.gitconfig's hooksPath and silently skips the dispatcher.
    // The installer scrubs the selector, reads the real global file, and
    // aborts.
    const repo = makeRepo();
    const home = temp.dir("install-hooks-global-");
    writeFileSync(join(home, ".gitconfig"), "[core]\n\thooksPath = /somewhere/user-hooks\n");
    const r = install(repo, { ...homeEnv(home), GIT_CONFIG_GLOBAL: "/dev/null" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("core.hooksPath is still set outside the repository scope");
    expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  test("a transient GIT_CONFIG_SYSTEM selector is inert", () => {
    // The inverse direction: a transient selector pointing AT a hooksPath
    // file must not abort an install that unmasked commits would be fine
    // with - commit-time git never sees that selector either.
    const repo = makeRepo();
    const sysDir = temp.dir("install-hooks-system-");
    const sysConfig = join(sysDir, "gitconfig");
    writeFileSync(sysConfig, "[core]\n\thooksPath = /system/hooks\n");
    const r = install(repo, { GIT_CONFIG_SYSTEM: sysConfig });
    expect(r.code).toBe(0);
    expect(readFileSync(join(repo, ".git", "hooks", "pre-commit"), "utf-8")).toBe(DISPATCHER);
  });

  test("a failed installation step leaves the husky wiring in place", () => {
    // Publish first, unwire last: when the dispatcher cannot be written
    // (read-only hooks directory here), the husky hooksPath must survive so
    // commits stay checked - never unwired-with-nothing-installed.
    const repo = makeRepo();
    const hooksDir = join(repo, ".git", "hooks");
    try {
      expect(sh(repo, "git", "config", "core.hooksPath", ".husky/_").code).toBe(0);
      chmodSync(hooksDir, 0o555);
      const r = install(repo);
      expect(r.code).not.toBe(0);
      expect(sh(repo, "git", "config", "core.hooksPath").stdout).toBe(".husky/_");
      expect(existsSync(join(hooksDir, "pre-commit"))).toBe(false);
    } finally {
      chmodSync(hooksDir, 0o755);
    }
  });

  test("an inherited GIT_CONFIG file is ignored and left byte-identical", () => {
    // GIT_CONFIG points `git config` at an arbitrary file the way --file
    // does. Inherited, it would make the local unset edit that file and
    // blind the survivor check while the REAL local hooksPath keeps
    // shadowing the install. The installer must scrub it: the decoy stays
    // byte-identical, the real local hooksPath is removed, the dispatcher
    // lands in .git/hooks.
    const repo = makeRepo();
    const decoyDir = temp.dir("install-hooks-decoy-");
    const decoy = join(decoyDir, "gitconfig");
    writeFileSync(decoy, "[core]\n\thooksPath = /decoy/hooks\n");
    const decoyBefore = readFileSync(decoy, "utf-8");
    expect(sh(repo, "git", "config", "core.hooksPath", ".husky/_").code).toBe(0);
    const r = install(repo, { GIT_CONFIG: decoy });
    expect(r.code).toBe(0);
    expect(readFileSync(decoy, "utf-8")).toBe(decoyBefore);
    expect(sh(repo, "git", "config", "--local", "core.hooksPath").code).toBe(1); // unset
    expect(readFileSync(join(repo, ".git", "hooks", "pre-commit"), "utf-8")).toBe(DISPATCHER);
  });

  test("a package directory nested inside an unrelated repository skips untouched", () => {
    // A tarball or git-dependency install of this package inside a consumer
    // project must never write the dispatcher into the CONSUMER's hooks.
    const outer = makeRepo();
    const nested = join(outer, "vendor", "skills-pkg");
    mkdirSync(nested, { recursive: true });
    const r = install(nested);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("not the repository's top level");
    expect(existsSync(join(outer, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  test("outside a git repository it skips without failing the install", () => {
    const dir = temp.dir("install-hooks-norepo-");
    const r = install(dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("skipping hook installation");
  });
});
