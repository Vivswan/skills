# Reviewer Prompt Template

The driver copies the block below into the prompt file and fills its four slots. `scripts/run-review.mts` names the house rules after it (the last section of this page).

```text
This is a review-only task. Do not edit, write, or modify any files. Only read and report findings.

Review the change and the code around it. A finding earns work only when it points at something concrete in this change:
- Correctness: name the state, who produces it in ordinary use inside the operating envelope below, and the wrong output, crash, or data loss it produces. A constructed reproduction shows what happens, not how the product gets there.
- Design: a name that misleads about what the code does today, or duplication or structure this change introduces.
- House rules: when a "Companion review criteria" section follows, read each page it names and apply its Review Criteria.
  - The library question, the test questions, the comment rules, and the PII rule live there.
  - These are blocking whatever the page calls them: a confirmed library match, a PII hit, a fixture recorded from real data or a comment saying so, and a tool that measures real data with its default output inside the repository.
  - For each new test in the change, name the fact it pins that the source does not already say. Never ask for a test without naming that fact.
- Platform claims: what the change assumes of a system it does not own (a field's case handling, an API's default, a limit, a library's semantics).
  - Verify each against the platform's current documentation, and put the page URL in the finding's evidence.
  - Look up anything you are unsure of, or that may have moved since you learned it (a library's current API, a default, a version), before you decide. Name the page.
  - Use your web search or fetch tool. The shell has no network unless the driver, or the launcher reviewing a snapshot copy, says so below.
  - A claim you could not settle goes under "unverified" with what you searched or opened, never under the findings. With no web tool and no shell network, every platform claim goes there.

A question only the owner can settle (a large library, an unclear fit, a system that owns the semantics, a condition the operating envelope does not settle) is a "blocking" entry whose claim begins "Ask the owner:".

The product's operating envelope, who runs it, whose data reaches it, what runs beside it, and what it can damage:
- <the Operating envelope line from the repository's agent instructions>
A state nothing inside it produces in ordinary use is no finding, whatever damage you can construct: no entry in any list, no test, no refusal to ask for. End the summary with one sentence naming the conditions you set aside (adversarial input, filesystem stress), never the inputs. A condition the line does not settle is one "Ask the owner:" entry naming the condition and your recommended answer, once per family.

Speculative hardening inside the envelope is not a finding. It goes under "recorded_not_built":
- a deadline an outer timeout already bounds
- a bound behind a bound the change already carries
- a retry around a call whose failure the caller already reports
The driver decides whether it is built, never you. A small hardening the change already carries (an exit-code check beside a version check) stays. Do not propose a wider one.

External facts this change relies on (the driver's list, each with its page when known). Verify each against the current page all the same:
- <claim>: <page URL, or "page unknown">

Already decided / out of scope:
- <optional bullets>

PR title, body, and comments (pasted by the driver when the change is a PR, since a sandboxed reviewer may not reach GitHub):
- <title>
- <body>
- <each review, issue, commit, and CI comment, one bullet>

Report format: your final message is one JSON object and nothing else.
{
  "blocking": [
    {
      "where": "<file:line or symbol>",
      "claim": "<what is wrong>",
      "evidence": "<the input or state and what goes wrong, or the concrete cost in this change, with the page URL when it rests on a platform claim>"
    }
  ],
  "non_blocking": [ { "where": "...", "claim": "...", "evidence": "<as in a blocking entry>" } ],
  "unverified": [
    {
      "where": "<file:line or symbol>",
      "claim": "<the platform claim the change relies on>",
      "evidence": "<what you searched or opened, and why it did not settle the claim>"
    }
  ],
  "recorded_not_built": [ "<speculative hardening, one line each, not findings>" ],
  "summary": "<what you reviewed and how you checked it, pages opened included. With nothing found and nothing unverified, say plainly that the code is correct.>"
}
Read the change before you answer: a report with no reads behind it is not a review.
```

## Filling the template

- **External facts:** the platform claims you know the change leans on, each with its page when you know it. The reviewer still verifies each, so the slot saves a search and names what you lean on.
- **The operating envelope:** the project's line, copied from its agent instructions file, the nearest one to the changed files. The `/never-twice` skill's floor owns what it means and the four shapes to offer.
  - No line is one question to the user before the launch, never a guess.
  - The answer lands in that file in the same change when the change is the driver's own, and in the prompt alone for a review of someone else's PR.
