# The upstream Command

What the `upstream` command reads per item, and what each reading means for the judgment on [`SKILL.md`](../SKILL.md). The script takes every reading; this page says what the agent does with each.

## The Search

Our pull requests and issues closed in the window, in repositories the account does not own: `gh search`, author `@me`, state closed, closed at or after the window's start, minus the account's own repositories. Each row carries the repository, the number, the title, the URL, and the close time.

- **`--until <iso>` bounds the window:** the search reads `closed:<since>..<until>`, both ends included as GitHub reads a range. The `window:` line says the search stopped there, and the mark line names `--until`'s time rather than the run's start.
- **A search that returns its cap of a thousand rows is cut,** as a blind line. The search sorts by best match, so which rows the cap left out is unknown, and a watermark moved past them would never read them.
- **A cut run's closing block names the window's two halves** instead of a mark, split at its midpoint, each a command with `--since`, `--until`, and the run's `--trace` and `--pre-release`. A half is read whole and marked at its `--until`, or cut and split again.
- **`--until` carries a time of day,** since GitHub reads a day alone as the whole day, which names no instant to split the window at. A day alone is a usage block, exit 2.
- **`--until` falls after the window's start and not in the future,** since a mark at a time the run has not reached would skip what closes before it. A value at or before the start, or in the future, is a usage block, exit 2.

## The Waiting List

An item whose fix has not shipped when the owner accepts the report is marked waiting: `mark <iso> --waiting owner/repo#N --waiting owner/repo#M`, the time the run's mark line named and every key in the one command, since `mark` writes the whole list and a second `mark` replaces it.

- **The next run reads each one again** whatever its window, says it is carried from the watermark when the window did not bring it back, and the owner marks again with the ones still waiting.
- **One that is open again** is a blind line, not an item; one that could not be read is a blind line that says it was not judged, so its key stays in `--waiting`.
- **Keys match the window without regard to case,** and a key given twice is kept once.
- **A run whose search hit its cap is not marked,** waiting list included: its lines name the window's two halves, and its document says `cut` beside the `start` and `until` no mark takes. The halves run in order, and a later half is run or marked only after every earlier half, and every split inside it, was accepted and marked at its own `--until`, with their waiting items carried too, since `mark` writes the whole list.
- **The watermark is per state directory,** not per account: it lives at `$XDG_STATE_HOME/upstream-sweep/watermark.json`, else under `~/.local/state`, so a second account runs with its own `XDG_STATE_HOME`. `mark` prints the path, and `--help` lists every flag and exit code.

## Why It Closed

| Reading       | Read from                                          | Means                                                                                                                                                                                              |
| ------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `merged`      | the pull request's merge commit and base branch    | our change is in the base; where it ships is the next reading; a merge GitHub names no commit for is said so, and its shipping is blind                                                            |
| `closed`      | the timeline's `closed` event and cross-references | a pull request not merged, or an issue closed with no reason; `by` names who closed it, the `cited by` lines name the pull requests and issues that cite it, one of which may have superseded ours |
| `completed`   | the issue's closing pull requests                  | fixed by the pull requests named, one per line with its own state: merged into its base, merged with no merge commit named, not merged, or could not be read, never shown as unmerged              |
| `not planned` | the issue's state reason and cross-references      | upstream declined; a workaround we keep is permanent, and its comment should stop calling it temporary                                                                                             |
| `duplicate`   | the issue's state reason and cross-references      | the `cited by` lines name the original; follow that one; a timeline that failed leaves the citations unread, said under the item                                                                   |
| `reopened`    | a view whose state is open again                   | the item is back in play; nothing retires, and the next window reads it when it closes again                                                                                                       |
| `unreadable`  | a view or timeline that failed                     | the item says why it closed is unread, and a blind line says it was not judged: keep its key in `--waiting`, so the next run reads it again                                                        |

A close `by me` is our own. A pull request we closed ourselves is read like `not planned`: nothing upstream retires.

## Where It Ships

For a merge (ours, or the first merged closing pull request of our issue, in whichever repository that pull request lives), the releases published after it:

