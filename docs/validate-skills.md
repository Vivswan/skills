# The validate-skills action

`.github/actions/validate-skills` is this repository's validator for repositories that host agent skills. Vivswan/repo-platform's own `ci.yml` runs it on repo-platform's skills directory. This repository runs it on itself in `checks.yml`.

The layout it validates:

```text
skills/
  README.md
  my-skill/
    SKILL.md
    ...
.claude-plugin/
  plugin.json
  marketplace.json
```

- **`skills/`:** the skills directory (input `skills-dir`, default `skills`).
- **`skills/README.md`:** index of the hosted skills, required as soon as the directory exists.
- **`my-skill/SKILL.md`:** YAML frontmatter with `name` (= folder, kebab-case) and `description`. The rest of the folder is whatever else the skill carries.
- **`.claude-plugin/plugin.json`:** the published catalog (input `plugin-manifest`). Its `skills` array lists `./skills/<name>` for the example above.
- **`marketplace.json`:** optional, checked for consistency with `plugin.json` when present.

A skill folder is unpublished until `plugin.json` lists it. Installers and discovery mode read the manifest, not the disk, so an unlisted folder validates green and never ships.

## Inputs

| Input             | Meaning                                      | Default                      |
| ----------------- | -------------------------------------------- | ---------------------------- |
| `skills-dir`      | skills directory, relative to the repo root  | `skills`                     |
| `plugin-manifest` | plugin manifest listing the published skills | `.claude-plugin/plugin.json` |
| `mode`            | `structure` or `discovery`                   | `structure`                  |

Both paths must be plain relative paths inside the checkout: no absolute paths, no `.` or `..` segments.

## What each mode checks

An empty catalog (`"skills": []`) passes both modes: a freshly adopted repository publishes nothing yet.

| Mode        | Network   | What a red means                                        |
| ----------- | --------- | ------------------------------------------------------- |
| `structure` | offline   | broken catalog structure                                |
| `discovery` | needs npm | a published skill missing from the pinned CLI's listing |

Structure mode is cheap, so it belongs in the merge gate. Give discovery its own job.

Structure mode, in the order it reports:

1. `plugin.json` parses and has a kebab-case `name`.
2. Each path in its `skills` array is a real direct child of the skills directory with a `SKILL.md`.
3. The skills directory is a real directory or absent. Anything else at the path is an error.
4. The skills directory carries an index `README.md` at its root.
5. Every folder under the skills directory, listed or not, has a `SKILL.md` with frontmatter.
6. Its `name` equals the folder and is kebab-case, 64 characters max.
7. Its `description` is nonempty, 1024 characters max.
8. Its frontmatter does not set `metadata.internal` to `true`. The skills CLI silently drops such a skill at install time by default, so the value on a published skill would hide it from consumers. Any other value passes this check.
9. A `.mcp.json` in a skill folder, when present, parses as JSON.
10. `marketplace.json`, when present next to the manifest, has a kebab-case `name` and a non-empty `plugins` list.
11. Each marketplace plugin's `source` path stays inside the repository. A source object naming another repository (`git-subdir`, `github`, `url`) is left to `claude plugin validate`, since nothing of it is in the checkout.
12. A marketplace plugin's `skills` (one path or a list) resolve under its `source` and must stay inside it, each a kebab-case folder with a `SKILL.md`. The root plugin (`source: "./"`) keeps the repository's skills directory rule.
13. A plugin publishing the repository root carries the same `name` as `plugin.json`.
14. Symlinks are rejected anywhere on a validated path, ancestors included. A link can point outside the checkout, so what ships would not be what was validated. The one exception: a marketplace plugin's `source` may pass through in-repo links while its physical path stays inside the repository.

Discovery mode downloads the CLI from the npm registry and runs its listing:

```sh
npx -y skills@<pinned> add . --list
```

- **Version:** the exact one `validate-skills.ts` records in `SKILLS_CLI_VERSION`, so a CLI release cannot red a green catalog. The pin moves by hand.
- **Attempts:** up to three.
- **Match:** each published skill name on word boundaries in the listing.

A caller decides whether discovery gates its merges (repo-platform gates it).

Exit codes:

| Exit | Meaning                                     |
| ---- | ------------------------------------------- |
| `0`  | clean                                       |
| `1`  | one `error:` line per finding, then a count |
| `2`  | unknown mode                                |

The full rule set is the source, [validate-skills.ts](../.github/actions/validate-skills/validate-skills.ts). Its tests are [tests/repo/validate-skills.test.ts](../tests/repo/validate-skills.test.ts).

## How repo-platform calls it

repo-platform's `ci.yml` pins the action to a commit on `main` (the comment records which main it took) and passes its skills directory:

```yaml
- uses: Vivswan/skills/.github/actions/validate-skills@<sha> # main, <date>
  with:
    skills-dir: skills
    mode: structure
```

The action sets up bun through the fleet's shared `bun-setup` action, which walks up from the action's folder to this repository's own root `.bun-version`, the pin the fleet sync keeps current. The bun pin never comes from the caller's checkout. The caller needs no bun step and no install step.

## How this repository runs it on itself

- **CI:** the `validate-skills-action` job in `.github/workflows/checks.yml` runs the composite action on this checkout in `structure` mode, inside the all-green gate. That job exercises the action as repo-platform consumes it, `action.yml` and the root bun pin included.
- **Local and pre-commit:** `bun run validate` runs the same script with the defaults (`bun run check` includes it):

  ```sh
  SKILLS_DIR=skills PLUGIN_MANIFEST=.claude-plugin/plugin.json MODE=structure \
    bun .github/actions/validate-skills/validate-skills.ts
  ```

- **Discovery:** the same command with `MODE=discovery` (needs network).
- **Tests:** `bun run test` covers the action's unit tests along with the rest of the suite.

The action is the baseline any repository hosting skills can call. Everything specific to this catalog is `bun run smoke`, [scripts/smoke.mts](../scripts/smoke.mts):

- per-skill README and codex manifest
- `template/`
- the marketplace shape with its upstream entries
- cross-file drift
