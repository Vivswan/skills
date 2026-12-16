# Recovery

## Provider authentication

Specimen, 2026-09-07, desktop app bundle `26.901.51231`: discovery found the Brave extension, but every command failed with `Codex auth token is unavailable`. The message came from `cua_node/bin/node_repl`, which launches `codex app-server --listen stdio://` to authenticate the browser helper.

The same `getAuthStatus` request with `includeToken: false` returned:

| Helper launch                                           | Auth method |
| ------------------------------------------------------- | ----------- |
| Inherits the custom `model_provider` from `config.toml` | `null`      |
| Process-only `-c 'model_provider="openai"'`             | `chatgpt`   |

So the sign-in was fine. The helper just asked the wrong provider for it.

The fix is scoped to that one subprocess:

- **The launcher:** `scripts/browser-auth-launcher.mts` generates `~/.codex/scripts/browser-codex`. Its `app-server` branch appends the provider override, and every other subcommand (sandbox launch, `login status`, anything else) passes through untouched.
- **The config key:** the preflight points only `mcp_servers.node_repl.env.CODEX_CLI_PATH` at that launcher, in `<home>/config.toml` and any `<home>/hosts/*/config.toml`.
- **The edit guard:** every config edit is verified by parsing. If changing the addressed value would alter any other setting, the preflight refuses.
- **Other servers:** the same key under another server's table is left alone.
- **Everything else:** `CODEX_HOME`, the main `model_provider`, and the stored credentials stay as they are. No temporary home, no credential copy, no global provider toggle.

If the error persists after a new helper starts:

1. Check the helper's actual launch command. A helper started before the preflight still has the old `CODEX_CLI_PATH`.
2. Run the preflight with `--check`.
3. Follow the installed Chrome plugin's `chrome-troubleshooting` guidance.
4. If sign-in is genuinely required, report that as the user's action. Never extract or copy tokens.

## App bundle and cache drift

The desktop app updates in place, and the plugin cache under `~/.codex` does not follow. `scripts/browser-plugin-preflight.mts` is the sole implementation and verifies or synchronizes:

- pinned Chrome cache entries and the `latest` link under `<home>/plugins/cache/openai-bundled/chrome`
- the Browser companion files (`browser-client.mjs`, `browser-service.mjs`) in the global and host-local caches
- app version and trusted code paths in `[mcp_servers.node_repl.env]`, and the `browser-client.mjs` hash in `[shell_environment_policy.set]`
- the browser-only CLI launcher beside each config

Replaced cache contents move to `<home>/plugin-rollbacks/`. They are repair backups, never alternate runtimes.

A missing bundle, `config.toml`, or executable is an error. The preflight never reports a pass over one.

## Extension or tab failures

Distinguish a missing connection from a missing tab first.

Tab reported missing, stale, or closed:

- **Meaning:** the tab binding is dead, the browser binding is fine.
- **Action:** get a fresh tab from the existing browser binding.

`list()` shows no `extension` entry for the family:

- **Meaning:** the extension is not connected.
- **Action:** read `bootstrap-troubleshooting`, then `chrome-troubleshooting`, from the plugin's documentation.

Explicit browser-disconnected error:

- **Meaning:** the browser binding is dead.
- **Action:** re-select the browser. Only this or a user-requested switch justifies re-selection.

Three boundaries hold while recovering:

- **No detours:** never switch browser families, launch a standalone browser, or use another control mechanism to route around a failure.
- **User actions:** if recovery needs the user (installing the extension, signing in), report that exact action and preserve live work.
- **No promises:** do not promise a connection will stay active indefinitely.
