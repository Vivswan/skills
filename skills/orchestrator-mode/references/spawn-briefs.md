# Spawn Briefs

Every subagent spawn brief is self-contained. The agent may lack the task board, the plan, and the session history, so the brief carries everything. A brief, and any report a person reads back, follows the `/working-text` skill for its shape.

This page owns the template and the checklist. The rules behind the checklist's items, and a worked brief, are `references/spawn-mechanics.md`'s.

## The Owner's Standing Rules

Every brief to any builder or reviewer opens with the owner's standing rules, verbatim, before the task. The owner checks for them.

The block below is the template. Once per session the lead fills each `<...>` from the repository (its AGENTS.md, CONTRIBUTING, and lint config) and the user's standing instructions, adds the user's own rules under it, and pastes the result as is into every brief. No session path or identifier goes into it.

```text
OWNER'S STANDING RULES (verbatim at the top of every brief)
- Write for a reader who takes in pictures faster than prose. Everything the owner reads (PR title
  and body, page text, replies, your report) leads with a picture: a table, a before/after, a strip,
  a code block. Short sentences. One idea per paragraph. Explanations sit beside what they
  explain. Plain ASCII punctuation.
- Commits carry the identity the repository states (<its AGENTS.md or git config>), never another
  account. No Co-Authored-By or "Generated with" trailer for an agent or a tool (the /code-standards
  skill); human community credit stays where the repository allows it.
- Commit subjects and the merge method follow the repository's convention (<Conventional Commits
  and squash, or what its CONTRIBUTING says>). PRs open as drafts. Never flip ready, never merge.
- A cross-model review before every commit (the /rubber-duck-review skill), re-run on the final
  content until it converges. Its step 6 says what a finding must show to be built and what is
  recorded instead; reply to and record everything else.
- Local runs before a push are targeted (the /pr-landing-discipline skill): the typecheck where the
  language has one, the tests the change touches, and the repository's own static gates (<lint,
  docs check, ...>). The full check: <never locally, CI runs it | once before the push, CI minutes
  are metered or scarce>.
- The repository's caps and toolchain hold (<line length, test-file lines, the script language
  and runtime, from its AGENTS.md and lint config>), and so does its rule on generated and
  installed files (<which it tracks, which it never commits>).
- Compatibility follows the repository's AGENTS.md. Where it keeps none, an old shape, key, flag,
  or behavior is deleted outright, never kept beside the new one (the /craft-skills-and-memories
  skill owns it for a skill).
- The `/pr-landing-discipline` skill's PII script over the diff, the commit message, and the PR
  text with the session's needle file exits 0. Exit 1 is hits to read, each dismissed only as
  that page allows and named in the report. Exit 2 or 3 is a run that read nothing, and neither
  passes. A binary file its closing block lists as not read, or a replacement it lists under
  `no figure in`, is read by eye, the replacement against its old file, before the gate clears.
- Never touch the owner's configs: no Codex config dir (~/.codex, or CODEX_HOME), no Claude Code
  config dir (~/.claude, or CLAUDE_CONFIG_DIR), no dotfile of theirs.
- No CI watcher of your own: the lead's daemon watches every PR. Read back every write (push, reply,
  resolve). A thread reply counts only when its review state is COMMENTED, not PENDING.
- Read your inbox before every commit. One bundled brief per commit. When asked, confirm the list
  back to the lead before building.
- Clean up every temp file and worktree you create. Report with read-back facts (sha, counts, exit
  codes), never intentions.
```

The checklist below is what the rest of the brief carries. Items 16 and 17 name the needle file the PII line refers to, and item 19 the read-back commands.

## Checklist

Every brief includes:

1. **The full task contract inline.**
   - Goal, acceptance criteria, and the definition of done.
   - Never say "see task #N", because subagents may lack the board tools.
