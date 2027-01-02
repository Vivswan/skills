# Code Standards

`/code-standards` packages standards for maintainable code and the artifacts around it, each with a concrete specimen:

- **Design:**
  - systemic fixes over instance patches
  - guard tests for recurring problems
  - general-purpose over special-case
  - retry with exponential backoff and a cap, never a fixed wait
  - maintainability over effort
  - a library over hand-rolling, the reviewer naming the library
  - heal what the tool owns at the boundary when one repair exists, refuse there otherwise
- **Tests:** a minimum strength standard every test clears
- **Comments:**
  - comments that carry only what the code cannot show: tell first, then show
  - no planning references in code
- **Shape:** code that reads beautifully, top to bottom: constants first, define before use, one concept per function, with the lint floor per language
- **Structure:** no barrel files or pass-through functions
- **Artifacts:**
  - lean AGENTS.md files
  - content-only commit messages
  - hooks that check and fail, or check, write the fix, and fail; nothing else
- **Text:** no text blobs (the shape guidelines live in `/writing-style`)

It doubles as a review-criteria companion: when installed alongside [`/rubber-duck-review`](../rubber-duck-review/), its `## Review Criteria` section is folded into the reviewer prompt automatically.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill code-standards
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/code-standards -g
```

## What It Does

- Applies the standards while writing code, then checks them again at review time
- Contributes review criteria to [`/rubber-duck-review`](../rubber-duck-review/) second-opinion passes
- Ties each reviewer finding back to a named standard for consistent triage
- Defers to explicit user or project decisions, recording the standard set aside

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.
