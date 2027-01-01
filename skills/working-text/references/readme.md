# The README

A README is not a doc: the essential information about a project, on a page that feels like a README. The `/writing-style` skill applies to it in full, and this page adds only what is README-specific, as guidelines, not rules.

## The shape

```text
README                 not a doc: the essential information, on a page that feels like a README
|-- the reader         an engineer or a researcher meeting the project, and its owner checking it
|-- what it carries    what it is and does, install and one example, in and out, status, as at v1
|-- what it leaves out layout, roadmap, flags and fields, contribution text
|-- length             a repository README about 50 to 80 lines; a package README one screen
|-- devices            a diagram or table where there is one; commands as one tree; a flow for files
|-- facts              every command line real today; a version string tracks its source
|-- its siblings       placed by tree first, reorganized when they grew
`-- check              read against the code at every change that touches it; its gates in CI
```

## The reader

An engineer or a researcher meeting the project for the first time, and its owner checking it later. No beginner framing, and no agent's record: the page is written for the human who opens it.

## What it carries, and what it leaves out

- **It carries** what the project is, what it does, how to install and run it with one example, what goes in and what comes out, and where its results or status live. It is written as if the project were at v1: no "planned", no roadmap.
- **It looks like its kind:** a benchmark README feels like a benchmark, a dataset card like a card, a tool's page like a tool's page.
- **It leaves out:**
  - a layout section: the folder tree explains itself, or the folders are wrong
  - a roadmap or design notes, and an index-only README, a page that is a list of links
  - flags and fields, which `--help` and docstrings own, and a schema, which is one file the README links
  - contribution text, which CONTRIBUTING.md owns
  - a docs site or folder for a simple project
  - anything another page owns, which a link in the sentence reaches
- **Length:** a repository README about 50 to 80 lines. A package README is one screen: the flow, then one line per step.
- **A placeholder** for what is coming (results, a table still being measured) is named as one, never left as an empty heading.

## Devices

A diagram or a table where the section has one, then little prose; a section with nothing to draw stays a short paragraph. The commands are one tree under the entry command, never a table. Illustrative, with the flags each command takes left to its `--help`:

```text
bench
|-- run <suite>
|-- score <run-dir>
`-- report
```

- **Files or steps that connect get a flow,** not a file list: Mermaid where the renderer draws it, ASCII arrows where it does not (the `/writing-style` skill's platform table).
- **A table gets a one-line lead and headers that say what the columns mean:** a reader who asks what "to" and "from" mean has been failed by the header.
- **A figure's file sits beside the page that uses it,** never in a folder the page does not share.

## Facts

- **Every command line is real today.** A feature that stopped working leaves the page the same day.
- **A version or license string tracks its source.** A license string left at the old version after a bump has blocked a merge.
- **No hard count a later change breaks.** Name the things, or let the list be the count.
- **The source owns the fact.** A README that restates its source, a skill page or a script's `--help`, drifts from it; a link reaches it instead.

## Its siblings

The pages beside the README are placed by tree first, with the `/think-in-trees` skill, and reorganized when they grew, never appended to.

## The check

The README is read against the code at every change that touches what it names: a renamed command, a dropped flag, a moved folder, a new step in the flow. The review of such a change reads the README with it.

Its gates run in CI, never from an agent's memory: the dead-path check, and whatever else the repository wires for its pages, a typography check or a link check. A README edit runs the checks that reach it, not the whole suite.

## What a review checks

- A README that reads as a doc: paragraphs restating `--help`, flags, or file fields, prose where the section had something to draw, or a page well past about 80 lines with no reason for it.
- A layout section, a roadmap or design notes, contribution text, a docs folder for a simple project, an index-only README, an inlined schema, or a section the project's kind does not need.
- Commands shown as a table, connected files shown as a list, a table with no lead or with headers that do not say what the columns mean, or a figure's file away from its page.
- A command line that does not run as written, a feature the project no longer has, a version or license string behind its source, a hard count already stale, or a placeholder not named as one.
- A README that does not look like its kind, or that reads as "planned" rather than at v1.
