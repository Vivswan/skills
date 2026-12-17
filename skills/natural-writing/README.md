# Natural writing

Write and edit prose that avoids the documented signs of AI writing, based on [Wikipedia:Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing).

This skill is explicit-invocation-only: agents load it when you invoke it (e.g. `/natural-writing` in Claude Code), not on their own.

## What it does

- Drafts new text (articles, blog posts, reports, emails, announcements, PR descriptions) that avoids the cataloged AI tells
- Rewrites existing text to strip the tells while preserving facts and voice
- Audits text and reports which signs appear, with the false-positive caveats the source page insists on

## How it works

- The [signs catalog](references/signs-catalog.md) maps a distilled snapshot of the full Wikipedia field guide across three pages, pinned to a specific page revision and sync date.
- The [word list](references/words-to-avoid.md) holds the term lists.
- The Wikipedia page changes as models and community observations change. The workflow prefers the live page when online and falls back to the snapshot offline.
- The [skill page](SKILL.md) records the pinned revision and documents how to update the snapshot when the page moves on.

This skill is stricter than the source on dash punctuation. The [skill page](SKILL.md#3-write-or-edit) states the rule (rule 7) and its style-guide exception.

## Vale rules

Six rules ship as [Vale](https://vale.sh) styles in this skill's `vale/` folder, named `skills.natural-writing.vale.<Rule>`. The catalog README's [Vale styles](https://github.com/Vivswan/skills/blob/main/README.md#vale-styles) section shows the wiring.

Two rules derived from the upstream `/unslop` skill's text:

- **AIVocabulary:** unslop rules 7 and 8 (AI vocabulary, fancy ways to say "is")
- **PlainWords:** unslop rules 23 and 31 (filler phrases, plain words)

Four rules from the lists of [`references/words-to-avoid.md`](references/words-to-avoid.md):

- **Vocabulary:** vocabulary and copula avoidance
- **Significance:** inflated significance
- **Formula:** formula endings with weasel attributions and promotional words
- **TrailingParticiple:** sentence-final participles

## Install

```bash
npx skills add Vivswan/skills -g --skill natural-writing
```

## Usage

- "Humanize this blog post"
- "Remove the AI tells from this report"
- "Does this paragraph read as AI-generated?"
- "Write the announcement, and keep it natural"
- "Update the natural-writing skill from the current Wikipedia page"
