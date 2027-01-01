# The Passes

One section per pass: where to look, what to do, what to leave alone, and the questions its reviewers get. The three brief skeletons at the top are filled for the document: the fix brief once per pass, the gatekeeper's brief once after each of passes 1 to 7, the reader's brief once after pass 7. The guidelines each pass applies are the `/writing-style` page's and the kind page's, named by section, never pasted.

## The fix brief

```markdown
# <Pass>: fix round

<What the owner asked, in their words where they are short.>

## Inputs

- **Each page as it is now:** <paths>. Read every page in full.
- **The owner map:** <path>, or none for working text alone.
- **Guidelines:** the `/writing-style` page and the kind page, section <name> of each that this pass draws on. Locked: <what the owner locked>.
- **Earlier decisions:** <notes file>; a decision there is not reopened.

## What this pass owns

<the pass's Look for and Do, from the section below>

## Leave alone

<what other passes own, and the locked regions>

## Check

<the pass's instruments, with real flags>

## Notes

Add a `<Pass> pass` section to <notes file>: one row per change (page, what it was, what it became).

## Reply

The table, the files you changed, the checker's last line.
```

## The reader's brief

The first role of the `/rubber-duck-review` skill's document panel: a model that did not draft the text, given the pages alone, nothing of the diff or the notes. It reads once, after pass 7 and the last prose pass, never after an intermediate pass: a page under 4 then goes back to the pass that owns the defect, and the whole is read again after.

```markdown
This is a review-only task. Do not edit, write, or modify any files. Only read and report findings.

You are reading <document> as its reader: <who reads it>. Read every page in full: <paths>. You have nothing else: no diff, no notes, no guideline pages.

Score each page 1 to 5:

| Score | Meaning                                                                                                  |
| ----- | -------------------------------------------------------------------------------------------------------- |
| 5     | the headings, bold leads, figures, and first sentences give the page on their own, and nothing stops you |
| 4     | one or two spots need slow reading; the passing score                                                    |
| 3     | understandable but dense: a wall of words, or a figure that does not help                                |
| 2     | hard to follow; the key point is buried                                                                  |
| 1     | confusing or wrong                                                                                       |

A page under 4 is `blocking`, with the spot that stopped you. `summary` carries the scores.

<the report-format block, pasted from the rubber-duck-review skill's references/reviewer-prompt.md>
```

## The gatekeeper's brief

The second role, on another model, after each of passes 1 to 7: the diff, the notes, the owner map, the `/writing-style` page's and the kind's Review Criteria for what the pass owns (named, never pasted), and the pass's questions, answered pass or fail each. A defect another pass owns is noted for that pass, never a fail of this one.

```markdown
This is a review-only task. Do not edit, write, or modify any files. Only read and report findings.

You are judging one <pass> round over <document>. The reader is <who reads it>. Read every page in full.

- **What changed:** <diff command>. The fix agent's account: the `<Pass> pass` section of <notes file>.
- **Each page now:** <paths>.
- **Owners and guidelines:** <owner map, or none>; the `/writing-style` page and the kind page, section <name> of each this pass draws on, and of their Review Criteria only those on what this pass owns. A defect another pass owns goes under `non_blocking` as "for pass <n>", never under `blocking`.
- **Locked:** <what the owner locked>, the same list the fix brief carries; an edit inside it fails whatever the pass.

Check, in this order, and answer pass or fail for each:

1. **Nothing lost, nothing added** beyond what the pass owns. For every changed paragraph, every fact, number, symbol, and qualifier of the old text is in the new text or on the page in scope the new text links to (a copy pass 1 replaced with a line and a link), and the new claims nothing the old did not. A missing answer or definition pass 1 wrote, or a wrong fact pass 7 corrected, is a row in the notes, and anything else new is a fail.
2. <the pass's own questions, from the section below>
3. **What was missed.** Read every page: a place the pass should have changed and did not. A miss that meets one of the pass's blocking items, or fails one of the criteria the brief names, fails this question; any other miss goes under `non_blocking`.

- `blocking`: a failed question, a change inside a locked region, a failed criterion of a named page on what the pass owns, <the pass's blocking items>.
- `non_blocking`: a missed change on a page that otherwise passes, a weaker choice, a typo.

`summary` carries each question's pass or fail.

<the report-format block, pasted from the rubber-duck-review skill's references/reviewer-prompt.md>

## Already decided (do not re-raise)

- <what the owner settled>
- Items recorded, not built, in <notes file> stay recorded.
- A finding must point at something concrete on these pages, not a general preference or a hypothetical.
```

## The re-check

Before a group publishes, a fresh judge gets the triage table, the findings it answers, the final diff, the owner map where one exists, the owner's locked-region list, and pass 8's remaining audit hits with their skip reasons, and reports as `blocking` only:

