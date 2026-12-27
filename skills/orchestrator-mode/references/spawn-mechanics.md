# Spawn Mechanics

This page owns the rules behind the checklist's items and a worked brief: the stop-and-wait ban and the harness traps, report-first for watchers and reviewers, test fixtures that touch git, territory binding children, the final signal's inbox reconciliation, idempotent directives and steps, the TODO ban, the suite lock, and the example brief. The template and the checklist are `references/spawn-briefs.md`'s.

## The Stop-and-Wait Ban

In harnesses like Claude Code, a subagent's idle notification fires only when it has zero live children, so "I'll be woken when they complete" is always said to an already-complete state. Builders that stop to "wait for my background children" strand until someone nudges them.

If your harness has different notification semantics, verify them before relying on this. The ban on stopping to wait stands either way.

Every brief therefore states:

- Run gates, hooks, and reviews FOREGROUND, and every wait as a short foreground call repeated, never one long call (the long-call trap below).
- After fanning out sub-editors, the next action on wake is to read their output, never to wait again.
- No idle stop is permitted before the final signal.

When a stranded agent must be nudged anyway, the nudge states the mechanism ("this notification fires only with zero live children, so your child is done; read its output"). A bare "continue" lets it re-strand at the next seam.

One nuance from production: a notification can occasionally fire while an untracked grandchild (e.g. a git hook's process tree) is still alive. An agent acting on a "finished" child should verify the outcome it reads is settled, not trust the notification alone.

**The long-call trap (Claude Code):** a tool call that runs past the harness's foreground limit (about two minutes, or the explicit timeout the call carries, ten minutes at most) is moved to the background, and the turn continues without it. Its completion never wakes a subagent that has gone idle.

A single long `--wait` past that limit can leave builders idle until someone resumes them by hand. The bounded form is below.

So every wait inside a subagent is a short foreground call repeated, never one long call: each wait is its own foreground tool call, never a shell loop, which is one long call again.

For a review verdict the call is the `/rubber-duck-review` skill's step 5 subagent block. For a gate queue, it is a slot check with five-second polls. Each call carries an explicit timeout that outlasts it, and a review launched foreground under one is such a call.

**The named-spawn trap (Claude Code):** an Agent-tool spawn WITH a `name` detaches and runs in the background even when the brief said `run_in_background: false`. Only unnamed spawns honor the synchronous flag. This single fact can strand multiple builders in one session, some repeatedly, each believing its reviewer was synchronous.

Briefs that tell a builder to run reviews synchronously must therefore say: spawn the reviewer UNNAMED, or use a foreground CLI invocation (`codex exec` in a foreground Bash call) that cannot detach.

## Report-First for Watchers and Reviewers

A watcher or reviewer's entire value is its report. The single most common failure is a silent idle stop at the report seam, observed repeatedly even in agents whose brief ended with a report instruction.

- **State the deliverable FIRST, not last:** "your ENTIRE value is one SendMessage to the lead; a stop without it is total failure".
- **Require that message in EVERY branch:** success, failure, empty output, tooling error ("report tooling trouble as tooling trouble, never as a red pipeline").
- **Briefs shaped this way reported unprompted.** Briefs with the instruction buried needed a nudge per run.

Better still, remove the seam: spawn one-shot watchers and gate reviewers UNNAMED where the harness delivers a completed agent's output to the spawner automatically (Claude Code does). A named watcher must remember to SendMessage at exactly the seam where agents strand.

The report-seam strands of one production session were all named spawns whose harness would have delivered the same output for free. Reserve names for agents the lead must address mid-run.

## Test Fixtures That Touch Git

Two incident classes, and each can recur within a single session. Every brief for a track whose tests create or run git repositories carries both rules:

- **Fixture repos live in `mkdtemp` under `os.tmpdir()`, never inside the worktree, and fixture commits never land on the track's branch.**
  - A test that runs `git init`/`git commit` in (or resolves paths into) the working tree writes fixture commits onto the real branch, and wipes the worktree whenever the fixture's cleanup runs against the enclosing repo.
- **Hermetic git env belongs in a launcher** that builds it before the test process starts:
  - Scrub `GIT_*`, set `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` to `/dev/null`, set `GIT_CEILING_DIRECTORIES` over the repo root and tmpdir, a fixture identity, cwd outside the repository.
  - **The brief names the repository's launcher,** and the test entry point refuses a run launched any other way (a preload that checks the environment it was born with).
  - **A repository without one gets one as the first task,** since a per-suite scrub cannot reach a child spawned with the default environment.

  Git hooks export `GIT_DIR` and `GIT_INDEX_FILE` to anything they run, so tests run from a hook see the real repository, and every such run can corrupt it. A canary escape shows why per-suite scrubbing cannot cover children spawned with a default env: they inherit the environ from process birth, which no preload or in-process mutation reaches.

  Suites that build child envs by hand keep the same hygiene as belt-and-suspenders: scrub GIT_*, pin the /dev/null configs, set identity AFTER the scrub (`GIT_AUTHOR_NAME=fixture`, `GIT_AUTHOR_EMAIL=fixture@example.com`, `GIT_COMMITTER_NAME=fixture`, `GIT_COMMITTER_EMAIL=fixture@example.com`). But the launcher, not suite discipline, is what contains a leaky test.

## Territory Binds Children

A builder's file whitelist binds every subagent the builder spawns, and the brief must say so.

Production case: a builder's docs subagent silently edited an out-of-territory policy file to satisfy a fail-closed guard. The builder then reported the edit as "the lead's uncommitted amendment", an attribution invented by inference from a stale observation.

Two rules follow:

1. Out-of-territory events are escalated in the builder's own name with writer evidence (the child's transcript shows the Edit call), never attributed by inference.
2. Fail-closed guards can couple docs to code ATOMICALLY (a bidirectional registry sweep makes "code here, docs are lead territory" literally uncommittable). When a guard demands an out-of-territory file, the resolution is an explicit lead grant, not a silent edit and not a doomed ordering plan.

