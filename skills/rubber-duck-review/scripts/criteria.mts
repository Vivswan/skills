// The companion criteria a launch folds into the review: which installed skills declare `## Review Criteria`,
// which of those belong to this collection (the checkout's plugin manifest, else the installer's records), and
// the block that names their pages for the reviewer to read. run-review.mts parses the flag and the subcommand.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// --- Self-build: as source, bundle into <skill>/.build/ and run it; as the bundle, do nothing.
// template/scripts/self-build.mts owns this block; the smoke test keeps every copy identical.

function bundleFingerprint(scripts: string, manifest: string): string {
  // What the build reads, by relative path and bytes: every script and the manifest. The names
  // are the same read from the skill and read from a scratch copy of it.
  const inputs = readdirSync(scripts, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".mts"))
    .sort()
    .map((name): [string, string] => [join("scripts", name), join(scripts, name)]);
  inputs.push(["package.json", manifest]);
  const hash = createHash("sha256");
  for (const [name, path] of inputs) {
    hash.update(name).update("\0").update(readFileSync(path)).update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function buildPaths(source: string) {
  // An entry may sit below scripts/: the skill root is the parent of the scripts/ with the
  // manifest beside it. Every ancestor of a running script is a directory, so ENOENT is the one
  // absence. A manifest that cannot be read (EACCES, ELOOP) is thrown, never walked past.
  let scripts = dirname(source);
  while (
    basename(scripts) !== "scripts" ||
    statSync(join(dirname(scripts), "package.json"), { throwIfNoEntry: false }) === undefined
  ) {
    if (dirname(scripts) === scripts) {
      console.error(`broken: no scripts/ directory with a package.json beside it above ${source}`);
      console.error("next: reinstall the skill");
      process.exit(2);
    }
    scripts = dirname(scripts);
  }
  const skill = dirname(scripts);
  // The bundle is named by the fingerprint of its inputs, so an edit builds a new file beside the
  // old one and a published bundle is never replaced.
  const stem = join(skill, ".build", relative(scripts, source).replace(/\.mts$/, "."));
  const fingerprint = bundleFingerprint(scripts, join(skill, "package.json"));
  return { scripts, skill, stem, built: `${stem}${fingerprint}.js` };
}

/** Runs bun with `args`: null once it exits 0, else the broken block's detail lines and next step. */
function bunFailure(args: string[]): { detail: string[]; next: string } | null {
  const step = spawnSync("bun", args, { stdio: ["ignore", "ignore", "pipe"] });
  if (step.error !== undefined) {
    return { detail: [`bun could not run, ${step.error.message}`], next: "put bun on PATH" };
  }
  if (step.status === 0) return null;
  const words = step.stderr.toString().trimEnd();
  const ended =
    step.status === null
      ? `bun ${args[0]} was killed by ${step.signal ?? "a signal"}`
      : `bun ${args[0]} exited ${step.status}`;
  return {
    detail: [ended, ...words.split("\n").filter(Boolean)],
    next: "fix what bun names, then rerun",
  };
}

function touched(built: string): boolean {
  // A start is a touch, so a bundle's age counts from its last use. ENOENT is the one absence.
  try {
    const now = new Date();
    utimesSync(built, now, now);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

function publish(bundle: string, built: string): void {
  // One link, which fails once another run has published this fingerprint: that bundle may be
  // starting, so it stays, and this start is a use of it like any other. One pruned between the
  // two calls gives way to the link.
  try {
    linkSync(bundle, built);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!touched(built)) publish(bundle, built);
  }
}

function build(source: string, scripts: string, skill: string, stem: string): string | null {
  // bun build resolves installed packages only, from a node_modules beside the entry, and two
  // first runs at once must never share one: each build gets its own scratch under .build/.
  mkdirSync(join(skill, ".build"), { recursive: true });
  const scratch = mkdtempSync(join(skill, ".build", "scratch-"));
  try {
    cpSync(scripts, join(scratch, "scripts"), { recursive: true });
    copyFileSync(join(skill, "package.json"), join(scratch, "package.json"));
    // The name comes from the copy the build reads, so an edit landing between the lookup and
    // the copy still publishes the bundle under the fingerprint of what is in it.
    const fingerprint = bundleFingerprint(join(scratch, "scripts"), join(scratch, "package.json"));
    const built = `${stem}${fingerprint}.js`;
    const entry = join(scratch, "scripts", relative(scripts, source));
    const bundle = join(scratch, "bundle.js");
    const failed =
      bunFailure(["install", "--production", "--no-save", "--cwd", scratch]) ??
      bunFailure(["build", entry, "--target", "bun", "--outfile", bundle]);
    if (failed !== null) {
      console.error("broken: the skill's bundle did not build");
      for (const line of failed.detail) console.error(`  ${line}`);
      console.error(`next: ${failed.next}`);
      return null;
    }
    mkdirSync(dirname(built), { recursive: true });
    publish(bundle, built);
    return built;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function pruneBundles(stem: string, built: string): void {
  // A bundle of another fingerprint is one an edit left behind. One no run has started for an
  // hour goes, and never by the run that built the current one.
  const name = basename(stem);
  for (const entry of readdirSync(dirname(stem))) {
    const path = join(dirname(stem), entry);
    const sibling = entry.startsWith(name) && /^[0-9a-f]{12}\.js$/.test(entry.slice(name.length));
    if (!sibling || path === built) continue;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && Date.now() - stat.mtimeMs > 3_600_000) rmSync(path, { force: true });
  }
}

function ensureBuilt(source: string): Promise<boolean> {
  if (!source.endsWith(".mts")) return Promise.resolve(false);
  const paths = buildPaths(source);
  let built = paths.built;
  if (touched(built)) {
    pruneBundles(paths.stem, built);
  } else {
    const published = build(source, paths.scripts, paths.skill, paths.stem);
    if (published === null) process.exit(2);
    built = published;
  }
  // The bundle runs on this process's stdio, and a signal to this process goes on to it; this
  // process then ends as the bundle did, by its status, or by the same signal once the forwarding
  // is off and the signal's default is back.
  const run = spawn("bun", [built, ...process.argv.slice(2)], { stdio: "inherit" });
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const forward = (signal: NodeJS.Signals) => {
    run.kill(signal);
  };
  for (const signal of signals) process.on(signal, forward);
  return new Promise((resolve) => {
    const settle = (status: number | null, signal: NodeJS.Signals | null) => {
      for (const name of signals) process.off(name, forward);
      if (signal !== null) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = status ?? 1;
      resolve(true);
    };
    run.on("exit", settle);
    // A bundle that never started (no bun on PATH) emits error and no exit: that is the run's
    // failure.
    run.on("error", (error) => {
      console.error(`broken: the bundle did not start, ${error.message}`);
      console.error("next: put bun on PATH");
      settle(1, null);
    });
  });
}

// Only the command builds; a test or a sibling importing this file must not.
if (import.meta.main && (await ensureBuilt(import.meta.path))) process.exit();

// Loaded below the guard: a static import is hoisted above it and would resolve on the source path.

const { isEnoent, isRecord } = await import("./verdict.mts");
const { fromMarkdown } = await import("mdast-util-from-markdown");
const { gfmFromMarkdown } = await import("mdast-util-gfm");
const { toString: textOf } = await import("mdast-util-to-string");
const { gfm } = await import("micromark-extension-gfm");

const SKILL_DIR = dirname(dirname(realpathSync(fileURLToPath(import.meta.url))));
const SKILLS_ROOT = dirname(SKILL_DIR);
const PLUGIN_MANIFEST = join(dirname(SKILLS_ROOT), ".claude-plugin", "plugin.json");
const CRITERIA_HEADING = "Review Criteria";
const COMPANION_HEADING = "## Companion review criteria";
const COMPANION_INSTRUCTION =
  "Read the `## Review Criteria` section of each page below and apply it as part of this review:";

/** A page, a record, or a `--criteria` name this module refuses; run-review.mts reports it as its usage error. */
export class CriteriaError extends Error {}

/** The columns a refusal's detail line may fill once the usage block indents it. */
const DETAIL_WIDTH = 96;

/** `prefix` then the names, comma-separated, broken into further lines so none passes `width`. */
function wrapNames(prefix: string, names: readonly string[], width: number): string[] {
  const lines: string[] = [];
  let line = prefix;
  for (const name of names) {
    const grown = line === prefix ? `${line} ${name}` : `${line}, ${name}`;
    if (grown.length > width && line !== prefix) {
      lines.push(`${line},`);
      line = name;
    } else {
      line = grown;
    }
  }
  lines.push(line);
  return lines;
}

function refuse(message: string): never {
  throw new CriteriaError(message);
}

export interface Criteria {
  /** The skill's directory name, as `--criteria` names it. */
  name: string;

  /** The page's real path, which the reviewer reads from any cwd, a snapshot copy included. */
  page: string;

  /** The installed skill folder's own real path: the one directory a reviewer is granted for this page. */
  dir: string;

  /** The skill came from the same source as this one, per the installer; only those ride in by default. */
  ours: boolean;

  /** The skill is user-invoke-only, so it is folded in only when `--criteria` names it. */
  userOnly: boolean;

  /** The section's distinct non-blank lines, trimmed: what a review must have seen in a read's output. */
  section: string[];
}

/** What a launch carries of a selected page, from the prompt it names it in to the launch record a --background
 * monitor and --extract read it back from. */
export type CompanionPage = Pick<Criteria, "name" | "page" | "dir" | "section">;

/** What a spec selects: the pages, and why the collection is empty where no record names this skill, else null. */
export interface Selection {
  readonly criteria: Criteria[];
  readonly none: string | null;
}

/** A page's frontmatter (the YAML between its opening `---` lines, null without one) and the
 * Markdown body after it, whatever the line endings. A frontmatter that never closes is refused,
 * since read as a body its metadata would declare criteria and its invocation policy would be lost. */
function splitPage(page: string, pagePath: string): { frontmatter: string | null; body: string } {
  const lines = page.split(/\r?\n/);
  if (lines[0] !== "---") return { frontmatter: null, body: lines.join("\n") };

  const end = lines.indexOf("---", 1);
  if (end === -1) refuse(`the frontmatter of ${pagePath} never closes`);

  return { frontmatter: lines.slice(1, end).join("\n"), body: lines.slice(end + 1).join("\n") };
}

/** Whether the page's frontmatter carries `disable-model-invocation: true`: automatic folding is a
 * model invocation, which such a skill forbids. Frontmatter that does not parse is refused,
 * since the silent reading would be an unwanted invocation. */
function userInvokeOnly(frontmatter: string | null, pagePath: string): boolean {
  if (frontmatter === null) return false;

  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(frontmatter);
  } catch (error) {
    refuse(`cannot parse the frontmatter of ${pagePath}: ${String(error)}`);
  }
  return isRecord(parsed) && parsed["disable-model-invocation"] === true;
}

/** The body's `## Review Criteria` section as its distinct non-blank lines, trimmed, or null when it declares none.
 * One GitHub-flavored Markdown parse answers both: the heading must sit at the root, so a quoted or listed example, a sample in a code
 * fence or an HTML comment, and a `## <Context> Review Criteria` declare nothing. The section is the source from that
 * heading to the next root heading of depth one or two, closing hashes, indentation, and setext forms included. */
function criteriaSection(body: string): string[] | null {
  const parsed = fromMarkdown(body, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const nodes = parsed.children;
  const at = nodes.findIndex(
    (node) => node.type === "heading" && node.depth === 2 && textOf(node) === CRITERIA_HEADING,
  );
  if (at === -1) return null;

  const end = nodes.slice(at + 1).find((node) => node.type === "heading" && node.depth <= 2);
  const source = body.slice(nodes[at]?.position?.end.offset, end?.position?.start.offset);
  const lines = source.split("\n").map((line) => line.trim());
  return [...new Set(lines.filter((line) => line !== ""))];
}

/** Where the skills CLI keeps its records (its dist/cli.mjs, getLocalLockPath and getSkillLockPath):
 * a project's skills-lock.json, looked for upward from the skills directory since each agent's
 * directory sits at its own depth under the project, and the one global .skill-lock.json, under
 * $XDG_STATE_HOME/skills when that is set and under ~/.agents otherwise. */
function lockfileCandidates(): { project: string[]; global: string } {
  const project: string[] = [];
  for (let dir = dirname(SKILLS_ROOT); ; dir = dirname(dir)) {
    project.push(join(dir, "skills-lock.json"));
    if (dirname(dir) === dir) break;
  }

  const stateHome = process.env.XDG_STATE_HOME;
  const global = stateHome
    ? join(stateHome, "skills", ".skill-lock.json")
    : join(homedir(), ".agents", ".skill-lock.json");
  return { project, global };
}

/** A lockfile source as the installer may spell it twice: a trailing slash or .git, a case difference. */
function sourceId(source: string): string {
  return source
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

/** A recorded source, comparable: a local path resolved against its lockfile and through the file
 * system (a project lockfile spells it relative, a spelling may differ in case or pass a link, and a
 * .git suffix there is part of the directory's name); a repository id as the installer may spell it twice. */
function comparableSource(entry: unknown, file: string): string | null {
  if (!isRecord(entry) || typeof entry.source !== "string") return null;

  if (entry.sourceType !== "local") return sourceId(entry.source);

  const path = resolve(dirname(file), entry.source);
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** Each skill's comparable source in one lockfile. A file that does not parse is refused,
 * never a guess at the collection. */
function lockedSources(file: string, raw: string): Map<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    refuse(`cannot parse ${file}: ${String(error)}`);
  }
  if (!isRecord(parsed) || !isRecord(parsed.skills)) {
    refuse(`${file}: no "skills" object, so the lockfile format has changed`);
  }

  const sources = new Map<string, string>();
  for (const [name, entry] of Object.entries(parsed.skills)) {
    const source = comparableSource(entry, file);
    if (source !== null) sources.set(name, source);
  }
  return sources;
}

/** Every record with an entry for this skill, as each skill's comparable source. No record says
 * where it installed to, so none can be matched to this root by path; every one that names this
 * skill speaks for it, and inclusion is the safer error. */
function installerRecords(): Map<string, string>[] {
  const { project, global } = lockfileCandidates();
  const records: Map<string, string>[] = [];
  for (const file of [...project, global]) {
    let raw: string;
    try {
      raw = readFileSync(file, "utf-8");
    } catch (error) {
      if (isEnoent(error)) continue;
      refuse(`cannot read ${file}: ${String(error)}`);
    }

    const sources = lockedSources(file, raw);
    if (sources.has(basename(SKILL_DIR))) records.push(sources);
  }
  return records;
}

/** The skills the plugin manifest beside the root lists, when its list names this skill at this
 * root: a checkout of the repository, which the installer's records say nothing about. Null for
 * another plugin's manifest or none. */
function checkoutCollection(): Set<string> | null {
  let raw: string;
  try {
    raw = readFileSync(PLUGIN_MANIFEST, "utf-8");
  } catch (error) {
    if (isEnoent(error)) return null;
    refuse(`cannot read ${PLUGIN_MANIFEST}: ${String(error)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.skills)) return null;

  const listed = parsed.skills.filter((entry): entry is string => typeof entry === "string");
  if (!listed.some((entry) => resolve(dirname(SKILLS_ROOT), entry) === SKILL_DIR)) return null;
  return new Set(listed.map((entry) => basename(entry)));
}

/** The collection: the repository checkout's own list, else every name the installer recorded
 * under this skill's source in any record naming it, else why there is none, for the caller to say
 * so an empty list is never silent. */
function collectionNames(): Set<string> | { none: string } {
  const checkout = checkoutCollection();
  if (checkout !== null) return checkout;

  const records = installerRecords();
  if (records.length === 0) {
    return {
      none: `no skills-lock.json from ${dirname(SKILLS_ROOT)} upward names ${basename(SKILL_DIR)}, nor ${lockfileCandidates().global}`,
    };
  }

  const names = new Set<string>();
  for (const sources of records) {
    const own = sources.get(basename(SKILL_DIR));
    for (const [name, source] of sources) {
      if (source === own) names.add(name);
    }
  }
  return names;
}

/** An entry with no SKILL.md (a file, a dangling link, a stray directory) is no skill; any other
 * failure to read one is a broken install, since a skill silently dropped is a rule silently dropped. */
function installedCriteria(collection: Set<string> | null): Criteria[] {
  const found: Criteria[] = [];
  for (const name of readdirSync(SKILLS_ROOT).sort()) {
    const pagePath = join(SKILLS_ROOT, name, "SKILL.md");
    let page: string;
    try {
      page = readFileSync(pagePath, "utf-8");
    } catch (error) {
      if (isEnoent(error) || (isRecord(error) && error.code === "ENOTDIR")) continue;
      refuse(`cannot read ${pagePath}: ${String(error)}`);
    }
    // A leading BOM goes before anything reads the text: the parse skips it, so a slice by its offsets would not.
    const { frontmatter, body } = splitPage(page.replace(/^\uFEFF/, ""), pagePath);
    const section = criteriaSection(body);
    if (section === null) continue;

    const ours = collection?.has(name) ?? false;
    found.push({
      name,
      page: realpathSync(pagePath),
      dir: realpathSync(join(SKILLS_ROOT, name)),
      ours,
      userOnly: userInvokeOnly(frontmatter, pagePath),
      section,
    });
  }
  return found;
}

/** The selected pages, each inside its own skill folder and with lines under its heading. A page that resolves
 * elsewhere would need a grant past the skill, and one with no section lines would be judged against nothing, so
 * either is refused, and an unselected one blocks nothing. */
function selectable(selected: Criteria[]): Criteria[] {
  for (const { name, page, dir, section } of selected) {
    if (section.length === 0) {
      refuse(`${name}: no lines found under the ## ${CRITERIA_HEADING} heading of ${page}`);
    }
    const rel = relative(dir, page);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      refuse(
        `${name}: its SKILL.md at ${page} resolves outside its skill folder ${dir}\na reviewer is granted that folder alone`,
      );
    }
  }
  return selected;
}

/** The notice a launch prints where no record names this skill: the fact, and where it looked as its detail line. */
export function noneNotice(where: string): string {
  return `warning: no companion criteria\n  ${where}\n`;
}

/** The default selection: this collection's declaring skills that allow model invocation, with the
 * missing-record notice said here when a page's refusal ends the run before any caller can. */
function defaultSelection(): Selection {
  const collection = collectionNames();
  const none = collection instanceof Set ? null : collection.none;
  let selected: Criteria[];
  try {
    const installed = installedCriteria(collection instanceof Set ? collection : null);
    selected = selectable(installed.filter((criteria) => criteria.ours && !criteria.userOnly));
  } catch (error) {
    // A page's refusal ends the run here, with no caller left to say the missing record first.
    if (none !== null) process.stderr.write(noneNotice(none));
    throw error;
  }
  return { criteria: selected, none };
}

/** The criteria a launch appends: this collection's declaring skills that allow model invocation
 * by default, the named ones (any declaring skill, user-only included) under `--criteria a,b`,
 * none under `--criteria none`. A name that declares none is refused. */
export function selectCriteria(spec: string | null): Selection {
  // Opting out reads no record and no page, so a broken install cannot stop a review that asked for none.
  if (spec === "none") return { criteria: [], none: null };

  // The collection decides the default selection alone: a named selection reads no record.
  if (spec === null) return defaultSelection();
  // A stray comma names nothing: `a,` is one name, and `,` alone is none, refused before any
  // page is read.
  const chosen = spec.split(",").filter((name) => name !== "");
  if (chosen.length === 0) refuse("--criteria names no skill");
  const installed = installedCriteria(null);
  const declaring = installed.map((criteria) => criteria.name);
  const unknown = chosen.filter((name) => !declaring.includes(name));
  if (unknown.length > 0) {
    // One name sits in the fact; several wrap under it, so the fact stays within the width.
    const named =
      unknown.length === 1
        ? [`--criteria: ${unknown[0]} declares no ## ${CRITERIA_HEADING}`]
        : [
            `--criteria: ${unknown.length} names declare no ## ${CRITERIA_HEADING}`,
            ...wrapNames("they are:", unknown, DETAIL_WIDTH),
          ];
    const others =
      declaring.length === 0
        ? ["no installed skill declares one"]
        : wrapNames("the installed skills that do:", declaring, DETAIL_WIDTH);
    refuse([...named, ...others].join("\n"));
  }
  return {
    criteria: selectable(installed.filter((criteria) => chosen.includes(criteria.name))),
    none: null,
  };
}

/** The block a launch appends to the prompt: the pages to read, never their text, so the prompt
 * stays short and the reviewer reads each skill's own words. Empty under `--criteria none`. */
export function companionBlock(criteria: readonly CompanionPage[]): string {
  if (criteria.length === 0) return "";

  const pages = criteria.map(({ name, page }) => `- ${name}: ${page}`);
  return `${COMPANION_HEADING}\n${COMPANION_INSTRUCTION}\n${pages.join("\n")}\n`;
}

export function withCriteria(prompt: string, criteria: readonly CompanionPage[]): string {
  const block = companionBlock(criteria);
  if (block === "") return prompt;

  return `${prompt.trimEnd()}\n\n${block}`;
}

/** The directories a reviewer must reach for the named pages: each page's skill directory, which holds the
 * references/ a page may point at, once each. Empty under `--criteria none`. */
export function skillDirs(criteria: readonly CompanionPage[]): string[] {
  return [...new Set(criteria.map(({ dir }) => dir))];
}
