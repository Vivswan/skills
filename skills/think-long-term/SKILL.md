---
name: think-long-term
description: Use when picking an approach or a mechanism, replacing a tool in either direction, when a second review round finds the same finding class, when a small fix keeps growing (another file, a justifying paragraph, a guard per round), when a recorded-not-built row holds a long-term item, when patching code you do not own, or when a runbook keeps a hand step.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Think Long Term

> Before building, ask whether this should exist, what the family is, who already owns the semantics for that family, and whether this fix is a dead end for it; the answer names a system, and no mechanism of ours is built in its place.

The specimen: a test enforces a policy over a configuration language's files.

- **Built:** regex, then hand-written lexer, then real parser, then hand-written scope resolver on the parser.
- **Six review rounds,** one more binding form each: let, old-style let, inherit, inherit (set), or defaults, cycles. Each round fixed the class inside the resolver; nobody asked whether the resolver should exist. It was a small evaluator for the language, inside a test.
- **End:** resolver deleted; the rule is syntactic plus a naming convention; the language's own evaluator owns the rest.

Asked before the first round, the question reaches the same end with no resolver built and no rounds spent.

The `/never-twice` skill owns the question AFTER a failure: how durable the response. This skill owns the question BEFORE building: should this exist, and who owns its semantics. The two never overlap.

## When to Apply

- **Picking an approach or a mechanism:** a parser, a lock, a scheduler, a validator, a replay of another system's rules.
- **Replacing a tool, in either direction:** a bigger tool for a smaller one, or dropping the bigger one.
- **The second review round that finds the same finding class:** the `/pr-landing-discipline` skill's toil budget sends the second same-class round here, before the sweep.
- **A small fix that keeps growing:** one more file, a paragraph justifying it, a guard per round.
- **A recorded-not-built row holding a long-term item:** a named owner parked as a note.
- **Patching code you do not own:** a dependency, a vendored file, an upstream's logic on a live machine.
- **A hand step in a runbook:** one case per machine, remembered by every actor.

## The Four Questions

- **Q0: Should this exist, and is it ours?** What settles it: "the user, upstream, or time owns it" ends here.

  Is the requirement ours to meet at all. The user decides it in their own config, upstream fixes it in theirs, or time retires it (a one-off that will not recur): any of those ends the work here, with the owner named. Q3 asks who implements a requirement that is ours.

- **Q1: What are the next three problems of this kind?** What settles it: the family, not this instance.

  Walk the object's lifetime (birth, accumulation, removal, return) and name the next three problems of this kind as the standing cost of the shape, never as imagined failures.

- **Q3: Who already owns the semantics for all of them?** What settles it: answered before any mechanism of ours.

  The ladder below. The first candidate is the system whose semantics the mechanism would copy.

- **Q2: Is this fix a dead end for them?** What settles it: a fix that grows one case per problem is.

  A fix that grows one case per problem, needs a paragraph to justify itself, or gains a guard per review round is a dead end for the family.

Q1 is answered through Q3: the first answer to "the next three problems" is the system that already covers all of them. "The family" never means "generalize my mechanism".

Specimen: an ordering guard, generalized into a reusable compare-and-set action because the family was asked for, replaced by the platform's own concurrency group once the owner was asked for.

## Who Owns the Semantics

- **nobody:** a convention carries the fact and no code reads it. Example: naming convention.
- **the user's own config:** the user sets it beside their other settings. Example: editor settings.
- **upstream:** an issue and a PR there, or wait and pin. Example: dependency patch.
- **the runtime's built-ins:** the language or runtime ships it. Example: structured output.
- **the vendor SDK:** the vendor's own client does it. Example: retry policy.
- **the platform's primitive, event, or lifecycle:** the platform has a setting, hook, or event for it. Example: concurrency group.
- **the fleet or platform layer:** the layer above every repository owns it. Example: shared workflow.
- **the hardware:** the device reports it. Example: sensor reading.
- **the package set:** a package already exists for it. Example: distro package.
- **git:** the history or the index already records it. Example: executable bit.
- **the sibling repository:** the fact lives where its kind lives. Example: seed file.
- **an established convention:** how the big products do it. Example: login flow.
- **the linter:** a rule engine already scans for it. Example: restricted syntax.
- **a library:** a maintained package does the job. Example: date parsing.
- **the system that defines the semantics:** its evaluator, API, or reference is the judge. Example: regex dialect.

