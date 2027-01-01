---
name: rubber-duck-review
description: Use when asked to rubber duck a change, get a second opinion, or run an independent cross-model review of code changes or a document.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Rubber Duck Review

Get a second opinion on code changes or a document from a different model while you keep ownership of the task.

## When to Apply

Use this skill when someone asks for:

- `/rubber-duck-review`
- "rubber duck my changes"
- "get a second opinion on this"
- "review this with another model"
- "audit this": three reviewers from three different models, never one (step 2's fan-out for code; step 2b's panel for a document, the two roles covered among the three). One second opinion is a review, never an audit.

## Workflow

### 1. Pick the reviewer

- Prefer a dedicated review tool when one is available.
- Use a reviewer that is different from the current model when possible.
- **If no dedicated tool exists,** fall back to a read-only CLI invocation through this skill's `scripts/run-review.mts` (step 4). Pick the reviewer by which model _you_ are:
  - If you are currently using **Claude** -> `codex`, fallback `copilot`.
  - If you are currently using **Codex or GitHub Copilot** -> `claude`, fallback `copilot`.
- **Never** let the reviewer write files, edit code, or run unrestricted shell commands outside the snapshot copy (`references/codex.md`).

The fact behind a change often lives on a provider's page, not in the diff (the platform-claims rule in `references/reviewer-prompt.md`), so every reviewer gets the web it can have. Step 4's The reviewer argument says which web each has and how the script holds each read-only.

### 2. Large change sets: fan out one review per section

- **A single broad review of a big diff is shallower than several focused ones.**
  - Split the change into logical **sections** (each new command/module, each script, the CI/release config, a parity pair).
  - Run one review per section in parallel, each scoped to its files.
- **Run only as many at once as the machine and the reviewer backend handle without stalling.**
  - About three is a safe start.
  - Many simultaneous codex sessions can saturate the backend and hang.
  - A stalled batch gets smaller, never larger.
- **A silent reviewer is killed by the launcher.**
  - Every launch carries `--stall <seconds>` (default 900): a stream with no byte for that long gets its reviewer killed, process group included, and the review fails as `stalled: no stream event for 900 s`.
  - Every byte on stdout or stderr resets it, so a slow review that keeps talking is never a stall.
  - Raise it for a reviewer that prints nothing until the end (copilot) on a very large change.
  - Relaunch that one review once.
  - Specimen: a codex round sat three hours behind a stuck browser-extension host it had spawned, silent, while a 3600 s wait ran.

### 2b. A document is judged, never re-read

Two roles, each with a judge, a context, a scale, and a bar:

- **The reader**
  - **Judge:** a model that did not draft it.
  - **Context:** the artifact alone, nothing of the drafting thread.
  - **Scale:** stated in the prompt: 1 to 5, each rung named, the passing rung too.
  - **Bar:** the weakest realistic judge (below).
- **The gatekeeper**
  - **Judge:** a second judge, same or another model, no shared context.
  - **Context:** the artifact and its acceptance criteria, nothing else. For a page, the acceptance criteria are the `/writing-style` skill's Review Criteria and its kind's, named, never pasted: the `/working-text` skill's for text a reader scans to act, the `/understanding-text` skill's for text a reader studies. For a pass of the `/writing-loop` skill, the gatekeeper gets the criteria on what that pass owns, plus the diff, the fix notes, the owner map, the owner's locked-region list, and the pass's questions from its `references/passes.md`, the one exception to "nothing else": the questions ask what changed.
  - **Scale:** stated in the prompt: pass or fail per criterion.
  - **Bar:** the weakest realistic judge (below).

The bar is the weakest realistic judge's decision: a pass from a stronger judge that fills the artifact's gaps does not count.

A non-code artifact (prose, a document, written answers) gets this panel, never its author's re-read: at least one judge per role, and for an audit, the count When to Apply sets.

The panel judges the artifact. A PR that changes a page stays a PR review with its PR text (the redaction read) and companion criteria, which the panel adds to, never replaces.

A judge's context is the context its role names above and nothing more: step 3's review-only line, how to see the artifact, and report format stay, while the PR text, prior-fix list, and companion criteria go (`--criteria none`).

The score goes in `summary`. Under the bar, or a failed criterion, it is also a `blocking` entry, and step 7 holds it.

