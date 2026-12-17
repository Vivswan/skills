---
name: natural-writing
description: Use when asked to humanize text, remove AI tells, check whether text reads as AI-generated, or draft prose that must not sound AI-written.
license: SEE LICENSE IN LICENSE.md
disable-model-invocation: true
metadata:
  author: Vivswan
---

# Natural writing

Produce prose that avoids the documented signs of AI writing, based on [Wikipedia:Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing). That page is a field guide for _detecting_ AI text. This skill inverts it into rules for _not producing_ those patterns.

One pattern alone can be fine. The goal is prose where the patterns don't cluster and nothing reads generated.

Scope: this skill is a guideline, not law. Skimmability for the reader outranks any style rule in it (short front-loaded paragraphs, no text blobs, examples first). Accuracy and reference-integrity rules always bind.

Where the destination repository's own documentation standard sanctions bold-label bullets, follow it. The bold and bullet cautions here apply to prose for external readers.

## When to apply

- "humanize this text" / "make this sound less like AI" / "remove the AI tells"
- "does this read as AI-generated?"
- Drafting or rewriting prose for readers outside the repository: articles, blog posts, reports, emails, announcements, PR descriptions
- Not repository documentation (READMEs, guides, reference pages): those are programmer-register pages for a documentation skill such as `/working-text`, where installed
- Any writing task where the user cares about tone, voice, or naturalness

## Source of truth

The catalog of signs changes over time (models change, and the community adds new tells). Prefer the live page, fall back to the bundled snapshot:

1. **Live:** fetch the Wikipedia page linked above and the four pages the catalog header lists.
   - Do it when auditing text for AI tells, when the user asks for a thorough pass, or when the bundled snapshot looks stale for the topic at hand.
   - Step 2 of "Maintaining the snapshot" below has the raw wikitext fetch.
2. **Snapshot:** [references/signs-catalog.md](references/signs-catalog.md) maps a distilled copy of the page and the subpages it points at, reorganized as writing rules on three pages.
   - Use it as the working checklist for every invocation.
   - It is enough when offline or for routine drafting.

Snapshot last synced: 2026-12-16, from page revision 1391844861 (2026-12-16T07:45:13Z). The catalog header lists the subpages read with it. See "Maintaining the snapshot" below for how to update it.

