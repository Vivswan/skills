# Words and phrases to avoid

Term lists from [Wikipedia:Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing) and the pages it points at (the catalog header lists them with the revisions read), grouped by pattern for scanning a draft against.

- The lists are written for reading, not for `grep -f`. For mechanical checks, use the two grep commands in [SKILL.md step 4](../SKILL.md#4-self-review-pass).
- Dash punctuation and tool residue are hard errors. The vocabulary grep is a prompt to reread.
- A hit is not automatically wrong. It means reread the sentence against the catalog and rewrite if the underlying pattern is there.
- Clusters of hits are the real signal.

## AI vocabulary (empirically overused words)

additionally (sentence-initial), align with, boasts, bolstered, causal (Grok), correlate (Grok), crucial, deep dive, delve

emphasizing, empirical (Grok), enduring, enhance, fostering, garner, highlight (verb), highlighting, interplay, intricate, intricacies

key (adjective), landscape (abstract noun), meticulous, meticulously, pivotal, robust, showcase, showcasing

tapestry (abstract noun), testament, underscore (verb), underscores, valuable, vibrant

Era notes, the source's breakdown by model generation, with rough cutoffs:

- **2023 to mid-2024 (GPT-4):** additionally, boasts, bolstered, crucial, delve, emphasizing, enduring, garner, intricate, intricacies, interplay, key, landscape, meticulously, pivotal, underscore, tapestry, testament, valuable, vibrant
- **Mid-2024 to mid-2025 (GPT-4o):** align with, bolstered, crucial, emphasizing, enhance, enduring, fostering, highlighting, pivotal, showcasing, underscore, vibrant
- **Mid-2025 to mid-2026 (GPT-5):** emphasizing, enhance, highlighting, showcasing, plus the coverage boilerplate below
- **Mid-2026 on (GPT-6):** challenge, clearer, dependable, echoed, foster, leverage, matters, multifaceted, practical, prioritize, quietly, steady, universally, with far more periods and commas and sentences held to 8 to 20 words

The source tags its one citation for the GPT-6 era as possibly unreliable, so those words stay out of the main list and the grep. Grok adds causal, correlate, and empirical, and still overuses underscore in 2026. Context counts: underscore as a figure of speech is the tell, the character or a film score is not.

## Inflated significance and legacy

stands as, serves as, is a testament, is a reminder, vital role, significant role, crucial role, pivotal role, pivotal moment, key moment, underscores its importance, highlights its significance, reflects broader, symbolizing its ongoing, enduring legacy, lasting legacy

contributing to the, setting the stage for, marking the, shaping the, represents a shift, marks a shift, key turning point, evolving landscape, focal point, indelible mark, deeply rooted, forms part of the wider, the distinction matters because, the distinction is important because

generated debate, prompted broader reflection, shaped emerging discussions, shaped conversations about, shaped discussions about, shaped debate about, contributed to wider discussions, remained part of debates, raising philosophical questions

reflects the importance of, reflected the growing influence, contributes to the broader history, providing evidence of the vocabulary and social significance, an important center for, solidify its role as

## Promotional language

The source lists this tone under its historical indicators (2023 to 2025). The words stay here because older models still produce them and four of the Vale rules are derived from this list (a test holds their tokens to it).

boasts a, vibrant, rich, profound, enhancing, showcasing, exemplifies, commitment to, natural beauty, nestled, in the heart of, groundbreaking, renowned, featuring, diverse array, seamlessly, rich cultural heritage, stunning, breathtaking, gateway to, value-driven, state-of-the-art

## Coverage and notability boilerplate

independent coverage, media outlets, music/business/tech outlets, trade publications, cited in, profiled in, featured in, documented in, has been mentioned in, extensively documented across, significant coverage, widely-read outlets

active social media presence, strong digital presence, maintains a social media presence, Awards and recognition (section heading), Recognition (section heading)

## Identification by primary or tertiary sources

databases/records/listings/filings/materials identify/list/describe [subject] as, was identified by [source] as, identified X as, is listed in, their professional profile lists, institutional record lists, curriculum vitae records, biography records that, personal website identifies

reported on, quoted X concerning, the article identified X as

## Superficial trailing analysis (sentence-final participles)

`, highlighting`, `, underscoring`, `, emphasizing`, `, ensuring`, `, reflecting`, `, symbolizing`, `, contributing to`, `, cultivating`

`, fostering`, `, encompassing`, `, enhancing`, `, demonstrating`, `, confirming`, `, illustrating`, `, facilitating`

valuable insights, resonate with

## Weasel attributions

industry reports, observers have cited, observers have noted, experts argue, some critics argue, several sources, several publications, described in scholarship, researchers and conservationists, widely regarded, widely interpreted

frequently mentioned as, media outlets have noted, modern researchers treat, industry publications such as

## Formula endings and framings

despite its, despite these challenges, faces several challenges, future outlook, future prospects, future challenges, for the coming decades, continues to thrive, positions them as, in summary, in conclusion, overall (sentence-initial), it's important to note, it is important to note, it's crucial to note, worth noting, may vary

## Copula avoidance

serves as a, stands as a, marks a, functions as a, operates as a, represents a, boasts, features a, maintains a, offers a, refers to, holds the distinction of, began his career as, began her career as, ventured into

Not a copula swap: has in the present perfect, as in "has been featured".

## Vague connection or association

in connection with, in connection to, connected with, connected to, in association with, associated with, became associated with, has been associated with, associated principally with, particularly associated, widely associated

## Negative parallelisms

not just, not only ... but also, isn't just, doesn't just, it's not ... it's, is not ... but, no ... no ... just, rather than (as a reversed parallelism), rather than simply, `praised X but questioned Y`, `his life, however, took a path that`

## Chat and disclaimer artifacts

I hope this helps, of course!, certainly!, you're absolutely right, would you like, is there anything else, let me know, here is a, here's a, detailed breakdown, a Wikipedia-style article, encyclopedia-style draft, let's walk through this, that is the button you want

You said:, ChatGPT said:, Claude responded:

should be treated as ... rather than, should be presented as ... rather than, does not by itself establish, does not establish that, should not be confused with, should be distinguished from, based on available information

while specific details are limited, not widely documented, aren't widely documented, not publicly available, in the provided search results, my analysis is based on, I've inferred, maintains a low profile, keeps personal details private

as of my last knowledge update, up to my last training update, as an AI language model, as a large language model, I'm sorry, I cannot

## Placeholders

`[Your Name]`, `[Describe`, `[link to`, `[Year]`, `[Founder Names]`, `(Add your`, `(If available)`, `Evidence to be supplied:`, `XX-XX`, `INSERT_`, `PASTE_`, `SOURCE_PUBLISHER`, `example.com/source1` (any example.com subpage), `TODO`, `TBD`

## Editing notes left in comments

add/check/verify/confirm ... before publishing, before publication, before submitting, editor note, drafting note, submission note, after the draft is accepted, once confirmed, once available, source audit

delete this section before submission, reviewer note (for AfC), add if available with citation, written to Wikipedia Manual of Style, sourced throughout

## Process writing (summaries and self-reports)

ensured that ... adheres to, refined, enhanced, enriched, streamlined, improved, revised, in compliance with, complies with, verifiability, neutrality, neutral tone, encyclopedic tone, clarity, flow, Wikipedia guidelines, Wikipedia standards

preserved, preserving, retained, retaining, avoided, avoiding, ensured, ensuring, aimed to, aiming to

with sourced content, with sourced information, added sourced information, added verified, with independent sources, with reliable sources, with secondary sources, with third-party sources, with peer-reviewed sources

per reviewer feedback, addressed reviewer feedback, addressing reviewer feedback

## Replies, requests, and apologies

From the source's page on comments. Newer comments reword these, so judge a passage by the purpose it serves, not by the exact words.

I assure you that, I have taken the time to, I have carefully reviewed, going forward I will, moving forward I will, I am committed to, my aim is to, my goal is to, my intention is to, aligns with Wikipedia's goals, aligns with Wikipedia's mission, if unblocked I will

these changes would make the article, would enhance the article's, my intention is not to promote ... but to

if there are specific areas that, if there are specific passages that, if you have any concerns regarding, I would appreciate any further feedback, I welcome any additional guidance, could an experienced editor please review, could an uninvolved editor please advise, is the main concern related to

speculation, speculative, subjective, unsubstantiated, unsupported, unwarranted, accusatory, impressions, interpretation, concrete evidence, concrete examples, dismissive, let's focus on, let's keep this discussion focused on

I am happy to, I'm happy to, I would be happy to, I respectfully request, I respectfully contest, to clarify, just to clarify, I would like to clarify, I understand the importance of, I understand your concern regarding, I understand your concerns regarding, I understand that Wikipedia has strict, `X, particularly Y`

Dear [name], I hope this message finds you well, I am writing to, thank you for your time and consideration, thank you for your understanding and cooperation

I apologize for any, may have caused, could be interpreted as, could be perceived as

## Tool residue (grep patterns)

```text
turn0search
turn0image
turn0news
turn1file
oaicite
oai_citation
contentReference
attributableIndex
attached_file
grok-card
grok_render_citation_card_json
【
[cite:
[web:
start_span
end_span
<mark>
ppl-ai-file-upload
:::writing
writing{variant="document" id="12345"}
utm_source=chatgpt.com
utm_source=openai
utm_source=copilot.com
referrer=grok.com
↩
```

Read by eye, since no grep term fits them: the `+<number>` suffix forms (`Example+1`, `Wikipedia+1`, `IT Governance+3ISO+3`), bare Gemini markers like `[1, 2]`, a `<ref name="0search12">`, a lone digit after a sentence wrapped in private-use characters, a trailing `:::` on its own, and run-together domains like `medway.gov.ukmedway.gov.uk`.

## Punctuation and formatting (this skill's rules)

- **Dash as a sentence-level connector:** em dash (—), en dash (–), or spaced hyphen ( - ).
  - The dash grep in [SKILL.md step 4](../SKILL.md#4-self-review-pass) flags the em dash and the spaced forms.
  - Rule 7 under [step 3](../SKILL.md#3-write-or-edit) owns the rule and its style-guide exception.
  - The source lists em-dash overuse under its historical indicators, dating the sign 2022 to September 2026. The rule here does not depend on the source.
- Bold-label bullets: [SKILL.md rule 8](../SKILL.md#3-write-or-edit) owns the prohibition, and the [skill page's scope note](../SKILL.md) has the exception for repository documentation.
- Curly quotes, emoji, Title Case headings, horizontal rules: [catalog section 3](signs-style-and-markup.md#3-style-and-formatting) owns these rules.
