---
name: watch-github
description: Use when a push went up or a PR opened, or when waiting on a PR's reviews, merge, or CI, or on a branch tip's CI, so a daemon the session owns delivers the events as messages instead of polls.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Watch GitHub

One daemon per Claude Code session, started by the session as a background task, polls GitHub for the pull requests and branch tips that session watches. The session subscribes once and keeps working.

The events, from a new comment to the merge or close, arrive as messages in the session, one message per poll, and as lines in a log any other agent can read. Events, below, lists every kind.

The daemon is the `/session-events` skill's, installed beside this one. This skill is its GitHub source.

That page owns the envelope, the runtime directory and files, the file sink, and the two-hour cap. This page owns what is polled and what the events say.

Operating envelope: one Claude Code session, one user, the daemon started once by that session, GitHub reachable through an authenticated `gh`.

## The Specimen

A push went up and its PR is open. Once per session the daemon is started as a background task, then one line subscribes the PR with its gate workflow:

```bash
bun "<skill-dir>/scripts/github-events.mts" daemon     # once per session, as a BACKGROUND task
bun "<skill-dir>/scripts/github-events.mts" watch owner/repo#12 --expect-workflow checks
```

The session goes back to work. Minutes later the gate finishes, and this arrives in the conversation unasked. The opening tag is one line, wrapped here to fit:

```text
<cross-session-message from="uds:/run/user/1000/session-events/4242.github-events.sock"
  from-name="github-events" from-mode="bypass">
PR owner/repo#12: CI green on 1a2b3c4d5e6f: 3 workflows
https://github.com/owner/repo/pull/12/checks
automated notice from github-events; no reply needed
</cross-session-message>
```

No turn was spent on "nothing changed yet". The daemon is the session's own child: its messages arrive at once, named `github-events` in the envelope, and it exits on its own when the session does.

## When to Apply

- A `git push` just ran on a branch with CI, or a PR was just opened: watch the PR.
- Waiting on a PR: a review, a reply, a merge, or "did CI pass?"
- A PR just merged, or a direct push landed on the mainline: watch the mainline branch, `owner/repo:main`, once per session. Every tip it gets from then on is judged.

## Targets

```bash
bun "<skill-dir>/scripts/github-events.mts" watch owner/repo#12 \
  --expect-workflow checks --expect-workflow lint
bun "<skill-dir>/scripts/github-events.mts" watch owner/repo:main --expect-workflow checks
```

| Target                            | Events                     | Ends                           |
| --------------------------------- | -------------------------- | ------------------------------ |
| `owner/repo#n`, a pull request    | every kind (Events, below) | at the merge or close          |
| `owner/repo:branch`, a branch tip | `ci`, `head`, `trouble`    | never: each push is a new head |

Issues and security alerts are future target forms of this source, never new commands or skills.

`--expect-workflow <name>`, repeatable, names a gate: a workflow that registers a run of its own on the target's head. `watch` refuses a gate no recent head ran, and the refusal, one line wrapped here, lists the names to pick from:

```text
$ bun "<skill-dir>/scripts/github-events.mts" watch owner/repo#12 --expect-workflow Checks
--expect-workflow Checks: no run on the head of owner/repo#12, nor on the heads of the
repository's 10 most recently updated pull requests; workflows that ran there: CI, PR Title
```

Spell a gate as the refusal lists it, case included. A workflow file's `name:` is not enough: a workflow that runs only when another calls it (`on: workflow_call`) has a name and never a run of its own.

- **A pull request's gates** are held against its own head and the heads of the repository's 10 most recently updated pull requests.
- **A branch's gates** are held against the branch's last 10 commits.
- **Taken as given:** nothing ran on any of those heads, or one carries more than 100 check suites. The gate is accepted, and the CI rules below judge it.
- **A workflow new to the repository** is refused until its first run registers on one of those heads: `watch` again a few seconds after the push.
- **A listed name can still miss this head:** a path or branch filter skips it there, and the CI rules below report the gate with no run.
- **Unreadable:** the read fails, or GitHub knows no such pull request. `watch` exits 1 with gh's own message, and nothing is subscribed.

The flags of one call are the complete gate set. A repeated `watch` of the same target replaces it, gates and cursor: its CI is judged again, and its activity baseline is taken afresh. Without a daemon, a `watch` whose target and gates are accepted exits 3 and prints the exact start command.

A PR's first sighting:

