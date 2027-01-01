---
name: writing-style
description: "Use when writing or reviewing any text a reader will read, whatever its kind and wherever it is published, in Markdown, LaTeX, Word, or plain text: the device each fact takes, the shape of the page, its words, and its facts. The kind pages own what differs by reader and open with this one: working-text for text a colleague scans to get work done, understanding-text for text a reader studies to understand or decide."
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Writing Style

This skill governs how any text reads, wherever it lives and whoever reads it: a page, a comment, a PR, a report, a proposal, a brief, in Markdown, LaTeX, Word, or plain text. It owns the device each fact takes, the shape of the page, the words, and the facts. What differs by reader stays with the kind page, read beside this one: the `/working-text` skill for text a colleague scans to get work done, the `/understanding-text` skill for text a reader studies to understand or decide.

> Text the reader gets. Every fact is shown by the device that shows it fastest, a paragraph carries only what no device shows, and every name, link, and claim is one the reader can use.

These are guidelines, not rules, and so are the kind pages' and the `/writing-loop` skill's. Readability beats any of them: the reader's gain decides each case, a departure that reads better stands, and the review says why. The `/natural-writing` skill is the exception for its tells: an AI tell is always cut.

Revising an existing page or a set of pages in passes is the `/writing-loop` skill's, with this page and the kind page open beside it. Where `/unslop` is installed and the user invokes it, it runs last over the prose that remains.

## The specimen

One paragraph of a CI guide, an example from one repository's page on its check that gates every merge, `merge-gate`, 73 words carrying three rules and two exceptions:

```markdown
The judgment, whole: every needed result must be `success`, or `skipped` for a job named in
`allowed-skips`. Anything else (`failure`, `cancelled`, a skip the list does not name) fails the
gate, and the step summary lists every job with its result. The default workflow names `checks`
alone, so a scheduled run passes on `ci` and an all-skipped run cannot pass; the release workflow
names nothing, since none of its gating jobs may skip.
```

The same facts, shown:

```markdown
The judgment, whole:

| Needed result                                                        | Gate                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------- |
| `success`                                                            | passes                                                  |
| `skipped`, for a job named in `allowed-skips`                        | passes                                                  |
| anything else: `failure`, `cancelled`, a skip the list does not name | fails; the step summary lists every job with its result |

- **Default workflow:** `allowed-skips` names `checks` alone, so a scheduled run passes on `ci`
  and an all-skipped run cannot pass.
- **Release workflow:** names nothing, since none of its gating jobs may skip.
```

A reader opened that page and called it a wall of text. The paragraph above was one of nineteen like it, two of them list items of 173 and 218 words.

## Pick the device from the content

There is no mandated carrier and no catalog of them. Ask what the reader must see, then use the device that shows it in one glance: prose, a list, steps, a table, a tree, a flow, a figure, an equation, a verbatim block, whichever this content asks for, case by case.

A change of device must show the content faster than the device it replaces, or the device stays. A table earns its place only when the items share two or more fields a reader compares down a column. A one-line-per-item list turned into a name-and-description table gained nothing and goes back.

Monotony is a wall of its own: table after table, or bullet after bullet, down a page reads like a spreadsheet. Treat it as a signal to regroup or merge the content, with any device change still subject to the gain test above. Bullets that stay the fastest carrier for every section stay.

Four guidelines hold across every device:

- **Every device is a choice.** A table, a bullet list, a link, or a diagram appears because it shows this content faster than prose would.
  - It never appears because the previous section had one.
  - The test is the skim (the two layers, below).
- **One carrier per point.** A diagram followed by a paragraph re-explaining it means the diagram failed, so fix the diagram or drop the paragraph.
  - Never carry the same content as a table and again as prose or a diagram.
  - A diagram's accessible text alternative (alt text, or a one-sentence equivalent for screen readers) is not a second carrier.
- **A list is a tree.** Bullets carry items that are a list or a checklist, and the `/think-in-trees` skill places each one, so its parent, its siblings, and its sub-points come from the tree, item by item.
  - A line of reasoning stays prose.
  - Turning every sentence into a bullet hides which ones are the same kind of thing.
