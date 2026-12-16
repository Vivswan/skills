# Claude Remote Peers

`/claude-remote-peers` is invoked by you when a Claude Code session must reach a Claude Code session on another machine. The first message to each remote peer is confirmed with you once. The worked example is in [SKILL.md](./SKILL.md#the-specimen).

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill claude-remote-peers
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/claude-remote-peers -g
```

## What It Does

- **Finds the live Claude Code session on the remote** from its registry, newest first or by pid
- **Holds one ssh connection** with `-L` for their inbox and `-R` for ours, each at its home path. Reports `bridge up` only after both forwarded sockets are confirmed present, the remote one over ssh
- **Prints the `uds:` address for `SendMessage`.** The remote replies to the message's `from` address on its own
- **Replies arrive as pushed `<cross-session-message>` turns,** the same as from a session on the local machine. Nothing polls
- **Copies nothing between the machines,** and nothing stays running on the remote beyond the ssh session holding the forwards
- **Removes both forwarded sockets** on SIGTERM, Ctrl-C, or ssh exit, and exits 1 if the remote removal fails
- **Documents the manual shell fallback** for a host without bun

## Layout

- [`SKILL.md`](./SKILL.md): the specimen, the command, the workflow, the manual fallback, the gotchas
- [`references/protocol.md`](./references/protocol.md): the two diagrams, the socket and registry files, the wire format, the five facts the bridge rests on, why it copies nothing
- [`scripts/bridge.mts`](./scripts/bridge.mts): the bridge. Its command line is the [usage block](./SKILL.md#the-command) in SKILL.md. Runs with bun alone

## Requirements

- **Non-interactive `ssh <destination>`:** keys or an agent, since the script runs with `BatchMode=yes`.
- **OpenSSH 6.7 or newer on both ends:** Unix socket forwarding with `-L` and `-R`.
- **`python3` on the remote:** the [one-time lookup](./references/protocol.md#the-one-time-lookup) of the remote session runs there.
- **A Linux or macOS receiver:** Windows inboxes require an auth token the bridge does not carry. The [protocol page](./references/protocol.md#the-five-facts-the-bridge-rests-on) says why.
- **A live Claude Code session on each side:** each needs its own inbox socket.

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