- **Not reported:** the comments, reviews, and labels already on it, and its draft state. Only what lands afterwards is an event.
- **Judged at once:** its CI verdict, its merged or closed state, and a conflict or auto-merge it already carries.

## Events

Each message holds one poll's events, each with a URL, and the closing line `automated notice from github-events; no reply needed`. Never reply to it.

Every text is structure: who, where, how many, which state, which SHA. Nothing a comment, a review, or a build log said is in a message. The URL is where to read it.

The lines below are a pull request's. A branch target's lines open with `branch owner/repo:main:` instead.

**`comment`**

```text
PR owner/repo#12: 2 new comments by octocat at src/x.ts:41, src/y.ts:7
```

- **URL:** the newest comment's.
- **Do:** open the URL and triage it as a review round.
- **Counted:** every author, the session's own login included. An owner who shares that login is not told apart from the agent, and a decision of theirs is never dropped as an echo.
- **One odd edge:** a comment older than the watch that deletions pull back into the read window is reported once.

**`review`**

```text
PR owner/repo#12: review by octocat (CHANGES_REQUESTED), 3 comments
```

- **URL:** the review's.
- **Do:** open the URL and triage it as a review round, per the `/pr-landing-discipline` skill.
- **Counted:** the review's inline comments, on its line and not again as comments.
- **A review the login drafts** is nothing until submitted, then an event under the same id. One silent edge: a draft submitted after newer activity pushed it out of its read window (ten reviews, or three replies in its thread) is not found.

**`ci`**

```text
PR owner/repo#12: CI green on 1a2b3c4d5e6f: 3 workflows
PR owner/repo#12: CI green on 1a2b3c4d5e6f: 3 workflows; other checks red: claude-review
PR owner/repo#12: CI red on 1a2b3c4d5e6f: checks / check / Run tests
```

- **URL:** the checks page on green, the failed run's on red.
- **Green:** carry on. The `; other checks red:` tail comes when a workflow outside the named gates failed.
- **Red:** `gh run view <id> --log-failed` for the excerpt, fix, push, and the next verdict arrives on its own.
- **The verdict** follows The CI rules, below.

**`head`**

```text
PR owner/repo#12: head moved to 1a2b3c4d5e6f; last commit by octocat
```

- **Said:** on every move, your own pushes included. The name is the commit's author, not who pushed.
- **Do:** a head you did not push: pull before touching the branch.

**`label`**

```text
PR owner/repo#12: label added: merge-when-green
PR owner/repo#12: labels added: approved, merge-when-green
PR owner/repo#12: label removed: needs-rebase
PR owner/repo#12: labels added: approved, merge-when-green; label removed: needs-rebase
```

- **URL:** the PR's.
- **Said:** several in one poll share the line, and an add and a remove in one poll share the line, `;` between.
- **Do:** a label that names you or a gate: act on it. Any other is information.

**`draft`**

```text
PR owner/repo#12: ready for review
PR owner/repo#12: back to draft
```

- **URL:** the PR's.
- **Ready:** reviewers are now asked, so finish what the draft was holding.
- **Draft again:** commits are pending.

**`automerge`**

```text
PR owner/repo#12: auto-merge enabled (squash) by octocat
PR owner/repo#12: auto-merge disabled
```

- **URL:** the PR's.
- **Said:** the enabled line at the first sighting too, and again when the method changes.
- **Enabled:** GitHub merges the PR once every merge requirement passes, with no further step. The landing is no longer yours, and a push needs a reason. `merged` still says when it lands.
- **Disabled:** the merge is a step again.

**`conflict`**

```text
PR owner/repo#12: conflicts with main; rebase needed
PR owner/repo#12: conflicts resolved
```

- **Means:** conflicts with the base.
- **URL:** the PR's.
- **Said:** `resolved` once the merge test settles clean again, after your rebase or on its own. After a push on either side GitHub recomputes the merge test and answers UNKNOWN meanwhile, and nothing is said until it settles.
- **Do:** rebase onto the base and push. The line comes again when a push leaves the conflict standing.

**`merged`**

```text
PR owner/repo#12: merged into main
```

- **Said:** the branch the merge landed on. For a stacked PR that is its stack's base, never the PR below it.
- **Do:** stop babysitting. The mainline's CI is the branch target's business.

**`closed`**

```text
PR owner/repo#12: closed without merging
```

- **Do:** stop babysitting.

**`trouble`**

- **Means:** tooling trouble, never a red or green pipeline.
- **Do:** see Gotchas, below.

