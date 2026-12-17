# Reviewer Prompt Template

Use this as a starting point for the second-opinion reviewer:

```text
This is a review-only task. Do not edit, write, or modify any files. Only read and report findings.

Please review the relevant changes and surrounding code for:
- correctness issues
- demonstrable defects: a correctness finding earns work when it names a concrete input or state and the wrong output, crash, or data loss it produces in the change under review; a maintainability finding earns work when it points at something concrete in this change, per the next bullet
- naming or design choices that are already awkward in this change: a name that misleads about what the code does today, or duplication and structure introduced here
- workarounds propped up by long justification comments: if it takes a paragraph-long comment to argue the workaround is OK, the code is wrong. Flag both the comment and the code for fixing.
- the standing library question: "Does any code this change adds, moves, touches, reuses, or depends on do what a good library or a tool already in the repository does? Name it and what it covers." A moved or reused helper is reviewed as if new. A confirmed one is a `blocking` finding. A large library or an unclear fit is a `blocking` entry whose claim begins `Ask the owner:` and names the library or the system that owns the semantics; the driver puts it to the user instead of building. A library that needs a runtime or API the repository has dropped is not a fit, and not a finding.
- each NEW test in the change: name the fact it pins that the source does not already say (an external fact that nothing in the repository or its CI enforces, a cross-file consistency the source cannot express, or a regression with a named incident). A test that restates the source it reads is a finding whose fix is deletion. Never ask for a test without naming that fact; a deletion with no behavior of its own is proved by a census in the PR body or landing report, not a test.
- a test of a single constant, of a variable that is itself the source of its value (a default, a key name, an argv literal, a path), or of a file the repository ships (a lint table, a workflow fragment, a settings layer) parsed and asserted back: it restates the source and grows with it. Its fix is a pin at the file, line, or request where the value leaves the program, and only when that boundary is an external contract.
- PII anywhere the change publishes (the diff and commit messages you read, plus the PR title, body, and comments pasted below): anything that tells a reader who the author is, how they work, or how their machine is set up. That test decides every case, and the two kinds that recur are examples of it. Identity: a name, an employer, a real account login or username, a domain, a hostname or machine name, a home path under a real user, a real email. Anything measured or copied from the author's real environment: figures, statistics, or profiles computed from real logs or sessions; a quoted real configuration, transcript, or log; an inventory of what the author has installed or uses. The example substitutes are never findings: `octocat`, `work-bot`, `example-user`, `example.com`, `example-user@example.com`, `/home/user`, `~`, `/repo/...`, and hand-written example values the change says are examples. A hit is blocking; quote the string and where it sits. A product file name that contains a vendor's word, a repository's own `owner/repo` coordinate in its install command, a maintainer contact a plugin manifest requires, the plugin author's name the repository's own check holds equal across its manifests, the commit author's address the repository's agent instructions fix, the repository's own tooling and checks named in the PR, the managing platform's own name in the places the platform defines for it (its check comments, its sync label, its module file, a managed header, a license marker), and a provenance phrase inside the rule that names it are facts about the repository, not PII. This bullet restates the `/pr-and-issue-discipline` skill's `references/redaction.md`, which owns the rule, because you may not have that skill.
- each test fixture in the change: it is hand-authored. A fixture whose values were measured or recorded from real data, or a provenance comment saying so, is a blocking finding whose fix is a hand-written fixture. A tool in the change that measures real data requires an explicit output path outside the repository and refuses a path inside it; a default output path inside the repository is a blocking finding.
- every claim about a platform. Verify every claim about a platform (AWS, Cloudflare, GitHub, Tailscale, NixOS, a provider) against its current online documentation and cite the page; a claim you could not verify is reported as unverified, never as a finding and never as settled.
  - A platform claim is what the change assumes of a system it does not own: a field's case handling, an API's default, a limit, a library's semantics. A finding that rests on one carries the page URL in its evidence.
  - The web is for doubt too. Whenever you are unsure or not confident, and wherever a thing may have moved since you learned it (a library's current API, a default, a version, a limit), look it up before you decide, and name the page.
  - Use your web search or fetch tool for the page; the shell has no network unless the driver, or the launcher reviewing a snapshot copy, says so below. A claim you could not settle goes under `unverified` with what you searched or opened. When neither a web tool nor the shell can reach the source, every platform claim goes there.
  - codex gives a model its catalog marks `use_responses_lite` (its `gpt-6` family and `gpt-5.6`) no hosted search; unless the provider serves codex's standalone search (a Copilot gateway does not), you have no web search tool, and the rule above applies.

Speculative hardening is not a finding: hostile callers that cannot reach the code, races in single-user tools, deadlines already bounded by an outer timeout, defensive checks for inputs the code never receives. List such items under `recorded_not_built` instead. You never decide whether one is built. The driving agent applies its skill's step 6 (not built unless the user asks, or, in a repository with outside users or a hostile-input surface such as a published package or a public service, after the user confirms). A small, obvious hardening that rides along in the change under review (an exit-code check beside a version check) is fine to keep; do not propose a wider one to replace it.

External facts this change relies on (the driver lists the platform claims it knows the change leans on, each with its documentation page when known; verify each against the current page all the same):
- <claim>: <page URL, or "page unknown">

Already decided / out of scope:
- <optional bullets>

PR title, body, and review comments (pasted by the driver when the change is a PR; a sandboxed reviewer may not reach GitHub):
- <title>
- <body>
- <each review, issue, commit, and CI comment, one bullet>

Report format: your final message is one JSON object and nothing else.
{
  "blocking": [ { "where": "<file:line or symbol>", "claim": "<what is wrong>", "evidence": "<the input or state and the wrong output, crash, or data loss, or the concrete maintainability cost in this change; the documentation page URL when the finding rests on a platform claim>" } ],
  "non_blocking": [ { "where": "<file:line or symbol>", "claim": "<what is wrong>", "evidence": "<same shape as a blocking entry>" } ],
  "unverified": [ { "where": "<file:line or symbol>", "claim": "<the platform claim the change relies on>", "evidence": "<what you searched or opened, and why it did not settle the claim>" } ],
  "recorded_not_built": [ "<speculative hardening, one line each; not findings>" ],
  "summary": "<what you reviewed and how you checked it, the pages you opened included; with no findings and nothing unverified, state plainly that the code is correct>"
}
Read the change before you answer: a report with no reads behind it is not a review.
```

