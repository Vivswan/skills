<!-- /pr-and-issue-discipline shape: existing behavior change or bug fix.
Copy the part above the horizontal rule into .github/PULL_REQUEST_TEMPLATE/. The comments vanish when the body renders.
Use it when something runs and its output or its flow moved. The filled example sits under the rule at the end. -->

## Before

<!-- the flow as it ran: plain ASCII, arrows between steps, a branch on its own indented line. Only when the flow moved -->

```text
step -> step -> step
```

<!-- the real capture, complete enough to stand alone, only when it changed: a command and its output, or, for a config, the lines as sed -n prints them. A page change is shown, never dumped: whatever reads best, a table, a flow, or the changed sentence quoted -->

```text
$ command
output as it was
```

## After

<!-- the same order: the flow as it runs now, then the real capture now. Each block only when that facet moved -->

```text
step -> step -> branch? -> yes: step
                        -> no:  step
```

```text
$ command
output as it is now
```

## How

<!-- 3 to 6 bullets, one sentence each, about 15 words, a bold lead-in. The mechanism, never the flow again.
When the diff touches a library-shaped category, the last bullet is **Library:** package, covers what
(or: searched where; none fits because) -->

- **...**
- **...**
- **...**

## Proof

<!-- 2 to 4 bullets: focused tests or stable checks, latest totals only. Never one line per review round -->

- **Tests:** ...
- **Gate:** ...

<details>
<summary>Technical details</summary>

<!-- one fact per line, for a bot reviewer or the next agent. Nothing part one already says.
In a release-please repository the commit-override block is the last element here.
Delete this section when there is no such detail. -->

- **...**

</details>

---

Above the rule is the template. Its rules are the comments, read raw or in the PR edit box.

When neither the capture nor the flow moved (a pure refactor), the opening is one section, `## What this changes`, with the block that shows it, and the two state sections go.

Filled, from a sweep script whose probe killed agents mid-build:

````markdown
## Before

```text
probe start -> fixed 120s -> timeout -> agent marked dead (mid-build)
```

```text
$ bun run check
scripts/sweep.mts: probe timed out after 120s; agent marked dead (it was mid-build)
```

## After

```text
probe start -> 120s up -> build lock held? -> yes: extend to 300s -> live verdict
                                           -> no:  120s verdict
```

```text
$ bun run check
scripts/sweep.mts: probe extended 120s -> 300s while the build lock is held; agent alive
```

## How

- **The lock read is one non-blocking `flock` probe,** so an unheld lock costs nothing.
- **The verdict is written once,** after the extension decides, so a caller never sees dead then
  alive.
- **Library:** the runtime's own one-call file lock, covers the build lock.

## Proof

- **Tests:** 34 green (2 new).
- **Gate:** `bun run check` green.

<details>
<summary>Technical details</summary>

- **Reviewer note (Copilot):** the 300s ceiling is a constant in `scripts/sweep.mts`, not a flag.
- **Refused: `--probe-ceiling`.** No second caller exists.
- **Proof detail:** one new test pins the extension while the lock is held, the other the plain
  120s verdict without it.
- **Files:** `scripts/sweep.mts` (the probe), `tests/skills/orchestrator-mode/sweep.test.ts`
  (the two cases).

BEGIN_COMMIT_OVERRIDE
fix(sweep)!: extend the probe while the build lock is held

BREAKING CHANGE: `--probe-timeout` is gone. The probe extends itself while the build lock is held.
The dead verdict can take up to 300s instead of 120s. Callers that raced it must re-read.
END_COMMIT_OVERRIDE

</details>
````

The block closing the details section is the commit-override rule at work ([`release-please.md`](release-please.md)): this specimen's merge carries two breaks, so one `BREAKING CHANGE` footer lists them on two lines.

## Specimens: a page change

A page prints nothing itself, so show whatever fits the change. When the page changes what a tool prints, the tool's real output belongs too.

Four PRs from this repository, each fitting a different kind of change:

- **One sentence** ([#533]): the sentence as it was and as it is.
- **A rule across several pages** ([#525]): a flow, a table of each change with its page, and one sentence quoted.
- **What a page tells a tool to print** ([#523]): the flow, a table of each page's change, and one real output line.
- **A page cut down and reorganized** ([#534]): its size before and after, and where each rule moved.

They are specimens, not a menu: pick by the change in front of you.

[#533]: https://github.com/Vivswan/skills/pull/533
[#525]: https://github.com/Vivswan/skills/pull/525
[#523]: https://github.com/Vivswan/skills/pull/523
[#534]: https://github.com/Vivswan/skills/pull/534
