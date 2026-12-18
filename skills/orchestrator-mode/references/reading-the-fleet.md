# Reading the Fleet

This page owns the worktree reading and what the lead makes of it: the sweep's row and its cost budget, what a row means, the priors at the quiet seams, and the reporting discipline. The role, the daemon's events, and the monitor subagent's brief are `references/fleet-monitor.md`'s. The lead's instruments are `references/lead-instruments.md`'s.

## The Sweep

The one-shot reading is one command, `bun <skill-dir>/scripts/sweep.mts <repo-root>` (`<skill-dir>` is this skill's root). The daemon reads the same rows on every poll with `--repo`, with two differences: it reads only the worktrees no agent claims, and it passes no base, so its rows carry `aheadBehind: null`.

The sweep prints one JSON line per worktree of `<repo-root>` (one row, example values, spread over lines here for width):

```json
{
  "worktree": "/repo/.worktrees/agent-a1b2c3d4e5f60718",
  "branch": "worktree-agent-a1b2c3d4e5f60718",
  "ok": true,
  "headSha": "0123abcd0123abcd0123abcd0123abcd0123abcd",
  "aheadBehind": { "ahead": 0, "behind": 0 },
  "treeFileCount": 130,
  "dirtyCount": 1,
  "untrackedCount": 0,
  "newestDirtyMtime": "2026-01-01T00:00:00.000Z",
  "statusHash": "0123456789abcdef",
  "processes": [{ "pid": 4242, "command": "bun", "state": "S+" }]
}
```

How to read the row:

- **The activity fingerprint is `headSha` plus `newestDirtyMtime` plus `statusHash`, all three together.**
  - The newest mtime among dirty and untracked files catches edits.
  - The HEAD sha catches clean amends and rebases (which move HEAD with no dirty files and an unchanged commits-ahead count).
  - `statusHash` (the path-and-status set) catches deletion-only work, which the other two cannot see: a deleted path cannot be stat'd, so it bumps `dirtyCount` and the hash while `newestDirtyMtime` stays frozen.
  - Never the git index, which can sit frozen at spawn time for ten minutes or more while a worker writes hundreds of lines.
  - The hash alone is not enough either: it freezes the moment a worker stops adding files and just keeps editing the same ones, which is exactly what `newestDirtyMtime` is there to catch.
- **`aheadBehind` is measured against a base sha pinned ONCE for the whole sweep**, so two rows of one pass cannot disagree because a fetch moved the ref mid-sweep.
  - Across sweeps the mainline still moves: when readings contradict, re-fetch and re-read rather than trusting the earlier number.

  The base defaults to origin's DEFAULT branch. Pass `--base <mainline>` (any committish, e.g. `--base origin/develop`) for sessions targeting a non-default mainline, so the counts measure the branch the fleet actually lands on.

  An unresolvable or ambiguous `--base` ref is loud, never zeros and never a silent fallback to the default. The sweep emits a leading `{"baseRef":{"ok":false,...}}` line and rows carry `aheadBehind:null`.
- **`treeFileCount` (files at HEAD) is the repo-wipe detector.**
  - HEAD sha, ahead/behind, dirty count, and mtimes all read normal for a commit stacked on top of a repo-wiping commit.
  - Only the file count separates "committed its work" from "committed on top of deleting the repo".

  The comparison is executable from ONE sweep output. The main checkout is always emitted as the first row (it doubles as the positive control), so compare each worktree row's `treeFileCount` against the main-checkout row's. No hand-rolled base probe needed.
- **`processes` is attributed by lsof cwd, never argv.**
  - Tools like `codex exec` run with the worktree as cwd but no path in argv, so an argv match shows zero processes for a builder mid-review and mimics the corpse signature exactly.
- `--transcripts <dir>` adds one liveness line covering every `agent-*.jsonl` transcript in the directory: `mtime`, `sizeBytes`, `lastEventAgeSeconds`, and `lastEventType` per agent.

A broken probe is loud, never zero:

- A vanished worktree or failed git reading is an `ok:false` row carrying its error.
- A row whose HEAD, branch, or gitdir moved mid-measurement refuses itself as `ok:false` rather than mixing two states (the next sweep re-measures).
- A degraded or downed instrument is a leading `{"control":"FAILED",...}`, `{"lsof":{"ok":false,...}}`, `{"defaultRef":{"ok":false,...}}`, or `{"baseRef":{"ok":false,...}}` line.
- **lsof exits 1** whenever one process it scanned could not be read (another user's sandbox) and still prints every process that answered.
  - Exit 1 with records is a complete reading of those processes, with no lsof line.
  - Exit 1 with no records answered for nobody and emits `{"lsof":{"ok":true,"degraded":true,...}}`: an EMPTY `processes` list under it is NOT verified inactivity, so escalate rather than read absence into it.
- Exit 0 means the sweep ran, `ok:false` rows included. Exit 1 is reserved for a control failure (worktree discovery failed, or the main checkout's own row, the positive control, is impossible).
- **A downed lsof, an unresolvable default branch, or an unresolvable or ambiguous `--base` ref** still exits 0 with its warning line.
  - So read the leading lines and the per-row `ok` fields, never the exit code alone.
- **A dead sweep is an instrument failure, never a quiet fleet.**

## Probe Cost

Every poll's or sweep's worktree reading must be O(cheap), and `fleet/git.mts`, which the daemon and `sweep.mts` share, is built to that budget: status hash, dirty-file mtimes, HEAD sha, ahead/behind. Never a whole-tree filesystem walk, which collapses under wave-start I/O (parallel installs can kill consecutive sweeps at the command cap).

The row's one size-scaling reading is `treeFileCount`, backed by a per-worktree `git ls-tree -r` at HEAD, the sweep's heaviest git call. It reads the object store rather than walking the filesystem, but its cost still grows with tree size. Expensive walks belong at flag-time, against one worktree only.

## Reading a Sweep

The row is data. These rules are what it means:

- **Two observations before any flag.** For "did anything happen" in a sweep: ALL THREE of `newestDirtyMtime`, `headSha`, and `statusHash` stable across two readings mean no commit landed and no file moved.
  - Deletions are invisible to mtime, so the hash is load-bearing.

  The daemon's `idle` reads the first and third alone, two polls after work was seen. A commit that landed is the `head` note, never the idle.

  For "is anything happening now": judge the `processes` list by its command names and state codes across two sweeps. The sweep emits exactly `pid`, `command`, and `state` per process, nothing more.
- **Presence is not work.**
  - A `processes` list that is a single shell row (one `zsh`/`bash` entry) parked on the worktree cwd reads as "alive" under a presence test and silently voids idle counts that should keep running.
  - The daemon reads a lone shell row as presence, so its idle count keeps running.

  A working agent shows WORKER rows: every process lsof could read whose cwd is inside the worktree is its own row, so bun/node/test-host children appear alongside the shell.

  The sweep row cannot answer "is this lone shell childless and idle" (it carries no child list and no CPU). That is an escalation pair, run only when a suspicious row set warrants it: `pgrep -P <shell-pid>` for children, plus `ps -o pcpu=,stat= -p <pid>` for CPU and state.

  For `pgrep -P`, empty output with exit 1 means none, and ps's ppid column names the shell's PARENT, so it can never establish childlessness. Even then judge by children and state, never a single CPU sample. An I/O-bound test host reads near-zero CPU while fully busy.
- **A sleeping shell counts as alive.** A worker sleep-polling shows up as a `sleep` row beside its shell's row on the same worktree, and the daemon counts it alive: a discipline problem for the lead, never a corpse.
- **A zero `treeFileCount` on the main-checkout row makes the sweep report `control: FAILED` and exit 1.**
  - It is never a wipe call and never a baseline for worktree rows, so the script refuses it.
  - A zero that still appears means the main checkout's HEAD really is an empty tree.

  The one instrument fault that produced it is fixed. Launched from inside a nested worktree, git read the cwd as a pathspec prefix and the row's `ls-tree` listed only paths under it, so sweep.mts read 0 on a healthy repo. Every row's git calls now run from the worktree itself and `ls-tree` carries `--full-tree`, so the reading no longer depends on the launch cwd.
- **A zero on a WORKTREE row stays the wipe signal.**
- **Rebase-refreshed mtimes mimic editing.**
  - Rebasing onto a moved mainline checks out every file the new base's commits touched, so their mtimes go fresh with zero work done.
  - Before attributing "actively editing" after a branch-tip rewrite, check `dirtyCount` AND `untrackedCount`: both zero means no edits regardless of mtimes.

  Production: a monitor once reported a builder "actively editing" files it never owned. They were the new base's.

  The same trap at spawn: creating a worktree stamps EVERY checked-out file, so mtime-since-spawn cannot discriminate the agent writing from the checkout happening.
- **Size a track base-to-HEAD** (its branch-point commit to its HEAD), never `diff origin/main..HEAD`.
  - For a behind track the latter also reverses every sibling landing in the gap, which can inflate the deletion count several-fold.
  - Reserve comparisons against the sweep's selected base for the ahead/behind counts the sweep already carries.
- The absence of a test runner's scratch directories does not mean no test is running, and a builder's work may live outside the directories a probe watches (infrastructure, CI config, docs).
- **Evidence is bound to a SHA and a moment.**
  - Every amend or rebase expires every prior content claim about the commit.
  - Re-verify on the new SHA rather than carrying counts forward (a track can cross several SHAs between first commit and landing).

  A working-tree capture is a DRAFT. A builder once rewrote a captured phrase before committing it, so any token handed onward is re-derived at commit time, never quoted from an uncommitted diff.

## Priors at the Quiet Seams

- **The signal seam:** a committed-clean-quiescent worker (an `idle` on its worktree, or `ended, no signal reached the lead`) is MORE OFTEN mid-review or composing its signal than stranded.
  - Over a long run, thirty quiescences across a fleet's shifts can produce no confirmed strand.
  - Read the line anyway (the one real strand is the one that matters), as a QUESTION with the benign explanations beside it, never as a verdict.

  The daemon reads whether the turn is open, a monitor subagent reads neither the turn nor the inbox, and whether a message landed is the lead's half either way. Almost all of those quiescences resolve by the worker visibly returning (today's `fine again`), and the rare one resolves only by lead escalation. That flag is load-bearing precisely because the instrument cannot settle it alone.

  Name the state before measuring it. UNCOMMITTED-AND-STATIC (never committed, owes no message, where a quarter hour of stillness can be normal) and the seam proper (committed, owes one) have different normals, and the wrong baseline measures against the wrong number. Calibrate the stillness baseline against the fleet's own observed normals: `--quiet-after` is that number.
- **The read-first prior:** a builder whose brief says read-the-landed-code-first is silent with nothing written for its first ten to twenty minutes, then produces substantial output in one go.
  - Reading leaves no trace in trees or processes, only in the transcript, so for a Claude worker the daemon has at most a stuck call to say, and for a Codex or Copilot worker a worktree `idle`. Neither is evidence of anything.
- **The output-composition twin:** the read-first prior's symmetric blind class.
  - A worker composing a large edit batch or prompt shows no tree trace, no process trace, no transcript trace, and no message trace: the daemon says `stuck <N> min mid-turn, nothing pending`.
  - A healthy worker can go silent for an hour mid-generation, and from the instrument's side that is identical to a corpse.

  The bigger the batch, the longer the blind window, with no upper bound measurable from trees. Only the lead's half resolves it: no idle notification has arrived, and the brief asked for something that size. Only the delivery is visible, arriving all at once.
- **The meta-lesson:** a known-bad probe can re-enter through someone else's wording of a flag condition.
  - Memory is no defence. Measuring again immediately before firing is.

  A near-miss stayed a near-miss only because the monitor of the day re-checked instead of trusting its own earlier authorization. The general bar (two observations decide whether to LOOK, a fresh re-measure immediately before sending decides whether to SEND) is `/verify-with-controls` rule 5.

## Reporting Discipline

The daemon says each state once on entering and once on leaving, and repeats a stuck or idle alert only as its duration doubles, so it never narrates an unchanged call and always retracts one that went void. A monitor subagent reports the same way (`references/fleet-monitor.md`, The Monitor Subagent). The rules below are the lead's: for its own record, and for what it tells the user and the workers.

**Standing state lives in the ledger, not in messages.** A message is a one-shot exchange, never a standing order, and the lead's own context compacts. Anything that must hold across polls goes into the ledger in the shape it represents, and every daemon event is read against it:

- **"parked on purpose":** a `state` transition.
- **A scope adjudication:** a `grant` with its exact wording.
- **A closed finding:** a `retract`.
- **An order with no dedicated shape** (a hold-silent order, say): a standing `flag` on the target worker (`flag` takes arbitrary text), retracted when lifted.

The failure this guards against, for a monitor subagent whose standing state lives in messages: directives arrive throughout the shift but drain from its inbox in one batch hours later, and meanwhile it re-raises closed items, quotes a superseded base rate, and sends a mistaken stand-down. So no standing state ever lives only in message history.

The rest:

- **A worker's claim without its read-back is a question, never a fact.**
  - A signal saying "resolved", "subscribed", or "pushed" with nothing read back beside it (the API's `isResolved`, the daemon's `status` line, `git ls-remote <remote> refs/heads/<branch>`) is read as "the worker claims X; no read-back shown", and never enters the ledger as state.

  Production: a relay acknowledged `watch` subscriptions the daemon's `status` never listed, so a merge went unseen. The brief side (the read-back named per claim) is `references/spawn-briefs.md`, Read-back reporting.
- **A send proves queuing, not delivery.**
  - A worker mid-turn reads its inbox when it next runs (in Claude Code, at its next tool round), so a directive sent while a builder is mid-commit can cross that commit unread, and it is in force only once acknowledged.

  After the builder's next signal, one the signal does not acknowledge is re-sent as a concise item list ending "if already done, name the test", so the reply is a read-back, not a restatement. What must hold across polls is in the ledger regardless.

  Re-send only a directive that is still current: every directive is idempotent per `references/spawn-mechanics.md`, Directives and Steps Are Idempotent, and a superseded one re-sent restores stale intent. Production: in one fleet, directives sent mid-turn were acknowledged only after the re-send. The monitor subagent's half, the acknowledgement in its next report, is The Monitor Subagent's (`references/fleet-monitor.md`).
- **Never re-send an unchanged call or flag**, to the user or to a worker: it is narration, and it trains the reader to skim the next one.
- **Retract the moment a call goes void** (a standing flag that is void is worse than no flag).
- **Re-measure immediately before sending** a call, a nudge, or a retraction alike, because all are equally perishable (a dirty state can last under a minute, spanning the two commands of a single sweep).
- **Literal-vs-intent territory grants:** when a grant's wording and its evident intent diverge (a "one-line" note whose commit changed several lines each way yet netted one, or a `docs/**` grant that plainly meant the README's locale twins too), read the numbers against BOTH readings before deciding, and record the decision as a new `grant` with its wording.
  - Never resolve the divergence silently in either direction.
  - The ledger's `grant` command keeps the exact wording for exactly this re-read.
- **The commit's builder is the ledger grant whose globs cover its paths** (`ledger.mts <file> show`).
  - Two workers granted `docs/guide.md`, one worded "Intro only", the other "Examples only": both globs cover an Intro-only commit, so when more than one grant covers a path the lead reads the commit's hunks against the grants' wording in the `show` output.
  - A hunk no wording covers is a territory breach to flag, never a guess.

  Never a trailer in the message: commit messages carry content only, per the `/code-standards` skill, so an `Agent: <name>` trailer is a finding. One invented for attribution had to be stripped from commit after commit by a history rewrite once the standards were read.
- **Never widen scope from an inferred rule. Only an explicit grant widens scope.**
  - Pre-approving a file class because a repo rule seems to imply it fails OPEN and SILENTLY: the wrongly pre-approved class gets waved through at exactly the moment the independent check mattered. That is strictly worse than the one-message cost of asking.

  Production: a migrations/ script marked "expected" for a rename whose rendered path never actually changed. The rule's trigger condition did not hold.

  "Suspect my record first" guards against false accusations. It gives nothing against false permissions. When a rule seems to imply scope, verify its trigger condition, or simply do not pre-approve and ask when the file shows up.
