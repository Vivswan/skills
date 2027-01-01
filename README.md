# Skills

[![CI](https://github.com/Vivswan/skills/actions/workflows/ci.yml/badge.svg)](https://github.com/Vivswan/skills/actions/workflows/ci.yml)

Skills for AI coding agents, installable with one command.

## Installation

One command installs this catalog and the four [upstream skills](#upstream-skills) through the skills CLI. The first line is one copy under `~/.agents/skills`, for the agents that read it. The second is the same copy, plus a symlink to it for Claude Code:

```bash
npx -y github:Vivswan/skills -g
npx -y github:Vivswan/skills -g -a claude-code
```

Each `npx skills add` it runs is unattended (`-y`), so nothing prompts and an installed copy is overwritten. Its flags pass through to every call (`-g` for your user, `-a <agents>` for the agents, `--skill <name>` for one skill, which runs only the call that ships it), and `--help` prints the five commands without running them.

Every call installs to `universal`: the one `~/.agents/skills` directory that Codex, GitHub Copilot, OpenCode, and most other agents read. Claude Code, Junie, and Cursor read their own directories, so `-a` names them to get a symlink each. Without `-a universal` behind the scenes, the CLI would install to every agent it knows.

A call that fails does not stop the others. The run ends with the failed calls listed, each with how it ended and the lines the CLI said, and exits 1. The longest line is cut here:

```text
install: 1 of 5 skills add calls failed
  Leonxlnx/taste-skill/skills/taste-skill: exit 1
    Skipped /tmp/skills-ME8i1r/skills/taste-skill/SKILL.md - YAML parse error: ...
    No valid skills found. Skills require a SKILL.md with name and description.
```

Or as a Claude Code plugin. The root [`.claude-plugin/marketplace.json`](./.claude-plugin/marketplace.json) publishes this catalog as the `vivswan-skills` plugin, and each upstream skill by its own name (`/plugin install unslop@vivswan-skills`):

```text
/plugin marketplace add Vivswan/skills
/plugin install vivswan-skills@vivswan-skills
```

Skills come first on Claude Code, Codex, and GitHub Copilot alike: each `SKILL.md` is the whole workflow, and the plugin manifests are optional ([the rules](./CONTRIBUTING.md#creating-a-skill)).

## Available Skills

### Automatic

The agent applies these on its own when the task matches:

- [/code-standards](./skills/code-standards/SKILL.md) - Maintainability standards for code changes, folded into reviews
- [/codex-browser-fix](./skills/codex-browser-fix/SKILL.md) - Codex on macOS only: keeps the bundled Chrome plugin driving any Chromium browser (Brave, Vivaldi, Opera, Edge, Chrome) through app updates and custom model providers
- [/craft-skills-and-memories](./skills/craft-skills-and-memories/SKILL.md) - Create and repair skills and memories at their canonical source
- [/never-twice](./skills/never-twice/SKILL.md) - Climb every failure whose cause and likelihood pass the floor, most agent corrections among them, to the most durable fix reachable, and remove no guard without a successor or a named cut
- [/no-invalid-states](./skills/no-invalid-states/SKILL.md) - Invariants out of scattered runtime checks and into the strongest mechanism the language provides
- [/pr-and-issue-discipline](./skills/pr-and-issue-discipline/SKILL.md) - PRs and issues that show the change instead of describing it
- [/project-naming](./skills/project-naming/SKILL.md) - A name for a project, package, or paper from one table of checked, scored candidates
- [/pr-landing-discipline](./skills/pr-landing-discipline/SKILL.md) - Draft flips, review rounds to convergence, line accounting, and a human-gated merge
- [/reply-and-review-discipline](./skills/reply-and-review-discipline/SKILL.md) - Plain-first replies to issue reporters and one pending review on someone else's PR
- [/rubber-duck-review](./skills/rubber-duck-review/SKILL.md) - Cross-model, read-only second opinion on code changes or a document
- [/think-in-trees](./skills/think-in-trees/SKILL.md) - The tree is the analysis: where a thing belongs and what it sits next to, for folders, CLIs, docs, menus, settings, alerts, queues, lists on a page, and failure paths
- [/think-long-term](./skills/think-long-term/SKILL.md) - Four questions before building: should this exist, what is the family, who already owns the semantics, is this fix a dead end
- [/session-events](./skills/session-events/SKILL.md) - One daemon per session and source carries each poll's alerts as a message in the peer envelope, quoting nothing from the polled system: the daemon behind /watch-github
- [/understanding-text](./skills/understanding-text/SKILL.md) - Text a reader studies to understand or decide: one owner page per idea, a small figure per concept, the owner and the source linked at the first mention, every number recomputed
- [/verify-with-controls](./skills/verify-with-controls/SKILL.md) - Controls and evidence before a zero, alarm, success claim, or stillness becomes a conclusion
- [/watch-github](./skills/watch-github/SKILL.md) - One daemon per session, a background task of that session, delivers PR comments, reviews, CI verdicts, head moves, and merges, and branch tips' CI, as messages instead of polls
- [/working-text](./skills/working-text/SKILL.md) - Working text a colleague scans to get work done, from a README or a comment to a PR or a diagram: the page a fact goes to, prose inside code artifacts, a dead-path check, and an architecture page that cannot rot
- [/worktree-hygiene](./skills/worktree-hygiene/SKILL.md) - Safe worktree removal, gated retirement of landed or pushed branches, explicit handovers, shared-repo rules
- [/writing-loop](./skills/writing-loop/SKILL.md) - Eight passes over text that already exists, each changing only what it owns, a gatekeeper after each of the first seven, a reader at the end, a re-check before publishing, and a link audit; runs only beside a kind page
- [/writing-style](./skills/writing-style/SKILL.md) - How any text reads, whatever its kind and wherever it is published: the device picked from the content, the shape for the reader who skims, plain words, and one owner per fact; the kind pages open with it

### Invoked by you

Load only when you invoke them (`/skill-name` in Claude Code, `$skill-name` in Codex):

- [/claude-remote-peers](./skills/claude-remote-peers/SKILL.md) - Message a Claude Code session on another machine over ssh: two socket forwards, no copies, pushed replies
- [/natural-writing](./skills/natural-writing/SKILL.md) - Prose without AI writing tells
- [/orchestrator-mode](./skills/orchestrator-mode/SKILL.md) - Parallel worktree subagents with gated landings, direct or PR-based
- [/upstream-sweep](./skills/upstream-sweep/SKILL.md) - What changed upstream since we last looked: our fixes that landed, new releases of what a repo pins and wraps, and what each retires or unlocks here

### Upstream skills

Skills written in other repositories. Nothing of them is copied here: the marketplace fetches each from its upstream's default branch, so an install is always upstream's latest, with upstream's own frontmatter.

- [/unslop](https://github.com/cursor/plugins/tree/HEAD/pstack/skills/unslop) - Cut AI tells from any writing (from [cursor/plugins](https://github.com/cursor/plugins))
- [/frontend-design](https://github.com/anthropics/skills/tree/HEAD/skills/frontend-design) - Distinctive visual design for new or reshaped UI (from [anthropics/skills](https://github.com/anthropics/skills))
- [/design-taste-frontend](https://github.com/Leonxlnx/taste-skill/tree/HEAD/skills/taste-skill) - Anti-slop frontend for landing pages, portfolios, and redesigns (from [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill))
- [/impeccable](https://github.com/pbakaus/impeccable/tree/HEAD/.agents/skills/impeccable) - Design direction for frontend work: design, critique, audit, polish, or harden an interface, with detector rules against AI-template tells (from [pbakaus/impeccable](https://github.com/pbakaus/impeccable))

Installed by `npx -y github:Vivswan/skills -g` or `bun run add [-a <agents>]`, `frontend-design`, `design-taste-frontend`, and `impeccable` load only when you invoke them: the install sets `disable-model-invocation: true` and `policy.allow_implicit_invocation: false` on the copy, and an `npx skills update` that refreshes the copy undoes it until you install again. The direct lines below and a Claude Code plugin install keep upstream's own trigger; `unslop` ships its own `disable-model-invocation: true`.

Each one alone, through the skills CLI:

```bash
npx skills add cursor/plugins/pstack/skills/unslop -g
npx skills add anthropics/skills/skills/frontend-design -g
npx skills add Leonxlnx/taste-skill/skills/taste-skill -g
npx skills add pbakaus/impeccable/.agents/skills/impeccable -g
```

How the skills reference each other (an arrow means "mentions and hands off to, where installed"):

```mermaid
---
config:
  layout: elk
  elk:
    nodePlacementStrategy: NETWORK_SIMPLEX
---
graph LR
  wt["/working-text"]
  ut["/understanding-text"]
  wl["/writing-loop"]
  ws["/writing-style"]
  cs["/code-standards"]
  nw["/natural-writing"]
  om["/orchestrator-mode"]
  pid["/pr-and-issue-discipline"]
  rrd["/reply-and-review-discipline"]
  rdr["/rubber-duck-review"]
  pld["/pr-landing-discipline"]
  pnm["/project-naming"]
  nis["/no-invalid-states"]
  nt["/never-twice"]
  tit["/think-in-trees"]
  tlt["/think-long-term"]
  usw["/upstream-sweep"]
  vwc["/verify-with-controls"]
  csm["/craft-skills-and-memories"]
  wgh["/watch-github"]
  se["/session-events"]
  wh["/worktree-hygiene"]
  us["/unslop"]
  cbf["/codex-browser-fix"]
  crp["/claude-remote-peers"]
  fd["/frontend-design"]
  dtf["/design-taste-frontend"]
  imp["/impeccable"]

  cs <--> wt
  cs <--> rdr
  cs <--> tit
  cs <--> tlt
  csm <--> nt
  nis <--> rdr
  nt <--> rdr
  nt <--> tlt
  pid <--> pld
  pid <--> rrd
  pld <--> tlt
  pld <--> wgh
  rdr <--> rrd
  rdr <--> vwc
  tlt <--> wt

  wt --> pid
  nw --> wt
  om --> rdr
  om --> wgh
  om --> se
  wgh --> se
  om --> cs
  om --> pid
  om --> pld
  om --> wh
  rrd --> wt
  pld <--> rdr
  cs --> nt
  pld --> nt
  om --> nt
  cs --> nis
  tit --> nis
  tit <--> ws
  om --> tit
  nt --> nis
  om --> vwc
  pnm --> vwc
  pnm --> om
  csm --> nw
  csm --> ws
  om --> ws
  ws --> us
  pid --> us
  rrd --> us
  tlt --> nis
  tlt --> rdr
  ut <--> wt
  ut <--> wl
  wt <--> wl
  wl <--> rdr
  ut --> tit
  wl --> tit
  wl --> nw
  wl --> us
  rdr --> wt
  rdr --> ut
  rdr --> ws
  ws <--> wt
  ws <--> ut
  ws <--> wl
  pid <--> ws
  cs --> ws
  ws --> nw
  rrd --> ws
  usw --> ws
  wt --> csm
  wt --> tit
  pid <--> usw
  usw --> vwc
  usw --> rdr
  usw --> wgh
  usw --> wh
  usw --> tlt

  click wt "./skills/working-text/SKILL.md"
  click ut "./skills/understanding-text/SKILL.md"
  click wl "./skills/writing-loop/SKILL.md"
  click ws "./skills/writing-style/SKILL.md"
  click cs "./skills/code-standards/SKILL.md"
  click nw "./skills/natural-writing/SKILL.md"
  click om "./skills/orchestrator-mode/SKILL.md"
  click pid "./skills/pr-and-issue-discipline/SKILL.md"
  click rrd "./skills/reply-and-review-discipline/SKILL.md"
  click rdr "./skills/rubber-duck-review/SKILL.md"
  click pld "./skills/pr-landing-discipline/SKILL.md"
  click pnm "./skills/project-naming/SKILL.md"
  click nis "./skills/no-invalid-states/SKILL.md"
  click nt "./skills/never-twice/SKILL.md"
  click tit "./skills/think-in-trees/SKILL.md"
  click tlt "./skills/think-long-term/SKILL.md"
  click usw "./skills/upstream-sweep/SKILL.md"
  click vwc "./skills/verify-with-controls/SKILL.md"
  click csm "./skills/craft-skills-and-memories/SKILL.md"
  click wgh "./skills/watch-github/SKILL.md"
  click se "./skills/session-events/SKILL.md"
  click wh "./skills/worktree-hygiene/SKILL.md"
  click us "https://github.com/cursor/plugins/tree/HEAD/pstack/skills/unslop"
  click cbf "./skills/codex-browser-fix/SKILL.md"
  click crp "./skills/claude-remote-peers/SKILL.md"
  click fd "https://github.com/anthropics/skills/tree/HEAD/skills/frontend-design"
  click dtf "https://github.com/Leonxlnx/taste-skill/tree/HEAD/skills/taste-skill"
  click imp "https://github.com/pbakaus/impeccable/tree/HEAD/.agents/skills/impeccable"
```

## Vale styles

One skill ships its rules as [Vale](https://vale.sh) styles, inside its own folder under `vale/`: [/natural-writing](./skills/natural-writing/README.md#vale-rules) (six rules). Vale names each rule `skills.<skill>.vale.<Rule>`.

A consumer pins this repository by sha and points Vale at the checkout root, so a skill and its lint move together. Check it out at the pinned sha, then in `.vale.ini`:

```ini
StylesPath = .skills
MinAlertLevel = error

[*.md]
BasedOnStyles = skills
```

Vale reads the `*.yml` files under the named folder and ignores everything else there. A page that quotes the tells as examples (a style guide, this repository's own skill pages) is not a page to lint with them. [`tests/repo/vale-styles.test.ts`](./tests/repo/vale-styles.test.ts) holds the existence rules to one owner per token.

## Changing the repository

- **[Contributing](./CONTRIBUTING.md):** what a change goes through, the skill layout, and the steps that add a skill.
- **[The validate-skills action](./.github/actions/validate-skills/README.md):** the composite action any repository hosting skills can call, and how this one runs it on itself.
- **[Memories](./memories/README.md):** the standing rules shipped beside the skills, the file contract, and why a rule is a memory rather than a skill.

## License

Individual and Small Organization License; the version and terms are in [LICENSE.md](./LICENSE.md).
