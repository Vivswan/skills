// The per-registry readers: one lookup per registry, each reading a name into a Cell through the
// injected Io. table.mts binds them to their columns; wiktionary.mts parses the page text.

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
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { Cell, Io } from "../../core/cells.mts";
import type { WikiReading } from "./wiktionary.mts";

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

const { cached, stringList, stringMap } = await import("../../core/cache.mts");
const { free, freeNoting, get, plural, renderCell, serialQueue, taken, unknown } = await import(
  "../../core/cells.mts"
);
const { readWikitext } = await import("./wiktionary.mts");

export async function lookup404(io: Io, url: string, label: string, gapMs = 0): Promise<Cell> {
  try {
    const response = await get(io, url, {}, io.timeoutMs, gapMs);
    // The status is the answer; the body is released so the request is over, not left open, and
    // a release that fails changes nothing.
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) return free;
    if (response.status === 200) return taken(label);
    return unknown(`${label} HTTP ${response.status}`);
  } catch (error) {
    return unknown(`${label} ${String(error)}`);
  }
}

/** Users and organizations share one namespace, so the handle is taken when either endpoint has
 * it. A 307 is the redirect to the canonical casing of a handle that exists under another. */
export async function huggingFace(io: Io, name: string): Promise<Cell> {
  const readings: Cell[] = [];
  for (const kind of ["users", "organizations"] as const) {
    const label = kind === "users" ? "hf user" : "hf org";
    try {
      const response = await get(io, `https://huggingface.co/api/${kind}/${name}/overview`);
      if (response.status === 404) readings.push(free);
      else if (response.status === 200) readings.push(taken(label));
      else if ([301, 302, 307].includes(response.status)) {
        readings.push(taken(`${label} exists under another casing`));
      } else readings.push(unknown(`${label} HTTP ${response.status}`));
    } catch (error) {
      readings.push(unknown(`${label} ${String(error)}`));
    }
  }
  return (
    readings.find((cell) => cell.status === "taken") ??
    readings.find((cell) => cell.status === "unknown") ??
    free
  );
}

const arxivQueue = serialQueue();
const mavenQueue = serialQueue();
const githubSearchQueue = serialQueue();

function githubHeaders(io: Io): Record<string, string> {
  return io.githubToken ? { authorization: `Bearer ${io.githubToken}` } : {};
}

export async function githubUser(io: Io, name: string): Promise<Cell> {
  try {
    const response = await get(io, `https://api.github.com/users/${name}`, githubHeaders(io));
    if (response.status === 404) return free;
    if (response.status === 200) return taken("github handle");
    return unknown(`github HTTP ${response.status}`);
  } catch (error) {
    return unknown(`github ${String(error)}`);
  }
}

/** The default for `--github-stars`: only a famous repository counts. */
export const GITHUB_STARS_TAKEN_DEFAULT = 1000;

/** The floor for a note: an exact-name repository below it, short of the taken bar, is not mentioned at all. */
export const GITHUB_STARS_NOTED = 20;

/** GitHub search serves at most 1000 results; past that an exact-name hit cannot be ruled out. */
const GITHUB_SEARCH_PAGES = 10;

type GithubItem = { name: string; stargazers_count: number };
type GithubSearch = { incomplete_results: boolean; items: GithubItem[] };

/** The reply in the search's shape, or what is wrong with it: a 200 that is not the shape must
 * not read as an empty result. */
function githubSearch(body: unknown): GithubSearch | string {
  if (typeof body !== "object" || body === null) return "not an object";
  const { incomplete_results, items } = body as Record<string, unknown>;
  if (incomplete_results !== undefined && typeof incomplete_results !== "boolean") {
    return "incomplete_results is not a boolean";
  }
  if (!Array.isArray(items)) return "no items list";
  for (const item of items as Record<string, unknown>[]) {
    if (typeof item?.name !== "string") return "an item has no name";
    if (typeof item.stargazers_count !== "number") return "an item has no stargazers_count";
  }
  return { incomplete_results: incomplete_results === true, items: items as GithubItem[] };
}

async function githubSearchPage(io: Io, url: string): Promise<GithubSearch | Cell> {
  let body: unknown;
  try {
    const response = await get(io, url, githubHeaders(io), io.timeoutMs, io.githubSearchGapMs);
    if (response.status === 403 || response.status === 429) {
      return unknown("github search rate-limited, retry later");
    }
    if (response.status !== 200) return unknown(`github search HTTP ${response.status}`);
    body = await response.json();
  } catch (error) {
    return unknown(`github search ${String(error)}`);
  }
  const search = githubSearch(body);
  if (typeof search === "string") return unknown(`github search reply malformed: ${search}`);
  if (search.incomplete_results) return unknown("github search reported incomplete results");
  return search;
}

