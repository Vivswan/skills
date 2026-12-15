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
- If no dedicated tool exists, fall back to a read-only CLI invocation through this skill's `scripts/run-review.mts` (step 4). Pick the reviewer by which model _you_ are:
  - If you are currently using **Claude** -> `codex`, fallback `copilot`.
  - If you are currently using **Codex or GitHub Copilot** -> `claude`, fallback `copilot`.
- **Never** let the reviewer write files, edit code, or run unrestricted shell commands outside the snapshot copy (step 4).
  - The script enforces read-only, per reviewer:
    - codex: an ACP session in its `read-only` mode, its live web search asked for. A read, a search (the web search included), or a command its sandbox can run goes unasked. A file edit, or a command the sandbox refuses (a write, shell network), asks and is refused; the trajectory shows the refusal, and the review fails naming it when codex ends the turn on it.
    - claude: an ACP session in Claude Code's `plan` mode. Its read-only tools run unasked, and whatever asks (a write, a plan approval, a web tool its settings gate) is refused; the review fails naming it when claude ends the turn on it.
    - copilot: a read-only tool allow-list.
  - Read-only still lets the reviewer self-check: it can run read-only commands (grep, `git diff`, typecheck) but writes are blocked. copilot can only read and grep files. That self-checking makes findings concrete.
  - Note: a read-only sandbox can block temp-dir creation, so the reviewer may skip tests that need to write.
  - Where codex's bubblewrap sandbox cannot start (step 4's probe), or `--network` asks for it, the script reviews a snapshot copy instead (step 4), allowing the commands codex asks to run there and a network-only sandbox grant. Nothing confines a command inside the copy: the copy keeps a write it forbade out of the checkout by path alone, and a file edit through codex's own tool is refused under both.
