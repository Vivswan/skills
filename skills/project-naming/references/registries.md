# The Registry Columns

Companion to `scripts/check-name.mts`, which the [skill page](../SKILL.md#4-machine-check) runs in step 4: what each column reads, how a cell is read, the two controls every batch runs, each registry's limits, the typosquat lists, the two dictionary columns, and what the script does not check.

## The columns and the cells

A repeated `--domain <tld>` replaces the default zones `com`, `ai`, `dev`, and `--registries` accepts a `dns-<tld>` column for those zones only: `--registries dns-org` without `--domain org` exits 2.

One row per name, one column per registry. The registries live in one table in `scripts/columns/registries/table.mts`, and `--list-registries` prints it. Every cell reads `free`, `free(<note>)`, `taken(<why>)`, or `unknown(<why>)`, except the `say` column's `note(<reading>)`.

The `say` column is on the [reading rules page](reading-rules.md#the-say-column).

The specimen is wrapped into four column groups, the name column repeated in each. It is also cut down: the `dns-dev` column of the default `--domain` list is left out, and one Urban Dictionary cell is elided to `...`:

```text
name    pypi  npm                 crates  homebrew                        docker
lumera  free  taken(npm package)  free    free                            taken(docker hub user)
tarnix  free  free                free    taken(homebrew formula tarnix)  free
numpi   free  free                free    free                            free

name    maven  hf    github-user           github-repo  bluesky                arxiv
lumera  free   free  taken(github handle)  free         taken(bluesky handle)  free
tarnix  free   free  free                  free         free                   free
numpi   free   free  free                  free         free                   free

name    dns-com                     dns-ai  wiktionary                    urban
lumera  taken(lumera.com resolves)  free    taken(word in Italian,Latin)  free
tarnix  free                        free    free                          taken(1 entry: ...)
numpi   free                        free    free                          free

name    typosquat                                                         say
lumera  free                                                              note(ok(3s))
tarnix  free                                                              note(flag(2s; hard x))
numpi   taken(1 edit from numpy on claimed pypi (top 5000 by downloads))  note(ok(2s))
```

`--registries` selects the availability columns. The gate columns `say`, `typosquat`, `wiktionary`, and `urban` run on every name whatever it names, so a selective run cannot skip them. The hard gate reads the first two, and step 5 reads the two meaning columns, on every name.

Lanes leave arXiv and `github-repo` to the lead: a lane runs with `--no-arxiv` and leaves `github-repo` out of `--registries`. The lead runs both columns once, over the merged shortlist, in step 6.

`--json` prints the rows and the control failures as one object for a lane report.

## The two controls

Two controls run with every batch. The control rows are the `/verify-with-controls` skill's rule 2 (a positive control before trusting a zero) and rule 6 (a checker seen failing):

- **A taken control per registry column:** a name known to be taken there (the zone's own delegation for DNS, spelled `@`, or a word with a flagged sense for Wiktionary).
  - **The `github-repo` control holds on more than a taken cell.** It is a famous repository, so it also holds at `free(repo with <n> stars)` when the brief's bar is above its stars: a free cell reporting its star count proves the column saw it.
  - **The `typosquat` control needs all three lists.** It is one edit from a package on all three ranking lists, so it holds only when its cell names a hit on PyPI, npm, and crates.io.
- **One free control:** a random string that must be free everywhere.

A column that answers either wrongly ends the run on a broken block on stderr, exit 1; a clean batch ends on `ok: every control answered as expected`:

```text
broken: 1 control answered wrongly
  <column>: the <taken or free> control <control> read <cell>, not <what it had to read>
next: drop those columns and read the others
```

Each indented line names a failed control. Do not read its column.

## Reading a cell

- **A 429 is waited out and asked again three times.**
  - The wait doubles from two seconds and never drops under the registry's own gap.
  - A column still rate-limited after that reads `unknown` with its own rate-limit message, and the row is rerun later.
- **`unknown` is not `free`.**
  - A rate-limited arXiv or a 5xx stays `unknown` in the table.
  - Rerun later, or drop the column with `--no-arxiv`.

## Per registry

- **arXiv** allows one request every three seconds, and the script spaces its own that far.
- **Maven Central's search** holds some requests for half a minute and more.
  - So the script runs its lookups one at a time, gives each five seconds, and asks again when one is held.
  - An `unknown(maven TimeoutError ...)` cell is three holds in a row. Rerun later.
- **Docker Hub** ids are 4 to 30 lowercase letters and digits. A name outside that reads `unknown` there because Docker would refuse it, not because it is free.
- **GitHub:**
  - **An exact-name repository** counts as taken from the brief's `--github-stars` bar (default 1000: only a famous repository).
  - **Under the bar,** a repository with 20 or more stars reads `free(repo with 240 stars)`, a MINOR note in the table: a search nuisance at `<owner>/<name>`, not a conflict. Under 20 it is not even a note.
  - **GitHub search** allows 30 searches a minute per token, 10 with none, shared by every lane (pass `GH_TOKEN` or be logged into `gh`).
  - **The script spaces its GitHub searches** two seconds apart with a token and six without, so a 20-name batch takes about a minute on the `github-repo` column, three with no token.
  - A rate-limited reply is `unknown(github search rate-limited, retry later)`.
- **Homebrew:**
  - **Per-name pages** answer an entry's own name only (`python` is an alias of `python@3.15` and has no page), so the script reads the formula and cask indexes whole, kept a day in the same cache as the typosquat lists.
  - **The Homebrew cell** names the formula or cask, and `via alias`, `via old name`, or `via old token` when the name is one of those.
- **crates.io** asks automated clients for one request a second.
  - Within a process the script spaces its crate lookups and the ranking's twenty pages that far: a 20-name batch is about twenty seconds on the `crates` column, per process.
  - **The crates ranking is fetched once a day across processes.** The first process to reach a page holds a lock file beside the cache entry while it fetches, and the others wait on it and read what it wrote, so six lanes on a cold cache are one fetch of the ranking, about twenty seconds.

## The typosquat column

The `typosquat` column is one edit from a popular package: a character added, dropped, changed, or two adjacent characters swapped. The cell names the package, the registry as `claimed` or `unclaimed`, and the list it came from. `--registries` names the claimed registries, and without it every registry is claimed.

The lists, kept a day under the OS temp dir in `check-name-cache`:

| Registry  | List                  | Read from                         |
| --------- | --------------------- | --------------------------------- |
| PyPI      | top 5000 by downloads | the public top-pypi-packages JSON |
| npm       | top 5000 by downloads | the npm-high-impact dataset       |
| crates.io | top 2000 by downloads | its crate list, 100 a page        |

npm publishes no ranking and its search is not fuzzy. crates.io publishes no ranking file, and its search returns what matches the name, not the popular crate one edit away.

A list that could not be read is named in the same cell beside any hit, and is the cell when nothing hit (one cell, wrapped here):

```text
taken(1 edit from lumeras on unclaimed pypi (...);
  claimed crates lookup failed (crates ranking page 1 HTTP 503))
```

A hit list with a failed source is not complete: rerun before reading it as the only collision.

A list shorter than its source publishes is a cut list, not a shorter ranking, since the names past the cut were never compared. A crates page under its 100 entries, or a PyPI or npm list under the 5000 the column reads, fails that source the same way (one cell, wrapped here):

```text
claimed crates lookup failed
  (crates ranking page 7 reply malformed: page has 40 entries, expected 100)
```

## The two dictionary columns

The script's two dictionary columns cover the exact spelling:

- **Wiktionary** reads every sense in every language from the page's wikitext and flags a register label (vulgar, offensive, slur, derogatory) on any of them.
- **Urban Dictionary** reads exact entries only.

## What the script does not check

Trademark registers, app stores, social handles other than Bluesky, and registered-but-unresolved domains. The decision record names them under "not checked" every time, so the owner knows what a later claim may still hit.

Go modules: a module path is a URL (`github.com/<owner>/<name>`), so a bare name is not claimable there, and pkg.go.dev serves its search as HTML only. The GitHub columns cover the repository the path would point at.
