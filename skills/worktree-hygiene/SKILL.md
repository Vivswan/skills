---
name: worktree-hygiene
description: Use when creating, removing, or handing over git worktrees, retiring a branch after it landed or while it waits pushed and unmerged, or when several actors share one repository through worktrees.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Worktree Hygiene

> A worktree is shared mutable state. Removal is destructive, a handover is an ownership transfer, and every worktree shares the main repository's `.git`. Each rule below guards against a destructive failure seen in production.

"An actor" below is anything that writes into a worktree: an agent, a subagent, a human session, a process one of them spawned.

## When to Apply

- Creating a git worktree, or choosing where one goes
- Removing a git worktree, or retiring a branch after it landed or while it waits pushed and unmerged (its worktree, its local ref, and once landed optionally its remote ref)
- Handing a worktree or branch from one actor to another, or resuming an actor that owns one
- Several actors (agents, sessions, scripts) share one repository or one worktree
- Checking out branches or writing `git config` while other worktrees exist

## Creating a Worktree

Every worktree lives INSIDE the main checkout, under one ignored dot folder. Never outside it: not the OS tmp dir, not a sibling directory, not the home directory.

- **`.worktrees/` first, whatever the harness.** It is agent-agnostic, so every actor on the repository looks in one place.
- **`.claude/worktrees/` only when `.worktrees/` is not ignored.**
  - The test is the first command below, trailing slash included, which works before the folder exists.
  - Claude Code's own worktree tool uses that fallback folder.
  - Keep it out of `git status` with a `.claude/worktrees/` line in `.git/info/exclude`, which is local to the clone and needs no `.gitignore` edit.
- **One tree per branch, named by it** (the second command below).
- **A tree already outside moves in** (the third command below).
  - The move keeps the branch and the tree's private git dir.
  - It does not create the folder, and it refuses a locked tree until it is unlocked.

`<main>` is the main checkout's toplevel: `git rev-parse --show-toplevel` run there, never in a linked tree, which prints its own root. The commands, in the order of the bullets:

```bash
git -C <main> check-ignore -q .worktrees/                                   # the fallback test
git worktree add -b <branch> <main>/<folder>/<slug> <base>                  # one tree per branch
mkdir -p <main>/<folder> && git worktree move <old> <main>/<folder>/<slug>  # move a tree in
```

Why the placement is a rule and not a taste:

- **The OS tmp dir may be swept.** A cleaner or a reboot can take a tree there, uncommitted work included, and leave a stale entry in the shared git dir.
- **A sibling directory is outside the checkout.** The repository's ignore rules do not reach it, and a harness that confines writes to the checkout refuses it.
- **Scattered trees are hard to find.**
  - `git worktree list` names them, but nothing else does without a search of the whole disk.
  - One folder in the checkout is where anyone looks.

## Removing a Worktree

`scripts/retire-branch.mts --worktree` removes one worktree and deletes no branch. It refuses a dirty tree (untracked files included, whatever `status.showUntrackedFiles` says, and edits hidden by `assume-unchanged` or `skip-worktree`), a locked tree, an operation in progress, a live process with its cwd inside the tree or naming the tree on its command line (`uv run --project <tree>`, `git -C <tree>`, `<tree>/.venv/bin/python`), and a HEAD or per-worktree ref holding a commit that no branch, tag, or remote-tracking ref reaches.

Two limits:

- **A hidden tracked edit:** an unflagged tracked edit that a clean filter strips, or that `core.checkStat=minimal` hides behind an unchanged size and mtime, can escape every status read, and then neither the script nor git's own check refuses it.
- **A writer by another spelling:** the command-line scan matches the tree's physical, listed, and registered spellings as written, so a process naming the tree by a relative path or by a symlink other than its registered one can be missed. Look for such a writer yourself before `--execute`.

Rehearse, then remove:

```bash
bun "<skill-dir>/scripts/retire-branch.mts" --worktree /repo/.worktrees/thing
bun "<skill-dir>/scripts/retire-branch.mts" --worktree /repo/.worktrees/thing --execute
```

