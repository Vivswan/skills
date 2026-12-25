---
name: working-text
description: "Use when writing or reviewing working text: a repository page, a code comment, a description or help text, a PR, an issue, a CI comment, a wiki page, or a diagram that a colleague will scan to get work done, or when a change moves code across the layers an architecture page declares. Not for a paper, an essay, or any text read start to finish."
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Working Text

This skill governs working text: anything a colleague reads to get work done in a repository, on GitHub, in CI output, in a wiki (Notion, Confluence), or in a diagram.

A README, a comment, a description or help text, a PR or issue, a review reply, a commit body, an agent brief, a Mermaid chart. It does not govern a paper, an essay, or a book, which a reader studies rather than scans.

> Text the reader scans and gets. Every fact is shown by the device that shows it fastest, and a paragraph carries only what no device shows. Every path, symbol, and check it names is real. A probe makes the three mechanical readings exact.

Working text is scanned to act on, not read to learn. This skill owns how it reads, its shape and its facts, wherever it appears. What each artifact must contain stays with its own skill: a PR body or issue with the `/pr-and-issue-discipline` skill, AGENTS.md with the `/code-standards` skill.

Where `/unslop` is installed, it runs last over the prose that remains.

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

A reader opened that page and called it a wall of text. The probe agrees and says where. Three of its nineteen findings, each one line, wrapped here to fit:

```text
$ bun docs-probe.mts --shape-only docs/merge-gate.md
docs-probe: 19 finding(s)
  docs/merge-gate.md:10: paragraph of 73 words; the cap is 70. Split it, or turn its facts into
    bullets, a table, or numbered steps
  docs/merge-gate.md:28: list item of 173 words; the cap is 70. Split it, or turn its facts into
    bullets, a table, or numbered steps
  docs/merge-gate.md:99: list item of 218 words; the cap is 70. Split it, or turn its facts into
    bullets, a table, or numbered steps
```

## Pick the device from the content

There is no mandated carrier. Ask what the reader must see, then use the device that shows it in one glance.

These are devices that carried real pages well, with the content each fits. A page that needs a different one uses it. Each line names what the reader must see, a device that showed it, and why it won.

- **Values and states:**
  - **Which value wins, and where inheritance stops:** an ASCII tree with the winner on each leaf. A table cannot show the branch.
  - **Two states side by side:** a status matrix, resolved by one prose line saying what left means and what right means. The matrix holds the states, the sentence holds the reading.
  - **A break between versions:** a table with an old form, a new form, and a column for what the old form does now. The last column is the observable symptom, not the rule.
- **What runs and how code is arranged:**
  - **What a command does:** its real captured output, then the fewest words. The output is the fact, and prose about it is a copy.
  - **How code is arranged:** a mermaid diagram whose boxes name real files and exports, closed by a link to the test that demonstrates it. A box a checker can verify does not rot.
- **Order and change:**
  - **A sequence:** an arrow flow, or numbered steps with one fenced block per step that runs something. The order is the content.
  - **How a change reads:** a before block and an after block. The comparison is the visualization.
- **Symptoms and plain facts:**
  - **What to do about a symptom:** three lines, what you see, what it means, what to do. A symptom needs the quoted error and a causal chain, which a table cell truncates.
  - **Plain facts:** bullets, each opened by a bold lead-in that names the fact. The reader scans the lead-ins and stops where it matters.

A change of device must show the content faster than the device it replaces, or the device stays. A table earns its place only when the items share two or more fields a reader compares down a column. A one-line-per-item list turned into a name-and-description table gained nothing and goes back.

Monotony is a wall of its own: table after table, or bullet after bullet, down a page reads like a spreadsheet. Treat it as a signal to regroup or merge the content, with any device change still subject to the gain test above. Bullets that stay the fastest carrier for every section stay.

Four rules hold across every device:

- **Every device is a choice.** A table, a bullet list, a link, or a diagram appears because it shows this content faster than prose would.
  - It never appears because the previous section had one.
  - The test is the skim (the two layers, below).
- **One carrier per point.** A diagram followed by a paragraph re-explaining it means the diagram failed, so fix the diagram or drop the paragraph.
  - Never carry the same content as a table and again as prose or a diagram.
  - A diagram's accessible text alternative (alt text, or a one-sentence equivalent for screen readers) is not a second carrier.
