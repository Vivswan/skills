# Codex Browser Fix

`/codex-browser-fix` keeps the Codex desktop app's bundled Chrome plugin driving your Chromium browser (Brave, Vivaldi, Opera, Edge, Chrome) on macOS. It fixes the two things the vendor skill does not, and selects the browser families the vendor skill has no named selector for.

Codex only. Claude Code and GitHub Copilot have no Chrome plugin to fix, so the skill is inert there.

## Install

From the collection:

```bash
npx skills add Vivswan/skills -g --skill codex-browser-fix -a codex
```

Directly from this folder:

```bash
npx skills add https://github.com/Vivswan/skills/tree/main/skills/codex-browser-fix -g -a codex
```

## What It Does

- **Cache re-sync:** syncs `~/.codex/plugins/cache/openai-bundled/{chrome,browser}` and the Node REPL trust settings to the installed app bundle, which fixes the stale plugin cache after a desktop app update.
- **Auth fix:** installs a launcher that overrides `model_provider` for the browser helper's `app-server` subprocess only, which fixes the `Codex auth token is unavailable` error under a custom model provider. Your main provider and credentials stay put.
- **Family selection:** selects Brave and other Chromium families by `family` from the plugin's connection list.
- **Read-only check:** verifies with `--check`, from any terminal with Bun.

```bash
bun scripts/browser-plugin-preflight.mts          # sync + verify
bun scripts/browser-plugin-preflight.mts --check  # read-only verify
```

## Layout

- [`SKILL.md`](./SKILL.md): symptoms, preflight, family selection, recovery
- [`references/recovery.md`](./references/recovery.md): the auth incident specimen, what the preflight synchronizes, extension-versus-tab failures
- [`scripts/browser-plugin-preflight.mts`](./scripts/browser-plugin-preflight.mts): the sole setup implementation
- [`scripts/browser-auth-launcher.mts`](./scripts/browser-auth-launcher.mts): launcher generator, unit-tested upstream in [`browser-auth-launcher.test.ts`][launcher-test]
- [`scripts/codex-config-toml.mts`](./scripts/codex-config-toml.mts): the `config.toml` edit, unit-tested upstream in [`codex-config-toml.test.ts`][toml-test]

## Plugin-Ready Layout

This skill directory already includes plugin metadata in [`.codex-plugin/plugin.json`](./.codex-plugin/plugin.json) so MCP servers, hooks, or app manifests can be added later without moving the skill.

[launcher-test]: https://github.com/Vivswan/skills/blob/main/tests/skills/codex-browser-fix/browser-auth-launcher.test.ts
[toml-test]: https://github.com/Vivswan/skills/blob/main/tests/skills/codex-browser-fix/codex-config-toml.test.ts
