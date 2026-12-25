# pii-grep

Companion to [The PII grep before READY](../SKILL.md#the-pii-grep-before-ready) in `SKILL.md`, which keeps the command and what the needle file carries. This page owns what each form reads, how a hit counts its line, what the closing block says, and every stop. `--help` keeps the flags and the exit codes.

## What each form reads

- **`--pr <n>`:** a pull request, read through gh from the repository's API: the title, the body, every commit's message and its own added lines, every review, review comment, issue comment, and commit comment.
  - Never the net diff: a commit's own lines, and a merge's against its first parent.
  - `--repo` defaults to what gh resolves: `GH_REPO` when set, else the working tree's remote.
- **`--range <base>...<head>`:** the local commits of `<base>..<head>`, those since their merge base: every commit's message and its own added lines.
- **`--staged`:** the index, the added lines of `git diff --cached`; `--message <file>` adds the proposed commit message, read whole.
- **`--needles <file>`:** one fixed string per line, blank lines skipped; every needle is matched case-insensitively over every line read.
- **`--fixture <path>`:** a replaced real-data fixture, one flag per replaced fixture, as a path from the repository root.
  - The old file's ratios of three or more decimals and integers of four or more digits join the needles; the new file is read whole.
  - Old and new are the merge base and the head under `--pr` and `--range`, HEAD and the index under `--staged`.
  - A path that is not a regular file at either end, a directory, a symlink, a submodule, is a stop.

## How a hit counts its line

A hit prints as `<where>:<line>: <text>`.

- **`<where>`** is `title`, `body`, `commit <sha>`, `diff <sha>`, `review <id>`, `comment <id>`, `fixture <path>`, `index`, or `message`.
- **`<line>`** counts that source's text as read. A diff hit counts the patch's lines; a rename's or copy's destination and a new file's name count among them, git's path quoting undone.
- **A file the diff marks binary whose new content is text** is read whole and counts its own lines, its path before them as `diff <sha>:<path>:<line>`.
- **Every file and text is also read whole as UTF-16,** either byte order. Each needle met there is a hit at line 0 naming the whole, the needle, and the byte order, a binary file not read as text included.
- **A control character** in a hit's text, a path, or a diagnostic, the tab aside, prints as git's escape, `\033` for ESC, so no published line steers the terminal.

## The closing block

The run ends on `ok: no hits` or `refused: <n> hits`, `1 hit` at one, with what was read under it, one fact per line:

```text
refused: 2 hits
  18 lines from 8 sources: 1 title, 1 body, 2 commits, 2 diffs, 2 fixtures
  6 needles, 3 from 2 old fixtures
  no figure in tests/fixtures/plain.json
  binary file not read: 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567:assets/logo.png
next: each hit is a finding unless one of the page's two readings dismisses it
```

- **`no figure in <path>`** names an old fixture that added no needle: the replacement is read by eye against it.
- **`binary file not read: <sha>:<path>`** names a file git's rule on its first 8000 bytes calls binary, so its lines were not read as text, at the commit that published it, the path alone in the index: it is read by eye at that revision.

## Stops

A usage error, exit 2, ends on the fact, the three forms, and `next: rerun with --help`: a flag, a needle or message file that does not exist, a needle file with no needle, or a needle whose escaped form passes 65,536 characters, the pattern cap.

A failed read, exit 3, ends on `broken:`, its reason under it where there is one, and the run says nothing about the change. The stops, and after them any error nothing below names:

- **A read through gh or git:**
  - a call that could not run, failed, was killed, or whose output was cut, or is not UTF-8 where the script reads it as text.
  - a reply that is not JSON or lacks a field the API requires.
  - a listing that disagrees with the count the PR object carries, commits, issue comments, review comments, or repeats a commit; the API lists 250 commits at most.
  - a path gh may respell in a JSON reply: a control character or its JSON escape in a name, an entry that reads like such a respelling, or two entries alike once respelled. Read the change locally with `--range`.
- **Content and inputs:**
  - a file whose new content is text in an encoding that is not UTF-8: UTF-16 with a byte order mark, Latin-1 on an added line.
  - a fixture missing, in conflict, not a regular file at either end, or not UTF-8 text.
  - a needle or message file that exists but is not UTF-8 text or cannot be read.
- **The repository:**
  - the index with an unmerged path.
  - a shallow repository, a range whose history is not whole, or an endpoint that is an ambiguous name.
