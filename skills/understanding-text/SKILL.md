---
name: understanding-text
description: "Use when writing or reviewing text a reader studies to understand or decide: a study page or question bank, a proposal, an experiment write-up, a report, a tutorial, a blog post. Not for text a colleague scans to get work done, which the working-text skill owns."
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Understanding Text

This skill governs text a reader studies to understand or decide: a study page, a question bank, a proposal, an experiment write-up, a report, a tutorial, a blog post. It owns only what differs from working text. The shape rules are the `/working-text` skill's, read first and not restated here.

> Text the reader studies and gets. One page owns each idea, a small figure sits beside each concept that reads faster drawn, every source is a link in the sentence that needs it, and every number was recomputed.

## The two kinds of text

|                      | working text                               | understanding text                                         |
| -------------------- | ------------------------------------------ | ---------------------------------------------------------- |
| the reader asks      | what do I do, where is it                  | how does this work, should we, what did we find            |
| the reader does      | scans, acts, leaves                        | reads one section closely, then skims to find a fact again |
| a fact is wrong when | a path, a command, or a symbol is not real | a number, a formula, a claim, or a citation does not hold  |
| the picture          | captured output, an architecture diagram   | a small figure per concept                                 |
| a source             | the repository's own file                  | the paper, the benchmark, the system                       |

A document can hold both. A proposal's method is understanding text, and its "how to run it" section is working text. Each part follows its kind, and the `/writing-loop` skill runs its passes over either.

## The specimen

One paragraph of a study page, a worked example of what a larger vocabulary does to a model's compute, as it was:

```markdown
<b>Read the example.</b> The LM head FLOPs <b>triple</b> despite the shorter sequence,
$\frac{750\cdot128{,}000}{1{,}000\cdot32{,}000}=3\times$, and so do the logit elements. Per-token layers fall to
0.75x, and the quadratic attention term to $\left(\frac{750}{1{,}000}\right)^2=0.5625\times$, 43.75% less.
```

The same facts, shown:

```markdown
<b>Read the example</b> (1,000 to 750 tokens, 32K to 128K vocabulary):

| Term                             | Ratio                                            | Result                          |
| -------------------------------- | ------------------------------------------------ | ------------------------------- |
| LM head FLOPs and logit elements | $\frac{750\cdot128{,}000}{1{,}000\cdot32{,}000}$ | 3x despite the shorter sequence |
| Per-token layers                 | $\frac{750}{1{,}000}$                            | 0.75x                           |
| Quadratic attention term         | $\left(\frac{750}{1{,}000}\right)^2$             | 0.5625x, 43.75% less            |
```

The reader gets the three ratios in one glance. Every number and every qualifier survived, "despite the shorter sequence" included. That is the whole discipline: the device changes, the facts do not.

## What working-text already owns

Read the `/working-text` skill first. These rules hold here unchanged, and this page does not repeat them:

- the device picked from the content, and the gain test on every device change
- the two layers the skimmer reads, the point first in every section, headings that tell the story
- one idea per paragraph, one level of nesting, a fence for machine text only
- one term per thing, a gloss at first use, a mechanism named by what it does
- a link in the sentence that needs it, never a links or references section
- the dead-path check on every repository path a page names

## Structure: one owner page per idea

