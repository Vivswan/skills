---
name: pr-and-issue-discipline
description: Use when opening a pull request, writing or changing its body or title, or writing an issue.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# PR and Issue Discipline

> Show the change, do not describe it: a fenced block is the text form of a picture, so the reader skims it and gets the change, flow first, then the capture, each where it moved. The fewest words after, under a hard size budget, in the shape that fits the change. Anything written for a tool or another agent sits in one collapsed section at the bottom.

These rules apply to any session that opens or updates a PR or writes an issue. "The author" below is whoever prepared the change, human or agent, alone or in a multi-agent session.

What happens after the PR exists (draft flips, review rounds, the merge) is the `/pr-landing-discipline` skill's moment. Someone else's thread (an issue reply, a review of their PR) is the `/reply-and-review-discipline` skill's.

## When to Apply

- Opening a pull request, or writing or changing its body or title
- Writing a bug report or issue
- Re-reading the body before the PR is offered to its reader

Open every PR as a DRAFT. From there the `/pr-landing-discipline` skill owns it: the draft flips, the babysit loop, who merges, and the gates before landing.

## Someone Else's Repository Starts With a Hardened Fork

A fork made for one PR starts with settings that serve a project, not a PR: Actions that one click enables for the fork's own pushes, under the upstream's workflow triggers, a wiki, projects, discussions, issues split from upstream's, Dependabot alerts for a copy you do not maintain. The PR's checks run in the upstream, under its rules.

One command forks with the default branch only, switches each off, and reads each back. On a fork that exists it switches off what is still on, and `--all` does that for every fork of the account:

```bash
bun "<skill-dir>/scripts/fork-upstream.mts" octo-org/widgets
```

```text
fork: example-user/widgets exists, a fork of octo-org/widgets
  actions: already off
  issues: already off
  wiki: switched off, read back off
  projects: switched off, read back off
  discussions: already off
  dependabot alerts: already off
  dependabot security updates: already off
  pages: none
ok: example-user/widgets hardened
```

- **`--clone <dir>`** makes the upstream gh's default repository in the clone, so `gh pr create` there targets it.
- **Pages** is reported and left alone, since a site on a fork was a choice. Once it is all that stays on, the closing block ends on the command that turns it off, and the exit is 1 until it is.
- **Dependabot alerts off** takes the dependency graph with it. A fork for a PR needs neither.
- **Apps installed on all repositories** of the account reach every new fork at once (a deploy or a dependency bot). gh's own token cannot list them, so check the account's installations page once, and narrow each to selected repositories.
- **Exit 3** when a write did not take on read-back, or a setting could not be read. Nothing is reported hardened on a write's own success line.

`bun "<skill-dir>/scripts/fork-upstream.mts" --help` lists the flags and exit codes.

From the clone, push the branch and open the PR against the upstream, with the body under the maintainers' convention the template check below selects. A workaround you add to your own repository meanwhile names the item as `owner/repo#12`, the form the `/upstream-sweep` skill's comment scan reads.

## PR Bodies: Show the Change, Shaped to It

Show the change rather than describe it. A PR body is text, so its picture is a fenced block: the flow and the real capture, each where the change moved it, and a diagram, table, or the contract's own shape where nothing runs. The reader skims the blocks and gets the change without reading a paragraph.

Shape the body to the change. Never force every PR through one template.

**Two parts.** Part one is for a human skimming: the change shown (the opening block, in one of the shapes below or in the form the template check below selects), then the fewest words. Part two, at the BOTTOM, is a single collapsible section, collapsed by default, for anything written for another agent or tool rather than the human reader:

```markdown
<details>
<summary>Technical details</summary>

...

</details>
```

- **Into part two,** by default:
  - reviewer guidance for bot reviewers such as Copilot
  - mechanism detail beyond `## How`
  - the recorded-not-built and accepted-deviation lists
  - gate detail beyond the `## Proof` totals
  - file-by-file notes
  - line counts that fit the stated purpose
- **The test is the reader, not the item type.**
  - Part one holds whatever the human needs to know or decide about this change.
  - Part two holds everything else.
  - The six kinds listed under part two are the default sorting, decided case by case.
  - A review finding that changed what the change does, or left something undone, is part one even though it came from a round.
- **Nothing in part one depends on part two.** A PR whose detail fits in part one has no part two.
- **The summary line is a heading.** The Readability rules below govern it: "Technical details" names content.

**Size budget.** Part one has a hard cap, counted before publishing.

The bullet counts are defaults: a change whose mechanism needs eight bullets gets eight. Part two has no length cap, only the format rules below.