/** The search matches the name as a substring, sorted by stars, so the first exact-name hit is the
 * best-starred one and decides the cell. Pages are read until that hit, or until the stars fall
 * under the noted floor, past which no exact-name repository is taken or noted. Forks are
 * excluded by default and a starred fork holds the name as firmly, so they are asked for. */
export async function githubRepo(io: Io, name: string): Promise<Cell> {
  const threshold = io.githubStarsTaken;
  const floor = Math.min(threshold, GITHUB_STARS_NOTED);
  const query = encodeURIComponent(`${name} in:name fork:true`);
  for (let page = 1; page <= GITHUB_SEARCH_PAGES; page++) {
    const url = `https://api.github.com/search/repositories?q=${query}&sort=stars&order=desc&per_page=100&page=${page}`;
    const search = await githubSearchQueue(io.githubSearchGapMs, () => githubSearchPage(io, url));
    if ("status" in search) return search;
    const { items } = search;
    const exact = items.find((item) => item.name.toLowerCase() === name.toLowerCase());
    if (exact) {
      if (exact.stargazers_count >= threshold) {
        return taken(`repo with ${plural(exact.stargazers_count, "star")}`);
      }
      if (exact.stargazers_count >= floor) {
        return freeNoting(`repo with ${plural(exact.stargazers_count, "star")}`);
      }
      return free;
    }
    // A short page is the last one; a full page ending under the floor has shown every
    // repository that could count or be noted.
    const last = items[items.length - 1];
    if (!last || items.length < 100 || last.stargazers_count < floor) return free;
  }
  return unknown(
    `github search capped at ${GITHUB_SEARCH_PAGES * 100} repos named like it, all with ${plural(floor, "star")} or more`,
  );
}

/** The indexes are tens of megabytes where every other reply is one name's. */
const BREW_INDEX_TIMEOUT_MS = 120_000;

/** One brew index: `nameKey` is the field holding an entry's own name, and `via` maps each list of other names an entry goes by to how the cell says so. */
type BrewIndex = {
  kind: "formula" | "cask";
  url: string;
  nameKey: string;
  via: Record<string, string>;
};

const BREW_INDEXES: readonly BrewIndex[] = [
  {
    kind: "formula",
    url: "https://formulae.brew.sh/api/formula.json",
    nameKey: "name",
    via: { aliases: "alias", oldnames: "old name" },
  },
  {
    kind: "cask",
    url: "https://formulae.brew.sh/api/cask.json",
    nameKey: "token",
    via: { old_tokens: "old token" },
  },
];

/** Every name an index answers to, lowercased, mapped to the cell detail for it, an entry's own
 * name winning over another entry's alias. An empty index is a malformed reply: it would read
 * every name free. */
function brewNames(json: string, index: BrewIndex): Record<string, string> {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error("not a list of entries");
  // A null-prototype map: a plain object inherits `constructor`, so `??=` would skip that alias.
  const names: Record<string, string> = Object.create(null);
  for (const entry of parsed as Record<string, unknown>[]) {
    const name = entry?.[index.nameKey];
    if (typeof name !== "string") throw new Error(`an entry has no ${index.nameKey}`);
    names[name.toLowerCase()] = `homebrew ${index.kind} ${name}`;
    for (const [key, how] of Object.entries(index.via)) {
      const others = stringList(entry[key]);
      if (!others) throw new Error(`${name} has no ${key} list`);
      for (const other of others) {
        names[other.toLowerCase()] ??= `homebrew ${index.kind} ${name} via ${how}`;
      }
    }
  }
  return names;
}

async function brewLookup(io: Io, lower: string, index: BrewIndex): Promise<Cell> {
  const loaded = await cached(io, {
    url: index.url,
    extract: (text) => brewNames(text, index),
    revive: stringMap,
    timeoutMs: BREW_INDEX_TIMEOUT_MS,
  });
  if ("error" in loaded) return unknown(`homebrew ${index.kind} index ${loaded.error}`);
  const holder = Object.hasOwn(loaded.value, lower) ? loaded.value[lower] : undefined;
  return holder ? taken(holder) : free;
}

/** The per-name pages answer an entry's own name only: `formula/python.json` is a 404 while
 * `python` is an alias of `python@3.15`, and no page resolves an alias. So the two indexes are
 * read whole, once a day, and a name is taken when either knows it. */
export async function homebrew(io: Io, name: string): Promise<Cell> {
  const lower = name.toLowerCase();
  const readings = await Promise.all(BREW_INDEXES.map((index) => brewLookup(io, lower, index)));
  return (
    readings.find((cell) => cell.status === "taken") ??
    readings.find((cell) => cell.status === "unknown") ??
    free
  );
}

/** A name Docker Hub would refuse cannot be claimed there, so its 404 is not a free name. The
 * users endpoint answers an organization's name with a 308 to the orgs endpoint. */