1. a fix that is wrong or incomplete, or that introduced an error: a fact, number, symbol, or qualifier lost or changed, a link to the wrong owner, a URL whose page title does not match the claim
2. a finding the triage marks fixed that is not fixed on the page
3. a rejection whose reason does not hold
4. an invariant broken (an edit inside a locked region, a fact lost or added beyond what the pass owns, a dropped hedge), or a guideline the fix itself broke (a hand-written links section, a list nested past one level)
5. a page scoring under 4
6. an audit hit left with no fix and no reason

Everything else goes in `non_blocking`. The re-check raises no new preference: the pass itself was already reviewed. A hold gets a fix of exactly the blocking items, and the re-check runs again on the result.

## 1. Structure

- **Look for:** an idea taught in several places; pages of one kind with different heading trees; for understanding text, a question the document is meant to answer, left unanswered; for either kind, a symbol or term used and defined nowhere; a pointer at nothing.
- **Do:** one owner page per idea (writing-style Facts: one owner per fact; understanding-text Structure), every other copy one line plus a link; for understanding text, one tree per page kind (its Structure); for either kind, the page tree drawn with the `/think-in-trees` skill and checked by its seven checks (its docs page); for understanding text, the missing answers written from the source, and the owner map written (concept, aliases, owner); for either kind, the missing definitions written from the source (understanding-text Words; writing-style Words, the one-line gloss).
- **Leave alone:** wording inside a section that stays; figures; locked regions.
- **The reviewer asks:** is each idea taught once; for understanding text, does every page of a kind follow the kind's tree; for either, does the page tree pass think-in-trees' checks; for understanding text, is every question answered; for either, is every symbol or term defined somewhere; where an owner map exists, does it name an owner for every concept a page teaches.
- **Blocking:** an idea still taught twice; for understanding text, a page off its kind's tree or a question left unanswered; for either, a symbol or term defined nowhere; a concept taught with no owner, where an owner map exists.

## 2. Skim shape

- **Look for:** a section whose point comes after the setup; a page whose story cannot be read from headings, bold leads, and first sentences alone; a paragraph carrying more than one idea; a bullet past two sentences; a list nested past one level; a page that reads well in only one view, where it is written or where it is read.
- **Do:** a one-line summary at the top; the key point first in every section and bullet; headings that tell the story in sequence; one idea per paragraph; a bullet split into a lead and children; one nesting level; the page reading well in both views, hard-wrapped prose unwrapped, a bare `<n>` backticked, a wide table narrowed (the `/writing-style` skill, Shape).
- **Leave alone:** which device carries a fact (pass 3); links (pass 4); names (pass 5).
- **The reviewer asks:** read the top layer alone: do you get the page; does any section open with setup; is any paragraph two ideas; does the page read well both in its source and rendered.
- **Blocking:** a page whose top layer does not carry its story; a section opening with setup; a nested list past one level.

## 3. Devices

- **Look for** (signals to read, never verdicts): three or more bold-lead paragraphs in a row; a paragraph dense with formulas or numbers; a worked example in prose; a flat run past six bullets; a table cell that runs to a sentence or two.
- **Do:** the device the content asks for (the `/writing-style` skill, Pick the device): a table when rows share two or more fields read down a column, with cells short enough to read down it; a list built as a tree for parallel facts; numbered steps for a procedure or a derivation; a display equation for a formula the text builds to; prose for a line of reasoning. A change only when the new device shows the content faster.
- **Leave alone:** a table or list that already reads well; the one-line summary; headings; figures; locked regions.
- **The reviewer asks:** does each device change gain: do the rows share fields, are the cells short, is the list parallel facts and not one argument chopped up; did every number and qualifier survive the move.
- **Blocking:** a device change that misleads or reads slower; a number moved to another row; a causal chain cut short in a cell.

## 4. Links

