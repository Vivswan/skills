# Fleet Monitor

The fleet monitor is one role with two instruments (One Role, Two Instruments below). The default is `scripts/fleet-events.mts`, this skill's source for the `/session-events` skill's daemon: the lead's session starts it once as a background task and subscribes itself, and from then on every alert in the fleet arrives as a message, and every note lands in the daemon's events log.

This page owns the role: what the daemon says and what it cannot see, and the monitor subagent's brief. The judgment and instruments that stay the lead's are on the three pages The Judgment Layer, at the end, names. The `/session-events` skill's page owns the envelope, the files, and the two-hour cap.

Two commands: the daemon, once per session as a BACKGROUND task, then the watch of this session's subagents plus the worktree reading.

```bash
bun "<skill-dir>/scripts/fleet-events.mts" daemon
bun "<skill-dir>/scripts/fleet-events.mts" watch session --repo <root>
```

`<root>` is an absolute path: a relative `--repo .` is a usage error, exit 2.

The lead goes back to work. Some polls later, unasked (the opening tag is one line there, wrapped here, and the session id in the path is cut):

```text
<cross-session-message from="uds:/run/user/1000/session-events/4242.fleet-events.sock"
  from-name="fleet-events" from-mode="bypass">
agent builder-a: stuck 32 min on Bash
file:///home/user/.claude/projects/-repo/0f3c7e2a-.../subagents/agent-0a1b2c3d4e5f6a7b8.jsonl

worktree feat/parser: idle 4 polls after work
file:///repo/.worktrees/feat-parser
automated notice from fleet-events, no reply needed
</cross-session-message>
```

Under the daemon no turn is spent on "nothing changed yet", and no subagent sweeps. A message carries only what needs the lead's judgment. A start, a head move, a retraction is a note in the events log, read with `wait`, and `status` lists the alerts standing under each target.

The daemon is per session: a new wave needs no new monitor, and it exits with the session.

The arguments of `watch`:

- **`session`:** this session's transcript and subagents directory, found by `CLAUDE_CODE_SESSION_ID` under `projects/` in Claude Code's config dir, `CLAUDE_CONFIG_DIR` or else `~/.claude` (the cwd's project tried first).
- **`/abs/<sessionId>`:** an absolute session directory, for another session's fleet.
- **`--repo <root>`:** adds the worktree reading of that repository for every worktree no agent claims, by sidecar or by its own commands.
  - Its rows are what `sweep.mts` prints for them, every poll (`references/reading-the-fleet.md`, The Sweep, names the two differences).
- **`--quiet-after <minutes>`:** how long an open turn with nothing pending stands before it is stuck (default 10).

The transcript reading is incremental: each poll reads what an `agent-*.jsonl` gained since the last. The interval is 60 s while something moves, backing off to 300 s. `bun "<skill-dir>/scripts/fleet-events.mts" --help` lists the commands, flags, and exit codes.

A restarted daemon carries on from the state it saved. A reading in any other shape, another version's included, starts the target over: every transcript is read again, and what stands is said once more. When what `watch` was told is unreadable too, the poll fails and the log says to `watch` the target again.

An agent leaves the watch by its name, the way a target does. Pass its name from the event texts, or its agentId:

```bash
bun "<skill-dir>/scripts/fleet-events.mts" unwatch agent:builder-a
```

```text
$ bun "<skill-dir>/scripts/fleet-events.mts" status
    reading: agents 12, unclaimed worktrees 3
    removed: builder-a
    agent builder-b: stuck 40 min on Bash
```

Its alert leaves `status`, and nothing more is said of it while its transcript is still: a parked worker, or an alert already judged. Once the transcript moves, the agent is watched again and judged afresh.

- **A name several agents carry** removes each of them. The agentId removes that one.
- **Its files are still read:** it keeps its worktree claim, and a read of them that fails is `fleet:` trouble as for any agent.
- **An alert on its parent stays:** `stuck on agent <child>` is the parent's alert, so `unwatch` the parent too.

## One Role, Two Instruments

The fleet monitor is a role: watch the fleet, and report each transition with how long the state behind it has held. It judges nothing, so every call and every action stays the lead's.

- **The `fleet-events` daemon** reads a session's agent transcripts, plus the worktrees with `--repo`, under a Claude Code lead.
  - The pick: the default wherever there is a session to read.
  - File-sink mode (`--id <name>` in its `--help`) changes only the delivery: every poll still reads a session transcript.
- **The monitor subagent** reads the sweep's worktree rows, plus the ledger, under any harness, any worker: Codex, Copilot, a human.
  - The pick: the fallback wherever there is no session to read.
  - For workers without a Claude transcript its rows are the whole reading.

Both say what moved and for how long, and `references/reading-the-fleet.md` reads the same row fields either way. The daemon's events are What Arrives, and the subagent's brief is The Monitor Subagent.

## What Arrives

Each event is one line and its `file://` URL. An alert is a message, inside the `/session-events` skill's envelope: never reply to one. A note is a line in the events log alone, read with `wait`.

`status` opens each target with what it reads (`reading: agents 12, unclaimed worktrees 3`), then the agents taken off the watch (`removed: builder-a`), then lists the alerts in force. The count is the agent transcripts the session holds now, a named teammate's included, and every poll reads each. With no `fleet:` trouble below it, an agent with no alert is read, never unseen.

Every text is names, tool names, counts, durations, shas, and paths, and nothing an agent wrote or read is in a message: the URL is where to read it.

A state is said once on entering and once on leaving. A stuck or idle alert is repeated as its duration doubles (10, 20, 40, 80 minutes; 2, 4, 8, 16 polls), three times at most, then held in silence until it clears. `fine again` and `active again` are the retractions, and they are notes.

Each entry below is the line as it is said, its level and kind, then what the lead judges.

**`agent <name>: stuck 32 min on Bash`** (alert, `agent`)

A pending call older than its own `timeout` plus ten minutes, or than thirty with no timeout of its own: a long command, or a permission prompt. The transcript shows the two the same.

**`agent <name>: stuck on agent <child>, <child> last moved 31 min ago`** (alert, `agent`)

A child, foreground or background, whose own transcript has been still for thirty minutes. A moving child is never stuck, however long the parent waits.

**`agent <name>: stranded, job <id> ended with no notice`** (alert, `agent`)

The job's output file under the harness's tasks directory ends with its exit line, the transcript carries no notice for it, and the agent is idle: its turn ended, or an open turn has been still past `--quiet-after`. A running agent gets the notice at its next tool round, so its ended job is no alert, and one that runs again under the alert is `fine again`.

A job whose own last line spells that footer reads as ended too: open the file. The harness holds an idle teammate's job notice until its next input, so message the agent.

**`agent <name>: stuck 12 min mid-turn, nothing pending`** (alert, `agent`)

Past `--quiet-after`: a stall, or a worker composing a large edit. `references/reading-the-fleet.md`, Priors at the Quiet Seams, carries the base rates.

**`agent <name>: ended 7 min ago, no signal reached the lead`** (alert, `agent`)

Past a five-minute grace, the agent is still running in the child map of whoever spawned it (the lead's for the lead's own children), or nobody the fleet read spawned it: a report never sent, or a wait on a message the lead owes.

**`agent <name>: ended 7 min ago, report received`** (note, `agent`)

The idle notification or the task notice arrived. Nothing to do. The same note when the transcript left the turn open: the harness omits the final stop reason when a hook closes the turn, and a fork whose notice the lead holds is finished, never stuck.

**`agent <name>: started`** (note, `agent`)

Nothing yet.

**`agent <name>: stopped by the lead`** (note, `agent`)

The stop landed.

**`agent <name>: shut down on request`** (note, `agent`)

The agent approved a shutdown request, and Claude Code ends a teammate's process inside that call. The approval never gets a result: it is the agent's last call, never a stuck `SendMessage`. Nothing to do.

**`agent <name>: fine again`** (note, `agent`)

The alert on it is void.

**`agent <name>: ended 5760 min ago, long before this watch`** (note, `agent`)

A turn that had ended more than a day before the daemon first judged it (the first poll of a watch over an old session, a transcript first seen): history, said once, never an alert. Nothing to do.

**`agent <name>: still 5760 min, long before this watch`** (note, `agent`)

A stuck call, a still child, or a stall already a day old when first judged: the same history. One that crosses the day under the watch was judged fresh and stays an alert. A history agent that moves again is judged fresh from then on.

**`worktree <branch>: idle 2 polls after work`** (alert, `idle`)

A worktree no agent claims by sidecar or by its own commands, with no worker process lsof could read and no dirty-tree change, after a worker or a change was seen there earlier in this watch. One where nothing ever worked never says it. The liveness line for a Codex or Copilot worker, and expected on a parked worker, per the ledger.

**`worktree <branch>: tree at HEAD shrank from 130 files to 3`** (alert, `wipe`)

A commit on top of deleting the repo reads normal on every other reading. The tree is read before the track lands.

**`worktree <branch>: head moved to <sha7>`** (note, `head`)

The `sha` field is the new head. Content claims about the track are re-verified on it at its report.

**`worktree <branch>: active again`** (note, `active`)

The idle ended: a worker is in the tree or the dirty tree changed.

**`worktree <branch>: gone`** (note, `gone`)

Discovery no longer lists it: a landed track swept, or a removed worktree. The `sha` field is its last head.

**`fleet: <reason>`** (alert, `trouble`)

The daemon could not take a reading: tooling trouble, never a quiet fleet. `cannot read job output` names a tasks directory that is not there, so no job can strand: one swept away, or a saved root the harness does not write, which `watch` run again replaces. The `/session-events` skill's line after three failed polls is the same kind.

**`fleet: reading restored`** (note, `restored`)

The reading that failed is back, and it covers the processes lsof could read: a sandboxed worker it cannot read is invisible, so its worktree can idle beside it.

A worktree an agent claims is not read at all: the transcript says everything the tree could, so its commits, idleness, and removal produce no line. A claim is a sidecar naming the worktree, or a tool call of the agent's naming its path in the input (never a result), or the lead's, for 30 minutes after its last command there. The main checkout is never claimed by command.

Paths compare by their real form, so a worktree named through a symlink (`/tmp/...` for git's `/private/tmp/...` on macOS) is claimed.

What stays the lead's, by hand: content claims through `probe.mts`, standing state in `ledger.mts`, the PII grep at each builder report and at each landing gate, `baseline.mts` at landings, and every nudge and directive. Codex and Copilot workers write no Claude transcript, so for them the daemon has only the worktree reading, the rows a monitor subagent sweeps, by the same reader (`references/reading-the-fleet.md`, The Sweep, names the two differences).

The instruments live in this skill's `scripts/`. `fleet/git.mts` and `fleet/processes.mts` are the worktree readings the daemon and `sweep.mts` share.

Runtime: bun. `baseline.mts` needs it, since on first run it bundles its one dependency, `diff`, into the skill's `.build` folder. `sweep.mts`, `probe.mts`, and `ledger.mts` also run on Node 24.3+.

## The Monitor Subagent

The fallback instrument is one subagent whose only job is watching the rest of the fleet. It wakes on a timer, runs the sweep, reads the ledger, and reports to the lead. One report, with the worktree names and shas as examples:

```text
sweep 14:20, ledger re-read, needles grep run on every moved head

| worktree    | head         | transition                                  | held since |
| ----------- | ------------ | ------------------------------------------- | ---------- |
| feat/parser | 1a2b3c4d5e6f | head moved, PII script exit 0               | 14:19      |
| feat/docs   | 9f8e7d6c5b4a | no worker process, tree still, 2 sweeps     | 14:10      |
| fix/ci      | 0f1e2d3c4b5a | parked by design per the ledger, no event   |            |

ack: directive 14:12 "hold feat/docs silent" is flag 3f9a in the ledger
```

Transitions only, two observations before any flag (`references/reading-the-fleet.md`, Reading a Sweep), nothing an agent wrote quoted, and every lead directive acknowledged. A sweep with no transition to report and no directive to acknowledge sends nothing.

What the brief names, so the monitor never hand-rolls a probe:

- **`scripts/sweep.mts <repo-root>`**: the periodic sweep, one invocation per wake, read per `references/reading-the-fleet.md`, Reading a Sweep.
- **`scripts/probe.mts`**: every content claim, never a raw grep (`references/lead-instruments.md`, Content Claims).
- **`scripts/ledger.mts <file>`**: the standing state, re-read every sweep before any flag (`references/lead-instruments.md`, Standing States).
- **`scripts/baseline.mts`**: pinned copies at landings (`references/lead-instruments.md`, Pinned Copies).
- **The needle file at `NEEDLE_FILE`** (`/tmp/fleet-<sessionId>/needles.jsonl`): the grep on every sweep where a row's `headSha` moved.
  - The subagent has no builder report to hook on, so for it the moved head stays the trigger (`references/under-either-gate.md`, PII at Every Report and Landing).
- **The cadence**: every 5 to 10 minutes, a scheduled wakeup where the harness offers one (Claude Code's cron tool), a sleep loop otherwise.
  - Each sweep is one script invocation built to the Probe Cost budget (`references/reading-the-fleet.md`), so the bound is noise, not load.

The reporting rules that are the monitor's:

- **Report at the seam where agents strand.**
  - The brief states the report as the deliverable first and requires it in every branch, per `references/spawn-mechanics.md`, Report-First for Watchers and Reviewers.
  - The monitor is named because the lead addresses it mid-run.
- **An unacknowledged directive is undelivered**, so the monitor acknowledges every lead directive in its next report.
  - The brief's line is `references/spawn-briefs.md`, item 11, and the lead's half, re-send or write it to the ledger, is Reporting Discipline's (`references/reading-the-fleet.md`).
- **A flag is a question, never a verdict**: "no tree activity since 14:10; you will know whether its signal arrived".
  - The lead holds whether the turn is open and whether a message landed (`references/reading-the-fleet.md`, Priors at the Quiet Seams), and a worker's claim is forwarded with its read-back or as a claim (Reporting Discipline, the same page).
- **When messages cross, answer "already sent at 14:20"** rather than staying silent. Silence reads as an unmet obligation, and crossings can recur within a shift.
- **The stand-down is the one directive the lead does not wait on.**
  - An idle monitor reads its inbox only when it next runs (in Claude Code, at its next tool round), so a stand-down can sit unread for 20+ minutes while the lead waits for an acknowledgement that cannot come.
  - Once the fleet is landed, the lead sends it for the record and stops the monitor directly (Claude Code's TaskStop).
- Reporting Discipline's narration and retraction rules (`references/reading-the-fleet.md`) bind the monitor's reports too.

The boundary: the monitor reads worktrees, never transcripts. A Claude Code worker's stuck calls, stalls, and ended turns live in its transcript, so for those workers the daemon's agent lines are the better instrument, and a lead who can run both runs the daemon.

The subagent is per FLEET: when a monitor has stood down and a new wave of workers spawns later in the same session, a fresh monitor spawns FIRST, same as at session start, pointed at the prior monitor's ledger for continuity.

## The Judgment Layer

Every mechanical trap those scripts retire is deliberately absent from these pages: self-matching greps, zsh word-splitting and glob aborts, the missing `timeout` binary on macOS, fragile hand-grepped token checks, counts standing in for the sets they approximate. A trap folded into a tested script cannot re-fire. Keeping its prose recipe around only invites hand-rolling the probe again.

What remains is the judgment layer: what the readings mean, when to act, and what the daemon cannot see. Every rule on these pages comes from a false conclusion caught in production. Do not simplify them away, and do not hand-roll shell probes around the scripts: when a reading is missing, extend the script.

The measurement rules that are not monitor-specific live in the `/verify-with-controls` skill: evidence-or-error probes, positive and negative controls, suspecting the instrument, postconditions over logs, the look-then-send re-measure. These pages keep their monitor-specific instantiations and wiring.

Each script lists its commands, flags, and exit codes on `--help` (`bun <skill-dir>/scripts/<script>.mts --help`), and the script is the source where the prose around it disagrees.

- **`references/reading-the-fleet.md`:** The Sweep, Probe Cost, Reading a Sweep, Priors at the Quiet Seams, Reporting Discipline.
- **`references/lead-instruments.md`:** Content Claims: probe.mts, Standing States: ledger.mts, Pinned Copies: baseline.mts, Verifying a Landing.
- **`references/under-either-gate.md`:** PII at Every Report and Landing, beside the gates that hold under either landing mode.
