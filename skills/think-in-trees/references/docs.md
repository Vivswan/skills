# A Docs Site as a Tree

A reader arrives with a question. The first level is the kind of question, and a page is named like the screen or the job it describes. Names are invented, and the shapes are real.

Inside a page, a list is a tree too. Its specimen is this skill's own page, with its real names.

## Runbooks by situation

**Before:** 24 runbooks in one folder, four kinds of situation interleaved, "something broke" with no home.

```text
docs/runbooks/
  add-a-cloud.md  dead-disk.md  canary-fired.md  migrate-the-pool.md
  new-tv.md  roll-back.md  add-a-machine.md  compromised-machine.md
  resize-a-volume.md  new-laptop.md  add-an-app.md  billing-stopped.md
  restore-one-app.md  filter-a-device.md  runner-down.md  move-an-app.md
  restore-everything.md  yearly-drill.md  pending-reboot.md  ...
docs/decisions.md     30 sections in arrival order, two of them about the same tool
```

```text
docs/
|-- apps/         home-automation.md  media.md  wiki.md
|-- runbooks/
|   |-- incidents/    something broke
|   |   |-- canary-fired  compromised-machine  billing-stopped
|   |   `-- runner-down  pending-reboot
|   |-- changes/      I want to change the lab
|   |   |-- add-an-app  add-a-machine  add-a-cloud  move-an-app
|   |   `-- roll-back  upgrade-the-kernel
|   |-- storage/      disks and backups
|   |   |-- migrate-the-pool  resize-a-volume  restore-one-app
|   |   `-- restore-everything  yearly-drill  dead-disk
|   `-- devices/      things that join
|       `-- new-tv  new-laptop  filter-a-device
`-- decisions.md  eight families, a contents list on top
```

**What it showed:** the four kinds, and three apps with enough human steps for a page each. A decisions file written in arrival order carried duplicates that only grouping into families exposed.

**What changed:** a pure move with links repointed, and the decisions file regrouped into families, kept as one file at the owner's word.

## A page per screen

**Before:** `docs/{start, use, run, about}`, where `run/` held eight unrelated pages and meant nothing to the reader.

```text
docs/
  start/   with-an-agent.md  by-hand.md  from-a-terminal.md
  use/     publish.md  who-can-open.md  manage.md  agent-tools.md  back-up.md
  run/     update.md  remove.md  settings.md  domain.md  activity.md
           usage.md  problems.md  refuses.md
  about/   security.md  how-it-is-built.md  limits-and-cost.md (181 lines, 7 topics)
```

```text
docs/
|-- start/        install
|   `-- with-an-agent  by-hand  from-a-terminal  with-opentofu
|-- sites/        publish and manage
|   `-- publish  who-can-open  manage  agent-tools
|-- dashboard/    one page per screen, in the side menu's order
|   `-- sites  activity  usage  access  domain  settings
|-- upkeep/       looking after an install
|   |-- update  back-up  remove
|   `-- cost/     what-can-cost-money  limits  what-one-action-costs
|-- fix/          when something goes wrong
|   `-- an-install-step-fails  refuses  problems
`-- about/        security  between-sites  how-it-is-built
```

**What it showed:** the docs tree should mirror the product's own tree. "Something went wrong" lived in three folders, and one 181-line page held seven topics.

**What changed:** pages moved and split, no text rewritten, and the sidebar order became the tree order.

## A list on a page

**Before:** one skill page's rules section, ten bullets in a row, three of them over 220 characters, read as a wall. The lines are cut after each rule's name.

```text
- **The layout is for the reader, a human or the next agent, not only the code.** ...
- **Group by concept, never by kind.** ...
- **A node name says what is under it,** ...
- **One place per thing.** ...
- **Mirror trees:** ...
- **Kinds are branches, not if-branches.** ...
- **Some leaves are pinned from outside.** ...
- **The listing is the tree.** ...
- **The picture reads in one pass.** ...
- **Two renderings.** ...
```

```text
Rules That Held in Every Run
|-- the shape of the tree   for the reader  by concept, never by kind  mirror trees
|                           a variant is a branch
|-- the nodes               a name says what is under it  one place per thing
|                           leaves pinned from outside
`-- the picture             the listing is the tree  reads in one pass  too much on a line
                            two renderings  the expanded tree
```

**What it showed:** three branches nobody had drawn, and two siblings using "kind" in two senses: "never by kind" (a file type) and "kinds are branches" (a variant).

**What changed:** the page carries the three parents with twelve leaves, the ten rules and two sentences split from them, and the second sibling says what it means, a variant.

## Rules on this surface

- **A page about a screen is named like the screen,** and a page about a job is named like the job.
- **The docs tree mirrors the product tree.** A dashboard with six screens has six pages under one folder, in the menu's order.
- **A folder name that means nothing to the reader** (`run/`, `misc/`, `other/`) is a missing first level.
- **A list is a tree.** A flat run of bullets is a tree drawn without its branches.
  - Give each branch a parent bullet named for what its children share, one leaf per point.
  - A flat list is a fault only while its items have parents it does not show. A catalog of one-line leaves under one node is drawn as that node.
- **The words on each page** follow the `/writing-style` skill. This page owns only where a page sits and where a bullet on it sits.
