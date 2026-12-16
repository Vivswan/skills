<!-- /pr-and-issue-discipline shape: additive feature.
Copy the part above the horizontal rule into .github/PULL_REQUEST_TEMPLATE/. The comments vanish when the body renders.
Use it for something new, added beside what exists. Its flow may still show what happened without it.
The filled example sits under the rule at the end. -->

## What this adds

<!-- the flow, when the addition changed one: one Mermaid block with a before and an after subgraph, or one short sentence -->

```mermaid
flowchart LR
  subgraph before
    a1[step] --> a2[step]
  end
  subgraph after
    b1[step] --> b2[new step] --> b3[step]
  end
```

<!-- the real capture of the new capability, complete enough to stand alone: a command and its output, or, for a page or a config, the lines as sed -n prints them -->

```text
$ command
output
```

## How

<!-- 3 to 6 bullets, one sentence each, about 15 words, a bold lead-in. The mechanism, never the flow again.
When the diff touches a library-shaped category, the last bullet is **Library:** package, covers what
(or: searched where; none fits because) -->

- **...**
- **...**
- **...**

## Proof

<!-- 2 to 4 bullets: focused tests or stable checks, latest totals only -->

- **Tests:** ...
- **Gate:** ...

<!-- A PR whose detail fits above has no Technical details section. Add one, collapsed, only for facts written for a bot reviewer or the next agent. -->

---

Above the rule is the template. Its rules are the comments, read raw or in the PR edit box.

Filled, from a CI matrix that learned to build only the shards a change reaches:

````markdown
## What this adds

```mermaid
flowchart LR
  subgraph before
    a1[push] --> a2[every context] --> a3[every shard built]
  end
  subgraph after
    b1[push] --> b2[changed contexts] --> b3[dependency closure]
    b3 --> b4[shards in the closure only]
  end
```

```text
$ bun run shards --changed
manifest build/image-sets.json v3: 5 contexts, files and dependencies validated against the checkout
changed: api -> dependency closure {base, api} -> shards: [base, base+api]
```

## How

- **Validates the manifest** against the checkout before anything else runs.
- **Dependencies are declared per context** in the manifest, and the closure is transitive over
  them.
- **The matrix is one shard per closure entry,** in the manifest's own order.
- **Library:** `ajv`, covers the manifest schema validation.

## Proof

- **Tests:** manifest validation and shard-resolution cases pass (2 new).
- **Gate:** `bun run check` green.
````

Its detail fits in part one, so it has no part two.