2. **An explicit file whitelist and do-not-touch boundary.**
   - The territory the agent owns, plus any shared files with region-level grants (e.g. one CSS file's disjoint regions).
   - This is what lets sibling branches merge without conflicts.
3. **The gates to run, targeted,** and the instruction to run its own review loop before signaling done.
   - A typecheck where the language has one, then only the tests the change and its proof touch: the changed files' tests, the named census or proof target, one e2e slice when a scenario is the target.

     Never the full suite, the repository's aggregate check command, or a lint-plus-build sweep: CI runs those. A wider local run states its reason (an unknown target) and happens at most once per PR.
   - The brief says whether CI minutes are metered or scarce (for example a private repository on a metered plan).

     Where they are, the full check runs locally once before the push instead. A brief that does not say is a question back to the lead, and a lead who is not sure asks the user.
   - Only as many gates run at once as the machine and the reviewer backend handle without stalling (about three is a safe start), every long run carries an explicit timeout, and a process is killed by the PID the agent spawned, never by pattern.
   - Every wait is a short foreground call repeated, never one long call: each wait is its own foreground tool call, never a shell loop, which is one long call again, since a call that outlives the harness's foreground limit is moved to the background and never wakes an idle subagent (`references/spawn-mechanics.md`, The Stop-and-Wait Ban, and the review block is the `/rubber-duck-review` skill's step 5).
   - The install comes first.

     A fresh worktree has no installed dependencies. Hooks may fail without them, and some runners resolve the parent checkout's binaries and pass anyway, so the brief's first command after item 14's worktree preflight is the repository's own install (for example `npm ci`, `bun install --frozen-lockfile`, `uv sync`).

   After a lead directive, the builder's re-review prompt states what changed since the last round. When the directive changed the diff's shape, the builder rewrites the amended commit's body to match (the directive can say so explicitly). With `--amend --no-edit`, stale bodies can recur across a wave.
4. **How to signal completion** (e.g. message the lead) and the handoff contract: commit finished work to the worktree's branch (never push unless the brief says so) and include the branch name, commit subjects, and any escalations in the signal. The final signal is the only permitted stop.

   In PR-per-track mode the brief NAMES THE ACTOR: either the builder pushes its branch to the remote the brief names, opens the PR, and signals the URL and head, or it stays no-push and the lead does both. In a fleet the lead's own daemon has the PR, so a builder never runs `watch`. Outside a fleet the default recipe stands.
5. **For a teammate-style (named) agent whose REPORT matters, the delivery mechanism itself:** the brief REQUIRES an explicit SendMessage to the lead carrying the report, as the agent's final act, and says why.

   In Claude Code the harness delivers nothing else for a named (teammate) spawn. An unnamed one-shot spawn's output comes back to the spawner automatically, but a named agent's final text reaches nobody. A teammate that ends its turn with the report as prose has reported to no one.

   Silent strandings recurred through one production session, and the trap bit again in a later one whose briefs only said "report to the lead".

   Codex hands a named agent's final output to the spawner on its own. The explicit message costs nothing there and keeps one brief shape across harnesses.
6. **The stop-and-wait ban** (`references/spawn-mechanics.md`, The Stop-and-Wait Ban).
7. **The comment rules and the TODO ban** (`references/spawn-mechanics.md`, The TODO Ban).
   - Comments only for what code cannot show.
   - Where the `/code-standards` skill is installed, the brief points builders at it for the full house standards.
8. **The out-of-territory rule:** anything broken or wrong found outside the agent's file whitelist is reported in the completion signal, never fixed silently. A silent out-of-territory edit collides with another agent's territory, and a silently dropped finding is lost.
9. **The inbox-reconciliation rule** (`references/spawn-mechanics.md`, Final Signals Reconcile the Full Inbox): the final signal enumerates every lead message received, with one line of evidence per directive.
10. **The idempotency rule** (`references/spawn-mechanics.md`, Directives and Steps Are Idempotent): every directive and every briefed step is safe to arrive twice, late, or after the fact. A late arrival is also checked for supersession before acting, and genuinely non-idempotent operations are named in the brief.
11. **For a long-running service agent (the monitor subagent of `references/fleet-monitor.md`, The Monitor Subagent, or a watcher over something no daemon polls): the standing-state channel.**
    - The brief names the session ledger as where standing state arrives, re-read every sweep or check, and requires every lead directive received as a message to be acknowledged in the NEXT report, the per-report form of rule 9.
    - The lead's side is `references/reading-the-fleet.md`, Reporting Discipline.
12. **Scratch files go to /tmp, never the worktree, at a unique per-agent path.** A review prompt or helper script written into the worktree blocks the clean-tree landing criterion and is one `git add -A` away from riding into the commit.

    The /tmp path is a `mktemp -d` taken once or an agent-named directory, never a fixed name like `/tmp/commit-msg.txt`. Builders sharing that path can overwrite each other's messages, leaving one track's commit with another track's message (content unaffected).
