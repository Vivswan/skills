# Never Twice

`/never-twice` fires when you just corrected an agent or fixed the same failure class twice, or when a change removes a rule, guard, or check. Instead of the next instance fix, it climbs to the most durable response reachable:

| Rung | Response                               | What the class can still do      | Preference |
| ---- | -------------------------------------- | -------------------------------- | ---------- |
| 1    | better architecture or data structures | cannot recur                     | the goal   |
| 2    | a lint rule or test in CI              | recurs, but cannot land          | acceptable |
| 3    | a skill or written rule                | recurs, but the next agent knows | fallback   |
| 4    | human vigilance                        | anything                         | avoid      |

Preference decays exponentially down the ladder: rungs 1 and 2 are the acceptable tiers. Rungs 3 and 4 are debts (one exception, next) taken only when every higher rung is genuinely unreachable, converted up the ladder as soon as one becomes reachable.

A rule of absence (the repository is agnostic of X) has no rung 2, since a test for it must name X, so it lands at rung 1 or, by design and not as a debt, at rung 3.

The test for whatever ships: if a new member of the failure class appears tomorrow, is it impossible to build (rung 1), stopped in CI (rung 2), caught by a loaded rule (rung 3), or silent, with no rung held?

A runtime guard that fails loudly but late, after shipping, is an instance fix, not a rung.

The ladder stands on a floor: whether a failure earns a guard is a judgment weighed per scenario (reproduction, cause, how often normal operation produces the trigger, the guard's cost and home). Normal operation is what the project's operating envelope line declares.

Two constraints hold: a fixture reproduces an observed failure, and the guard lives where the condition lives, never a local stand-in for a condition elsewhere. An unreproduced incident with unknown cause is recorded, never guarded.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill never-twice
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/never-twice -g
```

## What It Does

- **Starts with the floor's judgment:**
  - A failure that passes it climbs the ladder, with the guard where the condition lives and no local stand-in for a condition elsewhere
  - One that does not is repaired and recorded (where seen, what observed)
  - An unclear call goes to the user, never built quietly or dropped silently
  - A state nothing inside the project's operating envelope produces in ordinary use gets no guard, test, or row, and a missing line is the user's question, never a guess
- Names the failure class in one sentence. If it cannot be named, it is not a class yet
- Finds the substrate that admits new members: convention-synced artifacts, strings where closed sets belong, state kept in prose, hand-typed rituals
- Climbs as close to rung 1 as the task allows and ships it, proposing a test or structure of a kind the task did not ask for and building it only on the owner's word. A lower-rung fallback ships only with the more durable rung's gap named and tracked, and a rule of absence at rung 3 has none
- Audits every deletion of a rule, guard, or check (Chesterton's Fence): each maps to a successor covering its class or a deliberate cut with its reason recorded in the change, or nothing lands
- Pairs with [`/rubber-duck-review`](../rubber-duck-review/): its Review Criteria join every second-opinion pass. They ask which rung a fix sits on and whether a more durable rung was reachable
- Hands type-level mechanics (closed unions, branded types, typestate) to [`/no-invalid-states`](../no-invalid-states/)

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app integrations can be added later without moving the skill.
