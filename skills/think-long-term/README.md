# Think Long Term

`/think-long-term` fires before building: when picking an approach or a mechanism, replacing a tool in either direction, at the second review round with the same finding class, when a small fix keeps growing, when a recorded-not-built row holds a long-term item, when patching code you do not own, or at a hand step in a runbook. Four questions come before any mechanism of ours:

- **Q0: Should this exist, and is it ours?** What settles it: "the user, upstream, or time owns it" ends here.
- **Q1: What are the next three problems of this kind?** What settles it: the family, not this instance.
- **Q3: Who already owns the semantics for all of them?** What settles it: answered before any mechanism of ours.
- **Q2: Is this fix a dead end for them?** What settles it: a fix that grows one case per problem is.

Q1 is answered through Q3: the family is covered by naming the system that already owns it, never by generalizing our mechanism. The sibling [`/never-twice`](../never-twice/) owns the question after a failure (how durable the response); this skill owns the question before building.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill think-long-term
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/think-long-term -g
```

## What It Does

- **Asks the four questions** at the moments above and writes the answers where the change is described: the brief, the PR body, or the landing report
- **Walks the owner ladder:** nobody (a convention), the user's config, upstream, the runtime, the vendor SDK, the platform's primitive, the fleet layer, the hardware, the package set, git, the sibling repository, an established convention, the linter, a library, the system that defines the semantics
- **Separates** a structural cost paid on every edit (fix) from an imagined incident (do not fix), beside the never-twice floor and the speculative-hardening rule
- **Turns an answer that names a system into a task with an owner,** carried to the owner the same turn as `Ask the owner: <system>`, never an unowned backlog row or a recorded-not-built line
- **Closes the family:** a census for the class, deletion of what a bigger tool subsumes, the not-ready owner wired in switched off, the named owner recorded where the next session finds it
- **In every second-opinion review:** this skill's Review Criteria join every [`/rubber-duck-review`](../rubber-duck-review/) pass on your own changes and make a reimplemented system's semantics a blocking `Ask the owner:` finding
- **Hands the deletion audit to [`/never-twice`](../never-twice/)** and the type mechanics to [`/no-invalid-states`](../no-invalid-states/)

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
