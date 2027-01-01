---
name: never-twice
description: Use when you just corrected an agent or fixed the same failure class twice, or when a change removes a rule, guard, or check.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Never Twice

> Categorically eliminate the problem so the failure class cannot recur, through better architecture or a better choice of data structures. That beats fixing its instances one at a time.

Every failure that passes the floor below, most corrections of an agent among them, gets the most durable response reachable:

| Rung | Response                               | What the class can still do      | Preference |
| ---- | -------------------------------------- | -------------------------------- | ---------- |
| 1    | better architecture or data structures | cannot recur                     | the goal   |
| 2    | a lint rule or test in CI              | recurs, but cannot land          | acceptable |
| 3    | a skill or written rule                | recurs, but the next agent knows | fallback   |
| 4    | human vigilance                        | anything                         | avoid      |

The ladder is not a menu, and preference decays exponentially down it. Rung 1 is the goal, and rung 2 a clearly weaker but acceptable gate. Rungs 3 and 4 are each another large step down, taken only when every higher rung is genuinely unreachable.

A rung-3 or rung-4 landing is a **debt**, not a resolution, with one exception (the rule of absence, next). When a higher rung becomes reachable, convert the rule or vigilance entry up the ladder.

**A rule of absence has no rung 2.** When the repository is agnostic of X (the secrets example, below), a test for it must name X, and a repository that checks for X reads as one that uses X: the denylist is itself a mention. A rule of form (no curly quotes in docs) is not one: its check names the character and says nothing the rule denies.

For a rule of absence, rung 1 removes the step that made a page name X (nothing is left to document), and a sweep of the word alone is an instance fix. Below rung 1, the rule lands at rung 3 by design, named as such, not as a debt.

**The floor the ladder stands on:** whether a failure earns a guard is a judgment weighed scenario by scenario, never a count and never a lookup. Four questions carry it: can the failure be reproduced, is the cause understood concretely, how often will normal operation produce the trigger, and what would the guard cost and where would it live?

