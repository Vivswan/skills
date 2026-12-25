# PR and Issue Discipline

`/pr-and-issue-discipline` fires when an agent opens a pull request, writes or changes its body or title, or writes an issue. It holds every PR and issue to the same discipline. Each rule is defined once, in [`SKILL.md`](SKILL.md) or a reference page it names, and this page is the map:

- **Show, do not describe.** A fenced block is the text form of a picture, and [PR Bodies](SKILL.md#pr-bodies-show-the-change-shaped-to-it) owns the rule.
  - The flow, then the real capture.
  - A diagram, table, or contract shape where nothing runs.
  - The reader skims it and gets the change.
- **Someone else's repository starts with a hardened fork.** [The fork](SKILL.md#someone-elses-repository-starts-with-a-hardened-fork) owns the step.
  - [`scripts/fork-upstream.mts`](scripts/fork-upstream.mts) forks with the default branch only, switches off Actions, issues, wiki, projects, discussions, and Dependabot, and reads each back.
  - `--all` hardens every fork of the account; Pages is reported and left alone.
- **Shaped to the change.** Four copy-ready PR templates under `references/shape-*.md`, picked in [The shapes](SKILL.md#the-shapes).
  - Before/after (or what-this-changes for a pure refactor), what-this-adds, problem/fix/reasoning/results for a measured change, and what-this-specifies.
  - Flow first, then the capture, inside each of Before and After, each shown only when the change moved it.
  - The flow is plain ASCII in a text block, never mermaid, as [For every form](SKILL.md#the-shapes) defines it.
  - The capture is real, as [For every form](SKILL.md#the-shapes) defines it.
- **Two parts, the human part under a size budget.** The [size budget](SKILL.md#pr-bodies-show-the-change-shaped-to-it) sets the cap.
  - Part one is for a human skimming, under the hard cap on prose outside the blocks.
  - Over the cap, cut first, and ask the user only when the cut would lose what the reader must know.
  - Part two, when there is such detail, is one collapsed `Technical details` section at the bottom, for anything written for a bot reviewer or another agent: no length cap, one fact per line.
- **Readable as an accessibility requirement.** Readers include people who take in pictures faster than prose, and the [Readability rules](SKILL.md#pr-bodies-show-the-change-shaped-to-it) own the detail.
  - A mix of devices the reader can skim.
  - Short sentences, no semicolon chains, no nesting past one level, anywhere in the body.
- **Redaction.** [`references/redaction.md`](references/redaction.md) owns the definition and the substitutes.
  - Nothing published identifies the author, by the test that page states.
  - Secrets stripped and machine paths genericized before publishing.
- **Template check, once per target repository, at plan time.** The [decision table](SKILL.md#pr-bodies-show-the-change-shaped-to-it) owns the four cases.
  - The user's own repository: the shapes, or with templates one question, templates or shapes, carried for every PR and issue there.
  - Someone else's: their templates without asking, or with none the convention its recent PRs and issues show, never the shapes.
  - `CONTRIBUTING` guidance is honored either way.
- **Release-please reads the body.** [`references/release-please.md`](references/release-please.md) owns the commit-override block and its rules.
  - In a release-please repository, Conventional Commit footers travel in that block, which closes `Technical details`.
  - A repository whose release tool reads the squash commit keeps its footers there.
- **Two gates before the human reads.** [Re-read Before the Human Reads](SKILL.md#re-read-before-the-human-reads) owns both.
  - After every review round, a fix edits the existing How, Reasoning, or Proof bullet.
  - A count is overwritten with the latest total.
  - No line says which round produced it.
  - [`scripts/body-size.mts`](scripts/body-size.mts) re-counts part one after every round and before the flip.
  - Before the offer, the body is checked against the final diff: every claim, the scope, the part-one sorting, the title, and the size.
  - A stale body is edited before the flip.
- **Issues too.** [Issues: Same Principle](SKILL.md#issues-same-principle) owns the shape.
  - What breaks (shown), a minimal repro, expected vs actual, environment only when it matters.
  - A cut from scope is parked, never dropped: an outside reader's feature request (what it gives, an example, what it costs), or a caution on the architecture page for a limit the design now carries.
- **Someone else's thread is another skill's.** Replies to issue reporters and reviews of someone else's PR follow [`/reply-and-review-discipline`](../reply-and-review-discipline/).
  - It points back here for the Readability rules and the redaction rule.
- **Hands the PR over once it exists.** Opened as a draft ([When to Apply](SKILL.md#when-to-apply)), then [`/pr-landing-discipline`](../pr-landing-discipline/) owns it.
  - The draft flips, the review rounds, who merges, and the gates before landing.

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
