# Contributing to skills

Thanks for contributing. Every change lands through a pull request; this page covers what a change goes through and how a skill is laid out.

## Pull requests

- Open a PR as a draft and flip it ready when it converges. PRs are squash-merged, so the PR title becomes the commit subject.
- PR titles and commit subjects are [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), for example `feat: add X`; the `pr-title` check validates the title.
- `bun run hooks`, once per clone, wires the pre-commit hook. No lifecycle script does it: npm's git fetcher would run one inside its clone, devDependencies and all, on every `npx -y github:Vivswan/skills`.
- The pre-commit hook runs `bun run check:staged`: the static checks listed in [`scripts/check-staged.mts`](./scripts/check-staged.mts), then only the tests a staged file reaches, by import, by its skill's test folder, by file name in the test's text, or by a glob the test's first line declares.
- CI runs the full `bun run check` through [`.github/workflows/checks.yml`](./.github/workflows/checks.yml) as parallel jobs: `bun run check:static` once, and `bun run test` once per shard (`tests/repo` and each `tests/skills/<skill>`, listed by [`scripts/test-shards.mts`](./scripts/test-shards.mts)), plus an end-to-end test that the real `npx skills` CLI discovers and groups every skill ([`scripts/cli-discovery.mts`](./scripts/cli-discovery.mts)). It gates on the `all-green` check. Do not run it locally.
- Plain ASCII punctuation only: no curly quotes, em-dashes, or invisible unicode.
- By opening a pull request, or offering code in an issue or review for inclusion, you agree to the Contributions section of [LICENSE.md](LICENSE.md).

## Security

Never report a vulnerability in an issue or pull request. Use GitHub's private "Report a vulnerability" route on the Security tab.

## Creating a skill

Every skill works as a plain `SKILL.md`: the plugin manifests are optional enhancements, and MCP is optional and never the only path. `npx skills add Vivswan/skills` is the primary install path, and a skill stays useful with no plugin host at all.

`SKILL.md` carries the real workflow, with pointers to MCP tools at most a supplement. The manifests improve discovery and UX and never hold the only business logic. GitHub Copilot is skill-first, never plugin-first.

### Layout

```text
skills/<skill-name>/
  SKILL.md
  README.md
  .codex-plugin/plugin.json
  agents/openai.yaml
  .mcp.json
  .mcp.json.example
  references/
  scripts/
  package.json
  vale/
```