A result is keyed by the artifact's commit once committed, and for a staged draft by the hash of the exact reviewed content (`git rev-parse :<path>` prints the index blob). A later judgment of a later revision then shows the progression. Steps 4 to 7 run unchanged.

### 3. Craft the prompt

- Ask for a review of the relevant changes and surrounding context only.
- Always include: `This is a review-only task. Do not edit, write, or modify any files. Only read and report findings.`
- **Tell it how to see the change,** naming the same target the convergence gate scopes to, rather than pasting diffs. It follows imports and cross-file behavior better that way.
  - Before a commit, that is "run `git --no-pager diff --cached` and read the new files".
  - For a branch or PR, it is "run `git --no-pager diff <base>...HEAD`" with the branch's actual base.
  - `git diff HEAD` is neither: empty on a committed branch, and polluted by unstaged edits before a commit.
- Ask for **prioritized** findings (blocking vs non-blocking), and ask it to say so plainly if the code is correct. This keeps re-reviews terminable.
- **The report is one JSON object:** `blocking`, `non_blocking`, and `unverified` arrays of `{where, claim, evidence}`, a `recorded_not_built` string array, and a `summary`.
  - Paste the report-format block from the template.
  - Every reviewer has only the prompt to go on, and the script's own reading of the final message holds each to the same contract.
