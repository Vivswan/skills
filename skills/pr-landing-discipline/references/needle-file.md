# needle-file

Companion to [The PII grep before READY](../SKILL.md#the-pii-grep-before-ready) in `SKILL.md`, which keeps the commands and what a hit on each kind is. This page owns the needle file: where it comes from, what an entry is, how each kind is matched, and the extras file. `--help` keeps the flags and the exit codes.

## Derived, never typed

`scripts/needle-file.mts` writes the file from the machine's own sources, at session start and again on demand, so a user who installs the skill gets their own list with no editing, and no identifier is ever typed into a file. Each source, with the kind its values take:

| Source                                                                                                                         | Read from                                                                               | Kind            |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | --------------- |
| git's identity, across the system, global, included, and repository configs, and the author and committer the environment sets | `git config --get-all user.name` and `user.email`, `GIT_AUTHOR_*` and `GIT_COMMITTER_*` | `name`, `email` |
| the home directory, unless it is the filesystem root                                                                           | `$HOME`                                                                                 | `path`          |
| the host name, and the first label of a dotted one, as a prompt shows it                                                       | `uname -n`                                                                              | `host`          |
| the GitHub login, when gh is authenticated                                                                                     | `gh api user --jq .login`                                                               | `handle`        |
| the Hugging Face login, when its CLI is logged in                                                                              | `hf auth whoami`, else `huggingface-cli whoami`                                         | `handle`        |
| the phrases a real-data fixture or an attribution trailer carries                                                              | the skill itself: `measured from`, `real logs`, `Co-Authored-By:`, `Generated with`     | `provenance`    |
| what the machine cannot know                                                                                                   | `--extras <file>`, below                                                                | any kind        |

The command prints one line per source with its counts by kind, never a value, then the count and the file's sha256. The path is not echoed, since it may sit under the home path the file holds:

```text
git          1 name, 2 emails
machine      1 path, 1 host
github       1 handle
huggingface  none, hf is not logged in
skill        4 phrases
extras       none, no --extras given
ok: 10 needles written
  sha256 <64 hex digits>
```

- **The path:** `--out <file>`, or `NEEDLE_FILE` when the flag is not given. The command refuses a path inside any git repository (the one it runs in or another, a home directory under version control included), a symbolic link, and the extras file, then makes the directory and writes the file whole by a rename, readable by its owner alone.
- **The same bytes on every run:** the entries are sorted by kind then value, so a rebuild prints the same sha256 until a source moves, and a new login or an extras line is one run away.
- **An absence is none, a failed read is a stop:** gh with nobody logged in, or the Hugging Face CLI saying so, is `none` on the step line; gh or the CLI failing any other way, git refusing the repository, or a source printing bytes that are not UTF-8, ends the run with nothing written and the previous file in place, so a rebuild never drops a handle it could not read. Read the exit before the next grep, which would otherwise read the previous needles.
- **A name stays whole, and the login name stays out:** `user.name` is one `name` entry, never split into first and last, and `id -un` is no source, since a surname or a shared machine's login (`ubuntu`, `runner`) that is an ordinary word would hit prose. The home path carries the login.

## One entry per line

One JSON object per line, three fields and no other, the lines sorted by kind then value:

```jsonl
{"id":"3c1e14fb489b","kind":"handle","value":"octocat"}
```

- **`id`:** the first 12 hex digits of the sha256 over the kind, a newline, and the value. The same kind and value give the same id on every machine, so a hit is named by kind and id, never by its line in whichever copy a reporter holds.
- **`kind`:** one of `name`, `email`, `handle`, `path`, `host`, `provenance`, `figure`.
- **`value`:** the string to find, one line, never empty.

A line that is not such an entry, that repeats one, or whose id is not its kind and value's is a usage error naming the line. An extras line carries no id at all (below), and a plain line of text is not an entry.

## Matched by kind

| Kind                                      | Matched as                      | Read in                                                         |
| ----------------------------------------- | ------------------------------- | --------------------------------------------------------------- |
| `name`, `email`, `handle`, `path`, `host` | a whole token, case-insensitive | every source                                                    |
| `provenance`                              | a substring, case-insensitive   | diffs, fixtures, the index, commit messages, the staged message |
| `figure`                                  | a substring, case-insensitive   | every source                                                    |

- **A whole token:** no Latin letter or digit touches a Latin letter or digit at the value's edge. `octocat` is met in `user-octocat`, `/home/octocat/`, and `octocat@example.com`, in CJK prose, and after an ANSI colour code, and not in `octocatalog` or `octocat2`. A CJK edge has no boundary to hold it to.
- **Content only for a phrase:** the title, body, reviews, and comments are where the rule quotes its own words, so a phrase there is no hit. A phrase in an added line, a fixture, or a commit message is the finding itself.
- **A holder declares the kinds it reads:** `pii-grep.mts` reads every kind unless `--kinds` narrows it, and a data build's gate or a scrub reading the same file takes the identifier kinds alone, so reusing the path cannot change the job.

## The extras file

`--extras <file>` names the entries the machine cannot know: a participant's handle, another machine's host, an old fixture's figure. One JSON object per line with `kind` and `value` alone, the id computed on the read. It lives outside the repository and is read again on every rebuild.

```jsonl
{"kind":"handle","value":"work-bot"}
{"kind":"host","value":"build.example.com"}
```