A correction of an agent answers those questions by itself: the default behaviour is the concrete cause, and every prompt produces the trigger, so a single correction usually passes the floor. Likely means normal operation produces the trigger often. An outage (the forge down, a dependency's service down) is the canonical unlikely trigger.

**Normal operation is the project's operating envelope:** one or two lines in its agent instructions file saying who runs the tool, whose data reaches it, what runs beside it, and what it can damage.

```text
Operating envelope: one user on their own machine; reads only files they wrote; several agent sessions share one repository through worktrees; rewrites their git branches.
```

- **Outside the envelope:** a state nothing inside it produces in ordinary use answers the third question with never, however concrete its construction. No finding, no test, no guard, no refusal by name, no row in any list.
  - Ordinary use includes a typo, a symlinked config file, and a write cut short by a closed terminal or a full disk.
- **A missing line** is one question to the user, once per family, with a recommendation: one of the four shapes below, offered as the line it would write. Never assumed, whatever the repository looks like.
  - A line that does not cover a condition the change touches (a new listener, a parser over files other people hand the user) is missing for that condition.
  - The answer goes into the line in the same change when the change is ours, and into the review prompt alone when it is someone else's.
- **Specimen:** reviewers of a command-line tool one user runs on their own files spent sixteen rounds on alias bombs in a hand-written config, 41-hop symlink chains, paths past PATH_MAX, and a FIFO where a file belongs, and about forty such rows were built and tested. No line said who runs it, and nobody asked.

The four shapes, each a draft the user edits. The table offers answers to the question and decides nothing: the line the user writes does.

| Condition                                                   | Solo tool                                                                                  | Team tool                                                                            | Published tool                                                                                                                                | Public service                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Who runs it, on what                                        | one user, their own machine, the documented toolchain                                      | colleagues and CI, a declared version range                                          | strangers, on the declared OS list                                                                                                            | the deployed image                                         |
| Input                                                       | own files and arguments; a plain malformed one is refused loudly; exotic constructions out | colleagues' files; a plain malformed one is refused loudly; exotic constructions out | each installer's own files; a plain malformed one is refused loudly; exotic constructions out, unless reading others' files is the tool's job | strangers' input: all in, through the library's own limits |
| Environment (symlink chains, PATH_MAX, FIFO, clock, locale) | out                                                                                        | out                                                                                  | out                                                                                                                                           | in                                                         |
| Concurrency and resources (two runs, races, huge inputs)    | out, unless sessions share state                                                           | parallel CI runs: in; the rest: out                                                  | out, unless the tool documents it                                                                                                             | in                                                         |
| Adversary (hostile caller, supply chain)                    | out                                                                                        | out                                                                                  | out                                                                                                                                           | in                                                         |

The line each shape writes, a draft the user edits:

- **Solo tool:** one user on their own machine; reads only files they wrote; one run at a time; rewrites their own files.
- **Team tool:** colleagues and CI on a declared version range; reads files colleagues wrote; parallel CI runs share one repository; writes the build outputs.
- **Published tool:** strangers install and run it on their own machines; reads each installer's own files; one run at a time; rewrites what the installer names.
- **Public service:** a deployed service; strangers send its input over the network; concurrent requests; writes its own store.

Reproducible on demand is not reproducible at the desk. A condition whose cause is understood concretely, that arises only in CI or needs something that cannot be staged locally, and that keeps happening in real runs, answers the questions the same way: known cause, likely trigger.

The fourth question counts what the guard says as well as what it runs: a guard that must name what it forbids is a mention of it (the rule of absence, above).

Two constraints hold in every scenario. A fixture reproduces the failure as observed, so none is ever built without a reproduction, and no local fixture is fabricated to stand in for a condition that lives elsewhere; the guard lives where the condition lives. An unreproduced incident whose cause is unknown is recorded, never guarded.

The record (where it was seen, what was observed) goes in the PR body, report, or issue that holds the incident, never in a rule. "It happened twice" is evidence for the judgment, not a trigger on its own. When the judgment is unclear, ask the user; never build quietly, and never drop it silently.

Worked examples of the judgment, not an exhaustive list:

- **A release step** depends on someone editing a version file by hand first.
  - Skipping the edit reproduces the failure, every release runs the step, and deriving the version costs one line.
  - So the step derives it.
- **A merge race** is understood from the code, and its window opens whenever two pushes land within a minute.
  - Nothing reproduces it at the desk, but normal operation opens that window often.
  - So a lock of a few lines in the merge step, where the race lives, serializes them, with no fabricated fixture.
- **A check fails only on the CI runner's image** after its nightly rebuild, never locally.
  - The cause is concrete, the rebuild is nightly, and a one-step probe of the image in the pipeline is cheap.
  - So the guard lives where the condition does: a CI-side tripwire.
- **An alias bomb in a config file** one user writes by hand.
  - The envelope says only they write it, so ordinary use never produces one.
  - So no refusal, no test, and the row is dropped, not recorded.
- **The forge was down** for ten minutes and a push failed.
  - Normal operation rarely produces an outage.
  - So the push is retried and the event recorded, and the user is asked if a fix still seems right.
- **A review launcher's scratch directory** vanished once mid-run.
  - No reproduction and no cause.
  - So the run was relaunched and the event recorded, and no guard was built.
- **An owner ruled twice** that no page names how secrets are kept: the repository is agnostic of it.
  - The words were swept, and an unasked CI regex failed pages naming them.
  - The owner: checking for a thing says the repository uses it.
  - The test went, the step that supplies a secret stays (no rung 1), and one AGENTS.md line is the rule, rung 3 by design.

## Workflow

1. **Name the class** in one sentence: "any new Event member can ship without a roster entry." If you cannot, it is not a class yet: fix the instance and move on. At the second hit of one class, the class may be the design itself: ask the `/think-long-term` skill's questions before fixing the class inside it.
2. **Find the substrate** that admits new members: two artifacts synced by convention, a string where a closed set belongs, state kept in prose, a hand-typed ritual.
3. **Climb** as close to rung 1 as the task allows: the most durable rung within its scope and authority.
   - A rung-1 or rung-2 response of a kind the task did not ask for (a CI check inside a docs sweep) is a scope change: name it to the owner in one line, built only on their word.
   - A correction is the owner's word for its written rule (rung 3).
4. **Ship it.** A lower-rung fallback ships only with the gap to the more durable rung named in your report and tracked as its own task where you have the authority to create one.
   - Never park it as a note: a note is state kept in prose, the substrate that admitted the class.
   - A rule of absence at rung 3 has no gap: the report says it landed by design.

Test whatever ships:

> If a new member of this class appears tomorrow, does the fix hold, or does it silently pass the same way?

Three answers:

- It **silently passes**: the class is alive.
- It **fails loudly but late** (at runtime, after shipping): an instance guard, the class is still alive.
- It **cannot recur**, at the rung that holds it: impossible to build (1), stopped in CI (2), caught by a loaded rule (3).

## Rung 1: the class cannot recur

An event enum keeps outgrowing the roster that dispatches on it:

```ts
// Fix 1 shipped Event.Deleted's missing entry. Fix 2 shipped
// Event.Archived's, plus a guard. Both read as complete:
handlers[Event.Archived] = onArchived;
assert(Object.keys(handlers).length === EVENT_COUNT); // fires at runtime, after the hole ships
```

```ts
// Rung 1: the roster is total, so the hole cannot be built:
const handlers: Record<Event, Handler> = {
  [Event.Created]: onCreated,
  [Event.Updated]: onUpdated,
  [Event.Deleted]: onDeleted,
  [Event.Archived]: onArchived,
};
// A new member fails compilation until the roster covers it.
```

Type-level mechanics (closed unions, branded types, typestate) live in the `/no-invalid-states` skill.

## Rung 2: recurs, but cannot land

The same cleanup keeps getting committed by hand:

```text
$ git log --oneline -- docs/
9e8f7a6 fix: replace curly quotes with ASCII
a1b2c3d fix: replace curly quotes with ASCII (again)
```

```yaml
# Rung 2: a CI check, marked required in branch protection.
# Fail-closed: hits and grep errors both fail; only "no matches" passes.
- name: check-typography
  run: |
    status=0
    grep -rnP '[\x{2018}-\x{201D}\x{2014}]' docs/ || status=$?
    test "$status" -eq 1
```

## Rung 3: recurs, but the next agent knows

The same correction keeps being given across sessions:

```text
"Timestamps in logs are ISO 8601, not epoch."   (Tuesday)
"ISO 8601 in logs, please."                     (Thursday, new session)
```

```text
# Rung 3: the correction becomes a rule in a file every session loads.
$ tail -1 AGENTS.md
Log timestamps are ISO 8601 (2026-08-26T14:03:00Z), never epoch.
```

How to write the rule (where it lives, its trigger, its quality bar) is the `/craft-skills-and-memories` skill's job. This rung decides THAT a loaded rule is the response, then hands off there.

## Deleting a Guard (Chesterton's Fence)

The ladder erects guards, and this rule governs removing them. Never remove a rule, guard, or check without being able to state why it was erected. Every such deletion in a change maps to one of two outcomes, or nothing lands:

- a successor that covers its class: a script that embodies it, a stronger rung, a rewording that keeps the rule
- a named deliberate cut, with the reason recorded in the change

Worked example: a doc rewrite deleted 90 long-standing rule lines. Auditing each line into successor / rewording / named cut found exactly one unmapped real loss, restored before landing.

The audit is the mechanism. This rule makes it the default for every deletion, not a salvage step after someone notices.

The pairing is the point: aggressive rewrites stay allowed BECAUSE deletions are audited. The audit is what makes bold deletion safe, not a brake on it.

## Review Criteria

Skills that run code reviews (such as `/rubber-duck-review`) expand this section into their reviewer prompt when this skill is installed. Ask the reviewer to flag:

- **Repeated fixes:** fixes that repeat an earlier fix of the same failure class. Cite the evidence (the prior commit, doc line, or correction), not a hunch
  - for each, name the rung the fix sits on, propose a concrete more durable rung, and say why it is reachable within this change's scope (or why it is not)
- **The test on whatever ships:** if a new member of the class appears tomorrow, is it impossible to build, stopped in CI, caught by a loaded rule, or silent?
- **Unmapped deletions:** deletions of rules, guards, or checks that map to neither a successor covering their class nor a deliberate cut with its reason recorded in the change (Deleting a Guard, above)
- **A guard the floor's judgment does not support** (the floor, above):
  - an unreproduced incident with unknown cause, guarded at all
  - an unreproduced rare trigger, or an unclear call, guarded without the user's confirmation
  - a fixture that does not reproduce an observed failure
  - a guard, test, or refusal by name added for a state nothing inside the project's operating envelope produces in ordinary use (the floor, above); with no line, the finding is an `Ask the owner:` question, never a guess
- **A guard that names what it bans** where the rule is that the repository is agnostic of X: a finding whose fix is removal
  - Its absence is no finding while rung 1 holds (what needed X is gone) or a loaded rule holds the class at rung 3
  - A sweep with neither is the next bullet's instance repair
- **An instance repair with no guard** where the floor's judgment supports one (a concrete cause, a trigger normal operation produces often, a guard worth its cost): the fix climbs the ladder

Triage the resulting findings with the workflow above.