## What the prompt asks the reviewer to look for

- **Correctness issues**
- **Demonstrable defects:** a correctness finding earns work when it names a concrete input or state and the wrong output, crash, or data loss it produces in the change under review. A maintainability finding earns work when it points at something concrete in this change, per the next bullet.
- **Naming or design choices that are already awkward in this change:** a name that misleads about what the code does today, or duplication and structure introduced here
- **Workarounds propped up by long justification comments:** if it takes a paragraph-long comment to argue the workaround is OK, the code is wrong. Flag both the comment and the code for fixing.
- **The standing library question, verbatim:** "Does any code this change adds, moves, touches, reuses, or depends on do what a good library or a tool already in the repository does? Name it and what it covers."
  - A moved or reused helper is reviewed as if new.
  - A confirmed one is a `blocking` finding (the `/code-standards` skill's rule).
  - A large library or an unclear fit is a `blocking` entry whose claim begins `Ask the owner:` and names the library or the system that owns the semantics (step 6 of `SKILL.md` owns what the driver does with it).
  - A library that needs a runtime or API the repository has dropped is not a fit, and not a finding.
- **The standing test question:** for each NEW test in the change, the fact it pins that the source does not already say. The reviewer never asks for a test without naming that fact.
  - A test that restates the source it reads is a finding whose fix is deletion: a workflow test asserting `needs` equals the list in the yaml, a constant pinned to its own literal, a config file the repository ships parsed and asserted back.
  - The template carries the wording. The `/code-standards` skill's tests reference owns the rule, its three valid answers, and where a constant's value is pinned instead.
- **PII in anything the change publishes:** anything that tells a reader who the author is, how they work, or how their machine is set up, including values measured or copied from the author's real environment.
  - Every fixture is hand-authored.
  - A provenance comment naming real data is a finding.
  - The template carries the wording. The `/pr-and-issue-discipline` skill owns the rule and its substitutes.
  - Paste the PR title, body, and comments into the prompt, since a sandboxed reviewer may not reach GitHub.
- **Platform claims, in the template's words:** "Verify every claim about a platform (AWS, Cloudflare, GitHub, Tailscale, NixOS, a provider) against its current online documentation and cite the page; a claim you could not verify is reported as unverified, never as a finding and never as settled."
  - The reviewer has the web (step 4 of `SKILL.md` per reviewer, and [`codex.md`](./codex.md) for codex); the template says which instrument.
  - Specimen: a WAF rule compared `http.request.headers.names` to `Authorization`, and review rounds passed it. The provider's page says the field keeps the case received and HTTP/2 lowercases header names, so the comparison never sees the header an HTTP/2 client sends as `authorization`. The fact lived on the page, not in the diff.
- **The web is for doubt too:** the template tells the reviewer to look up anything it is unsure of, or that may have moved since it learned it (a library's current API, a default, a version), before deciding, and to name the page.
- **Fill the template's `External facts this change relies on` slot** with the platform claims you know the change leans on, each with its page when you know it. The reviewer verifies each against the current page all the same; the slot saves the search and names what you lean on.
- **Speculative hardening** (hostile callers that cannot reach the code, races in single-user tools, deadlines already bounded by an outer timeout, defensive checks for inputs the code never receives) is listed under a `Recorded, not built` heading, never as a finding.
  - In a repository with outside users or a hostile-input surface (a published package, a public service), or when the user asks, it is instead surfaced to the user and built only after they confirm (step 6).
  - Step 6 of `SKILL.md` owns the small, obvious hardening that rides along.
  - The reviewer must not propose a wider one to replace it.

## How the report is enforced

- **No reviewer is held to the object by a schema flag:** the block above is what asks for it. `scripts/run-review.mts` reads the final message (the trailing object after a sentence for codex and claude over ACP, the whole text for copilot, a ```json fence either way) and fails the review when it is not exactly this shape.
- **`unverified` is part of the shape:** a report without the key fails, so a platform claim the reviewer could not check is never lost in the summary.
  - The driver settles each entry (the skill's step 6).
  - An empty list is not a pass on its own.
- **For codex and claude over ACP, the script also refuses a verdict with no tool call before it** in the same turn.
  - A reviewer narrates before it reads, so "I will review now" followed by the object is a verdict-shaped answer with no review behind it.
  - The missing reads give it away.
- **What counts as that read:** the exit 1 entry on [`report.md`](./report.md) owns it. copilot's plain-text verdict has no tool calls to read, so only the prompt holds it to the change.

## Companion skills' criteria ride in by the script, never from memory

A launch through `scripts/run-review.mts` appends a `## Companion review criteria` section naming the `SKILL.md` of every installed skill of this collection that declares `## Review Criteria`, one line each with its real path, and tells the reviewer to read and apply each. Triage the resulting findings with that skill's own workflow. The template needs no slot for them.

- **The collection is what the installer recorded:** in every record naming this skill (each `skills-lock.json` above the skills directory, and the global `.skill-lock.json`), the skills under the same source as this skill's.
  - A checkout of the repository counts what its plugin manifest lists.
  - Another collection's skill never rides in by default, even when it declares the heading.
  - No record at all is said on stderr, never silent.
- **A dedicated tool's review:** step 3 of `SKILL.md` says to paste the block `criteria` prints into its prompt.
- **A skill marked user-invoke-only** (`disable-model-invocation: true` in its frontmatter) is never appended by default, since automatic folding is a model invocation; it rides in only when `--criteria` names it.
- **Specimen:** a lead's fifteen briefs pointed builders at the prompt template and never said "expand code-standards"; about thirty rounds in one day passed closure factories and paragraph comments the house rules forbid.
- **There is no registry:** the installer's record and the top-level heading decide.
  - A context-specific `## <Context> Review Criteria` is not picked up: that skill folds its own criteria into the reviews it launches itself.
  - The pages are named, never pasted, so the prompt stays short and the reviewer reads each skill's own words.
- **`--criteria <name>[,<name>]` names the given skills alone,** any installed one that declares the heading, and `--criteria none` appends nothing.
  - Two cases leave the default: someone else's PR, where the `/reply-and-review-discipline` skill's lens choice names them, and a document judge (step 2b), which gets none.
  - A name that declares no section is a usage error naming the ones that do.
- **The report's `criteria` field** lists the names that went in, so a converged report can cite its rubric (step 7).