Ignored files die with the tree and block nothing: the rehearsal prints how many and the command that lists them. Run it before `--execute` when the tree may hold a local database or captured data. The script finds no other process working in the tree, not that its owner is done: know whose tree it is and why before removing it.

The script removes with `git worktree remove`, never a bare `rm -rf`. Manual deletion leaves the worktree's administrative entry in the shared git dir. Git then keeps treating its branch as checked out, and blocks deleting it, until the entry is pruned ([Pruning a stale entry](#pruning-a-stale-entry)).

Removal does not kill survivors, and a refused live writer is often one: a finished actor's test chain or install runs on for hours. Kill it or wait it out before rehearsing again, and after removing kill any process whose cwd still names the deleted path (lsof lists it with a `(deleted)` suffix). A process that only names the path on its command line (a search for it, a log reader) is refused the same way: know what it is doing and whose it is before killing it.

### Pruning a stale entry

In this order, with the shared git dir resolved once, `common=$(git rev-parse --path-format=absolute --git-common-dir)`: from a linked worktree `.git` is a file, and `.git/worktrees/<id>` does not exist there.

1. **Enumerate.**
   - A prune sweeps EVERY missing unlocked tree, not just yours, and deletes each swept entry's private HEAD, reflog, and per-worktree refs.
   - `git worktree prune -n -v` names the sweep (`worktree list` omits an entry it cannot read).
   - `git --git-dir="$common"/worktrees/<id> for-each-ref --include-root-refs --format='%(refname) %(objectname) %(*objectname)'` lists an entry's refs, a tag's commit beside it.
2. **Anchor the listed objects.**
   - Put a branch or tag on every listed object nothing else reaches.
   - Trust the listing only if it warns nothing and the ref stores under `$common` and the registration are readable.
3. **Keep the registration.**
   - A prune deletes each swept `"$common"/worktrees/<id>` wholesale: its index, any operation in flight (a rebase, a notes-merge resolution), its submodule stores.
   - Copy the directory out first (`cp -a`).
   - An unreadable tree lists as missing: confirm each swept path is gone.
4. **Anchor the copied registration's objects.**
   - A copied index or state file points at objects a later `gc` drops.
   - Tag the tree `git --git-dir="$common"/worktrees/<id> write-tree` writes (a failure, an unresolved merge or a stale `index.lock`, stops you: resolve what it reports first) and the commit any autostash file names (`rebase-merge/autostash`, `rebase-apply/autostash`, `sequencer/autostash`).
5. **Prune.**
   - `git worktree prune` clears every missing unlocked tree's entry at once, with no expiry unless you pass `--expire`.
   - The default three-month cutoff is `git gc`'s: it runs the same prune with `--expire` set from `gc.worktreePruneExpire`, so the automatic sweep can leave a just-deleted tree's entry in place, its branch still blocked. Never count on that timing.

### Deleting the branch too

The `--worktree` form keeps the branch. Delete it only once its work is proven preserved: on the mainline, or on the remote branch it is pushed to. The `--branch` form (Retiring a Branch, below) proves either and deletes in one gated run. Two rules bind regardless:

- **Never trust `git branch -d`.**
  - It only tests merge into the branch's configured upstream (or into HEAD when none is set), and the usual upstream is the branch's own `origin/<topic>`, not your mainline.
  - It can succeed on unlanded work and refuse on landed work, so neither verdict proves anything.
- **Delete a server-side ref only once the work landed, and only under a lease** pinned to the sha you verified, so a push landing between your verification and the delete is refused instead of destroyed. The lease guards against a moved ref alone, and after a `--pushed` retirement that ref may be the work's last durable copy: prove the landing first.

  ```bash
  git push <remote> --force-with-lease=refs/heads/<topic>:<verified-sha> :refs/heads/<topic>
  ```

### Auto-removal can destroy a live workspace

Harnesses that auto-clean isolation worktrees remove them when their actor completes with a clean tree. An actor that stops "to wait" before anything is written, while others still work in its tree, leaves them working in a deleted directory.