- **Break a convention when the content reads better without it.**
  - Troubleshooting pages that dropped their tables for three lines per symptom (what you see, what it means, what to do) read better than the tables did.
  - Say why in the review, not in the page.

## Write for the reader who skims

Every reader of these pages skims, then reads one section closely. Both readers are served by the same guidelines, and the page holds enough detail to be useful without becoming exhaustive.

**Two layers.** The top layer (headings, figures, diagrams, captured blocks, the shape of tables, first sentences, emphasized text) carries the whole sense of the page on its own. The detail layer (paragraph bodies, table cells) is what a reader opens for more. Every device choice above serves the top layer.

### Shape

#### The page

- **Open with one orienting sentence** saying what the page is and what it is not, then whatever the reader needs first. Never background.
- **The most important point opens each section.** A reader who stops after the first sentence leaves with the right fact.
- **Headings tell the story on their own** ("What gates what", "When the version changes"), never the reader's level or situation ("Simple version", "If you are new here").
  - Read in sequence, the headings are the page's outline.
  - They appear only on a page above about 500 words.
- **The page reads from beginning to end.**
  - Sections follow the order a reader meets the subject.
  - A fact is introduced before it is used.

#### The paragraph

- **One idea per paragraph,** 1 to 3 sentences. No word count judges it: a long paragraph with one idea reads, and a short one with three does not.
- **Short sentences,** one idea each, about 20 words.
- **Every line stands alone.** A row, a bullet, or a cell makes sense on its own, with no "see below" and nothing named by its number alone.

#### The block

- **The text is read in two views and judged in both:** where it is written (the source, in an editor or a diff) and where it is read (the rendered page, the PDF, the print). The platform table below names the pair for each platform.
  - The source loses a wide table or a long verbatim line to sideways scrolling, and a list nested past one level to indentation.
  - Prose is never hard-wrapped: a paragraph is one line of the source, so a diff marks only the paragraph that changed, where a rewrap would touch every line after the edit, and a narrow editor wraps it itself.
  - The rendered view shows a list inside a verbatim block as code rather than a list, and, where it parses raw HTML, hides a comment and drops a bare tag-shaped placeholder such as `<n>` (backticks keep it).
  - A flow on a page is a diagram the renderer shows, Mermaid included. A flow in a PR body follows the `/pr-and-issue-discipline` skill's guideline.
  - **Both views in one command,** for a Markdown page: [`scripts/two-views.mts`](scripts/two-views.mts) writes the page as a browser shows it, Mermaid drawn and math typeset, and as a terminal shows it, and names what the rendering changed: a bare `<n>` read as a tag, a diagram or a formula that does not render, a list inside a fence. Read both files, or `--show` the terminal view. `bun "<skill-dir>/scripts/two-views.mts" --help` lists the flags and exit codes.

    ```bash
    bun "<skill-dir>/scripts/two-views.mts" --out /tmp/views docs/page.md
    ```

- **Lists nest one level.** A parent with children is structure, and a second level of nesting is content asking for another device: a table, a tree, a subsection, whichever shows it.
  - A flat run past about six bullets is a wall: group it under parents or sub-headings, judged by the reader at that size.
  - A bullet past two sentences splits into a lead and at least two children; a child stays whole when the split would need a third level.
  - A short one-line reference list under its own heading may stay flat.
  - A parent and its children that a pass flattened into a run go back to the split. The fix is never more flattening.
- **A verbatim block holds machine text:** a command, its output, code, a diagram's source, a template meant to be copied, never prose that would wrap.
  - A command block is wrapped to fit 100 columns, so it needs no sideways scroll.
  - Prose inside a verbatim block (a prompt template, a quoted message) is never hard-wrapped.

### Words

