# needle-file

Companion to [The PII grep before READY](../SKILL.md#the-pii-grep-before-ready) in `SKILL.md`, which keeps the commands and what a hit on each kind is. This page owns the needle file: where it comes from, what an entry is, how each kind is matched, and the extras file. `--help` keeps the flags and the exit codes.

## Derived, never typed

`scripts/needle-file.mts` writes the file from the machine's own sources, at session start and again on demand, so a user who installs the skill gets their own list with no editing, and no identifier is ever typed into a file. Each step, named as the command prints it, with the kind its values take:

| Step          | Kind            | Read from                                                        |
| ------------- | --------------- | ---------------------------------------------------------------- |
| `git`         | `name`, `email` | `git config --get-all`, the identity keys and the environment    |
| `machine`     | `path`          | `$HOME`, a trailing slash dropped, unless it is `/`              |
| `machine`     | `host`          | `uname -n` when dotted, and its first label or plain name, below |
| `github`      | `handle`        | `gh api user --jq .login`                                        |
| `huggingface` | `handle`        | `hf auth whoami`, else `huggingface-cli whoami`                  |
| `skill`       | `provenance`    | the four phrases below                                           |
| `extras`      | any kind        | `--extras <file>`, below                                         |

The `git` step reads every config git reads, system, global, included, and repository, for the `user`, `author`, and `committer` names and emails, and the identities the environment sets, `GIT_AUTHOR_*`, `GIT_COMMITTER_*`, and `EMAIL`. The `skill` step's phrases are the ones a real-data fixture or an attribution trailer carries: `measured from`, `real logs`, `Co-Authored-By:`, `Generated with`.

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
- **A host label of letters alone is no needle:** the first label of a dotted host, or the whole of a plain one, is a `host` entry when a character that is no letter, a digit, a hyphen, an underscore, makes it a machine's name (`coder-alice-gpu`, `dev_box`), and none when it is letters alone, in any script and spelling (`main`, `dev`, `runner`): such a label is an ordinary word as often as not, met in prose, code, and other machines' prompts alike, and names nobody. A dotted host is an entry whole besides. A host of letters alone that names your machine and nothing else (`orion`) goes bare through `--extras`, which the file takes as typed, so `ssh orion` and `alice@orion:~$` are met.
- **A name stays whole, and the login name stays out:** `user.name` is one `name` entry, never split into first and last, and `id -un` is no source, since a surname or a shared machine's login (`ubuntu`, `runner`) that is an ordinary word would hit prose. The home path carries the login.

## One entry per line

One JSON object per line, three fields and no other, the lines sorted by kind then value:

```jsonl
{"id":"3c1e14fb489b1a0aca907abdb76d603dee2d83c483cea26ff54368caf5fb4cc5","kind":"handle","value":"octocat"}
```

- **`id`:** the whole sha256 over the kind, a newline, and the value, 64 hex digits, never a prefix of it. The same kind and value give the same id on every machine, so a hit is named by kind and id, never by its line in whichever copy a reporter holds.
- **`kind`:** one of `name`, `email`, `handle`, `path`, `host`, `provenance`, `figure`.
- **`value`:** the string to find, one line, never empty.

A line that is not such an entry, or that repeats one, is a usage error naming the line; one whose id is not the sha256 of its kind and value, a 12-hex prefix included, is one naming the line and the kind. An extras line carries no id at all (below), and a plain line of text is not an entry.

## Matched by kind

An identifier is any of `name`, `email`, `handle`, `path`, and `host`:

| Kind          | Matched as                      | Read in                                |
| ------------- | ------------------------------- | -------------------------------------- |
| an identifier | a whole token, case-insensitive | every source                           |
| `provenance`  | a whole token, case-insensitive | added lines, fixtures, commit messages |
| `figure`      | a substring, case-insensitive   | every source                           |

- **A whole token:** no Latin letter or digit touches a Latin letter or digit at the value's edge; a combining mark belongs to the letter before it, the m ending an ANSI colour code behind its ESC is no letter, and a CJK edge has no boundary to hold it to. The value and the text are both read in NFC, so a composed and a decomposed `Zoë` are one needle.
  - **A package scope:** a handle met as `@<handle>/<package>` where an npm scope opens, at a token's start (a line's start, a diff's `+` there included, whitespace, a quote or a backtick, an opening parenthesis or square bracket, `=`, `:`, `,`, each with an ANSI colour code or a `/` right after it or not) or after a lock file's `node_modules/`, or met after a URL path's slash in a registry's tarball path `@<handle>/<package>/-/<file>`, is a product's coordinate, like a repository's `owner/repo`, and no hit, in a dependency, an import, a lock line, a registry URL, or an install command alike; a bare `@<handle>`, the handle in prose, a path, a host, or an email, `x@<handle>/...` or `user+@<handle>/...` inside a token, a profile URL's `host/@<handle>/<page>`, and `user@<handle>/...` whatever path follows, stay hits.
  - **The repository's own coordinate:** a handle met as the `<owner>/<repo>` (`.git` or not) of the repository the run reads, as the whole token after a token's start (`<` too), or as a URL's path after a host such as `github.com/` or `repos/` or a repository URL, is the repository's own coordinate, like the package scope, and no hit, in an install command, a clone URL, a lock, or a link to its own pull requests alike; the handle bare or as `@<owner>`, in prose, a path, or an email, another repository `<owner>/<other>`, a longer name `<owner>/<repo>-fork`, and a path `/home/<owner>/<repo>` or `<owner>/<repo>/notes.txt`, stay hits. The repository is the pull request's base for `--pr` and the checkout's remote or `--repo` for the rest; a run that knows none exempts none.
  - **Decoded too:** a text holding percent-encoding or source escapes (`\n`, `\uXXXX`, `\xXX`, `\033`, `\e`) is read as decoded beside as written, so a separator, a CJK letter, or a needle spelled that way is read as the character it spells, and an encoded Latin letter is glue as a plain one is; each reading counts on its own, so a needle met as written is a hit whatever its decoded neighbour.
  - **Met:** `Generated with` in `Generated with ExampleBot`; `Co-Authored-By:` in `Co-Authored-By:ExampleBot`, its colon being no letter; `octocat` in `user-octocat`, `/home/octocat/`, `octocat@example.com`, `login:\noctocat`, `q=author%3Aoctocat`, `q=%E2%80%94octocat`, `x%E9%20octocat`, `"\u4e2doctocat"`, and `"\u003coctocat\u003e"`, in CJK prose, marked or not, and after an ANSI colour code however its ESC is spelled.
  - **Not met:** `Generated with` in `regenerated with` or `Generated without`; `real logs` in `unreal logs`; `octocat` in `octocatalog`, `octocat2`, `%41octocat`, `%C3%A9octocat`, `\u0041octocat`, a Markdown label's `[moctocat]`, `C:\\noctocat` (an escaped backslash, then n), or under a mark; `Zoë` in `Zoëlle`.
- **Content only for a phrase:** the title, body, reviews, and comments are where the rule quotes its own words, so a phrase there is no hit. A phrase in an added line, a fixture, or a commit message is the finding itself, unless what quotes it there is the rule, a page, or a test of the rule (the skill page's fifth dismissal).
- **A holder declares the kinds it reads:** `pii-grep.mts` reads every kind unless `--kinds` narrows it, and a data build's gate or a scrub reading the same file takes the identifier kinds alone, so reusing the path cannot change the job.

## The extras file

`--extras <file>` names the entries the machine cannot know: a participant's handle, another machine's host, an old fixture's figure. One JSON object per line with `kind` and `value` alone, the id computed on the read. It lives outside the repository and is read only when the rebuild names it, so the rebuild command carries the same `--extras` every time: a rebuild without it drops what only the extras supplied, a machine's own letters-only host included.

```jsonl
{"kind":"handle","value":"work-bot"}
{"kind":"host","value":"build.example.com"}
```
