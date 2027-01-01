# Design Standards: Full Detail

The deep version of six standards: fix the class, general-purpose over special-case, retry with exponential backoff and a cap, maintainability over effort, prefer a library over hand-rolling, heal at the boundary or refuse there. They share one root: a design should absorb change instead of being rewritten by it.

## Fix the Class, Not the Instance

When a problem is systemic, fixing the occurrence in front of you is not enough: build the thing that makes the problem impossible from then on.

Canonical case: every Dependabot PR in a repo failed CI because a committed bundle drifted after dependency bumps. Hand-rebuilding and pushing the bundle to each PR fixes five PRs today and none tomorrow. The class fix was a CI workflow that rebuilds the bundle on every PR and pushes the regeneration commit automatically.

Why: an instance fix leaves the failure class alive, so the same toil returns on the next occurrence, and knowledge of the fix stays in one head. Encoding the fix in machinery (CI workflow, test, tripwire, type constraint, generator) retires the class permanently.

How to apply:

- **When a failure passes the judgment of the `/never-twice` skill's floor,** pause the point fix and ask what mechanism would make the whole class impossible or self-healing.
  - Candidates: a workflow that repairs it automatically, a test or tripwire that fails at the source, a type that forbids the state, a generator that derives the repeated artifact.
- **Prefer the mechanism** even when it costs more than the point fix.
- **Still apply the point fix** when something is bleeding, but do not stop there.

### Guard what passes the floor

The judgment of the `/never-twice` skill's floor, not a second occurrence, decides when this applies. Once a failure passes it:

- **Take the highest reachable rung now, within the task's scope:**
  - A type or structure that makes the state impossible.
  - Else a test, tripwire, or pipeline fix.
  - Else a written rule, recorded as debt unless the `/never-twice` ladder lands it there by design (its rule of absence).
  - Do not wait for a second occurrence; one is evidence for the judgment, not a trigger.
- **Put the guard where the condition lives,** as the `/never-twice` floor's constraint says; its own pipeline or process carries the check.

When the fix is outside your reach (another repository, CI you cannot edit, a process the user owns), propose it concretely. Name the pipeline that needs fixing and how to fix it, rather than silently absorbing the recurrence.

## General-Purpose Over Special-Case

Parameterize the axis that keeps changing instead of hardcoding today's instance.

Canonical case: a safety classifier was needed, but the safety rulebook kept changing, so the build target became a classifier FACTORY with the rubric as an input. Any rubric change now produces a new classifier for free, and the same machinery serves uses beyond safety.

How to apply:

- Find the axis that keeps changing (the rubric, the schema, the target platform) and make it a parameter or input. Build the mechanism one level up when variation is expected.
- Generalize the varying axis, not every axis: general-purpose never means elaborate, and the mechanism itself stays simple and robust.
- A good test: could a second, unrelated consumer pick this up without rework?
- Validate the parameterized inputs with types at the trust boundary (the `/no-invalid-states` skill).

### One pipeline per concept, DRY with common sense

Canonical case: one page grew THREE independent problem-band renderers across three waves of work (blocking bands, a usage band, an over-budget paint). Each was locally correct, so the page ended with three visibly different answers to "how does an error look". The concept (a severity band) had no single pipeline, so drift was structural rather than accidental.

- **One pipeline per concept:** when one concept (a presentation vocabulary, a parse, a classification) is implemented by multiple independent sites, consolidate onto one pipeline with the variation as its parameter.
  - GUARD it (a registry test, a compiled-output assertion) so a new variant cannot be minted beside it.
- **The mandatory unification target is the concept's whole pipeline:** what must agree, agrees through one pipeline with a guard.
- **Below that level, sharing any given function is a per-function judgment** with no mechanical rule.
  - Share when sharing is easy and uncomplicating (or when consistency is itself the point), and duplicate when a shared helper would accrete flags as its callers diverge.
  - Not-DRY sometimes makes growth simpler than DRY.