Which layer or scope owns it is part of the answer: per user or per machine, account or user, image or project.

- **The `/code-standards` skill's library rule** is this ladder one rung down, at the function: a package already does the job. Here the unit is a system's semantics.
- **The `/working-text` skill** asks the same of pages: a fact lives where it is enforced, and a page restating it is the duplicate.
- **The `/no-invalid-states` skill** owns the type mechanics once the owner is our own code.

## The Boundary

**Fix:** a structural cost paid on every edit. Editing a simple thing is becoming too complex; one exception per surprise, each a review round.

**Do not fix:** an imagined incident. A one-off, an outage, a case normal operation rarely produces, where normal operation is what the project's operating envelope line declares (the `/never-twice` skill's floor).

- **The `/never-twice` skill's floor** owns the judgment of what earns a guard.
- **The speculative-hardening rule** (the `/rubber-duck-review` skill's step 6) owns what a reviewer may raise.

The trap: "revisit when a real case appears" applies the second rule to a case of the first. The cost is already paid on every edit, and no incident is being imagined.

## Workflow

1. **Ask the four questions at a moment above, before any mechanism.** Write the answers in one block in the brief, the PR body, or the landing report. The specimen's block:
   - **Q0 exists, ours?** yes: the policy must hold, and this repository is the only place that enforces it.
   - **Q1 family:** the next three: inherited bindings, defaults, cycles between them; then every form the language has.
   - **Q3 owner:** the language's own evaluator; a naming convention for what it cannot see.
   - **Q2 dead end:** yes: one binding form per review round.
   - **Outcome:** no resolver; a syntactic rule plus the naming convention, and the evaluator owns the rest.
2. **A Q3 answer that names a system is a task with an owner,** never an unowned backlog row and never a recorded-not-built line.
3. **The question reaches the owner as a yes/no with the family named,** in the `/rubber-duck-review` skill's marker. "Low" and "recorded, not built" are not dispositions. A lead relays it the same turn.

   ```text
   Ask the owner: <system>. It owns <the family>; should <our mechanism> exist at all? yes / no
   ```

4. **Close the family,** by what just happened:
   - **A family fix landed:** census for the class: is the same mistake anywhere else?
   - **A bigger tool landed:** list what it subsumes; delete that in the same change.
   - **The owner is not ready:** wire it now, switched off; take the cheap fallback today.
   - **Every answer:** record the named owner where the next session finds it.
5. **A deletion of a hand-rolled thing passes the `/never-twice` skill's Deleting a Guard audit:** what the thing guarded maps to a successor or a named cut.

## Worked Examples

- **Built:** a policy scan over a configuration language: regex, then a lexer, a parser, a scope resolver.

  **Ended:** resolver deleted; a syntactic rule plus a naming convention; the language's evaluator owns the rest.

- **Built:** a hand-written replay of a cloud writer's landing rules.

  **Ended:** the writer itself, run on the provider's local engine.

- **Built:** a local checker of a forge's regex dialect, plus parsers reading back what was applied.

  **Ended:** both deleted; the forge's own rejection at apply time is the check.

- **Built:** an ordering guard, generalized into a reusable compare-and-set action.

  **Ended:** the platform's concurrency group.

- **Built:** a session lock of our own on top of the platform's access product.

  **Ended:** the lock deleted, then a sweep for the class across the repository.

- **Built:** a public-name rule rewritten on every workspace start and stop.

  **Ended:** the daemon the other apps already use.

## Review Criteria

- **A reimplemented system:** a change that reimplements a system's semantics (an evaluator, a scheduler, a protocol, a scope resolver, a validator of another system's grammar) is a `blocking` finding. Its claim begins `Ask the owner:`, names the system, and asks whether the mechanism should exist at all.
- **A test of another system's semantics** instead of our configuration of it is blocking.
- **A guard per review round** is the dead-end signal, the same as a resolver that gained a binding form per round.
- **A recorded-not-built row that holds a long-term owner** is a finding whose fix is a task.

Triage the resulting findings with the Workflow above.