- **Paste the project's operating envelope line** into its slot, from the repository's agent instructions (the `/never-twice` skill's floor owns it).
  - No line, or one that does not cover what the change touches, is one question to the user before the launch, with a recommendation.
  - The answer goes into that file in the same change when the change is yours, and into the prompt alone for a review of someone else's PR (the `/reply-and-review-discipline` skill).
  - A document judge (step 2b) gets no line: it judges an artifact, not a product.
- If the user has already declined or reverted something in this thread, add a short `Already decided / out of scope` section so the reviewer does not keep re-raising it.
- On a re-review, state which fixes were already applied so it focuses on what remains.

`references/reviewer-prompt.md` owns the template, how the driver fills it, and the `## Companion review criteria` section the launcher appends. A review through a dedicated tool (step 1) never passes the launcher, so its prompt gets the same block pasted from `bun "<skill-dir>/scripts/run-review.mts" criteria`.

### 4. Run the reviewer

This skill ships `scripts/run-review.mts` (the path is relative to the installed skill folder, not the repo under review). It encapsulates the launch pitfalls (`references/report.md` lists them under What the launcher guarantees).

`bun "<skill-dir>/scripts/run-review.mts" --help` lists every form, flag, and exit code.

Write the step-3 prompt to a tmp file and pass the reviewer name plus that file. Several agents (or several sections of one fan-out) review at once on one machine. A predictable name such as `/tmp/rubber-duck-prompt-<section>.md` lets one writer overwrite another's prompt before the script reads it, so the script mints the path (`references/report.md` says how the minted directory lives and goes, under The scratch dir).

Where the harness sandbox refuses a Bash heredoc whose text contains git commands (some agent-worktree setups do, unable to verify the command stays inside the worktree), write the prompt file with the harness's file-writing tool:

1. **Mint the prompt path,** one call per review section. Shell state does not survive between tool calls, so copy the printed path by hand:

   ```bash
   bun "<skill-dir>/scripts/run-review.mts" prepare api-gateway
   ```

   It prints e.g. `/tmp/rubber-duck-prompt-Kq3mZp/api-gateway.md`.

2. **Write the step-3 prompt to that path** with the harness's file-writing tool (a heredoc with a quoted delimiter serves where the sandbox allows it).
3. **Then, in one shell call:**

   ```bash
   prompt_file="/tmp/rubber-duck-prompt-Kq3mZp/api-gateway.md"
   bun "<skill-dir>/scripts/run-review.mts" codex "$prompt_file"  # codex|claude|copilot per step 1
   ```

#### The reviewer argument

- **`codex`:** `references/codex.md` owns its launch: the `codex-acp` adapter and its `read-only` mode, its web search and `CODEX_CONFIG`, the sandbox probe, the snapshot copy, and `--network`.
- **`claude`:** runs the `claude-agent-acp` adapter on PATH (`npm install -g @agentclientprotocol/claude-agent-acp`) as an ACP session in Claude Code's `plan` mode: its read-only tools run unasked, and a write or a plan approval asks and is refused; claude then ends the turn, and the review fails naming it.
  - The web it has: plan mode's web search and fetch tools, where its settings let them run unasked.
  - One that asks is refused like any other request.
  - The trajectory shows the denial. The review fails when claude ends the turn on it, and a refused read counts as no read, so a turn that goes on fails too when nothing else read the change or a named page.
- **`copilot`:** runs `copilot -p <prompt> -s --available-tools=view,rg,glob --deny-tool=write --deny-tool=shell --disable-builtin-mcps`, plus one `--add-dir` per companion page's skill directory. Last-resort fallback, so prefer codex/claude. Its limits:
  - The read-only tool allow-list lets it read and grep files, but it cannot shell out, write, reach MCP servers, or spawn subagents.
  - No shell means no `git diff` and no typecheck, so name the files to read.
  - It does not stream JSON, so there is no liveness signal, no trajectory in the report, and no tool-call check on its verdict. It has no schema flag, so only the prompt asks it for the JSON object.
  - No web at all, so it reports every platform claim as unverified.
- **Read-only still lets codex and claude self-check:** they can run read-only commands (grep, `git diff`, typecheck) but writes are blocked, while copilot can only read and grep files. That self-checking makes findings concrete.
- **Note:** a read-only sandbox can block temp-dir creation, so the reviewer may skip tests that need to write.

#### Flags and the run

- **Foreground (the default) blocks until the reviewer exits,** so give the tool call a generous explicit timeout. Subagents (worktree builders, spawned workers) run the launch foreground under one, or `--background` and then wait in bounded foreground calls (`references/report.md`): a worker that ends its turn waiting for a background reviewer's completion notification never gets one.
- **`--background`:** `references/report.md` owns its two printed lines and the wait that follows.
- **`--network`:** `references/codex.md` owns it.
- **`--stall <seconds>`:** step 2 owns it.
- **`--criteria <name>[,<name>]` or `--criteria none`:** the companion criteria in `references/reviewer-prompt.md` own it.
- **Runtime:** `bun` 1.4.4 or newer (the frontmatter read uses its YAML parser, and the copy's `CODEX_HOME` goes through its native realpath, which an older bun resolves by the text).
- **Exit codes:** `references/report.md` says what to do on each.
- **The shipped script and these citations** (the reviewer invocations, the flags, the failure verdict) are kept in sync upstream. Where they disagree, trust the script and report the drift.

### 5. Act on the printed verdict

`references/report.md` owns what the launch printed and left behind: the three exits and what each asks of you, the report's fields, the wait after a `--background` launch (the lead's single wait and the subagent's repeated call), and the scratch dir with its capture.

A verdict whose trajectory shows a single `git diff` and no reads of the changed files is a weak review. Sharpen the prompt (name the files) and relaunch.

### 6. Apply findings thoughtfully

- **Treat valid "non-blocking" feedback as real work** when it is a correctness or maintainability finding with a demonstrated effect in this change.
  - A small, obvious hardening that rides along in the same change is fine (an exit-code check beside a version check, a bound where a bound is one argument).
  - The stop sign is the cascade: when each review round finds one more hypothetical bypass of the last hardening, the target is widening. Keep the first round's minimal form and record the rest under `Recorded, not built`.
  - A defect found in a later round is still work under the first bullet when ordinary use inside the operating envelope produces it; a construction nothing inside it produces is not, whatever the round.
  - Items under `Recorded, not built` are not work: leave them in the report and open no task or PR for them, unless the user asks. Whether strangers' input or a hostile caller is inside the envelope was settled once, when the project's line was written (the `/never-twice` skill's floor), never per item.
- **Fix valid non-blocking findings as well as the blocking ones,** including fixes that improve maintainability (clearer naming, removed duplication, simpler structure).
  - A `blocking` entry whose claim begins `Ask the owner:` is a question, not a finding: put it to the user with the library, the system that owns the semantics, or the envelope condition named, and build nothing on it until they answer. It holds the change like any blocking finding.
  - Skip a valid finding only when the fix would conflict with the design, reach outside the change under review, or go against an explicit user decision. Record why.
  - A confirmed library finding on code the change depends on is never skipped as outside the change: it becomes a follow-up task, an issue or the session's task list (the `/code-standards` skill's rule). A large library or an unclear fit waits on the owner's answer first.
  - A finding you judge incorrect or inapplicable is not skipped but rejected, per the next bullet.
- **Do not blindly accept every finding.** If you disagree, explain why, and watch for fixes that would conflict with the design (e.g. a suggested guard that breaks a legitimate path).
- **An "add a test" finding that names no fact the test would pin** beyond what the source says is rejected with that reason, whichever reviewer raised it. A deletion with no behavior of its own is proved by the census in the PR body or landing report, not a test.
- **If a finding conflicts with an explicit user decision,** follow the user and record that the issue was intentionally skipped.
- **An `unverified` entry is yours to settle, never to drop.** Nothing in that list is a finding, and nothing in it is a pass.
  - Check the claim against the platform's current documentation yourself and name the page in the PR body or landing report. A claim the page contradicts is a defect to fix.
  - One you cannot verify goes to the user, whose decision, recorded beside the claim, settles it.
- **Re-validate after each batch of fixes before re-reviewing:** the typecheck, where the language has one, plus the tests the change and its proof touch, never the full suite CI runs anyway.
  - A long run carries an explicit timeout, and a process is stopped by the PID you spawned, never by pattern.
  - Where CI minutes are metered or scarce (for example a private repository on a metered plan), the full check runs locally once before the push instead, and if you are not sure which kind it is, ask the user, or the lead when one briefed you.
  - The `/pr-landing-discipline` skill's Companion Gates bullet owns that exception, and step 6 stays with the targeted runs above.

### 7. Re-review until it converges

- After applying fixes, **re-run the review** on the updated state, one review per section, not a single overall pass.
- **Repeat until no valid blocking findings remain,** every non-blocking finding has been handled per step 6 (fixed, skipped for a recorded reason, or rejected as incorrect or inapplicable), and every `unverified` claim is settled per step 6.
  - That convergence IS the gate: nothing commits or lands until the review has converged on the exact final content of the change being landed.
  - At commit time that is the staged diff, since Git commits the index, not the tree. At merge time it is the branch or PR diff.
  - This is the single definition of review convergence. Skills that gate on it (e.g. `/pr-landing-discipline`'s Converged) point here rather than restating it.
- **A round whose only rows are states outside the operating envelope is converged.** Drop the rows; nothing is relaunched for them.
  - Every such row is one finding class for the toil budget (the `/pr-landing-discipline` skill's `references/bot-comments.md`, Recurring finding classes). A second round of them sends the driver to the prompt as sent, the launcher's kept snapshot (`references/report.md`, The scratch dir) or the prompt given to a dedicated tool, to check its line before any third round.
- **A converged report names the rubric it ran against:** the prompt file's path, or a one-line digest of its criteria (the report's `criteria` list plus the prompt's own), the operating envelope line it ran under, and its `Already decided` list.
  - Instructions move mid-run, and a lead reading "converged" needs to see which version it converged on.
  - Specimen: three builders reported "converged" against a rubric the owner had superseded while their rounds ran; nothing in their reports showed it. One line per report would have.
- **A gate is judged by its yield.**
  - Keep a count per gate (a reviewer, a criteria page, a standing question) of what it found across rounds; a finding two gates both ask for counts for both.
  - One that found nothing across a day of rounds is retired, the count in the report, under the `/never-twice` skill's Deleting a Guard. A retired reviewer in an audit or a document panel is replaced, so the three models and the one judge per role stay.

### 8. If these instructions don't work, fix the skill

- **Fix the skill when a step fails in practice and the root cause is the instructions themselves** (a documented flag no longer exists, an extraction rule misses the verdict, a copy-paste block breaks in a reproducible way).
  - Work around it to finish the current review, then capture the fix so the next run doesn't rediscover it.
  - First rule out transient causes (backend outage, sandbox restriction, local tool config). Those are not skill defects.
- **This applies to you, the driving agent.** The reviewer stays read-only per step 1.
  - Fix the skill only where you can edit its canonical source: in the authoring repo, edit the affected skill sources directly (`SKILL.md`, `references/`, or `scripts/`).
  - From an installed or vendored copy, or when you're not authorized to write, report the defect and your proposed fix to the user instead.
- Fold the root cause into the relevant step rather than appending a one-off note, and keep the copy-paste blocks runnable as written.
- A skill edit is a working-tree change like any other: finish the review with the corrected instructions, and put the edit through the same validate, review, and converge gate (steps 6 and 7).
