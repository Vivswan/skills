# Watch GitHub

`/watch-github` fires after a push or a PR open, and whenever a session waits on a PR's reviews, merge, or CI, or on a branch tip's CI. One daemon per Claude Code session polls GitHub for the pull requests and branch tips that session watches. The events arrive as messages, one per poll, and as lines in a log a non-Claude agent reads with `wait`.

A PR merge reaches this skill through the `/pr-landing-discipline` skill, which owns the merge moment. The mainline's CI after a merge is the branch target's business: watch `owner/repo:main` once per session.

The `/session-events` skill is required: the daemon is its, this skill is its GitHub source, and the script resolves it as the sibling folder (exit 2 with the install line when it is absent). Install both.

## Install

From the collection, both skills:

```bash
npx skills add Vivswan/skills -g --skill session-events --skill watch-github
```

Directly from the folders, the base first:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/session-events -g
npx skills add https://github.com/Vivswan/skills/tree/main/skills/watch-github -g
```

## What It Does

- **One daemon per session**, the `/session-events` skill's, started once as a background task. It is the session's own child, so its messages render as plain text, and it exits when the session does. The harness also ends a background task after two hours, and the saved state survives, so the session starts it again.
- **Two target forms:** a pull request, `owner/repo#n`, until it merges or closes, and a branch tip, `owner/repo:branch`, through every push. Each carries the gate workflows named on it, and `watch` refuses a gate no recent head ran.
- **Eleven event kinds** as messages: comment, review, CI verdict, head moved, label, draft, auto-merge, conflict, merged, closed, and tooling trouble. Every text is structure, label names, and URLs. Nothing a comment or a build log said is quoted.
- **A file sink** for Codex, the Copilot CLI, or a shell: a daemon named with `--id <name>` and a blocking `wait --id <name> --since <id>`.
- **Polling budget:** one request per repository per poll, GraphQL only, 60 s busy, doubling to 300 s idle. The rate buckets behind those rules are under the skill page's [Polling Budget](./SKILL.md#polling-budget).

## Layout

- [`SKILL.md`](./SKILL.md): the subscribe-and-act workflow, the targets, the event texts and CI rules, the polling budget, the command contract, and the gotchas
- [`scripts/github-events.mts`](./scripts/github-events.mts): the CLI entry, run with bun. It composes the source and hands it to the `/session-events` library. Its commands are `daemon`, `watch`, `unwatch`, `wait`, `poll`, `status`, and `stop`, and its exits:
  - 0 ok
  - 2 usage, or the `/session-events` skill not installed beside this one
  - 3 no daemon for this session, naming the command that starts one
  - 4 `wait` on timeout
- `scripts/targets/`, the targets:
  - [`pr.mts`](./scripts/targets/pr.mts): the pull request target, its cursor, and its event texts
  - [`branch.mts`](./scripts/targets/branch.mts): the branch tip target, its cursor, and its event texts
  - [`ci.mts`](./scripts/targets/ci.mts): the CI judgment both share, the verdict rules and the verdict as an event line
- `scripts/github/`, the reads:
  - [`repository.mts`](./scripts/github/repository.mts): the per-repository query
  - [`pr-activity.mts`](./scripts/github/pr-activity.mts): one PR's comments and reviews
  - [`check-suites.mts`](./scripts/github/check-suites.mts): the paged check suites and failed jobs
  - [`recent-workflows.mts`](./scripts/github/recent-workflows.mts): the workflows that ran on recent heads
  - [`gh.mts`](./scripts/github/gh.mts): the `gh` wrapper

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
