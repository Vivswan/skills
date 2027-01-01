---
name: craft-skills-and-memories
description: Use when creating a skill or memory, when one fails in practice, or when the user reports one misbehaving or stale.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Craft Skills and Memories

One skill for both ends of the lifecycle of an agent's instruction sources: creating skills and memories worth keeping, and repairing them when they fail in practice.

A broken skill or a stale memory is a bug. Working around it and moving on re-breaks the next session.

Scope:

- **Skills are general-purpose.**
  - Nothing in a skill should be project-specific.
  - A fact that only holds for one project belongs in that project's own docs or memories, not in the skill.
- **Memories may be project-specific or common.** Create and fix a memory at the scope the agent's memory system offers (project, user, or global), matching where the fact holds.

## When to Apply

Creating:

- "Save this as a memory" / "make this a skill" / "remember this"
- The decision is made to encode a lesson or workflow for future sessions.

Deciding the response to a correction is `/never-twice`'s job, and its rung 3 hands off here. One correction is a data point, not a rule for every place: it holds where it was said, and Creating step 2 asks whether it holds everywhere.

Fixing:

- A documented flag, command, or file in a skill no longer exists
- A skill's copy-paste block breaks in a reproducible way
- A skill's extraction or verification rule misses what it is supposed to catch
- A recalled memory names a file, flag, or workflow that no longer exists or was superseded
- The user says a skill or memory is not working properly

## The Quality Bar (creating and fixing alike)

### Example-, scenario-, or concept-led, never quote-led

The concrete specimen (the failing command, the corrected block, a worked scenario) recalls far better in a future session than abstract explanation or the user's verbatim words.

- **Structure each entry specimen-first:** what happened and where, then the rule it taught, then the boundary or exceptions.
- **Keep a short verbatim phrase** only when the exact wording IS the directive (a ban, a naming rule). Otherwise paraphrase into the rule.
- **An old quote-led entry** is retrofitted when touched.

### Descriptions are triggers

A description is short, "Use when ...", stating the one moment the thing should fire, never summarizing contents. A summary-shaped description is an activation bug.

### Skills carry runnable blocks

Skills carry runnable copy-paste blocks and worked examples a cold agent can follow.

### Skimmable throughout

Short front-loaded paragraphs, no text blobs (the example-led rule above governs content order). Readability for the reader outranks style rules, and accuracy rules always bind.

- **The prose of a skill page or a memory body** follows the `/writing-style` skill. The frontmatter description stays a trigger under this skill.
- **Form follows the change in any section:**
  - No mandated format beyond this quality bar, never a visual plus prose re-explaining it, programmer register.
  - The `/natural-writing` rule below states when that skill applies to prose.

### Skills are read by humans too

The agent reads a page at its firing moment. The human who maintains the skill reads it to correct it, so a page only an agent can follow is a bug.

**Before:** a protocol page drew its hops as a flowchart and again as a sequence diagram. A dedupe cut the sequence diagram as a copy of the flowchart. The maintainer read the page and could not follow it.

**After:** both pictures stay. A flowchart and a sequence diagram show the same hops in different ways, and the maintainer needed both. What the cut took from the reader was a picture, and that is the sign the cut was wrong.

- **One owner per fact** holds for the fact's definition: one place to correct it. A reminder elsewhere repeats it in one line or points at the owner, and never redefines it.
- **Duplication that helps a human understand stays:** a picture (a diagram is never a duplicate of prose), an example under a rule, a sentence restated where the reader acts on it.
- **Duplication that reminds the agent early stays:** a rule repeated at the step where the agent acts on it, since meeting it only at its owner would be too late.
- **A cut made for dedupe names what the reader loses.** "A picture", "an example", or "the reminder at the point of use" means the cut is wrong.

### A skill roster stays lean and disjoint

The design conditions for creating, combining, and splitting skills:

- **Every firing moment has exactly one home:** a skill states its specific moments, and triggers across the roster are pairwise disjoint.
  - An overlap is a defect, resolved by combining or sharpening, never tolerated.
  - A base page that kind pages extend is the one exception: the `/writing-style` skill fires with `/working-text` or `/understanding-text`, and each kind page opens with it.
  - This skill's create-and-fix lifecycle is such a combination: its moments share one home, one reader.
- **Fewer skills beats more:** combine two skills that serve the same reader at the same moment.
- **No skill becomes extremely complex or big:** split by firing moment when one grows.
  - A complex skill never absorbs a sibling even when triggers overlap.
  - Sharpen the descriptions instead.
- **No backwards compatibility, folders included:**
  - Splits, merges, and retirements are normal changes, with every deletion audited per the `/never-twice` skill (Deleting a Guard).
  - A compatibility contract the hosting repo declares (such as published install paths) still binds folder moves there.

### Memories record the why

Memories record the why, convert relative dates to absolute, and link related memories.

- **A memory never restates a skill's rule:** it routes to the skill, which stays the rule's one owner.
- **One fact per memory,** whatever the store holds (a file, a record, an entry).
  - So a wrong one can be deleted without taking a right one with it.
  - A memory that is wrong, as opposed to merely stale, gets deleted, not patched around.

### `/natural-writing` on prose rewrites

When rewriting prose, apply the `/natural-writing` skill if it is present and invocable. If your harness lets only the user invoke it, suggest they run `/natural-writing` rather than silently skipping the step.

## Creating

1. **Check for an existing home first.**
   - A skill or memory that already covers the topic gets updated.
   - Duplicates drift apart.
