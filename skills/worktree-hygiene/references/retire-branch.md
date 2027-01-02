# Retire Branch: why each gate exists

Companion to `scripts/retire-branch.mts`: the incidents behind its gates, one section each, so a change to the script can be judged against what the gate was for.

## One program, four exit codes

`verify && delete` degrades to `verify; delete` the moment anything joins it with `;`, `|| true`, or a pipeline whose status comes from the wrong end. Three landings in one session destroyed state their own check had refused.

Exit 3 (broken measurement) is kept apart from exit 1 (refused). A refusal for the wrong reason is an unanswered question, and an unanswered question must never sit one `|| true` away from a deletion.

## Fetch into a ref the run owns

A remote-tracking ref is a cache. After a non-fast-forward rewrite, `origin/main` can still contain the branch, and ancestry says "contained" about a history the mainline no longer holds. Whether a fetch updates it at all depends on the remote's refspec.

`FETCH_HEAD` is one slot every fetch in a shared worktree rewrites. The run's own fetch leaves it alone (`--no-write-fetch-head`): after `git fetch origin pull/573/head`, `--landed-via FETCH_HEAD` names what the operator fetched, and the run's fetch of the mainline must not replace it.

The script fetches into `refs/retire-branch/<pid>/reference` and drops it on every exit path. It clears that name with `--no-deref` first: a fetch force-updating a symbolic ref writes its target (verified, main lost a commit).

It fetches with `--refmap=` too. Without it, the remote's configured mapping also writes every ref it maps the fetched branch to, and a mirror's `refs/heads/*` mapping overwrites the very branch being judged before its tip is read (verified: an ahead branch lost its commit, then passed).

## Ancestry: the argument order is the whole gate

One argument order asks the right question, and the swap exits 0 on exactly the unlanded work the gate protects:

```bash
git merge-base --is-ancestor <branch> <reference>   # the right question
git merge-base --is-ancestor <reference> <branch>   # the swap
```

Both orders agree after a fast-forward merge, so the tests force an UNMERGED branch. One call site, named parameters. The UNMERGED scenario with its swapped-argument mutation is the proof.

## A three-way merge settles squash and rebase merges

The branch's shas never reach the mainline, so ancestry refuses every landed branch there. `git merge-tree --write-tree <mainline-tip> <branch>` merges the branch into the tip without touching a worktree, and the tree it prints is the verdict:

- **The tip's own tree, exit 0:** landed. The branch carries nothing the mainline lacks.
- **Another tree, exit 0:** refused, naming the paths (`git diff --name-only` between the two trees).
- **A tree, exit 1:** refused, a conflict, naming the conflicted paths (a directory rename split names none).
- **No tree, or exit >= 2:** exit 3; merge-tree's "not something we can merge" is also a 1.

The script's floor is git 2.45, for `for-each-ref --include-root-refs`. Below it, `rev-parse --show-ref-format` needs 2.44, `show-ref --exists` 2.43, and `--write-tree` 2.38.

The per-path diff it replaced compared each path the branch changed against the mainline tip, so a later mainline commit to one of those files refused a landed branch (one sentence another PR changed in a file this one had edited). The merge asks the right question: does the mainline already hold everything the branch adds?

Three flags on the listing, each keeping something from hiding a path the refusal should name:

- **`--no-renames`:** a rename
- **`--no-relative`:** `diff.relative`
- **`--ignore-submodules=none`:** `diff.ignoreSubmodules`

Raw bytes keep a non-UTF-8 filename in the listing. merge-tree runs from the toplevel, since it prints conflicted paths relative to the cwd.

## A squash proof settles a line the mainline changed later

The merge proof holds while the files a squash-merged branch changed stay as it left them. Once a later PR rewrote a line the branch had changed, merging the branch back conflicts there, or re-applies a hunk the mainline has since replaced, and the gate refused a branch that had landed with `land the branch first`, which was false.

