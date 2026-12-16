# Signs of AI writing: full catalog

Distilled from [Wikipedia:Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing) (WP:AISIGNS). Snapshot synced 2026-12-16 from page revision 1391844861 (2026-12-16T07:45:13Z).

The source moved its style and markup sections to subpages and points at two sister pages for comments and user pages. This snapshot folds those in too:

- **[Signs of AI writing/Style](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing/Style):** revision 1385890225 (2026-11-15)
- **[Signs of AI writing/Markup](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing/Markup):** revision 1390674660 (2026-12-10)
- **[Signs of AI use in comments](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_use_in_comments):** revision 1391716252 (2026-12-15)
- **[Canned user pages](https://en.wikipedia.org/wiki/Wikipedia:Canned_user_pages):** revision 1389141657 (2026-12-02)

The live page is the source of truth. Refresh per SKILL.md when it changes.

The page catalogs patterns observed in LLM output. Each entry below states the pattern, why it happens, and what to do instead. Three framing notes from the source apply throughout:

- **These are signs, not sins.**
  - Any one pattern also occurs in human writing.
  - The tell is density and co-occurrence: where there is one, there are usually others.
  - Aim for prose where these patterns don't cluster, not for nervously dodging a keyword list.
- **The pattern is the symptom.**
  - The root causes are regression to the mean (generic statements that fit any topic replace specific facts) and trained helpfulness (puffery, summaries, reassurance).
  - Fix the cause: be specific and neutral, and stop when the information is delivered.
- **The source covers informational writing.**
  - Tells specific to fiction (whispering woods, a character named Elara Voss) are outside its scope and this catalog's.

What the source calls the most common signs of newly AI-generated text on Wikipedia as of December 2026, besides the unambiguous machine artifacts:

1. Markdown in a destination that uses another markup (5.1)
2. AI edit summaries (6)
3. Hedging disclaimers about source availability and how to read a source (4.2)
4. Vague expression of connection or association (2.3)
5. Undue emphasis on identification by primary or tertiary sources (1.3)
6. Chatbot communication left in HTML comments (4.1, 4.4)

Quoted phrases and characters inside this catalog are examples of the tells, not license to use them.

## 1. Content patterns

### 1.1 Inflated significance, legacy, and broader trends

Watch for: _stands/serves as_, _is a testament/reminder_, _a vital/significant/crucial/pivotal/key role/moment_, _underscores/highlights its importance/significance_, _reflects broader_, _symbolizing its ongoing/enduring/lasting_, _forms part of the wider_, _the distinction matters/is important because_, _evolving landscape_.

The rest sit under [Inflated significance and legacy](words-to-avoid.md#inflated-significance-and-legacy) in the word list.

LLMs puff up arbitrary aspects of a subject as representing or contributing to some broader topic ("marking a pivotal moment in the evolution of regional statistics"). They attach importance-claims to even mundane material (etymology, population data). Sometimes a hedging preamble concedes the subject is minor, then talks up its importance anyway ("Though it saw only limited application, it contributes to the broader history of early aviation").

Three forms the source singles out:

- **Shaped discussions:** the subject "has shaped conversations/discussions/debate about" something.
  - Or "prompted broader reflection", "contributed to wider discussions", "remained part of debates", or merely "participated in public discussions".
  - Sometimes with a rule-of-three list of what it supposedly shaped.
- **Biology:** belabored ecosystem connections and conservation status, even when the status is unknown and no efforts exist.
- **Since mid-2026:** a significance claim riding on a hedging disclaimer (4.2) or on a source-identification sentence (1.3).
  - "the continued appearance of X in itineraries reflects the importance of the location".
  - "although the figure should not be treated as an exact census, the episode indicates that they regarded it as a serious threat".

Instead: State what happened. If something matters, show the specific, checkable fact that makes it matter and let the reader conclude. "Founded in 1989" needs no "marking a pivotal moment."

### 1.2 Undue emphasis on notability, attribution, and coverage

Watch for: _independent coverage_, _local/regional/national media outlets_, _music/business/tech outlets_, _trade publications_, _cited/featured/profiled/documented in_, _has been mentioned in_, _extensively documented across_, _featured in X, Y, and other prominent outlets_.

The rest sit under [Coverage and notability boilerplate](words-to-avoid.md#coverage-and-notability-boilerplate) in the word list.

LLMs prove importance by cataloging where a subject was covered and what kind of sources those are. They often echo notability-guideline language verbatim, as if the justification for the edit leaked into the text, and often misattribute their own superficial analysis (1.4) to the named source. The source dates the peak to tools released from mid-2025 to mid-2026.

The sign is narrow. Press releases cite clippings too. The tell is the focus on the sources themselves (their contents, their availability in a public search, their place in the media landscape) in that idiosyncratic phrasing.

A small cousin: "maintains an active social media presence" or "a strong digital presence". The source calls the wording idiosyncratic to AI text and rare before about 2024.

Instead: Report the substance a source contains, not the fact of coverage. Never claim a source says something it does not.

### 1.3 Identification by primary or tertiary sources

Watch for: _databases/records/listings/filings/materials identify/list/describe [subject] as_, _was identified by [source] as_, _is listed in_, _their professional profile lists_, _his institutional record also lists_, _the article identified X as_, _[newspaper] reported on ... and quoted X concerning_, _his parliamentary biography records that_.

The rest sit under [Identification by primary or tertiary sources](words-to-avoid.md#identification-by-primary-or-tertiary-sources) in the word list.

When a subject appears in a primary or tertiary source (an official site, a database, a record), text from 2026 on over-stresses that the source exists and what it says. The emphasis falls on how the source _identifies_ the subject or a fact about them, in a stilted formula, sentence after sentence.

The source lists this among the most common current signs, and the tell is stronger when the fact identified is trivial or uncontested.

Instead: State the fact and cite the source. "He was the union's attorney" with a footnote, never "The article identified him as the union's attorney."

### 1.4 Superficial trailing analysis

Watch for sentence-final present-participle clauses: _..., highlighting X_, _..., ensuring Y_, _..., offering valuable insights_, _..., aligning/resonating with_.

The rest sit under [Superficial trailing analysis](words-to-avoid.md#superficial-trailing-analysis-sentence-final-participles) in the word list.

The clause bolts an unearned significance-claim onto a factual sentence ("The station has 8 tracks and 6 platforms, reflecting its continued relevance in the regional transportation landscape"). It is unattributed opinion, and retrieval-equipped models will pin it on named sources that never said it.

The habit survives a request for neutrality. Asked for neutral paraphrases of one sentence, a chatbot in the source's July 2026 specimen offered three, each ending in "reflecting", "underscoring", or "highlighting" the image a record label wished to promote.

Instead: End the sentence at the fact. If analysis is warranted, make it a separate, attributed, specific claim.

### 1.5 Vague attributions and overgeneralized opinions (weasel wording)

Watch for: _industry reports_, _experts argue_, _several sources/publications_ (when few are cited), _such as_ before supposedly non-exhaustive lists, _described in scholarship as_, _frequently mentioned as_, _media outlets have noted_, _modern researchers treat_.

The rest sit under [Weasel attributions](words-to-avoid.md#weasel-attributions) in the word list.

LLMs attribute opinions to vague authorities. They present one or two sources as a crowd ("reviewers" and "scholars" backed by a single citation), and imply lists are samples when the source gives everything it has. The 2026 specimens pair a crowd with one footnote each: "He has been frequently mentioned as a potential contender", "Media outlets have noted his efforts".

Instead: Name who said it, or cut it. Match the stated quantity of support to the actual citations.

### 1.6 Formulaic "challenges" and "future prospects" conclusions

Watch for: _Despite its ... faces several challenges..._, _Despite these challenges..._, sections titled _Challenges_, _Challenges and Legacy_, _Future Outlook_, _Future Prospects_, _future challenges_, and endings that pivot to vague optimism ("continues to thrive", "positions them as critical components", "could enhance...", "for the coming decades").

The tell is the rigid formula bolted onto the end of an outline-shaped piece: a challenges paragraph, then a hopeful kicker. The source stresses that the sign is the formula, never the mere mention of a challenge.

Instead: If challenges are real and sourced, cover them where they belong. End when the content ends, with no synthetic arc from adversity to promise.

### 1.7 Term-definition openings

Watch for first sentences that treat a descriptive title as a proper noun or a term to define: "_Catchment area (health)_ refers to...", "_The 'List of songs about Mexico'_ is a curated compilation of...", "_Historic churches of Lamont County_ refers to the historic churches..." (November 2026).

Instead: Open about the subject itself, in a natural sentence. "Refers to" almost never belongs in an opening. The piece is about the thing, not the phrase.

### 1.8 "Awards and recognition" sections

Watch for section headings shaped "X and Y", and especially _Awards and recognition_ or plain _Recognition_ sections.

The wording "Awards and recognition" is nearly ubiquitous in AI-generated articles, and far more common than in human writing even against articles tagged as promotional. It is the heading-level form of inflated legacy (1.1) and canned coverage-claims (1.2).

Instead: Name sections after their actual content. If awards matter, state which award, from whom, for what.

### 1.9 Content biases

The source describes bias in general terms: training data skewed toward western sources, choices in how a model was designed and what it prioritizes, and hallucination in languages with little training text (its example is Azerbaijani).

Instead: On politically or culturally sensitive topics, and in any language the model handles poorly, verify claims against sources instead of trusting the model's framing.

## 2. Language and grammar

### 2.1 "AI vocabulary" clusters

Empirically overused words (each backed by published studies): _delve_, _crucial_, _pivotal_, _tapestry_ (abstract), _boasts_ (= has), _showcase_, _testament_, _additionally_ (especially sentence-initial).

The full list sits under [AI vocabulary](words-to-avoid.md#ai-vocabulary-empirically-overused-words) in the word list.

The overused set shifts by model era: _delve_ peaked in 2023 and early 2024, thinned later in 2024, then dropped off sharply in 2025, while _emphasizing_, _enhance_, _highlighting_, and _showcasing_ persist in newer output. The source's breakdown by era sits with the word list. Grok overuses pseudo-scientific _causal_, _empirical_, and _correlate_, and still overuses _underscore_ as of 2026.

Models differ in more than vocabulary, and each version differs. In the source's comparison of 2024-era versions (GPT-4o, Grok Beta, Gemini 1.5 Pro, Claude 3.5 Sonnet), broader-context puffery (1.1) was more a ChatGPT and Grok habit than a Gemini or Claude one, and Gemini and Claude ran shorter. ChatGPT is historically the most used chatbot for Wikipedia edits.

One occurrence is coincidence, but a cluster is one of the strongest tells. The flag is literal: these specific words, not their synonyms, and thesaurus-swapping keeps the pattern while adding stiffness. Context matters too: _underscore_ as a figure of speech is the tell, while an underscore character or a film's underscore is not.

Instead: Plain verbs and nouns. "Delve into" becomes "examine", and "Crucial" becomes "needed for X because Y", or nothing. If a word from the list is genuinely the right word once, fine, but a sprinkle of them is not.

### 2.2 Avoidance of "is"/"are"/"has"

Watch for: _serves as/stands as/marks/functions as [a]_, _boasts/features/maintains [a]_, _refers to_, _holds the distinction of being_, _ventured into politics as a candidate_ (= was a candidate), _began his career as_ (= was).

The rest sit under [Copula avoidance](words-to-avoid.md#copula-avoidance) in the word list.

Measured effect: usage of _is/are_ dropped over 10% in academic writing in 2023, with no such shift before, and AI "copyedits" often replace copulas with these constructions. The source has seen the pattern in GPT and Gemini output. Marketing verbs (_features_, _offers_) stand in for the neutral _has_.

Caveat from the source: _has_ in the present perfect ("has been featured") is a tense, not a copula swap.

Instead: _Is, are, was, has._ The plainest linking verb is usually right, and using it is itself a sign of human writing.

### 2.3 Vague expression of connection or association

Watch for: _in connection with/to_, _connected with/to_, _in association with_, _associated with_, _became associated with_, and intensified forms like _particularly/widely associated_.

LLMs allude to two subjects being "connected to" or "associated with" each other instead of stating the relationship:

- **AI:** "sources identified John Doe as being associated with leadership of ExampleCorp"
- **Plain:** "John Doe was the CEO of ExampleCorp"

It often rides with promotional buzz and AI vocabulary, sometimes stacked (_particularly/widely associated_). The source lists it among the most common current signs (December 2026).

The fix words are plain: _of_, _for_, _by_, or a defined relationship (_working in/with_, _used in/for_, _caused by_). This indirection alone proves nothing, but its abundance alongside other signs does.

Instead: State the actual relationship. "Is associated with the orchestra" becomes "plays in the orchestra", "conducted the orchestra", or whatever is true.

### 2.4 Negative parallelisms

Three templates:

- **Not just X, but Y:**
  - "not only dismissive but also unnecessarily harsh", or "doesn't just undermine the argument; it questions their very right to participate".
  - A June 2026 revision of an article on a 2019 film runs both forms in one passage.
  - "Rather than simply retelling a classical legend, the film adapts..." and "not only from its digital animation and visual spectacle, but also from its ability to...".
- **Not X, but Y:** "It's not a mirror but a portal", or "Not a career, not a body of work, not sustained relevance — just an algorithmic moment".
- **Y rather than X:** the reversed form, which the source calls particularly common in recent output.
  - "prioritizing empirical consolidation of power ... rather than ideological purity" (an article that says it comes from Grokipedia).
  - "Rather than introducing a new decompiler, REA acts as an interface between AI agents and established analysis tools" (an October 2026 article on a software tool).

Two quieter forms: a contrast spread across sentences ("He hailed from the esteemed Valmont family. Lucien's life, however, took a path that..."), and the review roundup where every bullet runs "praised X but questioned Y".

The construction preemptively corrects a misconception nobody had. Humans use it too, above all in "common misconceptions" listicles, and the source still calls it a stereotypical AI sign.

Instead: Assert the true thing directly. Use contrast only when a real, relevant alternative view exists, and then name it.

### 2.5 Rule of three

Triads everywhere:

- "adjective, adjective, adjective"
- "short phrase, short phrase, and short phrase"
- three-item example lists ("tiles, metals, and plastics") used to make thin analysis look comprehensive
- a triad inside each bold-label bullet of a list (3.3), the compound form

The sign is stronger where nobody would bother with such a flourish, such as an edit summary.

Instead: Let the content set the count. Two items, four items, one item. If every list in the piece has exactly three members, that's the tell.

## 3. Style and formatting

### 3.1 Title Case headings

AI headings capitalize All Main Words ("Impact of Technology and Digitalization").

Instead: Sentence case, unless the house style says otherwise.

### 3.2 Boldface overuse

Mechanical "key takeaways" bolding: every occurrence of chosen terms, bold scattered through running prose, bold **assurances** in arguments. Some newer models and apps are instructed to avoid it, so its absence proves nothing.

Instead: Bold almost nothing. One defined term at first use is plenty.

### 3.3 Inline-header vertical lists

The signature format: a bullet or number, a **Bold Label**, a colon, then description text, repeated for a wall of entries. Often with bullets rendered as •, -, or broken markup, and often paired with rule-of-three content. A variant drops the colon: a bold label, then the text with nothing between ("Durability Unlike roasted meats...").

Caveat from the source: a bold vote word opening a reply ("Keep", "Delete") is a forum convention, not this tell.

Instead: Prose paragraphs. Use a list only when items are genuinely parallel and enumerable, and even then, plain items without bolded labels usually read better.

### 3.4 Dashes as punctuation

The Wikipedia page now lists em-dash overuse under its historical indicators and dates the sign 2022 to September 2026. LLM text used em dashes (—) more often than comparable human text, in places humans use commas, parentheses, or colons, in punchy sales rhythm ("we do seem to have different interpretations — and that's the problem"), and usually spaced, contrary to typographic practice.

The rate varies by model era. A July 2026 study found that of contemporary models only Claude used em dashes more than professional writers, and ChatGPT used them less, and vendors have worked to suppress them (the source cites OpenAI's GPT-5.1).

The source adds, without a citation yet, that models from September 2026 on have more and more often been found hard-coded against em dashes, and that they lean on commas and periods more than human text does, a uniformity it calls a sign of its own.

This skill is stricter than the source: no dash as a sentence-level connector, unless the destination's style guide calls for that dash form. That means no em dash, and no substituting the same construction with an en dash (–) or a spaced hyphen ( - ), since swapping the character keeps the tell.

Rewrite with a comma, a colon, parentheses, or two sentences, and vary which: a comma every time is the uniformity the source now notices. Hyphens remain for compound words, and en dashes for numeric ranges where the destination's style guide wants them.

### 3.5 Emoji as formatting

Emoji decorating headings or bullet lists (🚀 for launches, 🧠 for analysis, 👋 welcome sections). The source saw them mostly in talk-page comments and edit summaries. Rarer now, still seen.

Instead: None, unless the user's own style calls for them.

### 3.6 Unnecessary tables

Small, minimally formatted tables for facts that read naturally as prose ("Market Valuation (2024) | ~USD 2.1 billion"), "Feature | A | B" comparison tables for two traditions, and Markdown table syntax pasted inside a wikitable, which renders as garbage.

Instead: Prose for a handful of facts. Tables only for genuinely tabular data, in the destination's markup.

### 3.7 Curly quotation marks and apostrophes

ChatGPT and DeepSeek emit curly quotes (“ ” ‘ ’) and curly apostrophes, sometimes inconsistently mixed with straight ones. Gemini and Claude typically do not.

Word processors, the macOS and iOS defaults, grammar tools, citation tools copying a page title, and professionally typeset works (major newspapers, Chicago style) all produce curly quotes, so they prove nothing alone. In code-adjacent or plain-text contexts they are a tell and often a bug.

Instead: Straight quotes in code, wikis, Markdown, and plain text. Elsewhere, curly quotes only where house style requires them. Never mix.

### 3.8 Skipped heading levels

Starting sections at h3 with no h2 above them, common in chatbot output and rare in hand-written documents.

Instead: Descend one level at a time.

### 3.9 Thematic breaks between sections

A horizontal rule (`---` / `----`) between each section, a Markdown-output habit. One exception the source names: a draft template at the top of a page is often separated from the text by `---`.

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

### 3.13 Canned profile pages

A profile or bio page built from one frame: a welcome heading, _About Me_, _My Interests_, _How I Contribute_, _Let's Connect!_ (or _Let's Collaborate!_), often an emoji per heading, sometimes a "Happy Editing!" sign-off. The source's sister page on canned user pages names the recurring parts:

- **Generic ethos statements:** a list of standards the author promises to uphold, written for an ideal contributor because the model knows nothing about the real one.
- **An invitation to get in touch:** "Feel free to drop me a message on my talk page if you'd like to discuss X, Y, or Z."
- **A vague conflict-of-interest pledge:** a promise to disclose or avoid conflicts that names none.
- **Creator-facing messages:** text addressed to the person who asked for the page, left in it.

Caveat from the source: any one feature also appears on human pages, and newer pages copy older pages' format. Markdown asterisks or number signs on such a page are the strong part.

Instead: Write the page as the person: what they actually work on, in their own words, with no pledge list.

## 4. Chat artifacts leaking into deliverables

### 4.1 Collaborative chatter

Watch for: _I hope this helps_, _Certainly!_, _Would you like..._, _let me know_, _here is a..._, _a Wikipedia-style article_, _more detailed breakdown_.

The rest sit under [Chat and disclaimer artifacts](words-to-avoid.md#chat-and-disclaimer-artifacts) in the word list. More kinds leak in, in the text or in HTML comments:

- meta-advice about the deliverable ("ensure the content is presented in a neutral tone")
- leftover instructions ("Delete this section before submission"), the subject of 4.4
- pasted prompt templates ("List the areas you want to contribute to. Example: ...")
- step-by-step walkthroughs addressed to the user ("Step 1: click the link that says... That is the button you want. Let's walk through this cleanly.")
- eligibility advice to the user ("To have a good chance of acceptance, your channel should have over 100,000 subscribers")
- chat-log leaks: "You said:", "ChatGPT said:", or a summary opening with "Claude responded: That last sentence is the killer"

Instead: The deliverable contains only the deliverable. Conversation goes in the conversation.

### 4.2 Hedging disclaimers about source availability and how to read a source

Watch for: _[claim] should be treated/presented as ... rather than ..._, _based on available information_, _does not [by itself] establish that_, _should not be confused with_, _should be distinguished from_, _while specific details are limited/scarce..._, _not widely available/documented/disclosed_, _...in the provided/available sources / search results..._.

The rest sit under [Chat and disclaimer artifacts](words-to-avoid.md#chat-and-disclaimer-artifacts) in the word list.

Chatbots fill a perceived gap by pointing at the gap, or add a cautionary note. The form changed by era, and the source now lists the family among the most common current signs:

- **Mid-2026 on, three patterns:**
  - A "rather than" parallelism (2.4) that a claim "should be treated as religious tradition rather than as an archaeological explanation".
  - A caution that the information "does not establish" a firm conclusion.
  - A note that the topic "should not be confused with" another (the weakest of the three).
- **Dating these forms:** the source puts their start at about July 2026 and calls them almost unheard of in AI output before then. Text from before that month is far less likely to be AI for carrying them.
- **2024 to 2025:** formulaic notes that expected information was "not publicly available", "not found in web searches", or "limited in the provided search results", often with what the missing fact "likely" is.
  - The claim that information "is not documented" is itself speculation, and what follows it may rest on loosely related material or be wholly fabricated.
- **The private-life form:** for a person, "maintains a low profile" or "keeps personal details private", equally speculative.
- **2023 to 2024, didactic disclaimers:** _it's important/crucial to note/remember/consider_, _worth noting_, _may vary_.
  - Safety advice for an imagined reader, or "it is crucial to differentiate X from Y to prevent confusion".
  - Several appear in OpenAI's GPT-4 system card as partial refusals.

Instead: Say plainly what you verified and what you don't know, without boilerplate, and never backfill a gap with plausible-sounding guesses. Tell the reader what a source says, not how to weigh it.

### 4.3 Placeholders and phrasal templates

Watch for: `[Your Name]`, `[Describe the specific section...]`, `[link to the revised article]`, `[Year]`, `[Founder Names]`, `(Add your channel URL here)`, `(If available)`, `Evidence to be supplied: [...]`, `2025-XX-XX`, `INSERT_SOURCE_URL_30`, `PASTE_SPOTIFY_TRACK_URL_HERE`, `SOURCE_PUBLISHER`, and Mad-Libs sentence frames left unfilled.

Three kinds the source separates:

- **Date placeholders:** `2025-XX-XX` in a date or access-date field, which renders as an error.
- **URL placeholders:** `INSERT_SOURCE_URL_##`, `PASTE_..._URL_HERE`, and links to subpages of example.com (`https://example.com/source1`, `/article`, `/news`).
  - The bare example.com domain is an ordinary template placeholder. The invented subpage is the tell.
- **Field placeholders:** bracketed or parenthesized prompts for the user, inside prose, lists, or under a bold "Evidence to be supplied:" label.

Caveat from the source: drafting templates written by humans carry blanks too. The tell is a blank left in delivered text.

Instead: Fill every blank with real content or remove the frame. Search for the fixed strings `[`, `XX`, `INSERT`, `PASTE`, `TODO`, and `example.com/` (`grep -F`) before delivering.

### 4.4 Editing instructions and notes left in comments

Watch for: _[Add/Check/Verify/Confirm] ... before [publishing/publication/submitting]_, _Editor/drafting/submission note_, _after the draft is accepted_, _once confirmed/available_, _source audit_, _Delete this section before submission_, _Reviewer note (for AfC)_.

The rest sit under [Editing notes left in comments](words-to-avoid.md#editing-notes-left-in-comments) in the word list.

Chatbots leave instructions for the human in HTML comments (and, in one source example, in plain text): fact-check this, add a source here, replace the placeholder, follow this procedure before publishing. They also annotate what they added, usually about notability or sourcing ("Written to Wikipedia Manual of Style. Neutral tone, sourced throughout.").

The notes sit inline, as a line before a heading, or as a block before the text, and run long, with numbered steps and dividers.

The source lists chatbot communication in comments among the most common current signs. Its caveat: a template's own boilerplate comment ("Add spouse if reliably sourced" in an infobox) is not this sign. Check whether the comment ships with the template before counting it.

Instead: The deliverable carries no notes to its author. Do the check, or tell the user in the conversation.

## 5. Markup and reference integrity

### 5.1 Wrong markup for the medium

Markdown syntax (`**bold**`, `## heading`, `[text](url)`, `---`) in destinations that use another language (wikitext, HTML, plain email, rich-text platforms), or a mix of both from a partial conversion. The double footprint (for example, Markdown headers plus fenced ` ```wikitext ` blocks) is a strong tell.

Markdown alone is weak evidence. Developers, researchers, technical writers, and experienced internet users often write it, in Obsidian and on GitHub, Reddit, Discord, and Slack. Markdown mixed with broken wikitext, or a fenced code block around the whole text, is the strong form.

Related: faulty wikitext syntax in general (a garbled submission template is the source's specimen), hallucinated wikitext, non-existent templates and template parameters, templates deleted after the model's cutoff, and plausible-sounding but non-existent categories. The source's caveat: humans get categories wrong too, so a bad category corroborates other signs and proves little alone.

Two paste effects the source documents:

- **Colon-letter strings can vanish.**
  - Copied LLM output does not always keep the colon and the word after it.
  - `{{DEFAULTSORT:Doe, John}}` arrives as `{{DEFAULTSORT, John}}`, `[[Category:Living people]]` as `[[Category people]]`, `Draft:Bringers of Darkness` as `Draft of Darkness`, and a `WP:SHORTCUT` as a bare `WP`.
  - Colon-number strings seem to come through.
  - The source calls the `Category people` form a strong tell, an error human editors do not typically make.
- **Escape wrappers.** A whole text wrapped in an escape tag (`<nowiki>` on a wiki), because the chatbot's clipboard carried HTML and the editor escaped it on paste.

Instead: Know the destination's markup and emit only that, syntactically valid. Never invent templates, categories, config keys, or link targets. Verify anything you didn't copy from a real source, and after a paste, check that every colon-letter string survived.

### 5.2 Tool residue

Machine artifacts pasted from chatbot UIs:

- **ChatGPT:**
  - `citeturn0search0`, `turn0image0`, `citeturn0news0`, `citeturn1file0`: link placeholders, first seen February 2025.
  - The same placeholders as a lone digit after a sentence wrapped in invisible private-use characters (it reads like a stray footnote number), or as `<ref name="0search12">`.
  - The four result types and the multi-digit index are the source's.
  - That the turn number can run past one digit is this skill's reading of the shape, not the source's.
  - `:contentReference[oaicite:0]{index=0}`, `oai_citation`.
  - `Example+1`, `Wikipedia+1`, `IT Governance+3ISO+3ISO+3`.
  - `({"attribution":{"attributableIndex":"1009-1"}})`.
- **Gemini:**
  - `[cite: 17]`, `[1, 2]`, `[3, 12, 13]`.
  - `[span_1](start_span)`, `[span_1](end_span)`.
  - `<mark>...</mark>` around pasted text, which the source reads as a likely vestige of its double-check highlighting.
- **Grok:**
  - `<grok-card data-id="..." data-type="citation_card">`.
  - `[](grok_render_citation_card_json={"cardIds":["..."]})`.
- **DeepSeek:**
  - `【85†L261-269】` lenticular-bracket citations.
  - Run-together domains like `medway.gov.ukmedway.gov.uk`.
- **Perplexity:**
  - `[attached_file:1]`, `[web:1]`.
  - `ppl-ai-file-upload` in a citation URL pointing at an Amazon S3 bucket.
- **Unclassified, seen since June 2026:**
  - `:::writing{variant="document" id="12345"}`, with `standard` and `chat_message` variants.
  - A French `écriture{...}` form whose key is the French word for variant.
  - A trailing `:::`.
- **URL trackers:**
  - `utm_source=chatgpt.com`, `utm_source=openai` (ChatGPT).
  - `utm_source=copilot.com` (Copilot), `referrer=grok.com` (Grok).
  - Gemini and Claude add them less often.
- **Footnote back-arrows:** `↩`.

Instead: These are always bugs. Run the first command in [SKILL.md step 4](../SKILL.md#4-self-review-pass): it matches every item above except the `+<number>` suffix forms (`Example+1`, `IT Governance+3ISO+3`), the bare Gemini `[1, 2]` markers, the `0search` ref name, the wrapped lone digits, run-together domains, and a trailing `:::` on its own.

Read by eye for those, and for any `utm_source=` beyond the hosts the command names (a lead to check, since newsletters and campaigns use the parameter too). A tracker carrying a chatbot's value shows the chatbot was involved with the URL, not that it wrote the sentence (5.3 has the caveat). Strip it either way.

### 5.3 Citation fabrication and sloppiness

Documented failure modes:

- Broken external links: several dead, never-archived links in one piece signal invented references.
- Invalid DOIs and ISBNs: checksums fail, or the DOI resolves to an unrelated paper (real-looking citation, wrong target).
- Book citations without page numbers: a plausible book, an unverifiable claim.
- **A real book and page without the claim:** the page's text doesn't contain it.
  - The clues the source names: a book on a general topic or one often cited in its field, and no link to an online copy (optional in a book citation, so a clue and never proof).
- Declared-but-unused references, undefined named references, wrong reference-reuse syntax, and footnotes attached to sentences they don't support. One specimen repeats the broken reuse marker after every full stop.
- Placeholder dates in citation fields (4.3).

Caveats the source attaches:

- A link that fails for you but works through a library, a URL a bot mangled, or one missing its start or end (a human paste) has another explanation the source names first.
- Undefined named references also come from copy-pasting another article.
- **Trackers:** a tracker such as `utm_source=chatgpt.com` near-definitively shows ChatGPT was involved (the rare exception: a URL Google indexed with the parameter already on it).
  - It does not show ChatGPT wrote the text: some people use a chatbot only to find citations for their own prose.
- On Wikipedia, a 2018 to 2023 editor bug inserted low-numbered PubMed references (a paper on rat livers cited in a list of Disney films). They look hallucinated and generally are not, and they need fixing either way.
- Stale access dates now sit on the source's historical list (section 7).

Instead: Cite only sources you actually retrieved and read. Verify every URL resolves, every DOI/ISBN matches the work, every page number contains the claim. A missing citation is honest, and a fabricated one is poison.

## 6. Process writing (summaries, commit messages, replies)

From the page's "edit summaries" and "comment-specific indicators" sections and its sister page on comments, generalized: AI process-writing over-justifies, in rigid formulae. The source lists AI edit summaries among the most common current signs. Watch for:

- **Virtue lists and compliance claims:**
  - First-person formal paragraphs itemizing virtues ("ensured neutral tone", "adheres to guidelines").
  - Preemptive compliance claims ("This draft is neutral and well-sourced and meets all standards").
  - Canned assurance vocabulary: _ensured that ... adheres to_, _refined_, _enhanced_, _enriched_, _streamlined_, _improved_, _revised_, _in compliance with_, _verifiability_, _neutrality_, _clarity_, _flow_, and the house rules named as a whole ("Wikipedia guidelines/style/standards").
  - That vocabulary is verbose yet unspecific, unlike a human's brief "removed excessive links per MOS:OVERLINK".
  - The more of these assurances stacked in one summary, the stronger the sign.
- **Procedure and minutiae:**
  - Exhaustive summaries of trivial changes.
  - Procedural statements about what was NOT changed: _preserved/retained X_, _avoided Y_, _while preserving the original meaning_. Humans rarely list what they didn't do, but a prompted model does.
  - Itemized markup minutiae: naming infobox or reference parameters and templates, with brackets and equals signs, at a granularity new editors never volunteer.
  - Stating the obvious about review feedback: "addressed reviewer feedback", "per reviewer feedback".
- **Sourcing talk:** overemphasis on citedness, "with sourced content", "added verified details", "with independent/reliable/secondary/peer-reviewed sources", instead of saying what the content is.
- **Transcript leaks:** a chat transcript at the head of a summary ("Claude responded: ...").

Era note from the source: older AI summaries were first person with AI vocabulary, emoji, or list markup. Newer ones are exhaustively procedural about the process and its compliance.

Human signs the source names: a terse "ce" or another common abbreviation, a comment aimed at other editors ("please cite a reliable source for this"), or a vague "made the tone a bit more neutral".

In replies, requests, and apologies the same machine shows. The comments page notes that newer comments reword the old phrases, so judge each passage by the purpose it serves, not by the exact words:

- **Assurances in place of evidence:**
  - "I assure you that", "I have taken the time to", "I have carefully reviewed", "aligns with Wikipedia's goals/mission".
  - "Going/Moving forward, I will", "I am committed to", "My aim/goal/intention is to", "If unblocked, I will".
- **Overjustification:** "These changes would make the article more ...", "would enhance the article's ...", and a closing sentence on how the edits improve things.
- **Denial of promotional intent:** "My intention is not to promote X but to provide information about X."
- **Set phrases:**
  - "I am happy to ...", "I respectfully request/contest ...", "To clarify,", "I understand the importance of ...", "I understand your concern(s) regarding ...".
  - "X, particularly Y" where the second clause merely narrows the first.
- **Uncertainty and requests for input:**
  - **Uncertainty:** "If there are specific areas/passages that ...", "Is the main concern related to ...?".
  - **Requests for input:** "I would appreciate/welcome any further feedback/guidance", "Could an experienced/uninvolved editor please review ...".
- **Deflection when questioned:**
  - **Downplaying AI use:** claiming human effort went in, or that the words reflect the author's own thoughts.
  - **Dismissal:** calling the concern "speculation", "subjective", "unsubstantiated", or "accusatory".
  - **Demands:** demanding "concrete evidence" or "concrete examples".
  - **Redirection:** "let's focus on the content instead".
- **The shape of the message:**
  - **Letter shape:** "Dear [name], I hope this message finds you well", "I am writing to ...", "Thank you for your time and consideration", a signature under an already signed comment.
  - **Half-hearted apologies:** "I apologize for any ... I may have caused", "could be interpreted/perceived as".
  - **Chat-log disclosures:** "You said:", "ChatGPT said:" left in the pasted text.

Caveats from the comments page: "concrete" is ordinary in the abstract-versus-concrete sense, a plain "I understand that ..." is not suspicious alone, and a formal letter style without other signs is not a reliable indicator (section 9).

These are rigid formulae: the more a summary deviates from the pattern, the less likely it is AI, even when long or formal.

Instead: Commit messages, summaries, and replies state what changed and why, in the project's conventional length and register. Don't certify your own compliance, congratulate yourself, or justify defensively: let the work show it. Answer a question with the fact or the diff, never with a pledge.

## 7. Historical tells, still worth avoiding

Common in older models, rarer now, still instantly recognizable. The dates the source gives are approximate:

- **Promotional, travel-guide tone (2023 to 2025):** _boasts a_, _vibrant_, _nestled_, _in the heart of_, _renowned_, _rich cultural heritage_, _gateway to_, _value-driven_.
  - **The full list:** under [Promotional language](words-to-avoid.md#promotional-language) in the word list.
  - **Where it showed:** press-release cadence for people and companies, heritage-speak for places, even when the prompt asked for an encyclopedic style.
  - **Its arc:** obvious superlatives like "the best" were rare even then. The tone faded from about 2024 and is no longer common in newer output unless a user asks for it.
  - **What remains:** newer output still skews positive and verbose by default, the source notes among its ineffective indicators.
  - **Promotion by selection:** the source adds that AI articles stay promotional in what they include (awards, coverage) even when the prose is not.
- **Disclaimers and refusals:**
  - **Knowledge-cutoff statements (2022 to 2023):** _as of my last knowledge update_, _up to my last training update_, from models with a fixed cutoff and no retrieval.
  - **Didactic disclaimers (2023 to 2024):** the source files them under hedging disclaimers, catalog 4.2, and not on its historical list.
  - **Prompt-refusal residue:** _as an AI language model_, _as a large language model_, _I cannot ... but I can..._, _I'm sorry_. Outright refusals are now rare.
- **Endings and punctuation:**
  - **Section summaries:** _In summary_, _In conclusion_, _Overall_, sections titled "Conclusion" that restate the piece, paragraph-final restatements.
  - **Why summaries linger:** old models stay in use because they are cheap, so this still appears after 2024, much less.
  - **Em dashes (2022 to September 2026):** the source's entry moved here. This skill's rule and the allowed uses stay in 3.4.
  - **Abrupt cutoffs:** text that stops mid-sentence from a token limit. A mangled paste or a copied text can look the same.
- **Stale access dates:** a citation accessed a year before the edit was made. Newer chatbots seldom do this, and copied citations, offline work, and batch merges produce old dates legitimately.
- **Forced synonym cycling (elegant variation):** repetition penalties in older models rotated synonyms for the same referent, blurring it with each rotation.

One synonym-cycling rotation: "the constraints of socialist realism", then "the challenging climate of Soviet artistic constraints", then "state-imposed artistic norms". Call the same thing by the same name every time, because repetition of the right word is clarity, not a defect.

Caveats on synonym cycling: some non-native English writers are taught to avoid repetition too, and pieces added in separate edits, each generated in isolation, may not show it. The source reclassified it as historical in 2026.

Deliver complete text that ends when the content ends: no recap, no disclaimer, no apology.

## 8. Write like a human (positive signs)

Patterns empirically more common in human writing. Use them:

- **Plain language:**
  - Simple _is/has_ phrases: "there is a", "it has a".
  - Plain words over stiff synonyms: _wrote_ not _authored_, _used_ not _utilized_, _moved_ not _relocated_, _tried_ not _attempted_, _died_ not _passed away_.
  - Definite statements when true: "was the first", "is the only", "one of the best". Commit, and don't sand every claim down to hedged mush.
  - Natural qualifiers and intensifiers where uncertainty is real: _very_, _perhaps_, _tends to_.
  - Ordinary wordy constructions in moderation: "as a result of", "in order to", "all of the", "a part of", "the fact that". Human prose has texture, and ruthlessly "optimized" prose reads generated.
- **Plain habits:**
  - A terse note where a note is due: "ce", "typo", "fix link".
  - Being able to explain any choice you made in the text. If asked why a sentence, source, or number is there, have a real answer.
  - A voice that matches your other writing. The source reads a sudden jump to flawless prose against an author's other messages as a sign, and a style that held steady since before late 2022 as a human one.

## 9. Do not overcorrect (ineffective indicators)

The page lists signals that do NOT indicate AI. Don't contort writing to avoid them, and don't cite them when auditing:

- **Prose that is not a sign:**
  - Perfect grammar, or formal, academic, "fancy" prose in general (only the specific vocabulary above is flagged).
  - Mixed casual/formal register (a human trait: field-specific, generational, or just a preference).
  - A "bland" or "robotic" feel as a vibe, without specific signs.
  - Ordinary transition words in isolation (an occasional "However" is fine, while formulaic sentence-initial "Additionally," is the flagged form).
  - Letter-like formalities in isolation: the comments page notes that letters and emails read that way long before LLMs, and that newer editors write that way for reasons of their own.
- **Sourcing and markup that are not signs:**
  - Unsourced content (mostly human), or conversely present-but-real citations.
  - Correct markup, or bizarre markup errors of the human kind: a stray `<span>` points at a browser extension or a translation tool, and `''Catch-22 i''s` at a visual-editor slip.
- **Scores that are not signs:**
  - A detector score on its own. The tools beat chance and still err, and paraphrase, markup, spacing changes, and models they were not trained on throw them.

Also from the source's caveats: humans detect AI text at or barely above chance. In a 2025 preprint, expert annotators caught 90% of AI text and misflagged 3.3% of human text, and participants who rarely used LLMs were near coin-flip. False accusations drive people away, so before claiming AI, ask whether confirmation bias is doing the work.

Two dates weigh heavily. A Wikipedia edit made before 30 November 2022, ChatGPT's launch, is one the source treats as safely human. Paid models existed before that and wrote at least one published Wikipedia piece, so take the date as strong evidence, never proof.

The corrective framings of 4.2 cut the other way: almost unheard of in AI output before July 2026, so an earlier text that carries them is less likely to be AI.

Human writing is drifting toward LLM style as people absorb it, and the reverse is not happening: LLM output is not drifting toward human writing. So in audit mode: report signs and density, state likelihood, never claim certainty.

The deeper problems behind the signs (fabrication, unverified claims, promotion) matter more than the surface tells. Fixing only the surface makes text harder to check, not better.
