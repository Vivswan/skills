# Rubber Duck Review

`/rubber-duck-review` is a portable review skill for getting a second opinion from another model, with the reviewer kept read-only wherever the host can enforce it.

## Install

The launcher runs on `bun` 1.4.4 or newer.

From the collection:

```bash
npx skills add Vivswan/skills -g --skill rubber-duck-review
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/rubber-duck-review -g
```

## What It Does

- Launches a review-only pass with another model, tool, or CLI
- Ships `scripts/run-review.mts`, which spawns the reviewer safely and prints the extracted verdict: step 4 of [`SKILL.md`](./SKILL.md#4-run-the-reviewer) owns the launch, and [`references/report.md`](./references/report.md) owns what it prints and keeps
- Keeps the reviewer read-only outside the snapshot copy: step 4's The reviewer argument says how for claude and copilot, and [`references/codex.md`](./references/codex.md) for codex
- Lets the reviewer reach the internet: the same two places say which web each reviewer has, and `--network` is [`references/codex.md`](./references/codex.md)'s
- Tells the reviewer to look up whatever it is unsure of, to verify every platform claim against current documentation with the page cited, and to report the unverifiable ones as `unverified`, never as findings and never as settled: [`references/reviewer-prompt.md`](./references/reviewer-prompt.md) owns the prompt
- Where codex's bubblewrap sandbox cannot start, it reviews a git snapshot of the repository ([`references/codex.md`](./references/codex.md) says what the snapshot holds), removed when the review ends, and the report says so
- Judges a document by an isolated panel: step 2b of [`SKILL.md`](./SKILL.md#2b-a-document-is-judged-never-re-read) owns the roles, and its When to Apply owns the audit count
- Focuses findings on defects ordinary use inside the project's operating envelope produces, and on design quality; the [`/never-twice`](../never-twice/) skill's floor owns the envelope line. Speculative hardening inside it is recorded, not built: step 6 of [`SKILL.md`](./SKILL.md#6-apply-findings-thoughtfully) owns the rule
- Encourages re-review after fixes

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
