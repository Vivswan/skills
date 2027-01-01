# Bot Comments

Companion to the babysit loop under [Babysit to Comment Convergence](../SKILL.md#babysit-to-comment-convergence) in `SKILL.md`. This page owns the advisory filter for bot comments and its outcomes, the toil budget for a recurring finding class, how a bot review is requested on a draft, and one round's specimens.

## The advisory filter

**Bot comments are advisory.** A non-human reviewer (Copilot code review, any review bot) follows a repository's review instructions inconsistently, and many repositories have none. So the author runs each bot comment through the filter those instructions would have applied: comment only on a defect you can demonstrate.

- **Earns a fix:** the comment names a state ordinary use inside the project's operating envelope produces, and the wrong output, crash, or data loss it causes in this diff. Fixed in the round.
- **A state outside the operating envelope:** a hostile caller the project's line says never reaches the code, a race in a tool whose line says one run at a time, an input the line says nobody hands it. Declined in one sentence, with no row, test, or refusal by name (the `/never-twice` skill's floor owns the line).
  - Every such comment is one finding class for the toil budget below.
- **Speculative hardening inside it:** "consider validating", "for robustness", a deadline an outer timeout already bounds. Declined in one sentence and recorded, not built (the `/rubber-duck-review` skill's step 6).

  A comment that names the state, who produces it in ordinary use inside the envelope, and the damage is the first bullet, whatever its wording.
- **Hand-rolls what a library does:** a comment naming the library or a tool already in the repository, and what it covers, earns the replacement in code the change adds, moves, touches, reuses, or depends on (the `/code-standards` skill).
  - One naming a system that owns the semantics, a large library, or an unclear fit goes to the owner and holds the PR, whatever the dependency weight.
  - A comment naming none of those is the next bullet.
- **Style, naming, or structure opinions** the repository's linter and formatter do not enforce, and rewording that says the same thing: declined in one sentence. An opinion the linter already reports is resolved without a reply, since the red check carries it.
- **A summary:** resolved, no reply. Praise and a restated diff are already step 2's case under [Babysit to Comment Convergence](../SKILL.md#babysit-to-comment-convergence).

The one-sentence decline IS the thread's convergence. The bot's summary verdict ("Changes recommended") is not a gate, and the bot never substitutes for the blocking review under [Companion Gates](../SKILL.md#companion-gates).

## Recurring finding classes

**Toil budget.** When rounds keep yielding one finding at a time, stop fixing instances one at a time. At the SECOND same-class round, the `/think-long-term` skill's questions come before the sweep: the class may be the design, and round ten is too late. Enumerate the recurring finding classes, sweep each whole class across the change in one pass, then resume the loop.

One 35-round convergence collapsed to a few batch sweeps once the finding classes were enumerated.

## Requesting a bot review on a draft

Bot reviews that do not fire automatically on drafts are requested explicitly (e.g. add Copilot as a reviewer on the draft, and prefer balanced or high reasoning where the repo exposes the setting). The path that registers every time is the GraphQL mutation with Copilot's bot id:

```bash
pr_id="$(gh pr view <n> --json id --jq .id)"
gh api graphql -f query='mutation($pr: ID!) {
  requestReviews(input: {pullRequestId: $pr, botIds: ["BOT_kgDOCnlnWA"], union: true}) {
    clientMutationId
  }
}' -f pr="$pr_id"
```

The REST reviewers endpoint is the fallback. It takes the login `Copilot`, exactly, and on some days answers 201 with an empty `requested_reviewers` and no timeline event, request after request; `copilot-pull-request-reviewer[bot]` always no-ops that way.

GraphQL `reviewRequests` hides a pending Copilot request either way, so the issue timeline is the only confirmation the request registered.

## One round in production

Production shape of one round:

- "empty manifest passes vacuously": valid. Fixed with a regression test in the same cycle.
- "script not wired into the docs": sequencing by design. Replied with the plan (a docs pass wires all scripts post-merge) and resolved.
- "symlink following": split. The leaf-fidelity half was fixed after confirming it empirically, and the escape half was declined with the recorded design rationale.
- **"verify the manifest's provenance before applying it"** from Copilot, on a script with one caller inside CI reading a file the same workflow wrote: declined as a state outside the operating envelope, since nobody else hands it that file.
  - Replied in one sentence and resolved.
  - The round's "Changes recommended" verdict held no merge.
- **"add a regression test"** on a deletion with no behavior of its own: declined.
  - The comment named no fact the test would pin that the source does not say (the `/code-standards` skill's review criteria for tests), and the body's census is the proof.
  - Replied with the rule and resolved.
