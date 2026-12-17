---
name: project-naming
description: Use when asked to name or rename a project, repository, tool, package, or paper, when about to offer the owner any name at all, even one, or when a name is rejected as hard to say, taken, or misleading.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Project Naming

> A name is chosen from a table, never from a list. Every candidate reaches the owner with its registry row, its meaning check, and its score against the names the owner already likes. The owner's taste is asked for first and never guessed.

```text
1 interview -> 2 brief -> 3 lanes (parallel) -> 4 machine check -> 5 meaning check
                   ^                                                      |
                   |                                                      v
              7 rejection round  <--  6 one table to the owner  <--  verdicts
                                              |
                                              v  (owner picks)
                      8 sleep on it -> re-verify same day -> 9 record and "not checked"
```

## When to Apply

- "name this project" / "is there a better name for this?" / "what should I call the package?"
- "do you have any names for it?" in a session deep in something else: a name offered to the owner, even one, goes through this skill first
- A name was rejected: hard to pronounce, already taken, or it points the reader the wrong way
- A paper, tool, or dataset needs a name before it is published

## Workflow

### 1. Interview

Ask before generating anything. The owner's answers are the brief. A lane without them converges on the generator's taste.

1. **Taste:**
   - Which two or three existing names do you like the SOUND of? (any product, any field)
   - Name three software companies whose names you find elegant.
2. **The last name and the next:**
   - What killed the last name, in your words?
   - What must this project be able to grow into?
3. **Shipping and claims:**
   - How does it ship? (an npm package, a binary, a Homebrew formula, a Docker image, a hosted site, a paper)
   - Where will the name be claimed? (PyPI, npm, crates, Homebrew, Docker Hub, Maven, Hugging Face, GitHub, Bluesky, which domains, arXiv)
   - From how many stars does a GitHub repository of that name count as taken? (default 1000: only a famous one)
   - Which neighbour kills a name: any product using it, one that shipped and is findable, or only one in your category or well known?
4. **Readers:**
   - Which languages do your users read?
   - Should the name read in one glance for neurodivergent readers (dyslexia, ADHD, autism, and readers who struggle with long or irregular words)? (default yes)
5. **What the name says:** Should the name say what the project does, hint at it, or stand on its own like Obsidian?

A name need not describe the project. The last question decides, and the exemplars usually show the answer: Obsidian and Orca are words unconnected to what they name. When the answer and the exemplars disagree, the brief says so and the answer stands.

The claims follow from how the project ships, so that question comes first. An owner who has not settled delivery (a CLI on npm, or only `npx`?) settles it before the claims are listed.

When npm or PyPI is a claim and the exemplars are familiar English, the trade-off is said before any lane runs: short common words are mostly gone there as bare names. The owner picks one of three:

- **A scoped package on npm:** `@handle/name`, free under a handle you own. The script checks bare names only, so npm leaves the claims and the scope is recorded.
- **A dead placeholder,** accepted knowingly.
- **A hunt in the longest region the brief allows** (7 to 8 letters, or 7 letters and two syllables at `one glance: yes`), where free familiar words still exist.

### 2. Brief

Turn the answers into one page every lane reads. The owner approves it before any name is generated. Its lines:

- **Taste:**
  - **exemplars:** the names the owner likes, scored 1 to 5 by closeness.
  - **vector:** per exemplar: letters, syllables, stress, open or closed vowels, Latinate or Germanic, hard letters.
  - **familiarity:** `familiar English | rare | foreign | coined`, read off the exemplars.
  - **register:** the companies the owner named, the list the company-list test scores against.
  - **connection:** `none | hint | descriptive`, from the interview (the exemplars usually show it).
- **Scope and claims:**
  - **grows into:** the scope in one line.
  - **claims:** `pypi npm docker hf github-repo>=1000 dns:com,ai`.
  - **neighbour:** `any | shipped | same category`, the bar a web-search collision must clear to be TAKEN.
- **Readers:**
  - **one glance:** `yes | no`, default yes.
  - **languages:** the languages the users read, from the interview.
