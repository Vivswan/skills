---
name: orchestrator-mode
description: Use when asked to act as orchestrator, orchestrate with worktrees, run a fleet of parallel subagents on multi-track work, or build and manage many PRs in parallel.
license: SEE LICENSE IN LICENSE.md
disable-model-invocation: true
metadata:
  author: Vivswan
---

# Orchestrator Mode

Run the session as a lead that delegates implementation to parallel subagents in isolated git worktrees. The lead keeps architecture, integration, and landings under its own control.

The sections below are the session lifecycle in order: interview, set up, keep parallel, review, babysit, land, sweep. A cold lead can run a session top to bottom from them. Mechanism lives in `scripts/` and `references/`, and this file carries the judgment and points there.

This skill is explicit-invocation-only: it loads when the user invokes it (`/orchestrator-mode` in Claude Code, `$orchestrator-mode` in Codex), not on its own.

## When to Apply

- "Act as orchestrator" / "orchestrate this with worktrees"
- "Run this as a fleet" / "fan this out to subagents"
- Building or managing several PRs in parallel, one worktree per PR
- A plan with several independent tracks that should build in parallel

## Roles

The lead owns architecture, overall consistency, integration, and long-term direction: specs, merges, gates. Everything else is delegated to focused subagents.

- **Review before integrating.** The lead personally reviews the maintainability-critical pieces: through its own review pass, read before landing, never by taking over a builder's work.
- **Stay responsive.** The lead never runs a long foreground task itself (a build, a test suite, a review, a watch).
  - The user may want to talk to the orchestrator at any moment, and a lead blocked inline cannot answer.
  - Anything long-running goes to a subagent or a background command, and the lead's own inline steps stay short.
- **Keep the documents the user reads.** The design page the user co-authors, the decisions log, and the proposal table are the lead's own writing, never a builder's.

## 1. Interview Before Fanning Out

Before creating the board or spawning anything, ask the user these in ONE message. Skip any the invocation already answered. Propose a default for each so a one-word reply suffices.

Confirm what the repo itself answers instead of asking open-ended: branch protection implies the landing mode, and CI config implies the gates.

1. **Landing mode**: the GATE, chosen once. Direct commits to the mainline (which branch?), or a PR before it?
   - With PRs, also settle WHO MERGES.

     The default (the user) and the two standing exceptions are defined in the `/pr-landing-discipline` skill. The lead merges only on the user's explicit delegation, when a merge queue owns the ordering, or under those exceptions.
   - A user delegating merges wholesale should be offered direct commits instead. Lead-merged PRs are direct commits with extra steps, worth keeping only where branch protection or a merge queue forces the PR mechanism.
   - Each track's BASE is not asked. It follows the dependency graph: the mainline for independent tracks, the dependency's branch for tracks building on unlanded content (see `references/landing.md`).
   - Infer the likely gate from branch protection, CONTRIBUTING docs, and recent history. When unsure, propose PRs (the safer guess on a protected repo).
2. **Isolation**: a worktree per builder (default), or everyone in the main checkout? A shared tree forces the unique-ownership rules in the `/worktree-hygiene` skill and caps parallelism to disjoint file sets.
3. **Boundaries**: anything out of scope or do-not-touch (directories, files, configs) beyond what the plan implies?
4. **Landing cadence**: land each track as it converges without further asks (the default), or pause for approval before each landing or merge? Either way the gates are unconditional: review-before-landing and the CI subscription run on every landing regardless of cadence.

## 2. Decompose, Board, Monitor, Builders

1. **Map the dependency graph first** and decompose to the smallest independent units.
   - Only truly independent tracks run in parallel, each in its own worktree by default (`isolation: "worktree"` in Claude Code, or plain `git worktree add`).
   - A shared checkout caps parallelism to disjoint file sets under the `/worktree-hygiene` skill's ownership rules.
   - One exception: a dependent track MAY build concurrently by basing on its dependency's branch (or the mainline plus an interface stub the brief names), accepting the restack and re-gate when the dependency moves. Mechanics in `references/landing.md`.
   - Give each agent an explicit file whitelist and do-not-touch boundary so branches merge without conflicts. When parts share files, they stay with one agent.