An agent that believes this change cannot fit the cap asks the user before publishing over it, with the count and the lines it would keep. The user decides, never the agent alone.

| Region                                | Budget                                                 |
| ------------------------------------- | ------------------------------------------------------ |
| Part one prose, outside fenced blocks | 150 words, hard cap (about 200 for the measured shape) |
| Flow blocks, where the flow moved     | fenced, so outside the prose count                     |
| `## How`                              | 3 to 6 bullets by default, or one small table          |
| `## Proof`                            | 2 to 4 bullets by default, latest totals only          |
| `## Reasoning` (measured shape)       | 3 to 4 bullets, one sentence each, bold lead-in        |
| `## Results` (measured shape)         | one before/after metrics table and a one-line footer   |
| `Technical details`                   | no length cap, one fact per line, one sentence each    |

- **Flow blocks:** one ASCII text block per state inside `## Before` and `## After`, or one block with both lines under a single opening section, ahead of the capture.
- **`## How` bullets:** one sentence each, about 15 words.
- **`## Results` footer:** the judge, the runs, the aggregation.

When the diff adds, moves, touches, reuses, or depends on a library-shaped category (parsers, fetchers, retry loops, and the rest of the list the `/code-standards` skill's `references/design.md` owns), the body carries one more bullet: `**Library:** <package>, covers <what>` or `**Library:** searched <where>; none fits because <reason>`. Where it sits:

- **In a shape:** `## How`, or in the measured shape the last of `## Reasoning`'s 3 to 4.
- **Under a template or someone else's convention:** the section that carries the mechanism.
- **In a body with no sections:** beside the mechanism.

The landing gate refuses the PR without it (the `/pr-landing-discipline` skill).

**Readability is an accessibility requirement.** Readers include people who take in pictures faster than prose, and a wall of prose costs them the PR. The standard is the one the `/working-text` skill states for any page: a mix of devices the reader can skim, with the detail in short paragraphs where they choose to read.

These rules bind PR bodies and the `/reply-and-review-discipline` skill's replies alike (it points here rather than restating them):

- **Paragraphs, bullets, tables, and fenced blocks mix.** Which device carries which content is the `/working-text` skill's rule set, applied to the PR body unchanged:
  - pick the device from the content
  - a bullet is for a list
  - no gainless change
  - monotony as a signal to regroup
  - one carrier per point
- **The page shape is that skill's too.** These are the `/working-text` skill's shape rules, applied to the PR body unchanged:
  - paragraph and sentence length
  - a bold lead-in opening each bullet
  - no nesting past one level
  - headings that name the content rather than the reader's level
- **The heading count is this skill's.** How many headings a body carries is fixed by the shapes below unless the repository's own convention says otherwise.
- **No semicolon chains.** A semicolon joining clauses means two sentences were forced into one, so split them.
- **The blocks carry the change, the words only what no block can.**
  - The defaults above are what most changes need.
  - Go past them when this change needs it, never because a round added something.
- **`/unslop` runs last**, where installed, over the prose that remains: the AI tells go before the body is offered.

**Template check, once per target repository, at plan time.** Before the first PR or issue in a repository, while still planning, resolve the choice once and reuse it for every PR and issue the session opens there. The decision:

| Templates found | The user's own repository         | Someone else's repository   |
| --------------- | --------------------------------- | --------------------------- |
| none            | the shapes, no question           | the maintainers' convention |
| any             | one question: templates or shapes | its templates, no question  |

1. Look for templates in the target repository, case-insensitively and at any extension (`.md`, `.txt`, none): these names at the repository root, in `.github/`, and in `docs/`, plus the two template directories.

   ```text
   pull_request_template*  PULL_REQUEST_TEMPLATE*  issue_template*  ISSUE_TEMPLATE*
   .github/PULL_REQUEST_TEMPLATE/  .github/ISSUE_TEMPLATE/
   ```

2. **None found in someone else's repository:** read a few recent PRs and issues and match their headings and tone.
   - Never this skill's shapes there.
   - With no history to read, ask the user once what the maintainers expect.
3. **Any found in the user's own repository:** ask once, in these words, "Use this repository's templates, or this skill's shapes?"
   - Name the repository and list the templates by filename.
   - A user who installed this skill often prefers its shapes, so ask rather than assume.
4. **Carry the choice for every PR and issue in that repository.**
   - Another target repository gets its own check.
   - Templates, chosen or someone else's: the one whose purpose matches each artifact, without asking again.
5. A template set with a gap (issue templates but no PR template, say): the none-found cell fills it.

Whichever is chosen, the repository's `CONTRIBUTING` guidance still applies: honor its rules on title conventions, required sections, and linked issues inside the body you write.

**A repository's convention decides headings and tone, never how the body reads.** A template, a "prose over templates" rule, a "maintainer voice" note: each sets the sections, their required fields, and the formality. The reader has not changed, so the Readability rules above still hold inside any of them.

How much block and how much prose is a judgment per body, and a wall of text is never the answer.

### The shapes

Each shape is a file under `references/`, and each file is a PR template above a horizontal rule: the headings, the shape's rules as HTML comments that vanish when the body renders, placeholders. Under the rule, the filled specimen. Pick by what the change is:

- **Something that runs, and what it prints or the path it takes moved:** [`references/shape-before-after.md`](references/shape-before-after.md).
- **Something that runs, and neither moved (a pure refactor):** the same file, opening with one `## What this changes` section.
- **Something new, added beside what exists:** [`references/shape-additive.md`](references/shape-additive.md).
- **Something read rather than run, whose effect is measured by an evaluation:** [`references/shape-measured.md`](references/shape-measured.md).
- **A contract or a document, where nothing runs and nothing is measured:** [`references/shape-contract.md`](references/shape-contract.md).

When a change both runs and is measured, the measured shape wins: a run shows a string, the evaluation shows the behavior. Something new that also extends an existing flow is additive. Before-after is for a change to what already existed.

Each item names a situation, not a kind of file. When two still fit, ask the user, naming both. With no user to ask, pick by judgment and say which when the PR is offered.

A repository that wants GitHub to offer the shapes copies each file's part above the horizontal rule into `.github/PULL_REQUEST_TEMPLATE/`. Below the rule sits the filled specimen, which no new PR should carry. The template check above then finds them, and `gh pr create --template <file>` picks one.

For every form:

- **The opening blocks:**
  - **Blocks show, prose tells.** The opening blocks are the flow as it ran and a real capture, complete enough to stand alone, each only when the change moved it.
  - **A capture is an actual command with its actual output,** or for a config the lines as `sed -n` prints them.
  - **A page change is shown, never dumped,** since a fence holds machine text (the `/working-text` skill): pick what shows this change at a glance and reads clean. The specimens closing [`references/shape-before-after.md`](references/shape-before-after.md) are four PRs that did.
  - **Never manufacture output,** or add a block only to satisfy a format.
  - **Where nothing runs,** the block is a diagram, a table, or the contract shape itself.
  - **The measured shape's `## Problem` is the one prose opening.**
- **The flow and the capture, in each state:**
  - **Flow first, then the capture, inside each state.** Under `## Before` and `## After` the flow block precedes the capture block, no prose between them.
  - **Under one opening section** (`## What this adds`, `## What this specifies`) a `before:` and an `after:` line share one block, ahead of the capture or contract block.
  - **Each block is there only when the change moved it:** a flow change with an unchanged capture shows the flow alone, a changed capture with no flow change shows the capture alone.
  - **Never a block or a sentence saying nothing changed,** and no `## Pipeline` section of its own.
  - **The flow is plain ASCII in a text block, never mermaid:** arrows between steps, a branch on its own indented line (a flow on a page is the `/working-text` skill's rule). GitHub renders Mermaid poorly in PR descriptions, and ASCII reads the same raw and rendered.
  - **The After flow is the flow as the code runs it now,** held to the same truth as the After capture.
- **`## How` and `## Reasoning`:**
  - **`## How` is 3 to 6 bullets by default,** more when the mechanism has more moving parts.
  - **One small table may replace them** where it explains the mechanism faster, never a second copy of the flow.
  - **Each bullet is one sentence** of about 15 words with a bold lead-in.
  - **`## Reasoning` follows the same bullet rules** at 3 to 4.
  - **Never a `## How` paragraph per review round.**
- **`## Proof`:**
  - **2 to 4 bullets by default,** naming focused behavioral tests or stable checks, with the latest totals where numbers exist.
  - **Never one line per review round** ("round 3: 20 passed", "round 4: 83 passed"): a new run overwrites the old number.
  - **Do not turn it into transient CI, approval, or review status.**
- **Wording, and what belongs in each part:**
  - **Write programmer to programmer:** what changed, how the flow changed, in the reader's technical vocabulary, under the Readability rules above.
  - **The diff carries the detail.** Part one never narrates the implementation process, reduction history, transient status, future work, or the entire diff.
  - **Part one carries line counts only when they contradict the stated purpose,** and then the `/pr-landing-discipline` skill's line accounting says when and the reason comes with them.
  - **Reviewer guidance goes in part two or nowhere.** Review round counts go nowhere.
  - **A scope caveat follows the reader test:** part one when the reader must act on it or would be misled without it, part two otherwise.

**Technical details is a fact list with no length cap.** Written for a bot reviewer or the next agent, read by a human who opened it on purpose. As long as the facts require, and shaped so every line can be skipped on its own:

- **One fact per line, one sentence per line.** A line that needs a second sentence is two facts.
- **Guard and refusal lists use one pattern:** ``**Refused: `--flag`.** one-clause reason``.
- **Files take one line,** grouped with braces: `scripts/{sweep.mts,probe.mts}`, `tests/skills/orchestrator-mode/sweep.test.ts`.
- **No round numbers, no process narrative.**
  - "Copilot round four" and "codex round two" name the session, not the change.
  - The fact stays, and the round it came from goes.
- **Nothing part one already says.** A details section that restates `## How` doubled the body for no reader.

**Redact captured output before publishing, and publish no PII anywhere**: nothing published tells a reader who the author is, how they work, or how their machine is set up. [`references/redaction.md`](references/redaction.md) owns the definition: what to strip, what counts as PII, the substitutes, how to redact, and what stays.

**The title's type names the behavior change, never the diff's shape.** If anything observable changed for a user or an integrator, the type is a visible one (`fix`, `feat`, `perf`, `revert`), even when the work began as a refactor or is mostly a move. `refactor` means every existing expectation still holds (tests may be restructured, never re-expected) and nothing observable moved.

Changelog tools such as release-please list those types and hide `refactor`, so in such a repository a fix labelled refactor vanishes from the release notes.

**Release-please reads the body.** In a repository released by release-please, Conventional Commit footers (`BREAKING CHANGE`, `Release-As`) travel in the PR body as a commit-override block, the last element inside the Technical details section. Release-please parses that block in place of the squash message.

- **The marker words appear nowhere else in the body.**
- **One `BREAKING CHANGE` note per commit:** several breaks share one multi-line footer, one per line, or take one nested-commit block each.
- **A bad block is repaired by editing the merged body.**
- **The rest is on its page:** the block's shape, why each rule exists, and the repair, in [`references/release-please.md`](references/release-please.md).

**Hand the body to `gh` on stdin, never through a guessable file.** A body drafted at `/tmp/<repo>-pr-body.md` was the specimen: two sessions on one machine picked the same name, and the second overwrote the first's. `gh pr create` and `gh pr edit` take `-` as the body file and read stdin, so a quoted heredoc carries the body with nothing to race over or clean up:

```bash
gh pr create --draft --title "<type(scope): subject>" --body-file - <<'EOF'
## What this changes
...
EOF
```

When the sandbox refuses the heredoc (an agent worktree can reject one whose text contains git commands, and captured output often does), stage the body in a directory `mktemp` minted, at the literal path it printed, one plain command per step. The same sandboxes refuse a `trap` or a variable chained into the publish command, so the removal is its own last command, run whatever `gh` returned:

1. **Mint the directory.** It prints a path such as `/tmp/pr-body-Kq3mZp`, so copy the printed path by hand.

   ```bash
   mktemp -d /tmp/pr-body-XXXXXX
   ```

2. Write the body to `/tmp/pr-body-Kq3mZp/body.md` with the harness's file-writing tool.
3. Publish, one command:

   ```bash
   gh pr create --draft --title "<type(scope): subject>" --body-file /tmp/pr-body-Kq3mZp/body.md
   ```

4. Remove the directory, its own command, whatever `gh` returned:

   ```bash
   rm -rf /tmp/pr-body-Kq3mZp
   ```

## Re-read Before the Human Reads

The body is written when the PR opens and read when the PR is offered. The diff moves in between. Two gates keep it readable: one after every review round, one before the offer.

**After every review round: edit in place, never append.** The specimen was a body that grew to 1,800 words because each of twelve rounds added its own `## How` paragraph and its own `## Proof` line. The rule:

1. A fix to something the body already states edits that `## How` (or `## Reasoning`) or `## Proof` bullet in place. It does not add a second bullet about the same thing.
2. A fact new to the change (a mechanism or proof the body never stated) gets one new line, in the region the reader test sends it to.
3. A count (tests, gates, lines) is overwritten with the latest total. The old number goes.
4. Nothing in the body says which round produced it.
5. Run the size check below before updating the PR body. Over the cap, re-cut first.

**Before the offer** (the flip to ready, the "ready to merge" report), re-read the body against the final diff as a reader who did not watch the session. How hard to look depends on how far the PR moved: a one-commit PR gets a glance at the Proof numbers, a PR that went through eight review rounds gets every claim re-checked. Run the size check first, then the drift list:

```bash
bun "<skill-dir>/scripts/body-size.mts" --file /tmp/pr-body-Kq3mZp/body.md
bun "<skill-dir>/scripts/body-size.mts" --pr "$n"
```

The script counts part one: the prose above the `<details>` tag, outside fenced blocks and HTML comments. A word is a token between spaces or tabs with a letter or digit, so `##`, `-`, and `|` are not words. Over the cap, or with a body it cannot read, it exits nonzero, so a gate chained on it stops, and a failed read never counts as zero.

A fence opens on a line that starts with three or more backticks or tildes, and closes on a line of at least as many of the same character alone. A comment hides the fence markers and tags inside it.

- **The candidate body,** every round and before the first publish:
  - With no flag the script reads stdin, so the quoted heredoc that feeds `gh` feeds it the same way.
  - The first form reads the body the `mktemp` flow staged.
- **The published body,** for the final pre-offer read: the second form.
- **The measured shape:** `--measured` applies its cap.
- **Every flag and exit code:** `bun "<skill-dir>/scripts/body-size.mts" --help`.

Over the cap means cut, not justify. Move detail down into part two, which has room for it, or drop what the diff already says. If the cut would lose something the reader must know, stop and ask the user with the count and the candidate lines.

Publishing over the cap is the user's call. What usually drifts:

- **Every claim still true.**
  - The opening blocks are still accurate: the After blocks are the code, the page, or the config, as it is now.
  - The Proof and Results numbers are the final run's.
  - Every file named as current still exists under that name.
- **A moved facet left out, or an unmoved one shown.**
  - A state section without the flow when the change moved one, or without the capture when it changed, fails the re-read.
  - So does a block for a facet the change did not move.
  - Fix either before the flip.
- **Scope drift.** Work the review rounds added or removed is in the body, or its absence is deliberate.
- **Sorting.** Part one holds what the reader needs about the change as it is now.
  - Anything that became detail moved down.
  - Anything that became important (a review finding that changed the change, a line count that contradicts the purpose) moved up.
- **Title.** Type and subject name what landed, not the opening plan.
  - The type follows the behavior rule above (a visible type once anything observable moved, never `refactor`).
- **Size.** Part one is under its cap, as the size check printed, and no semicolon joins two clauses.
  - `## How` (or `## Reasoning`) and `## Proof` sit at their defaults unless this change needs more.

A body that no longer matches, or no longer fits, is edited before the flip, never after the reader finds it.

## Issues: Same Principle

What breaks, shown first. Then the minimum around it, under the Readability rules above.

The target repository's template choice, resolved at plan time above, covers issues too: fill the issue template's fields and apply this principle inside them, or use the bug shape below when the choice was the skill's shapes. When no issue template applies (none found, or the repository's templates hold and none covers issues), the none-found cell of the template check decides.

````markdown
## What breaks

```text
$ npx skills add example-org/skills --skill some-skill
installed: SKILL.md, README.md          (metadata.json silently missing)
```

## Repro

1. Add a `metadata.json` inside any skill folder.
2. Install with `npx skills add`.

## Expected vs actual

- **Expected:** every file in the skill folder installed
- **Actual:** `metadata.json` dropped without a warning
````

Include environment only when it matters: a version-specific parser bug names the version, and a pure logic bug does not. When an issue includes captured output, the redaction rule above applies unchanged.

**A cut from scope is parked, never dropped.** Where it goes:

- **A feature left out:** a parked issue, written as an outside reader's feature request.
  - Where the skill's shapes govern, the three lines below replace the bug shape.
  - Under a template or someone else's convention the same three facts follow its form, with or without sections.
  - It names no planned version and tells no session story.
- **A limit the design now carries:** a caution on the repository's architecture page (the `/working-text` skill owns that page's recipe).
  - With no such page, a parked issue carries it: a request to lift the limit, shaped as the feature bullet above says.

```markdown
**What it gives:** <one sentence: the outcome a reader of this repository gets>
**Example:** <the command or page as that reader would meet it>
**What it costs:** <one line: a new flag, a slower path, a page to keep current>
```

## Review Criteria

- **PII in anything the change publishes:** the diff, the commit messages, and the PR title, body, and comments the review prompt carries.
  - `references/redaction.md`, beside this page, is the definition: what counts, the substitutes that are never findings, and the facts about the repository that stay.
  - A hit is blocking. Quote the string and where it sits.
