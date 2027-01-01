# Working Text

`/working-text` governs working text: anything a colleague reads to get work done, wherever it lives. A README, a wiki page, a comment, a description or help text, a PR or issue, a review reply, a commit body, a CI comment, a task brief, a diagram. Not text a reader studies to understand or decide, which [`/understanding-text`](../understanding-text/) owns. How it reads is [`/writing-style`](../writing-style/)'s, read first. This skill owns what is working text's alone.

Every fact sits on the page its reader opens:

| Page                 | Its reader                      | Carries                                |
| -------------------- | ------------------------------- | -------------------------------------- |
| README               | anyone meeting the project      | the essential information, never a doc |
| a decisions page     | whoever changes the code next   | the decisions behind the code          |
| a contributor guide  | whoever works in the repository | the working rules they need there      |
| a personal plan file | its one owner                   | that owner's own working state         |

[`references/readme.md`](./references/readme.md) keeps a README a README. [`scripts/dead-paths.mts`](./scripts/dead-paths.mts) checks that every repository path a page names exists. [`references/architecture-page.md`](./references/architecture-page.md) and the [`scripts/architecture/`](./scripts/architecture/) set keep an architecture page's diagrams naming real code.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill working-text
```

With the page it reads first:

```bash
npx skills add Vivswan/skills -g --skill working-text --skill writing-style
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/working-text -g
```

## What It Does

- **Keeps the artifact the document:** a configuration file read for its keys and values, a fact left where it is enforced, a script called with real flags and never quoted.
- **Places each fact by its reader:** the README, the decisions page, the contributor guide, the personal plan file.
- **Keeps a README a README:** the essential information, commands as one tree, no layout section, every command line real today.
- **Shapes prose inside code artifacts:** an action description as a literal block, help text written for a programmer, never `${{` in a description.
- **Checks dead paths:** backticked paths or relative links that do not exist, or that escape the repository, each with its line.
- **Hands a restructure to [`/writing-loop`](../writing-loop/):** its one-page case censuses headings and anchors before and after, and a review lists every fact absent or new.
- **For an architecture page:** declares the import layering once in `architecture.yml` and lints the tree against it both ways.
  - Renders the module map into a generated region.
  - Checks that every file a diagram box names exists, and that every symbol listed after it is one the file exports.
- **Contributes its `## Review Criteria`** to every [`/rubber-duck-review`](../rubber-duck-review/) pass.

## Commands

One tree, each command's flags in its `--help`:

```text
working-text
|-- scripts/dead-paths.mts        the path check
`-- scripts/architecture/
    |-- lint.mts                  the layering lint, and the map as Mermaid
    |-- render-map.mts            writes the map into the page's generated region
    |-- check-page.mts            the page test: every box names real code
    `-- declaration.mts  sources.mts  page.mts  paths.mts    the readers the three share
```

The scripts bundle their dependencies (the mdast readers, `@babel/parser`) into the skill's `.build` folder on first run, so they need bun and, that once, the network. They are called at their installed path, never from a copy. A gate a repository runs itself is a published package or its own code ([`references/architecture-page.md`](./references/architecture-page.md), step 5).

## Exit Codes

- **0:** the page, the tree, or the region is clean
- **1:** a finding: a missing path, a forbidden or stale edge, a box naming missing code, drift in the generated region
- **2:** usage, a page or declaration that cannot be read, a missing region, or a computed import the graph cannot follow

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