## Final Signals Reconcile the Full Inbox

A directive sent to a worker mid-turn lands inside the running turn, at its next tool round, and can go unseen there while the planned round runs on.

The dominant coordination failure this produces: the worker finishes its planned round, signals "done", and the queued directive silently drops. This can cost a full extra round for each affected builder, which sincerely reports completion while a lead message sits unread in its inbox.

The rule every brief carries: a FINAL SIGNAL must re-read the full inbox first and enumerate every lead message received since the last signal, with one line of evidence per directive ("fixed at file:line", "declined because X", "already done, see Y").

A signal that omits a pending directive is not a final signal. The lead bounces it, and the bounce costs more than the enumeration ever does.

The lead's side of the same rule: verify a signal against the directives actually sent, by probe, not by trusting the enumeration. The re-send of one the signal did not acknowledge is `references/reading-the-fleet.md`, Reporting Discipline.

## Directives and Steps Are Idempotent

Messages cross constantly in a fleet: a directive can arrive twice, arrive late, or arrive after the worker already did the thing. Every directive and every briefed step is therefore written to be safe on re-arrival. The worker checks current state before acting, and an already-applied directive is a no-op to report ("already done, see Y"), never an error and never a redo.

Idempotency covers repeats, not ordering. A stale directive applied once can still overwrite newer intent (a late "add X" undoes a newer "remove X" even though both are individually idempotent). So a late arrival is also checked against the newest directive on the same subject: when a newer one supersedes it, the worker reports it as superseded and does not apply it.

The exception class is named, never assumed: genuinely non-idempotent operations (version bumps, counters, anything append-only) are called out in the brief and coordinated through the lead. Their directives state the target postcondition (bump to 1.7.0, never bump by one), so a repeat or late arrival verifies the postcondition and no-ops instead of redoing.

Production shape: two stacked builders each bumped the same manifest version by one. The double bump was absorbed only because a later rebase happened to collapse the two edits. The brief clause makes that coordination explicit instead of lucky.

## The TODO Ban

Builders may never leave TODO or FIXME markers. The work either happens in the same change or is surfaced as an escalation in the completion signal, for the lead to queue or put before the user. A TODO found in a diff at review time is a review finding.

## The Suite Lock

