# PR and Issue Discipline

`/pr-and-issue-discipline` fires when an agent opens a pull request, writes or changes its body or title, or writes an issue. It holds every PR and issue to the same discipline:

- **Show, do not describe.** A fenced block is the text form of a picture.
  - The flow and the real captured output, each where the change moved it.
  - A diagram, table, or contract shape where nothing runs.
  - The reader skims it and gets the change.
- **Shaped to the change.** Four shapes, each a copy-ready PR template under `references/shape-*.md`.
  - Before/after (or what-this-changes for a pure refactor), what-this-adds, problem/fix/reasoning/results for a change whose effect is measured, and what-this-specifies.
  - A repository can copy each file's template part into its GitHub pull request template folder.
  - Flow first, then output, inside each of Before and After: the flow as ASCII (arrows between steps, a branch on its own indented line, never mermaid), then the captured output.
  - Each is shown only when the change moved it.
  - Then `## How`: short bullets, or one small table where that explains the mechanism faster. The measured shape has `## Reasoning` bullets instead.
  - Then `## Proof`: the tests and gates, latest totals only.
  - Secrets stripped and machine paths genericized before publishing.
- **Two parts, the human part under a size budget.**
  - Part one is for a human skimming: at most 150 words of prose outside the blocks, about 200 for the measured shape.
  - `## How` is 3 to 6 bullets by default, `## Proof` 2 to 4. More when the change needs it.
  - Part two is one collapsed `Technical details` section at the bottom, for anything written for a bot reviewer or another agent. No length cap, one fact per line.
  - A PR without such detail has no part two.
- **Readable as an accessibility requirement.** Readers include people who take in pictures faster than prose.
  - A mix of devices the reader can skim: short paragraphs, bullets for lists, tables, fenced blocks.
  - Short sentences, no semicolon chains, no nesting past one level, anywhere in the body.
- **Review rounds replace, never append.**
  - A fix edits the existing How (or Reasoning) or Proof bullet. A count is overwritten with the latest total.
  - No line says which round produced it.
  - [`scripts/body-size.mts`](scripts/body-size.mts) re-counts part one after every round and before the flip.
  - An agent that believes the cap must break asks the user rather than deciding alone.
- **Release-please reads the body.** In a release-please repository, a merge that must carry Conventional Commit footers closes `Technical details` with a commit-override block.
  - Release-please reads it from the merged PR's body in place of the squash message, so the marker words appear nowhere else in the body.
  - Several breaks share one multi-line `BREAKING CHANGE` footer, since release-please keeps one note per commit.
  - The block changes release-please's parsed message, not the git commit. A repository whose release tool reads the squash commit keeps its footers there.
- **Issues too.** What breaks (shown), a minimal repro, expected vs actual, environment only when it matters.
  - A cut from scope is parked, never dropped: an issue written as an outside reader's feature request (what it gives, an example, what it costs), or a caution on the repository's architecture page.
- **Someone else's thread is another skill's.** Replies to issue reporters and reviews of someone else's PR follow [`/reply-and-review-discipline`](../reply-and-review-discipline/).
  - It points back here for the Readability rules and the redaction rule.
- **Template check, once per target repository, at plan time.**
  - When the user's own repository ships a PR or issue template, ask the user once whether to use it or the skill's shapes, then carry that answer for every PR and issue in that repository.
  - Someone else's templates are used without asking.
  - No template means the shapes apply directly in the user's own repository. In someone else's, the convention its recent PRs and issues show, never the skill's shapes.
  - `CONTRIBUTING` guidance is honored either way. A repository's convention sets headings and tone, never how the body reads: it stays skimmable inside any convention.
- **Re-read before the human reads.** Before the PR is offered ready, the body is checked against the final diff: every claim, the scope, the part-one sorting, the title, and the size.
  - It is edited before the flip.
- **Hands the PR over once it exists.** Opened as a draft, then [`/pr-landing-discipline`](../pr-landing-discipline/) owns the draft flips, the review rounds, who merges, and the gates before landing.

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