13. **Prompt and scratch files are written with the harness's file-writing tool, one plain command per step.**
    - Where the harness sandbox refuses heredocs or compound commands mentioning `git` (some Claude Code sandbox setups do, even for `git` inside a quoted prompt, as too complex to verify they stay inside the worktree), each refusal costs the builder a step. Builder after builder can rediscover the same refusal in one wave.

    So the brief says: write prompt and scratch files with the harness's file-writing tool, or with one plain command where it has none, and restore a mutated source with `cp` from a `/tmp` backup rather than a git command chained into the mutation. The rule costs nothing where the sandbox is lenient.
14. **Every git command in the brief names the worktree: `git -C <absolute worktree path> ...`**, never `cd <worktree> && git ...`.
    - The compound form trips item 13's sandbox rule where it applies, and `git -C` is one command.
    - A shell's cwd is not a fact about the worktree: a teammate's cwd reset to the main checkout between turns, and its `git reset --soft` moved local main (restored, nothing pushed).

    The same holds for every cwd-sensitive tool: package scripts run as `bun run --cwd <worktree> <script>`, and `bunx` has no `--cwd`, so a formatter runs as `cd <worktree> && bunx biome check --write <files>` in one call. From another directory, `bunx biome check --write <absolute paths>` skipped the repository's biome.json and retabbed whole files (restored from the index), and `bun run test` fell through to the shell's `test` builtin.

    The builder's FIRST command is the preflight `git -C <worktree> rev-parse --show-toplevel`, before any install or edit. It must print back the ABSOLUTE worktree path the brief declares: never the main checkout's path, and never a mere "somewhere under the harness's default worktree directory" test (Claude Code's `.claude/worktrees/` is one harness's default, not a fact about the worktree).

    A worktree-isolated spawn once did not materialize, and the builder was editing the main checkout.

    Under worktree isolation the lead's own checkout is never a target either: no checkout, cherry-pick, stage, or reset there, whatever a directive seems to ask. One builder cherry-picked its finished track onto main in the lead's checkout and staged it there, beside the lead's own uncommitted work. A shared checkout is the other isolation mode, under the `/worktree-hygiene` skill's ownership rules instead.
15. **The test rule: red-then-green for BEHAVIOR changes only.**
    - A deletion with no behavior of its own (an unused setting, a dead path) is proved by a census, grep counts before and after, in the PR body or in the landing report with no PR. Never by a test manufactured so that something goes red.

    Every new test says in its name or first line what would drift silently without it, and one that restates the source it reads is deleted, not committed. Where the `/code-standards` skill is installed, its `references/tests.md` owns the rule. Briefs demanding red-then-green for every change can produce PR after PR of yaml-restating workflow tests in a single day.
16. **The PII rule, in every builder brief, and applied by the lead to the brief itself.** Nothing the builder publishes (commits, PR title and body, code, test fixtures, docs, review replies, CI comments) tells a reader who the owner is, how they work, or how their machine is set up.

    The `/pr-and-issue-discipline` skill's `references/redaction.md` owns the definition, the one substitute per kind, and what stays. The brief points there rather than listing them. A builder treats brief text as safe to copy, so the lead redacts before pasting.

    Production: one builder lifted the owner's real account login from terminal output in its brief into test fixtures and a PR body (replaced with `work-bot`).

    The lead never pastes a value measured from the owner's environment into a brief. A figure the brief needs comes from a synthetic scratch corpus, per the `/code-standards` skill's `references/tests.md`, which also keeps the deletion census of item 15 real.

    Production: a statistical profile measured from the owner's real sessions sat committed as a test fixture until a later sweep found it. Replacing it took a hand-written fixture, a fingerprint grep of every old figure over the PR, and a history rewrite.

    The rule governs what the builder publishes, not the brief's plumbing: item 14's absolute worktree path stays in the brief as is, and the builder keeps it out of commits, PR text, and fixtures.
17. **The PII step, in every gate brief (the landing-gate review and any reviewer the lead spawns).** The gate greps the frozen content's added lines, the commit messages, the PR title and body, and the review replies with the session's needle file, per the `/pr-landing-discipline` skill's READY check.

    What the needle file holds, and the `--fixture` form that adds a replaced fixture's figures itself, are `references/under-either-gate.md`, PII at Every Report and Landing.

    The lead writes the needle file once at session start, outside the repository (`/tmp/fleet-<sessionId>/pii-needles.txt`), and the brief names its path. A provenance comment naming real data on a fixture is a finding whose fix is a hand-written fixture.

    The `/pr-and-issue-discipline` skill's `## Review Criteria` carries the reading side of the same rule, which catches what a grep cannot (a quoted real configuration or log). A review the `/rubber-duck-review` skill's launcher runs reads it by default when both skills come from the same collection, and otherwise when `--criteria` names it.
