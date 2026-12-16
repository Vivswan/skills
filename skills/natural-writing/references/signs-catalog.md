# Signs of AI writing: full catalog

Distilled from [Wikipedia:Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing) (WP:AISIGNS). Snapshot synced 2026-10-03 from page revision 1378298730 (2026-10-03T21:44:53Z).

The live page is the source of truth. Refresh per SKILL.md when it changes.

The page catalogs patterns observed in LLM output. Each entry below states the pattern, why it happens, and what to do instead. Two framing notes from the source apply throughout:

- **These are signs, not sins.** Any one pattern also occurs in human writing. The tell is density and co-occurrence: where there is one, there are usually others. Aim for prose where these patterns don't cluster, not for nervously dodging a keyword list.
- **The pattern is the symptom.** The root causes are regression to the mean (generic statements that fit any topic replace specific facts) and trained helpfulness (puffery, summaries, reassurance). Fix the cause: be specific and neutral, and stop when the information is delivered.

Quoted phrases and characters inside this catalog are examples of the tells, not license to use them.

## 1. Content patterns

### 1.1 Inflated significance, legacy, and broader trends

Watch for: _stands/serves as_, _is a testament/reminder_, _a vital/significant/crucial/pivotal/key role/moment_, _underscores/highlights its importance/significance_, _reflects broader_, _symbolizing its ongoing/enduring/lasting_, _evolving landscape_.

