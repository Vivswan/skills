# Comment Standards: Full Detail

A comment is written for humans and agents, and a human reads it first. It carries only what the code cannot show, in a shape a reader takes in one pass. The code is the single source of truth.

The shape of a comment's sentences and paragraphs follows the `/working-text` skill; its order (tell, then show) and what it may contain stay this file's rule.

## What a good comment carries

Only what the code cannot show. The kinds:

- The reason a choice was made when the obvious choice was rejected.
- An invariant another file relies on, naming that file.
- An external system's quirk, with what breaks without the workaround.
- A consequence of changing the line that is not visible here.
- The one input that motivated a guard.

Never a comment: what the code does, its types, its control flow, its history, the rejected alternatives, the derivation. History, alternatives, and derivations belong in the commit message. What another function does belongs in that function's own comment.

## Tell first, then show

- **The tell.** One or two sentences say what the code cannot show. That is the whole comment when nothing more is needed.
- **One fact per sentence, one sentence per line** (a long sentence wraps).
  - A reason rides with its fact once (`X, so Y`, `Y because X`).
  - A second link, another `so`, a `because` after it, or a semicolon, is a chain: split it into lines, or cut it.
  - Unsure whether to split or cut: cut.
- **The show.** A block follows only when it shows the fact faster.
  - An arrow flow for a sequence (`re-derive -> read credentials -> re-derive again -> must match`).
  - Aligned rows for facts that share a shape (`input  -> outcome`).
  - Nothing else is mandated.
- **Combine as the spot needs.**
  - A blank comment line separates groups when there are more than a tell and its block.
  - One carrier per point: rows followed by prose re-explaining them mean the rows failed.
- **Uniform shape is the wall.**
  - A paragraph fails, and so does every fact as its own line with nothing shown, however true each line is.
  - The tell is one or two sentences, and past that a fact is shown or cut.
- **A paragraph that has grown** holds narration (delete it) or a workaround defense (fix the code, not the comment).
- **No limits here:** length and width caps, where a repository has them, belong to its own lint or file-size check, not to this rule.
- **Never pack prose to fit a cap.**
  - A wall under the cap is worse than the original, and a marker on a packed block is the worst of both.
  - Cut honestly, and a block still over the cap after that is reported to the user, or to the lead agent when one briefed you.

## On a variable, field, or constant

Most variables, fields, and constants carry no comment at all: the first rule of this page decides whether one exists. These rules decide its shape once it does.

The comment on a variable, a field, or a constant is one line above the item, never more. What needs a second line goes into the name, or into a short tell above the group the item belongs to.

Commented all or none: once one field of a record (an interface, a class, a struct, a dataclass) or one constant of a block carries a comment, every field of that record and every constant of that block carries one. A half-commented record reads as a hodgepodge; uniform, it reads once.

How the item is spaced is the shape rule in `shape.md`, Members stand alone. A method's doc comment is a function's: `shape.md`, Typed, documented, public.

Specimen: the record behind one site's footer animation. One three-line comment covering three fields, four fields bare, and most members running together.

```ts
interface Network {
  /** The links, one segment each, with their own alpha in the fourth colour component. */
  readonly lines: THREE.LineSegments;

  /** Each point's home on the plane as (u, v) in system units, its small lift off the plane, and its place this
   * frame: the home carried off by the pointer's motion. The points draw at their places; the links are found by the
   * homes, so they hold and stretch with their points. */
  readonly homes: Float32Array;

  readonly lift: Float32Array;
  readonly places: Float32Array;
  /** The plane's basis and its centre, from the closing camera's stance. */
  readonly right: THREE.Vector3;
  readonly up: THREE.Vector3;
  readonly center: THREE.Vector3;
```

```ts
interface Network {
  /** The links, one segment each, with their own alpha in the fourth colour component. */
  readonly lines: THREE.LineSegments;

  /** Each point's home on the plane as (u, v) in system units. */
  readonly homes: Float32Array;

  /** Each point's small lift off the plane. */
  readonly lift: Float32Array;

  /** Each point's place this frame: its home, carried off by the pointer's motion. */
  readonly places: Float32Array;

  /** The plane's right axis, from the closing camera's stance. */
  readonly right: THREE.Vector3;

  /** The plane's up axis, from the same stance. */
  readonly up: THREE.Vector3;

  /** The plane's centre, from the same stance. */
  readonly center: THREE.Vector3;
```