- **Voice:**
  - **Plain, direct, active.** "The build writes the lockfile" rather than "the lockfile is written by the build".
  - **Literal.** The thing is named as it is, with no analogy and no metaphor standing in for it.
  - **Example first, then the guideline.** The block or the row shows it, and the sentence after says what it means.
  - **Show the artifact.** Log lines, error text, and tree output are quoted verbatim, never paraphrased.
  - **The reader's register:** precise nouns, the subject's own names, no marketing. `/unslop`, where installed and invoked, removes the AI tells that survive.
  - **A hedge is a qualifier the fact needs,** and it stays: "about", "at most", "in that setup". A softener of the writer's own claim is not one, and it goes: "perhaps", "it seems", "arguably".
- **Names:**
  - **One term per thing,** kept for the whole page.
  - **A name the reader has not met, on a page or in a thread, gets a one-line gloss** where it first appears, in plain words before the mechanism name ("the check that gates every merge" comes before its job name, `merge-gate`).
  - **A mechanism is named by what it does.** The literal noun (the retry loop, the lockfile, the merge check), never a metaphor coined for it (a door, a shore, a lane, a pass note).
  - **A word the reader rejected is swept from every page** in the same round, not only from the page where it was met.

### Facts

- **One owner per fact.** A fact lives on one page.
  - Other pages link to it in the sentence that needs it (`the [retry page](retries.md#the-limit) owns this limit`) and never restate it.
  - Never a hand-written links, references, citations, navigation, or further-reading section: a link lives in the sentence that needs it, on an index page too. A bibliography the platform generates from the citations in the sentences is their index, not such a section.