2. **Create the task board** (task list) from the decomposed tracks, one task per row. A running row names its agent, so a running row that names none is a stale board.
3. **Start the fleet monitor first**: one role, watching the fleet and reporting what moved and for how long, with judgment and every action the lead's. Two instruments fill it, and `references/fleet-monitor.md`, One Role, Two Instruments, is the pick.
   - Where the harness gives the daemon a session to read (a Claude Code lead): the `fleet-events` daemon (`scripts/fleet-events.mts`, this skill's source for the `/session-events` skill's daemon), once per session as a BACKGROUND task, then `watch session --repo <root>` before any builder spawns.

     It reads each subagent's transcript and the worktrees. A message carries only what needs the lead's judgment, and a note in its log the rest.
   - Otherwise (a lead outside Claude Code), or for a fleet of workers who write no Claude transcript (Codex, Copilot, humans): a monitor subagent spawned FIRST with the brief `references/fleet-monitor.md`, The Monitor Subagent, describes, pointed at the ledger. It runs `scripts/sweep.mts` on a timer and reports transitions.

     The daemon is per session: a new wave needs no new monitor. The subagent is per FLEET: when a monitor has stood down and a new wave of workers spawns later in the same session, a fresh monitor spawns FIRST, same as at session start, pointed at the prior monitor's ledger for continuity.
   - `references/fleet-monitor.md` carries the events, what neither instrument can see (a wait on a message, a permission prompt, a stall against a worker composing a large edit), and the judgment rules.

     Follow it exactly. `scripts/sweep.mts` runs the same worktree reader as a one-shot (The Sweep there names the two differences).
   - The lead's instruments, never hand-rolled: `scripts/probe.mts` for content claims, `scripts/ledger.mts` for standing states and grants, `scripts/baseline.mts` at landings.
   - Standing state (a parked worker, a grant, a flag with its retraction) goes into the ledger the lead creates at session start, never only into a message, and every event from either instrument is read against it. The rule lives in `references/fleet-monitor.md`, Reporting Discipline.
   - The lead writes the session's PII needle file at session start (`/tmp/fleet-<sessionId>/pii-needles.txt`, outside the repository). `<sessionId>` is the harness's session id, or one the lead mints.

     That track's added lines and commit messages are grepped with it: by the lead at each builder report and at each landing gate, by the monitor subagent on every sweep where a head moved. Wiring in `references/fleet-monitor.md`, PII at Every Report and Landing.
4. **In the PR gate, read `references/landing.md` BEFORE fanning out.**
   - Dependency-based (stacked) tracks initialize their chain before builders spawn: each dependent branch is created off its dependency's branch, with the dependency tip it branched from recorded, per landing.md's stacked subsection.
   - Every brief must name who pushes and opens each draft PR.
5. **Pre-mortem the wave brief.**
   - Before launching a wave, spend five minutes writing the answer to "it is tomorrow and this wave failed. Why?"
   - Each named risk becomes a constraint line in the brief: the risk "builders will re-wrap every paragraph they touch" becomes the brief line "never re-wrap paragraphs; one line per paragraph".
   - This is for waves, not trivial single tasks.
6. **Pilot first when tracks share one brief.**
   - When N similar tasks would launch from ONE brief, launch a single pilot and review it through the session's ordinary landing gate (its PR review, or the direct-mode review).
   - Fold every amendment into the corrected brief, and only then fan the remaining N-1 out with it.

   Production shape: a 10-surface prose wave launched all at once hit the same three brief defects on every surface and needed live broadcast amendments to every builder. One pilot would have caught all three in one ordinary review. Independent tracks with distinct briefs do not pilot: this rule is about brief risk, not parallelism.