So after ancestry and the merge, a third proof: the branch's squash patch is a mainline commit's patch, and that commit's tree is the branch squashed onto its parent.

- **The branch's patch:** its whole change against its merge base with the mainline tip, `git diff-tree -p <merge-base> <tip> | git patch-id --stable`.
- **The mainline's patches:** every first-parent commit since that merge base, `git rev-list --first-parent <merge-base>..<tip>`, each read against its first parent, a merge commit too, through `git diff-tree --stdin -p --diff-merges=first-parent` into the same `patch-id`. An empty commit has no patch.
- **The descent check:** a commit whose id matches must descend from the merge base, `git merge-base --is-ancestor <merge-base> <commit>`. A base that joined the mainline through a side branch leaves older first-parent commits in the range, and one of them can carry the branch's patch and tree by chance: an old commit that flipped the same line, reverted since, read as the squash of an unlanded branch (verified). The walk cannot drop them itself: `--ancestry-path` under `--first-parent` can miss a genuine squash when the side branch advanced beyond the base before merging (verified).
- **The tree check:** a patch id ignores where in a file a hunk sits, so the same edit to a line that recurs under the same neighbours reads as one patch. For each commit whose id matches, newest first, `git merge-tree --write-tree <commit>^ <tip>` must print that commit's own tree: a squash of the branch onto the parent gives the commit back, another edit does not.
- **The verdict:** the step reads `landed    by squash, <branch> matches <sha> on <remote>/<mainline>`, naming the newest commit that passed both. No id match keeps the merge's refusal and adds `its patch matches no commit on <remote>/<mainline> since the merge base <sha>`. An id match with another tree adds `its patch id matches <sha> on <remote>/<mainline>` and `squashing it onto that commit's parent gives another tree`, so a reader knows what the check found.
- **Both sides through `diff-tree`:** the plumbing detects no rename and reads none of `diff.renames`, `diff.noprefix`, `diff.context`, `diff.relative`, or `diff.ignoreSubmodules`, so those can neither spell one side differently from the other nor hide a gitlink from either. What it does read, `core.quotePath`, `diff.suppressBlankEmpty`, or a diff driver from `.gitattributes`, applies to both sides alike.
- **A failed read is exit 3** under `the squash check could not run`, with git's words.
- **The pre-rebase tip** of `--original-tip` gets the same three proofs.

What it reads, and what it cannot:

- **A squash later reverted passes,** as a merge later reverted passes by ancestry: the commit is in the mainline's history, which is what the gate proves. The merge proof alone refused it.
- **A squash edited at merge time is another patch, or another tree,** refused by design: a conflict resolved by hand, a file or a mode change dropped, a hunk changed in review's last round, whitespace reflowed.
- **A squash whose hunks sit beside lines another PR changed** between the merge base and the squash carries that PR's text as context, so its id differs. The merge proof passes such a branch first unless those lines moved again.
- **A file compared by blob id,** binary by content or by a diff driver, matches only when the mainline left it alone between the merge base and the squash, since `patch-id` hashes the blob ids of such a file.
- **A rebase merge of several commits** puts each commit's patch on the mainline and never the whole, so after a later rewrite of its lines the branch stays refused.
- **A history with several merge bases** is read from the one `git merge-base` picks, while the merge proof reads a virtual one. A tip whose tree is that base's own has no patch and is refused.

## A landed descendant settles a stack squashed as one

Four pull requests on the poplin repository, each stacked on the one before, landed as one squash of the top: PR 573 with 577, 578, and 579 folded in. The top passed by squash. Each lower layer was refused on every gate: its tip is off the mainline, merging it back conflicts where a later layer rewrote its lines, and its patch is part of the squash's, never the whole.

The three branches were retired by hand, after proving each tip an ancestor of the top and the top landed. A later mainline edit of the same files had produced the same refusal on another branch before. So a fourth proof, opt-in: `--landed-via <ref>` names a descendant, and the run proves two things in order.

- **The descendant landed,** by the three gates alone, with the ref as given for its label: `landed    by squash, feature/top matches <sha> on <remote>/<mainline>`. A descendant the gates refuse ends the run there, `next: land <ref> first, or name another landed descendant with --landed-via`, and a chain of descendants is never followed.
- **The tip is contained in it,** `git merge-base --is-ancestor <tip> <descendant>`, tried last, after the tip's own three gates: `landed    by descendant feature/top, feature/low is contained in <sha>`. A tip the descendant does not contain keeps the three gates' refusal and adds `it is not contained in <ref> at <sha> either`.
- **The pre-rebase tip** of `--original-tip` gets the same fourth proof, so a layer rebased onto the mainline after the squash retires with its old tip proven through the descendant.
- **The re-check before the destructive phase** re-proves the descendant against the moved mainline, then the tips through it.
- **Without the flag,** a refusal whose merge conflicted adds `a landed descendant that contains it proves it with --landed-via <ref>`. The conflict is the verdict a squashed stack leaves on a lower layer, where a clean merge that would still change a path is work the mainline lacks.
- **Not with `--pushed`,** a usage error: the descendant is proven landed on the mainline, which that proof never consults.

What it reads, and what it cannot:

- **Ancestry of the descendant,** not the tip's content on the mainline. A later layer that undid a lower layer's change passes the lower layer all the same.
- **After a squash the mainline holds no commit with that undone work.** Once the lower ref and the descendant's are gone nothing guarantees its recovery, so keep a layer whose dropped work may be wanted again.
- **A descendant named as a branch, a remote-tracking ref, `FETCH_HEAD`, or a sha,** and the step line repeats it as given.

## A shallow clone can never refuse

Git treats the grafted boundary as a root, so history it cannot see reads as "not contained" with a plain exit 1. That negative is exit 3, with `git fetch --unshallow` as the remedy.

## A pushed branch is preserved on its remote branch

A branch whose pull request waits, open and unmerged, is preserved somewhere the landing gates never look: on the remote branch it is pushed to. Before `--pushed`, the only way out was `--worktree` plus a hand `git branch -D`, the deletion this page's first section exists to prevent.

The proof is opt-in. The `--branch` form's exit 0 promises "landed", and a pushed, unlanded branch accepted without a flag would read as landed to whoever skims it. So `--pushed` is said, the gate line reads `pushed`, and the closing line reads `ok: <branch> retired at <sha>, <remote>/<branch> holds it`, never `it landed on`.

What it reads:

- **Which remote branch:** `<remote>/<name>`, the remote being where `git push` sends the branch: the configured one as `%(push:remotename)` prints it (`branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote`), else git's own fallback applied by the script (the sole remote, else origin), and `--remote` over both.
- **Never the upstream's name:** a branch made from `origin/main` tracks main, and judged against main its own commits would read as unpushed.
- **Never this repository:** a remote git resolves to this ref store (`.`, a local upstream, a path or file URL to the checkout or a linked worktree, a configured remote or an `insteadOf` rewrite reaching it) advertises the branch's own tip, so it is exit 3. The run asks git's own transport: a ref only this run writes, advertised back, names the remote as self.
- **By exact name:** `ls-remote` matches a pattern by its tail and a fetch resolves a name by git's rules, so a remote ref named `refs/heads/refs/heads/topic` would answer for topic in either. The listing's own names decide, as `show-ref --exists` does for the local ref.
- **Its tip:** fetched into the run's own ref, like the mainline. The remote-tracking ref is a cache: the remote branch may have been force-pushed or deleted since, and the local ref would then be the last copy.
- **Ancestry alone:** the branch tip must be contained in the fetched tip. One it does not contain carries unpushed work, refused with the count of commits.

No three-way merge here. The remote branch mirrors this one and never squashes it. A rebased, unpushed tip merged into the remote's old tip differs by the mainline's files, and a refusal naming those would blame the wrong change. Push the rebase, then retire.

The edges, each decided:

- **No such remote branch:** the listing has no `refs/heads/<name>`, exit 3, before any fetch. There is no reference to judge against, so no gate passed and none refused.
- **`--original-tip`:** a usage error with `--pushed`. A pre-rebase tip is proven against the mainline, which this proof never consults, and a force-pushed rebase leaves no remote copy of the old tip to hold it.
- **The re-fetch before the destructive phase** covers the remote branch as it covers the mainline: a force-push that dropped the tip while the gates ran refuses before the removal, and one that kept it (new descendants) passes.
- **The remote ref itself** is never written: no lease delete runs under this flag.
- **A branch pushed under another name** (an explicit `src:dst` refspec, or `push.default=upstream`) is looked for under its own name all the same: exit 3 when nothing is there, and a same-named branch that is there is judged like any other. The landed form retires it once its work lands.

## Delete by explicit ref, pinned to the judged sha

`git branch -D` deletes whatever the name points at now. `update-ref -d --no-deref <ref> <sha>` refuses a push that landed between the gate and the deletion.

A symbolic branch ref is refused outright. `update-ref -d` dereferences by default, and deleting `refs/heads/topic -> refs/heads/main` deletes main while every gate passes (verified).

A failed deletion is classified:

- **Ref moved:** exit 1, re-run.
- **Ref unchanged:** exit 3, the write failed, not the lease.
- **Ref unreadable:** exit 3.

A dangling symref left where the branch was makes `show-ref` answer like a missing ref, so the postcondition also asks `symbolic-ref` before believing an absence.

A tree in the middle of rebasing or bisecting the branch holds it, wherever its HEAD points now, as does one whose `rebase --update-refs` will move the branch: git's own `branch -d` guard reads the operation's `head-name`, `BISECT_START`, and `update-refs`, and so does the holder scan. That tree is judged like any holder, and its operation in progress refuses.

## Every gate runs before the removal, two re-checks after it

The first capture happens, then a fetch. In that window the tree can switch branches, commit, acquire work or a stranger, and a refusal AFTER the removal would leave a run that ends in a refusal having destroyed something.

So under `--execute` the order is fixed:

1. Fetch the reference again (the mainline, or under `--pushed` the remote branch) and re-prove it.
2. Re-run the whole worktree judgement (branch tip read once more at its very end).
3. Remove the tree.
4. Scan the holders.
5. Delete the ref pinned to the judged sha.

Nothing between the removal and the deletion touches the network. The only refusals possible after the removal are the two re-checks: the holder re-scan (step 4) and the lease itself (step 5).

The capture is the `--worktree` form's gate too ([Removing a Worktree in SKILL.md](../SKILL.md#removing-a-worktree)). The live-writer probe is two scans: the processes standing in the tree, by lsof's cwd listing, and the processes naming the tree on their command line (the tree's path, or a path under it, under its physical spelling, the one git lists, or the one its registration holds), by `/proc/<pid>/cmdline` on Linux and `ps -ww -o args` on macOS. A control process of the run names every spelling on its own command line while the listing is taken, and the listing is trusted only once its row shows each as spelled.

A scan that cannot run is exit 3: lsof missing, partial, or answering nothing; a listed process whose command line cannot be read; a control row spelled otherwise; a row bearing the marks of macOS ps's byte fallback (a byte it could not decode respells the row) while the tree's path has a byte past ASCII; a host with neither instrument. `--no-writer-check` waives that one probe only. A process the host hides from the user altogether (a `/proc` mounted with `hidepid`) is outside both scans, and no scan can say so.

The run's own ancestors (the invoking shell) are exempt from that probe, on the assumption that a foreground invocation's parents are waiting on it: an ancestor standing in the tree is named as your own shell, and one naming the tree on its command line is the invocation itself. A run backgrounded from a shell that keeps working in the tree defeats the assumption, so invoke it in the foreground.

## A removed tree takes its HEAD and reflog with it

A worktree's HEAD and its reflog live in the tree's private git dir, which `git worktree remove` deletes. A commit reachable through that HEAD alone is left for garbage collection. So the `--worktree` form refuses a HEAD that no branch, tag, or remote-tracking ref reaches (`git for-each-ref --contains`), and names the refs that do.

The probe runs from the surviving tree, never from inside the one being removed. A per-worktree ref (`refs/worktree/*`), or a branch symbolic to one, resolves differently inside the tree and dies with it, so read from inside it would anchor nothing. A tree on a branch passes by that branch.

The private refs themselves (`refs/worktree/*`, `refs/rewritten/*`, `refs/bisect/*`, and a root ref of the tree's own such as a hand-made `SAVED_HEAD`) die with the tree too: one holding a commit no direct ref reaches, or holding no commit at all, refuses.

One holding an annotated tag is the exception: the tag object is the annotation, so it refuses unless a direct ref outside the tree points at that object itself, whatever it peels to. A symbolic ref keeps nothing, and anchoring the commit alone loses the annotation.

`ORIG_HEAD` is undo history like the reflog, written by most resets and by a checked-out `worktree add`, and is not protected; nor is a root ref outside git's own grammar (uppercase, `-` and `_`, ending in `_HEAD`), which `for-each-ref` cannot list in either backend.

No fetch sits between the capture and the removal, so the form judges once, immediately before removing. The writer probe is its first read. After HEAD, its anchors, and the private refs are re-read, every working-tree measurement runs again as the last reads, ending in a closing ref listing that must still show the pinned HEAD, the same private refs, and each anchor at the same object.

## Every read in the tree must answer for the tree

A stale registered path can hold a foreign clone, or a sibling tree moved onto it, and a per-worktree `core.worktree` can point every command at another directory. Each answers for itself, cleanly. So before anything is measured, the tree's git dir must be its own registration and its top level must be the tree, or the run is exit 3.

The operation markers that are refs (`MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, and a notes merge's `NOTES_MERGE_PARTIAL` and `NOTES_MERGE_REF`) are asked of git by exact name (`show-ref --exists`): git knows where its backend keeps each, an unreadable one is exit 3 rather than absent, and a branch of the same name is not it.

The ref format comes from `rev-parse --show-ref-format`, not from a config value a per-worktree file can claim. An empty anchor listing is checked against the table directory under reftable and the loose ref directories otherwise.

## The capture refuses every entry

The capture is a fresh `git status --porcelain -uall` read in the tree on every run: a stale report's count cannot tell new files from a removal's own deletions, and codes can. Every entry refuses, the keepalive marker included, and another actor's removal in progress shows as `D` entries.

The read is case-sensitive (`-c core.ignoreCase=false`: with `core.ignoreCase=true` on a case-sensitive filesystem, git folds an untracked `F` into a tracked `f`), and native too when git folds case, since a negated ignore pattern can match a differently cased name only case-folded. A file both readings miss, folded into a tracked name and ignored only case-sensitively, is asked of the native rules (`check-ignore --no-index`): one they keep is untracked.

The removal's own check runs case-sensitive and skips entries flagged `assume-unchanged` or `skip-worktree`, so the capture's measurements run twice: once for the verdict, and again as the last reads before the removal; a write between the two refuses. After the second, only that check stands.

Any option value, or the current directory when it supplies the default `--repo-root`, that holds U+FFFD is a usage error: the runtime puts that character where a byte could not be decoded, so it would match a sibling path or ref spelled with it.

Nothing is disposable, so an actor deletes its marker before the removal, and a tree the capture passes loses no tracked edit the index can show: a flagged entry is compared by its bytes, an unflagged one believed as status reports it, and its commits stay on their ref.

The ignored count comes from a second read, since plain status omits ignored files, and it keeps `-uall` beside `--ignored`, since `--ignored` alone does not override a `status.showUntrackedFiles=no` config. A registered worktree nested inside the tree refuses the removal: the directory goes with its parent, whatever the nested tree's own lock or status says.