- **A bullet is for a list.** Bullets carry items that are a list or a checklist.
  - A line of reasoning stays prose.
  - Turning every sentence into a bullet hides which ones are the same kind of thing.
- **Break a convention when the content reads better without it.**
  - Troubleshooting pages that dropped their tables for the three-line triple read better than the tables did.
  - Say why in the review, not in the page.

## Write for the reader who skims

Every reader of these pages skims, then reads one section closely. Both readers are served by the same rules, and the page holds enough detail to be useful without becoming exhaustive.

**Two layers.** The top layer (headings, figures, diagrams, captured blocks, the shape of tables, first sentences, emphasized text) carries the whole sense of the page on its own. The detail layer (paragraph bodies, table cells) is what a reader opens for more. Every device choice above serves the top layer.

### Shape

- **Open with one orienting sentence** saying what the page is and what it is not, then whatever the reader needs first. Never background.
- **The most important point opens each section.** A reader who stops after the first sentence leaves with the right fact.
- **Headings tell the story on their own** ("What gates what", "When the version changes"), never the reader's level or situation ("Simple version", "If you are new here").
  - Read in sequence, the headings are the page's outline.
  - They appear only on a page above about 500 words.
- **One idea per paragraph,** 1 to 3 sentences, under 70 words.
- **Short sentences,** one idea each, about 20 words.
- **The page is read in two views and judged in both:** raw, in an editor or a diff, and rendered, on GitHub.
  - Raw loses a wide table or a long fence line to sideways scrolling, and a list nested past one level to indentation.
  - Rendered hides a comment, shows a list inside a fence as code rather than a list, and drops a bare tag-shaped placeholder such as `<n>` (backticks keep it).
  - A flow on a page is a diagram the renderer shows, Mermaid included. A flow in a PR body follows the `/pr-and-issue-discipline` skill's rule.
- **Lists nest one level.** A parent with children is structure, and a second level of nesting is content asking for another device: a table, a tree, a subsection, whichever shows it.
  - A flat run past about six bullets is a wall: group it under parents or sub-headings, judged by the reader at that size.
  - A bullet past two sentences splits into a lead and at least two children; a child stays whole when the split would need a third level.
  - A short one-line reference list under its own heading may stay flat.
  - A parent and its children that a pass flattened into a run go back to the split. The fix is never more flattening.
- **A fence holds machine text:** a command, its output, code, a diagram's source, a template meant to be copied, never prose that would wrap.
  - A command fence is wrapped to fit 100 columns, so it needs no sideways scroll.
  - Prose inside a fence (a prompt template, a quoted message) is never hard-wrapped.
- **The page reads from beginning to end.**
  - Sections follow the order a reader meets the subject.
  - A fact is introduced before it is used.

### Words

- **Voice:**
  - **Plain, direct, active.** "The build writes the lockfile" rather than "the lockfile is written by the build".
  - **Example first, then the rule.** The block or the row shows it, and the sentence after says what it means.
  - **Show the artifact.** Log lines, error text, and tree output are quoted verbatim, never paraphrased.
  - **Programmer register:** precise nouns, the repository's own names, no marketing. `/unslop`, where installed, removes the AI tells that survive.
- **Names:**
  - **One term per thing,** kept for the whole page.
  - **A name the reader has not met, on a page or in a thread, gets a one-line gloss** where it first appears, in plain words before the mechanism name ("the check that gates every merge" comes before its job name, `merge-gate`).
  - **A mechanism is named by what it does.** The literal noun (the retry loop, the lockfile, the merge check), never a metaphor coined for it (a door, a shore, a lane, a pass note).
  - **A word the reader rejected is swept from every page** in the same round, not only from the page where it was met.

### Facts

- **One owner per fact.** A fact lives on one page.
  - Other pages link to it in the sentence that needs it (`the [retry page](retries.md#the-limit) owns this limit`) and never restate it.
  - A separate links or navigation section exists only when the page is an index.
- **A configuration file is the document of what it configures.** A lint config or a workflow file is read for its keys and values, so a change to it with no page edit is the normal case.
  - A page restating the file is the duplicate.
  - A page carries what the file cannot say: why a value is set, and what follows from it.
