import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { commandLabel, run } from "../../../skills/orchestrator-mode/scripts/fleet/git.mts";

describe("the git reader's one-line failure", () => {
  test.each<[string, string, string[], string]>([
    ["a silent nonzero exit names the code", "sh", ["-c", "exit 3"], "sh: exited 3"],
    [
      "a nonzero exit with stderr names its first line",
      "sh",
      ["-c", "echo oops >&2; echo more >&2; exit 1"],
      "sh: oops",
    ],
    [
      "a kill names the signal, over any warning written first",
      "sh",
      ["-c", "echo warn >&2; kill -TERM $$"],
      "sh: killed by SIGTERM",
    ],
  ])("%s", async (_name, cmd, args, error) => {
    expect(await run(cmd, args)).toMatchObject({ ok: false, error });
  });

  test("a command that never ran keeps the spawn error's first line, in the runtime's words", async () => {
    const result = await run("no-such-command-for-this-test", []);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error).toMatch(/^no-such-command-for-this-test: .*(ENOENT|not found)/);
  });

  test("a git failure is labelled by its subcommand, not its whole argv", async () => {
    const result = await run("git", ["-C", tmpdir(), "status", "--no-such-flag"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/^git status: /);
  });

  test("the label skips git's valued options and keeps other commands bare", () => {
    expect(commandLabel("git", ["--git-dir", "/g", "--work-tree", "/w", "status", "-z"])).toBe(
      "git status",
    );
    expect(commandLabel("git", ["-C", "/r", "-c", "core.quotepath=off", "worktree", "list"])).toBe(
      "git worktree",
    );
    expect(commandLabel("lsof", ["-a", "-d", "cwd", "-F", "pcn0"])).toBe("lsof");
  });
});