18. **The library check, in every builder brief that adds, moves, touches, reuses, or depends on a library-shaped category (parsers, fetchers, retry loops, and the rest of the list the `/code-standards` skill's `references/design.md` owns).** The lead fills it BEFORE spawning, in one of two forms:

    ```text
    Library check: searched <registries or the repo's own tools>; <package> covers <what>, use it
    Library check: searched <registries or the repo's own tools>; nothing fits because <reason>
    ```

    The builder may not write the hand-rolled version while the line is empty, and reports a library it finds that the lead missed.

    The brief states the rule in one line (the `/code-standards` skill's "prefer a library over hand-rolling") instead of pointing at the whole skill. A concrete instruction such as "follow the sibling script" or "fix in place" never overrides it.

    The brief frames the outcome and names the library check, never the function the builder is to write. A brief that specifies behaviour at the function level ("refuse past the count-word max", "a parse-render round trip") pre-empts the search. The same holds for a track that finds out whether or how something works, a probe track, under item 23: a brief that lists the requests to try pre-empts the exploration.
19. **Read-back reporting: every completion signal and every status claim states what the agent READ BACK from the system after acting**, never what it intended or ran. The brief names the read-back command for each claim it asks for, and the signal quotes that command's output beside the claim.

    | Claim               | Read-back                                                         |
    | ------------------- | ----------------------------------------------------------------- |
    | threads resolved    | the `reviewThreads` read below: every node resolved, no next page |
    | a thread reply      | the reply's review `state` read below: `COMMENTED`, not `PENDING` |
    | a watch subscribed  | the daemon's `status` line, quoted, naming the new target         |
    | a push              | `git -C <worktree> ls-remote <remote> refs/heads/<branch>`        |
    | a PR opened/flipped | `gh pr view <n> --json state,isDraft,url`                         |
    | worktree clean      | the status read below prints nothing                              |
    | tests green         | the launcher's summary line, quoted, plus its exit code           |
    | a merge             | the ancestry read below, on exit 1 the three-way proof            |

    Threads resolved is the API's answer, never the reply you posted: every node `isResolved: true` AND `hasNextPage: false`, else page on with `after:`.

    ```bash
    gh api graphql -f query='{repository(owner:"OWNER",name:"REPO"){pullRequest(number:N){
      reviewThreads(first:100){nodes{isResolved} pageInfo{hasNextPage endCursor}}}}}'
    ```

    A thread reply is read back by its own review state, since `gh api .../pulls/<n>/comments/<id>/replies` can file it into a PENDING review nobody else sees (replies from several builders sat unpublished while the threads showed resolved).

    ```bash
    gh api graphql -f query='{node(id:"<the node_id the reply call returned>"){
      ... on PullRequestReviewComment{pullRequestReview{id state}}}}'
    ```

    `state` is COMMENTED, not PENDING. A PENDING one is submitted with this call, then read back again.

    ```bash
    gh api graphql -f query='mutation{submitPullRequestReview(
      input:{pullRequestReviewId:"<id>",event:COMMENT}){pullRequestReview{state}}}'
    ```

    A push's read, against the remote the brief named, equals the HEAD it was meant to carry. Never `rev-parse <remote>/<branch>`: a rejected push leaves that cached ref where it was.

    A clean worktree is this read printing nothing:

    ```bash
    git -C <worktree> status --porcelain=v1 --untracked-files=all
    ```

    Tests green is the launcher's own line, quoted (`bun run --cwd <worktree> test <files>` ends `N pass` / `0 fail` here), plus its exit code.

    A merge is read back after a fetch from the remote the PR merges into, never a fork remote. Exit 0 from the ancestry read means a merge commit or fast-forward kept the ids and it landed, done.

    ```bash
    git -C <worktree> fetch <base-remote> <mainline>
    git -C <worktree> merge-base --is-ancestor <track-tip> FETCH_HEAD
    ```

    Exit 1 is a squash or nothing landed, so prove content with a three-way merge, never a two-endpoint diff (a later mainline edit of a file the track touched fails that diff on a landed track).

    The proof is `merge-tree`'s exit status, read before the `rev-parse` runs, and the id it printed against the one `rev-parse` prints:

    ```bash
    git -C <worktree> merge-tree --write-tree FETCH_HEAD <track-tip>
    git -C <worktree> rev-parse 'FETCH_HEAD^{tree}'
    ```

    | `merge-tree` result                    | Meaning                                           |
    | -------------------------------------- | ------------------------------------------------- |
    | exit 0, the two ids equal              | landed, the track adds nothing the mainline lacks |
    | exit 0, a different id                 | not landed, name the paths (the diff below)       |
    | exit 1 with a tree printed             | a conflict, say so and name the paths it lists    |
    | exit 1 with no tree, or any other exit | a broken read, never a pass                       |

    Exit 1 with no tree prints "not something we can merge". For a different id, the paths:

    ```bash
    git -C <worktree> diff --no-renames --name-only <FETCH_HEAD tree> <printed id>
    ```

    `--write-tree` needs git 2.38. Plain commands only, since item 13's sandbox refuses `xargs` or `$(...)` around git.

    Three times in one session, each costing the lead a discovery cycle:
    - a builder signaled "nothing pending" with briefed review threads still open
    - a relay acknowledged watch subscriptions the daemon never took (its `status` listed only the old target), so a merge went unseen
    - a builder reported threads "replied and resolved" before the API said so

    The `/verify-with-controls` skill's rule 4 (the postcondition is the truth) is the general bar, and this item is its brief-side wiring. A claim with no read-back beside it is not a claim, and the lead bounces the signal. Item 9's one line of evidence per directive is a read-back too, never a restatement of the directive.
20. **The ask-the-lead rule: a decision the brief does not authorise goes to the lead, and the work around it goes on.** A name outside the builder's territory, a library swap, a review finding whose claim begins `Ask the owner:`: the builder sends the question to the lead in one message, with the options, and keeps working on every part that does not depend on the answer.

    A builder that cannot wait on a reply still cannot decide for the owner: the dependent part goes into the signal as an escalation (item 4), never as a guess built in. The lead answers from the brief or puts the question to the user.

    The lead relays an `Ask the owner:` finding to the owner the same turn, as a yes/no with the family named; it never parks as "low" or "recorded, not built".

    Production: two builders in one wave decided a folder name and a library swap (flagged `Ask the owner:` by their reviewer) themselves, because their briefs said where to send a report and nothing about where to send a question.
21. **The naming rule: a brief that asks a builder or a lane for a name points at the `/project-naming` skill.**
    - A name reaches the owner only through its interview, brief, and table, even one name.
    - A lane brief carries the brief that skill's step 2 produced, never the lead's own taste.
22. **The tree rule: a brief that touches a surface the `/think-in-trees` skill's description names points at that skill.**
    - The builder holds the whole tree before placing or naming anything and shows it in the signal.
    - A lead reviewing the result runs that skill's checks on the picture.
23. **The probe rule: a track whose task is to find out whether or how something works is a probe track, and its brief points at the `/verify-with-controls` skill's rule 7, "A briefed probe carries its controls, not its method".** The thing probed is an API, a route, a tool, a format, a capability.
    - The brief holds the goal, the facts in hand, the success criterion with a positive and a negative control, the privacy limits, and the signal's shape, as rule 7 lists them, and leaves the method out.
    - The brief's one exact instruction is a working request from someone else.
    - A working request in a builder's signal gets rule 7's replay too: byte for byte, within the privacy limits, before the lead doubts the evidence.
24. **The suite lock, in every brief whose hook or gate runs a suite the machine cannot run twice at once** (a Workers runtime suite in a pre-commit hook, an emulator, a port-bound service). The brief carries the two commands around the one that runs the suite, three steps of one plain command each, with the fleet directory and the builder's name:

    ```bash
    bun "<skill-dir>/scripts/suite-lock.mts" acquire worker-tests \
      --dir /tmp/fleet-<sessionId> --owner builder-a
    git -C <worktree> commit -m "<subject>"
    bun "<skill-dir>/scripts/suite-lock.mts" release worker-tests \
      --dir /tmp/fleet-<sessionId> --owner builder-a --token <the token acquire printed>
    ```

    The commit runs only after an `acquire` that exited 0: a refused one names the live holder, and the builder waits in a bounded foreground call (item 3) and reruns it. One refused as `held by <owner> already` is the builder's own lock, never waited on: the builder releases it with the token `acquire` printed once its suite stopped, then reruns. One that took over a dead holder's lock says so, and the signal repeats that line.

    `release` runs after the commit whatever it returned, as its own step, so the commit's exit is read on its own and never behind the release's. It names the token `acquire` printed, so a release that arrives late frees nothing newer.

    The lock, the holder pid it records and when the brief passes `--pid`, and how two takers never both hold it: `references/spawn-mechanics.md`, The Suite Lock.
