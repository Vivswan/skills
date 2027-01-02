# Writing Loop

`/writing-loop` runs eight passes over text that already exists, each reading every page in full and changing only what it owns, with a reviewer panel after a pass and a fresh re-check before anything publishes. It owns the process. The guidelines come from [`/writing-style`](../writing-style/) and the text's kind page, [`/working-text`](../working-text/) or [`/understanding-text`](../understanding-text/), and the loop never runs with neither kind page open.

| #   | Pass        | Owns                                                                     |
| --- | ----------- | ------------------------------------------------------------------------ |
| 1   | structure   | one owner page per idea, one tree per page kind, every hole filled       |
| 2   | skim shape  | the point first, headings that tell the story, one idea per paragraph    |
| 3   | devices     | prose that reads faster as a table, a list, steps, or an equation        |
| 4   | links       | the owner at the first body mention, the source inline, no links section |
| 5   | consistency | one name per thing, every symbol glossed, stray mentions settled         |
| 6   | figures     | a figure per concept that reads faster drawn, right after its text       |
| 7   | correctness | numbers, formulas, sources, hedges, a verdict from its own answer        |
| 8   | audits      | what the eye missed                                                      |

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill writing-loop
```

With the pages it runs beside:

```bash
npx skills add Vivswan/skills -g --skill writing-loop --skill writing-style --skill working-text --skill understanding-text \
  --skill rubber-duck-review --skill think-in-trees
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/writing-loop -g
```

## What It Does

- **Runs passes 1 to 7** as brief, fix, checks, gatekeeper, triage, then the last prose pass, the reader, the audits, the re-check, publish, and the live check, under the invariants: no fact lost, none added beyond the answer or definition pass 1 writes and the fact pass 7 corrects, every hedge kept, locked regions untouched
- **Reviews** through [`/rubber-duck-review`](../rubber-duck-review/)'s document panel: a gatekeeper answers pass or fail per question after each of passes 1 to 7, a reader scores the finished pages 1 to 5 with 4 passing, on two models, with an "already decided" list and a re-check that reads the triage, the final diff, and the audits' remaining hits
- **Sets the cadence:** the gatekeeper after each of passes 1 to 7, the reader once after pass 7, the re-check after the audits and before each group of pages publishes
- **Carries the one-page case:** census before, reshape, census after, the review pair
- **Audits links:** [`scripts/link-audit.mts`](./scripts/link-audit.mts) reads the pages and the owner map and prints a missing, late, or doubled link, a link in a heading, a links section, or a bare citation, each with its line
- **Hands off:** the tree of pass 1 to [`/think-in-trees`](../think-in-trees/), a chart to `/dataviz` where installed, the last pass over the prose to [`/natural-writing`](../natural-writing/), or to `/unslop` where installed, each on the user's invoke

## Layout

- **Pages:**
  - [`SKILL.md`](./SKILL.md): the specimen, the passes, how a pass runs, the invariants, the cadence, the one-page case, the review criteria
  - [`references/passes.md`](./references/passes.md): the fix brief, the reader's and the gatekeeper's briefs, the re-check, and each pass in full
- **Command:**
  - [`scripts/link-audit.mts`](./scripts/link-audit.mts): the link audit. `--owners <map.md>` names the owner map, `--root <dir>` the repository root

The script bundles its dependencies (the mdast readers) into the skill's `.build` folder on first run, so it needs bun and, that once, the network. It is called at its installed path, never from a copy.

## Exit Codes

- **0:** every page is clean, `ok: <n> pages clean`
- **1:** hits, one per line as `page:line: kind: fact`, then `refused: <n> hits`
- **2:** usage, an unreadable page, or an owner map that names no owner

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
