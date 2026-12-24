# Working Text

`/working-text` governs working text: anything a colleague reads to get work done in a repository, on GitHub, in CI output, in Notion, or in a diagram. A README, a comment, a description or help text, a PR or issue, a review reply, a commit body, an agent brief, a Mermaid chart. Not text a reader studies to understand or decide, which [`/understanding-text`](../understanding-text/) owns.

Every fact is shown by the device that shows it fastest, and every path, symbol, and check the text names is real:

| The reader must see        | A device that showed it well                       |
| -------------------------- | -------------------------------------------------- |
| which value wins           | an ASCII tree with the winner on each leaf         |
| what a command does        | its real captured output                           |
| what to do about a symptom | what you see, what it means, what to do            |
| a break between versions   | old form, new form, what the old form does now     |
| plain facts                | bullets with bold lead-ins, one idea per paragraph |

[`scripts/dead-paths.mts`](./scripts/dead-paths.mts) checks that every repository path a page names exists. [`references/architecture-page.md`](./references/architecture-page.md) and the [`scripts/architecture/`](./scripts/architecture/) set keep an architecture page's diagrams naming real code.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill working-text
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/working-text -g
```

## What It Does

- **Picks the device from the content,** with a worked before/after on a real paragraph. Includes the rule to break a convention when the content reads better without it.
- **Shapes the page for the skimmer:** headings that outline it, paragraphs of one idea, lists nested one level at most.
- **Keeps the words plain:** a mechanism named by what it does, a configuration file as its own document, help text written for a programmer, and each fact on the page its reader opens.
- **Checks dead paths:** backticked paths or relative links that do not exist, or that escape the repository, each with its line.
- **Hands a restructure to [`/writing-loop`](../writing-loop/):** its one-page case censuses headings and anchors before and after, and a review lists every fact absent or new.
- **For an architecture page:** declares the import layering once in `architecture.yml` and lints the tree against it both ways.
  - Renders the module map into a generated region.
  - Checks that every file a diagram box names exists, and that every symbol listed after it is one the file exports.
- **Contributes its `## Review Criteria`** to every [`/rubber-duck-review`](../rubber-duck-review/) pass.

## Layout

- **Pages:**
  - [`SKILL.md`](./SKILL.md): the specimen, the shape rules, dead paths, page kinds, the review criteria
  - [`references/architecture-page.md`](./references/architecture-page.md): the architecture page recipe
- **Commands:**
  - [`scripts/dead-paths.mts`](./scripts/dead-paths.mts): the path check. `--base <dir>` adds a tree paths also resolve against
  - [`scripts/architecture/lint.mts`](./scripts/architecture/lint.mts): the layering lint (`--mermaid` prints the map). Exports `lintArchitecture`
  - [`scripts/architecture/render-map.mts`](./scripts/architecture/render-map.mts): writes the map into the page's generated region. `--check` exits 1 on drift
  - [`scripts/architecture/check-page.mts`](./scripts/architecture/check-page.mts): the page test. `--expect-diagrams <n>` pins the count, `--repo-url` resolves absolute links
- **Readers the three architecture commands share,** under [`scripts/architecture/`](./scripts/architecture/):
  - `declaration.mts`: `readArchitecture`, `renderArchitectureMermaid`
  - `sources.mts`: `parseModule`, `importSpecifiers`
  - `page.mts`: `readPage`
  - `paths.mts`: `pathLabel`

The scripts bundle their dependencies (the mdast readers, `@babel/parser`) into the skill's `.build` folder on first run, so they need bun and, that once, the network. They are called at their installed path, never from a copy. A gate a repository runs itself is a published package or its own code ([`references/architecture-page.md`](./references/architecture-page.md), step 5).

## Exit Codes

- **0:** the page, the tree, or the region is clean
- **1:** a finding: a missing path, a forbidden or stale edge, a box naming missing code, drift in the generated region
- **2:** usage, a page or declaration that cannot be read, a missing region, or a computed import the graph cannot follow

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