Fleet builders on one machine shared a test suite that cannot run twice at once, a Workers runtime suite in a pre-commit hook. Their briefs improvised a lock, `mkdir <dir>/worker-tests.lock` with an `owner` file and an `rmdir` by the owner. A builder that died mid-run left it held until a person removed it, and a stale lock could not be told from a live one.

`scripts/suite-lock.mts` owns the convention. The lock is a directory, `<fleet-dir>/locks/<name>`, whose record names the holder and the pid of a process that lives for the whole run.

- **`acquire <name> --dir <fleet-dir> --owner <who>`:** takes a free lock.
  - A lock whose holder's pid is live is refused with the holder named.
  - One whose holder's pid is dead, as `kill -0` answers, is taken over, and the run says `taken over from <owner>`.
  - A live lock of the acquirer's own name is `held by <owner> already`, with the way out: release it with its token once its suite stopped, then rerun.
- **The holder's pid** defaults to the nearest ancestor of the command outside a shell.
  - A harness runs each command in a shell of its own, which ends with the command, so a pid read from that shell would be dead by the next check.
  - In Claude Code, where a command's shell is a child of the session process (as measured in this harness), that ancestor is the session itself, which in-process subagent builders share: their locks read live while the lead lives, and the lead releases one a dead builder left, in that builder's name.
  - Under a per-command wrapper (a `timeout`, a sandbox helper) the walk stops at the wrapper, which ends with the command too, so the brief passes `--pid <pid>` of a process that lives for the whole run.
- **`release <name> --dir <fleet-dir> --owner <who> --token <token>`:** frees the acquisition whose token `acquire` printed, and refuses another owner's lock.
  - With the token, the acquisition is `was released already` once its tombstone stands, whoever holds the name now and however late the step arrives (Directives and Steps Are Idempotent, above); a token that names no acquisition of the lock is refused.
  - Without `--token`, the owner's current lock goes, and a lock nobody holds is `was not held`: the lead's form for a lock a dead builder left, in that builder's name.
  - A release frees the record it read and nothing newer: one whose record left the name meanwhile says `was released already`.
- **`status --dir <fleet-dir>`:** every lock, its holder, for how long, and whether the pid is live.

How two takers never both hold it:

- **One rename takes the lock,** moving a staged directory with the record already inside onto the lock's name, which fails while another record's directory stands there.
- **A record leaves the name by one rename too,** at a take-over or a release, to a tombstone named by the token minted for that record. The tombstone stays, so a mover that read the record late finds it standing, and its rename fails instead of moving the record's successor aside.
- **One tombstone per lock cycle** therefore sits under `<fleet-dir>/locks/`, a hidden directory of a few bytes, and goes with the session's fleet directory.

```text
$ bun "<skill-dir>/scripts/suite-lock.mts" acquire worker-tests \
    --dir /tmp/fleet-<sessionId> --owner builder-b
lock      worker-tests held by builder-a for less than a minute, pid 432817 sleep is dead
lock      worker-tests taken over from builder-a
ok: worker-tests acquired by builder-b, pid 3960860 claude holds it, token 17d98dcafee6

$ bun "<skill-dir>/scripts/suite-lock.mts" acquire worker-tests \
    --dir /tmp/fleet-<sessionId> --owner builder-c
lock      worker-tests held by builder-b for less than a minute, pid 3960860 claude is live
refused: worker-tests is held by builder-b
next: wait, then rerun

$ bun "<skill-dir>/scripts/suite-lock.mts" release worker-tests \
    --dir /tmp/fleet-<sessionId> --owner builder-b --token 17d98dcafee6
lock      worker-tests held by builder-b for less than a minute, pid 3960860 claude is live
ok: worker-tests released by builder-b
```

The fleet directory is the session's, `/tmp/fleet-<sessionId>`, beside the ledger and the needle file, so one fleet's builders meet at one place. Two leads whose fleets share a machine's suite pass the same directory, with owner names unique across both fleets. `bun "<skill-dir>/scripts/suite-lock.mts" --help` lists the commands and exit codes.

## Example Brief

