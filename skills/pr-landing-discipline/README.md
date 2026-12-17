# PR Landing Discipline

`/pr-landing-discipline` fires once a pull request exists. Its moments: a review round lands, the PR converges or gets new work, someone must decide who merges, or a change is about to land by PR merge or direct push. It carries the change from opened to landed under one discipline:

- **Draft discipline**: open as draft, flip ready the moment the PR converges, flip back to draft the moment new commit-requiring work appears. Converged means the review converged, CI fully green on every check in the chain, every thread resolved
- **Babysit to comment convergence**: every review round triaged the same cycle it appears, valid findings fixed in that round, invalid ones replied to and resolved.
  - Bot comments are advisory, filtered to demonstrable defects: speculative hardening and unenforced style declined in one sentence, the bot's summary verdict not a gate.
  - Thread state is read via GraphQL `isResolved`, and recurring finding classes swept in one pass instead of one instance per round
- **Found items**: built now, stacked now as a PR on this branch, or parked as a task or an issue with the owner's word. A "follow-up" line in a report or a body is none of these, and one topic makes one PR
- **Companion gates**: a PR and CI event subscription after every push or merge ([`/watch-github`](../watch-github/)) and an independent review that can block the landing ([`/rubber-duck-review`](../rubber-duck-review/)), where installed
- **Line accounting before landing**: additions and deletions summed per kind (source, scripts, tests, docs, workflows, generated) and read against the stated purpose. A count that goes against the purpose asks why, and a good change still lands with the reason in the human part of the body
- **Who merges**: the human by default, with two narrow standing exceptions.
  - A standing-approval label applied by an authorised approver, where the repository uses one, is a hand-over of the merge for the PR's whole life, not a verdict on the content, so the operator runs every gate on the exact head that lands.
  - The landing is exit-conditioned and never chains the merge behind reading a gate log
- **Pairs with** [`/pr-and-issue-discipline`](../pr-and-issue-discipline/), which writes the PR body or issue before this skill takes over, and with [`/orchestrator-mode`](../orchestrator-mode/), which runs this loop on many parallel PRs

## Installation

```bash
npx skills add Vivswan/skills -g --skill pr-landing-discipline
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/pr-landing-discipline -g
```

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.

## License

SEE LICENSE IN LICENSE.md
