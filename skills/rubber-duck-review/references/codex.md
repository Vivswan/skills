# codex as the Reviewer

This page owns how `scripts/run-review.mts` runs codex: the launch through the `codex-acp` adapter in its `read-only` mode, its web search and `CODEX_CONFIG`, the sandbox probe, the snapshot copy, and `--network`. Step 4 of [`SKILL.md`](../SKILL.md#4-run-the-reviewer) names `codex` as the reviewer argument and points here.

## The launch

`codex` runs the `codex-acp` adapter on PATH (`npm install -g @agentclientprotocol/codex-acp`) as an ACP session in codex's `read-only` mode. The prompt travels in the request, and every session update and permission request lands in the capture.

- A read, a search (the web search included), or a command its sandbox can run goes unasked.
- **A file edit, or a command the sandbox refuses** (a write, shell network), asks and is refused; the trajectory shows the refusal, and the review fails naming it when codex ends the turn on it.
  - A refused file edit fails the review as `the reviewer asked to edit, apply_patch`, with `a review is read-only` under it.
  - Under codex's own sandbox a command that asks is one the sandbox would refuse (a write, the network), so it is refused too; reads and searches are allowed. Inside the snapshot copy (below) commands are allowed, since the copy is what keeps a write out of the checkout.
- No schema flag holds codex to the object, so its final message may put a sentence before it; the trailing object of that message is the verdict, and the sentence stays in the trajectory.

## Web search

- **Its live web search is asked for whatever the user's `config.toml` says,** though a managed install that caps web search modes still wins: the launch sets `CODEX_CONFIG` to `{"web_search": "live"}` merged over the caller's own `CODEX_CONFIG` (a JSON object the adapter folds into the session config, other keys kept).
- **A model codex's catalog marks `use_responses_lite`** (its `gpt-6` family and `gpt-5.6`) gets no hosted search tool, only codex's standalone search route.
  - A custom `model_provider` serves that route only when it opts in (`supports_standalone_web_search = true` and a compatible search endpoint); a Copilot gateway does not, so the reviewer has no web search tool there, whatever `web_search` says.
  - `gpt-5.5` on the same provider keeps the hosted tool.
- **With no web search tool,** the reviewer settles a platform claim through the shell where the launcher grants the network it asks for (the snapshot copy, below); under codex's own `read-only` sandbox it has neither, and every platform claim lands under `unverified` for the driver to settle (step 6).
- **A codex web search, hosted or standalone, arrives as a `search` tool call that never asks,** titled `Web search: ...`, `Open page: ...`, or `Find in page ...`. The adapter reports a local `rg` or `grep` run as kind `search` too (`Search for '...'`), so the kind alone does not identify a web search.
- **A `CODEX_CONFIG` that is not JSON is refused here,** where the adapter would die on it unnamed.
  - One that is not an object is refused because the key has nowhere to go.
  - Both are usage errors; an unset or blank one reads as none.

## The sandbox probe

- **The launch first probes the sandbox** with `codex-acp cli sandbox --permissions-profile :read-only -- true`, under `--network` too: a refusal picks the escalated-run notice, and where the sandbox starts `--network` takes the copy by choice. On Linux codex runs every sandboxed command under bubblewrap (Seatbelt on macOS), and a container whose AppArmor profile denies mount propagation refuses it at start: `bwrap: Failed to make / slave: Permission denied`.
- **The probe names the review's own profile:** `codex sandbox` otherwise inherits the home's `default_permissions`, and a home set to `:danger-full-access` passes a bare probe with no sandbox at all, so the launch would read a working sandbox where the review's read-only turn dies at bubblewrap.
- **The probe runs through the adapter's passthrough,** so it tests the codex the review runs (the one `codex-acp` bundles, or `CODEX_PATH`), never a codex on PATH the adapter would not use; an adapter without the passthrough answers at the probe's 15 s timeout, which keeps the sandboxed launch.

## The snapshot copy

- **That refusal, or `--network` when the probe reports none, switches the launch;** the lines naming why, in `review.err` and on stderr in the foreground, name both when both hold, one per line. The script snapshots the repository through git into the review's scratch dir and runs the session from the cwd's twin there (the copy's root when the cwd holds nothing tracked).
- **The copy is what git has committed or would commit:** HEAD, the refs, the index with its flags, the tracked files as checked out, with the object store shared through an alternates link. Untracked files, ignored trees, and nested worktrees stay behind, and `git diff --cached` or `git diff <base>...HEAD` in the copy show the change the prompt names.
- **The copy-mode prompt says how to ask, by why the copy was taken:** under `--network` with a sandbox that starts, a network permission request, since codex runs it read-only with network off; where the sandbox cannot start, `--network` or not, a run with escalated permissions outside it, since a sandboxed command dies at bubblewrap, network grant or not.
- **The copy is removed when the reviewer exits,** its own directory modes repaired first where they refuse (what still refuses is reported as `not removed` in `review.err`), and the report and the launch record carry `sandbox: "copy"`. Lines in `review.err`, and on stderr in the foreground, name why the copy was taken, one fact each, then its path.
- **The adapter reads the user's own codex home,** so no scratch home stands in: a token refresh persists as codex expects, and the session's transcript lands in the user's codex sessions as in any launch.
- **The adapter trusts the directory the session runs from.**
  - A codex that persists that trust writes a `[projects."<dir>"]` table into the home's `config.toml`, keyed by the git root of that directory.
  - However the review ends, the launcher removes the tables for its own snapshot copy, its root and the session's directory, those exact keys alone, the rest of the file byte for byte, and says so in `review.err`.
- **A review of the real checkout leaves the table codex persisted for it as it was:** the user may have trusted it on purpose. A table the launcher cannot take out byte for byte (one edited by hand) stays too, and `review.err` says so.
- **Outside a git repository there is nothing to snapshot: exit 2.** Any other probe failure (an adapter without the passthrough, a codex too old for the flag) keeps the sandboxed launch without `--network`; with the flag the copy is taken by choice all the same.

## `--network`

- **`--network`:** codex reviews the snapshot copy by choice (the copy mode above), so the commands it asks to run are allowed and its shell reaches the network: `curl`, an API read, through the ask the copy-mode prompt names (a network grant, or an escalated command where bubblewrap refuses). Nothing confines them there; the copy keeps a write out of the checkout by path alone.
  - A sandbox-permission grant codex asks for instead (its `request_permissions` tool) is allowed there too when it asks for network alone, so network access goes through and codex's own edits stay refused.
  - Under `read-only` it is refused. A refused grant ends no turn: codex goes on without it, and the trajectory shows the denial.
  - codex alone: claude's plan mode has its web tools, and copilot cannot reach the network. A usage error for either.
  - Say in the prompt what the shell is for and name the commands you want run (`curl` against which page, which API read).
  - The hosted web search needs no flag: every launch asks for it (Web search, above).