- **Every number carries its source or its calculation,** in the sentence or the cell that states it.
- **Every cross-reference resolves.**
  - The target exists and the anchor names something on it: a heading, a figure's label, a bookmark, a custom anchor.
  - The `/working-text` skill's dead-path check reads the targets of a Markdown page in a repository; the anchors, and every target in a LaTeX or Word document, are read by eye or by the platform's own check (a LaTeX build's warnings).
- **Mark what kind of fact it is.** A confirmed fact stands bare.
  - An assumption, a claim supplied by someone else, a risk, a recommendation, or anything not independently verified is labeled as such where it appears.
  - Two such labels: "a guess, to save a round trip" and "reported by the user, not reproduced".
- **Cut only what the reader does not need.** Implementation detail, repetition, and filler go, while definitions, reasoning, limitations, and next steps stay.
  - A cut is a content change the PR names.
  - A restructure (the `/writing-loop` skill's one-page case) moves every fact and cuts none.

## Each platform's instrument

A guideline names a role, and each platform has its own instrument for it. Use the native instrument, never an imitation: an aligned-text table typed into a Markdown page, a heading made of bold text in Word, a list drawn with hyphens where the platform has lists.

| Role              | Markdown                | LaTeX                     | Word                        | Plain text       |
| ----------------- | ----------------------- | ------------------------- | --------------------------- | ---------------- |
| a heading         | `#` to `###`            | `\section`                | a heading style             | a short line     |
| a list or steps   | `-`, `1.`               | `itemize`, `enumerate`    | a list style                | `-`, `1.`        |
| a table           | a pipe table            | `tabular`                 | a table                     | aligned text     |
| a tree            | a text tree in a fence  | a text tree in `verbatim` | a monospace paragraph       | an indented tree |
| a flow            | Mermaid or ASCII arrows | `tikz`, or a figure       | a picture with alt text     | ASCII arrows     |
| a figure          | an image with alt text  | `figure` with `\caption`  | a picture with alt text     | words            |
| an equation       | `$...$`, `$$...$$`      | `equation`                | the equation editor         | one line of text |
| a verbatim block  | a fence                 | `verbatim`, `lstlisting`  | a style in a monospace font | indented lines   |
| emphasis          | `**bold**`              | `\textbf`                 | bold                        | the first words  |
| a cross-reference | a link with an anchor   | `\autoref`, `\ref`        | a cross-reference field     | `section <name>` |
| a citation        | an inline link          | `\cite` and a `.bib` file | a citation field            | the URL inline   |
| the two views     | source and rendered     | source and PDF            | the page and its print      | one view         |

What each platform costs, beyond the table:

- **Markdown:** a renderer that parses raw HTML eats a bare `<n>` (the two views, above). A pipe table is GitHub's table extension and `$` math its own rendering, neither CommonMark, so another renderer may print them as typed. A flow in a PR body is the `/pr-and-issue-discipline` skill's call.
- **Notion:** its editor is its own blocks, not Markdown: `$$...$$` is inline math and `/math` a block equation. Its Markdown import takes standard Markdown, and anchor links and extensions may not import cleanly, so a page written for Notion is written in its blocks.
- **LaTeX:** a float drifts from the text that introduces it, so the text names the figure by `\ref` and the placement keeps it close. `verbatim` never wraps, so a long line runs off the page, where `lstlisting` with `breaklines` does. The bibliography is printed from the `.bib` file by `\printbibliography` or `\bibliography`, never typed.
- **Word:** the outline, the navigation pane, and the table of contents read heading styles, not bold text. A typed "see page 4" is a cross-reference field that went stale by hand. Every picture carries alt text. Track changes records edits as they are made, and Compare is the diff of two versions.
- **Google Docs:** a cross-reference is a link to a heading or a bookmark, and where available a caption gets a cross-reference that refreshes. Code goes in its code block where the edition has one. The citation tool inserts its bibliography once, so a changed source list means deleting it and inserting it again. Suggesting records edits as they are made, and Compare documents is the diff of two versions.
- **Plain text:** one view, so the shape is the markup: a tree by indentation, a flow by arrows, emphasis by putting the words first, a table only while its columns fit 80 columns. A chat or an email that renders formatting is not plain text, so it takes the instruments it renders.

## Review Criteria

- **The bar:** a departure from a guideline is a finding only when it costs the reader, and the finding names the cost. A bare "the guideline says" is no finding.
- **Devices:**
  - Prose that describes what a device would show in one glance: a command without its output, a rule the reader must reconstruct from a paragraph, a break whose observable symptom is not stated.
  - A device change with no gain (a one-line list turned into a name-and-description table).
  - Device monotony where regrouping or merging the content would have read faster (table after table, bullet after bullet).
  - Content carried twice (a paragraph re-explaining a diagram, a bullet restating an arrow, but not a diagram's alt text or one-sentence screen-reader equivalent).
  - Bullets carrying a line of reasoning that should be prose, or a list with no tree behind it: a child under the wrong parent, two siblings that say one thing.
  - An imitation of a native instrument: an aligned-text table typed where the platform has tables, a heading made of bold text.
  - Wall-of-text prose anywhere a human skims: docs, reports, PR text (the `/pr-and-issue-discipline` skill owns the PR body's content).
- **Shape:**
  - A paragraph or list item carrying more than one idea, or a paragraph over three sentences.
  - A heading naming the reader's level or situation instead of the content.
  - Headings that do not outline the page when read in sequence, or headings on a page under about 500 words.
  - A section whose key point sits after the setup.
  - A row, a bullet, or a cell that does not stand alone: a "see below", an item named by its number.
  - A list nested past one level, a flat run past about six bullets left ungrouped (a short one-line reference list under its own heading excepted), or a bullet past two sentences left whole where a split needs no third level.
  - A page that reads well in only one view: a table row that scrolls sideways in the source, hard-wrapped prose, a bare `<n>` that the renderer ate as HTML.
  - A page whose top layer (headings, figures, diagrams, captured blocks, the shape of tables, first sentences, emphasized text) does not carry the story on its own.
- **Words:** a mechanism named by a coined metaphor instead of what it does, an analogy standing in for the thing, a term used before its one-line gloss, a word the reader rejected left standing on another page, or a softener of the writer's own claim where the fact needs no qualifier.
- **Facts:**
  - A fact restated on a second page where a link to its owner would do.
  - A number with no source and no calculation beside it.
  - An assumption, a supplied claim, a risk, a recommendation, or an unverified reading presented as a confirmed fact.
  - A shortened page that dropped a definition, a reason, a limitation, or a next step the reader needed.
- **Links:**
  - A cross-reference whose target or anchor does not resolve.
  - A hand-written links, references, citations, navigation, or further-reading section on any page, an index included. A generated bibliography is not one.
