# Verify With Controls

`/verify-with-controls` fires at the moments a measurement is about to become a claim: a zero or absent reading, an alarming finding, a success claim, or stillness read from a probe or status check, and when someone else is briefed to take such a reading. The reading must survive its controls first. Seven rules, each distilled from a false conclusion nearly shipped in production:

- **1. Evidence or error, never a bare zero:** a pathspec typo that a diff accepted silently
- **2. Positive control before trusting a zero:** a checker aimed at the wrong repository
- **3. Suspect the instrument first:** a column parse split by check names
- **4. The postcondition is the truth:** a tool that printed "Push failed" and exited 0
- **5. Two observations, re-measure to send:** a flag withheld because a re-measure 37 seconds later found the state changed
- **6. Negative control for checkers:** a landing checker whose green meant nothing until it was first seen failing against a ref without the files
- **7. A briefed probe carries its controls, not its method:** three children handed exact shapes and headers that reported "images unsupported" with clean controls, while a thread told only "find out how" had it working first time

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill verify-with-controls
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/verify-with-controls -g
```

## What It Does

- Works through each rule above, one section each, in [`SKILL.md`](./SKILL.md)
- Pairs with [`/rubber-duck-review`](../rubber-duck-review/): its Review Criteria join every second-opinion pass, flagging uncontrolled probes, gates that cannot fail, and briefs that hand a probe its method instead of its controls

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