- **A fact also lives where it is enforced** (a check, a config file, a skill), and a page that restates it is the duplicate. The `/think-long-term` skill asks the same question of code.
- **A script is called, never quoted.** The page runs it with real flags and points at `--help` for the flags and exit codes. A pasted help text or a hand-run copy of its job goes stale the first time the script changes.
- **Every internal link works.**
  - The target exists and the anchor names a heading on it.
  - The probe checks the targets, and the anchors are read.
- **Mark what kind of fact it is.** A confirmed fact stands bare.
  - An assumption, a claim supplied by someone else, a risk, a recommendation, or anything not independently verified is labeled as such where it appears.
  - Two such labels: "a guess, to save a round trip" and "reported by the user, not reproduced".
- **Cut only what the reader does not need.** Implementation detail, repetition, and filler go, while definitions, reasoning, limitations, and next steps stay.
  - A cut is a content change the PR names.
  - A restructure (below) moves every fact and cuts none.

### Placement by reader

Which page a fact goes to follows from who reads that page:

- **README:** read by anyone meeting the project. Carries the ideal picture of the project, what it is meant to do, usually a diagram or a tree.
- **A decisions page:** read by the next agent, nobody else. Carries the decisions behind the code, never what the code itself shows.
- **AGENTS.md:** read by an agent working in the repository. Carries the working rules an agent needs there, which the `/code-standards` skill owns.
- **The lead's plan file:** read by the lead of a multi-agent session. Carries the lead's own working state, read and written by the lead alone.

### Prose inside artifacts

Description or help text a human reads inside a code artifact is working text like any other, under the paragraph, device, and heading rules above. The artifacts:

- a GitHub action or workflow `description`
- a package manifest's description
- CLI help text
- issue and PR templates

A skill's frontmatter description is excluded: it is a trigger, owned by the `/craft-skills-and-memories` skill.

The artifact-specific facts:

- **An action description** is a literal block (`|`).
- **Input and output descriptions** are one sentence each.
- **CLI help text is read by a programmer:** technical, short, direct. A flag whose name says it all gets no description.
- **Never `${{` inside an action or workflow description.** GitHub evaluates it when the file loads, and a stray `${{` fails the action as soon as it loads.

## The probe

The probe reports the three readings a reviewer otherwise takes by eye. [`scripts/docs-probe.mts`](scripts/docs-probe.mts) ships with this skill and reads a page's prose units, the paragraphs and list items, and its lists.

Front matter, headings, fences, tables, comments, and generated regions are not prose. The probe reports:

- a unit over the cap (`--max-words`, default 70), with the line it starts on
- a list nested past one level, with the line its first item starts on
- a repository path the prose names that does not exist: a backticked `<dir>/<file>.<ext>`, `./<file>`, `../<file>`, or `<dir>/`, or a relative link target

Replace the angle-bracket placeholders with the repository's own paths. Run the probe from the repository root: `--root` defaults to the current directory.

```bash
bun "<skill-dir>/scripts/docs-probe.mts" README.md docs/*.md
bun "<skill-dir>/scripts/docs-probe.mts" --shape-only <skill pages>
bun "<skill-dir>/scripts/docs-probe.mts" --base <template-dir> docs/*.md
```

- **The plain run** exits 0 with `docs-probe: 4 page(s) clean (cap 70 words)`.
- **`--shape-only`:** a recipe page names files of the repository it describes.
- **`--base <template-dir>`:** pages that name files a template or generator writes into other repositories.

`bun "<skill-dir>/scripts/docs-probe.mts" --help` lists every flag and exit code.

The path check leaves alone, on purpose: placeholders (`<skill-dir>/x`), globs, `owner/repo` slugs, absolute paths, and bare file names (`package.json`). It also leaves alone a path whose first segment exists nowhere between the page and the root, nor under a `--base` (a page describing another layout).

A slash path resolves against the root, the page's directory, every directory between, and each `--base`. A `./` or `../` path and a relative link resolve from the page's directory alone. So a skill's reference page may name a script under its own `scripts/` folder, and a page describing a template may name a file by the path it will have in the repositories generated from it.

The cap becomes a gate, not a taste, when the repository's check command enforces it: through a published package (the same cap ships as a Vale rule under `vale/`, for repositories that already run Vale) or through the repository's own probe. A skill's script stays an instrument, called at its installed path, never copied into a repository.

