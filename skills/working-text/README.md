# Working Text

`/working-text` governs working text: anything a colleague reads to get work done in a repository, on GitHub, in CI output, in a wiki (Notion, Confluence), or in a diagram. A README, a comment, a description or help text, a PR or issue, a review reply, a commit body, an agent brief, a Mermaid chart. Not a paper, an essay, or a book, which a reader studies rather than scans.

Every fact is shown by the device that shows it fastest, and every path, symbol, and check the text names is real:

| The reader must see        | A device that showed it well                          |
| -------------------------- | ----------------------------------------------------- |
| which value wins           | an ASCII tree with the winner on each leaf            |
| what a command does        | its real captured output                              |
| what to do about a symptom | what you see, what it means, what to do               |
| a break between versions   | old form, new form, what the old form does now        |
| plain facts                | bullets with bold lead-ins, paragraphs under 70 words |

[`scripts/docs-probe.mts`](./scripts/docs-probe.mts) measures the cap, reads list depth, and checks that named paths exist. [`references/architecture-page.md`](./references/architecture-page.md) and the [`scripts/architecture/`](./scripts/architecture/) set keep an architecture page's diagrams naming real code.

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
- **Shapes the page for the skimmer:** headings that outline it, paragraphs of one idea under 70 words, lists nested one level at most.
- **Keeps the words plain:** a mechanism named by what it does, a configuration file as its own document, help text written for a programmer, and each fact on the page its reader opens.
- **Probes a page:** paragraphs and list items over 70 words, a list nested past one level, and backticked paths or relative links that do not exist, each with its line.
- **Restructures an existing page** without losing or inventing a fact: headings and anchors censused before and after, a review that lists every fact absent or new.
- **For an architecture page:** declares the import layering once in `architecture.yml` and lints the tree against it both ways.
  - Renders the module map into a generated region.
  - Checks that every file a diagram box names exists, and that every symbol listed after it is one the file exports.
- **Contributes its `## Review Criteria`** to every [`/rubber-duck-review`](../rubber-duck-review/) pass.

## Layout

- **Pages:**
  - [`SKILL.md`](./SKILL.md): the specimen, the shape rules, the probe, restructuring, page kinds, the review criteria
  - [`references/architecture-page.md`](./references/architecture-page.md): the architecture page recipe
- **Commands:**
  - [`scripts/docs-probe.mts`](./scripts/docs-probe.mts): the paragraph cap, the nesting check, and the path check. `--shape-only` skips paths, `--max-words` moves the cap, `--base <dir>` adds a tree paths also resolve against
  - [`scripts/architecture/lint.mts`](./scripts/architecture/lint.mts): the layering lint (`--mermaid` prints the map). Exports `lintArchitecture`
  - [`scripts/architecture/render-map.mts`](./scripts/architecture/render-map.mts): writes the map into the page's generated region. `--check` exits 1 on drift
  - [`scripts/architecture/check-page.mts`](./scripts/architecture/check-page.mts): the page test. `--expect-diagrams <n>` pins the count, `--repo-url` resolves absolute links
- **Readers the three architecture commands share,** under [`scripts/architecture/`](./scripts/architecture/):
  - `declaration.mts`: `readArchitecture`, `renderArchitectureMermaid`
  - `sources.mts`: `parseModule`, `importSpecifiers`
  - `page.mts`: `readPage`
  - `paths.mts`: `pathLabel`

The scripts bundle their dependencies (the mdast readers, `@babel/parser`) into the skill's `.build` folder on first run, so they need bun and, that once, the network. They are called at their installed path, never from a copy. A gate a repository runs itself is a published package or its own code ([`references/architecture-page.md`](./references/architecture-page.md), step 5).

## Vale rule

One rule ships as a [Vale](https://vale.sh) style in this skill's `vale/` folder, named `skills.working-text.vale.UnitLength`. The catalog README's [Vale styles](https://github.com/Vivswan/skills/blob/main/README.md#vale-styles) section shows the wiring.

- **UnitLength:** a paragraph or list item over 70 words

## Exit Codes

- **0:** the page, the tree, or the region is clean
- **1:** a finding: a unit over the cap, a list nested past one level, a missing path, a forbidden or stale edge, a box naming missing code, drift in the generated region
- **2:** usage, a page or declaration that cannot be read, a missing region, or a computed import the graph cannot follow

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
