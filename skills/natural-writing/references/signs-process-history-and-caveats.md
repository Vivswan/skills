# Signs of AI writing: process writing, historical tells, and what is not a sign

Sections 6 to 9 of the [signs catalog](signs-catalog.md): the rigid formulae of summaries, commit messages, and replies, then the tells that went historical, the patterns of human writing, and what is not a sign. The catalog page carries the source pins and the framing notes that apply to every entry here.

## 6. Process writing (summaries, commit messages, replies)

From the source page's "edit summaries" and "comment-specific indicators" sections and its sister page on comments, generalized: AI process-writing over-justifies, in rigid formulae. The source lists AI edit summaries among the most common current signs. Watch for:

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

The source page lists signals that do NOT indicate AI. Don't contort writing to avoid them, and don't cite them when auditing:

- **Prose that is not a sign:**
  - Perfect grammar, or formal, academic, "fancy" prose in general (only the specific vocabulary in 2.1 is flagged).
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
