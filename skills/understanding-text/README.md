# Understanding Text

`/understanding-text` governs text a reader studies to understand or decide: a study page, a question bank, a proposal, an experiment write-up, a report, a tutorial, a blog post. It owns only what differs from working text; how it reads is [`/writing-style`](../writing-style/)'s, read first.

|                      | working text                    | understanding text                               |
| -------------------- | ------------------------------- | ------------------------------------------------ |
| the reader asks      | what do I do, where is it       | how does this work, what did we find             |
| a fact is wrong when | a path or a command is not real | a number, a formula, or a citation does not hold |
| the picture          | captured output                 | a small figure per concept                       |
| a source             | the repository's own file       | the paper, the benchmark, the system             |

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill understanding-text
```

With the page it reads first:

```bash
npx skills add Vivswan/skills -g --skill understanding-text --skill writing-style
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/understanding-text -g
```

## What It Does

- **One owner page per idea:** every other page gives one line and a link; one heading tree per page kind; the owner map as the document's glossary
- **Figures:** what earns one, how small, where it sits, every number in the text with the same qualifier, the platform's format for a drawn figure
- **Links:** the owner at the first body mention, the source inline at its first mention, the abstract page over the PDF, one link per source per page, never a hand-written references section
- **Words:** one name per thing across the document, every symbol glossed on first use, a stray mention cut, linked, or moved
- **Correctness:** every number recomputed, every source number checked against the source, every hedge kept, a verdict that follows from its own answer
- **Hands off to four other skills:**
  - how it reads to [`/writing-style`](../writing-style/)
  - the dead-path check to [`/working-text`](../working-text/)
  - the page tree to [`/think-in-trees`](../think-in-trees/)
  - the passes that revise an existing document to [`/writing-loop`](../writing-loop/)
- **Contributes its `## Review Criteria`** to every [`/rubber-duck-review`](../rubber-duck-review/) pass

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
