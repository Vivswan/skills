# Vale styles

Two skills ship their rules as [Vale](https://vale.sh) styles, each inside its own folder under `vale/`. A consumer pins this repository by sha and points Vale at the checkout root, so a skill and its lint move together.

Vale names each rule `skills.<skill>.vale.<Rule>`. The rules, by the skill that ships them:

`/working-text`:

- **UnitLength:** a paragraph or list item over 70 words

`/natural-writing`, two rules derived from the upstream `/unslop` skill's text:

- **AIVocabulary:** unslop rules 7 and 8 (AI vocabulary, fancy ways to say "is")
- **PlainWords:** unslop rules 23 and 31 (filler phrases, plain words)

`/natural-writing`, four rules from the lists of `references/words-to-avoid.md`:

- **Vocabulary:** vocabulary and copula avoidance
- **Significance:** inflated significance
- **Formula:** formula endings with weasel attributions and promotional words
- **TrailingParticiple:** sentence-final participles

One owner per token: no word or phrase is listed by two rules, so a word-level hit is reported once. A phrase rule can still overlap a word rule (`pivotal role` in `Significance`, `pivotal` in `AIVocabulary`), and then both report, which is right: two different tells.

[tests/repo/vale-styles.test.ts](../tests/repo/vale-styles.test.ts) pins three things:

- **Ownership:** the exact-token ownership above
- **Source:** every token's presence in the skill text it comes from (the two unslop-derived rules excepted, since that text lives upstream)
- **No stray rules:** no other `.yml` sits under `skills/`, since Vale would read it as a rule

## Wiring a consumer

Check this repository out at a pinned sha, then in `.vale.ini`:

```ini
StylesPath = .skills
MinAlertLevel = error

[*.md]
BasedOnStyles = skills
```

Vale reads the `*.yml` files under the named folder and ignores everything else there. A page that quotes the tells as examples (a style guide, this repository's own skill pages) is not a page to lint with them.

## Verifying a change

Create the control file and run Vale:

```sh
{
  printf 'A robust plan is the focal point, ensuring we delve into it. '
  printf 'In order to ship, not just this one.\n\n'
  printf 'w%s ' $(seq 71)
  echo
} > control.md
vale --config <ini pointing at the checkout root> --output line control.md
```

Each of the seven rules fires exactly once on its planted token (three long lines are wrapped here):

```text
control.md:1:3:skills.natural-writing.vale.Vocabulary:'robust' is an AI tell
control.md:1:22:skills.natural-writing.vale.Significance:'focal point' claims significance
control.md:1:33:skills.natural-writing.vale.TrailingParticiple:', ensuring' is trailing analysis
control.md:1:47:skills.natural-writing.vale.AIVocabulary:'delve' is an AI tell
  (unslop rules 7 and 8)
control.md:1:62:skills.natural-writing.vale.PlainWords:Write 'to' for 'In order to'
  (unslop rules 23 and 31)
control.md:1:80:skills.natural-writing.vale.Formula:'not just' is a formula
control.md:3:1:skills.working-text.vale.UnitLength:71 words in one paragraph or list item;
  the cap is 70
```