The three-line comment was three fields' comments. Each went to its field, and the two facts the code shows (the links are built from the homes and stretch with them, the points draw at their places) went.

The same file's constants block had a five-line comment over three constants, a group's tell merged into its first constant's comment, and bare constants among commented ones: the tell went on its own line above the group, and every constant got one line.

## Combinations

The carrier follows the fact at that spot. Real-shaped examples, tell first in each.

**A quoted literal with an arrow note,** when the comment explains a log line or wire format the code matches.

```ts
// The report is built before any request fails, so the last line is the one still waiting.
//   Fetching from:: "https://<host>/v1/model/info"    <- last line, no answer yet
```

**A value example,** for a transformation or a threshold change.

```ts
// Servers send the model list in three spellings.
// Callers only ever compare the normalized form.
//   "GPT-4o", "gpt_4o", "gpt-4o " -> "gpt-4o"
```

**A pointer,** for a cross-file invariant. The other file holds the detail, so nothing is restated.

```ts
// template/scripts/self-build.mts owns this block.
// scripts/smoke-checks.mts holds every skill script's copy equal to it.
```

**Inputs with outcomes,** for a guard with several motivating inputs.

```ts
// Registration replies arrived in all of these shapes in one week, so the guard names each.
//   []            -> no models, keep the old list
//   null          -> broken read, retry
//   {models: []}  -> empty on purpose, clear the list
```

**The tell alone,** when one sentence is the whole comment.

```ts
// Lowercase before comparing: GitHub returns SUCCESS, the fixtures use success.
```

**A flow with a closing sentence,** when a guarantee holds after the sequence.

```ts
// The editor's definition may be stale, so credentials attach only to a freshly derived one.
//   re-derive from setting -> read credentials -> re-derive again -> whole descriptor must match
// Guaranteed after that: same label, same endpoint, same origin.
```

**A `SAFETY:` tell on an unsafe block:** the invariant the operation depends on and the line that established it. The safe-API rule for the block itself is the `/no-invalid-states` skill's Rust reference.

```rust
let slot = self.ptr.wrapping_add(self.len);
// SAFETY: the grow above leaves len < cap, so slot is inside the buffer this
// struct owns and no value is stored there yet.
unsafe { slot.write(value) };
```

## The test

Before writing or keeping a comment, ask two questions:

1. What does this say that the code does not?
2. Could a tired human read it in one pass?

Fail either: rewrite or delete. Unsure which: delete.

A wholly redundant comment is deleted, not compressed. A comment that buries one real constraint in narration keeps only the constraint.

After compressing, check each remaining fact against the code. Shorter is never allowed to be less true (one rewrite turned "can overstate" into "overstates").

## Specimens

Real blocks, before and after.

**A stack of one-fact sentences, to tell then rows.** Eight lines, each true, each its own sentence: a wall read in lines.

```ts
/**
 * This is the ONE "entry uses this credential field" judgment, mirroring parseGroupConfiguration.
 * This judges the ENTRY alone, so a caller with just a value's existence errs toward "uses it".
 * narrowVirtualKey also drops a header-value-illegal virtual key, which needs the value in hand.
 * The wire narrowing still drops what cannot ride, so consumers gate refusals, never the send.
 * resolveOwnedSecrets' refusals gate the secretsMismatched skip, usage probe, and MCP's resolve.
 * A resolved Authorization-named header skips the OAuth exchange.
 * A resolved X-API-Key-named header owns that carrier.
 * The entry cannot show a value resolving, so a declared header lowers no other field's judgment.
 */
```

```ts
/**
 * The ONE "entry uses this credential field" judgment, read from the ENTRY alone.
 * Wire narrowing still drops what cannot ride, so consumers gate refusals, never the send.
 *
 * only a value's existence known       -> errs toward "uses it"
 * Authorization-named header resolved  -> skips the OAuth exchange
 * X-API-Key-named header resolved      -> owns that carrier
 * declared header, value unknown       -> lowers no other field's judgment
 */
```

Two lines described what other functions do. Their own comments carry that. Four facts shared a shape (what is known of the entry, the judgment) and became rows.

**Three facts chained in one sentence, deleted.** One line in a network policy file. Its owner read it twice and rejected it as convoluted and not needed.

```jsonc
// Nothing else names tag:tv or tag:iot, so they get no other Service and no ssh; a TV carries both tags.
```

```jsonc
// (nothing: the comment is removed)
```

A `so` and a semicolon chained three facts. The owner found none of the three worth keeping, so the line went whole rather than being split into three.