- **Only unify where divergence is user-visible or correctness-relevant.** Incidental duplication that is clearer duplicated stays duplicated, and deliberate test oracles exist precisely to disagree.
- **The unified pipeline itself follows `/no-invalid-states`:** a discriminated union over the variants, not a flag soup a caller can set wrong.
  - A "one pipeline" whose inputs can express nonsense states has traded N drift sites for one corruption site.

## Retry With Exponential Backoff and a Cap

A retry waits a small delay, doubles it after each failure, and stops growing at a cap. It keeps trying while the operation is still worth retrying. Never a fixed wait.

```text
attempt 1 fails -> wait 1s
attempt 2 fails -> wait 2s
attempt 3 fails -> wait 4s
attempt 4 fails -> wait 8s
attempt 5 fails -> wait 10s (the cap)
attempt 6 fails -> wait 10s, and so on while the operation is still worth retrying
```

Why: a fixed wait is wrong at both ends. Too short keeps hitting a service that is already struggling, and too long leaves a short blip unanswered for the whole wait. Doubling finds the gap on its own, and the cap keeps a long outage from growing the wait past use.

How to apply:

- **Three parameters, named where they are set:** the first delay, the doubling, the cap.
- **The loop ends when the operation stops being worth retrying:** the error is not transient, a deadline passed, the caller no longer wants the result.
- **A retry loop is on the library search list** (Prefer a Library Over Hand-Rolling, below): search before writing one.

## Maintainability Over Effort

Future maintainability, adaptability, and code quality outweigh effort and diff size. Choose the best solution even when it requires more effort or a larger refactor. Best also means simple: the cleanest design is the one with the fewest moving parts that still does the job, never the most elaborate one.

How to apply:

- **Take the cleaner solution:**
  - When two approaches differ in effort but the harder one is cleaner, more reusable, or more maintainable, take the harder one without being asked. Never preserve a workaround to keep a diff small.
  - When a constraint (linter, parser, legacy helper) forces awkward code, treat the constraint as the thing to fix. "Non-blocking" structural review findings get fixed, not filed.
  - A larger refactor never licenses gratuitous complexity: delete old paths outright rather than keeping shims or dual code paths, and simplify what you touch.
  - A big refactor is always better than a fix done the wrong way. A wrong-shaped fix compounds into tech debt that a later, larger cleanup must pay for.
- **Design to absorb change:**
  - Prefer extracting or unifying duplicated logic over adding a parallel copy.
  - Derive vocabularies and registries from existing sources of truth rather than hand-maintained lists.
  - Design pure, dependency-free cores with injectable environments. Use versioned formats for external contracts.