## Restructuring an existing page

Reshaping prose moves facts. The change must move all of them and only them.

1. Census before: the headings and anchors as the page renders them (`grep -n '^#' <page>` approximates, less any heading inside a fence), and the probe's finding count.
2. **Reshape.**
   - Every fact of the old paragraph lands somewhere on the new page.
   - A fact the old page did not state does not appear.
3. Census after: every heading and anchor from before still present (another page may link to one), a sub-heading added only for a group the PR body names, and the probe clean.
4. **Review the pair** with the `/rubber-duck-review` skill where installed, with this standing question.
   - List every fact of the old page absent from the new, and every fact of the new page absent from the old.
   - Both lists empty is the pass.

The PR body shows one paragraph before and after, as the specimen above does, and carries both censuses.

## The architecture page

The page kind with the most to rot has its own recipe in [`references/architecture-page.md`](references/architecture-page.md). The recipe is one layering declaration, a lint that fails in both directions, a module map rendered from the declaration, and a page test. The page test checks that every file a diagram box names exists, and that every symbol listed after it is one the file exports.

## Review Criteria

- **Devices:**
  - Prose that describes what a device would show in one glance: a command without its output, a rule the reader must reconstruct from a paragraph, a break whose observable symptom is not stated.
  - A device change with no gain (a one-line list turned into a name-and-description table).
  - Device monotony where regrouping or merging the content would have read faster (table after table, bullet after bullet).
  - Content carried twice (a paragraph re-explaining a diagram, a bullet restating an arrow, but not a diagram's alt text or one-sentence screen-reader equivalent).
  - Bullets carrying a line of reasoning that should be prose.
  - Wall-of-text prose anywhere a human skims: docs, reports, PR text (the `/pr-and-issue-discipline` skill owns the PR body's content).
- **Shape:**
  - A paragraph or list item over 70 words (run `docs-probe.mts` rather than counting by eye), or a paragraph over three sentences.
  - A heading naming the reader's level or situation instead of the content.
  - Headings that do not outline the page when read in sequence, or headings on a page under about 500 words.
  - A section whose key point sits after the setup.
  - A list nested past one level (the probe reports it), a flat run past about six bullets left ungrouped (a short one-line reference list under its own heading excepted), or a bullet past two sentences left whole where a split needs no third level.
  - A page that reads well in only one view: a table row that scrolls sideways in the raw file, a bare `<n>` that GitHub ate as HTML.
  - A page whose top layer (headings, figures, diagrams, captured blocks, the shape of tables, first sentences, emphasized text) does not carry the story on its own.
- **Words:** a mechanism named by a coined metaphor instead of what it does, a term used before its one-line gloss, or a word the reader rejected left standing on another page.
- **Facts:**
  - A fact restated on a second page where a link to its owner would do, or a page restating a configuration file's keys and values rather than why a value is set or what follows from it.
  - A fact on a page its reader does not open: code-visible detail on a decisions page, a README that is not the project's ideal picture.
  - An assumption, a supplied claim, a risk, a recommendation, or an unverified reading presented as a confirmed fact.
  - A shortened page that dropped a definition, a reason, a limitation, or a next step the reader needed.
  - A page that quotes a script's `--help` output, or hand-copies the script's job, instead of calling the script and pointing at `--help`.
- **Links, paths, and reshaping:**
  - An internal link whose target or anchor does not resolve.
  - A links or navigation section on a page that is not an index.
  - A path, link, symbol, or check the page names that does not exist (the probe for paths and links, [`scripts/architecture/check-page.mts`](scripts/architecture/check-page.mts) for diagram boxes).
  - A reshaped page that lost a fact, added one, or dropped a heading anchor another page links to.
- **Prose inside artifacts:**
  - Prose inside a code artifact, per this skill's "Prose inside artifacts" subsection, that breaks the page rules.
  - An action description that is not a literal block, or that gives an input or output more than one sentence.
  - `${{` inside an action or workflow description.
  - A CLI flag given a description its name already carries.
- **Architecture pages:**
  - An architecture page whose module map shows an edge the code does not draw.
  - A box naming a symbol its file does not export, or a concept diagram with no `Demonstrated by:` line.