- **The stable releases first,** read on their own list, so a run of nightlies cannot hide the one that holds the fix.
- **Then the pre-releases,** read only when no stable release answers.
- **A tag that spells a pre-release** is one, whatever GitHub's flag says.

| Reading                                    | How the script read it                                                           | Means                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `released`, which contains it              | GitHub's compare of the merge commit against the tag read `ahead` or `identical` | the fix is in that release                                                                           |
| `released`, whose notes name it            | the compare read `diverged` and the release notes name the pull request          | a backport by cherry-pick, usually; read the linked notes, since a revert names the pull request too |
| `pre-release only`, as a pre-release alone | only a pre-release holds it, its compare containing it or its notes naming it    | carry it, unless the owner asks for `--pre-release`; notes alone can name a revert, so read them     |
| `unreleased`                               | releases after the merge, none containing it, none naming it                     | the fix is on the base branch only; carry it                                                         |
| `no releases`                              | the repository publishes none                                                    | the fix ships from the base branch, or from tags cut without releases; what we run is a commit       |
| `blind`                                    | the release list, a compare, or the notes failed, or the cap cut the read        | the report names it; a compare that failed on another release is a blind line beside the answer      |

"Contains it" is read for that tag alone: a later release cut from another branch may not contain it. A list, compare, or notes read that failed is named with gh's words, and the compares and notes reads gh refused with the same words are named together.

The compare is read for the first ten releases after the merge, stable ones first. The cap is a blind reading only when it stops a verdict: a pre-release that holds the merge within the first ten still answers. More than ten stable releases with none containing it is blind, since a fix that old shipped long ago or never will.

## Where We Name It

- **Code search** over the account's own repositories for `owner/repo#12`, up to twenty files per item; a page at twenty is a blind line, since more may name it. Code search allows ten requests a minute; once it throttles, the remaining items are not searched and the report says from which item.
- **Local trace** over each `--trace` directory, for `owner/repo#12`, the issue or pull URL, and `issue 12` beside the repository's name on one line. Lockfiles and changelogs are not read, nor is anything under `.git`, `node_modules`, `.build`, `.worktrees`, `dist`, `target`, or `.venv`.
- **A symlink is followed only into the tree,** never into a skipped directory or file, and each file is read once. A file over a megabyte, or a line over two thousand characters, is generated text and is not read. With no `--trace`, a run with items says so once under its control line, and no item carries a local count, never a zero.
- **A file or directory the system refuses to read** ends the run on `broken:`, exit 3, naming it with the system's words, since a tree that cannot be read is not a zero. A `--trace` path that is not a directory is a usage block instead, exit 2.
- **What a trace means:** the line is the workaround, the doc line, or the pin that the item's reading now retires or holds. The action names the file and line.

## The Forks

Every live fork of the account, branch by branch, against the upstream branch of the same name where one exists, else against the upstream's default branch. A fork made with every branch carries the upstream's own branches, which read 0 ahead of their namesakes and are prunable. A fork list that could not be read is `unread`, never an empty list, and a fork whose record or branch list could not be read fails its control with gh's words.

- **At 0 ahead:** the branch holds nothing the upstream lacks. Delete it. The fork's own default branch stays whatever its reading, and the repository is never deleted. The fork's `at 0 ahead` line names the first twenty; `--json` names them all.
- **Ahead:** work of ours, or a copied upstream branch whose namesake moved on. The item it carried says which. Nothing is deleted; the report names the branch for the owner.
- **Unread:** the compare failed (no common history, a deleted upstream branch); the fork's lines name the first five with gh's own words and count the rest, and a blind line counts them.
- **A `#`, `?`, `{`, or `}` in a branch name** goes to GitHub encoded, so the compare reads that branch, not the one before the character and not one gh filled in.
- **First 100:** a fork with more branches than one read lists; the report says so, and a second sweep reads the rest once the first hundred are pruned.

The control runs per upstream before any branch: its last two default-branch commits must compare as ahead through the same endpoint. A failed control makes every branch of that fork unread.
