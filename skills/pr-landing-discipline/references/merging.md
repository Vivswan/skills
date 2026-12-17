# Merging

Companion to [Who Merges](../SKILL.md#who-merges) in `SKILL.md`, which keeps the human default and the exit-conditioned landing. This page owns the two standing exceptions, the standing-approval label with its operator checks and two confirmations, folding under the label, and the merge command.

## The two standing exceptions

Two standing exceptions, each only when the user has granted it:

- **A trivial mechanical fix.** A change of a few lines that alters no behavior, flow, or procedure (a type narrowing, a typo, a rename with no semantic edge) merges directly once its gates are green.
  - The human gate is reserved for changes worth human attention.
  - When in doubt about "trivial", it is not trivial.
- **A pipeline blocked on a merge.** When a converged PR gates queued work and the human is not acting, merge it and say so in the next report. Waiting idle on a merge the author could perform is the defect, and the notification preserves the human's oversight.

## The standing-approval label

**A standing-approval label the repository defines (for example `merge-when-green`) is standing approval on one PR, for that PR's whole life.** The approver, someone the repository authorises to give it (the owner, or the maintainers it names), applies the label, never an agent, and no later push or force-push voids it. A PR without the label, or a repository without one, follows the rules above.

The label hands the operator the MERGE, not a verdict on the content. The approver agreed with the PR's idea and shape, at craft time or before, and may not have read the code. So the operator stands in for the approver on the exact head that lands:

- the head is converged as defined under [Draft Discipline](../SKILL.md#draft-discipline)
- its line accounting is read against the purpose ([Line Accounting Before Landing](../SKILL.md#line-accounting-before-landing))
- its body is re-read against the diff
- the gate review with blocking power ran on THIS head

Those checks are the same on every PR. The depth of reading is not: a typo fix gets a glance at the diff, and a rewrite of the release script gets the diff read end to end. The gates in this skill are the toolbox for that judgment, not a checklist the label unlocks. Two confirmations precede the merge:

```bash
# the label the repository defines, e.g. merge-when-green
label='<approval label>'

# first: a push after this fails the merge below
head="$(gh pr view <n> --json headRefOid --jq .headRefOid)"

# jq reads the label from the environment, so any label name is safe
label="$label" gh api --paginate "repos/<owner>/<repo>/issues/<n>/timeline" --jq '.[]
  | select((.event == "labeled" or .event == "unlabeled") and .label.name == env.label)
  | "\(.created_at) \(.event) \(.actor.login)"'
```

1. **The LAST line is a labeled event by an authorised approver.**
   - Labeled by anyone else: remove the label, report who set it, an approver re-applies it.
   - Unlabeled, or no line at all: no approval. The rules above apply.
2. **The operator's gate review ran on THIS head and its findings are triaged.**
   - The head moved since the review: re-read head, re-review the head with the delta named, then merge.

**Folding PRs and the label.** The approval covers the idea and shape the approver agreed to on THAT PR. Folding another PR into a labeled one brings in content the approver never agreed to.

So a label that predates the fold stays only when every PR folded in passes check 1 on its own timeline (an approver-set label, not merely a label). Otherwise the operator removes it, says so, and the approver re-applies after reading the folded content.

A label the approver set after the fold is that approval, whatever the folded PRs carried. A fresh combined PR starts unlabeled like any PR.

The PR's own review rounds (new commits on the same branch) are not a fold, so they keep the label. Prefer stacking or a fresh PR over folding into a labeled PR.

The operator removes the label in exactly two cases: set by someone other than an authorised approver, or a fold that brought in unapproved content. A red check, an open thread, a gate finding, or a moved head never removes it. They hold the merge, not the approval.

Both confirmations hold and the head is converged: merge with the repository's merge method (`--squash`, `--merge`, or `--rebase`) and `--match-head-commit "$head"`, so a push racing the merge fails it instead of landing, and report.

Check 1 fails: the label comes off and the rules above apply. Check 2 or convergence fails: the finding is triaged under [Draft Discipline](../SKILL.md#draft-discipline) (a finding that needs more than a reply flips the PR back to draft), the label stays, and the report says why.