- **One owner page per idea.** Any other page that needs the idea gives one line and a link to the owner. Two pages teaching one idea drift into two versions of it.
- **One tree per page kind.** Pages of one kind (an idea page, a question page, one experiment's report) share one tree of headings, so the reader knows where to look before reading. The `/think-in-trees` skill draws the tree and runs its checks on it.
- **A question asked is answered.** A sub-question with no answer, a "see above" with nothing above, a verdict with no reasoning, a symbol used and defined nowhere: each is a hole to fill from the source, never to cut.
- **The owner map is the document's glossary.** One table for the whole document, kept beside it and never published as a page of links.

```markdown
| Concept         | Aliases                       | Owner                           |
| --------------- | ----------------------------- | ------------------------------- |
| KV cache        | key-value cache, kv-cache     | serving/kv-cache.md             |
| tied embeddings | weight tying, embedding tying | tokenization/tied-embeddings.md |
| perplexity      | PPL                           | evaluation/perplexity.md        |
```

The structure pass writes it, the links and consistency passes read it, and the `/writing-loop` skill's link audit reads it.

## Figures

A figure earns its place when the reader gets the concept faster from it than from the words. What earns one:

| Kind                          | Example                                                       |
| ----------------------------- | ------------------------------------------------------------- |
| a mechanism                   | data or gradients moving, a cache filling, a mask over a grid |
| a shape                       | a curve, a U, a threshold, a crossover, growth or decay       |
| a comparison of sizes         | a few bars on one axis, a stacked bar of memory or time       |
| order over time               | a timeline, a schedule, before and after                      |
| a layout                      | devices, memory levels, tokens in a sequence, matrix blocks   |
| a formula, labelled           | each term of an equation named under it                       |
| a worked example as a picture | the page's own numbers, drawn                                 |
| a decision                    | a small tree of the page's own conditions                     |

What never earns one: decoration, a single number, a picture of a table that already reads well, a copy of a figure on the same page or on the owner page.

- **Small.** One concept, about 25 words of text, a title that says what it shows, direct labels, no legend when the labels fit.
- **Placed right after the text that introduces the concept.** The owner page gets the figure, never a page that only mentions the concept. No cap per page: six concepts that each gain from a picture get six.
- **Every number in the figure is in the text,** with the same qualifier ("about", "at the margin"). An example is labelled "illustrative". A figure adds no claim the page does not make.
- **Never a repeat** of a neighbouring figure or table: keep one of the two.
- **Alt text is one sentence** saying what the figure shows, with no link and no markup.

The format follows what the figure is:

| Figure                            | Format                                                                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| a drawn figure in a Markdown page | an SVG file, `width` and `height` set on the root (Notion showed a root without them at 300 px wide, in one bank's run; its docs do not say) |
| a screenshot or a photo           | PNG                                                                                                                                          |
| a flow the renderer draws         | Mermaid, the `/working-text` skill's rule                                                                                                    |

A chart is drawn with the `/dataviz` skill where installed. Look at every figure you made, rendered, before you place it.

## Links

- **The first body mention of a concept another page owns links to the owner.** The body is every editable line in reading order: a question's text, the one-line summary at the top, a table cell, a bold lead. A heading is not the body, so the first line after it carries the link. Later mentions stay plain: one link per owner page per page, so when one page owns two concepts named here, the first mention of either carries the link.
- **A source links inline at its first mention:** a paper, a method, a benchmark, a dataset, a system. As the phrase, or as a bracketed citation, beside the owner link where there is one, whether or not the page uses a result from it.

```markdown
the [canonical tokenization bound](https://arxiv.org/abs/<id>) holds
21% fewer tokens ([Author et al., 2021](https://arxiv.org/abs/<id>))
```

- **The abstract page over the PDF,** the publisher's or project's own page otherwise, never a search result. Every URL is opened and its title checked against the claim. A link that cannot be checked is not added, and the notes say so.
- **One link per source per page.**
- **Never in a heading, in code, or in alt text.** Never a links, references, citations, navigation, or further-reading section: the `/working-text` skill's rule.
- **A common word is not a concept to link:** "bits per byte", never "token".

## Words

- **One name per thing across the whole document,** not only the page: the owner map's name.
- **Every symbol is glossed on first use on each page,** and one symbol never means two things in one document.
- **A stray mention is settled.** A concept named in passing that the page neither teaches, links, nor needs is cut when the page does not need it, linked when it does, and moved to its owner when it is real content on the wrong page.

## Correctness

- **Recompute every number:** counts, sizes, ratios, percentages.
- **Check each formula:** its symbols, signs, factors, and dimensions, and that each step follows from the last.
- **Check each number tied to a source against the source:** a result, a hyperparameter, a year, an author. What cannot be checked is marked unverified where it appears, with what would settle it.
- **Keep every hedge the source needs:** "about", "can", "at most", "in that setup". Nothing claims more than its source.
- **A verdict follows from its own answer.** A page's conclusion is derivable from the evidence above it.
- **Text, tables, figures, and alt text agree** on every number, label, and symbol.

## Locked regions

Text the owner locked is never edited: a question quoted as it was asked, a recorded verdict, a transcript. A stray mention inside it stays, a link it already carries stays, and no new link or figure goes inside it. The brief names what is locked.

## Review Criteria

- **Structure:**
  - An idea taught on two pages, or a concept a page teaches that the owner map gives no owner.
  - Pages of one kind with different heading trees.
  - A question asked and not answered, or a pointer ("see above", a section number) that points at nothing.
- **Figures:**
  - A figure that is decoration, a single number, a picture of a table beside it, or a repeat of a neighbour.
  - A number in a figure absent from the text or carrying another qualifier, or an example not labelled illustrative.
  - A figure away from the text that introduces its concept, or on a page that only mentions the concept.
  - A concept that reads faster drawn with no figure.
  - A drawn figure shipped as a raster, an SVG root without `width` and `height`, or alt text carrying a link or markup.
- **Links:**
  - A concept another page owns named plain before its first link, or a second link to one owner or one source on a page.
  - A source named with no link at its first mention, a PDF or search-result link, or a link whose page title does not match the claim.
  - A link in a heading, in code, or in alt text, or a links, references, citations, navigation, or further-reading section.
- **Words:** two names for one thing anywhere in the document, a symbol used before its gloss or meaning two things, or a stray mention left standing.
- **Correctness:**
  - A number that does not recompute, a formula whose step does not follow, or a source number that disagrees with the source.
  - A hedge dropped, or a verdict that does not follow from its own answer.
  - Text, a table, a figure, or alt text disagreeing on a number, a label, or a symbol.
  - An unchecked claim presented as checked.
- **Locked regions:** an edit inside a locked region, or a link or a figure placed there; what the locked text already carried stays.