- **Dirty the tree IMMEDIATELY on start** when an actor coordinates others inside its own isolation worktree.
  - One untracked marker file at the worktree root is enough (e.g. `.orchestrator-keepalive`).
  - Verify the marker actually shows as `??` in `git status --porcelain -uall`. Keep `-uall` here too, or a `status.showUntrackedFiles=no` config hides the very evidence this check needs.
  - An ignore rule can hide it, and a hidden marker protects nothing, so pick another name when it does.
  - The marker is never staged or committed, and it is deleted before the final signal or handoff: the removal gate refuses any untracked file, the marker included.
- **Verify the worktree still exists** before resuming any actor that stopped clean in an isolation worktree. Respawn fresh when it does not.

## Retiring a Branch

`scripts/retire-branch.mts --branch` runs the retirement as one program, so the destructive step is unreachable from a failed gate. It fetches the reference into a ref the run owns, proves the branch's work preserved there, judges the branch's worktree by the gates of the `--worktree` form (Removing a Worktree, above), removes it, and deletes the local ref pinned to the verified sha.

The reference is one of two, and the flag says which:

- **Landed, the default:** the mainline holds the work, by ancestry, by three-way merge, by squash, or through a landed descendant that contains the branch (`--landed-via`).
- **Pushed, `--pushed`:** `<remote>/<name>` holds the tip, fetched fresh, the remote being where `git push` sends the branch (`--remote` overrides). For a branch whose pull request still waits: the local tree and ref go, the remote ref stays.

CI verdict first: the `/watch-github` skill delivers it. Then rehearse. Without `--execute` every gate runs and nothing is destroyed:

```bash
bun "<skill-dir>/scripts/retire-branch.mts" --branch feature/thing
```

```text
fetch     origin/main is at 4f2a9c1, the remote-tracking ref was already current
branch    refs/heads/feature/thing is at 91bd0e1
landed    by three-way merge, feature/thing merges into 4f2a9c1 without changing its tree
worktree  /repo/.worktrees/thing is clean and idle
worktree  would remove /repo/.worktrees/thing
delete    would delete refs/heads/feature/thing at 91bd0e1
ok: every gate passed for feature/thing, nothing was destroyed
next: add --execute to remove /repo/.worktrees/thing and delete refs/heads/feature/thing
```

Then for real:

```bash
bun "<skill-dir>/scripts/retire-branch.mts" --branch feature/thing --execute
```

From inside the tree being retired, as a session isolated in its worktree is, run it from a directory outside the tree with `--repo-root` naming the checkout:

```bash
cd /tmp && bun "<skill-dir>/scripts/retire-branch.mts" --repo-root /repo \
  --branch feature/thing --execute
```

Claude Code's worktree isolation refuses a `git -C <checkout>` typed into the command and lets the script's own git calls through; under another harness the retirement runs from a session outside the tree. When a parent process of the session, the harness itself, still has its cwd inside the tree, the writer gate prints one line more and passes:

```text
worktree  your own shell is inside this worktree, pid 12345 claude, cwd /repo/.worktrees/thing, cd out afterwards
```

The session then leaves the removed tree right after, by its harness's exit-worktree step or a `cd`.

A branch that waits unmerged rehearses the same way with `--pushed`:

```bash
bun "<skill-dir>/scripts/retire-branch.mts" --branch feature/thing --pushed
```

```text
fetch     origin/feature/thing is at 91bd0e1, the remote-tracking ref was already current
branch    refs/heads/feature/thing is at 91bd0e1
pushed    origin/feature/thing holds 91bd0e1, the remote ref stays
worktree  /repo/.worktrees/thing is clean and idle
worktree  would remove /repo/.worktrees/thing
delete    would delete refs/heads/feature/thing at 91bd0e1
ok: every gate passed for feature/thing, nothing was destroyed
next: add --execute to remove /repo/.worktrees/thing and delete refs/heads/feature/thing
```