### The CI rules

- **Green, with gates named:** every named gate's latest run passed (skipped counts).
- **Green, with no gate:** the head's aggregate rollup `SUCCESS`.
- **Red, with gates named:** any named gate's latest run failed or cancelled with no newer run.
- **Red, with no gate:** the rollup `FAILURE` or `ERROR`.
- **Bystanders:** with gates named, a failed run outside them is listed after `; other checks red:`. A bystander turning red later is a new `ci` event, since the `/pr-landing-discipline` skill's green counts every check.
- **The red line** names up to 50 failed jobs per suite, each as workflow, job, and first failed step, and any gate with no run after `; no run of`.
- **A gate with no run** is pending while the rollup is pending. Once the rollup settled without it, or after two polls on a head with no checks at all, it is one `trouble` event. The cause is a workflow that runs on other heads and not on this one, or a gate taken as given (Targets).
- **No checks and no gate** is no CI, not pending. Nothing is said, and the head idles until a rollup appears. Name the gate with `--expect-workflow` when a run must register.
- **The unit is the workflow.** Re-triggers stack runs on one SHA. The newest run of each workflow is judged, and an older cancelled one is superseded.
- **After a verdict,** the head is judged again when something moves: a gated head on every poll (a gate's re-run need not move the rollup), a gateless one when the rollup changes. The same verdict stays silent, and a different one is a new `ci` event. A new head is judged from nothing.
- **A `concurrency` group key** shared by a workflow's runs: a newer push cancels the older head's pending run, so only the newest head gets a verdict. Wait for it before pushing again.

## Polling Budget

GitHub throttles GraphQL in its own bucket and the Actions REST endpoints (`gh run list`, `gh run watch`, `gh run view`) in a secondary one that parallel watchers lock for longer than a run lasts. The daemon reads GraphQL only, once a minute while something moves and, after the `/session-events` skill's ramp, every five minutes while nothing does.

Busy, for this source, is a poll with an event, a pending rollup, or a head still being judged: it keeps the 60 s interval. Each quiet poll doubles the wait, 120 s, 240 s, then 300 s. Busy is not a kind, and there is nothing to do about it.

One poll costs one request per repository: every watched PR's row, every watched branch's tip, and the check suites of each head still being judged or carrying named gates, aliased in one query (one more request per 30 PRs of a repository). On top of that:

- one detail read per PR whose row moved (comments, reviews, threads), paged back only to the last activity already seen
- one paged read for a head with more than 100 check suites
- one read per red verdict, naming up to 50 failed jobs per suite with their steps

At steady state, nothing moving, that is one request per repository every five minutes. Never run `gh run watch`, spawn a watcher subagent, or read the PR by hand between messages: the daemon is the one poller for this session.

## Commands

```text usage=skills/watch-github/scripts/github-events.mts
usage: github-events.mts <command> [options]
  daemon [--interval <s>] [--mode bypass|prompting] [--id <name> [--pid <pid>]]
  watch <target> [the source's flags] [--id <name>]
  unwatch <target> | --all [--id <name>]
  wait [--since <id>] [--timeout <s>] [--id <name>]
  poll | status | stop [--id <name>]
the daemon serves the Claude Code session named by CLAUDE_CODE_MESSAGING_SOCKET and exits with it;
--id <name> names a file-sink daemon for a non-Claude agent instead, --pid <pid> ends it with that process;
--mode is the session's permission mode, carried in the envelope: bypass (the default) or prompting;
--interval is 60 s by default, 1 to 86400
targets: <owner/repo>#<n> for a pull request, <owner/repo>:<branch> for a branch tip
--expect-workflow <name> names a workflow whose run must appear on the head before CI reads green; repeatable;
  watch refuses a name no recent head of the target ran, and lists the workflows that ran there
the session-events skill must be installed beside this one; without it every command exits 2 naming the install: npx skills add Vivswan/skills -g --skill session-events
files: <dir>/<pid>-<start>.github-events.{state.json,events.jsonl,log} and <dir>/<pid>.github-events.sock for a session; <id>.github-events.* for a file sink;
  <dir> is $SESSION_EVENTS_DIR, else $XDG_RUNTIME_DIR/session-events, else $CLAUDE_CODE_TMPDIR/session-events-<uid>, else <os tmpdir>/session-events-<uid>, else /tmp/session-events-<uid>
prints: one message per poll with alerts, wrapped in <cross-session-message from="uds:<socket>" from-name="github-events" from-mode="<mode>"> and ending "automated notice from github-events; no reply needed";
  wait prints the new events as JSON lines, then cursor: <id>
exits: 0 ok (stop with no daemon running, and a second daemon start, are ok too); 2 usage, a state file that is not JSON, or no runtime directory;
       3 no daemon answers for this session: stderr names the socket and the background command that starts one; 4 wait only: the timeout passed with no newer line
```

The usage errors behind exit 2:

- `CLAUDE_CODE_MESSAGING_SOCKET` unset and no `--id`
- a target in neither form
- a blank gate name
- a gate no recent head ran

Exit 3, no daemon answers for this session: stderr names the socket and the exact background command that starts one.

The file sink (`--id`), `wait` and its cursor, and the runtime files are the `/session-events` skill's. The log line of this source, one line in the log, pretty-printed here:

```json
{
  "id": 17,
  "at": "2026-10-12T14:03:20Z",
  "repo": "owner/repo",
  "pr": 12,
  "sha": "1a2b...",
  "kind": "ci",
  "text": "...",
  "url": "..."
}
```

On a branch target's line, `branch` stands in place of `pr`.

## Who Runs the Daemon

- **A fleet's lead** runs the daemon as its own background task, `--mode` matching the session, and watches the fleet's PRs.
- **A builder** never runs `watch` there. When the lead wants a builder to act on a review line, it forwards that line by one message.
- **A local subagent** spawned with the Agent tool shares its session's inbox socket and pid. A `watch` run inside it subscribes the session's daemon, and the events land with the session.
- **A teammate** from agent teams is a separate process with its own socket and runs its own daemon.

## Gotchas

**`watch` exits 3 naming a socket and a command**

- **Means:** no daemon for this session.
- **Do:** run the printed command as a background task, then `watch` again.

**Every command exits 2 saying `install it beside this skill`**

```text
the session-events skill is not installed beside this one; install it beside this skill: npx skills add Vivswan/skills -g --skill session-events
```

- **Means:** the `/session-events` skill is not installed beside this one.
- **Do:** run the install the line names, then the command again.

**The daemon stops on its own about two hours in, the session still running**

- **Means:** the harness's cap on a background task. The `/session-events` skill's page owns the entry.
- **Do:** start it again with the same command. The saved targets carry on.

**A `trouble` event after three failed polls**

- **Means:** gh, the network, or GitHub refused three polls in a row, and the line is the `/session-events` skill's. `gh auth status` is the first check.
- **Do:** fix what the daemon log names. A stale token needs `stop` and a fresh start, since the daemon inherited the session's.

**A `trouble` event: CI settled with no run of a gate**

```text
PR owner/repo#12: CI settled on 1a2b3c4d5e6f with no run of checks; check the workflow name
PR owner/repo#12: no checks on 1a2b3c4d5e6f after 2 polls, so no run of checks; check the workflow name
```

- **Means:** the gate ran on other heads and not on this one, or was taken as given. The second line is a head with no checks at all after two polls.
- **Do:** `watch` again with the gates that run on this head. Never read the rollup as green.

**A `trouble` event: not readable**

```text
PR owner/repo#12 is not readable; unwatch it or check access
```

- **Means:** the PR or branch answers null: deleted, renamed, or no access.
- **Do:** `unwatch` it, or fix the access.

**A `trouble` event: 3 reads failed**

```text
PR owner/repo#12: 3 reads failed; read the daemon log
```

- **Means:** this one target's detail or paged suites read failed three polls in a row while the repository read kept answering.
- **Do:** read the daemon log. The target is retried every poll, and the counter resets on a success.

**A `trouble` event: more activity than one read follows**

```text
PR owner/repo#12: more activity than one read follows; open the PR
```

- **Means:** one stream of the detail read, the issue comments, the reviews, or one thread, paged back ten pages without meeting an activity it had already seen, and stopped there. Older activity in that stream is not reported, and the daemon log names the stream.
- **Do:** open the PR and check that stream for activity the read may have missed.

**A red line with workflow names only**

- **Means:** the failed-jobs read failed. The verdict stands.
- **Do:** `gh run view <id> --log-failed` on the run URL's id.

**`gh` missing**

- **Means:** `daemon` polls fail from the first.
- **Do:** install and authenticate the GitHub CLI. Until then, report the push with the PR URL and never silently skip the watch.