- **Pin the invariants:**
  - Enforce invariants in the type system instead of repeated runtime checks (the `/no-invalid-states` skill: parse, don't validate, and make illegal states unrepresentable).
  - Use assertions to pin invariants the type system cannot carry: asserting an invariant at the boundary removes the downstream edge-case handling for states that can no longer occur.
- **When an action is hard to undo** (deletions, published or external actions, architecture lock-ins), stop and consult the user first, even mid-task.

## Prefer a Library Over Hand-Rolling

Never hand-roll what a good library already does. If the library is large or the fit is unclear, ask. Otherwise prefer the library, because the hand-rolled version has to be maintained over the long run.

Specimen: an audit of one repository's CI scripts found five whose whole job existing tooling already did. Each had grown its own parsing, caching, and error handling that someone else maintains for everyone.

- Two fetched API schemas, one kept an events enum, one generated action documentation: a published package covers each.
- One checked for drift: a build followed by `git diff --exit-code` covers it.

A good library is maintained (a release or a merged fix within the year), licensed for the use, and small enough that its code can be read when it misbehaves.

How to apply:

- **The search:**
  - Before writing a parser, a fetcher, a schema, a format converter, a retry or backoff loop, a lock or serializer, a date or zone helper, a static scanner, or CLI plumbing, search for the package that does it. The search takes minutes and the maintenance it saves lasts years.
  - The search is recorded where the change is described (the brief, then the PR body or the landing report): the library used, or what was searched and why nothing fits.
- **What counts as the library:**
  - A tool already present in the repository counts as the library: a lint rule engine's restricted-syntax rule in place of a hand-written AST scanner, a linter already in the job in place of a second checker, a framework's built-in search in place of a custom one.
  - Already present means a declared direct dependency or the repository's own code. A transitive dependency is not already there, and a library's private module never is.
  - Specimen: six library findings in one review wave stood on a transitive dependency or a private module, and all six were declined.
  - A skill's scripts are the agent's instruments: they are called at their installed path and are never copied into a repository. A check the repository needs is a published package or the repository's own code.
  - Specimen: a docs probe script and its test, copied from a skill into a repository and wired into its check command, removed.
- **What the rule covers:**
  - The rule covers code a change adds, moves, touches, reuses, or depends on, not only code it adds. A moved or reused helper is reviewed as if new.
  - A change routed through a hand-rolled loop asks whether the loop should exist.
- **Deciding on a library candidate:**
  - A confirmed library candidate is done in the change or filed as a follow-up task (an issue, ticket, or task list). It is never filed as "recorded, not built".
  - A large library or an unclear fit asks the owner first, next bullet, and the task follows their answer.
  - A large library, or a fit that is unclear (it does most of the job, or it does the job a different way), is a question to the user or repository owner before the work, with the library or the system named. The user or repository owner decides, never an agent.
  - Dependency weight is not a reason to keep hand-rolled code.
  - The one exception: a library that needs a runtime or API the repository has dropped is not a fit, however good.
  - Specimen: a dependency graph tool that requires the TypeScript compiler API is not a fit for a repository pinned to a TypeScript that no longer ships one. The hand-rolled parser walk stays, and the reason is recorded where the walk lives.
- **At review:** a reviewer treats hand-rolled code whose whole job a good library does as a finding that names the library. A finding that names neither a library, nor a tool already in the repository, nor a system that owns the semantics is a style opinion.
- **A system that already owns the semantic:** "A library does this" extends to "a system already owns this semantic" (an evaluator, a platform's API, a protocol). The finding shape is the `Ask the owner:` one. The `/think-long-term` skill owns the question.

## Heal at the Boundary, or Refuse There

Malformed input or state with one unambiguous repair is repaired at the boundary, reported where a user would want to know, and the program continues. Input with no repair, or with several candidate repairs, is refused at that same boundary. Nothing malformed passes through to fail later.

The malformed input to handle is what ordinary use inside the project's operating envelope can produce (the `/never-twice` skill's floor owns the line). A construction nothing inside it produces earns no branch.

What the owning system refuses loudly at the call site needs no pre-check, and our code surfaces its error with the path. What it accepts or transforms silently (a decoder replacing invalid bytes, a parser keeping the last duplicate key) is the boundary's to settle when the envelope says that input arrives.

Ownership follows the direction of data:

| The data                                                                                                                | Ownership             | At the boundary                      |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------ |
| what the tool only reads: a user's settings file, CLI arguments, a caller's payload                                     | never the tool's own  | refused, naming the key and the fix  |
| what the tool outputs, directly or through something it drives: applied state, rendered config, caches, generated files | may be the tool's own | healed toward what the user declared |
| direction unclear                                                                                                       |                       | ask the repository owner             |

A tool's own section inside a user-authored file splits the same way. A malformation the user typed there is reported, never healed, and the bad slot reads as absent where that is safe. A schema migration may rewrite that section once, since the tool moves its own data between its own shapes. Nothing outside the section is touched.

Specimen: a quoted `"true"` in a config file the tool manages is healed, since the tool could have written it right. The same `"true"` in the user's settings is the user's error and is refused.

How to apply:

- A comment on a healing step states the rule in one line and does not argue for it.
- Where the boundary sits is the `/no-invalid-states` skill's question: parse once at the edge, and nothing past it carries the malformed shape.