**Narrated control flow, deleted.** Every sentence described a branch the function body shows. Nothing here was a reason, an invariant, or a quirk.

```ts
/**
 * Parse a reply into title and description. Noise-only lines never hold or
 * block the title. The title label may sit on any of the first
 * TITLE_SCAN_LINES content lines (preamble before it is dropped unless it
 * carries the description); a blank labeled title takes the following content
 * line. Without a title label, the first content line is the title.
 * Everything after the title is the description, with a description label
 * stripped only when it is the remainder's first content line - later
 * label-looking lines are content and are kept. A title that still came out
 * blank takes the description's first line. A blank description is
 * `undefined`; no usable title at all is the empty variant.
 */
```

```ts
// (nothing: the comment is removed. The signature and body carry all of it)
```

**A wrapped paragraph, to tell then rows.** From one repository's test launcher.

```ts
// A run of zero tests must fail HOWEVER it was reached: bun exits 1 when no
// test file matches, but exits 0 with "Ran 0 tests" for --pass-with-no-tests
// and for --only with no .only test - a vacuous green from a test launcher.
// ANSI color sequences are stripped first (under FORCE_COLOR bun wraps the
// summary's timing bracket in SGR codes, which would hide a genuine summary
// and fail a passing run). The match is anchored to a full line-start
// summary with bun's timing suffix, and the LAST one wins: bun echoes CLI
// values mid-line in its own diagnostics (-t "Ran 1 test across 1 file. [x]"
// appears inside an "error: regex ..." line), so an unanchored search could
// be spoofed into seeing tests that never ran. A missing summary on exit 0
// fails too, so a bun wording change breaks loudly here instead of silently
// disarming the guard.
```

```ts
// bun exits 0 with "Ran 0 tests" under --pass-with-no-tests and --only, so a zero-test run must fail here.
// The summary match is anchored at a line start: bun echoes CLI values mid-line ("Ran 1 test across 1 file. [x]" inside an error line).
//
// FORCE_COLOR wraps the timing bracket in SGR codes  -> stripped first, or a green run would fail
// several anchored summaries                         -> the LAST is the run's
// no summary on exit 0                               -> fails, so a bun wording change breaks loudly
```

The two sentences carry why the guard exists and why the match is anchored. The three rows pair each hazard with its handling.

## No comment-justified workarounds

If it takes a paragraph-long comment to justify why a workaround is OK, the code is wrong. Fix the code, even when that takes a bigger refactor (see `references/design.md`, Maintainability Over Effort).

A long rationalizing comment is the smell that a cleaner design exists. Adopt it outright and delete the old path rather than shimming around it. A comment documenting a genuinely external, unavoidable constraint is fine, in the shape above.

## No TODO comments, ever

A TODO/FIXME/XXX/HACK marker is deferred work hiding in the code: either DO the work in the same change, or SURFACE it to the user (a task, an escalation in the completion signal). Never park it in a comment. Sweeps treat existing TODO markers as work items to resolve or surface, not text to compress.

## No planning references in code

Code and comments never reference planning artifacts: work-package names, spike part numbers, plan codenames, audit finding numbers, or "temporary per plan" markers. Plan-internal labels are meaningless to future readers.

Comments describe purpose and constraints, not where the code came from. Commit messages may reference the change itself but not internal plan codenames.

## How to apply

- **Writing or keeping a comment:**
  - **Run the two-question test** before writing a comment and before keeping one you meet.
  - **Shape every comment you keep:** tell, one fact per sentence, then show only when a block is faster.
  - **On a variable, field, or constant:** one line above it, and the record or block commented throughout or not at all.
  - **Between entries (list items, fields, cases):** a comment gets a blank line before it, so it opens the entry below instead of trailing the one above. First ask whether the comment is needed at all.
  - **Redesign around a defended hack.** Treat any multi-line comment defending a hack, special case, or fragile assumption as a signal to redesign that code until the comment becomes unnecessary.
- **Run these checks explicitly** in every pre-commit review pass (see the `/rubber-duck-review` skill).
- **Hand a subagent that writes or sweeps comments this file** and the SKILL.md section by path, and tell it to read both first.
  - Never a paraphrase: a briefing agent's paraphrase is where the rule inverts.
  - One such paraphrase read "prefer one dense paragraph over bullets", and six agents produced packed walls of text with markers on top.
- **When sweeping a whole repo,** skip generated files and symlinked files.
