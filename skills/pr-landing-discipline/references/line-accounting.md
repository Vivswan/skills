# Line Accounting

Companion to [Line Accounting Before Landing](../SKILL.md#line-accounting-before-landing) in `SKILL.md`, which keeps the commands and the sums per kind. This page owns the target kind, the shapes each purpose expects, how a count that does not fit is answered, where the sums go, and the production specimens.

## The target and the shapes

The TARGET below is the kind the purpose acts on: source for a library change, scripts for a script rewrite, workflows for a CI change. The rows are the usual shapes, read the way a reviewer would read them, not a law. A purpose that fits none is read on its own terms.

- **Simplification, consolidation, retirement**
  - **Expected shape:** target net negative. Tests down only for the behavior removed.
  - **Asks why when:** target net zero or up.
- **Bug fix**
  - **Expected shape:** target touched at the defect site. Tests up by the regression case.
  - **Asks why when:** target grows well past the defect site, or tests +0.
- **Feature**
  - **Expected shape:** target and tests both up.
  - **Asks why when:** tests +0.
- **Behavior-preserving refactor**
  - **Expected shape:** existing tests pass unchanged (restructuring or strengthening them is fine).
  - **Asks why when:** an existing test now expects a different output: the behavior changed, so the purpose is misstated and the title's type is a visible one, not `refactor` (the `/pr-and-issue-discipline` skill's title rule).
- **Pure move**
  - **Expected shape:** rename rows, plus edits only in the paths the move changes (imports, workflow and manifest paths, comments, relative paths inside the moved file). Export census and test count equal before and after (the `/code-standards` skill's `references/structure.md`).
  - **Asks why when:** a moved file carries edits beyond its paths, an export or test disappears.
- **Docs or contract change**
  - **Expected shape:** only docs and contract files change.
  - **Asks why when:** executable code changes.

## Answering a count that does not fit

Where a row says tests +0, naming the existing test that already covers the change answers it: a fix an existing assertion now pins, a feature an existing data-driven suite already exercises. Tests +0 on a deletion with no behavior of its own needs no words when the body carries the census (grep counts of the removed thing, before and after). The `/code-standards` skill's `references/tests.md` sets the census.

A test written so the row has something to show is the defect the count exists to catch, never an answer to it.

A mismatch is a question the author answers before the landing, not a stop. Either the change is trimmed, or it is judged good as it is and the growth is explained at whatever grain makes it checkable (per function for a rewrite, per file for a sweep).

More lines for a better change is a fine answer. "Cleaner" alone is not.

Two explanations recur, and each is checked rather than taken. One is a staged cutover whose deletion lands in a named sibling PR (the pair's sums are read together). The other is a guard or rule the purpose never stated (then the title is wrong: fix it, and the row it now falls under applies).

## Where the sums go

Where the sums go depends on what they say. A count that fits its row needs no words. If carried at all, it sits in the PR body's technical-details section.

A count that went against the purpose is part-one material. The reader's assumption (a consolidation shrinks) was wrong, so the sums and the reason stand in the human part where the user sees them, under the `/pr-and-issue-discipline` skill's Readability rules, and the user is told when the change is offered. With no PR, both go in the landing report.

```markdown
## Line accounting

- **Source +41 -12, tests +30 -0.** The consolidation grew source by 29.
  - The merged entry point carries a guard the three old paths each skipped.
  - The three paths themselves go with the sibling PR #N (-88), so the pair is net -59.
```

## Specimens

Production: a release-script rewrite retiring a build-branch chain deleted 18 functions and added 18, leaving the script the same size. The review read every replacement as clean. Only the count raised the question, and the answer was that nothing had been retired.

A pass over the 68 PRs landed around it, one `pulls/<n>/files` call each, found none the same size. It found four that grew by a guard no title mentioned or a deletion staged into a sibling PR.
