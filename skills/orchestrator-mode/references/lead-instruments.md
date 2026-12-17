# The Lead's Instruments

This page owns the three scripts that stay the lead's, and the landing they verify: content claims through `probe.mts`, standing states and grants through `ledger.mts`, pinned copies through `baseline.mts`, and the checks that prove a landing. The worktree reading they sit beside is `references/reading-the-fleet.md`'s.

## Content Claims: probe.mts

Any claim about file content ("the sentence landed", "the key set matches", "this track touched only its territory") runs through the probe script, never a raw grep. The two calls a landing needs, a token table run against a tree and a track's changed set:

```bash
bun <skill-dir>/scripts/probe.mts tokens /tmp/fleet-<sessionId>/tokens.json <worktree>
bun <skill-dir>/scripts/probe.mts set <worktree> <branch-point>
```

Every result is evidence-bearing or a loud error, never a bare number:

- **Each match carries the START line's text plus its line range.**
  - A whitespace-normalized match can span lines: `endLine` marks the span's last line, and the remaining lines are NOT attached, so open the file at that range to inspect the full span.
- **Probed paths are existence-validated** before any zero is trusted.
- **JSON is parsed** rather than grepped.
- **Change sets union** committed and dirty paths.
- **Literal matching is fixed-string, token-bounded for ASCII word characters, and whitespace-normalized.**
  - An ASCII literal embedded in a longer word or filename does not count (so `release.yml` can never match `update-release.yml`).

  Every whitespace run in both literal and text collapses to a single space before matching, so a reflow that rewraps a paragraph across line boundaries cannot produce a false 0 by construction.
- **Exit semantics differ by subcommand.**
  - `tokens` and two-file `json-keys` are checks: exit 0 is a verified pass, exit 1 a failed check.
  - `count` and single-file `json-keys` and `set` are measurements: exit 0 means the measurement succeeded, and the verdict is yours to read from the value and evidence.

  Exit 1 is also any broken probe (a vanished file fails every token loudly, so a negative token can never read a missing file as 0 occurrences and silently pass). Exit 2 is usage.

A `tokens` table is a JSON object mapping tree-relative files to token lists, each token a `text` plus an `expect` of a non-negative integer or `">=1"`:

```json
{
  "docs/guide.md": [
    { "text": "the exact sentence that must appear twice", "expect": 2 },
    { "text": "the removed line that must stay gone", "expect": 0 }
  ]
}
```

Per-locale content needs per-locale tokens: two locales can share a script and still differ in WORDS, so a claim verified against zh-cn wording says nothing about zh-tw. Each locale's file gets its own entry in the table.

The token-boundary guarantee is ASCII-only (word characters are `[A-Za-z0-9_-]`). For CJK or accented content boundaries are NOT enforced, so a short literal embedded in a longer word still matches. Make per-locale tokens distinctive by CONTENT (longer spans, punctuation anchors) rather than relying on word boundaries.

Pin each token to a stable PREFIX of its line, never through the line's terminal punctuation. A sentence extended in place turns its period into a comma, which breaks a through-punctuation token while the content it pinned survives (production false positives have had exactly this shape).

The judgment that stays with the operator:

