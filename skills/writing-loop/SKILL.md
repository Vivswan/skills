---
name: writing-loop
description: "Use when text that already exists is revised in passes before it ships: one page or a whole set, a restructure, a polish, a sweep, or a publish gate, always with the writing-style page and the text's kind page (working-text, understanding-text) open beside it, never on its own."
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Writing Loop

Eight passes over text that already exists. Each pass reads every page in full and changes only what it owns. A gatekeeper judges each of passes 1 to 7, a reader scores the finished text once, and a fresh re-check reads the final content, the audits included, before anything publishes.

This skill owns the process. The guidelines a pass applies are the `/writing-style` skill's and the kind's: the `/working-text` skill for text a reader scans to act, the `/understanding-text` skill for text a reader studies. The loop never runs with neither kind page open.

Like those pages, this one is guidelines, not rules: the reader's gain decides each case, and a gatekeeper that fails a pass names the cost.

> Read everything, change one thing per pass, lose no fact, add none, and let a reader who did not draft it judge.

## The specimen

A large question bank went through a draft round, then polish, consistency, figures, correctness, and only then shape and links. The last two touched every page again: a second full read of the whole bank, and figures placed on text that then moved under them.

The order below puts every pass that moves words before the figure pass, so a figure anchors to settled text. Pass 7 corrects a fact in place and redraws the figure that carried it, and the last prose pass changes no fact. What the passes found there, once run in that order:

| Pass                | Found                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------- |
| devices             | on most pages, a paragraph that read faster as a table, a list, or steps              |
| links               | on nearly every page, an owner or source link to add, or to move to the first mention |
| the second reviewer | wrong owner links, a changed meaning, a citation to the wrong paper                   |
| the re-check        | one pattern that held several topics: a link placed after an earlier plain mention    |

The re-check's pattern became the link audit below.

## Never alone

| Open beside the loop  | When                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `/writing-style`      | every run, for how the text reads                                                                                 |
| `/working-text`       | the parts a reader scans to act                                                                                   |
| `/understanding-text` | the parts a reader studies                                                                                        |
| both                  | a document with both kinds, each part under its own                                                               |
| `/natural-writing`    | the last prose pass, after pass 7 and before the audits, on the user's invoke; `/unslop` the same where installed |

Step 1 of every run names the kind and opens its page beside the `/writing-style` page. A pass with no guideline page has nothing to apply.

## The passes

```mermaid
graph LR
  s1[1 structure] --> s2[2 skim shape] --> s3[3 devices] --> s4[4 links] --> s5[5 consistency] --> s6[6 figures] --> s7[7 correctness] --> s8[8 audits]
```

| #   | Pass        | Owns                                                                              | Guidelines from                                                   |
| --- | ----------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1   | structure   | one owner page per idea, one tree per page kind, every hole filled                | writing-style Facts; understanding-text Structure; think-in-trees |
| 2   | skim shape  | the point first, headings that tell the story, one idea per paragraph, both views | writing-style Shape                                               |
| 3   | devices     | prose that reads faster as a table, a list, steps, or an equation                 | writing-style, Pick the device                                    |
| 4   | links       | the owner at the first body mention, the source inline, no links section          | writing-style Facts; understanding-text Links                     |
| 5   | consistency | one name per thing, every symbol glossed, every stray mention settled             | writing-style Words; understanding-text Words                     |
| 6   | figures     | a figure per concept that reads faster drawn, right after its text                | understanding-text Figures; writing-style's diagram guidelines    |
| 7   | correctness | numbers, formulas, sources, hedges, a verdict from its own answer; paths real     | understanding-text Correctness; writing-style Facts               |
| 8   | audits      | what the eye missed                                                               |                                                                   |

The instruments, each called once per moment:

- **Pass 1:** the `/think-in-trees` skill draws the page tree and runs its checks; for understanding text, the owner map is written here.
- **Pass 4 and pass 8:** [`scripts/link-audit.mts`](scripts/link-audit.mts), below, where an owner map exists and the pages are Markdown.
- **Pass 6:** the `/dataviz` skill where installed, for a chart.
- **Pass 2 and pass 8:** the `/writing-style` skill's `scripts/two-views.mts` over every Markdown page, for what the rendering changed.
- **Pass 7 and pass 8:** the `/working-text` skill's `scripts/dead-paths.mts` over the Markdown pages that name the repository's own files.

[`references/passes.md`](references/passes.md) carries each pass in full: where to look, what to do, what to leave alone, the brief to fill, and the questions its reviewers get.

## How a pass runs

```mermaid
graph LR
  brief --> fix --> checks --> gatekeeper --> triage --> next[next pass]
```

Passes 1 to 7, each in turn:

1. **Brief.** The pass's section of [`references/passes.md`](references/passes.md), filled for this document: scope, inputs, locked regions, the notes file.
2. **Fix.** Read every page in full. Change only what the pass owns, under the invariants below.
3. **Checks.** The pass's instruments, with real flags. Look at every figure you changed, rendered.
4. **Gatekeeper.** The second role of the `/rubber-duck-review` skill's document panel (its step 2b): the diff, the notes, the owner map, the locked-region list, the `/writing-style` page's and the kind's Review Criteria for what the pass owns, and the pass's questions, pass or fail each; a defect another pass owns is noted for that pass, never a fail of this one. One JSON verdict, and an "already decided" list so a settled point is not raised again.
5. **Triage.** Every finding, blocking and non-blocking, is checked against the page first. Then it is fixed with the smallest edit, rejected with a one-line reason, or recorded. One table in the notes: finding, reviewer, verdict, how or why.