The rest sit under [Inflated significance and legacy](words-to-avoid.md#inflated-significance-and-legacy) in the word list.

LLMs puff up arbitrary aspects of a subject as representing or contributing to some broader topic ("marking a pivotal moment in the evolution of regional statistics"). They situate subjects amid vague "debates" the subject has "prompted" or "shaped", or note that a subject "participated in public discussions".

They attach importance-claims to even mundane material such as etymology or population data. For biology topics they belabor ecosystem connections and conservation status even when unknown.

Instead: State what happened. If something matters, show the specific, checkable fact that makes it matter and let the reader conclude. "Founded in 1989" needs no "marking a pivotal moment."

### 1.2 Canned emphasis on notability, attribution, and coverage

Watch for: _independent coverage_, _local/regional/national media outlets_, _trade publications_, _cited/featured/profiled in_, _written by a leading expert_, _maintains an active social media presence_, _featured in X, Y, and other prominent outlets_.

The rest sit under [Coverage and notability boilerplate](words-to-avoid.md#coverage-and-notability-boilerplate) in the word list.

LLMs prove importance by cataloging where a subject was covered and what kind of sources those are. They often echo notability-guideline language verbatim, as if the justification for the edit leaked into the text, and often misattribute their own superficial analysis to the named source.

The sign is narrow. Press releases cite clippings too. The tell is the focus on the sources themselves (their contents, their availability in a public search, their place in the media landscape) in that idiosyncratic phrasing.

Instead: Report the substance a source contains, not the fact of coverage. Never claim a source says something it does not.

### 1.3 Superficial trailing analysis

Watch for sentence-final present-participle clauses: _…, highlighting X_, _…, ensuring Y_, _…, offering valuable insights_, _…, aligning/resonating with_.

The rest sit under [Superficial trailing analysis](words-to-avoid.md#superficial-trailing-analysis-sentence-final-participles) in the word list.

The clause bolts an unearned significance-claim onto a factual sentence ("The station has 8 tracks and 6 platforms, reflecting its continued relevance in the regional transportation landscape"). It is unattributed opinion, and retrieval-equipped models will pin it on named sources that never said it.

Instead: End the sentence at the fact. If analysis is warranted, make it a separate, attributed, specific claim.

### 1.4 Promotional and advertisement-like language

Watch for: _boasts a_, _vibrant_, _nestled_, _in the heart of_, _renowned_, _rich cultural heritage_, and press-release cadence generally.

The rest sit under [Promotional language](words-to-avoid.md#promotional-language) in the word list.

LLM output drifts toward travel-guide or press-release tone even when asked for neutral style, sometimes while claiming to have removed promotional tone. Newer models are subtler (they avoid "the best") but still skew positive.

Instead: Neutral register. Describe, don't sell. If a rewrite claims to remove promotion, verify it actually did.

### 1.5 Vague attributions and overgeneralized opinions (weasel wording)

Watch for: _industry reports_, _experts argue_, _several sources/publications_ (when few are cited), _such as_ before supposedly non-exhaustive lists, _described in scholarship as_.

The rest sit under [Weasel attributions](words-to-avoid.md#weasel-attributions) in the word list.

LLMs attribute opinions to vague authorities. They present one or two sources as a crowd ("reviewers" and "scholars" backed by a single citation), and imply lists are samples when the source gives everything it has.

Instead: Name who said it, or cut it. Match the stated quantity of support to the actual citations.

### 1.6 Formulaic "challenges" and "future prospects" conclusions

Watch for: _Despite its … faces several challenges…_, _Despite these challenges…_, sections titled _Challenges_, _Challenges and Legacy_, _Future Outlook_, _Future Prospects_, and endings that pivot to vague optimism ("continues to thrive", "positions them as critical components", "could enhance…").

The tell is the rigid formula bolted onto the end of an outline-shaped piece: a challenges paragraph, then a hopeful kicker.

Instead: If challenges are real and sourced, cover them where they belong. End when the content ends, with no synthetic arc from adversity to promise.

### 1.7 Term-definition openings

Watch for first sentences that treat a descriptive title as a proper noun or a term to define: "_Catchment area (health)_ refers to…", "_The 'List of songs about Mexico'_ is a curated compilation of…".

Instead: Open about the subject itself, in a natural sentence. "Refers to" almost never belongs in an opening. The piece is about the thing, not the phrase.

### 1.8 "Awards and recognition" sections

Watch for section headings shaped "X and Y", and especially _Awards and recognition_ or plain _Recognition_ sections.

The wording "Awards and recognition" is nearly ubiquitous in AI-generated articles, and far more common than in human writing even against articles tagged as promotional. It is the heading-level form of inflated legacy (1.1) and canned coverage-claims (1.2).

Instead: Name sections after their actual content. If awards matter, state which award, from whom, for what.

### 1.9 Content biases

The page documents a pro-authoritarian bias in large models (as of 2026): training data includes state propaganda, and vendors cite user safety in authoritarian countries. The bias is stronger in Chinese-language responses, and models criticize governments of freer countries more readily than repressive ones.

Instead: On politically sensitive or censorship-adjacent topics, verify claims against sources instead of trusting the model's framing.

## 2. Language and grammar

### 2.1 "AI vocabulary" clusters

Empirically overused words (each backed by published studies): _delve_, _crucial_, _pivotal_, _tapestry_ (abstract), _boasts_ (= has), _showcase_, _testament_, _additionally_ (especially sentence-initial).

The full list sits under [AI vocabulary](words-to-avoid.md#ai-vocabulary-empirically-overused-words) in the word list.

The overused set shifts by model era. _Delve_ peaked in 2023 and 2024, then fell off, while _emphasizing_, _enhance_, _highlighting_, and _showcasing_ persist in newer output. Grok overuses pseudo-scientific _causal_, _empirical_, and _correlate_.

One occurrence is coincidence, but a cluster is one of the strongest tells. The flag is literal: these specific words, not their synonyms. Thesaurus-swapping keeps the pattern and adds stiffness.

Instead: Plain verbs and nouns. "Delve into" becomes "examine", and "Crucial" becomes "needed for X because Y", or nothing. If a word from the list is genuinely the right word once, fine, but a sprinkle of them is not.

### 2.2 Avoidance of "is"/"are"/"has"

Watch for: _serves as/stands as/marks/functions as [a]_, _boasts/features/maintains [a]_, _refers to_, _holds the distinction of being_, _ventured into politics as a candidate_ (= was a candidate), _began his career as_ (= was).

The rest sit under [Copula avoidance](words-to-avoid.md#copula-avoidance) in the word list.

Measured effect: usage of _is/are_ dropped over 10% in post-2023 academic text, and AI "copyedits" often replace copulas with these constructions.

Instead: _Is, are, was, has._ The plainest linking verb is usually right, and using it is itself a sign of human writing.

### 2.3 Vague expression of connection or association

Watch for: _in connection with/to_, _connected with/to_, _in association with_, _associated with_, and intensified forms like _particularly/widely associated_.

LLMs allude to two subjects being "connected to" or "associated with" each other instead of stating the relationship:

- **AI:** "sources identified John Doe as being associated with leadership of ExampleCorp"
- **Plain:** "John Doe was the CEO of ExampleCorp"

It often rides with promotional buzz and AI vocabulary, sometimes stacked (_particularly/widely associated_).

The fix words are plain: _of_, _for_, _by_, or a defined relationship (_working in/with_, _used in/for_, _caused by_). This indirection alone proves nothing, but its abundance alongside other signs does.

Instead: State the actual relationship. "Is associated with the orchestra" becomes "plays in the orchestra", "conducted the orchestra", or whatever is true.

### 2.4 Negative parallelisms

Three templates:

- _Not just X, but Y_: "not only dismissive but also unnecessarily harsh", or "doesn't just undermine the argument; it questions their very right to participate".
- _Not X, but Y_: "It's not a mirror but a portal", or "Not a career, not a body of work, not sustained relevance — just an algorithmic moment".
- _Y rather than X_: the reversed form, especially common in Grok output and present in ChatGPT and Claude output too ("Rather than simply retelling a classical legend, the film adapts…").

The construction preemptively corrects a misconception nobody had.

Instead: Assert the true thing directly. Use contrast only when a real, relevant alternative view exists, and then name it.

### 2.5 Rule of three

Triads everywhere:

- "adjective, adjective, adjective"
- "short phrase, short phrase, and short phrase"
- three-item example lists ("tiles, metals, and plastics") used to make thin analysis look comprehensive

The sign is stronger where nobody would bother with such a flourish, such as an edit summary.

Instead: Let the content set the count. Two items, four items, one item. If every list in the piece has exactly three members, that's the tell.

## 3. Style and formatting

### 3.1 Title Case headings

AI headings capitalize All Main Words ("Impact of Technology and Digitalization").

Instead: Sentence case, unless the house style says otherwise.

### 3.2 Boldface overuse

Mechanical "key takeaways" bolding: every occurrence of chosen terms, bold scattered through running prose, bold **assurances** in arguments.

Instead: Bold almost nothing. One defined term at first use is plenty.

### 3.3 Inline-header vertical lists

The signature format: a bullet or number, a **Bold Label**, a colon, then description text, repeated for a wall of entries. Often with bullets rendered as •, -, or broken markup, and often paired with rule-of-three content.

Instead: Prose paragraphs. Use a list only when items are genuinely parallel and enumerable, and even then, plain items without bolded labels usually read better.

### 3.4 Dashes as punctuation

The Wikipedia page flags overuse. LLM text uses em dashes (—) more often than comparable human text, in places humans use commas, parentheses, or colons. It uses them in punchy sales rhythm ("we do seem to have different interpretations — and that's the problem"), and usually spaced, contrary to typographic practice.

The rate varies by model era: a July 2026 study found that of contemporary models only Claude used em dashes more than professional writers, and ChatGPT used them less. In September 2026 the page itself noted the sign is rarer in current output and may move to its historical list.

This skill is stricter than the source: no dash as a sentence-level connector, unless the destination's style guide calls for that dash form. That means no em dash, and no substituting the same construction with an en dash (–) or a spaced hyphen ( - ), since swapping the character keeps the tell.

Rewrite with a comma, a colon, parentheses, or two sentences. Hyphens remain for compound words, and en dashes for numeric ranges where the destination's style guide wants them.

### 3.5 Emoji as formatting

Emoji decorating headings or bullet lists (🚀 for launches, 🧠 for analysis, 👋 welcome sections).

Instead: None, unless the user's own style calls for them.

### 3.6 Unnecessary tables

Small, minimally formatted tables for facts that read naturally as prose ("Market Valuation (2024) | ~USD 2.1 billion"), and Markdown table syntax pasted inside a wikitable, which renders as garbage.

Instead: Prose for a handful of facts. Tables only for genuinely tabular data, in the destination's markup.

### 3.7 Curly quotation marks and apostrophes

ChatGPT and DeepSeek emit curly quotes (“ ” ‘ ’) and curly apostrophes, sometimes inconsistently mixed with straight ones. Word processors and typeset publications also produce them, so this is context-dependent, but in code-adjacent or plain-text contexts they are a tell and often a bug.

Instead: Straight quotes in code, wikis, Markdown, and plain text. Elsewhere, curly quotes only where house style requires them. Never mix.

### 3.8 Skipped heading levels

Starting sections at h3 with no h2 above them, common in chatbot output and rare in hand-written documents.

Instead: Descend one level at a time.

### 3.9 Thematic breaks between sections

A horizontal rule (`---` / `----`) between each section, a Markdown-output habit.

Instead: Headings separate sections on their own.

### 3.10 Title heading at the top

A heading repeating the document's title before the content, because the model does not picture the title as already there.

Instead: Start with the content. The title exists once, where the medium puts it.

### 3.11 Headings that only contain other headings

A heading whose entire body is more headings, with no text of its own.

Instead: A heading earns its place with content. Merge or drop empty levels.

### 3.12 Level 1 headings for sections

Sections set at h1 (`=` in wikitext, `#` in Markdown), often from mistranslated Markdown. Most media reserve h1 for the title.

Instead: Sections start at h2 and descend one level at a time.

## 4. Chat artifacts leaking into deliverables

### 4.1 Collaborative chatter

Watch for: _I hope this helps_, _Certainly!_, _Would you like…_, _let me know_, _here is a…_, _more detailed breakdown_.

The rest sit under [Chat and disclaimer artifacts](words-to-avoid.md#chat-and-disclaimer-artifacts) in the word list. Three more kinds leak in:

- meta-advice about the deliverable ("ensure the content is presented in a neutral tone")
- leftover instructions ("Delete this section before submission")
- pasted prompt templates ("List the areas you want to contribute to. Example: …")

Instead: The deliverable contains only the deliverable. Conversation goes in the conversation.

### 4.2 Disclaimers: knowledge cutoffs, source availability, how to read a source

Watch for: _as of my last knowledge update_, _while specific details are limited/scarce…_, _not widely available/documented/disclosed_, _…in the provided/available sources/search results…_, _[claim] should be treated as … rather than …_.

The rest sit under [Chat and disclaimer artifacts](words-to-avoid.md#chat-and-disclaimer-artifacts) in the word list.

Watch also for "likely/probably" bridges into invented specifics ("the mountain likely supports…"). The claim that information "is not documented" is itself speculation, and what follows it is usually fabrication.

As of 2026 chatbots also tell the reader how to weigh a source, in a negative parallelism: "claims concerning its miraculous suspension should be treated as religious tradition rather than as an archaeological explanation". It is the didactic disclaimer of section 7 in a new coat.

Instead: Say plainly what you verified and what you don't know, without boilerplate, and never backfill a gap with plausible-sounding guesses.

### 4.3 Placeholders and phrasal templates

Watch for: `[Your Name]`, `[Describe the specific section…]`, `[link to the revised article]`, `2025-XX-XX`, `INSERT_SOURCE_URL`, `PASTE_URL_HERE`, and Mad-Libs sentence frames left unfilled.

Instead: Fill every blank with real content or remove the frame. Grep for `[`, `XX`, `INSERT`, `PASTE`, `TODO` before delivering.

## 5. Markup and reference integrity

### 5.1 Wrong markup for the medium

Markdown syntax (`**bold**`, `## heading`, `[text](url)`, `---`) in destinations that use another language (wikitext, HTML, plain email, rich-text platforms), or a mix of both from a partial conversion. The double footprint (for example, Markdown headers plus fenced ` ```wikitext ` blocks) is a strong tell.

Related: hallucinated wikitext, non-existent templates, plausible-sounding but non-existent categories, and broken syntax generally.

Recent models also drop words or punctuation inside category markup, breaking it visibly. A broken category may be fixed by the time you look, so an audit checks earlier revisions.

Instead: Know the destination's markup and emit only that, syntactically valid. Never invent templates, categories, config keys, or link targets. Verify anything you didn't copy from a real source.

### 5.2 Tool residue

Machine artifacts pasted from chatbot UIs:

- `citeturn0search0`, `turn0image0` (ChatGPT link placeholders)
- `:contentReference[oaicite:0]{index=0}`, `oai_citation`, `Example+1`
- `[attached_file:1]`, `[web:1]` (Perplexity)
- `ppl-ai-file-upload` in citation URLs pointing at an Amazon S3 bucket (Perplexity)
- `<grok-card …>`, `grok_render_citation_card_json` (Grok)
- `【85†L261-269】` lenticular-bracket citations (DeepSeek)
- `[cite: 17]` markers (Gemini)
- `[span_1](start_span)`, `[span_1](end_span)` formatting bugs (Gemini)
- `({"attribution":{"attributableIndex":"1009-1"}})`
- `:::writing{variant="document" id="12345"}`
- URL trackers: `utm_source=chatgpt.com`, `utm_source=openai`, `utm_source=copilot.com`, `referrer=grok.com`
- `↩` footnote back-arrows

Instead: These are always bugs. Run the first command in [SKILL.md step 4](../SKILL.md#4-self-review-pass), which matches every item above except `Example+1`, read by eye for that marker and for any `utm_source=` tracker beyond the three hosts the command names, and strip trackers off URLs.

### 5.3 Citation fabrication and sloppiness

Documented failure modes:

- Broken external links: multiple dead, never-archived links in one piece signal invented references.
- Invalid DOIs and ISBNs: checksums fail, or the DOI resolves to an unrelated paper (real-looking citation, wrong target).
- Book citations without page numbers: a plausible book, an unverifiable claim.
- Or a real book and page whose text doesn't contain the claim.
- Declared-but-unused references, wrong reference-reuse syntax, and footnotes attached to sentences they don't support.
- Stale or placeholder access dates (`access-date=2025-XX-XX`, or a date a year before the edit).

Instead: Cite only sources you actually retrieved and read. Verify every URL resolves, every DOI/ISBN matches the work, every page number contains the claim. A missing citation is honest, and a fabricated one is poison.

## 6. Process writing (summaries, commit messages, self-reports)

From the page's "edit summaries", "comments", and "submission statements" sections, generalized: AI process-writing over-justifies, in rigid formulae. Watch for:

- First-person formal paragraphs itemizing virtues ("ensured neutral tone", "adheres to guidelines").
- Exhaustive summaries of trivial changes.
- Preemptive compliance claims ("This draft is neutral and well-sourced and meets all standards").
- Canned assurance vocabulary: _ensured that ... adheres to_, _refined_, _enhanced_, _streamlined_, _in compliance with_, _neutrality_, _clarity_, _flow_. Verbose yet unspecific, unlike a human's brief "removed excessive links per MOS:OVERLINK".
- Procedural statements about what was NOT changed: _preserved/retained X_, _avoided Y_, _while preserving the original meaning_. Humans rarely list what they didn't do, but a prompted model does.
- Overemphasis on citedness: "added sourced content", "with independent sources", instead of saying what the content is.
- Itemized markup minutiae: naming infobox or reference parameters and templates, with brackets and equals signs, at a granularity new editors never volunteer.
- Stating the obvious about review feedback: "addressed reviewer feedback", "per reviewer feedback".
- Deflection when questioned: downplaying AI use while assuring effort and compliance, dismissing concerns as speculation rather than "concrete" evidence, urging critics to focus on the content instead of its origin.
- Deflecting openers when questioned: "I understand your concern about AI-generated…", and letter openings like "Dear Wikipedia Editorial Team".
- Assurances in place of evidence.

These are rigid formulae: the more a summary deviates from the pattern, the less likely it is AI, even when long or formal.

Instead: Commit messages and summaries state what changed and why, in the project's conventional length and register. Don't certify your own compliance: let the work show it. Never include self-congratulation or defensive justification.

## 7. Historical tells, still worth avoiding

Common in older models, rarer now, still instantly recognizable:

- Didactic disclaimers: _it's important/crucial to note/remember/consider_, _worth noting_, _may vary_, safety caveats for imagined readers.
- Forced synonym cycling (elegant variation): repetition penalties in older models rotated synonyms for the same referent, blurring it with each rotation.
- Section summaries: _In summary_, _In conclusion_, _Overall_, sections titled "Conclusion" that restate the piece, paragraph-final restatements.
- Prompt-refusal residue: _as an AI language model_, _I cannot… but I can…_, _I'm sorry_.
- Abrupt cutoffs: text that stops mid-sentence from a token limit.

One synonym-cycling rotation: "the constraints of socialist realism", then "the challenging climate of Soviet artistic constraints", then "state-imposed artistic norms". Call the same thing by the same name every time, because repetition of the right word is clarity, not a defect.

Caveat on synonym cycling: some non-native English writers are taught to avoid repetition too, and the source page reclassified it as historical in 2026.

Deliver complete text that ends when the content ends: no recap, no disclaimer, no apology.

## 8. Write like a human (positive signs)

Patterns empirically more common in human writing. Use them:

- Simple _is/has_ phrases: "there is a", "it has a".
- Plain words over stiff synonyms: _wrote_ not _authored_, _used_ not _utilized_, _moved_ not _relocated_, _tried_ not _attempted_, _died_ not _passed away_.
- Definite statements when true: "was the first", "is the only", "one of the best". Commit, and don't sand every claim down to hedged mush.
- Natural hedges and intensifiers where uncertainty is real: _very_, _perhaps_, _tends to_.
- Ordinary wordy constructions in moderation: "as a result of", "in order to", "the fact that". Human prose has texture, and ruthlessly "optimized" prose reads generated.
- Being able to explain any choice you made in the text. If asked why a sentence, source, or number is there, have a real answer.

## 9. Do not overcorrect (ineffective indicators)

The page lists signals that do NOT indicate AI. Don't contort writing to avoid them, and don't cite them when auditing:

- Perfect grammar, or formal, academic, "fancy" prose in general (only the specific vocabulary above is flagged).
- Mixed casual/formal register (a human trait: field-specific, generational, or just a preference).
- A "bland" or "robotic" feel as a vibe, without specific signs.
- Letter-like formalities, in isolation.
- Ordinary transition words in isolation (an occasional "However" is fine, while formulaic sentence-initial "Additionally," is the flagged form).
- Unsourced content (mostly human), or conversely present-but-real citations.
- Correct markup, or bizarre markup errors of the human kind.

Also from the source's caveats: humans detect AI text barely better than chance. In a 2025 preprint, expert annotators caught 90% of AI text and misflagged 3.3% of human text, and participants who rarely used LLMs were near coin-flip. Automated detectors have real error rates.

Human writing is drifting toward LLM style as people absorb it. So in audit mode: report signs and density, state likelihood, never claim certainty.

The deeper problems behind the signs (fabrication, unverified claims, promotion) matter more than the surface tells. Fixing only the surface makes text harder to check, not better.