- **`SKILL.md`, `README.md`, `.codex-plugin/plugin.json`:** required: the workflow, the human-facing page, the codex manifest.
- **`agents/openai.yaml`:** the required Codex sidecar: its `interface` mirrors the codex manifest, and its policy says when an explicit-invocation-only skill loads.
- **`references/`, `scripts/`, `package.json`:** optional. The `package.json` holds the scripts' dependencies at exact versions ([Dependencies](#dependencies)).
- **`vale/`:** optional, the Vale rules the skill ships ([Vale styles](./README.md#vale-styles)).
- **`.mcp.json`:** optional, the MCP config, kept in the skill folder. A skill that uses it describes the required environment variables in its `README.md` and adds a "Fallback Without MCP" section to its `SKILL.md`: MCP is never required to understand the primary task. No skill ships a `.mcp.json` today.
- **`.mcp.json.example`:** comes first when the real config needs secrets or environment-specific commands ([`template/.mcp.json.example`](./template/.mcp.json.example) is the example). Both files parse as JSON when present: the validator reads `.mcp.json`, and the example is the author's own check.

The files in [`template/`](./template) seed a new skill. They are marked internal or placeholder-only: for authors, never for public installation.

A shared skill core with agent-specific plugin layers keeps the repository compatible with Claude Code (`npx skills add ...` plus optional marketplace and plugin metadata), Codex (`npx skills add ...` plus optional `.codex-plugin/plugin.json`), and GitHub Copilot (the installed skill content itself).

### Adding a skill

1. Copy the starter files [`template/README.md`](./template/README.md#what-to-copy) lists into a new `skills/<skill-name>/`, never `template/scripts/` (its one file is the block a script pastes, see [Dependencies](#dependencies)), and rename placeholders so the skill name, folder name, and plugin manifest name match.
2. Fill in `SKILL.md` with activation criteria and workflow steps. Keep the frontmatter `description` a short trigger ("Use when ..."), and lead with worked examples, scenarios, or concrete commands rather than abstract prose.
3. Create `agents/openai.yaml`, required, with an `interface` block mirroring the codex manifest.
4. Add a human-facing `README.md`.
5. Add the skill to the root [`README.md`](./README.md) catalog: the Available Skills entry under the matching invocation heading, linking to the skill's `SKILL.md`.
6. Add a node to the README's mermaid skill-reference graph, with a `click` line to that page and edges only for hand-offs the skill's text actually makes.
7. List the new skill in [`.claude-plugin/plugin.json`](./.claude-plugin/plugin.json).
8. Add the skill to the `skill` dropdown in [`.github/ISSUE_TEMPLATE/bug_report.yml`](./.github/ISSUE_TEMPLATE/bug_report.yml).
9. Ship a byte-identical copy of the root `LICENSE.md` in the skill folder. The platform manifest, `.github/repo-platform-manifest.json`, must list the copy, and only the sync writes it: label the pull request `repo-platform:sync` and the workflow pushes the line; GitHub holds that push's check run until a human approves it from the merge box, and a fork's pull request gets no push.
10. Set frontmatter `metadata.author` to the plugin author's first name. Never set `metadata.internal` or add a `metadata.json`: the install CLI drops both silently.
11. Keep the catalog version in one place, `metadata.version` of `.claude-plugin/marketplace.json`. No `version` sits in any `SKILL.md`, `.codex-plugin/plugin.json`, or `.claude-plugin/plugin.json`.
12. Explicit-invocation-only skills set both `disable-model-invocation: true` in the frontmatter and `policy.allow_implicit_invocation: false` in `agents/openai.yaml`. The README entry then goes under "Invoked by you", otherwise under "Automatic".
13. Commit. The pre-commit hook's `bun run check:staged` runs the validator and smoke test, which enforce the structural requirements above (step 9's manifest line is the platform's check on the pull request, and whether step 6's edges are real hand-offs is read by eye) plus
    frontmatter limits (`name` <= 64 characters, `description` <= 1024), the codex manifest's `homepage` and `keywords`, and
    `interface.short_description` at 25 to 64 characters. It also runs the dead-path check over the repository's own pages,
    so a repository path a page names that does not exist fails the commit.

The validator ([`validate-skills.ts`](./.github/actions/validate-skills/validate-skills.ts), with [its README](./.github/actions/validate-skills/README.md)) and the smoke test ([`scripts/smoke.mts`](./scripts/smoke.mts)) are the checklist, [Dependencies](#dependencies) included: a skill they pass is laid out right.

## Upstream skills

A skill written elsewhere is published by its own entry in [`.claude-plugin/marketplace.json`](./.claude-plugin/marketplace.json):

```json
{
  "name": "unslop",
  "description": "Cuts AI tells from any writing",
  "source": { "source": "git-subdir", "url": "cursor/plugins", "path": "pstack/skills/unslop" },
  "skills": ["./"]
}
```

The `git-subdir` source names the upstream repository (`owner/repo`) and the skill folder inside it. Nothing of the upstream is copied here. The entry carries no `sha` and no `ref`: the Claude Code marketplace fetches the folder from the upstream's default branch, so an install is upstream's latest, frontmatter included.

To add one:

1. The entry above, in `.claude-plugin/marketplace.json`. The one-command installer, `bin/install.mjs`, and `bun run add` read the entries, so they need no change.
2. Add `"metadata": { "disable-model-invocation": true }` when the installed copy should load only on invocation. Both commands then mark it so.
3. A bullet under the root README's "Upstream skills", linking to the upstream folder at `tree/HEAD`, and one `npx skills add <owner/repo>/<path> -g` line there. A flagged skill's name joins the "Installed by ..., load only when you invoke them" sentence.
4. A node in the mermaid graph, clicking to the same page.

The smoke test holds the entry to that shape and the README to the entries. The layout above does not apply: upstream's folder is the skill as it is.

## Contributing criteria to reviews

A skill contributes to `/rubber-duck-review` second-opinion passes by declaring a `## Review Criteria` section in its `SKILL.md`. That alone joins it to every review of the user's own change: there is no registry to update. On someone else's PR, the `/reply-and-review-discipline` skill's lens choice selects which sections are expanded.

Keep the section short: a few bullets the reviewer can act on, plus a pointer to the skill's own workflow for triaging findings. The smoke test rejects a section without list items.

Criteria that only apply in a specific context use a differently named heading (e.g. `## Orchestration Review Criteria`) and are folded into reviews by the skill that owns that context instead of being auto-discovered.

## Dependencies

A skill whose scripts import a package ships `package.json` at the skill root: exact versions under `dependencies`, nothing else. No lockfile, no `node_modules`, nothing generated is committed. A skill with no dependencies ships no `package.json`.

The root `package.json` pins the same version as a devDependency, so `tsc` checks the code that runs.

Three paths under the skill root:

- **`package.json`:** the pins, the whole file below.
- **`x.mts` under `scripts/`:** the block, then `await import()` of its packages, then the program.
- **`.build/x.<fingerprint>.js`:** the bundle, written on first run and named by a fingerprint of the sources. `.build/` is gitignored.

```json
{ "name": "my-skill-dependencies", "private": true, "dependencies": { "yaml": "2.9.1" } }
```

Why a bundle:

- bun's auto-install ignores a `package.json` pin
- an inline `pkg@1.2.3` specifier fails once a second version of the package was ever fetched on the machine
- a `node_modules` in a user's project is theirs, not the skill's

The script bundles itself on first run. Run as source (`bun scripts/x.mts`), the block:

1. copies `scripts/` and the `package.json` into a scratch directory under the `.build` folder
2. installs the pins and bundles the script there with `bun build`
3. links the bundle into the `.build` folder under its fingerprint and removes the scratch
4. runs the bundle with the same arguments

Later runs go straight to the bundle. Its name carries a fingerprint of every script and the `package.json`, so an edit builds a new bundle beside the old one, and a published bundle is never replaced. Two first runs at once each build in their own scratch and never share an install.

The first to finish links its bundle into place, and the other, finding the link taken, runs that bundle. Every start touches the bundle it runs, and a later run removes a bundle of an older fingerprint once no run has started it for an hour.

An entry below `scripts/` bundles to the same relative path under the `.build` folder. The block finds the skill root by walking up to the `scripts/` directory with the `package.json` beside it.

`bun build` resolves installed packages only, which is why the install step exists. A failed install or build prints bun's error and exits 2. A user may install any one skill alone, so no script imports from another skill.

Every script that loads a package, directly or through a relative import, carries the self-build block byte for byte: the text between the two markers of [`template/scripts/self-build.mts`](./template/scripts/self-build.mts), pasted above the program, with the imports that file's header lists among the script's own. The smoke test holds every copy to that text, and a dependency-free script carries none.

Below the guard, the program loads its packages and sibling scripts with `await import("yaml")`, never a static import. ESM hoists a static import above the guard, where the source path would resolve the package through bun's unpinned auto-install. Type-only imports stay static, since they are erased.

The smoke test refuses a hoisted import, and a load placed above the block.

## Commands

A command (a skill script that starts with `#!/usr/bin/env bun`) prints its usage on `--help` or `-h` as the first argument, to stdout, exit 0. A shipped script is assumed runnable wherever the skill is installed: no page gives a hand-run copy of what it does, a fallback for a missing runtime, or a quote of its `--help`. The page calls the script and points at `--help`.

### Output

A command that prints for a human prints in this shape, here from `retire-branch.mts`:

```text
fetch     origin/main is at 5e18035, the remote-tracking ref was already current
branch    refs/heads/feature/thing is at 726423e
refused: feature/thing at 726423e is not contained in the mainline tip 5e18035
  merging it there would still change 1 path
    b.txt
next: land the branch first, or remove its worktree alone with --worktree
```

- **Every line:**
  - One fact per line, under 100 columns in the command's own words. A caller's path, ref, or URL, or a command the reader pastes, may push past. A tool's words are kept as it said them, its lines joined with spaces when they report one fact.
  - Plain ASCII, no parenthetical inside a sentence, no semicolon-joined clauses, no arrows, no shouted words.
  - A step line is a lowercase label, padded to one width across the command, then one fact.
- **Every block:**
  - A closing block is `<verdict>: <fact>`, with detail lines indented two spaces and a sub-list under a counting line two more. The verdicts are `ok`, `refused`, `broken`, and `usage`.
  - `next: <one step>` ends a block whenever the reader has a step to take, and is left out when nothing follows.
  - A notice is `warning: <fact>`, its detail lines indented two spaces. It is printed on stderr where the run noted it and went on, never as the last line the run prints on either stream. It is never a verdict, and the closing block does not repeat it.
  - A usage error is `usage: <fact>`, its detail, the synopsis forms indented, and `next: rerun with --help` or the error's own step. It never prints the flag table.
  - `--help` is the synopsis, a flag table with a `--help, -h` row, and `prints:` and `exits:` rows. [`tests/repo/command-help.test.ts`](./tests/repo/command-help.test.ts) holds every command to the `usage:` opening, the width, those rows, nothing on stderr, and `-h` printing the same block.
- **Output for a program:** JSON stays JSON, and the streams and exit codes are each command's own contract.