7. **Fan out builders** for the independent tracks, in the isolation the interview chose.
   - Every spawn brief is self-contained per `references/spawn-briefs.md`: the full task contract inline, the territory whitelist, the gates, the signal format, the stop-and-wait ban, the TODO ban, the ask-the-lead rule, and the test rule (red-then-green for behavior changes only). Where the `/code-standards` skill is installed, briefs point builders at it for the comment rules and the rest of the house standards.
   - Every claim the brief asks for in the signal names its read-back command (the GraphQL `isResolved` read, the daemon's `status` line, `git ls-remote <remote> refs/heads/<branch>`), and the signal quotes what was read back, never what was run: `references/spawn-briefs.md`, Read-back reporting.
   - One-shot watchers and gate reviewers spawn UNNAMED where the harness delivers a completed agent's output automatically. A named watcher must remember to report at exactly the seam where agents strand (details in `references/spawn-briefs.md`).
8. **Rely on the harness's completion notice** for subagent completion (Claude Code's task notification, Codex handing a child's final output to its spawner): the lead never sleeps or polls while waiting on a subagent, since the notice re-invokes it, and briefs propagate the rule to workers. The fleet monitor's polls and sweeps are different: they report waits and stalls, not completion.
   - The one exception is a worker's wait on a process the harness does not track (a review launcher, a queue slot): a bounded foreground call repeated, per `references/spawn-briefs.md`, The Stop-and-Wait Ban.

## 3. Keep the Fleet Parallel

- **Sweep the backlog** (reviewer non-blockings, test gaps, doc halves of blocked tasks) for disjoint work to run alongside the tracks.
  - One busy agent while the lead idles is under-delegation.
  - Idle capacity while unblocked work exists is a defect the user should never have to point out.

  Before every wait, not only when the live-stream count drops, re-scan the board and backlog for startable work: queued tasks whose collisions a territory note avoids, read-only passes (integration reviews, audits), prep for the next phase. A wait with startable work on the board is the defect.
- **No "next cycle" parking.** "We'll pick this up next wave" is not a state.
  - Identified work goes on the board immediately and starts as soon as capacity allows, and work that cannot start yet carries its named blocking dependency on the board.
  - What is banned is the deferred note and the mental backlog entry: work that exists nowhere but in prose.

  The user's merge never blocks building or starting a dependent track or the next wave. Dependent work takes its base from section 6, and only a fork-only chain waits for the merge before opening the next PR.
- **Never drop incidental findings silently** (failing tooling, drifted docs, an unrelated bug, a defective skill or memory). Board them immediately and triage the in-scope ones, or report them to the user when out of session scope.
  - **First, the `/never-twice` skill's floor.** A failure that passes its judgment is sized next.

    One that does not is repaired, tracked on the board, and recorded in the report or PR body, with no guard. An unclear call, or a fix that still seems right below the floor, is a question to the user, not a track.
  - **Then, if so, its size.** Small (a bounded fix with an obvious shape) becomes its own track and lands by the session's gate and cadence, with no extra ask about the finding itself.
  - **Big** (a new mechanism, a changed contract, a whole-repo reorganisation) goes to the user in one message before any work starts. The reorganisation goes as the target layout the `/code-standards` skill describes.

    A single layout move is small. A move of a path read from outside the repository is a changed contract, and one that touches most of the tree is the reorganisation.
- **Builders report out-of-territory findings** in their completion signal instead of fixing them, so territories stay clean.
- **Prefer a fresh agent per task** over reusing one agent for a queue.
  - Long-lived multi-task workers accumulate context until they degrade or need handovers.
  - Reuse is justified only when concurrently-open tasks genuinely share files, and even then each task signals and lands separately.
- **Split growing waves into per-surface builders.**
  - When a wave's scope grows past roughly 8-10 items spanning disjoint surfaces, do not keep routing additions to the one running builder. Ask it for a done/in-progress/not-started snapshot, let it keep the surfaces it is entangled with, and spawn sibling builders for whole untouched surfaces with region-level grants on shared files.

  The same applies at wave start: if the item list already spans surfaces, start one builder per surface.

## 4. Review Loops

- **Each worktree agent runs its own review loop** before reporting back.
  - The lead's landing-gate review then gates the LANDING on the change's final integrated state (the rebased branch, or the up-to-date PR): an integration review, not a first look.

  The two loops are defense in depth, not repetition. Each catches failures the other is blind to, and skipping a gate requires naming which remaining gate covers its failure class. "The other one passed" is not an answer. Where the `/rubber-duck-review` skill is installed, use it for both loops: a cross-model, read-only reviewer.
- **Local test runs are targeted, at every loop.** Item 3 of `references/spawn-briefs.md` carries the rule every brief states.
  - Builders, gates, and the lead run only the tests the change and its proof touch.
  - The full suite and the lint-plus-build sweep are CI's, on the push or the PR, never run locally when CI runs them anyway.
  - Run only as many gates at once as the machine and the reviewer backend handle without stalling (about three is a safe start), and every long run carries an explicit timeout.
  - Where CI minutes are metered or scarce (for example a private repository on a metered plan), the full check runs locally once before the push instead, and a lead who is not sure which kind the repository is asks the user. The `/pr-landing-discipline` skill's Companion Gates own that rule.
- **Route review fixes back to the owning agent** to amend in place.
  - The lead never takes over a builder's review loop.
  - When a builder strands "waiting" on a reviewer, the fix is a nudge telling it to read its reviewer's completed output, or to spawn a fresh reviewer itself, never a lead-run replacement review.
- **When a gate catches the same failure class twice**, the next gate's prompt carries the generalization question explicitly ("if a new member of this class appears tomorrow, does the fix hold, or does it silently pass the same way?"), and a silent pass is a blocking finding.

  Production: two successive fixes to one roster hole (add the missing member, then constrain it) each read as complete and were merely pointwise. The question exposed both and forced the class-retiring form (a compile-time exhaustiveness check). A fix that looks finished and a fix that removes the class are different deliverables, and only the question distinguishes them.
- **Before a builder writes a static-analysis guard (an AST walk, a reach analysis, a fail-closed scanner), the brief states the guarantee's SCOPE in one sentence.**
  - Without that sentence every review round widens the target, and builder and reviewer argue over a guarantee nobody wrote down.

  Production: a fail-closed child-spawn guard took five landing-gate rounds, each round finding another way to hide a spawn, until the guarantee was narrowed to "accidental omissions and analysis gaps; deliberate hiding is out of scope".
- **The lead's own review passes always run in the background**, never blocking the lead inline.
  - Background means non-inline, not non-gating: the lead reads the pass's output before landing, and findings can block the landing.
  - Fold this skill's Orchestration Review Criteria section (below) into those passes' prompts, so reviewers check orchestration hygiene alongside correctness.

## 5. Babysit Every PR to Comment Convergence

Every open PR in the session runs the babysit loop from the `/pr-landing-discipline` skill: every review round triaged the same cycle, thread state read via GraphQL `isResolved`, and the draft flip in both directions (ready on convergence, back to draft when work is decided). Fixes route per Review Loops (4).

The flip back to draft comes the moment work is decided for a ready PR, not when it starts: a valid review comment, a gate finding, a rebase, a reshape, a body rewrite, a queued amendment. The landing skill owns the rule. What the fleet adds on top:

- **A comment whose fix belongs to another track's territory** is replied-and-resolved with the routing named, and the receiving track's brief carries it.

## 6. Land

Implementation parallelizes. Integration into a shared base does not. "The mainline" is whatever branch the session integrates changes into: often main, but the user may designate any branch, and every flow applies unchanged.

A landing is two independent choices:

- The GATE, chosen once in the interview: direct commits to the mainline, or a PR before it.
- Each track's BASE, set by the dependency graph: the mainline for independent work, a sibling's unlanded branch for stacked work. Any combination in one session.

The per-mode procedures, including the stacked-chain loop and the worktree rules around it, live in `references/landing.md`. What stays constant under either gate:

- **Who merges (the human by default), the two standing exceptions and any standing-approval label the repository defines, and the exit-conditioned landing** are defined in the `/pr-landing-discipline` skill, and show-the-change PR bodies with redaction in the `/pr-and-issue-discipline` skill.
  - In the PR gate all of them apply.
  - In direct mode there is no PR body or merging hand, so what carries over is the exit-conditioned landing.
- **Review before landing, never after**: findings must be able to block the landing.
  - The review scopes to the exact content being landed, frozen until it lands: the branch or PR diff (`base...HEAD`) once the work is committed, the staged diff when landing a still-uncommitted patch.
  - Never just "the working tree", whose clean state at merge time would make the review vacuous.

  Where installed, the `/rubber-duck-review` skill defines the review and its convergence. Nothing lands until it has converged.
- **The PII gate before every landing**, in the PR gate and in direct mode alike:
  - The `/pr-landing-discipline` skill's READY grep, run with the session's needle file over every commit's own added lines and message, the whole replacement fixture, and (with a PR) the title, body, and every comment.
  - Never only the net diff: a fixture added in one commit and deleted in the next is still published by the first.

  In direct mode the read is the landing-gate variant in `references/fleet-monitor.md`, PII at Every Report and Landing: every commit's message and added lines since the branch point plus the whole replacement fixture from the frozen tree. For a patch still uncommitted, it is the staged fixture, the staged diff's added lines, and the proposed message.

  The needle file carries the real identifiers of the user and of anyone whose machine or accounts the session touches and, when the change replaces a fixture measured from real data, every full-precision ratio and 4+ digit integer of the old file.

  The `/pr-landing-discipline` skill's script adds those figures itself when `--fixture` names the replaced fixture, so the needle file's own copy of them is optional.

  A hit routes back to the owning builder per Review Loops (4). A fixture with a provenance comment naming real data, or a quoted real configuration or log, is a finding whose fix is a hand-written substitute.

  The rule itself (nothing published tells a reader who the user is, or anyone whose machine or accounts the session touches, how they work, or how their machine is set up) and the substitutes are the `/pr-and-issue-discipline` skill's.
- **Line accounting before every landing** is defined in the `/pr-landing-discipline` skill:
  - the per-kind read of the frozen diff against the stated purpose
  - the purpose-to-shape table
  - the sums placed in the PR body by whether they fit the purpose

  The lead runs it at the landing gate alongside the review, in direct mode too (the sums go in the landing report instead of a PR body). A mismatch routes back to the owning builder per Review Loops (4) for the trim or the reason. A good change that grew still lands, with the reason where the user sees it.

  The fleet adds the wave-level read, since growth accumulates one reasonable PR at a time. After a wave lands, and retroactively over a wave landed before the rule was in force, pull each landing's rows: the skill's `pulls/<n>/files` form per PR, `git diff --numstat <sha>^..<sha>` per direct commit.

  Read every landing's sums against its own purpose and the wave's total against the wave's, and report the mismatches with their reasons.
- **After every push or merge** (a direct landing, a PR update, or a PR merge), the PR or the mainline branch is subscribed with the `/watch-github` skill's `watch`, and the verdict arrives as a message naming the failed job and step.
  - Never fire-and-forget a push, and never watch CI inline.

  In a fleet the lead's session runs the daemon as its own background task, `--mode` matching the session, and watches every PR of the fleet (`watch owner/repo#n`). A builder never runs `watch`. When the lead wants a builder to act on a review line, it forwards that line by one message (Claude Code's SendMessage).

  After a MERGE, the SHA judged is the PR's MERGE COMMIT on the mainline, never `git rev-parse HEAD` in the worktree: HEAD still names the topic tip, and the squash or merge commit exists only on the mainline. The mainline branch target, watched once, reports that tip and its verdict. For a direct landing, this command names it, with `<base-remote>` the remote that holds the mainline (`references/landing.md` defines it):

  ```bash
  git fetch <base-remote> <mainline> && git rev-parse FETCH_HEAD
  ```

  Where installed, the `/watch-github` skill defines the subscription (the two target forms, the gate workflows, the event texts).

  One daemon per session, started as a background task and gone with the session: its interval is 60 s while something moves, and no agent polls beside it. When the mainline's runs share a concurrency group key, only the newest mainline tip gets a verdict (a newer push cancels an older tip's pending run).

  Production: parallel watchers at gh's default 3 s refresh drained GitHub's 5000-requests-per-hour REST bucket and blinded every CI verdict for 45 minutes.
