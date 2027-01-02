---
name: pr-landing-discipline
description: Use when a review round lands on an open PR, when flipping its draft state, deciding who merges, or landing a change by PR merge or direct push.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# PR Landing Discipline

> A PR is live work until it lands. Draft while work is pending, ready the moment it converges. Every review round triaged the cycle it appears, the line counts read against the stated purpose, and the merge left to a human by default.

These rules apply to any session that carries a change from "opened" to "landed": a PR through its review rounds to the merge, or a patch to a direct push.

"The author" below is whoever prepared the change, human or agent, working alone or in a multi-agent session. Writing the PR body or an issue is the `/pr-and-issue-discipline` skill's moment. This skill starts once the PR exists.

## When to Apply

- A review round just landed on an open PR
- A PR converges, or new work is decided for a ready PR
- A change is about to land, by PR merge or direct push
- Deciding who merges a converged PR

## Draft Discipline

- **Open every PR as a DRAFT**, and keep it draft through its review loop.
- **Flip READY the moment it converges**: never batched, never held back. Flip only after the body re-read the `/pr-and-issue-discipline` skill defines, since the body was written at open and the diff has moved since.
- **Flip BACK TO DRAFT the moment work is decided for a ready PR**, not when that work starts: a valid review comment, a gate finding, a rebase, a reshape, a body rewrite that waits on a re-capture, an amendment queued behind a builder. A PR waiting its turn is a draft while it waits.
- **Draft state tracks pending work, and CONVERGENCE gates the merge offer**: a PR is offered only while the full converged definition below holds. A comment needing only a reply does not bounce a ready PR back to draft, since its reply-and-resolve lands the same cycle and leaves nothing pending.

**Converged** means the review has converged as the `/rubber-duck-review` skill defines it (step 7 owns the single definition), plus the PR-specific bar: CI fully green and every review thread resolved (fixed or answered).

Fully green counts EVERY check on the PR, required or not, and on every PR in its dependency chain. A residue red from an un-retargeted base disqualifies ready even when the required gate passes.

### The PII grep before READY

READY also requires that nothing the PR publishes carries PII. The title, body, commit messages, added lines of the diff, and review, issue, and CI comments tell a reader nothing about who the author is, how they work, or how their machine is set up. The `/pr-and-issue-discipline` skill's redaction rule owns the definition, the substitutes, and the contract exception.

Two commands carry it. `scripts/needle-file.mts` writes the session's needle file from the machine's own sources, so nobody types an identifier anywhere, and `scripts/pii-grep.mts` reads everything the PR publishes, from the PR itself and never from local HEAD, against that file. Both take the file's path from `NEEDLE_FILE`, the one pointer every holder and script reaches it through, or from `--out` and `--needles` in its place. The file lives outside the repository, never in a worktree or a commit, and goes when the session ends.

```bash
export NEEDLE_FILE=/tmp/needles.jsonl        # once per session, outside the repository
bun "<skill-dir>/scripts/needle-file.mts"    # at session start, and again on demand; with an extras file, add --extras <file> each time
bun "<skill-dir>/scripts/pii-grep.mts" --pr 42 --repo example-org/example \
  --fixture tests/fixtures/profile.json
```

A rebuild that stops leaves the previous file in place, so its exit is read before the next grep.

`--help` on either command lists its flags and exits. What the file holds, how each kind is matched, and the extras file are on the [needle-file page](references/needle-file.md). What each grep form reads, how a hit counts its line, what the closing block says, and every stop are on the [pii-grep page](references/pii-grep.md).

The `--pr` form needs gh 2.97 or later: its raw reads ask gh for escape sequences, a flag older versions lack.

- **Exit 0** is clean for everything the script read, and the PR may flip once any binary file the closing block lists as not read is read by eye at the commit it names.
- **Exit 1** holds it and lists the hits, one `<where>:<line>: <kind> <id>: <text>` per line, the needle named by its kind and id and never by its value, and each read before it is called.
- **Exit 3** means a read failed and the run says nothing about the PR.

The kind names what a hit is, an identifier being any of `name`, `email`, `handle`, `path`, and `host`:

| Kind          | A hit is                                    | The fix                                    |
| ------------- | ------------------------------------------- | ------------------------------------------ |
| an identifier | a privacy finding                           | the redaction substitute                   |
| `provenance`  | a fixture finding or an attribution trailer | a hand-written fixture, or the trailer cut |
| `figure`      | a fixture finding                           | a hand-written fixture                     |

`--fixture` names a real-data fixture the PR replaces, one flag per replaced fixture, and is left out otherwise. Each old file at the merge base adds every full-precision ratio and 4+ digit integer as `figure` needles, and each whole new file at the head is read, so an old figure cannot ride into the new fixture, the body, or a comment.

An old file with no such figure adds no needles, and the replacement is read by eye against it.

What the script reads, and why:

- **Every commit's own added lines**, never only the net diff.
  - A fixture added in one commit and deleted in the next is still published by the first, and a rebase or merge-commit landing keeps both.
  - Added lines only, because the removed lines of a PR that redacts PII carry the PII by definition.