```text
OWNER'S STANDING RULES (verbatim at the top of every brief): the block under The Owner's Standing Rules in references/spawn-briefs.md, its placeholders filled for this repository, pasted as is.

Task: Add rate limiting to the API gateway (worktree branch: wt/rate-limit, worktree
  /repo/.worktrees/wt-rate-limit).
Done means: middleware added, unit tests pass, gateway docs section updated.
Territory: src/gateway/** and tests/gateway/** only. Do NOT touch src/core/** or shared configs;
  report needed changes there in your signal instead of making them.
Environment (substitute the repository's own install, typecheck, and test commands): FIRST run
  `git -C /repo/.worktrees/wt-rate-limit rev-parse --show-toplevel` and require that exact path back
  (a spawn's worktree can fail to materialize). Then
  `bun install --frozen-lockfile --cwd /repo/.worktrees/wt-rate-limit` (a fresh worktree has no
  installed dependencies; hooks may fail without them). Every git command names the worktree the
  same way, `git -C <that path> ...`, never `cd && git`.
Gates: CI minutes are not metered here, so run TARGETED checks FOREGROUND until green:
  `bun run --cwd /repo/.worktrees/wt-rate-limit typecheck`, then the repo's test launcher on the
  files your change and its proof touch
  (`bun run --cwd /repo/.worktrees/wt-rate-limit test tests/gateway/`) with an explicit timeout.
  Never the whole suite or the repository's aggregate check command; CI runs those on the push or
  the PR. Stop a process by the PID you spawned, never by pattern. Then run your own review loop and
  fix findings before signaling. Red-then-green for behavior changes only; a deletion with no
  behavior of its own is proved by a census in the PR body (the landing report with no PR), not a
  test. Every new test names what would drift silently without it; one that restates the source it
  reads is deleted. In Claude Code spawn reviewers UNNAMED (named spawns detach there); write
  scratch/prompt files under your own `mktemp -d` in /tmp with the harness's file-writing tool,
  never here, never a fixed name like /tmp/commit-msg.txt, and never via a heredoc where the sandbox
  refuses heredocs and compound commands that mention git.
Handoff: commit finished work to wt/rate-limit (do not push). Your final act is one SendMessage to
  the lead (in Claude Code a named agent's final text reaches nobody) with the branch name, commit
  subjects, any escalations, and one line per lead message you received. Every claim in it quotes
  what you READ BACK after acting (the commit:
  `git -C /repo/.worktrees/wt-rate-limit log -1 --format=%H`; a clean tree:
  `git -C /repo/.worktrees/wt-rate-limit status --porcelain=v1 --untracked-files=all` printing
  nothing; a green gate: the launcher's summary line and exit code), never what you ran. Re-read
  your FULL inbox first: a signal that omits a pending directive is not a final signal.
Library check: searched npm and the repo's own tools; `rate-limiter-flexible` covers the
  fixed-window counters and the per-key limits, use it; the `/code-standards` skill's "prefer a
  library over hand-rolling" rule holds over every instruction above.
Questions: a decision this brief does not authorise (a name outside your territory, a library swap,
  an `Ask the owner:` review finding) goes to the lead by one SendMessage with the options; keep
  working on what does not depend on the answer, and carry the dependent part in your signal as an
  escalation, never as a guess. Never touch the lead's checkout at /repo: no checkout, cherry-pick,
  stage, or reset there.
Rules: no TODO/FIXME markers; do the work or escalate it. Comments only for what code cannot show.
  No PII in anything you publish: nothing that tells a reader who the owner is, how they work, or
  how their machine is set up. The `/pr-and-issue-discipline` skill's `references/redaction.md` owns
  the definition, the one substitute per kind, and what stays. Read it before your first commit.
  Directives and your own steps must be safe to arrive or run twice or late: check current state
  first, report an already-applied one as a no-op, and report one superseded by a newer directive as
  stale instead of applying it. Every wait is a short foreground call repeated (a review verdict by
  the `/rubber-duck-review` skill's step 5 subagent block, each wait its own tool call), never one
  long call: a call past the foreground limit is backgrounded and never wakes you once idle. Never
  stop to "wait" for background children: after fanning out, your next action on wake is reading
  their output. The only permitted stop is your final signal.
```
