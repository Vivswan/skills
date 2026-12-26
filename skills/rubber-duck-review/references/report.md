# What the Launcher Guarantees, Prints, and Keeps

This page owns the output side of `scripts/run-review.mts`: the launch pitfalls it encapsulates, the lines a run prints, the exits and what each asks of you, the report's fields, the wait after a `--background` launch, the scratch dir that holds the capture, and the prompt directory `prepare` minted. Step 4 of [`SKILL.md`](../SKILL.md#4-run-the-reviewer) points here for the guarantees and the prompt directory, [step 5](../SKILL.md#5-act-on-the-printed-verdict) for the rest.

## What the launcher guarantees

- spawns the reviewer from an argv array with no shell in between (backticks and `$(...)` in the prompt stay literal)
- closes copilot's stdin (an open pipe blocks a CLI reviewer forever); the ACP adapters' stdin carries the protocol
- captures the full stream to a scratch file under the OS tmp dir (never the working tree)
- passes copilot its read-only tool allow-list, and codex and claude the session mode the review needs
- extracts the verdict and, for codex and claude over ACP, refuses one with no tool call before it
- refuses an ACP verdict with no read of the change before it, or with a companion page the prompt named unread (exit 1, below, says what counts as a read), and no such gate applies to copilot's plain-text verdict, which has no tool calls to count
- prints one JSON report: the verdict, the tool-call count, the path of the kept capture, and a compact trajectory (one row per reviewer step) so you can see what the reviewer did without opening the stream

## What a run prints

- **`--background` prints exactly two lines,** `output-file: <path>` and `pid: <n>`.
  - `output-file` is the captured stream. A detached monitor records the reviewer's exit status beside it.
  - A review the driver waits on blocks the driver, and that wait is the cost.
  - Leads keep working or talking: they launch with `--background` and collect the verdict with `--extract --wait` (below), or delegate the review through a harness that wakes them when it ends.
  - A subagent uses `--background` for a review that may outlast one foreground call, with the bounded waits below.
  - Killing that PID cancels the review (the signal is forwarded to the reviewer and its process group).
- **Progress:** a foreground run prints its progress to stderr: a line when the stream first shows life, one when the reviewer exits, and a kill line when a stall ends it. A `warning:` notice lands where the run noted something, the codex copy mode among them, and a failure adds its own `broken: review failed` block.
  - Silence in between is normal.
  - A real review can take a while.

## The exits

- **Exit 0** from a foreground run or `--extract`: stdout is one JSON report.
  - A `--background` launch also exits 0, printing only the output path and PID.
  - Its verdict comes from `--extract`.
- **Exit 1** (`broken: review failed`, ending on a `next:` line): that is no review at all, never a clean pass. The `next:` line is `relaunch`, except for a review still running, `wait, then extract again`, and a `--wait` that timed out, `extract again later, or relaunch`.
  - It means the reviewer was killed as stalled, the stream was empty, cut mid-turn, truncated on its final line, held a permission line naming no tool call, held a failed turn or an error with no verdict after it, ended in a message that is not the verdict object, ended in a verdict with no tool call before it (a preamble), or the reviewer exited non-zero.
  - While the captured stream still exists, the block names its path on an `output kept at` line.
  - A verdict with tool calls but no read of the change before it exits 1 the same way, as `no read of the change before the final message`: only a file read, a local search, or a shell command is a read of the change, never a web search, a fetch, or an MCP tool call alone. Name the files to read and relaunch.
  - A read counts once it completed, before the final message began, and the review did not refuse it.
  - A verdict that read the change but left a page the `## Companion review criteria` section named unread exits 1 the same way, as `no read of 1 companion page before the final message`, then one `<name>, <page>` line per unread page. Relaunch.
  - A page is read once every non-blank line of its `## Review Criteria` section has appeared in the output of a counted read, in one call or across several. copilot's verdict is never checked for pages.
- **Exit 2**: fix the invocation or install the missing reviewer binary. Nothing was reviewed.

## The report's fields

- **`verdict.blocking` and `verdict.non_blocking`:** the findings, each `{where, claim, evidence}`. Triage them per steps 6-7: apply or reject each one.
- **`verdict.recorded_not_built`:** speculative hardening the reviewer set aside. Step 6 says what happens to it.
- **`verdict.unverified`:** platform claims the reviewer could not check against current documentation, each with what it searched or opened.
  - Neither findings nor passes.
  - Step 6 says how you settle them.
- **`verdict.summary`:** what was reviewed and how. Treat a plain "the code is correct" as convergence input, not a reason to skip re-review after fixes.
- **`tool_calls`, `trajectory`:** how many tool calls preceded the verdict (reads, commands, web searches and fetches alike, never a `think`), and a compact row per reviewer step.
  - Step 5 of `SKILL.md` says when a trajectory shows a weak review and what to do.
  - The read gate is separate from that count (exit 1, above, owns what counts as a read).
- **`capture`:** the full reviewer stream, kept for 24 hours, among the newest 100 finished reviews. Read it when a finding or the summary looks off and you want the exact reviewer message.
- **`criteria`:** the skills whose Review Criteria pages the launcher named, `[]` under `--criteria none`. The prompt snapshot beside the capture holds the text as sent.

## The wait after a background launch