- **The whole new fixture at the PR head**, not just its changed lines. An old figure kept unchanged in the replacement is exactly the ride-through the figures exist to catch.
- **Every comment: review, issue, and commit comments, CI comments included.** A CI comment that carries a figure derived from real data is a finding against the check that posted it, not only against the PR.

The permitted matches are the ones the `/pr-and-issue-discipline` skill's `references/redaction.md` lists under what stays. Five readings dismiss a hit, each named in the dismissal, a hit naming several needles dismissed needle by needle, by kind and id, and every other hit is a blocking finding:

- **A figure's coincidence:** a 4+ digit needle that is a year, a sha fragment, or a port in an unrelated line.
- **An encoding coincidence:** a hit at line 0 on anything read whole as UTF-16 (a file, the title, a body, a comment, a message) whose own bytes are UTF-8 text, two ASCII bytes read as one CJK code unit, once that text read in its own encoding holds no needle.
- **A word's coincidence:** an identifier that is an ordinary word, a login `admin` or a host `build`, met as that word and not as the account or the machine.
- **A human's credit:** the `provenance` needle on a `Co-authored-by:` trailer naming a person, where the repository's guidelines allow one (the `/code-standards` skill's `references/artifacts.md`); an identifier needle the trailer meets needs its own permitted match, the commit author's address the repository fixes among them.
- **A rule's own words:** a provenance phrase where the rule, a page, or a test of the rule quotes it, describing no fixture and crediting no tool (the last permitted match on the redaction page).

A hit on a provenance phrase, or on an old figure, is a finding against the fixture it describes and never a hit on an identifier: its fix is the redaction page's fixture rule, a hand-written fixture and, once the real one was committed, the history rewrite. An attribution trailer met by a provenance needle is a finding against the commit, whose fix is the trailer cut. A quoted real configuration, log, or transcript is the review's read, and a blocking finding.

## Babysit to Comment Convergence

An open PR is live work until it merges. One topic, one PR. Related work found mid-flight joins the open PR, and a second PR needs a reason beyond its subject line.

Bot reviewers (e.g. Copilot code review) and humans leave comments on every push. Per PR, loop until quiescent:

1. Every push gets its CI verdict through the PR subscription (Companion Gates, below). Where CI minutes are metered or scarce, the latest head's verdict stands for the pushes it superseded.
2. **When a review lands, triage EVERY comment the same cycle it appears**, never batched:
   - A valid finding is fixed in that same round.
   - An invalid or not-valid-here comment gets a reply stating why, and its thread resolved. A comment with nothing to answer (praise, a restated diff) is resolved without one.
   - Anything else a round turns up is built now, stacked now (a stacked PR on this branch), or parked as a task or an issue with the owner's word. A confirmed library candidate is already a task by the Companion Gates rule below. A "follow-up" line in a report or a body is none of these.
3. Before the fix push, the body gets the per-round edit the `/pr-and-issue-discipline` skill defines: edit in place, overwrite counts, re-run the size check.
4. A fix push restarts the loop: new CI watch, re-gate on the changed content, and the bot may re-review.

The rest of a round is on [`references/bot-comments.md`](references/bot-comments.md): the advisory filter for bot comments and its outcomes, the toil budget for a recurring finding class, requesting a bot review on a draft, and one round's specimens.

Read thread state via GraphQL, never from comment timestamps (a thread with no new comments can still be unresolved):

```text
reviewThreads(first: 100) { nodes { isResolved } pageInfo { hasNextPage endCursor } }
```

Paginate with `after: <endCursor>` while `hasNextPage` is true. A fixed first page is not the full set.

Between rounds, never poll. Where the `/watch-github` skill is installed, the PR is already subscribed, and each new comment or review arrives as a message naming who wrote where.

## Companion Gates

- **After every push, the PR stays subscribed and the CI verdict arrives as a message.**
  - Where installed, the `/watch-github` skill defines the subscription.
  - A MERGE is judged on the PR's merge commit, which the mainline branch target reports as its new tip.
  - After `gh pr merge`, `git rev-parse HEAD` still names the topic tip, and the squash or merge commit exists only on the mainline.
- **Before anything lands, an independent review that can block the landing.**
  - It is scoped to the exact content being landed, never the working tree: the branch or PR diff (`base...HEAD`) once committed, the staged diff before that.
  - Where installed, the `/rubber-duck-review` skill defines that review and its convergence.
- **The gate reads the body for the library line.**
  - A diff that adds, moves, touches, reuses, or depends on a library-shaped category (the list the `/code-standards` skill's `references/design.md` owns) is refused unless the mechanism section carries the `**Library:**` bullet in a shape the `/pr-and-issue-discipline` skill names: a library plus what it covers, or the search plus why nothing fits.
  - The mechanism section is `## How` (`## Reasoning` in the measured shape; the landing report with no PR) or, where a repository's own template or convention governs the body, the section it uses for the mechanism, or, in a body with no sections, the lines beside the mechanism.
- **A confirmed library the gate or a reviewer names becomes a follow-up task** (an issue or the session's task list) or is done in the PR, never a recorded-not-built line. A large library or an unclear fit is the owner's question first, and the task follows their answer.
- **Local runs before a push are targeted.**
  - The typecheck, where the language has one, plus the tests the change and its proof touch, with an explicit timeout on a long run, and a process stopped by the PID you spawned, never by pattern.
  - The full suite and the lint-plus-build sweep are CI's to judge, never run locally when CI runs them anyway.
- **A push waits for its commit.** A push chained with `;` ran after its commit had failed, and GitHub closed the PR as empty, so a topic push is chained with `&&` behind the commit and the targeted runs, and runs only when HEAD holds a commit the base lacks.

  ```bash
  <the repository's install and hook setup> \
    && git commit -m "<subject>" && <the targeted runs> \
    && test "$(git rev-list --count <base-remote>/<base>..HEAD)" -ge 1 \
    && git push -u <remote> <branch>
  ```

  - **The first line** is the repository's own install and hook setup, idempotent (`bun install --frozen-lockfile && bun run hooks` in one repository): a worktree recreated without its dependencies fails the hook's typecheck otherwise, and a failed install stops the chain before the commit.
  - **`<remote>`** holds the topic branch, and `<base-remote>` is the one the PR merges into: the same remote unless the topic branch lives in a fork.
  - **The count** reads empty when the base ref does not resolve, so `test` fails and nothing is pushed, where comparing two `rev-parse` outputs would have passed.
  - **The landing itself**, a merge or a direct push to the mainline, stays the separate exit-conditioned command Who Merges defines: the `&&` above hangs on exit codes that are verdicts, the commit's and the runs', never on a gate's log.

  A PR GitHub closed as empty is reopened once the real commit is pushed, by its own command after the chain has succeeded, and never replaced by a new PR:

  ```bash
  gh pr reopen <n>
  ```
- **The pre-commit hook is a check-only gate:** what it may and may not do is the `/code-standards` skill's "Hooks check, never commit" standard.
- **CI tiers.** A repository keeps three:
  - pre-commit: static checks
  - push CI: the essential gate, minutes, not tens of minutes
  - a schedule: the heavy tier, end to end and matrices
- **Where CI minutes are metered or scarce** (for example a private repository on a metered plan), the full check runs locally once before the push instead, the one exception to targeted local runs.
  - Pushes batch: one push per review round, not one per commit, while triage itself stays per cycle (step 2 of the babysit loop).
  - The CI tiers above stay as they are.
  - A superseded head's run is cancelled unless it builds an artifact (an image, a cache) a later run reuses.
  - The verdict that counts is the latest head's, and the subscription still delivers it.
  - Not sure which kind of repository it is, ask the user, or the lead when one briefed you.

## Line Accounting Before Landing

Before a change lands, the author reads its additions and deletions per kind of file and checks the sums against the change's stated purpose. The purpose is the title's type plus the body's first heading, or the commit subject's type when there is no PR.

The count is a signal, not the verdict. It catches the rewrite as large as what it replaced that every reviewer read as clean, and it asks why.

Whether the change is good is the judgment, and a good change lands whatever the count says. What it never does is land with the surprise unexplained.

```bash
# landing a still-uncommitted patch
git diff --cached --numstat

# a branch; the remote the PR merges into, never a fork remote
git diff --numstat "<base-remote>/<base>...HEAD"

# an open or landed PR
gh api --paginate "repos/<owner>/<repo>/pulls/<n>/files" \
  --jq '.[] | "\(.additions)\t\(.deletions)\t\(.filename)"'
```

Sum the rows per kind. The kinds are whatever the repository keeps apart: source, scripts, tests, docs, workflows, and generated files (lockfiles, snapshots, rendered output).

Generated files and binary rows (`-` in both columns) are named and left out of every sum. A rename row (`{old => new}`) counts only its edited lines, so leave rename detection on.

The rest is on [`references/line-accounting.md`](references/line-accounting.md): the target kind, the shapes each purpose expects, how a count that does not fit is answered, where the sums go, and the production specimens.

## Who Merges

The human, by default. A PR exists to put a human gate before the mainline: the author prepares it (push, gates green, a "ready to merge" report) and the human merges.

Where a merge queue owns the ordering, the author's prepared action is enqueueing the converged PR. Enqueue is not merged, so watch until the commit actually lands.

[`references/merging.md`](references/merging.md) owns the two standing exceptions, the standing-approval label with its operator checks and two confirmations, folding under the label, and the merge command.

**The landing action is exit-conditioned, never chained**, for a PR merge and a direct push alike. Read the gate's own verdict and STOP, landing in a separate command only after the gate itself reports green. Green means the gate's exit code AND its verdict, and a review gate is green only when its findings are triaged, not merely when its process exits 0.

```bash
tail gate.log; git merge && git push    # WRONG: the merge runs whatever the log said
tail gate.log && git merge && git push  # WRONG: && conditions on tail printing the log,
                                        # not on the gate's verdict; a red log still merges
```