export async function dockerHub(io: Io, name: string): Promise<Cell> {
  const lower = name.toLowerCase();
  if (!/^[a-z0-9]{4,30}$/.test(lower)) {
    return unknown("docker hub ids are 4 to 30 lowercase letters and digits");
  }
  try {
    const response = await get(io, `https://hub.docker.com/v2/users/${lower}/`);
    if (response.status === 404) return free;
    if (response.status === 200) return taken("docker hub user");
    if ([301, 302, 307, 308].includes(response.status)) return taken("docker hub organization");
    return unknown(`docker hub HTTP ${response.status}`);
  } catch (error) {
    return unknown(`docker hub ${String(error)}`);
  }
}

type SolrReply = { response?: { numFound?: number } };

// search.maven.org answers in under a second or holds the request for 30 seconds and more, at
// random and more often after a burst. So the lookups run one at a time, and a held request is
// abandoned early and asked again, up to MAVEN_ATTEMPTS times, before the cell is unknown.

const MAVEN_ATTEMPT_MS = 5_000;
const MAVEN_ATTEMPTS = 3;

/** Artifact ids are case-sensitive, so the spelling as given and the lowercase form (the
 * convention) are both asked for. The count alone decides, so no documents are requested. */
export async function mavenCentral(io: Io, name: string): Promise<Cell> {
  const readings: Cell[] = [];
  for (const spelling of new Set([name, name.toLowerCase()])) {
    readings.push(await mavenQueue(0, () => mavenLookup(io, spelling)));
  }
  return (
    readings.find((cell) => cell.status === "taken") ??
    readings.find((cell) => cell.status === "unknown") ??
    free
  );
}

/** A Lucene field value as a phrase. Unquoted, `a:foo-bar` leaves the hyphen to the query
 * parser, which may read it as an operator; quoted, the artifact id is asked for as written. A
 * quote or backslash in the value is escaped so it stays part of the phrase. */
function lucenePhrase(value: string): string {
  return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

async function mavenLookup(io: Io, spelling: string): Promise<Cell> {
  const query = encodeURIComponent(`a:${lucenePhrase(spelling)}`);
  const url = `https://search.maven.org/solrsearch/select?q=${query}&rows=0&wt=json`;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await get(io, url, {}, Math.min(io.timeoutMs, MAVEN_ATTEMPT_MS));
      if (response.status !== 200) return unknown(`maven HTTP ${response.status}`);
      const body = (await response.json()) as SolrReply;
      const count = body.response?.numFound;
      if (typeof count !== "number") return unknown("maven reply had no numFound");
      return count === 0 ? free : taken(plural(count, "maven artifact"));
    } catch (error) {
      if (attempt >= MAVEN_ATTEMPTS || (error as { name?: string }).name !== "TimeoutError") {
        return unknown(`maven ${String(error)}`);
      }
    }
  }
}

type AtprotoError = { message?: string };

/** A handle under bsky.social. The resolver answers a free handle with HTTP 400 "Unable to resolve
 * handle"; any other 400 is a handle it refused to look at, not a free one. */
export async function bluesky(io: Io, name: string): Promise<Cell> {
  const handle = `${name.toLowerCase()}.bsky.social`;
  const url = `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`;
  try {
    const response = await get(io, url);
    if (response.status === 200) return taken("bluesky handle");
    if (response.status === 400) {
      const body = (await response.json()) as AtprotoError;
      if (body.message === "Unable to resolve handle") return free;
      return unknown(`bluesky ${body.message ?? "HTTP 400"}`);
    }
    return unknown(`bluesky HTTP ${response.status}`);
  } catch (error) {
    return unknown(`bluesky ${String(error)}`);
  }
}

/** Papers whose title carries the name. The export API rate-limits after a few dozen calls, and
 * answers `max_results=0` with HTTP 500, so one entry is asked for and only the count is read. */
export function arxiv(io: Io, name: string): Promise<Cell> {
  return arxivQueue(io.arxivGapMs, () => arxivLookup(io, name));
}

async function arxivLookup(io: Io, name: string): Promise<Cell> {
  const query = encodeURIComponent(`ti:"${name}"`);
  const url = `https://export.arxiv.org/api/query?search_query=${query}&max_results=1`;
  try {
    const response = await get(
      io,
      url,
      { accept: "application/atom+xml" },
      io.timeoutMs,
      io.arxivGapMs,
    );
    if (response.status === 429) return unknown("arxiv rate-limited, retry later");
    if (response.status !== 200) return unknown(`arxiv HTTP ${response.status}`);
    const match = /<opensearch:totalResults[^>]*>(\d+)</.exec(await response.text());
    if (!match) return unknown("arxiv reply had no totalResults");
    const count = Number(match[1]);
    return count === 0 ? free : taken(plural(count, "paper title"));
  } catch (error) {
    return unknown(`arxiv ${String(error)}`);
  }
}