[references/words-to-avoid.md](references/words-to-avoid.md) lists the words and phrases the page flags, organized for scanning. The two grep commands for the mechanical checks are in [step 4](#4-self-review-pass) below.

The lists also ship as Vale rules in this skill's `vale/` folder (vocabulary, significance, formula phrases, trailing participles). The upstream catalog's [Vale styles](https://github.com/Vivswan/skills/blob/main/README.md#vale-styles) section shows the wiring.

## Workflow

### 1. Load the rules

Read `references/signs-catalog.md` and the three pages it maps in full. For audits or thorough requests, also fetch the live page and the four pages the catalog header lists, and note any signs not yet in the snapshot.

### 2. Pick the mode

- **Draft:** writing new text.
- **Rewrite:** revising existing text.
  - Preserve the author's facts and voice, and the structure where sound.
  - Strip only the tells and do not inject new claims.
- **Audit:** the user wants an assessment, not edits, so do not edit unless asked.
  - Report which signs appear, where, with brief quotes.
  - Mind the false-positive caveats in [catalog section 9](references/signs-process-history-and-caveats.md#9-do-not-overcorrect-ineffective-indicators): formal prose or perfect grammar alone proves nothing.

### 3. Write or edit

Apply the full catalog. The highest-value rules:

1. **State facts plainly**, with _is/are/has/was_.
   - Not "serves as", "stands as", "boasts", "features", "marks", "represents", or "refers to" openings.
   - Name a relationship: "was the CEO of", never "associated with" or "in connection with".
2. **Cut inflated significance**: "pivotal moment", "testament to", "underscores its importance", "reflects broader trends", "shaped discussions about", "rich cultural heritage", "evolving landscape".
   - Replace generic importance-claims with a specific, checkable fact. Specificity is the whole game.
3. **Kill trailing participle analysis.** No sentence-final "-ing" clauses that editorialize: "…, highlighting the significance of X", "…, ensuring Y".
4. **Avoid AI-vocabulary clusters**: delve, crucial, pivotal, tapestry, landscape (abstract), showcase, underscore, intricate, fostering, garner, meticulous, vibrant, robust, boasts, align with, testament.
   - One may be fine, but clusters are the tell.
   - The [word list](references/words-to-avoid.md#ai-vocabulary-empirically-overused-words) has the full set.
5. **Break the templates.**
   - No "not just X, but Y" or "It's not X, it's Y" parallelisms, and no rule-of-three triads everywhere.
   - No "Despite these challenges…" conclusions, no "In summary / In conclusion / Overall" wrap-ups, and no "It's important to note".
6. **Attribute precisely or not at all.**
   - No "experts argue", "observers have noted", "industry reports suggest".
   - Name the source or drop the claim, and never imply many sources when there is one.
   - Do not narrate the source either: "he was the union's attorney" with a citation, never "the article identified him as" or "his institutional record lists".
7. **No dash as punctuation.**
   - No em dashes (—), and no en dash (–) or spaced hyphen ( - ) standing in for one.
   - Restructure instead: a comma, a colon, parentheses, or two sentences.
   - [Catalog 3.4](references/signs-style-and-markup.md#34-dashes-as-punctuation) has the allowed uses (compound words, numeric ranges).
8. **Format like a human.**
   - Prose first, lists only when the content is genuinely enumerable, sentence case headings, bold almost nothing.
   - No bullet lists where every item is a bold label plus a colon.
   - [Catalog section 3](references/signs-style-and-markup.md#3-style-and-formatting) has the rest: emoji, needless tables, horizontal rules, skipped heading levels.
9. **No chat artifacts.**
   - No "I hope this helps", and no knowledge-cutoff disclaimers.
   - No advice on how to weigh a source ("should be treated as X rather than Y"), and no speculation dressed as fact ("details are not widely documented, but likely…").
   - No unfilled placeholders like `[Your Name]` or `2025-XX-XX`, and no notes to yourself in comments ("verify before publishing").
   - [Catalog section 4](references/signs-style-and-markup.md#4-chat-artifacts-leaking-into-deliverables) lists them. The knowledge-cutoff form sits in [section 7](references/signs-process-history-and-caveats.md#7-historical-tells-still-worth-avoiding).
10. **Use the target medium's markup**, never Markdown headed for a non-Markdown destination.
    - Never invent citations, links, DOIs, ISBNs, or page numbers.
    - Verify every reference you emit, and strip tool residue (`utm_source=`, `turn0search0`, `oaicite`, `[cite: 1]`).
11. **Vary rhythm, and repeat words when natural.**
    - Reusing the same noun beats cycling synonyms.
    - Mix sentence lengths.
    - Commit to definite statements ("was the first") and use plain verbs (wrote, used, moved, tried, died).

The dash rule (7) is this skill's own rule, stricter than the Wikipedia page, which flagged overuse and now lists em dashes among its historical indicators (2022 to September 2026). It yields to the destination's style guide.

### 4. Self-review pass

Before delivering, reread the output against the checklist above. Scan it against the term lists in `references/words-to-avoid.md` (they are written for reading, not for `grep -f`). Two checks are mechanical, so run them on the draft file:

- **Dash punctuation and machine artifacts:** any hit outside quoted material is a bug, unless the destination's style guide calls for that dash.
  - Unspaced en dashes in numeric ranges like 2024–2025 are allowed and not flagged.
  - The command flags every `<mark>`, so a tag you wrote on purpose for an HTML destination is a hit to read past.
- **High-signal AI vocabulary:** hits are prompts to reread the sentence, not automatic errors.

```bash
grep -nE '—| – | - |turn[0-9](search|image|news|file)[0-9]|turn[0-9][0-9](search|image|news|file)[0-9]|oaicite|oai_citation|contentReference|attributableIndex|attached_file|grok[_-]|(start|end)_span|ppl-ai-file-upload|【|\[cite:|\[web:[0-9]|:::writing|(writing|écriture)\{variant|<mark>|utm_source=(chatgpt\.com|openai|copilot\.com)|referrer=grok\.com|↩|XX-XX|INSERT_|PASTE_' draft.md

grep -inE 'delve|deep dive|tapestry|testament|pivotal|crucial|underscor|showcas|foster(ing|s)|garner|meticulous|vibrant|intrica|boasts|bolster|interplay|stands as|serves as|not just|not only' draft.md
```

Fix a hit by rewriting the sentence, never by thesaurus-swapping the flagged word. The underlying pattern (vagueness, puffery, formula) is the problem, not the word itself.

### 5. Report

- **Draft/Rewrite:** deliver the text. If rewriting, summarize which signs you removed in one or two sentences.
- **Audit:** list the signs found with locations and quotes, state an overall read, and note the base-rate caveat: these are statistical signs, not proof.

## Fallback without network

Everything works offline from `references/signs-catalog.md`, the three pages it maps, and `references/words-to-avoid.md`. Only the live-refresh step is skipped.

## Maintaining the snapshot

When asked to update this skill from Wikipedia (or when the snapshot looks stale), reconcile semantically. The catalog is a reorganized distillation, so a textual diff against the wikitext is noise.

1. Check whether any of the five pages changed since its pinned revision:

   ```bash
   pages='Wikipedia:Signs_of_AI_writing|Wikipedia:Signs_of_AI_writing/Style'
   pages="$pages|Wikipedia:Signs_of_AI_writing/Markup|Wikipedia:Signs_of_AI_use_in_comments"
   pages="$pages|Wikipedia:Canned_user_pages"
   curl -fsSL -G 'https://en.wikipedia.org/w/api.php' \
     -d action=query \
     -d "titles=$pages" \
     -d prop=revisions \
     -d 'rvprop=ids|timestamp' \
     -d format=json
   ```

   If every `revid` equals its pin (the main page under "Source of truth" above, the four others in the catalog header), nothing to do.

2. Otherwise fetch and read the full current wikitext:

   ```bash
   curl -fsSL -G 'https://en.wikipedia.org/w/index.php' \
     -d 'title=Wikipedia:Signs_of_AI_writing' \
     -d action=raw \
     -o /tmp/signs.txt
   ```

   Repeat for each page the catalog header lists (the Style and Markup subpages, the comments page, the canned user pages page), and read the "see also" links for any new one.

3. **Compare it section by section** against `references/signs-catalog.md` and the three pages it maps.
   - Fold in new signs, drop removed ones, move the ones the page moved (a sign that went historical goes to section 7), keep every caveat the page attaches, and update `references/words-to-avoid.md` to match.
   - The rules marked as this skill's own (the dash rule, the bold-bullet rule) stay whatever the page does.

4. **Update the pinned revision ID, timestamp, and sync date** in both places: under "Source of truth" in this file and in the header of `references/signs-catalog.md`.
   - The two pins must match.
   - Update the subpage revisions in the catalog header too.
