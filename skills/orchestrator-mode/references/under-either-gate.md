# Under Either Gate

This page owns what stays constant under either landing gate, direct commits or PRs: who merges, review before landing, the PII gate and the chain behind it at every builder report and landing, line accounting, the subscription after every push or merge, the shared-file content check on every rebase, and the integration review after each landing. The per-mode procedures are `references/landing.md`'s.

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

  In direct mode the read is the landing-gate variant in PII at Every Report and Landing below: every commit's message and added lines since the branch point plus the whole replacement fixture from the frozen tree. For a patch still uncommitted, it is the staged fixture, the staged diff's added lines, and the proposed message.

  A hit routes back to the owning builder per `SKILL.md`, Review Loops (4). A fixture with a provenance comment naming real data, or a quoted real configuration or log, is a finding whose fix is a hand-written substitute.

  The rule itself (nothing published tells a reader who the user is, or anyone whose machine or accounts the session touches, how they work, or how their machine is set up) and the substitutes are the `/pr-and-issue-discipline` skill's.
- **Line accounting before every landing** is defined in the `/pr-landing-discipline` skill:
  - the per-kind read of the frozen diff against the stated purpose
  - the purpose-to-shape table
  - the sums placed in the PR body by whether they fit the purpose

  The lead runs it at the landing gate alongside the review, in direct mode too (the sums go in the landing report instead of a PR body). A mismatch routes back to the owning builder per `SKILL.md`, Review Loops (4), for the trim or the reason. A good change that grew still lands, with the reason where the user sees it.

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
  - Wiring in `references/lead-instruments.md`, Verifying a Landing.

After each landing on the mainline, and again over the combined delta once all streams land, spawn a review pass looking specifically for integration issues between the merged pieces. Per-stream reviews are blind to cross-stream seams, and this pass catches high-severity findings every per-stream round misses. Never skip it.

## PII at Every Report and Landing

The lead writes the session's needle file once at session start, outside the repository. The file never enters a worktree or a commit.

One fixed string per line: the real identifiers of the user and of anyone whose machine or accounts the session touches, the provenance phrases a real-data fixture carries (`measured from`, `real logs`), and, when a track replaces a fixture measured from real data, every full-precision ratio and 4+ digit integer of the old file. The `/pr-landing-discipline` skill's READY check shows the extraction.

At each builder report and at each landing gate (a head move is a note in the daemon's log, never the trigger), the lead greps every commit the track added since its branch point. It reads each commit's message and its own added lines, never the net diff: a fixture added in one commit and deleted in the next is still published by the first.

The holder is the lead at a report or a gate, and the monitor subagent on its sweep, which flags a hit to the lead.

```bash
needles=/tmp/fleet-<sessionId>/pii-needles.txt; wt=<worktree>
out="$(mktemp)"; patches="$(mktemp)"
test -s "$needles" &&
  base="$(git -C "$wt" merge-base <base-remote>/<mainline> HEAD)" &&
  git -C "$wt" log --format=%B "$base..HEAD" > "$out" &&
  git -C "$wt" log -p --no-color --diff-merges=first-parent --format= "$base..HEAD" > "$patches" &&
  sed -n '/^+/p' "$patches" >> "$out" &&
  { grep -n -i -F -f "$needles" "$out"; echo "grep exit $?"; }
rm -f "$out" "$patches"
```

- The base is the track's branch point on the session's mainline (the same base-to-HEAD span the sizing rule in `references/reading-the-fleet.md`, Reading a Sweep, uses), pinned by `merge-base` at read time. Neither the `head` note nor the sweep row carries it.
- `--no-color` because the `+` filter reads the first byte of each line: under `color.ui=always` an escape code comes first and the filter selects nothing, a silent empty.

  `--diff-merges=first-parent` makes a merge commit show what it added against its first parent. `git log -p` shows no patch for a merge by default, so a needle typed in while resolving a conflict would otherwise never be read.

  Content merged in from the mainline shows up too. A hit there is read like any other and named as already-published mainline content when it is.
- **`grep exit 1` is clean for this HEAD**, and `grep exit 0` is a flag to the lead carrying the hit lines.
  - No `grep exit` line means the needle file is empty or a git read failed, and the reading says nothing: the `&&` chain stops before the grep, so a broken probe cannot print a clean verdict.
- Only added lines are read: a track that redacts PII carries the PII in its removed lines by definition.
- **The hit is read before it is flagged**, like every other count on these pages.
  - A 4+ digit needle coinciding with a year or a sha fragment is named as such, and a hit on a provenance phrase is flagged against the fixture it describes.
- **The commit's builder** is read as the bullet of the same name under `references/reading-the-fleet.md`, Reporting Discipline, says.
- A commit pushed between two reports is caught at the next one, not before the push.

  The check that runs before anything merges is the landing gate's. The PR-side text (title, body, comments) is also the landing gate's read, and this read covers what leaves a worktree as commits.

The landing gate in direct mode runs the same read over the frozen branch, with two additions the head-move read does not need: the whole replacement fixture (a retained old figure sits on an unchanged line, which no patch shows) and, for a patch still uncommitted, the index in place of `base..HEAD`, since HEAD has not moved.

Each variant is one `&&` chain into the same `$out`. With no replaced fixture, the `show` line becomes `: > "$out"`.

```bash
fixture=<path of the replaced real-data fixture>
# committed on the frozen branch
test -s "$needles" &&
  git -C "$wt" show "HEAD:$fixture" > "$out" &&
  base="$(git -C "$wt" merge-base <base-remote>/<mainline> HEAD)" &&
  git -C "$wt" log --format=%B "$base..HEAD" >> "$out" &&
  git -C "$wt" log -p --no-color --diff-merges=first-parent --format= "$base..HEAD" > "$patches" &&
  sed -n '/^+/p' "$patches" >> "$out" &&
  { grep -n -i -F -f "$needles" "$out"; echo "grep exit $?"; }
# staged, not yet committed: the index is the frozen content, and the message is the proposed one
message=<the proposed commit message>
test -s "$needles" &&
  git -C "$wt" show ":$fixture" > "$out" &&
  printf '%s\n' "$message" >> "$out" &&
  git -C "$wt" diff --cached --no-color > "$patches" &&
  sed -n '/^+/p' "$patches" >> "$out" &&
  { grep -n -i -F -f "$needles" "$out"; echo "grep exit $?"; }
```
