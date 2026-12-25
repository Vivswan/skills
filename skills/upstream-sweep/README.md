# Upstream Sweep

`/upstream-sweep` is invoked by you when you want to know what changed upstream since we last looked; agents load it on that call, never on their own. One question, two commands, one run, all on [`SKILL.md`](SKILL.md):

- **`upstream`:** our pull requests and issues closed in repositories we do not own since the watermark, why each closed, where its fix ships, where our own code still names it, and every fork branch by branch. [The upstream command](references/upstream-command.md) owns the readings.
- **`repo`:** what a repository pins and wraps (engines, lockfile dependencies, flake inputs, image tags, platform floors, `upstreams.yml`) against the latest, and every upstream item a comment names. [The repo command](references/repo-command.md) owns the readers.
- **The run:** [`scripts/upstream-sweep.mts`](scripts/upstream-sweep.mts) collects with controls, the agent judges each item by the ranked table, the report carries the actions, and a thread per repository runs on the owner's word. [The report](references/report.md) owns the shapes and the brief.

Not a version bumper: Dependabot and a repository's own dependency PR own bumps. The sweep reads what changed between the pin and the latest and says what code changes because of it.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill upstream-sweep
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/upstream-sweep -g
```

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