- **Gates and scores:**
  - **hard gate:** the gates under Conditions, plus anything the owner added.
  - **soft scores:** exemplar closeness, company-list test, elegance, room to grow.

The hard gate is general. The owner's taste lives in the exemplars, so a different owner gets a different search from the same skill.

The vector decomposes each exemplar once, so every lane scores closeness against the same six facts instead of its own impression. An example, for an owner who likes `vercel` and `linear`:

- **vercel:** 6 letters, 2 syllables, stress on the first, closed vowels, Latinate, no hard letters.
- **linear:** 6 letters, 3 syllables, stress on the first, open vowels, Latinate, no hard letters.

The vector carries sound, not familiarity. Obsidian, orca, and linear are words every English reader knows, and a rare, foreign, or coined form can match their vector exactly, so `familiarity` is its own line and it steers which lanes run (step 3).

The run that surfaced the `register` line is on the [runs page](references/runs.md#step-2-brief).

### 3. Lanes

One lane per style, run in parallel (the `/orchestrator-mode` skill, where installed, owns the fan-out: the lanes as parallel subagents). Each lane brainstorms 50 to 100 names, drops what fails the gate by eye, and checks its best 20 with the script in step 4.

The batches of ten run one after another, never in parallel: the registries rate-limit per client. One lane of 191 words ran its batches at once and lost the Wiktionary reading for the first 140.

The lanes, by what each generates:

- **An everyday English word:**
  - **familiar nouns:** an everyday English noun, concrete or abstract.
  - **familiar adjectives:** an everyday English adjective.
- **A word or a metaphor:**
  - **real word:** one existing word, common or rare.
  - **metaphor:** an object or place that evokes the work.
  - **borrowed:** a word from a named language, with its plain meaning.
- **A word built from parts:**
  - **invented:** a coined word made the way brand names are: clipped, one letter changed, fused, a worn root.
  - **Latin or Romance:** forms from Latin, Italian, Spanish, Portuguese roots.
  - **two short words:** a compound of two real words.
- **any style:** judged by the company-list test alone, on a different model from the other lanes.

Every lane reads the brief's `connection`:

- **`none`:** a candidate that names, describes, or belongs to the trade of the work is dropped, in any language and however rare (`quire`, `folio`, `pagedrop` for a page tool). A word kept for its sound alone stays.
- **`hint`:** a candidate may evoke the work.
- **`descriptive`:** a candidate may say it.

The brief's `familiarity` orders the lanes:

- **`familiar English`:** the familiar nouns and familiar adjectives lanes run first. The invented, Latin or Romance, and borrowed lanes are dropped or run last.
- **`rare`, `foreign`, or `coined`:** the matching lanes lead.

For an npm claim, plain English words are dense. At `familiar English` the familiar lanes run anyway and target the longest region the brief allows first: 7 to 8 letters, or 7 letters and two syllables at `one glance: yes`. The short words are mostly gone.

Otherwise the real word lane favours rare words, and the invented and Latin or Romance lanes carry the shortlist.

Drop a lane the brief rules out. Add a lane when the owner's exemplars share a style the list lacks.

Where the harness has a pipeline or workflow tool, steps 3 to 6 are one run, not prose between agents.

Each lane returns rows in a fixed shape (name, say it, the four scores, soft flags, registries, neighbour with the bar it fails, meaning verdict, verdict) plus what it dropped.

Rows in a schema survive the trip. A lane report that travels as a message gets cut. A lane with no survivor reruns once with a tightened prompt.

At `one glance: yes`, the default, every lane also holds to the [seven reading rules](references/reading-rules.md#the-seven-reading-rules).

A lane's verdict is the hard gates alone: registries, neighbour, bad meaning. Soft flags ("au is said aw", "contains burn", "edges toward the place-name class") are columns, never a rank or a recommendation. Ranking belongs to the blind judge and the owner.

The merge dedupes against the brief's rejected list.

A lane does not stop at the registry gate. It reports its near-misses with their raw counts, and runs the neighbour and meaning search (step 5) on every word within reach of a plausible gate change, not only on its survivors. The gate decides at the table, not inside the lane.

The rejection round (step 7) sits between runs: rewrite the brief, rerun only the lanes it changed.

The two runs behind this step are on the [runs page](references/runs.md#step-3-lanes).

### 4. Machine check

```bash
# first: without it GitHub allows 10 searches a minute, shared by every lane
export GH_TOKEN="$(gh auth token)"
# a lane: the brief's claims except github-repo
bun "<skill-dir>/scripts/check-name.mts" --no-arxiv \
  --registries pypi,npm,docker,hf,github-user,dns-com,dns-ai <name> ...
# the lead, once, over the merged shortlist: arXiv and github-repo at the brief's bar
bun "<skill-dir>/scripts/check-name.mts" --registries github-repo,arxiv \
  --github-stars 1000 <name> ...
```

`bun "<skill-dir>/scripts/check-name.mts" --help` lists every flag and exit code.

The columns, the cells, the controls, each registry's limits, and the typosquat lists are on the [registries page](references/registries.md), and the `say` column on the [reading rules page](references/reading-rules.md#the-say-column).

### 5. Meaning check

The script's two dictionary columns are on the [registries page](references/registries.md#the-two-dictionary-columns).

Near-homophones and transliterations are judgment, done on every name a plausible gate change could bring back, survivors first. For each name:

- **Say it aloud** in every language the brief lists, then in Spanish, Portuguese, French, Italian, German, Hindi, Turkish, Arabic, Japanese, Mandarin, Russian, Korean: which word is it one sound away from?
- **Is it a drug, a perfume, a car, a company, an ML method?** One web search: `"<name>" AI OR company OR app`.
- **Verdict per name:** SERIOUS (the word named), MILD (the word named), NONE, each with its source.
- **Neighbour per name:** the collision named, and the bar it fails: `any | shipped | same category`.

The brief's `neighbour` bar decides which collision is TAKEN and which is MINOR:

- **`any`:** TAKEN is every AI company, product, or model using the name. Nothing is MINOR.
- **`shipped`:** TAKEN is a live product with users or funding. MINOR is a contact-form placeholder or a one-person repository.
- **`same category`:** TAKEN is a competitor, an agent or developer tool, or a name most people recognise. MINOR is an unrelated startup.

A word owned in search by a university or a town is a nuisance row, not a flag against the name.

The `same category` bar is offered because that is how a name is judged in practice: a funded consumer app in an unrelated field, a small fintech, or a maths library sharing the word stops no one, while a word with lighter neighbours still loses on sound.

The run behind the three bars is on the [runs page](references/runs.md#step-5-meaning-check).

Native speakers do this step at naming agencies. The report says it was done by a model and lists it under "not checked" in step 9.

A neighbour that competes with the project itself, not only with the name (a product in the same category the owner's survey missed), is reported to the owner as a survey finding, separate from the name's verdict. One run found a hosted service doing the project's own job this way.

### 6. One table to the owner

All lanes merge into one ranked table, and the lead runs the arXiv and `github-repo` columns here, over the merged shortlist, with step 4's command. A name never reaches the owner without its row. Its columns:

- **Name and sound:**
  - **name:** the name itself.
  - **say it:** stress and vowels.
- **The four scores:**
  - **exemplar 1-5:** the score.
  - **elegance 1-5:** the score.
  - **grow 1-5:** the score.
  - **register 1-5:** the score.
- **Registries and meaning:**
  - **registries:** free, or the taken cells named.
  - **meaning:** NONE, MILD: word, SERIOUS: word.
- **The judge's two lines:**
  - **judge:** one line: why it sits here.
  - **why that name:** the sentence the owner would say.
- **verdict:** CLEAR / MINOR: the one collision / TAKEN.

The verdicts:

- CLEAR: free on every claimed registry with no cell naming a collision, meaning NONE.
- MINOR: one collision the owner can accept knowingly, named in the cell.
- TAKEN: fails the hard gate. Shown only when the owner asked to see what was ruled out.

A blind judge sets the order. A fresh agent that saw no lane output gets the exemplars, their vector, the `register` list, and the merged shortlist alone, ranks the names, scores the company-list test, and writes two lines per row: why it sits where it sits, and the one sentence the owner could say when asked "why that name".

Its order is the table's order. The lanes' own scores stay as columns.

Two more checks run on each finalist before the table goes out: the [stranger and the look](references/reading-rules.md#two-more-checks-on-each-finalist).

### 7. Rejection round

"None of these" is information, not failure. Ask what put them off and which row came closest.

Rewrite the brief with the new exemplar and rerun the lanes that produced the near misses. Two or three rounds is the normal count.

Once a liked word is named, the next round's brief is built from that word's shape (letters, syllables, register), not from the original brief.

After a second rejected table the claims are re-opened before another lane runs, with the lanes' numbers in front of the owner: `<n> of <m> gate-passing names were taken on <registry>`. A claim can be the thing that is wrong, not the name. The owner drops or scopes the registry, or keeps it knowing the price.

The two runs behind this step are on the [runs page](references/runs.md#step-7-rejection-round).

### 8. Sleep on it, then re-verify

The owner picked. Before any check or claim, one more message asks them to say it aloud, spell it, and picture the README title and the install line with it. A no reopens the rejection round at no cost, and a yes goes on to re-verify.

The chosen name alone, same script, same day, run by the lead and not by the lane that proposed it. Registries change weekly. The row in the decision carries its date.

### 9. Record

- **chosen:** the name, the registries it was claimed at, and the date it was claimed.
- **why it won:** the exemplar it matched, the gate it passed.
- **not checked:** trademark offices, app stores, social handles, native-speaker review, anything the brief skipped.

What the script does not check is on the [registries page](references/registries.md#what-the-script-does-not-check).

## Conditions

A name fails the hard gate on any one of these:

- **How it reads:**
  - **said as spelled:** the `say` column flags it. Its flags are on the [reading rules page](references/reading-rules.md#the-say-column).
  - **one glance:** the brief says yes (the default) and the name breaks one of the [seven reading rules](references/reading-rules.md#the-seven-reading-rules).
  - **short:** more than 3 syllables, more than about 8 letters, or more than one token.
- **Collisions, exact and near:**
  - **free:** taken on any registry the brief claims, or an exact-name repository at or above the brief's star bar (`--github-stars`, default 1000).
  - **no neighbour:** a web-search collision at or above the brief's `neighbour` bar (any, shipped, or same category). One under it is MINOR.
  - **not a typosquat:** the `typosquat` column names a package on a registry the brief claims. A hit on an unclaimed registry is a MINOR note.
- **What it means:**
  - **no bad meaning:** a SERIOUS meaning finding in any language.
  - **no wrong signal:** the name points the reader at a feature, field, or kind of tool the project is not. At `connection: none` an unrelated word (Orca, Obsidian) is no signal and passes, and a trade word of the project's own field fails.

Meaning is either plain at a glance or absent:

- **Passes:** a name that means nothing, and an unrelated word at `connection: none`.
- **Fails:** a name that misleads about the project.
- **Rejected by default:** a name whose meaning the reader must decode (a pun, a reference, a chain of hops).

Soft scores, 1 to 5 each, shown in the table and never used to rescue a gate failure:

- **Exemplar closeness**, the main score: how much it sounds like the names the owner gave in step 1.
- **Elegance**: soft consonants, open vowels, reads cleanly in lowercase and in Title Case.
- **Company-list test**: would it sit unnoticed in the brief's `register` list? Scored by each lane and again by the blind judge.
- **Room to grow**: not tied to one feature the project may outgrow.

Rejected by default unless the brief says otherwise: acronyms, the letters x q k z, doubled letters, consonant clusters, the suffixes -lens -scope -lux -ly -ify, version numbers, overused references (jarvis, alfred, hal).
