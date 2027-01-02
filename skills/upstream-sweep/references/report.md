# The Report and the Brief

The shape the sweep's report takes, and the brief each per-repository thread gets, once the owner says go. Both follow the `/writing-style` skill; the report is read by the owner, the brief by a cold agent.

## The Report

One table, the actions numbered and ranked, the forks, one scope line. Names and rows below are invented, in the shapes the specimen on [`SKILL.md`](../SKILL.md) shows.

```markdown
## Upstream, closed since 2026-12-01

| upstream         | item    | closed | fix ships in               | what we run | action                      |
| ---------------- | ------- | ------ | -------------------------- | ----------- | --------------------------- |
| octo-org/widgets | #12 PR  | Dec 20 | v2.0.0 (contains it)       | v2.0.0      | 2: delete the dotfiles step |
| octo-org/gadgets | #7 PR   | Dec 18 | 1.4.2 (named in notes)     | 1.4.2       | none, pin already bumped    |
| octo-org/lamps   | #3 PR   | Dec 16 | v4.0.1-beta2 only          | 4.0.0       | carry: mark --waiting       |
| octo-org/tools   | #9 PR   | Dec 10 | superseded by #10, shipped | 1.4.4       | record: fork branch 1 ahead |
| octo-org/widgets | #20 iss | Dec 19 | v2.0.0 (contains it)       | v2.0.0      | with #12                    |

## Actions

1. **dotfiles, laptop:** delete the workaround step at `scripts/setup.sh:41`; widgets#12 shipped in v2.0.0, which we run.
2. **home-config, home server:** nothing; gadgets#7 is in 1.4.2 and the pin moved last night.
3. **fork example-user/tools, GitHub:** nothing deleted; branch `fix-port` is 1 ahead of a superseded change, yours to drop or keep.

## Forks

| fork                 | branches | 0 ahead | action                                     |
| -------------------- | -------- | ------- | ------------------------------------------ |
| example-user/widgets | 17       | 17      | delete 16; `main` is the default and stays |

Scope: account searched, window Dec 1 to Dec 24 18:40 in the owner's zone, code search throttled after item 4, thread search blind (the transcripts answered instead).

Once accepted: `upstream-sweep.mts mark 2026-12-24T18:40:12-05:00 --waiting octo-org/lamps#3`
```

- **Dates in the owner's zone.** The script prints them in the process's time zone; the report keeps them so.
- **"What we run"** comes from the `repo` command or the machine, never from the `upstream` command alone.
- **The scope line** names the account searched (as "the account", never the login), the window, and every blind instrument with the one that answered instead.
- **No PII:** the login is read at run time and never written; paths as `~`; the report carries no usage figures.
- **The mark line** closes the report: the time the run's mark line named, its start or its `--until`, and `--waiting` for each row whose action is carry, with the earlier halves' waiting rows too when the run was a later half of a split window. A run whose search hit its cap offers no mark: the report then closes on the two halves its block named, and the sweep goes on with them.

## The Brief, Per Repository

Launched only on the owner's word, one thread per repository, on that repository's own project and machine, with no workspace strategy. The thread makes its own worktree inside its checkout. The brief carries everything; the thread has no other context.

```markdown
Repository: <name>, on <machine>. Work in a worktree you make under `.worktrees/` inside this checkout, never a tree the orchestrator hands off.

## Why

<upstream owner/repo#N>, "<title>", closed <date>, merged into <base>, ships in <tag> (<contains it | named in notes>). We run <version> (<where that pin lives>). <One sentence: what the item retires or unlocks here.>

## Files

- `<path>:<line>`: <the workaround, doc line, or pin, quoted>

## Do

1. <the change, one line>
2. <the test or check that proves it>
3. <bump the pin or the upstreams.yml line, when the action is adopting a release>

## Standing lines

- Trigger check first: open the skills and memories that fire for each step, and say which you skipped and why.
- Cross-model review before every commit, through the orchestrator's delegation where one runs (the /rubber-duck-review skill; the owner's memory names the reviewers).
- Watch the PR with the /watch-github daemon; the orchestrator's own watch beside it, never instead.
- The PR body per the /pr-and-issue-discipline skill: a draft, the real capture, under the cap, no PII.
- End of task: leave the worktree, retire what the task owned per the /worktree-hygiene skill, sweep what you scattered.
```

The brief names the upstream facts and the exact files, so the thread never re-derives the sweep. A thread that finds the file moved reports it; it does not widen the task.
