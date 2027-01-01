---
name: working-text
description: "Use when writing or reviewing working text: a repository page, a wiki page, a code comment, a description or help text, a PR, an issue, a CI comment, or a diagram that a colleague will scan to get work done, or when a change moves code across the layers an architecture page declares. Not for text a reader studies to understand or decide, which the understanding-text skill owns."
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Working Text

This skill governs working text: anything a colleague reads to get work done, wherever it lives. A README, a wiki page, a comment, a description or help text, a PR or issue, a review reply, a commit body, a CI comment, a task brief, a diagram. It does not govern text a reader studies to understand or decide (a study page, a proposal, a report), which the `/understanding-text` skill owns.

> Text the reader scans and gets. Every fact sits on the page its reader opens, and every path, symbol, and check it names is real.

Working text is scanned to act on, not read to learn. How it reads, the device, the shape, the words, and the facts, is the `/writing-style` skill's, read first and not restated here. Like that page, this one is guidelines, not rules: the reader's gain decides each case.

This page owns what is working text's alone: the artifact as its own document, the page a fact goes to, prose inside code artifacts, the dead-path check, the README, and the architecture page.

What each artifact must contain stays with its own skill: a PR body or issue with the `/pr-and-issue-discipline` skill, AGENTS.md with the `/code-standards` skill. Revising an existing page or a set of pages in passes is the `/writing-loop` skill's, with this page open beside it for its guidelines.

## The artifact is the document

- **A configuration file is the document of what it configures.** A lint config or a workflow file is read for its keys and values, so a change to it with no page edit is the normal case.
  - A page restating the file is the duplicate.
  - A page carries what the file cannot say: why a value is set, and what follows from it.
- **A fact also lives where it is enforced** (a check, a config file, a skill), and a page that restates it is the duplicate. The `/think-long-term` skill asks the same question of code.
- **A script is called, never quoted.** The page runs it with real flags and points at `--help` for the flags and exit codes. A pasted help text or a hand-run copy of its job goes stale the first time the script changes.

## Placement by reader

Which page a fact goes to follows from who reads that page:

- **README:** read by anyone meeting the project, and by its owner checking it. Carries the essential information, what the project is, what it does, how to run it, usually with a diagram or a tree, and nothing that makes it a doc: [`references/readme.md`](references/readme.md) is its recipe.
- **A decisions page:** read by whoever changes the code next, nobody else. Carries the decisions behind the code, never what the code itself shows.
- **A contributor guide:** read by whoever works in the repository, as CONTRIBUTING.md or AGENTS.md. Carries the working rules they need there, with AGENTS.md the `/code-standards` skill's.
- **A personal plan file:** read and written by its one owner alone. Carries that owner's own working state, nothing another reader needs.

## Prose inside artifacts

Description or help text a human reads inside a code artifact is working text like any other, under the `/writing-style` skill's paragraph, device, and heading guidelines. The artifacts:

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

## Dead paths

Shape is judged by a reader, page by page. A path that does not exist is wrong on every page, so a script reads the paths. [`scripts/dead-paths.mts`](scripts/dead-paths.mts) ships with this skill and reports, each with its line:

- a repository path the page names that does not exist: a backticked `<dir>/<file>.<ext>`, `./<file>`, `../<file>`, or `<dir>/`, or a relative link target
- a path or link target that climbs out of the repository (`../` past the root)

Fences, comments, and generated regions name nothing; a heading or a table cell does. Replace the angle-bracket placeholders with the repository's own paths, and run it from the repository root: `--root` defaults to the current directory.

```bash
bun "<skill-dir>/scripts/dead-paths.mts" README.md docs/*.md
bun "<skill-dir>/scripts/dead-paths.mts" --base <template-dir> docs/*.md
```

- **The plain run** exits 0 with `ok: 4 pages clean`.
- **`--base <template-dir>`:** pages that name files a template or generator writes into other repositories.

`bun "<skill-dir>/scripts/dead-paths.mts" --help` lists every flag and exit code.

It leaves alone, on purpose: placeholders (`<skill-dir>/x`), globs, `owner/repo` slugs, absolute paths, and bare file names (`package.json`). It also leaves alone a path whose first segment exists nowhere between the page and the root, nor under a `--base` (a page describing another layout).

A slash path resolves against the root, the page's directory, every directory between, and each `--base`. A `./` or `../` path and a relative link resolve from the page's directory alone. So a skill's reference page may name a script under its own `scripts/` folder, and a page describing a template may name a file by the path it will have in the repositories generated from it.

A repository's check command runs it over the pages that name the repository's own files. A page that describes another repository's layout stays out of that set. The script is an instrument, called at its installed path, never copied into a repository.

## The README

A README is not a doc: the essential information, on a page that feels like a README. What it carries, what it leaves out, its length, its devices, and the check that keeps it true to the code are in [`references/readme.md`](references/readme.md).

## The architecture page

The page kind with the most to rot has its own recipe in [`references/architecture-page.md`](references/architecture-page.md). The recipe is one layering declaration, a lint that fails in both directions, a module map rendered from the declaration, and a page test. The page test checks that every file a diagram box names exists, and that every symbol listed after it is one the file exports.

## Review Criteria

- **Facts:**
  - A page restating a configuration file's keys and values rather than why a value is set or what follows from it.
  - A fact on a page its reader does not open: code-visible detail on a decisions page, a working rule on the README.
  - A page that quotes a script's `--help` output, or hand-copies the script's job, instead of calling the script and pointing at `--help`.
- **Paths:** a path, link, symbol, or check the page names that does not exist ([`scripts/dead-paths.mts`](scripts/dead-paths.mts) for paths and links, [`scripts/architecture/check-page.mts`](scripts/architecture/check-page.mts) for diagram boxes).
- **Prose inside artifacts:**
  - Prose inside a code artifact, per this skill's "Prose inside artifacts" section, that breaks the `/writing-style` skill's page guidelines.
  - An action description that is not a literal block, or that gives an input or output more than one sentence.
  - `${{` inside an action or workflow description.
  - A CLI flag given a description its name already carries.
- **README** ([`references/readme.md`](references/readme.md), What a review checks):
  - A README that reads as a doc: paragraphs restating `--help`, flags, or file fields, prose where the section had something to draw, or a page well past about 80 lines with no reason for it.
  - A layout section, a roadmap or design notes, contribution text, a docs folder for a simple project, an index-only README, an inlined schema, or a section the project's kind does not need.
  - Commands shown as a table, connected files shown as a list, a table with no lead or with headers that do not say what the columns mean, or a figure's file away from its page.
  - A command line that does not run as written, a feature the project no longer has, a version or license string behind its source, a hard count already stale, or a placeholder not named as one.
  - A README that does not look like its kind, or that reads as "planned" rather than at v1.
- **Architecture pages:**
  - An architecture page whose module map shows an edge the code does not draw.
  - A box naming a symbol its file does not export, or a concept diagram with no `Demonstrated by:` line.
