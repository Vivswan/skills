#!/usr/bin/env bun
// Keeps the Codex desktop app's bundled Chrome plugin usable from ~/.codex:
// the plugin cache and Node REPL trust settings follow the installed app
// bundle, and the browser helper's `codex app-server` gets a launcher that
// overrides model_provider for that one subprocess (see
// browser-auth-launcher.mts). Run with bun; node builtins only.
//
// Default: synchronize, then verify. `--check`: verify only, throwing on the
// first drift instead of repairing it. A failure ends on a closing block,
// exit 1, a bad argument on a usage block, exit 2; a pass is never reported
// over a missing file or setting.
//
// Roots: the codex home is $CODEX_HOME or ~/.codex; the plugin is the first
// existing bundled Chrome plugin of the ChatGPT or Codex desktop app, or the
// directory given with `--plugin-dir <dir>`.

import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { browserAuthLauncher } from "./browser-auth-launcher.mts";
import { withTomlValues } from "./codex-config-toml.mts";

const SYNOPSIS = "browser-plugin-preflight.mts [--check] [--plugin-dir <dir>]";
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  --check             verify only, nothing written",
  "  --plugin-dir <dir>  the bundled Chrome plugin directory of a non-standard install",
  "  --help, -h          this help, from any position on the line",
  "home:   $CODEX_HOME, else ~/.codex",
  "prints: bundle     the app bundle's version",
  "        latest     the plugin path to import browser-client.mjs from",
  "        pinned     a version entry the cache held when the run began, one line each",
  "        companion  a Browser companion cache root that follows it, one line each",
  "        auth       what the launcher does for app-server",
  "        a closing block: ok, refused with the next step, or broken naming what is wrong",
  "exits:  0  synchronized, or verified current",
  "        1  refused: drift under --check",
  "        1  refused: a sync blocked by an existing rollback or a concurrent config.toml edit",
  "        1  broken: a missing file, setting, or executable, or a copy that differs",
  "        2  usage",
].join("\n");
const LABEL_WIDTH = 11;
const SYNCHRONIZE = "run without --check to synchronize";

type PluginManifest = {
  name: string;
  version: string;
};

/** What a run ends on. */
type Verdict = {
  fact: string;
  detail?: string[];
  next?: string;
};

/** A run that ends before a pass: a refusal the preflight chose, or a state it cannot answer for. */
class Failure extends Error {
  constructor(word: "refused", verdict: Verdict & { next: string });
  constructor(word: "broken", verdict: Verdict);
  constructor(
    readonly word: "refused" | "broken",
    readonly verdict: Verdict,
  ) {
    super(verdict.fact);
  }
}

function closing(word: "ok" | "refused" | "broken" | "usage", verdict: Verdict): string {
  const lines = [`${word}: ${verdict.fact}`];
  for (const line of verdict.detail ?? []) lines.push(`  ${line}`);
  if (verdict.next !== undefined) lines.push(`next: ${verdict.next}`);
  return lines.join("\n");
}

function stepLine(label: string, fact: string): string {
  return `${label.padEnd(LABEL_WIDTH)}${fact}`;
}

/** Drift found under --check: the run refuses to pass, and the sync is the next step. */
function drift(fact: string): Failure {
  return new Failure("refused", { fact, next: SYNCHRONIZE });
}

/** An entry the sync leaves as it is: its rollback already exists and is not overwritten. */
function keptRollback(entry: string, rollbackPath: string): Failure {
  return new Failure("refused", {
    fact: `${entry} was not replaced`,
    detail: [`its rollback ${rollbackPath} already exists`],
    next: "move that rollback aside, then rerun",
  });
}

function usage(fact: string): never {
  console.error(closing("usage", { fact, detail: [SYNOPSIS], next: "rerun with --help" }));
  process.exit(2);
}

