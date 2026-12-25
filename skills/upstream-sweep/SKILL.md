---
name: upstream-sweep
description: "Use when asked what changed upstream since we last looked: fixes of ours that landed, or new releases of what a repo depends on and wraps, and what each one retires or unlocks here."
license: SEE LICENSE IN LICENSE.md
disable-model-invocation: true
metadata:
  author: Vivswan
---

# Upstream Sweep

> One question, two commands, one run. `upstream` reads our pull requests and issues closed in repositories we do not own since we last looked, then our forks branch by branch. `repo` reads what a repository pins and wraps against the latest. The script collects under controls, the agent judges what each item retires or unlocks here, the report ranks the actions, and threads run on the owner's word.

Not a version bumper. Dependabot and a repository's own dependency PR own bumps. The sweep reads what changed between the pin and the latest, and says what code changes because of it.

## The Specimen

`upstream` over three weeks, a dotfiles tree named for the trace. The output is the script's own over a stubbed gh: invented repositories, an invented account, one shape per item (shipped, backported, pre-release only, superseded, closed by a merged pull request, not planned):

```bash
bun "<skill-dir>/scripts/upstream-sweep.mts" upstream --since 2026-12-01T00:00:00-05:00 \
  --trace ~/dotfiles
```

```text
window:  closed since 2026-12-01 00:00
control: the window itself read 6 items

octo-org/widgets#12: draw the provider row once
  pull request closed 2026-12-20 05:00, merged into main
  ships in v2.0.0, published 2026-12-22 10:00, which contains it
  code search: 1 file of ours names it
    example-user/dotfiles: scripts/setup.sh
  local trace: 1 line names it
    dotfiles/steps.sh:1: rm -f rows.cache  # octo-org/widgets#12 drew the row twice

octo-org/gadgets#7: keep the queue order
  pull request closed 2026-12-18 04:00, merged into dev
  ships in 1.4.2, published 2026-12-21 07:00, whose notes name it
  code search: no file of ours names it
  local trace: no line names it

octo-org/lamps#3: retry the pairing
  pull request closed 2026-12-16 03:00, merged into main
  ships in a pre-release alone, v4.0.1-beta2, published 2026-12-16 19:00, which contains it
  code search: no file of ours names it
  local trace: no line names it

octo-org/tools#9: avoid the stale port
  pull request closed 2026-12-10 15:18 by octo-maintainer, not merged
  cited by https://github.com/octo-org/tools/pull/10
  cited by https://github.com/octo-org/tools/issues/11
  code search: not answered
  local trace: no line names it

octo-org/widgets#20: provider row drawn twice
  issue closed 2026-12-19 06:00, completed
  closing pull request #21: merged into main
  ships in v2.0.0, published 2026-12-22 10:00, which contains it
  code search: not answered
  local trace: no line names it

octo-org/tools#30: telemetry on by default
  issue closed 2026-12-04 20:00, not planned
  code search: not answered
  local trace: no line names it

forks: 1
example-user/widgets: fork of octo-org/widgets, 3 branches read
  control: passed
  at 0 ahead: fix-12
  main is the default branch at 0 ahead and stays
  ahead: topic

ok: 6 items and 1 fork read, 1 blind line
  octo-org/tools#9: code search throttled here, so later items were not searched
next: once accepted, upstream-sweep.mts mark 2026-12-25T02:32:11-05:00 [--waiting <key>]...
```

The empty window is the common case, and it carries its control:

```text
window:  closed since 2026-12-24 18:40
control: the same search with no date found 1 item, so the empty window is evidence

nothing of ours closed upstream in the window

forks: 1
example-user/widgets: fork of octo-org/widgets, 3 branches read
  control: passed
  at 0 ahead: fix-12
  main is the default branch at 0 ahead and stays
  ahead: topic

ok: 0 items and 1 fork read
next: once accepted, upstream-sweep.mts mark 2026-12-25T02:33:09-05:00 [--waiting <key>]...
```

A window the cap cut ends on its two halves instead of a mark, each a command to run, over the same stub with a thousand pull requests and no `--trace`, which a half would carry:

```text
ok: 1000 items and 1 fork read, 1 blind line
  the pull request search hit its cap of 1000 items, so the window may be cut
next: run each half of the window in order, split at its midpoint
  upstream-sweep.mts upstream --since 2026-12-01T00:00:00-05:00 --until 2026-12-13T01:16:05-05:00
  upstream-sweep.mts upstream --since 2026-12-13T01:16:05-05:00 --until 2026-12-25T02:32:11-05:00
```

## When to Apply

- "What changed upstream since we last looked", "did my fix land", "is it in a release yet"
- A periodic sweep of the account's contributions in repositories it does not own
- "What is this repository behind on", before adopting a release of a platform it wraps

Not for a dependency bump, which Dependabot and the repository's own dependency PR own. Not for making the fork a PR needs: the `/pr-and-issue-discipline` skill's fork command does that, and its page names the comment form this sweep reads.

## The Run

1. **The window.** `upstream` starts at the watermark, where the last accepted run's window ended, its start or its `--until`. The first run gives `--since`, and `--until` ends a window early, as each half of a cut window is run. `repo` needs none: the repository's own pins are its watermark.
2. **Collect.** One command each, `--json` for the document. `upstream` takes `--trace <dir>` for each local clone, skills folder, or dotfiles tree to grep.
3. **Judge** each item by the table below, with the facts the script printed and the release notes it linked.
4. **Report** in the shape [`references/report.md`](references/report.md) gives: the table, numbered actions each with its repository and machine, the fork table, one scope line.
5. **Threads per repository, on the owner's word only.** Each runs on the repository's own project and machine, with no workspace strategy, from the brief template on that page.
6. **Mark** once the owner accepts the report: the time the run's mark line named, its start or its `--until`, and `--waiting` for each item whose fix has not shipped or that was not judged. The next run reads those again, whatever its window, and says which it carried from the watermark.
   - **A cut window** offers no mark: its closing block names the window's two halves, each a command with `--since`, `--until`, and the run's `--trace` and `--pre-release`, and the report closes on those lines instead.
   - **The halves run in order,** and a later half is run or marked only after every earlier half, and every split inside it, was accepted and marked, since a later mark moves the watermark past what an earlier half has not read. Its mark carries the earlier halves' waiting items too.

```bash
bun "<skill-dir>/scripts/upstream-sweep.mts" repo --root ~/src/widgets
bun "<skill-dir>/scripts/upstream-sweep.mts" mark 2026-12-25T02:32:11-05:00 \
  --waiting octo-org/lamps#3
```

`bun "<skill-dir>/scripts/upstream-sweep.mts" --help` lists the commands, flags, and exit codes.

## Judge Each Item

Actions rank in this order, and the report lists them so:

| Reading                                                                                 | Action                                                    | Rank   |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------ |
| a release between the pin and the latest names a break in an API we call                | adapt the code                                            | 1      |
| our item closed and shipped in what we run, and a comment or step still works around it | delete the workaround                                     | 2      |
| our merged feature, or a release feature that replaces code we wrote                    | adopt it, delete ours                                     | 3      |
| a fork branch at 0 ahead of its upstream counterpart                                    | delete the branch, never the repository                   | 4      |
| merged, shipped in a pre-release alone                                                  | hold a doc line for the stable release; `mark --waiting`  | carry  |
| merged into a branch no release has reached                                             | nothing yet; `mark --waiting` reads it again next run     | carry  |
| unreadable: a view or timeline that failed, so the item was not judged                  | nothing yet; `mark --waiting` reads it again next run     | carry  |
| not planned, superseded, or closed by us                                                | check the code avoided the API; else only the fork branch | record |

- **"What we run"** is the `repo` command's pin on the repository that wraps the upstream, or the installed version on the machine that runs it. `upstream` prints where the fix ships; the agent supplies what we run.
- **A backport reads `diverged`** on GitHub's compare, so the script reads the release notes next. A release whose notes name the pull request is a backport or a revert, and the notes decide: the line says `whose notes name it` for that reason, on a stable release and on a pre-release alone.
- **Stable only.** A pre-release counts as shipping only with `--pre-release`, on the owner's ask.
- **Fork pruning deletes branches at 0 ahead,** never a repository. A fork's default branch stays whatever its reading.