- **Every rebase gets the shared-file content check** ("the rebase is the risk, not the intent"):
  - A clean replay can silently drop a prior landing's lines in files both tracks edit, with no conflict marker to warn anyone.
  - The check is executable, not a prose token recipe: `scripts/baseline.mts pin`/`check` for whole-file ownership, `scripts/probe.mts tokens` for specific-line claims in shared files.
  - Wiring in `references/fleet-monitor.md`, Verifying a Landing.

After each landing on the mainline, and again over the combined delta once all streams land, spawn a review pass looking specifically for integration issues between the merged pieces. Per-stream reviews are blind to cross-stream seams, and this pass catches high-severity findings every per-stream round misses. Never skip it.

## 7. Sweep and Wrap Up

Sweep on a cadence, every few completion notices and at every phase boundary (a wave finishing, a landing), never only at the end of the session. Each sweep stops subagents whose work is delivered, removes worktrees, branches, and tags no longer needed, and deletes completed tasks, so the visible lists show only live work.

- **Before stopping an agent**, check nothing still owes output, and copy handoff facts a later step needs into a still-open task first.
- **The daemons are background tasks of the session, never subagents**:
  - The `/session-events` skill's daemon on this skill's `fleet-events` source and on the `/watch-github` skill's.
  - Each exits with the session (outside a Claude Code inbox, that skill's file-sink form ends by `--pid` or `stop`).
- **The monitor subagent** (`references/fleet-monitor.md`, The Monitor Subagent) is the long-lived service agent that stays up until its exit condition, the lead's stand-down once the fleet is landed.
- **Worktree handovers, removals, and fan-out file ownership** have destructive failure modes. Follow the `/worktree-hygiene` skill for those rules.

## Harness Variations

Invoking orchestrator mode is standing opt-in for multi-agent operation: spawning subagents and fleets needs no per-use ask.

Where the harness offers a workflow tool (e.g. Claude Code's Workflow tool), use it when the shape fits better than hand-fanned agents: audit or review sweeps over many fixtures, adversarial verification, migration-style fan-outs, judge panels. Builders that own a worktree and a review loop stay ordinary agents.

Give workflow agents small scopes and small output schemas: shard by directory-sized scope, cap list and string sizes, say terse output is a hard requirement and zero findings is a valid answer. An agent stuck on retries with a huge token count means its deliverable is too big. Kill it and re-shard, do not wait it out.

When the host agent cannot spawn subagents, keep the structure and drop the parallelism:

- **Implementation happens INLINE**, one track at a time in dependency order, in plain `git worktree add` isolation.
- **Background read-only CLI invocations of another agent** (`codex exec`, `claude -p`) are retained for the REVIEW passes only. Read-only means they cannot edit, so they never substitute for a builder.
- **Every gate is kept**: review before landing, serialized integration, CI watch after every push or merge, the post-landing integration review.

## Orchestration Review Criteria

- **TODO, FIXME, XXX, or HACK markers anywhere in the diff**: spawn briefs ban them. The work happens in the change or is escalated, never parked in a comment.
- **Edits outside the owning builder's declared territory** (file whitelist violations that slipped past the brief).
- **Leftover orchestration artifacts**: keepalive marker files, wip commits meant to be rebased away, worktree paths leaked into configs or scripts.
- **Duplicated near-identical hunks across files**, the signature of a fan-out that assigned overlapping ownership.

Triage findings against sections 2 (Decompose, Board, Monitor, Builders) and 7 (Sweep and Wrap Up) above and the `/worktree-hygiene` skill. The heading is deliberately not `## Review Criteria`: these checks are folded into the lead's own passes here, not auto-discovered into every `/rubber-duck-review` run.

## References

- `references/spawn-briefs.md`: the spawn-brief checklist (the stop-and-wait ban, the TODO ban, the ask-the-lead rule, the test rule, unnamed one-shot watchers, git-fixture hygiene for test suites)
- `references/fleet-monitor.md`: the monitor role's two instruments (the daemon's events, the monitor subagent's brief) and the judgment rules, plus `sweep.mts` for a one-shot reading, and probe, ledger, and baseline as the lead's instruments
- `references/landing.md`: the two landing gates (direct commits, and PRs with per-track bases, including the stacked-chain flow and the worktree rules around it)