After a `--background` launch, the wait for the verdict has two shapes, one per actor. They differ for one reason: a subagent that goes idle after one long call is never woken, while the lead's session is re-invoked when a background command ends.

**The lead** (a session the harness re-invokes) waits in one background shell, so the harness delivers the completion. Never poll `review.status` or the output path by hand:

```bash
out=<the path from the output-file: line>
bun "<skill-dir>/scripts/run-review.mts" <reviewer> --extract --wait "$out" --timeout 3600 \
  > "${out%/*}/verdict.out" 2>&1
```

**A subagent** (a worktree builder, a spawned worker) launches with `--background` once, then repeats this call, each run its own foreground tool call with the Bash timeout parameter at 300000 ms, until a verdict, a failure line, or the stall line:

```bash
out=<the path from the output-file: line>; record="${out%/*}/review.status"
! grep -q '"status"' "$record" && find "$record" -mmin +60 | grep -q . && {
  echo "review stalled: no verdict an hour after the launch; report it to the lead"; exit 3; }
bun "<skill-dir>/scripts/run-review.mts" <reviewer> --extract --wait "$out" --timeout 240
```

What the call printed decides the next step, never its exit code alone, since exit 1 covers both a wait that timed out and a review that failed:

**The JSON report on stdout, exit 0**

- **Means:** the verdict.
- **Do:** act on it (The report's fields, above, and steps 6 and 7 of `SKILL.md`).

**`broken: review failed` over `--wait timed out: ...` on stderr, exit 1**

- **Means:** no verdict yet.
- **Do:** run the call again.

**`broken: review failed` over `stalled: no stream event for <n> s` on stderr, exit 1**

- **Means:** the launcher killed a reviewer whose stream went silent.
- **Do:** relaunch it once; a second stall is tooling trouble to report.

**`broken: review failed` over any other reason on stderr, exit 1**

- **Means:** the review failed.
- **Do:** relaunch it.

**`review stalled: ...`, exit 3**

- **Means:** the launch record is an hour old and still has no `status`: the block's own cap, not the launcher's.
- **Do:** report the stall to the lead.

Every wait is a short foreground call repeated, never one long call: each wait is its own foreground tool call, never a shell loop, which is one long call again. The `/orchestrator-mode` skill's `references/spawn-briefs.md`, The Stop-and-Wait Ban, carries the brief's side and points here for the block.

For both shapes:

- `<reviewer>` is the argument the review was launched with.
- **The lead's verdict lands in `verdict.out` inside that review's capture dir,** so parallel reviews (step 2) never overwrite one another. It travels and is removed with the dir.
- A subagent's foreground call prints the verdict as the tool result.
- **The script polls the launch record every 2 s** until the monitor records the exit, a stall included, then prints the same JSON report. When `--timeout <seconds>` (default 3600) passes first, it exits 1 with the reason `--wait timed out` on stderr and prints no report.
- **The stall clock is the launch's:** a silent reviewer fails at `--stall` seconds whatever the wait's `--timeout`. A shorter `--timeout` still returns first, as a timeout to run again.
- **It validates the reviewer and output file against what the launch recorded,** so waiting on the wrong reviewer or file, or on a file with no launch record beside it, fails at once with exit 2.
- **The lead's single wait reads the same lines as the list above,** with one difference: any `broken: review failed` block, the timeout included, means relaunch.

`bun "<skill-dir>/scripts/run-review.mts" <reviewer> --extract <output-file>` without `--wait` reads a finished run once: while the reviewer is still running it exits 1 on `broken: review failed` with the line `no exit status recorded, the reviewer may still be running` and `next: wait, then extract again`, instead of blocking.

## The scratch dir

Every run that reached the reviewer keeps its scratch dir for up to 24 hours (under the OS tmp dir, never the working tree): the directory holding the `capture` path in the report, or the `output kept at` path in the failure. The script snapshots your prompt into that dir, so everything the launcher writes travels and cleans up together.

- **The reviewer's own transcript is codex's,** kept in its home, in every launch mode.
- **`prepare` and each launch first remove sibling `rubber-duck-*` directories older than 24 hours,** then the oldest finished reviews past 100.
  - A review still running (no exit status in its record yet) and a minted prompt directory (no record) are never removed by count.
  - A symlink is never followed, and a purge that fails is reported on stderr and never fails the review.
- **To clear your own capture directory sooner, remove exactly that one,** never a glob over the shared temp dir. A sweep of `rubber-duck-*` there kills other sessions' in-flight reviews.
- **A session that wants a sweepable space sets its own `TMPDIR`** to a directory it created before launching. `prepare` and the launch both honor it.
- **A foreground launch whose reviewer binary is missing (exit 2) captured nothing and leaves nothing behind.** A `--background` one keeps its dir so `--extract` can report the missing binary, so remove it after that.
- **The prompt directory `prepare` minted:**
  - `prepare <section>` creates a private directory with `mkdtemp` (atomic, so two callers can never receive the same one), leaves its marker there, and prints the section's prompt file inside it.
  - A launch refuses any prompt file outside such a directory, and any symlink or hard link inside one. The marker is the proof, not the location, so the two shells need not share `TMPDIR`.
  - The launch removes the directory once it has read the prompt. A relaunch starts from `prepare` again.
  - `prepare` and each launch, once its flags parse, sweep minted ones older than an hour, the launch's own prompt directory excepted, so a prompt nobody launched does not pile up.