2. **Pick skill vs memory.** Before a correction becomes a skill rule, ask whether it holds everywhere or only where it was said: a preference for one place stays in that place.
   - General-purpose behavior any user could install: skill.
   - Personal or project fact, policy, or preference: memory, at the right scope.
   - A skill that encodes a personal workflow rather than an auto-detectable task should be explicit-invocation-only. That means `disable-model-invocation: true` in the frontmatter, and `policy.allow_implicit_invocation: false` in `agents/openai.yaml` for Codex.
3. **Write it to the quality bar above**, with the triggering incident as the specimen.
4. **Wire it in**: a skill follows its repository's authoring checklist (manifests, catalog, checks). Where the memory system keeps an index, a memory gets its entry added in the same edit.
5. **Run the gates** where they exist (repo checks, review). For a memory, re-read it asking "will a cold session act correctly from this?"

## Fixing

### 1. Rule out transient causes

Backend outages, sandbox restrictions, and local tool configuration are not skill defects. Only a failure whose root cause is the instructions themselves qualifies.

### 2. Finish the current task first

Work around the broken step to complete what the user actually asked for. The fix comes after, not instead.

### 3. Fix it at its canonical source

- **Skill in its authoring repository:** edit the affected sources directly (`SKILL.md`, `references/`, `scripts/`).
- **Installed or vendored skill copy you are authorized to edit** (e.g. a personal skills directory): edit that copy. Tell the user the upstream source still carries the defect if one exists.
- **Memory:** edit the memory where it lives.
  - Where the memory system keeps an index, update its entry in the same edit.
  - A memory that is wrong, as opposed to merely stale, gets deleted, not patched around.
- **Not authorized to write:** report the defect and your proposed fix to the user instead.

### 4. Fold the fix in, don't append a note

Rewrite the affected step so it is correct as written and meets the quality bar. A new rule deletes the one it supersedes: an edit that only adds text leaves two rules where one was meant. Keep copy-paste blocks runnable.

A one-off warning bolted to the end leaves the broken instructions in place. A rewrite that deletes rules follows the deletion audit in the `/never-twice` skill (Deleting a Guard).

**Code first for mechanical failures.** Where each kind of fix lands:

- **Mechanical** (a skill's script-backed behavior fails in practice: a probe misreads, a command parses wrongly, an edge case crashes): the fix lands in the script, plus a regression test that reproduces the incident.
- **Incident-warning prose** is the scoped reservation: trap narratives and priors stay judgment-lesson-only, because the script embodies the mechanism.
- **Public contract documentation** (CLI shapes, schemas, output fields) is different.
  - It moves together with the interface change it describes.
  - Where a drift gate pins doc to source, the gate enforces exactly that pairing.
- **Documentation-only defects** (activation metadata, invocation examples, workflow prose) fix in their actual source, never by touching a script that was not the failure.

**Why code first:** a trap folded into a tested script cannot re-fire. A trap folded into prose regrows the catalog: each incident adds a warning paragraph, the file swells, and a future session hand-rolls the broken step anyway.

**Worked case:** a monitoring skill accumulated shell-probe trap prose (word-splitting, self-matching greps, a missing `timeout` binary) until the probes moved into tested scripts and the prose shrank to the judgment layer.

### 5. Put the edit through the normal gates

A skill or memory edit is a change like any other: run whatever checks and review process govern the place it lives. Where none exist (e.g. a plain installed copy), at least re-run the failing scenario to confirm the rewritten instructions work.

## Worked Examples

### A creation

The user corrects the agent twice for stamping the times in its reports in UTC. They want their own time zone.

- That is a memory, not a skill: a personal fact, applies across repos, nothing installable, and no installed skill's topic covers it.
- Save it as a user-level memory, `report-time-zone`, with the correction as the specimen and the why (and update the index, if the memory system has one).
- Example-led, not quote-led: it records the rule and a concrete before/after, not the user's exact words.
- Had an installed skill carried the rule, say a reporting skill that names the zone, the memory would route to that skill instead of restating it.

### A skill defect

While following a review skill, `claude -p --output-format stream-json` exits with an error and an empty output file.

1. **Transient?** No.
   - It reproduces every run, and `claude --help` shows `--output-format stream-json` requires `--verbose`.
   - The root cause is the skill's documented command.
2. Finish the review by re-running with `--verbose` added.
3. The skill's canonical source is a local checkout of its authoring repo: edit the copy-paste block in its `SKILL.md` to include `--verbose`.
4. The fix goes into the block itself, so it stays runnable as written. No footnote saying "note: also pass --verbose".
5. Run that repo's checks and include the edit in the same change set for review.

### A stale memory

A recalled project memory says deploys go through `make release`, but the Makefile renamed the target to `make publish` months ago.

1. Verify against the current repo: the memory is stale, not the build.
2. Finish the deploy with the real target.
3. Update the project-scoped memory (and its index entry, if the memory system has one) to name `make publish`, keeping the rename as the concrete example.

### Not a defect

The same command fails once with a backend overload error and succeeds on retry. That is transient. Finish the task and leave the skill alone.

## Using Skills

Fit is judged per invocation. When an invoked skill's guidance does not fit the task at hand, skip it (wholly or a specific rule) and tell the user why at the point of the decision.

- **Never follow a skill mechanically** against the task's needs.
- **Never ignore one silently.**
- **Standing rules the user has set** (e.g. a commit gate) still hold. This covers guidance that genuinely conflicts with the work.

## Reporting

Tell the user what you created or what failed, the root cause, and what changed in the skill or memory, separately from the outcome of their original task.
