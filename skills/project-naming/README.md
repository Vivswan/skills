# Project Naming

`/project-naming` finds a name for a project, repository, tool, package, or paper, and checks each candidate on every claimed registry before the owner sees it.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill project-naming
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/project-naming -g
```

## What It Does

- Interviews the owner first: the names they like the sound of become the brief every search lane scores against
- Runs one lane per naming style in parallel, each checking its best candidates by machine
- **Ships `scripts/check-name.mts`:** one row per name, one column per registry (package indexes, code hosts, one DNS column per domain, dictionaries, a typosquat column, a say column)
  - `--list-registries` prints the live table
- Runs a taken control and a random free control with every batch (the machine check, [step 4](./SKILL.md#4-machine-check))
- Presents one ranked table with a verdict per name (CLEAR, MINOR with the collision named, TAKEN). A name never appears without its row
- Treats "none of these" as the normal second round, re-verifies the winner the same day, and records what was not checked

## Pages

- [`SKILL.md`](./SKILL.md): the method, interview to record, and the hard gate
- [`references/reading-rules.md`](./references/reading-rules.md): the seven reading rules, the `say` column and its flags, the two checks on each finalist
- [`references/registries.md`](./references/registries.md): the columns and cells, the two controls, each registry's limits, the typosquat lists, the two dictionary columns, what the script does not check
- [`references/runs.md`](./references/runs.md): the runs behind the rules, by step

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