```mermaid
graph LR
  prose[last prose pass] --> reader --> audits --> recheck[re-check] --> publish --> live[live check]
```

After pass 7:

6. **The last prose pass,** when the user invokes `/natural-writing`, or `/unslop` where installed.
7. **Reader.** The first role of the panel, on another model: the pages alone, each scored from 1 to 5 with 4 passing. A page under 4 goes back to the pass that owns the defect, and the whole is read again after.
8. **Audits,** pass 8: the instruments over every page, each hit fixed or skipped with a reason in the notes.
9. **Re-check.** A fresh judge reads the triage, the final diff, pass 8's fixes and its remaining audit hits with their skip reasons, the owner map where one exists, and the locked-region list, and blocks only on: a wrong or incomplete fix, a finding marked fixed that is not, a rejection whose reason does not hold, an invariant broken, an audit hit with no fix and no reason, a page under 4. Nothing publishes under a blocking entry.
10. **Publish,** then a live check that the published text matches the source.

Outside a run, a small change to a finished document (one link, one qualifier) skips the panel and never the re-check. Inside a run, each of passes 1 to 7 has its gatekeeper.

## Invariants of every pass

- **No fact lost, no fact added,** beyond what the pass owns: pass 1 writes a missing answer or definition, pass 7 corrects a wrong fact, and each such change is a row in the notes. A device change moves words and never rewrites a claim.
- **Every hedge kept:** "about", "in that setup", "at the margin".
- **Locked regions untouched.** The kind page says what is locked; the brief names it for this document.
- **Plain ASCII punctuation.**
- **Sources only.** An edit goes to the source the publisher reads, never to the live copy by hand.

## Cadence

- **A set of many pages** (a bank, a docs site): the gatekeeper after each of passes 1 to 7, per group of pages; the reader once per group after pass 7; the re-check after the audits, before each group publishes.
- **One document:** the gatekeeper after each of passes 1 to 7; the reader once, after pass 7 and the last prose pass; then the audits and the re-check on the exact content that publishes.

The gatekeeper judges each pass's diff, so it runs after each of passes 1 to 7 whatever the size; on one document each round is small. The reader's score is the bar the finished text meets, so it is taken when the text is finished. Pass 8 has no gatekeeper: the re-check reads its fixes with the rest.

## The one-page case

Reshaping one existing page is the loop in small. The change must move every fact and only them.

1. **Census before:** the headings and anchors as the page renders them (`grep -n '^#' <page>` approximates, less any heading inside a fence).
2. **Reshape.** Every fact of the old paragraph lands somewhere on the new page, and no fact the old page did not state appears, beyond the answer or definition pass 1 writes and the correction pass 7 makes, each a row in the notes.
3. **Census after:** every heading and anchor from before still present (another page may link to one), except a heading the guidelines forbid (a hand-written links or references section), which goes with its links moved into the sentences that need them and every inbound link to it repointed; a sub-heading is added only for a group the PR body names, and each retired heading is named there too.
4. **Review the pair** with the `/rubber-duck-review` skill, with the standing question: list every fact of the old page absent from the new, and every fact of the new page absent from the old. Both lists empty, less the answer or definition pass 1 wrote and the fact pass 7 corrected, is the pass.

The PR body shows one paragraph before and after and carries both censuses.

## The link audit

[`scripts/link-audit.mts`](scripts/link-audit.mts) ships with this skill. It reads the pages and the owner map (the table the `/understanding-text` skill's Structure section shows) and prints each hit with its line:

| Hit         | What it is                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| `missing`   | a concept another page owns, named in the body, with no body link to its owner on the page                             |
| `late`      | the owner linked after an earlier mention; a source linked in a later block than the concept's first naming            |
| `duplicate` | a second body link to the same owner or the same URL on one page                                                       |
| `heading`   | a link inside a heading                                                                                                |
| `section`   | a heading, numbered or not, that names a links, references, citations, sources, navigation, or further-reading section |
| `citation`  | an author-year citation whose own text carries no link                                                                 |

```bash
bun "<skill-dir>/scripts/link-audit.mts" --owners docs/owners.md docs
```

A directory names every page under it, hidden entries and `node_modules` excepted; `--help` lists every flag and exit code. The audit reads Markdown pages alone, so a LaTeX or Word document's links pass runs by eye, with the platform's own check where it has one (a LaTeX build's undefined-reference warnings). Working text alone has no owner map, and then the links pass runs by eye.

A hit is a place to look, never a verdict. A term met in another sense (a unit, a product name, a symbol inside math) is a skipped hit, said so in the notes, and so is a generated bibliography's heading under `section`.

Every term of the map is a trigger, except one under three characters that is not an all-caps acronym (`d` is a letter before it is a dimension) and a cell of dashes, which names none; a concept left with no term is said on stderr. A generic alias that is also plain English does not belong in the map; a source labelled by author and year alone names no term and is read by eye. The map itself is never audited.

## Review Criteria

- A pass run with no guideline page named, the `/writing-style` page and the kind page, or that changed what another pass owns.
- A fact lost or added by a pass, beyond the answer or definition pass 1 writes and the correction pass 7 makes, a hedge dropped, or a locked region edited.
- A device change that reads slower than the prose it replaced (the `/writing-style` page's gain test).
- A reshaped page that dropped a heading anchor another page links to.
- A triage entry marked fixed that is not fixed on the page, or a rejection whose reason does not hold.
- A publish with no re-check of the exact final content, or under a blocking entry.
- A figure placed before passes 1 to 5 finished, or left as drawn after pass 7 changed a number it carries.
- A finding raised as a general preference with nothing concrete on the page.