- **Already decided / out of scope:** what the user declined or reverted in this thread, so the reviewer stops re-raising it.
- **PR text:** the title, the body, and every review, issue, commit, and CI comment, when the change is a PR. A sandboxed reviewer may not reach GitHub, and the PII criteria read this text too.
- **The house rules are never pasted:** the launcher names their pages (the last section), so the template stays short and each rule keeps one owner.
- **The web per reviewer:** step 4 of [`SKILL.md`](../SKILL.md#4-run-the-reviewer) says which instrument each reviewer has, and [`codex.md`](./codex.md) owns codex's search and its snapshot copy.
- **Why the platform-claims bullet exists:** a WAF rule compared `http.request.headers.names` to `Authorization`, and review rounds passed it.
  - The provider's page says the field keeps the case received, and HTTP/2 lowercases header names.
  - So the comparison never saw the header an HTTP/2 client sends as `authorization`. The fact lived on the page, not in the diff.

## How the report is enforced

- **No reviewer is held to the object by a schema flag:** the block above is what asks for it.
  - `scripts/run-review.mts` reads the final message and fails the review when it is not exactly this shape.
  - It reads the trailing object after a sentence for codex and claude over ACP, the whole text for copilot, and a `json` code fence either way.
- **`unverified` is part of the shape:** a report without the key fails, so a platform claim the reviewer could not check is never lost in the summary.
  - The driver settles each entry (the skill's step 6).
  - An empty list is not a pass on its own.
- **For codex and claude over ACP, the script also refuses a verdict with no tool call before it** in the same turn.
  - A reviewer narrates before it reads, so "I will review now" followed by the object is a verdict-shaped answer with no review behind it.
  - The missing reads give it away.
- **What counts as that read:** the exit 1 entry on [`report.md`](./report.md) owns it. copilot's plain-text verdict has no tool calls to read, so only the prompt holds it to the change.
- **For codex and claude over ACP, each page the companion section names must be read first:** a page whose `## Review Criteria` lines never all appeared in a read's output fails the review, naming it. copilot's go unchecked, for the same reason.

## Companion skills' criteria ride in by the script, never from memory

A launch through `scripts/run-review.mts` appends a `## Companion review criteria` section to the prompt.

- **What it names:** the `SKILL.md` of every installed skill of this collection that declares `## Review Criteria`, one line each with its real path, and an instruction to read and apply each.
- **Triage:** a finding from a page goes through its owning skill's own workflow.
- **What rides in, by owner:**
  - The `/code-standards` skill: the library question, the test questions, the comment rules, real-data fixtures.
  - The `/pr-and-issue-discipline` skill: PII, with its `references/redaction.md` as the definition.
- **The collection is what the installer recorded:** in every record naming this skill (each `skills-lock.json` above the skills directory, and the global `.skill-lock.json`), the skills under the same source as this skill's.
  - A checkout of the repository counts what its plugin manifest lists.
  - Another collection's skill never rides in by default, even when it declares the heading.
  - No record at all is a `warning:` notice on a launch's stderr, and the `criteria` subcommand's `ok: no companion criteria` block, never silent.
- **A dedicated tool's review:** step 3 of `SKILL.md` says to paste the block `criteria` prints into its prompt.
- **A skill marked user-invoke-only** (`disable-model-invocation: true` in its frontmatter) is never appended by default, since automatic folding is a model invocation. It rides in only when `--criteria` names it.
- **Specimen:** a lead's fifteen briefs pointed builders at the prompt template and never said "expand code-standards"; about thirty rounds in one day passed closure factories and paragraph comments the house rules forbid.
- **There is no registry:** the installer's record and the top-level heading decide.
  - A context-specific `## <Context> Review Criteria` is not picked up: that skill folds its own criteria into the reviews it launches itself.
  - The pages are named, never pasted, so the prompt stays short and the reviewer reads each skill's own words.
- **`--criteria <name>[,<name>]` names the given skills alone,** any installed one that declares the heading, and `--criteria none` appends nothing.
  - Two cases leave the default: someone else's PR, where the `/reply-and-review-discipline` skill's lens choice names them, and a document judge (step 2b), which gets none.
  - A name that declares no section is a usage error naming the ones that do.
- **The report's `criteria` field** lists the names that went in, so a converged report can cite its rubric (step 7).