// Strict: an unknown flag must not fall through to a synchronizing run.
let checkOnly = false;
let pluginDirOverride: string | undefined;
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--check") {
    checkOnly = true;
  } else if (arg === "--plugin-dir") {
    index += 1;
    pluginDirOverride = args[index];
    if (pluginDirOverride === undefined) usage("--plugin-dir needs a directory");
  } else if (arg?.startsWith("-")) {
    usage(`unknown flag ${arg}`);
  } else {
    usage(`unexpected argument ${arg}`);
  }
}

// The codex home is made absolute: it is persisted into config values and the launcher path, which the helper later resolves from its own cwd.

const appPluginCandidates = pluginDirOverride
  ? [pluginDirOverride]
  : [
      "/Applications/ChatGPT.app/Contents/Resources/plugins/openai-bundled/plugins/chrome",
      "/Applications/Codex.app/Contents/Resources/plugins/openai-bundled/plugins/chrome",
    ];
const codexHome = path.resolve(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"));
const cacheRoot = path.join(codexHome, "plugins", "cache", "openai-bundled", "chrome");
const rollbackRoot = path.join(codexHome, "plugin-rollbacks", "openai-bundled", "chrome");
const browserRollbackRoot = path.join(codexHome, "plugin-rollbacks", "openai-bundled", "browser");
const codexConfigPath = path.join(codexHome, "config.toml");
const codexHostsRoot = path.join(codexHome, "hosts");
const versionPattern = /^\d+\.\d+\.\d+$/;

async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

// Canonical (realpath) so every derived value is the same however the
// directory was given: symlink targets, the launcher's CLI path, and the
// trusted code paths all land in config and must match on the next --check.
// Host-local codex homes (<home>/hosts/<host>/). Only a missing hosts
// directory means "no hosts"; any other error (EACCES) must fail the run.
async function listHostDirectories(): Promise<string[]> {
  try {
    const entries = await fs.readdir(codexHostsRoot, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(codexHostsRoot, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// The desktop app may rewrite the config while the preflight runs: stage the
// new content, then refuse the swap if the file no longer matches the
// snapshot the edit was computed from. The check sits right before the
// rename, so only the app writing in that gap can still be lost; the app
// takes no lock the preflight could honor.
async function writeConfig(configPath: string, snapshot: string, updated: string): Promise<void> {
  const mode = (await fs.stat(configPath)).mode & 0o777;
  const temporaryPath = `${configPath}.preflight-${process.pid}`;
  try {
    await fs.writeFile(temporaryPath, updated, { mode });
    await fs.chmod(temporaryPath, mode); // writeFile's mode is subject to umask
    if ((await fs.readFile(configPath, "utf8")) !== snapshot) {
      throw new Failure("refused", {
        fact: `${configPath} changed while the preflight ran`,
        next: "rerun it",
      });
    }
    await fs.rename(temporaryPath, configPath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true });
    throw error;
  }
}

async function findAppPlugin(): Promise<string> {
  for (const candidate of appPluginCandidates) {
    if (await exists(path.join(candidate, ".codex-plugin", "plugin.json"))) {
      return fs.realpath(candidate);
    }
  }
  throw new Failure("broken", {
    fact: "no bundled Chrome plugin found",
    detail: appPluginCandidates.map((candidate) => `looked in ${candidate}`),
    next: "pass --plugin-dir <dir> for a non-standard install",
  });
}

async function readManifest(pluginDir: string): Promise<PluginManifest> {
  const manifestPath = path.join(pluginDir, ".codex-plugin", "plugin.json");
  const parsed = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Partial<PluginManifest>;
  if (parsed.name !== "chrome" || !parsed.version) {
    throw new Error(`${manifestPath} is not a Chrome plugin manifest`);
  }
  return { name: parsed.name, version: parsed.version };
}

async function sha256(filePath: string): Promise<string> {
  return createHash("sha256")
    .update(await fs.readFile(filePath))
    .digest("hex");
}

async function syncNodeReplBrowserTrust(sourceDir: string, version: string): Promise<void> {
  const resourcesDir = path.resolve(sourceDir, "../../../..");
  const packagedCliPath = path.join(resourcesDir, "codex-cli", "bin", "codex");
  const realCliPath = (await exists(packagedCliPath))
    ? packagedCliPath
    : path.join(resourcesDir, "codex");
  await fs.access(realCliPath, fsConstants.X_OK);
  const launcherSource = browserAuthLauncher(realCliPath);
  const clientHash = await sha256(path.join(sourceDir, "scripts", "browser-client.mjs"));
  // The global config is required: without it there is no node_repl helper
  // to fix, so a pass would be vacuous. Host-local configs exist only on
  // some installs and are synchronized where present.
  if (!(await exists(codexConfigPath))) {
    throw new Error(`no config.toml at ${codexConfigPath}`);
  }
  const hostConfigPaths = (await listHostDirectories()).map((host) =>
    path.join(host, "config.toml"),
  );
  const configPaths = [codexConfigPath];
  for (const hostConfigPath of hostConfigPaths) {
    if (await exists(hostConfigPath)) configPaths.push(hostConfigPath);
  }

  for (const configPath of configPaths) {
    const config = await fs.readFile(configPath, "utf8");
    const configHome = path.dirname(configPath);
    const launcherPath = path.join(configHome, "scripts", "browser-codex");
    const installedLauncher = await fs.readFile(launcherPath, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (installedLauncher !== launcherSource) {
      if (checkOnly)
        throw drift(`the browser auth launcher at ${launcherPath} is missing or stale`);
      await fs.mkdir(path.dirname(launcherPath), { recursive: true });
      await fs.writeFile(launcherPath, launcherSource, { mode: 0o700 });
      await fs.chmod(launcherPath, 0o700);
    }
    await fs.access(launcherPath, fsConstants.X_OK);
    // Settings the browser helper reads. Each must already be assigned at
    // its path (a missing one is an error, not an insertion) and the edit
    // must leave every other setting untouched. The client hash lives in
    // the shell environment policy, not the node_repl env table.
    const updated = withTomlValues(config, {
      "mcp_servers.node_repl.env.CODEX_CLI_PATH": launcherPath,
      "mcp_servers.node_repl.env.BROWSER_USE_CODEX_APP_VERSION": version,
      "mcp_servers.node_repl.env.NODE_REPL_TRUSTED_CODE_PATHS": [
        configHome,
        path.join(codexHome, "plugins"),
        path.resolve(sourceDir, "../../../..", "cua_node/lib/node_modules"),
      ].join(":"),
      "shell_environment_policy.set.NODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S": clientHash,
    });
    if (updated === config) continue;
    if (checkOnly) throw drift(`the Node REPL browser trust settings in ${configPath} are stale`);
    await writeConfig(configPath, config, updated);
  }
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function rollbackPathFor(cachePath: string, root = rollbackRoot): string {
  return path.join(root, path.basename(cachePath));
}

async function ensureSymlink(
  linkPath: string,
  targetPath: string,
  rollbackBase = rollbackRoot,
): Promise<void> {
  const resolvedLink = await realpathOrNull(linkPath);
  const resolvedTarget = await fs.realpath(targetPath);
  if (resolvedLink === resolvedTarget) return;
  if (checkOnly) throw drift(`${linkPath} does not point at ${targetPath}`);

  if (await exists(linkPath)) {
    const stat = await fs.lstat(linkPath);
    if (stat.isSymbolicLink()) {
      await fs.unlink(linkPath);
    } else {
      const rollbackPath = rollbackPathFor(linkPath, rollbackBase);
      if (await exists(rollbackPath)) throw keptRollback(linkPath, rollbackPath);
      await fs.rename(linkPath, rollbackPath);
    }
  }
  await fs.symlink(targetPath, linkPath, "dir");
}

async function browserCacheRoots(): Promise<string[]> {
  const roots = [path.join(codexHome, "plugins", "cache", "openai-bundled", "browser")];
  for (const host of await listHostDirectories()) {
    roots.push(path.join(host, "plugins", "cache", "openai-bundled", "browser"));
  }
  return roots;
}

async function syncBrowserCompanionDirectory(sourceDir: string, targetDir: string): Promise<void> {
  const requiredRelativePaths = [
    path.join("scripts", "browser-client.mjs"),
    path.join("scripts", "browser-service.mjs"),
  ];
  const targetStat = await fs.lstat(targetDir).catch(() => null);
  const matches =
    targetStat?.isDirectory() === true &&
    !targetStat.isSymbolicLink() &&
    (
      await Promise.all(
        requiredRelativePaths.map(async (relativePath) => {
          const targetFile = path.join(targetDir, relativePath);
          return (
            (await exists(targetFile)) &&
            (await sha256(path.join(sourceDir, relativePath))) === (await sha256(targetFile))
          );
        }),
      )
    ).every(Boolean);
  if (matches) return;
  if (checkOnly) throw drift(`${targetDir} is not a verified copy of the Browser companion`);

  if (targetStat) {
    if (targetStat.isSymbolicLink()) {
      await fs.unlink(targetDir);
    } else {
      const fingerprint = createHash("sha256").update(targetDir).digest("hex").slice(0, 12);
      const rollbackPath = path.join(
        browserRollbackRoot,
        `${path.basename(targetDir)}-${fingerprint}`,
      );
      if (await exists(rollbackPath)) throw keptRollback(targetDir, rollbackPath);
      await fs.rename(targetDir, rollbackPath);
    }
  }
  await fs.cp(sourceDir, targetDir, { recursive: true, force: false });
}

async function syncBrowserCompanion(chromeSourceDir: string, version: string): Promise<string[]> {
  const browserSourceDir = path.join(path.dirname(chromeSourceDir), "browser");
  const requiredFiles = [
    path.join(browserSourceDir, "scripts", "browser-client.mjs"),
    path.join(browserSourceDir, "scripts", "browser-service.mjs"),
  ];
  for (const requiredFile of requiredFiles) {
    if (!(await exists(requiredFile)))
      throw new Error(`the bundled Browser companion lacks ${requiredFile}`);
  }

  const roots = await browserCacheRoots();
  if (!checkOnly) await fs.mkdir(browserRollbackRoot, { recursive: true });
  for (const root of roots) {
    if (!checkOnly) await fs.mkdir(root, { recursive: true });
    if (checkOnly && !(await exists(root)))
      throw drift(`the Browser companion cache ${root} is missing`);
    await syncBrowserCompanionDirectory(browserSourceDir, path.join(root, version));
    await ensureSymlink(path.join(root, "latest"), browserSourceDir, browserRollbackRoot);
  }
  return roots;
}

async function syncPinnedDirectory(sourceDir: string, targetDir: string): Promise<void> {
  const sourceRealpath = await fs.realpath(sourceDir);
  if ((await realpathOrNull(targetDir)) === sourceRealpath) return;

  const sourceManifest = await readManifest(sourceDir);
  const targetManifest = await readManifest(targetDir).catch(() => null);
  const sourceController = path.join(sourceDir, "scripts", "browser-client.mjs");
  const targetController = path.join(targetDir, "scripts", "browser-client.mjs");
  const controllerMatches =
    (await exists(targetController)) &&
    (await sha256(sourceController)) === (await sha256(targetController));

  if (targetManifest?.version === sourceManifest.version && controllerMatches) return;
  if (checkOnly) throw drift(`${targetDir} differs from the app bundle ${sourceManifest.version}`);

  // A pinned entry that is a link to another bundle has no content of its
  // own to back up or copy into; repoint it (fs.cp onto a link fails EISDIR).
  if ((await fs.lstat(targetDir)).isSymbolicLink()) {
    await fs.unlink(targetDir);
    await fs.symlink(sourceDir, targetDir, "dir");
    return;
  }

  const rollbackPath = rollbackPathFor(targetDir);
  if (!(await exists(rollbackPath))) {
    await fs.cp(targetDir, rollbackPath, { recursive: true, force: false });
  }
  await fs.cp(sourceDir, targetDir, { recursive: true, force: true });
}

async function verifyPlugin(pluginDir: string, sourceDir: string): Promise<void> {
  const manifest = await readManifest(pluginDir);
  const sourceManifest = await readManifest(sourceDir);
  if (manifest.version !== sourceManifest.version) {
    throw new Error(
      `${pluginDir} is at ${manifest.version} while the app bundle is at ${sourceManifest.version}`,
    );
  }

  const controllerRelativePath = path.join("scripts", "browser-client.mjs");
  const sourceHash = await sha256(path.join(sourceDir, controllerRelativePath));
  const targetHash = await sha256(path.join(pluginDir, controllerRelativePath));
  if (sourceHash !== targetHash) {
    throw new Error(`the controller in ${pluginDir} differs from the app bundle's`);
  }

  // The bundle ships one architecture directory under extension-host/macos
  // (arm64 today); require an executable native host in whichever it is.
  const hostRoot = path.join(pluginDir, "extension-host", "macos");
  const architectures = await fs.readdir(hostRoot).catch(() => []);
  const hosts = await Promise.all(
    architectures.map((arch) =>
      fs
        .access(path.join(hostRoot, arch, "ChatGPT for Chrome"), fsConstants.X_OK)
        .then(() => true)
        .catch(() => false),
    ),
  );
  if (!hosts.some(Boolean)) {
    throw new Error(`no executable "ChatGPT for Chrome" host under ${hostRoot}`);
  }
}

async function main(): Promise<void> {
  const sourceDir = await findAppPlugin();
  const sourceManifest = await readManifest(sourceDir);
  await syncNodeReplBrowserTrust(sourceDir, sourceManifest.version);
  if (checkOnly && !(await exists(cacheRoot))) {
    throw drift(`the Chrome plugin cache ${cacheRoot} is missing`);
  }
  if (!checkOnly) await fs.mkdir(cacheRoot, { recursive: true });
  if (!checkOnly) await fs.mkdir(rollbackRoot, { recursive: true });

  const entries = await fs.readdir(cacheRoot, { withFileTypes: true });
  const pinnedNames = entries
    .filter(
      (entry) => versionPattern.test(entry.name) && (entry.isDirectory() || entry.isSymbolicLink()),
    )
    .map((entry) => entry.name)
    .sort(); // readdir order is filesystem-specific; the report and sync order are not

  for (const pinnedName of pinnedNames) {
    await syncPinnedDirectory(sourceDir, path.join(cacheRoot, pinnedName));
  }

  const currentVersionPath = path.join(cacheRoot, sourceManifest.version);
  if (await exists(currentVersionPath)) {
    await syncPinnedDirectory(sourceDir, currentVersionPath);
  } else {
    if (checkOnly) throw drift(`the current version entry ${currentVersionPath} is missing`);
    await fs.symlink(sourceDir, currentVersionPath, "dir");
  }

  await ensureSymlink(path.join(cacheRoot, "latest"), sourceDir);
  const companionRoots = await syncBrowserCompanion(sourceDir, sourceManifest.version);

  for (const pinnedName of pinnedNames) {
    await verifyPlugin(path.join(cacheRoot, pinnedName), sourceDir);
  }
  await verifyPlugin(currentVersionPath, sourceDir);
  await verifyPlugin(path.join(cacheRoot, "latest"), sourceDir);

  const lines = [
    stepLine("bundle", sourceManifest.version),
    stepLine("latest", await fs.realpath(path.join(cacheRoot, "latest"))),
    ...(pinnedNames.length ? pinnedNames : ["none"]).map((name) => stepLine("pinned", name)),
    ...companionRoots.map((root) => stepLine("companion", root)),
    stepLine("auth", "the launcher sets model_provider to openai for app-server alone"),
    closing("ok", {
      fact: checkOnly ? "Chrome plugin verified current" : "Chrome plugin synchronized",
    }),
  ];
  console.log(lines.join("\n"));
}

main().catch((error: unknown) => {
  if (error instanceof Failure) {
    console.error(closing(error.word, error.verdict));
  } else {
    console.error(
      closing("broken", { fact: error instanceof Error ? error.message : String(error) }),
    );
  }
  process.exit(1);
});