Worked examples, with invented names:

- **Workaround retired:** our fix for a provider row drawn twice shipped in `v0.1.16`, and a dotfiles step still carried the two-line workaround from the rename. Action: delete the step.
- **Carried:** our fix merged and sat in `v4.0.1-beta2` alone. Action: none; `mark --waiting` carries it until a stable release contains it.
- **Backport:** our fix merged into `dev`, the stable tag read `diverged`, and the release notes named the PR. Action: none; the pin was already bumped.
- **Superseded:** our PR closed because another PR fixed it, and the fix shipped. No code of ours avoided the API; the fork branch is 1 ahead, so it is named for the owner and nothing is deleted.
- **Merged, not shipped:** our fix in nightlies, not in the installed stable. Action: a doc line held for the release, and the item carried.

## Controls

The script applies the `/verify-with-controls` skill's rules before any zero reaches the report:

- **An empty window** counts only after the same search with no date finds an item; otherwise exit 3, no reading.
- **A fork's zeros** count only after the upstream's last two commits compared as ahead through the same endpoint, per upstream.
- **A repository with no pin and no named item** is exit 3, never an empty reading.
- **Every instrument that could not answer** is a line under the closing block, counted as blind in its `ok:` line, and named in the report's scope line: a throttled code search, an image registry with no read, a release list that failed.
- **A search at its cap** of a thousand items is a blind line, and the run offers no mark, since the search sorts by best match and a watermark moved past the items the cap left out would never read them. The closing block names the window's two halves instead, split at its midpoint, each run under `--until` and read whole or split again.
- **A read the system refused,** the watermark, a `--trace` or `--root` path, a file in a scan, ends the run on `broken:` with the system's words, exit 3: never a zero, and never a usage block, which is for a wrong flag, value, or path.

Specimen: a thread search returned empty for a title known to exist, so the transcripts under the config directory were the working instrument for "why was this filed". The report named the blind instrument and the one that answered.

## The `repo` Command

The script reads the manifests the repository already carries, each pin against the latest the upstream published: `package.json` engines and direct dependencies through `bun.lock`, `pyproject.toml` through `uv.lock`, `flake.lock` inputs, image tags in Dockerfiles and compose files, the Home Assistant floor in `hacs.json`, the Cockpit floor in `manifest.json`. [`references/repo-command.md`](references/repo-command.md) owns the readers and what each gap means.

A platform the repository wraps that no manifest pins is declared once, in `upstreams.yml` at the root, as the version we run. Where a pin exists, the pin is the declaration, and the file is absent:

```yaml
# what this repository wraps that no manifest pins: owner/repo, and the version we run
cockpit-project/cockpit: "341"
```

A dependency whose gap is a patch is left out and counted: that pin is Dependabot's. Every platform, engine, flake input, image, and wrap is listed whatever its gap.

Every upstream item a comment names (`owner/repo#12`, or the issue or pull URL) is checked for its state today. A closed one is a candidate to delete the code it justifies, by rank 2 above.

## Related

- **`/pr-and-issue-discipline`:** the fork command a PR upstream starts with, the PR body, and the comment form that names an item.
- **`/verify-with-controls`:** the controls above, and the rule for every zero in the report.
- **`/rubber-duck-review`, `/watch-github`, `/worktree-hygiene`:** the standing lines of the per-repository brief, which [`references/report.md`](references/report.md) carries.
- **`/think-long-term`:** what is ours here and what is Dependabot's and GitHub's.

## Review Criteria

- A sweep report that trusts an empty window, a zero-ahead branch, or an empty pin list with no control named.
- An action ranked above a breaking change, a fork pruning that names a repository, or a default branch in the prune list.
- A bump proposed with no reading of what changed between the pin and the latest for the code we call.
- A pre-release counted as shipping without the owner's ask, or a `diverged` compare called unshipped with the release notes unread.
- A watermark advanced before the owner accepted the report, marked without the items still waiting, or kept anywhere but the state directory.
- A thread launched for a repository before the owner's word, or with a workspace strategy.

Triage the resulting findings with The Run above.
