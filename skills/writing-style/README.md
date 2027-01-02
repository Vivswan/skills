# Writing Style

`/writing-style` governs how any text reads, wherever it lives and whoever reads it: a page, a comment, a PR, a report, a proposal, a brief. It owns the device each fact takes, the shape of the page, the words, and the facts. What differs by reader stays with the kind page, which opens with this one: [`/working-text`](../working-text/) for text a colleague scans to get work done, [`/understanding-text`](../understanding-text/) for text a reader studies to understand or decide.

These are guidelines, not rules: the reader's gain decides each case, and a departure that reads better stands. Every fact is shown by the device that shows it fastest, case by case: prose, a list, steps, a table, a tree, a flow, a figure, an equation, a verbatim block.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill writing-style
```

With the kind pages that open with it:

```bash
npx skills add Vivswan/skills -g --skill writing-style --skill working-text --skill understanding-text
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/writing-style -g
```

## What It Does

- **Picks the device from the content,** with a worked before/after on a real paragraph, and the guideline to break a convention when the content reads better without it.
- **Shapes the page for the skimmer:** the point first in every section, headings that outline the page, paragraphs of one idea, lists nested one level at most, the page judged raw and rendered.
- **Keeps the words plain:** active voice, the artifact quoted verbatim, one term per thing, a gloss at first use, a mechanism named by what it does.
- **Gives each fact one owner:** a link in the sentence that needs it, never a hand-written references section, every cross-reference resolving, every number with its source, an assumption labelled as one, a cut that drops nothing the reader needs.
- **Maps each role to each platform's instrument:** Markdown, LaTeX, Word, and plain text, with what each platform costs, Notion and Google Docs among them.
- **Renders both views of a Markdown page:** as a browser shows it, Mermaid drawn and math typeset, and as a terminal shows it, naming what the rendering changed.
- **Hands off what differs by reader:**
  - the page a fact goes to, prose inside code artifacts, and the dead-path check to [`/working-text`](../working-text/)
  - figures, sources, and recomputed numbers to [`/understanding-text`](../understanding-text/)
  - the passes that revise an existing document to [`/writing-loop`](../writing-loop/)
- **Contributes its `## Review Criteria`** to every [`/rubber-duck-review`](../rubber-duck-review/) pass.

## Commands

One tree, the flags in `--help`:

```text
writing-style
`-- scripts/two-views.mts    both views of a Markdown page, and what the rendering changed
```

The script bundles its dependencies (the Markdown parser, the Mermaid and math renderers) into the skill's `.build` folder on first run, so it needs bun 1.5 or newer and, that once, the network. The browser view links KaTeX's stylesheet from a CDN, so math is laid out when the page is opened online and shows unstyled offline. It is called at its installed path, never from a copy.

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