- **The reviewer reaches the internet.** The fact behind a change often lives on a provider's page, not in the diff (step 3's platform-claims rule), so every reviewer gets the web it can have:
  - codex: the launch asks for its live web search (`CODEX_CONFIG` carries `web_search = live` over the caller's own; a managed install that caps the modes still wins), and where its provider offers hosted search it searches and opens pages under `read-only`. Shell network stays refused there; `--network` (step 4) opens it by the snapshot copy.
  - That search exists only where codex's model and provider serve it; step 4 says which setups get none and what the reviewer does then.
  - claude: plan mode's web search and fetch tools, where its settings let them run unasked. One that asks is refused like any other request. The trajectory shows the denial, and the review fails only when claude ends the turn on it.
  - copilot: no web at all, so it reports every platform claim as unverified.

### 2. Large change sets: fan out one review per section

- A single broad review of a big diff is shallower than several focused ones. Split the change into logical **sections** (each new command/module, each script, the CI/release config, a parity pair). Run one review per section in parallel, each scoped to its files.
- **Run only as many at once as the machine and the reviewer backend handle without stalling.** About three is a safe start. Many simultaneous codex sessions can saturate the backend and hang. A stalled batch gets smaller, never larger.
- **A silent reviewer is killed by the launcher.** Every launch carries `--stall <seconds>` (default 900): a stream with no byte for that long gets its reviewer killed, process group included, and the review fails as `stalled: no stream event for 900 s`. Relaunch that one review once. Specimen: a codex round sat three hours behind a stuck browser-extension host it had spawned, silent, while a 3600 s wait ran.

### 2b. A document is judged, never re-read

Two roles, each with a judge, a context, a scale, and a bar:

- **The reader**
  - **Judge:** a model that did not draft it.
  - **Context:** the artifact alone, nothing of the drafting thread.
  - **Scale:** stated in the prompt: 1 to 5, each rung named, the passing rung too.
  - **Bar:** the weakest realistic judge (below).
- **The gatekeeper**
  - **Judge:** a second judge, same or another model, no shared context.
  - **Context:** the artifact and its acceptance criteria, nothing else.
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
- Tell it how to see the change, naming the same target the convergence gate scopes to, rather than pasting diffs. It follows imports and cross-file behavior better that way.

  Before a commit, that is "run `git --no-pager diff --cached` and read the new files". For a branch or PR, it is "run `git --no-pager diff <base>...HEAD`" with the branch's actual base. `git diff HEAD` is neither: empty on a committed branch, and polluted by unstaged edits before a commit.
- Ask the reviewer to look for:
  - Correctness issues
  - Demonstrable defects: a correctness finding earns work when it names a concrete input or state and the wrong output, crash, or data loss it produces in the change under review. A maintainability finding earns work when it points at something concrete in this change, per the next bullet.
  - Naming or design choices that are already awkward in this change: a name that misleads about what the code does today, or duplication and structure introduced here
  - Workarounds propped up by long justification comments: if it takes a paragraph-long comment to argue the workaround is OK, the code is wrong. Flag both the comment and the code for fixing.
  - The standing library question, verbatim: "Does any code this change adds, moves, touches, reuses, or depends on do what a good library or a tool already in the repository does? Name it and what it covers." A moved or reused helper is reviewed as if new. A confirmed one is a `blocking` finding (the `/code-standards` skill's rule).

    A large library or an unclear fit is a `blocking` entry whose claim begins `Ask the owner:` and names the library or the system that owns the semantics; the driver puts it to the user and builds nothing until they answer. A library that needs a runtime or API the repository has dropped is not a fit, and not a finding.
  - The standing test question: for each NEW test in the change, the fact it pins that the source does not already say. The reviewer never asks for a test without naming that fact.
    - A test that restates the source it reads is a finding whose fix is deletion: a workflow test asserting `needs` equals the list in the yaml, a constant pinned to its own literal, a config file the repository ships parsed and asserted back.
    - The template carries the wording. The `/code-standards` skill's tests reference owns the rule, its three valid answers, and where a constant's value is pinned instead.
  - PII in anything the change publishes: anything that tells a reader who the author is, how they work, or how their machine is set up, including values measured or copied from the author's real environment. Every fixture is hand-authored. A provenance comment naming real data is a finding.

    The template carries the wording. The `/pr-and-issue-discipline` skill owns the rule and its substitutes. Paste the PR title, body, and comments into the prompt, since a sandboxed reviewer may not reach GitHub.
  - Platform claims, in the template's words: "Verify every claim about a platform (AWS, Cloudflare, GitHub, Tailscale, NixOS, a provider) against its current online documentation and cite the page; a claim you could not verify is reported as unverified, never as a finding and never as settled." The reviewer has the web (step 1); the template says which instrument.

    Specimen: a WAF rule compared `http.request.headers.names` to `Authorization`, and review rounds passed it. The provider's page says the field keeps the case received and HTTP/2 lowercases header names, so the comparison never sees the header an HTTP/2 client sends as `authorization`. The fact lived on the page, not in the diff.
  - The web is for doubt too: the template tells the reviewer to look up anything it is unsure of, or that may have moved since it learned it (a library's current API, a default, a version), before deciding, and to name the page.
  - Fill the template's `External facts this change relies on` slot with the platform claims you know the change leans on, each with its page when you know it. The reviewer verifies each against the current page all the same; the slot saves the search and names what you lean on.
  - Speculative hardening (hostile callers that cannot reach the code, races in single-user tools, deadlines already bounded by an outer timeout, defensive checks for inputs the code never receives) is listed under a `Recorded, not built` heading, never as a finding. It stays unbuilt unless the user asks for it.

    In a repository with outside users or a hostile-input surface (a published package, a public service), or when the user asks, it is instead surfaced to the user and built only after they confirm (step 6). A small, obvious hardening that rides along in the change under review (an exit-code check beside a version check) is fine to keep. The reviewer must not propose a wider one to replace it.
- **Companion skills' criteria ride in by the script, never from memory.** A launch through `scripts/run-review.mts` appends a `## Companion review criteria` section naming the page of every installed skill of this collection that declares `## Review Criteria`, one line each with its real path, and tells the reviewer to read and apply each. Triage the resulting findings with that skill's own workflow.
  - The collection is what the installer recorded: in every record naming this skill (each `skills-lock.json` above the skills directory, and the global `.skill-lock.json`), the skills under the same source as this skill's. A checkout of the repository counts what its plugin manifest lists. Another collection's skill never rides in by default, even when it declares the heading. No record at all is said on stderr, never silent.
  - A review through a dedicated tool (step 1) never passes the launcher, so its prompt gets the same block pasted from `bun "<skill-dir>/scripts/run-review.mts" criteria`.
  - A skill marked user-invoke-only (`disable-model-invocation: true` in its frontmatter) is never appended by default, since automatic folding is a model invocation; it rides in only when `--criteria` names it.

  Specimen: a lead's fifteen briefs pointed builders at the prompt template and never said "expand code-standards"; about thirty rounds in one day passed closure factories and paragraph comments the house rules forbid.
  - There is no registry: the installer's record and the top-level heading decide. A context-specific `## <Context> Review Criteria` is not picked up: that skill folds its own criteria into the reviews it launches itself. The pages are named, never pasted, so the prompt stays short and the reviewer reads each skill's own words.
  - `--criteria <name>[,<name>]` names the given skills alone, any installed one that declares the heading, and `--criteria none` appends nothing. Two cases leave the default: someone else's PR, where the `/reply-and-review-discipline` skill's lens choice names them, and a document judge (step 2b), which gets none. A name that declares no section is a usage error naming the ones that do.
  - The report's `criteria` field lists the names that went in, so a converged report can cite its rubric (step 7).
- Ask for **prioritized** findings (blocking vs non-blocking), and ask it to say so plainly if the code is correct. This keeps re-reviews terminable.
- The report is one JSON object: `blocking`, `non_blocking`, and `unverified` arrays of `{where, claim, evidence}`, a `recorded_not_built` string array, and a `summary`. Paste the report-format block from the template. Every reviewer has only the prompt to go on, and the script's own reading of the final message holds each to the same contract.
- If the user has already declined or reverted something in this thread, add a short `Already decided / out of scope` section so the reviewer does not keep re-raising it.
- On a re-review, state which fixes were already applied so it focuses on what remains.

For a reusable prompt template, see `references/reviewer-prompt.md`.

### 4. Run the reviewer

This skill ships `scripts/run-review.mts` (the path is relative to the installed skill folder, not the repo under review). It encapsulates the launch pitfalls:

- spawns the reviewer from an argv array with no shell in between (backticks and `$(...)` in the prompt stay literal)
- closes copilot's stdin (an open pipe blocks a CLI reviewer forever); the ACP adapters' stdin carries the protocol
- captures the full stream to a scratch file under the OS tmp dir (never the working tree)
- passes copilot its read-only tool allow-list, and codex and claude the session mode the review needs
- extracts the verdict and refuses one with no tool call before it. codex narrates before it reads, so a turn that ends at "I will review now" is a verdict-shaped answer with no review behind it. The missing reads are what expose it
- refuses a verdict with web searches, fetches, or MCP tool calls alone before it: only a file read, a local search, or a shell command is a read of the change
- prints one JSON report: the verdict, the tool-call count, the path of the kept capture, and a compact trajectory (one row per reviewer step) so you can see what the reviewer did without opening the stream

`bun "<skill-dir>/scripts/run-review.mts" --help`:

```text usage=skills/rubber-duck-review/scripts/run-review.mts
usage: run-review.mts <codex|claude|copilot> <prompt-file> [--background] [--network] [--stall <seconds>] [--criteria <names>|none]
codex runs through the codex-acp adapter on PATH (npm install -g @agentclientprotocol/codex-acp) in its read-only mode: a file edit it asks for is refused, and the review fails naming it when codex ends the turn on it
claude runs through the claude-agent-acp adapter on PATH (npm install -g @agentclientprotocol/claude-agent-acp) in its plan mode: its read-only tools run unasked, and whatever asks (a write, a plan approval) is refused
       run-review.mts <codex|claude|copilot> --extract <output-file>
       run-review.mts <codex|claude|copilot> --extract --wait <output-file> [--timeout <seconds>]  (polls every 2 s; default timeout 3600)
       run-review.mts <codex|claude|copilot> <prompt-file> --capture <dir> [--network] [--stall <seconds>] [--criteria <names>|none]  (internal)
       run-review.mts prepare <section>
       run-review.mts criteria [--criteria <names>|none]  (prints the block a launch appends, for a review run through a dedicated tool)
the prompt gets a '## Companion review criteria' section naming the SKILL.md of every installed skill of this collection (the installer's
  records say which: every skills-lock.json above the skills directory and the global .skill-lock.json; a checkout of the repository counts what its plugin manifest lists) that declares '## Review Criteria',
  except a skill whose frontmatter says disable-model-invocation: true, which rides in only when named;
  --criteria <name>[,<name>] names skills (any installed one that declares the heading), --criteria none appends nothing; the report's criteria lists the names
scratch (rubber-duck-*) lives under the OS tmp dir for 24 hours, finished reviews the newest 100 at most; prepare and a launch purge the rest, and the count never takes a review still running
codex whose bubblewrap sandbox cannot start reviews a snapshot copy of the repository inside its scratch dir, where the commands it asks to run are allowed; under a working sandbox only reads and searches are
codex's web search: every launch sets CODEX_CONFIG to web_search = live merged over the caller's own (a JSON object the adapter folds into the session config; unset or blank is none, and not JSON or not an object is a usage error)
--network reviews the snapshot copy by choice, so codex's shell reaches the network (curl, an API read); codex alone, since claude's plan mode has its web tools and copilot cannot reach the network; the sandbox probe still runs, and its refusal picks the prompt's notice
a reviewer silent for --stall seconds (default 900) is killed with its process group and the review fails as stalled: no stream event for <n> s
prints: the JSON report (verdict, tool_calls, capture, trajectory, and sandbox only when codex reviewed the snapshot copy); --background prints output-file: <path> and pid: <n>
exits: 0 verdict printed, or a --background launch started (its verdict comes via --extract);
       1 review FAILED - relaunch: no usable verdict, whatever the cause, a stall, or --wait timed out; never a clean pass;
       2 usage error, the reviewer binary not installed, or codex's sandbox unavailable outside a git repository
```

Write the step-3 prompt to a tmp file and pass the reviewer name plus that file. Several agents (or several sections of one fan-out) review at once on one machine. A predictable name such as `/tmp/rubber-duck-prompt-<section>.md` lets one writer overwrite another's prompt before the script reads it, so the script mints the path:

- `prepare <section>` creates a private directory with `mkdtemp` (atomic, so two callers can never receive the same one), leaves its marker there, and prints the section's prompt file inside it.
- A launch refuses any prompt file outside such a directory, and any symlink or hard link inside one. The marker is the proof, not the location, so the two shells need not share `TMPDIR`.

Where the harness sandbox refuses a Bash heredoc whose text contains git commands (some agent-worktree setups do, unable to verify the command stays inside the worktree), write the prompt file with the harness's file-writing tool:

```bash
# 1. Mint the prompt path, one call per review section. Shell state does not survive
#    between tool calls, so copy the printed path by hand:
bun "<skill-dir>/scripts/run-review.mts" prepare api-gateway   # prints e.g. /tmp/rubber-duck-prompt-Kq3mZp/api-gateway.md
# 2. Write the step-3 prompt to that path with the harness's file-writing tool (a heredoc
#    with a quoted delimiter serves where the sandbox allows it).
# 3. Then, in one shell call:
prompt_file="/tmp/rubber-duck-prompt-Kq3mZp/api-gateway.md"
bun "<skill-dir>/scripts/run-review.mts" codex "$prompt_file"  # codex|claude|copilot per step 1
```

- Reviewer argument:
  - `codex`: runs the `codex-acp` adapter on PATH (`npm install -g @agentclientprotocol/codex-acp`) as an ACP session in codex's `read-only` mode. The prompt travels in the request, and every session update and permission request lands in the capture.
    - A file edit codex asks for is refused. codex ends the turn on a refusal, so the review fails naming it: `the reviewer asked to edit (apply_patch); a review is read-only`.
    - No schema flag holds codex to the object, so its final message may put a sentence before it; the trailing object of that message is the verdict, and the sentence stays in the trajectory.
    - Under codex's own sandbox a command that asks is one the sandbox would refuse (a write, the network), so it is refused too; reads and searches are allowed. Inside the snapshot copy (next) commands are allowed, since the copy is what keeps a write out of the checkout.
    - Its live web search is asked for whatever the user's `config.toml` says, though a managed install that caps web search modes still wins: the launch sets `CODEX_CONFIG` to `{"web_search": "live"}` merged over the caller's own `CODEX_CONFIG` (a JSON object the adapter folds into the session config, other keys kept).
    - A model codex's catalog marks `use_responses_lite` (its `gpt-6` family and `gpt-5.6`) gets no hosted search tool, only codex's standalone search route. A custom `model_provider` serves that route only when it opts in (`supports_standalone_web_search = true` and a compatible search endpoint); a Copilot gateway does not, so the reviewer has no web search tool there, whatever `web_search` says. `gpt-5.5` on the same provider keeps the hosted tool.
    - With no web search tool, the reviewer settles a platform claim through the shell where the launcher grants the network it asks for (the snapshot copy, next); under codex's own `read-only` sandbox it has neither, and every platform claim lands under `unverified` for the driver to settle (step 6).
    - The copy-mode prompt says how to ask, by why the copy was taken: under `--network` with a sandbox that starts, a network permission request, since codex runs it read-only with network off; where the sandbox cannot start, `--network` or not, a run with escalated permissions outside it, since a sandboxed command dies at bubblewrap, network grant or not.
    - A codex web search, hosted or standalone, arrives as a `search` tool call that never asks, titled `Web search: ...`, `Open page: ...`, or `Find in page ...`. The adapter reports a local `rg` or `grep` run as kind `search` too (`Search for '...'`), so the kind alone does not identify a web search.
    - A `CODEX_CONFIG` that is not JSON is refused here, where the adapter would die on it unnamed. One that is not an object is refused because the key has nowhere to go. Both are usage errors; an unset or blank one reads as none.
    - The launch first probes the sandbox with `codex-acp cli sandbox --permissions-profile :read-only -- true`, under `--network` too: a refusal picks the escalated-run notice, and where the sandbox starts `--network` takes the copy by choice. On Linux codex runs every sandboxed command under bubblewrap (Seatbelt on macOS), and a container whose AppArmor profile denies mount propagation refuses it at start: `bwrap: Failed to make / slave: Permission denied`.
    - The probe names the review's own profile: `codex sandbox` otherwise inherits the home's `default_permissions`, and a home set to `:danger-full-access` passes a bare probe with no sandbox at all, so the launch would read a working sandbox where the review's read-only turn dies at bubblewrap.
    - The probe runs through the adapter's passthrough, so it tests the codex the review runs (the one `codex-acp` bundles, or `CODEX_PATH`), never a codex on PATH the adapter would not use; an adapter without the passthrough answers at the probe's 15 s timeout, which keeps the sandboxed launch.
    - That refusal, or `--network` when the probe reports none, switches the launch; the line naming why (`review.err`, and stderr in the foreground) names both when both hold. The script snapshots the repository through git into the review's scratch dir and runs the session from the cwd's twin there (the copy's root when the cwd holds nothing tracked).
    - The copy is what git has committed or would commit: HEAD, the refs, the index with its flags, the tracked files as checked out, with the object store shared through an alternates link. Untracked files, ignored trees, and nested worktrees stay behind, and `git diff --cached` or `git diff <base>...HEAD` in the copy show the change the prompt names.
    - The copy is removed when the reviewer exits, its own directory modes repaired first where they refuse (what still refuses is reported as `not removed` in `review.err`), and the report and the launch record carry `sandbox: "copy"`. A line in `review.err`, and on stderr in the foreground, names why the copy was taken and its path.
    - The adapter reads the user's own codex home, so no scratch home stands in: a token refresh persists as codex expects, and the session's transcript lands in the user's codex sessions as in any launch.
    - The adapter trusts the directory the session runs from. A codex that persists that trust writes a `[projects."<dir>"]` table into the home's `config.toml`, keyed by the git root of that directory. However the review ends, the launcher removes the tables for its own snapshot copy, its root and the session's directory, those exact keys alone, the rest of the file byte for byte, and says so in `review.err`.
    - A review of the real checkout leaves the table codex persisted for it as it was: the user may have trusted it on purpose. A table the launcher cannot take out byte for byte (one edited by hand) stays too, and `review.err` says so.
    - Outside a git repository there is nothing to snapshot: exit 2. Any other probe failure (an adapter without the passthrough, a codex too old for the flag) keeps the sandboxed launch without `--network`; with the flag the copy is taken by choice all the same.
  - `claude`: runs the `claude-agent-acp` adapter on PATH (`npm install -g @agentclientprotocol/claude-agent-acp`) as an ACP session in Claude Code's `plan` mode: its read-only tools run unasked, and a write or a plan approval asks and is refused; claude then ends the turn, and the review fails naming it.
  - `copilot`: runs `copilot -p <prompt> -s --available-tools=view,rg,glob --deny-tool=write --deny-tool=shell --disable-builtin-mcps`. Last-resort fallback, so prefer codex/claude. Its limits:
    - The read-only tool allow-list lets it read and grep files, but it cannot shell out, write, reach MCP servers, or spawn subagents.
    - No shell means no `git diff` and no typecheck, so name the files to read.
    - It does not stream JSON, so there is no liveness signal, no trajectory in the report, and no tool-call check on its verdict. It has no schema flag, so only the prompt asks it for the JSON object.
- `--criteria <name>[,<name>]` or `--criteria none`: which installed skills' Review Criteria pages the launcher names in the prompt (step 3). Absent, this collection's declaring skills.
- `--network`: codex reviews the snapshot copy by choice (the copy mode above), so the commands it asks to run are allowed and its shell reaches the network: `curl`, an API read, through the ask the copy-mode prompt names (a network grant, or an escalated command where bubblewrap refuses). Nothing confines them there; the copy keeps a write out of the checkout by path alone.
  - A sandbox-permission grant codex asks for instead (its `request_permissions` tool) is allowed there too when it asks for network alone, so network access goes through and codex's own edits stay refused. Under `read-only` it is refused. A refused grant ends no turn: codex goes on without it, and the trajectory shows the denial.
  - codex alone: claude's plan mode has its web tools, and copilot cannot reach the network. A usage error for either.
  - Say in the prompt what the shell is for and name the commands you want run (`curl` against which page, which API read).
  - The hosted web search needs no flag: every launch asks for it (step 1).
- `--stall <seconds>` (default 900): how long the captured stream may stay silent before the launcher kills the reviewer and its process group and fails the review as stalled. Every byte on stdout or stderr resets it, so a slow review that keeps talking is never a stall. Raise it for a reviewer that prints nothing until the end (copilot) on a very large change.
- Foreground (the default) blocks until the reviewer exits, so give the tool call a generous explicit timeout. Subagents (worktree builders, spawned workers) run the launch foreground under one, or `--background` and then wait in bounded foreground calls (step 5): a worker that ends its turn waiting for a background reviewer's completion notification never gets one.
- `--background` prints exactly two lines, `output-file: <path>` and `pid: <n>`.
  - `output-file` is the captured stream. A detached monitor records the reviewer's exit status beside it.
  - A review the driver waits on blocks the driver, and that wait is the cost. Leads keep working or talking: they launch with `--background` and collect the verdict with `--extract --wait` (step 5), or delegate the review through a harness that wakes them when it ends. A subagent uses `--background` for a review that may outlast one foreground call, with step 5's bounded waits.
  - Killing that PID cancels the review (the signal is forwarded to the reviewer and its process group).
- Progress: a foreground run prints at most two progress lines to stderr, one when the stream first shows life and one when the reviewer exits (a failure then adds its own `review FAILED` line; the codex copy mode adds its notice first). Silence in between is normal. A real review can take a while.
- Runtime: `bun` 1.4.4 or newer (the frontmatter read uses its YAML parser, and the copy's `CODEX_HOME` goes through its native realpath, which an older bun resolves by the text).
- Exit codes: the `exits:` lines of the usage block above. Step 5 says what to do on each.
- The shipped script and these citations (the reviewer invocations, the flags, the failure verdict) are kept in sync upstream, and the usage block is held equal to the script by a test there. Where they disagree, trust the script and report the drift.

### 5. Act on the printed verdict

- **Exit 0** from a foreground run or `--extract`: stdout is one JSON report. (A `--background` launch also exits 0, printing only the output path and PID. Its verdict comes from `--extract`.)
  - `verdict.blocking` and `verdict.non_blocking`: the findings, each `{where, claim, evidence}`. Triage them per steps 6-7: apply or reject each one.
  - `verdict.recorded_not_built`: speculative hardening the reviewer set aside. Step 6 says what happens to it.
  - `verdict.unverified`: platform claims the reviewer could not check against current documentation, each with what it searched or opened. Neither findings nor passes. Step 6 says how you settle them.
  - `verdict.summary`: what was reviewed and how. Treat a plain "the code is correct" as convergence input, not a reason to skip re-review after fixes.
  - `tool_calls`, `trajectory`: how many tool calls preceded the verdict (reads, commands, web searches and fetches alike, never a `think`), and a compact row per reviewer step. A verdict whose trajectory shows a single `git diff` and no reads of the changed files is a weak review. Sharpen the prompt (name the files) and relaunch.
  - The read gate is separate from that count: only a file read, a local search, or a shell command counts as a read of the change, so a verdict with web searches, fetches, and MCP tool calls alone before it is refused.
  - `capture`: the full reviewer stream, kept for 24 hours, among the newest 100 finished reviews. Read it when a finding or the summary looks off and you want the exact reviewer message.
  - `criteria`: the skills whose Review Criteria pages the launcher named, `[]` under `--criteria none`. The prompt snapshot beside the capture holds the text as sent.
- **Exit 1** (`review FAILED - relaunch`): that is no review at all, never a clean pass. Relaunch it.

  It means the reviewer was killed as stalled, the stream was empty, cut mid-turn, truncated on its final line, held a failed turn or an error with no verdict after it, ended in a message that is not the verdict object, ended in a verdict with no tool call before it (a preamble), or the reviewer exited non-zero. While the captured stream still exists, the failure message names its path.

  A verdict with tool calls but no read of the change before it (web searches, fetches, or MCP tool calls alone) exits 1 the same way, as `no read of the change before the final message`: name the files to read and relaunch.
- **Exit 2**: fix the invocation or install the missing reviewer binary. Nothing was reviewed.
- After a `--background` launch, the wait for the verdict has two shapes, one per actor. They differ for one reason: a subagent that goes idle after one long call is never woken, while the lead's session is re-invoked when a background command ends.

  **The lead** (a session the harness re-invokes) waits in one background shell, so the harness delivers the completion. Never poll `review.status` or the output path by hand:

  ```bash
  out=<the path from the output-file: line>
  bun "<skill-dir>/scripts/run-review.mts" <reviewer> --extract --wait "$out" --timeout 3600 > "${out%/*}/verdict.out" 2>&1
  ```

  **A subagent** (a worktree builder, a spawned worker) launches with `--background` once, then repeats this call, each run its own foreground tool call with the Bash timeout parameter at 300000 ms, until a verdict, a failure line, or the stall line:

  ```bash
  out=<the path from the output-file: line>; record="${out%/*}/review.status"
  ! grep -q '"status"' "$record" && find "$record" -mmin +60 | grep -q . && { echo "review stalled: no verdict an hour after the launch; report it to the lead"; exit 3; }
  bun "<skill-dir>/scripts/run-review.mts" <reviewer> --extract --wait "$out" --timeout 240
  ```

  What the call printed decides the next step, never its exit code alone, since exit 1 covers both a wait that timed out and a review that failed:

  | The call printed                                                                      | It means                                                                                            | Next                                                          |
  | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
  | the JSON report on stdout, exit 0                                                     | the verdict                                                                                         | act on it, below                                              |
  | `review FAILED - relaunch (--wait timed out: ...)` on stderr, exit 1                  | no verdict yet                                                                                      | run the call again                                            |
  | `review FAILED - relaunch (stalled: no stream event for <n> s ...)` on stderr, exit 1 | the launcher killed a reviewer whose stream went silent                                             | relaunch it once; a second stall is tooling trouble to report |
  | `review FAILED - relaunch (<any other reason>)` on stderr, exit 1                     | the review failed                                                                                   | relaunch it                                                   |
  | `review stalled: ...`, exit 3                                                         | the launch record is an hour old and still has no `status`: the block's own cap, not the launcher's | report the stall to the lead                                  |

  Every wait is a short foreground call repeated, never one long call: each wait is its own foreground tool call, never a shell loop, which is one long call again. The `/orchestrator-mode` skill's `references/spawn-briefs.md`, The Stop-and-Wait Ban, carries the brief's side and points here for the block.

  For both shapes:
  - `<reviewer>` is the argument the review was launched with.
  - The lead's verdict lands in `verdict.out` inside that review's capture dir, so parallel reviews (step 2) never overwrite one another. It travels and is removed with the dir. A subagent's foreground call prints the verdict as the tool result.
  - The script polls the launch record every 2 s until the monitor records the exit, a stall included, then prints the same JSON report. When `--timeout <seconds>` (default 3600) passes first, it exits 1 with the reason `--wait timed out` on stderr and prints no report.
  - The stall clock is the launch's: a silent reviewer fails at `--stall` seconds whatever the wait's `--timeout`. A shorter `--timeout` still returns first, as a timeout to run again.
  - It validates the reviewer and output file against what the launch recorded, so waiting on the wrong reviewer or file, or on a file with no launch record beside it, fails at once with exit 2.
  - The lead's single wait reads the same lines as the table above, with one difference: any `review FAILED - relaunch` line, the timeout included, means relaunch.
- `bun "<skill-dir>/scripts/run-review.mts" <reviewer> --extract <output-file>` without `--wait` reads a finished run once: it exits 1 (`no exit status recorded`) while the reviewer is still running instead of blocking.
- Every run that reached the reviewer keeps its scratch dir for up to 24 hours (under the OS tmp dir, never the working tree): the directory holding the `capture` path in the report, or the `output kept at` path in the failure. The script snapshots your prompt into that dir, so everything the launcher writes travels and cleans up together.
  - The reviewer's own transcript is codex's, kept in its home, in every launch mode.
  - `prepare` and each launch first remove sibling `rubber-duck-*` directories older than 24 hours, then the oldest finished reviews past 100. A review still running (no exit status in its record yet) and a minted prompt directory (no record) are never removed by count. A symlink is never followed, and a purge that fails is reported on stderr and never fails the review.
  - To clear your own two directories sooner, remove exactly those two, never a glob over the shared temp dir. A sweep of `rubber-duck-*` there kills other sessions' in-flight reviews.
  - A session that wants a sweepable space sets its own `TMPDIR` to a directory it created before launching. `prepare` and the launch both honor it.
  - A foreground launch whose reviewer binary is missing (exit 2) captured nothing and leaves nothing behind. A `--background` one keeps its dir so `--extract` can report the missing binary, so remove it after that.

### 6. Apply findings thoughtfully

- Treat valid "non-blocking" feedback as real work when it is a correctness or maintainability finding with a demonstrated effect in this change.
  - A small, obvious hardening that rides along in the same change is fine (an exit-code check beside a version check, a bound where a bound is one argument).
  - The stop sign is the cascade: when each review round finds one more hypothetical bypass of the last hardening, the target is widening. Keep the first round's minimal form and record the rest under `Recorded, not built`. A demonstrable defect found in a later round is still work under the first bullet.
  - Items under `Recorded, not built` are not work: leave them in the report and open no task or PR for them, unless the user asks. The other exception is a repository with outside users or a hostile-input surface (a published package, a public service): surface those items to the user with the concrete risk, and build only the ones they confirm.
- Fix valid non-blocking findings as well as the blocking ones, including fixes that improve maintainability (clearer naming, removed duplication, simpler structure).
  - A `blocking` entry whose claim begins `Ask the owner:` is a question, not a finding: put it to the user with the library or the system that owns the semantics named, and build nothing on it until they answer. It holds the change like any blocking finding.
  - Skip a valid finding only when the fix would conflict with the design, reach outside the change under review, or go against an explicit user decision. Record why.
  - A confirmed library finding on code the change depends on is never skipped as outside the change: it becomes a follow-up task, an issue or the session's task list (the `/code-standards` skill's rule). A large library or an unclear fit waits on the owner's answer first.
  - A finding you judge incorrect or inapplicable is not skipped but rejected, per the next bullet.
- Do not blindly accept every finding. If you disagree, explain why, and watch for fixes that would conflict with the design (e.g. a suggested guard that breaks a legitimate path).
- An "add a test" finding that names no fact the test would pin beyond what the source says is rejected with that reason, whichever reviewer raised it. A deletion with no behavior of its own is proved by the census in the PR body or landing report, not a test.
- If a finding conflicts with an explicit user decision, follow the user and record that the issue was intentionally skipped.
- An `unverified` entry is yours to settle, never to drop. Nothing in that list is a finding, and nothing in it is a pass.
  - Check the claim against the platform's current documentation yourself and name the page in the PR body or landing report. A claim the page contradicts is a defect to fix.
  - One you cannot verify goes to the user, whose decision, recorded beside the claim, settles it.
- Re-validate after each batch of fixes before re-reviewing: the typecheck, where the language has one, plus the tests the change and its proof touch, never the full suite CI runs anyway. A long run carries an explicit timeout, and a process is stopped by the PID you spawned, never by pattern.

  Where CI minutes are metered or scarce (for example a private repository on a metered plan), the full check runs locally once before the push instead, and if you are not sure which kind it is, ask the user, or the lead when one briefed you. The `/pr-landing-discipline` skill's Companion Gates bullet owns that exception, and step 6 stays with the targeted runs above.

### 7. Re-review until it converges

- After applying fixes, **re-run the review** on the updated state, one review per section, not a single overall pass.
- Repeat until **no valid blocking findings remain**, every non-blocking finding has been handled per step 6 (fixed, skipped for a recorded reason, or rejected as incorrect or inapplicable), and every `unverified` claim is settled per step 6.

  That convergence IS the gate: nothing commits or lands until the review has converged on the exact final content of the change being landed. At commit time that is the staged diff, since Git commits the index, not the tree. At merge time it is the branch or PR diff.

  This is the single definition of review convergence. Skills that gate on it (e.g. `/pr-landing-discipline`'s Converged) point here rather than restating it.
- **A converged report names the rubric it ran against:** the prompt file's path, or a one-line digest of its criteria (the report's `criteria` list plus the prompt's own) and its `Already decided` list. Instructions move mid-run, and a lead reading "converged" needs to see which version it converged on.

  Specimen: three builders reported "converged" against a rubric the owner had superseded while their rounds ran; nothing in their reports showed it. One line per report would have.
- **A gate is judged by its yield.** Keep a count per gate (a reviewer, a criteria page, a standing question) of what it found across rounds; a finding two gates both ask for counts for both. One that found nothing across a day of rounds is retired, the count in the report, under the `/never-twice` skill's Deleting a Guard.

### 8. If these instructions don't work, fix the skill

- Fix the skill when a step fails in practice and the root cause is the instructions themselves (a documented flag no longer exists, an extraction rule misses the verdict, a copy-paste block breaks in a reproducible way).
  - Work around it to finish the current review, then capture the fix so the next run doesn't rediscover it.
  - First rule out transient causes (backend outage, sandbox restriction, local tool config). Those are not skill defects.
- This applies to **you, the driving agent**. The reviewer stays read-only per step 1.
  - Fix the skill only where you can edit its canonical source: in the authoring repo, edit the affected skill sources directly (`SKILL.md`, `references/`, or `scripts/`).
  - From an installed or vendored copy, or when you're not authorized to write, report the defect and your proposed fix to the user instead.
- Fold the root cause into the relevant step rather than appending a one-off note, and keep the copy-paste blocks runnable as written.
- A skill edit is a working-tree change like any other: finish the review with the corrected instructions, and put the edit through the same validate, review, and converge gate (steps 6 and 7).
