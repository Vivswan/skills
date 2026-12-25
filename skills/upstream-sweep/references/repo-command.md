# The repo Command

What the `repo` command reads from a repository, where each pin's latest comes from, and what each gap means for the judgment on [`SKILL.md`](../SKILL.md). `--help` lists every flag and exit code.

## The Readers

| File                              | Pin kind      | Pinned                                                                                                                          | Latest from                                                                                                                       |
| --------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `package.json` engines            | `engine`      | the range, `^1.104.0`                                                                                                           | the engine's repository releases (vscode, node, bun)                                                                              |
| `package.json` + `bun.lock`       | `dependency`  | the version bun.lock resolved                                                                                                   | `bun info <name> version`, run in the repository; a latest with any hyphen suffix is a pre-release, blind without `--pre-release` |
| `pyproject.toml`                  | `engine`      | `requires-python`                                                                                                               | `python/cpython` releases, else its newest versioned tag not a pre-release                                                        |
| `pyproject.toml` + `uv.lock`      | `dependency`  | each version uv.lock resolved, names per PEP 503                                                                                | PyPI's JSON API (`PYPI_URL` names a mirror); a pre-release latest is blind without `--pre-release`                                |
| `flake.lock`                      | `flake input` | the locked commit of each of the flake's own github inputs                                                                      | the head of the branch followed; an input of another kind, or pinned to a revision, is a blind line                               |
| Dockerfile, compose, `.container` | `image`       | the tag of a `ghcr.io/owner/repo` image, two path parts exactly; a stage or `scratch` is no image, a digest pin is a blind line | that repository's releases                                                                                                        |
| `hacs.json`                       | `platform`    | the Home Assistant floor                                                                                                        | `home-assistant/core` releases                                                                                                    |
| `manifest.json`                   | `platform`    | the Cockpit floor, `requires.cockpit`                                                                                           | `cockpit-project/cockpit` releases                                                                                                |
| `upstreams.yml`                   | `wrap`        | the version we run, declared                                                                                                    | that repository's releases                                                                                                        |

Where the latest comes from, and what refuses:

- **The latest release** is the highest version among the newest thirty releases not flagged as pre-releases, less any spelled as one, not the last one published, so a maintenance release cut later does not hide a newer line.
- **No stable release among them:** the newest versioned tag that is not a pre-release answers, by its spelling or by GitHub's release flag, from the first thirty tags.
- **With `--pre-release`:** the newest thirty releases count whatever their flag or spelling, and so does every versioned tag in the first thirty.
- **A release list, tag page, or branch head that could not be read:** a blind line with gh's words, and the pin reads `not compared`.
- **No comparable pin and no comment naming an upstream item:** a refusal, exit 3.
- **A manifest that does not parse:** exit 3 too, never an empty read.

## What Is Not Read

- **Images off GitHub's registry** (`node:20`, `docker.io/...`), or deeper than `ghcr.io/owner/repo`: no registry read; each is a blind line.
- **Transitive dependencies:** only what the manifest declares, and only the flake's own inputs, not their inputs.
- **Lockfiles with no manifest, or a manifest with no lockfile:** the dependencies are named as blind; the engines still read.
- **A dependency the lockfile does not resolve,** or resolves outside PyPI or npm (`workspace:`, `github:`, `file:` in bun.lock; an `editable`, `git`, `directory`, `path`, or other-index `registry` source in uv.lock): a blind line, nothing compares.
- **Workflow `uses:` pins:** Dependabot's `github-actions` ecosystem owns them.

## `upstreams.yml`

One map at the repository root, `owner/repo` to the version we run, for a platform the repository wraps that no manifest pins. Where a pin exists, the pin is the declaration and the file is absent. A key that is not `owner/repo`, or a value that is not a string, refuses the whole read.

```yaml
# what this repository wraps that no manifest pins: owner/repo, and the version we run
cockpit-project/cockpit: "341"
```

When a thread adopts a new release of a wrapped platform, it bumps this line in the same change: the repository is its own watermark.

## The Gap

| Gap       | Means                                                                                         | In the report                                                              |
| --------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `major`   | the first numeric segment differs                                                             | read the notes for breaks first                                            |
| `minor`   | the second differs                                                                            | read the notes for features and deprecations                               |
| `patch`   | a later segment differs, or a pre-release's final is out                                      | a dependency with it is left out and counted; a platform with it is listed |
| `same`    | pinned equals latest                                                                          | nothing                                                                    |
| `ahead`   | the pin is newer than the latest stable (a pre-release we run)                                | listed; `--pre-release` to compare against pre-releases                    |
| `newer`   | a flake input's branch head descends from the locked commit                                   | `nix flake update` is Dependabot-shaped; the notes are the commits between |
| `unknown` | no digits to order, pre-release markers of two kinds, a reset flake branch, or no latest read | a blind line says why                                                      |

A calendar version (`2025.1.0`) reads like any other: its year is the first segment.

- **The numbers decide first;** only equal numbers fall to the pre-release marker, so `4.0.1-beta2` is a patch behind `4.0.1` and ahead of `4.0.0`.
- **A marker** is one of `alpha`, `beta`, `rc`, `a`, `b`, `c`, `dev`, `pre`, `nightly`, `preview`, `canary`, `snapshot`, `next`; a flavor such as `-alpine` is none.
- **Two pre-releases on equal numbers** compare only when their markers are one word, by every number the markers carry: `rc.1` to `rc.2` is a patch, `alpha.2` against `beta.1` does not order.

A flake input reads `newer` only when GitHub's compare of the locked commit against the branch head reads `ahead`. A branch reset behind the locked commit is a blind line, never `newer`, and so is a compare that could not be read, with gh's words.

## The Comment Scan

Every text file of the repository, lockfiles and changelogs left out, for `owner/repo#12` or an issue or pull URL. The first two hundred items are checked; more is said as blind.

- **Each distinct item is checked once:** open, closed with its time and reason, or unreadable.
- **The reason** is an issue's own, or `merged` or `not merged` for a pull request, since only a merge retires a workaround.
- **A merged pull request or a completed issue** is a candidate to delete the code its comment justifies, by rank 2 on [`SKILL.md`](../SKILL.md).
- **A file or directory the system refuses to read** ends the run on `broken:`, exit 3, naming it with the system's words, never a zero. A `--root` that is not a directory is a usage block instead, exit 2.