// The DNS control is the zone itself, not a host under it: no host under an arbitrary zone is
// guaranteed an address (nic.uk and nic.ca have none, nic.co.uk does not exist), where a zone a
// registry delegates has name servers by definition, and a name server has an address.

/** The zone apex, in zone-file notation, which no candidate spells (a name starts with a letter). */
export const DNS_TAKEN_CONTROL = "@";

export async function domain(io: Io, name: string, tld: string): Promise<Cell> {
  const apex = name === DNS_TAKEN_CONTROL;
  const host = apex ? tld : `${name.toLowerCase()}.${tld}`;
  try {
    if (apex) {
      // The server list comes from the stub resolver; the server's address goes through the
      // system lookup the candidates take, so a blind system lookup fails this control.
      const [server] = await io.resolveNs(host);
      await io.resolve(server ?? host);
      return taken(`${host} is delegated`);
    }
    await io.resolve(host);
    return taken(`${host} resolves`);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA") return free;
    return unknown(`${host} ${code ?? String(error)}`);
  }
}

export const WIKTIONARY_FLAG = "FLAG ";

type WikitextReply = { parse?: { wikitext?: string }; error?: { code?: string } };

/** One page's wikitext, read into a WikiReading. The REST definition endpoint drops the labels,
 * so the page's wikitext is read instead. */
async function wiktionaryPage(io: Io, title: string): Promise<WikiReading | Cell> {
  // redirects=1 resolves a redirect page (an alternative spelling) to the entry it points at.
  const url = `https://en.wiktionary.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&prop=wikitext&redirects=1&format=json&formatversion=2`;
  let parsed: unknown;
  try {
    const response = await get(io, url);
    if (response.status !== 200) return unknown(`wiktionary HTTP ${response.status}`);
    parsed = await response.json();
  } catch (error) {
    return unknown(`wiktionary ${String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null) {
    return unknown("wiktionary reply malformed: not an object");
  }
  const body = parsed as WikitextReply;
  if (body.error?.code === "missingtitle") return { languages: [], flags: [] };
  if (body.error) return unknown(`wiktionary api error ${body.error.code ?? ""}`.trim());
  const wikitext = body.parse?.wikitext;
  if (typeof wikitext !== "string") return unknown("wiktionary reply had no wikitext");
  return readWikitext(wikitext);
}

/** Every sense in every language, on the page spelled as given, the lowercase page, and the
 * capitalised page (proper nouns live there). A word is a word even when harmless, so a language
 * list is a `taken` cell. A flag found on one page stands even when another could not be read. */
export async function wiktionary(io: Io, name: string): Promise<Cell> {
  const lower = name.toLowerCase();
  const titles = [...new Set([name, lower, lower.charAt(0).toUpperCase() + lower.slice(1)])];
  const languages: string[] = [];
  const flags: string[] = [];
  let failed: Cell | null = null;
  for (const title of titles) {
    const reading = await wiktionaryPage(io, title);
    if ("status" in reading) {
      failed = reading;
      continue;
    }
    languages.push(...reading.languages);
    flags.push(...reading.flags);
  }
  if (flags.length > 0) {
    const note = failed ? ` (another casing ${renderCell(failed)})` : "";
    return taken(`${WIKTIONARY_FLAG}${[...new Set(flags)].join(" | ")}${note}`);
  }
  if (failed) return failed;
  if (languages.length > 0) return taken(`word in ${[...new Set(languages)].join(",")}`);
  return free;
}

type UrbanEntry = { word: string; definition?: string; thumbs_up?: number };

/** Exact-match entries only: Urban Dictionary's search is fuzzy and would flag every name. */
export async function urban(io: Io, name: string): Promise<Cell> {
  const url = `https://api.urbandictionary.com/v0/define?term=${encodeURIComponent(name)}`;
  try {
    const response = await get(io, url);
    if (response.status !== 200) return unknown(`urban HTTP ${response.status}`);
    const list = ((await response.json()) as { list?: unknown } | null)?.list;
    if (!Array.isArray(list)) return unknown("urban reply malformed: no list");
    if (!list.every((entry) => typeof entry?.word === "string")) {
      return unknown("urban reply malformed: an entry has no word");
    }
    const exact = (list as UrbanEntry[]).filter(
      (entry) => entry.word.toLowerCase() === name.toLowerCase(),
    );
    if (exact.length === 0) return free;
    exact.sort((a, b) => (b.thumbs_up ?? 0) - (a.thumbs_up ?? 0));
    const top = (exact[0]?.definition ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    return taken(`${exact.length} entr${exact.length === 1 ? "y" : "ies"}: ${top}`);
  } catch (error) {
    return unknown(`urban ${String(error)}`);
  }
}