- **A count is a pointer to go look. It is never a finding.**
  - The probe attaches per-match evidence (the start line's text and the line range) precisely so you read it before flagging.
  - For a match spanning lines, open the file at the range to see the full text.

  Even textbook-looking alarms can dissolve one after another in a single shift when you print the actual lines. A generated file can be dirty while its generated rows stay byte-identical.
- **Availability bias is an instrument defect.**
  - A freshly-primed hazard becomes the assumed explanation for the next zero, and unlike a bad grep it produces a confident, plausible, well-written WRONG answer (a token read 0 from staleness and was diagnosed as the reflow split primed earlier in the shift).
  - Reading the evidence lines is the only cure here too.
- **Every narrowed variant of a working probe is a NEW probe** and needs its own positive control before its empty is trusted. The rule and its worked example live in `/verify-with-controls`.
- **Resolve spreads and follow moved definitions by searching, never by pinned path.** A path-pinned check counts 0 and passes silently after the definition moves.

## Standing States: ledger.mts

Per-worker standing state lives in a ledger file the LEAD creates at session start, so it survives the lead's context loss, a monitor handover, and a session handover. The lead reads every daemon event against it before acting, and a monitor subagent checks every would-be flag against it before reporting: an `idle` on a parked worker is expected, a head move on one is not.

The standing states are `active`, `dormant-by-design`, `landing-gate`, and `landed-swept`.

`init` does not create parent directories. Quote the `grant` wording and every glob, or the shell splits the wording and expands the globs:

```bash
mkdir -p /tmp/fleet-<sessionId>
bun <skill-dir>/scripts/ledger.mts /tmp/fleet-<sessionId>/ledger.json init
bun <skill-dir>/scripts/ledger.mts <file> state <worker> dormant-by-design
bun <skill-dir>/scripts/ledger.mts <file> grant <worker> "<wording>" "<glob>"...
```

`retract` takes a unique prefix of the flag's hash.

Saves are temp-plus-rename atomic. `init` is an atomic create-if-absent (it never clobbers an existing ledger). The mutating commands (`state`, `flag`, `retract`, `grant`) run under a lockfile, and a mutation never proceeds unlocked.

So duplicate flags are refused globally even under concurrent writers, dormancy is a lookup, and grants keep their exact wording for later literal-vs-intent re-reads. Without this, a lead's "X is parked on purpose" decision evaporates at the next context compaction and the same false suspicion re-fires on each `idle` event or sweep.

What still counts as an event on a parked worker:

- **A `dormant-by-design` worker's only reportable events:**
  - its worktree vanishing
  - its HEAD moving (new commits appearing OR an amend/rebase, where the commits-ahead count may not change)
  - new dirty or untracked files appearing while parked
- A `landing-gate` worker's branch may legitimately gain a fix commit or disappear entirely (verified landing).

Two disaster-shaped non-disasters:

- **HEAD == the measured base ref at 0-ahead/0-behind is the post-landing-swept signature only with a CLEAN tree**, and only when the session's selected mainline IS that measured ref.
  - Pass `--base <mainline>` for sessions targeting a non-default mainline, so the signature reads against the branch the session actually lands on.

  With a dirty tree it is the opposite, a deliberate WIP collapse mid-build (rebase the WIP commits, then reset onto the new base). A package of dozens of files reads as vanished this way. The discriminators are the dirty count and the reflog, and `parent..HEAD` sizing is meaningless after the reset because HEAD is no longer the track's commit.
- **A falling insertion count on a removal track is the expected direction, not lost work.** Reconcile it arithmetically against the folded-in rounds instead of flagging.

## Pinned Copies: baseline.mts

A whole-file ownership claim is an exact copy pinned before the risky step and compared after it, byte for byte, so drift is a visible diff and never a count. `pin` takes its file arguments relative to the tree root (the worked calls are under Verifying a Landing).

A failed `pin` leaves the previous baseline in place, so a `check` after it can pass against the old set. The lead proceeds only after a `pin` that exited 0.

## Verifying a Landing

- **Verify by ancestry on the mainline's remote tip**, never by inferring from a worktree's disappearance.
  - The tip is `FETCH_HEAD` after `git fetch <base-remote> <mainline>` (`references/landing.md` defines `<base-remote>`), never a cached `origin/main`.
- **In a cherry-pick, rebase, or squash-merge landing workflow, verify by PATCH CONTENT** (subject match + patch diff + files exist at the mainline's remote tip), never by sha.
  - The worktree's sha is never the landed sha, so a sha-identity rule reports every successful landing as lost work.
- **The rebase is the risk, not the intent.**
  - "Did this track touch the file" and "did this track's rebase preserve the file" are different questions.
  - A clean replay can drop another landing's lines with no conflict marker, and the silent no-op is the failure that hides.

  The check is executable, not hand-minted: `pin` before the rebase, `check` after (Pinned Copies above). Drift, including a deleted line coming back, is a visible diff:

  ```bash
  bun <skill-dir>/scripts/baseline.mts pin   /tmp/fleet-<sessionId>/baseline <tree-root> <file...>
  bun <skill-dir>/scripts/baseline.mts check /tmp/fleet-<sessionId>/baseline <tree-root>
  ```

  For specific-line claims in shared files that several landings edit, run a `probe tokens` table (schema in Content Claims above) on every post-rebase tree and again on the mainline after each landing, regardless of what the track meant to touch. `"expect": 0` pins a line that must stay deleted.

  Check the number, never mere presence. In a removal wave the hazard inverts: the real failure is a DELETED line coming back, which a presence check cannot see, and the collisions of one such wave all had resurrection as their real hazard.
- **A rebase can silently no-op as well as silently drop.**
  - Before an INDEPENDENT behind track (one whose branch does not already contain the sibling's content) rebases across a sibling's landing, run the SIBLING's token table against the un-rebased tree (it must FAIL there) and again after the rebase, where it must pass.
  - The flip proves the replay genuinely happened, independently of the ahead/behind counts.
  - Two measurements, one conclusion.

  The flip is INVALID for a dependent (stacked) successor. Its branch already contains the sibling's tokens before the restack, so the pre-restack probe correctly passes and the rule would report a false failure. Verify dependent successors by stack ancestry and the per-site postconditions in `references/landing.md` instead.
- **A disjointness claim is bound to when it was measured.**
  - A track measured disjoint at spawn can grow into a real collision with a sibling that is already strict-ready.
  - Re-verify with `probe set <worktree> <base>` whenever a track's file set grows, never once.
- **Executable landing baselines, negative-controlled.**
  - For a wave where each landing ships whole files, keep one runnable per-landing check: file presence, a minimum size, and a structural count (exported symbols, section headings: something a mangled merge cannot preserve by accident). Then negative-control the CHECKER itself, in addition to its tokens, against a ref that lacks the files (the pre-landing mainline), per `/verify-with-controls` rule 6.
