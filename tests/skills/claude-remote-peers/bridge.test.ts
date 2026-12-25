import { expect, test } from "bun:test";
import { join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";

const BRIDGE = join(ROOT, "skills", "claude-remote-peers", "scripts", "bridge.mts");

function run(args: string[], socket: string | undefined) {
  const env = { ...process.env };
  delete env.CLAUDE_CODE_MESSAGING_SOCKET;
  if (socket !== undefined) env.CLAUDE_CODE_MESSAGING_SOCKET = socket;
  const result = Bun.spawnSync(["bun", BRIDGE, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

// Nothing else reads these two blocks: the page points at the script, and the agent acts on the
// `next:` line. What would drift silently is their shape: the verdict first, the synopsis or the
// reason under it, the next step last, and no help block after it.
test("no destination ends on the synopsis and the next step, never the whole help", () => {
  expect(run([], "/tmp/cc-socks-1000/1001.sock")).toEqual({
    code: 1,
    stdout: "",
    stderr: [
      "usage: <ssh-destination> is required",
      "  bridge.mts <ssh-destination> [remote-pid] [-- <extra ssh options>]",
      "next: rerun with --help",
      "",
    ].join("\n"),
  });
});

test("outside a Claude Code session the run is broken, naming the shell to run it from", () => {
  expect(run(["box-b"], undefined)).toEqual({
    code: 1,
    stdout: "",
    stderr:
      "broken: CLAUDE_CODE_MESSAGING_SOCKET is not set\nnext: run this from a Claude Code session's shell\n",
  });
});
