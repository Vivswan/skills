# Reply and Review Discipline

`/reply-and-review-discipline` fires when an agent replies to an issue reporter or outside contributor, or reviews someone else's pull request under the user's account. Everything written there publishes under the user's name to a reader who does not know the code. [`SKILL.md`](./SKILL.md) holds the rules:

- **[Replies to issue reporters](./SKILL.md#replies-to-issue-reporters-plain-first):**
  - the report decides the opening
  - plain first, with the technical reading collapsed
  - the reporter's language first, and then English
- **[Reviewing someone else's PR](./SKILL.md#reviewing-someone-elses-pr-one-pending-review):**
  - the lenses chosen once per PR, before reading
  - the candidates and the memories put to the user in one dialog
  - every comment in one pending review the user publishes
- **[Specimens](./references/issue-replies.md):** both reply shapes and the two-language layout, in full.
- **Shared rules:** the Readability rules and the redaction rule of [`/pr-and-issue-discipline`](../pr-and-issue-discipline/), unchanged.

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
