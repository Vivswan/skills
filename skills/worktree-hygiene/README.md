# Worktree Hygiene

`/worktree-hygiene` fires when a session creates, removes, hands over, or shares git worktrees. A worktree is shared mutable state, and every rule guards against a destructive failure seen in production:

- **Removal safety**: `scripts/retire-branch.mts --worktree` removes a worktree as one gated program and deletes no branch, per [Removing a Worktree](SKILL.md#removing-a-worktree). It rehearses by default and destroys only with `--execute`.
- **Branch retirement**: the same script's `--branch` form proves a branch landed, on its own or through a landed descendant with `--landed-via`, or under `--pushed` held by the same-named branch on the remote `git push` would use, removes its worktree by the same gates, and deletes the local ref pinned to the verified sha. Why `git branch -d` verdicts are noise: [Retiring a Branch](SKILL.md#retiring-a-branch) and [Deleting the branch too](SKILL.md#deleting-the-branch-too).
- **Handover**: ownership transfers explicitly, per [Handing Over a Worktree](SKILL.md#handing-over-a-worktree). Stop the predecessor first, check for a live writer before editing, never message a stopped actor whose directory is gone.
- **File ownership**: one owner per file across all rounds when several actors share a tree
- **One branch, one worktree**: git refuses a checkout a sibling tree holds. Release before taking it elsewhere.
- **Shared `.git`**: config writes, identity, branches and tags, and hooks hit every sibling worktree at once, letting concurrent actors sabotage each other silently

It pairs with [`/orchestrator-mode`](../orchestrator-mode/), which applies these rules across a whole fleet of builder worktrees.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill worktree-hygiene
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/worktree-hygiene -g
```

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
