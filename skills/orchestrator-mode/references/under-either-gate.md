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

  Parallel watchers at gh's default 3 s refresh can drain GitHub's 5000-requests-per-hour REST bucket and blind every CI verdict for the better part of an hour.
- **Every rebase gets the shared-file content check** ("the rebase is the risk, not the intent"):
  - A clean replay can silently drop a prior landing's lines in files both tracks edit, with no conflict marker to warn anyone.
  - The check is executable, not a prose token recipe: `scripts/baseline.mts pin`/`check` for whole-file ownership, `scripts/probe.mts tokens` for specific-line claims in shared files.
  - Wiring in `references/lead-instruments.md`, Verifying a Landing.

After each landing on the mainline, and again over the combined delta once all streams land, spawn a review pass looking specifically for integration issues between the merged pieces. Per-stream reviews are blind to cross-stream seams, and this pass catches high-severity findings every per-stream round misses. Never skip it.

## PII at Every Report and Landing

The lead builds the session's needle file once at session start, outside the repository, with the `/pr-landing-discipline` skill's `scripts/needle-file.mts`, and names its path as `NEEDLE_FILE` in every brief. Nobody types an identifier: the file is derived from the lead's machine (git's identity, the home path, the host name, the forge logins, the skill's provenance phrases), each entry typed by kind, and an extras file carries what the machine cannot know, another participant's handle or host. The file never enters a worktree or a commit, and no builder writes one of its own.

```bash
export NEEDLE_FILE=/tmp/fleet-<sessionId>/needles.jsonl
bun "<pr-landing-discipline skill-dir>/scripts/needle-file.mts"    # with an extras file, add --extras <file> each time
```

What an entry is, how each kind is matched, and the extras file are that skill's `references/needle-file.md`.

Every hit names its needle by kind and id, never by value, and the kind says what the hit is: `name`, `email`, `handle`, `path`, or `host` a privacy finding; `provenance` or `figure` a fixture finding, or an attribution trailer, never an identifier.

Specimen: when one untyped file held identifiers and phrases together, a gate read a hit on a provenance phrase as a hit on the user's name and asked for clean public sessions to be dropped.

The `/pr-landing-discipline` skill's `scripts/pii-grep.mts` extracts a replaced fixture's old figures itself, as `figure` needles, when `--fixture` names the fixture, and `--fixture` is left out of every call below when no fixture is replaced.

At each builder report and at each landing gate (a head move is a note in the daemon's log, never the trigger), the lead greps every commit the track added since its branch point. It reads each commit's message and its own added lines, never the net diff: a fixture added in one commit and deleted in the next is still published by the first.

The holder is the lead at a report or a gate, and the monitor subagent on its sweep, which flags a hit to the lead.

```bash
wt=<the track's worktree, absolute>
bun --cwd "$wt" "<pr-landing-discipline skill-dir>/scripts/pii-grep.mts" \
  --range <base-remote>/<mainline>...HEAD --needles "$NEEDLE_FILE"
# with a replaced real-data fixture, add --fixture <its path>
```

- **The checkout read:** `--cwd` is the track's worktree, since the script reads the checkout it runs in, and the script path is the `/pr-landing-discipline` skill's, not this skill's.
- **The needle file:** `NEEDLE_FILE` is the path the brief names, exported or given to `--needles`, the lead's one file of record.
- **The commits read:** those of `<mainline>..HEAD`, the track's own since its branch point (the same base-to-HEAD span the sizing rule in `references/reading-the-fleet.md`, Reading a Sweep, uses), and a replaced fixture's old figures come from the merge base. Neither the `head` note nor the sweep row carries the base.
  - On a dependent track the range is `<dep-tip>...HEAD`, the dependency's recorded tip as the base, so the old fixture and the `--fixture` figures are the dependency's, not the mainline's.
- **A merge commit:** read against its first parent, so a needle typed in while resolving a conflict is read. Content merged in from the mainline shows up too, and a hit there is read like any other and named as already-published mainline content when it is.
- **The exits:** 0 is clean for everything the script read, a binary file the closing block lists as not read being read by eye. 1 is a flag to the lead carrying the hit lines, each naming its needle's kind and id. 3 means a read failed and the run says nothing about the track.
  - A replacement the closing block lists under `no figure in` (an old fixture with no figure to extract) is read by eye against its old file before the gate clears; exit 0 with such a line is no pass until that read is done.
- **Added lines only:** a track that redacts PII carries the PII in its removed lines by definition.
- **The hit is read before it is flagged**, like every other count on these pages, by its kind.
  - A hit is a finding unless one of the `/pr-landing-discipline` skill's five dismissals names it, each needle a hit names on its own.
  - A hit of an identifier kind is a privacy finding; a hit of the `provenance` or `figure` kind is flagged against the fixture it describes, or the commit whose trailer it is, never as an identifier, and a fixture confirmed real follows the redaction page's fixture rule, the history rewrite included.
- **The commit's builder** is read as the bullet of the same name under `references/reading-the-fleet.md`, Reporting Discipline, says.
- A commit pushed between two reports is caught at the next one, not before the push.

  The check that runs before anything merges is the landing gate's. The PR-side text (title, body, comments) is also the landing gate's read, and this read covers what leaves a worktree as commits.

The landing gate in direct mode runs the same read over the frozen branch, `--fixture` named when a fixture is replaced (a retained old figure sits on an unchanged line, which no patch shows), and, for a patch still uncommitted, over the index in place of the commits, since HEAD has not moved.

```bash
# committed on the frozen branch
bun --cwd "$wt" "<pr-landing-discipline skill-dir>/scripts/pii-grep.mts" \
  --range <base-remote>/<mainline>...HEAD --needles "$NEEDLE_FILE" \
  --fixture <path of the replaced real-data fixture>
# staged, not yet committed: the index is the frozen content, the message the proposed one
bun --cwd "$wt" "<pr-landing-discipline skill-dir>/scripts/pii-grep.mts" --staged \
  --needles "$NEEDLE_FILE" \
  --message <file holding the proposed commit message> \
  --fixture <path of the replaced real-data fixture>
```
