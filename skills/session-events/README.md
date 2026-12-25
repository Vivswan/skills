# Session Events

`/session-events` is the daemon behind event delivery to a session: one per session and source, started by the session as a background task, polling a system for the targets the session watches.

Where the session has an inbox (Claude Code's), each poll's alerts arrive as one message in the peer envelope, and its notes stay in the log. Every event is a line there, which an agent without an inbox reads with `wait`.

What is polled is a source: a script of a few lines that imports `runEvents` and says what a target is, how it is read, and what its events say. The `/watch-github` skill is the GitHub source, the `/orchestrator-mode` skill's `fleet-events` is the fleet source, and `scripts/examples/log-source.mts` is the file source. The [skill page](./SKILL.md) owns the three and works through the file source.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill session-events
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/session-events -g
```

A skill that ships a source resolves this one as its sibling folder and exits 2 naming the install command above when it is absent.

## What It Does

- **One daemon per session and source**, started once as a background task.
  - An inbox-backed daemon is the session's own child, so its messages render as plain text, and it exits when the session does. A file sink runs until `stop`, or until the process `--pid` names ends.
  - The skill page's [Lifecycle](./SKILL.md#lifecycle) owns the two-hour cap and the restart.
- **The envelope, and no quoted text:**
  - Every message names its sender.
  - A source says what moved (identifiers, counts, states, URLs) without quoting a line from the polled system, so nothing in a message reads as the owner's own words.
- **A log of every event**, numbered, appended before the state is saved.
  - An alert is delivered as a message and a note stays in the log.
  - The skill page's [Source Contract](./SKILL.md#the-source-contract) owns `level`, and its [Lifecycle](./SKILL.md#lifecycle) owns what a crash costs.
- **A file sink** for Codex, the Copilot CLI, or a shell: a daemon named with `--id <name>` and a blocking `wait --id <name> --since <id>`.
- **A source contract of four required fields and six optional**, worked through in the skill page with the file source.

## Layout

- **[`SKILL.md`](./SKILL.md):** the specimen, the source contract, the commands, the envelope, the lifecycle and files, and the gotchas
- **[`scripts/session-events.mts`](./scripts/session-events.mts):** the library a source imports.
  - `runEvents(source)` is the CLI and the daemon.
  - The skill page's [Commands](./SKILL.md#commands) own the subcommands and the exit codes.
- **[`scripts/examples/log-source.mts`](./scripts/examples/log-source.mts):** the file source.
- **[`scripts/state.mts`](./scripts/state.mts) and [`scripts/inbox.mts`](./scripts/inbox.mts):** the daemon's files and the inbox delivery.

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