Under `--execute` it ends `ok: feature/thing retired at 91bd0e1, origin/feature/thing holds it`, never `it landed on`. The remote ref is never written, and after this retirement it may be the work's last durable copy: prove the landing before the lease push above, which guards against a moved ref alone.

A tip ahead of the remote branch refuses, counting the unpushed commits. A branch with no remote branch ends broken: nothing there holds it.

What each exit means and what to do:

- **Exit 0, every gate passed** (and every step ran, under `--execute`): done.
- **Exit 1, `refused:`, a gate refused on the evidence:** not landed, or under `--pushed` not pushed, worktree holds work, a detached HEAD no ref reaches, the ref moved. Read the refusal, which names what blocked.
- **Exit 2, usage error:** fix the invocation.
- **Exit 3, `broken:`, a broken measurement:** a ref that does not resolve, a git failure, a probe that could not run, a shallow clone. The question was never answered, so never retry with the gate removed.

`bun "<skill-dir>/scripts/retire-branch.mts" --help` lists every flag and exit code.

`--original-tip` is for a branch rebased before it landed: the OLD tip must prove landed too, so it never combines with `--pushed`. `--no-writer-check` is the one waiver of an exit 3 from the live-writer probe, for a host where the probe cannot answer (no working lsof, or a process table it cannot read whole), once you have looked for writers yourself; the run says so out loud.

A squash or rebase merge leaves the branch's shas off the mainline, so ancestry refuses. A three-way merge settles those: the [retire-branch reference](references/retire-branch.md#a-three-way-merge-settles-squash-and-rebase-merges) owns how `git merge-tree --write-tree` proves the branch landed. The script needs git 2.45 or newer.

A later mainline commit to a line a squash-merged branch changed fails the merge too. The squash proof settles that: the branch's whole patch against its merge base is one mainline commit's patch since that base, both read by `git patch-id --stable`, and that commit's tree is the branch squashed onto its parent. It reads an exact squash only. A squash whose content was edited at merge time is another patch, or another tree, and is refused, by design. The [squash section](references/retire-branch.md#a-squash-proof-settles-a-line-the-mainline-changed-later) owns what else it cannot read.

A stack of pull requests squashed into one commit leaves a lower layer off all three gates once a later layer rewrote its lines: the squash carries the whole stack's patch, and merging the layer back conflicts there. The refusal names the way through, `--landed-via <ref>`: the branch is proven through a descendant the three gates prove landed, by being contained in it.

```bash
bun "<skill-dir>/scripts/retire-branch.mts" --branch feature/low --landed-via feature/top
```

```text
fetch     origin/main is at 4f2a9c1, the remote-tracking ref was already current
branch    refs/heads/feature/low is at 7c1e2b4
landed    by squash, feature/top matches 9a0d3f2 on origin/main
landed    by descendant feature/top, feature/low is contained in 2e8b5c7
worktree  no worktree holds refs/heads/feature/low
delete    would delete refs/heads/feature/low at 7c1e2b4
ok: every gate passed for feature/low, nothing was destroyed
next: add --execute to delete refs/heads/feature/low
```

