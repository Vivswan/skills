# Signs of AI writing: style, chat artifacts, and markup

Sections 3 to 5 of the [signs catalog](signs-catalog.md): how the text looks, what leaked into it from the chat, and whether its markup and references hold. The catalog page carries the source pins and the framing notes that apply to every entry here.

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