- **Look for:** a concept another page owns, named plain; a method, paper, benchmark, dataset, or system with a source and no link; a link after an earlier plain mention; a second link to one owner or source; a link in a heading, code, or alt text; a hand-written links, references, citations, navigation, or further-reading section (a generated bibliography is not one).
- **Do:** for understanding text, link the owner at the first body mention (a question's text, the one-line summary, and a table cell count; a heading does not); link the source inline, as the phrase or in brackets, at the method's first mention beside the owner link; the abstract page over the PDF; every URL opened and its title checked; one link per source per page; later mentions plain (the `/understanding-text` skill, Links). For working text, the owner page linked in the sentence that needs the fact, and every internal link resolving (the `/writing-style` skill, Facts).
- **Leave alone:** the owner page's own mention of its concept; a common word; locked regions; any section the kind page keeps as a template block.
- **The reviewer asks:** does every concept link point at the page the owner map names, or, with no map, at the page that owns the fact; does every source link open to a page whose title matches the claim (fetch it where you can, else list it under `unverified`); for understanding text, is any link late, doubled, or in a heading; is there a hand-written links section anywhere.
- **Blocking:** a wrong or dead link; a hand-written links section; a link the pass placed inside a locked region (one the locked text already carried stays).

Where an owner map exists and the pages are Markdown, run `scripts/link-audit.mts` before the fix for the candidates and after it for what remains; every remaining hit is a judged skip with its reason in the notes. Working text alone has no map, and a LaTeX or Word document has no audit, so there the pass runs by eye, with the platform's own check where it has one.

## 5. Consistency

- **Look for:** two names for one thing; a symbol used on a page before its gloss, or meaning two things; a concept named in passing that the page neither teaches, links, nor needs; a pointer that moved ("see section 3").
- **Do:** for understanding text, the owner map's name across the document; for working text, one term per thing, kept for the page (the `/writing-style` skill, Words); a gloss at the first use of each symbol on each page, moved or repeated from where the document defines it (a symbol or term defined nowhere is pass 1's hole); a stray mention cut, linked, or moved to its owner; pointers repaired (the `/understanding-text` skill, Words; the `/writing-style` skill, Words).
- **Leave alone:** a stray mention inside a locked region; figures.
- **The reviewer asks:** is one name used per thing, across the document for understanding text and per page for working text; is every symbol glossed before use; does any stray mention remain.
- **Blocking:** a symbol used two ways; a rename that changed a meaning; content moved with a fact lost.

## 6. Figures

- **Look for:** a mechanism, a shape, a comparison of sizes, order over time, a layout, a formula to label, a worked example, a decision, each still in words alone; a figure that repeats its neighbour; a figure away from its text.
- **Do:** one small figure per concept that reads faster drawn, right after the text that introduces it, on the owner page; the platform's format for a drawn figure; every number in the text with the same qualifier; examples labelled illustrative; one-sentence alt text (the `/understanding-text` skill, Figures; for working text, the `/writing-style` skill's diagram guidelines: captured output, a flow the renderer draws). An existing figure away from its concept moves to it, one that repeats a neighbour goes, and one that does not read (overlap, clipping, text too small) is redrawn under its file name, each a row in the notes. Text stays untouched in this pass, so publishing adds, moves, or removes image blocks and changes no words.
- **Leave alone:** every word; a figure that reads well, as drawn; locked regions, where no figure goes.
- **The reviewer asks:** is each figure correct, showing what the text says and no more; readable at its published size, with direct labels and no overlap; placed right after the text that introduces it; earned, faster than the words and no copy of a neighbour.
- **Blocking:** a figure whose number disagrees with the text; a figure the pass placed inside a locked region (one the locked text already carried stays); a figure that misleads.

## 7. Correctness

- **Look for:** every number, formula, unit, citation; text, table, figure, and alt text side by side; a verdict and the answer it should follow from; every path and symbol a page names.
- **Do:** recompute the arithmetic; check each formula's symbols, signs, factors, and dimensions; check each number tied to a source against the source, and mark what cannot be checked; keep every hedge; make the verdict follow from its own answer; the dead-path check on the paths a Markdown page names, a LaTeX or Word document's by eye (the `/understanding-text` skill, Correctness; the `/writing-style` skill, Facts; the `/working-text` skill, Dead paths). A correction that changes a number a figure carries redraws that figure, and the notes say so.
- **Leave alone:** shape, devices, links, names: a wrong fact is corrected in place with the smallest edit.
- **The reviewer asks:** is every claim, number, formula, derivation, unit, and citation right; do text, table, figure, and alt text agree; does the verdict follow; is every hedge the source needs present.
- **Blocking:** a factual error; a number that disagrees between text and figure; a dropped hedge; a verdict that does not follow.

## 8. Audits

- **Look for:** what the eye missed, by instrument: the two-views render, the dead-path check, and the link audit, where the pages are Markdown and, for the audit, an owner map exists; the tree checks on the page kinds; any check the document's publisher needs (a nesting check where it flattens lists), when its tooling has one.
- **Do:** run each instrument over every page; fix what holds; record each judged skip with its reason.
- **Leave alone:** nothing new: an audit finds, it does not restyle.
- **The reviewer asks:** no gatekeeper round; the re-check reads the audit's fixes, its remaining hits, and the skips.
- **Blocking:** a hit left with no fix and no reason.

## The last pass: prose tells

When the user invokes the `/natural-writing` skill, it runs over the prose that remains after pass 7 and before the audits, so the audits and the re-check read the final text. `/unslop`, where installed, runs on the same terms: the user's invoke, the same place. Neither changes a fact, a device, a link, or a figure.