The descendant is proven by the three gates alone, never through another descendant, and the re-check before the destructive phase proves it again once the mainline moved. What the proof reads, and the stack that set it: the [descendant section](references/retire-branch.md#a-landed-descendant-settles-a-stack-squashed-as-one).

It prints which gate cleared it: `landed    by ancestry`, `landed    by three-way merge`, `landed    by squash`, `landed    by descendant`, or `pushed`. Why each gate exists: [the retire-branch reference](references/retire-branch.md).

## Handing Over a Worktree

Ownership transfers explicitly, never by inference. At any moment a worktree has exactly one owner: a single actor, or a coordinating actor that has granted disjoint per-file territories inside it (File Ownership, below). A handover is a named event (a stop plus a grant), not a guess from silence.

- **Stop the predecessor first.**
  - A message sent to a completed or idle agent RESUMES it.
  - An acknowledgment or thank-you sent after a handover wakes the predecessor, which resumes writing into the worktree its successor now owns (a live-writer clobber).
  - The order is always: stop the actor first (TaskStop in Claude Code), and any farewell after that is unnecessary.
- **A successor checks for a live writer** before editing.
  - Rehearse the removal first (`bun "<skill-dir>/scripts/retire-branch.mts" --worktree <tree>`, no `--execute`): a handover tree is often dirty, so read the refusal for a `live process` line rather than the exit code (a `broken:` exit measured nothing), then hash a hot file, wait, hash again:

    ```bash
    shasum <file>; sleep 5; shasum <file>
    ```

  - A refusal or a `broken:` exit about the registration itself (missing, prunable, unreadable) comes before the writer probe and proves nothing about writers: stop there and resolve it first.
  - These checks gather evidence, never proof: a writer can be idle between edits or writing a different file. The ownership invariant stays the explicit stop-and-grant above.
- **A removed tree's branch goes to whoever collects it.**
  - Stopping an actor and removing its worktree transfers its branch to the collector, and only to the collector.
  - Follow-up fixes on that branch go to a FRESH actor in a NEW worktree.
- **Never resurrect a released actor.**
  - A message to a stopped actor resumes it into a directory that no longer exists.
  - Once its worktree is removed, that actor is never messaged again.

## File Ownership Across Parallel Actors

When several actors write into ONE worktree, or several rounds of actors work the same file set:

- **Every file has exactly one owner across ALL rounds.** Give each actor an explicit file whitelist.
- **A later round's list is computed by SUBTRACTING** everything any earlier round covered, by file list, not by "looks done".
- **No round starts while a prior round's actor may still be writing.**

Re-assigning files a prior round still owns produces racing-writer collisions and duplicated work even when exact-match edit semantics prevent outright corruption.

## One Branch, One Worktree

Git refuses, by default, to check out a branch that is already checked out in ANY worktree ("already used by worktree"). So a branch is held by at most one tree, and the holder must release it before anyone else can take it:

```bash
git -C <holding-tree> checkout --detach   # or check out another branch there,
                                          # or remove the worktree (rules above)
git checkout <branch>                     # only now succeeds elsewhere
```

The refusal is a guard, not a lock: `git worktree add --force` and `git checkout --ignore-other-worktrees` override it. Never use them to take a branch a live tree holds. Two checkouts of one branch means two writers of one ref.

Plan around the guard rather than fighting it. Operations that need a branch checked out (rebase, merge, stack tooling) run only after the tree holding that branch is released or removed, never while its owner is live.

## Worktrees Share the Main Repository's .git

Every linked worktree keeps a small private git dir (HEAD, index, in-progress rebase or bisect state, `refs/worktree/*`). It shares everything else through the main repository's git dir (`$GIT_COMMON_DIR`): one config, one remote list, one hook set, one store for branches and tags. Consequences for concurrent actors:

- **`git config` writes are repository-wide.**
  - An actor enabling `rerere`, setting `remote.pushDefault`, or rewriting `branch.<name>.*` sections changes behavior in every sibling worktree at once, mid-run.
  - Per-worktree config exists only when `extensions.worktreeConfig` is enabled and the write targets `config.worktree`. Without that, every write is shared.
- **Identity is shared.**
  - A `user.email` or `user.name` write in one tree stamps every sibling's next commit.
  - Set identity per command (`git -c user.email=...`) or in environment variables scoped to the actor, never in the shared config while others run.
- **Branches and tags are shared.**
  - A branch update or deletion or a tag move performed in one tree is instantly visible in all.
  - A sibling about to start a rebase or merge onto a ref you just deleted errors in ways it cannot diagnose, so coordinate ref surgery, or schedule it when no sibling is live.
  - The per-tree refs are the exception: HEAD, `FETCH_HEAD` and the other pseudo-refs, `refs/worktree/*`, `refs/bisect/*`, `refs/rewritten/*`.
- **Hooks are shared by default.**
  - Installing or editing a hook from one worktree changes what every sibling's next commit runs.
  - A per-worktree `core.hooksPath`, or a relative hooks path resolving per tree, is the exception. Absent that, assume shared.
