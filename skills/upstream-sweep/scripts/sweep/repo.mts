// The `repo` command's collector: what the repository at `root` pins, each against the latest the
// upstream published, and every upstream item a comment names, each with its state today. The
// pins are read from the manifests the repository already carries; `upstreams.yml` declares the
// platforms it wraps that no manifest pins. A manifest that cannot be parsed refuses the read, a
// lookup that fails is a blind line, and a repository with nothing to read is a blind reading,
// never an empty reading.

import { spawnSync } from "node:child_process";
import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  arrayOf,
  BlindReading,
  failureOf,
  type Gh,
  isRecord,
  recordOf,
  refPath,
  stringField,
} from "./gh.mts";
import type { CommentReport, Gap, Pin, PinReport, RepoDocument } from "./records.mts";
import { compareStatus, RELEASES_READ, type Release, releasesOf } from "./releases.mts";
import { oneLine, plural, shortSha } from "./text.mts";
import { referencesOf } from "./traces.mts";
import { gapOf, versionOf } from "./versions.mts";

/** The engines a package.json may name, and the repository that releases each. */
const ENGINES: Readonly<Record<string, string>> = {
  vscode: "microsoft/vscode",
  node: "nodejs/node",
  bun: "oven-sh/bun",
};

/** Files whose `FROM` or `image:` lines pin a container image. */
const IMAGE_FILES = /^(Dockerfile|Containerfile)(\..*)?$|^(docker-)?compose.*\.ya?ml$|\.container$/;

/** `FROM [--flag]... registry/owner/repo:tag[@digest] [AS stage]` in a Dockerfile, `image: ...` in a compose or quadlet file. */
const IMAGE_LINE =
  /^\s*(?:from(?:\s+--\S+)*\s+|image\s*[:=]\s*)["']?([^\s"'@:]+)(?::([^\s"'@]+))?(@[^\s"']+)?(?:\s+as\s+(\S+))?/i;

/** The Dockerfile base that names no image; a stage of the same file, named bare, is the other. */
const NO_IMAGE_BASE = "scratch";

/** An image on GitHub's registry at `owner/repo` exactly, whose repository publishes the releases to compare. */
const GHCR_IMAGE = /^ghcr\.io\/([^/]+\/[^/]+)$/;

/** An upstream named as `owner/repo`. */
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** A PEP 508 requirement's distribution name: the leading identifier. */
const PEP508_NAME = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/;

/** More upstream items than this named in one repository would take minutes to check. */
const REFERENCES_CAP = 200;

/** PyPI's JSON API, where `PYPI_URL` names no mirror. */
const PYPI_DEFAULT = "https://pypi.org/pypi";

/** PyPI's own simple index, whose versions the default JSON API answers for; a mirror named by `PYPI_URL` answers for its own origin. */
const PYPI_INDEX = /^https:\/\/pypi\.org\/simple\/?$/i;

/** Tags read when a repository publishes no release; the first that is not a pre-release is the latest. */
const TAGS_PAGE = 30;

/** Nested `follows` paths deeper than this form a cycle, which a lock never writes on purpose. */
const FOLLOWS_DEPTH = 32;

/** The step after an `upstreams.yml` the read refused. */
const WRAPS_NEXT = 'write one line per platform, as owner/repo: "<version>"';

/** What one `repo` run is asked for. */
export interface RepoOptions {
  /** The repository's root directory. */
  readonly root: string;

  /** Whether a pre-release may be the latest. */
  readonly preRelease: boolean;
}

interface Latest {
  readonly version: string | null;
  readonly publishedAt: string | null;
  readonly notes: string | null;
  readonly blind: string | null;
}

/** One page of tags against the policy: the first tag that counts, none, or the read's failure. */
type TagReading =
  | { readonly kind: "tag"; readonly name: string }
  | { readonly kind: "none" }
  | { readonly kind: "failed"; readonly why: string };

/** Where uv.lock resolved one version of a package from: null for PyPI (or the mirror `PYPI_URL` names), else the source as `editable ../pkg`, `git <url>`, `registry <url>`. */
type UvSource = string | null;

/** One version uv.lock resolved for a package, with where it came from. */
interface UvResolution {
  readonly version: string;
  readonly source: UvSource;
}

/** What bun.lock resolved a declared name to: the package (an alias names another) and its version or specifier. */
interface BunResolution {
  readonly name: string;
  readonly version: string;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readText(root: string, rel: string): string | undefined {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** A manifest parsed, or the read refused with the file named: a manifest that does not parse is not a zero. */
function parsed(file: string, parse: () => unknown): unknown {
  try {
    return parse();
  } catch (error) {
    throw new BlindReading(
      `${file} cannot be parsed`,
      describe(error).split(/\r?\n/),
      "fix the file, then run again",
    );
  }
}

function recordIn(value: unknown, field: string): Record<string, unknown> {
  const inner = isRecord(value) ? value[field] : undefined;
  return isRecord(inner) ? inner : {};
}

function recordOf0(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** A distribution name as PEP 503 normalizes it: lowercase, runs of `-`, `_`, `.` as one `-`. */
function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

/** Whether a uv.lock registry URL is PyPI's own index, or shares its origin with the mirror `PYPI_URL` names. */
function isPypiIndex(url: string): boolean {
  if (PYPI_INDEX.test(url)) return true;

  const mirror = process.env.PYPI_URL;
  if (mirror === undefined) return false;
  try {
    return new URL(url).origin === new URL(mirror).origin;
  } catch {
    return false;
  }
}

function blindUnreadable(name: string, why: string): Latest {
  return { version: null, publishedAt: null, notes: null, blind: `${name}: ${why}` };
}

/** `upstreams.yml`: a map of `owner/repo` to the version run, each a platform the repository wraps. */
function declaredWraps(root: string): Pin[] {
  const text = readText(root, "upstreams.yml");
  if (text === undefined) return [];

  const map = parsed("upstreams.yml", () => Bun.YAML.parse(text));
  if (!isRecord(map)) {
    throw new BlindReading("upstreams.yml is not a map of owner/repo to a version", [], WRAPS_NEXT);
  }

  const pins: Pin[] = [];
  for (const [upstream, pinned] of Object.entries(map)) {
    const got = [`got ${upstream}: ${JSON.stringify(pinned)}`];
    if (!REPO_SLUG.test(upstream)) {
      throw new BlindReading(
        `upstreams.yml names ${upstream}, which is not owner/repo`,
        got,
        WRAPS_NEXT,
      );
    }
    if (typeof pinned !== "string" || pinned === "") {
      throw new BlindReading(
        `upstreams.yml gives ${upstream} no "<version>" string`,
        got,
        WRAPS_NEXT,
      );
    }
    pins.push({ kind: "wrap", upstream, pinned, where: "upstreams.yml" });
  }
  return pins;
}

/** The versions bun.lock resolved, by package name; undefined with no lockfile. */
function bunLockVersions(root: string): Map<string, BunResolution> | undefined {
  const text = readText(root, "bun.lock");
  if (text === undefined) return undefined;

  const packages = recordIn(
    parsed("bun.lock", () => Bun.JSONC.parse(text)),
    "packages",
  );
  const resolved = new Map<string, BunResolution>();
  for (const [declared, entry] of Object.entries(packages)) {
    const spec = Array.isArray(entry) && typeof entry[0] === "string" ? entry[0] : null;
    const at = spec?.indexOf("@", 1) ?? -1;
    if (spec === null || at <= 0) continue;
    resolved.set(declared, { name: spec.slice(0, at), version: spec.slice(at + 1) });
  }
  return resolved;
}

/** package.json: engines as platforms, direct dependencies at the version bun.lock resolved. */
function packagePins(root: string, blind: string[]): Pin[] {
  const text = readText(root, "package.json");
  if (text === undefined) {
    if (readText(root, "bun.lock") !== undefined) {
      blind.push("bun.lock: no package.json beside it, so its dependencies were not read");
    }
    return [];
  }

  const manifest = parsed("package.json", () => JSON.parse(text));
  const pins: Pin[] = [];
  for (const [engine, range] of Object.entries(recordIn(manifest, "engines"))) {
    const upstream = ENGINES[engine];
    if (upstream !== undefined && typeof range === "string") {
      pins.push({ kind: "engine", upstream, pinned: range, where: "package.json" });
    }
  }

  const declared = new Set([
    ...Object.keys(recordIn(manifest, "dependencies")),
    ...Object.keys(recordIn(manifest, "devDependencies")),
  ]);
  if (declared.size === 0) return pins;

  const resolved = bunLockVersions(root);
  if (resolved === undefined) {
    blind.push("package.json: names dependencies and no bun.lock resolves them, so none was read");
    return pins;
  }
  for (const name of declared) {
    const lock = resolved.get(name);
    if (lock === undefined) {
      blind.push(`package.json: names ${name}, which bun.lock does not resolve`);
      continue;
    }
    if (lock.version.includes(":")) {
      const resolves = `which bun.lock resolves to ${lock.version}, not a registry version`;
      blind.push(`package.json: names ${name}, ${resolves}, so nothing compares`);
      continue;
    }
    pins.push({
      kind: "dependency",
      upstream: `npm:${lock.name}`,
      pinned: lock.version,
      where: "bun.lock",
    });
  }
  return pins;
}

/** One uv.lock package entry as a resolution under its normalized name, or undefined when a field is missing. */
function uvResolution(entry: unknown): { key: string; resolution: UvResolution } | undefined {
  if (!isRecord(entry)) return undefined;

  const name = stringField(entry, "name");
  const version = stringField(entry, "version");
  if (name === null || version === null) return undefined;

  const source = isRecord(entry.source) ? entry.source : {};
  const [kind, place] = Object.entries(source)[0] ?? [];
  const pypi = kind === "registry" && isPypiIndex(String(place));
  const origin = kind === undefined || pypi ? null : `${kind} ${String(place)}`;
  return { key: normalizedName(name), resolution: { version, source: origin } };
}

/** The versions uv.lock resolved, by normalized name, each with its source; one package may resolve to several across environments. */
function uvLockVersions(lock: string): Map<string, UvResolution[]> {
  const document = parsed("uv.lock", () => Bun.TOML.parse(lock));
  const packages = isRecord(document) && Array.isArray(document.package) ? document.package : [];
  const resolved = new Map<string, UvResolution[]>();
  for (const entry of packages) {
    const read = uvResolution(entry);
    if (read === undefined) continue;

    const { key, resolution } = read;
    const versions = resolved.get(key) ?? [];
    const seen = versions.some(
      (kept) => kept.version === resolution.version && kept.source === resolution.source,
    );
    if (!seen) versions.push(resolution);
    resolved.set(key, versions);
  }
  return resolved;
}

/** Each declared Python dependency, once however often it is declared, at every version uv.lock resolved for it. */
function uvPins(
  declared: readonly unknown[],
  resolved: ReadonlyMap<string, readonly UvResolution[]>,
  blind: string[],
): Pin[] {
  const pins: Pin[] = [];
  const named = new Set<string>();
  for (const requirement of declared) {
    const name = typeof requirement === "string" ? PEP508_NAME.exec(requirement)?.[1] : undefined;
    if (name === undefined) continue;

    const key = normalizedName(name);
    if (named.has(key)) continue;
    named.add(key);

    const versions = resolved.get(key);
    if (versions === undefined) {
      blind.push(`pyproject.toml: names ${name}, which uv.lock does not resolve`);
      continue;
    }
    const ordered = [...versions].sort((a, b) => a.version.localeCompare(b.version));
    for (const { version, source } of ordered) {
      if (source !== null) {
        const resolves = `which uv.lock resolves from ${source} at ${version}, not PyPI`;
        blind.push(`pyproject.toml: names ${name}, ${resolves}, so nothing compares`);
        continue;
      }
      pins.push({
        kind: "dependency",
        upstream: `pypi:${name}`,
        pinned: version,
        where: "uv.lock",
      });
    }
  }
  return pins;
}

/** pyproject.toml: the Python floor as a platform, direct dependencies at each version uv.lock resolved. */
function pythonPins(root: string, blind: string[]): Pin[] {
  const text = readText(root, "pyproject.toml");
  if (text === undefined) {
    if (readText(root, "uv.lock") !== undefined) {
      blind.push("uv.lock: no pyproject.toml beside it, so its dependencies were not read");
    }
    return [];
  }

  const project = recordIn(
    parsed("pyproject.toml", () => Bun.TOML.parse(text)),
    "project",
  );
  const pins: Pin[] = [];
  const floor = project["requires-python"];
  if (typeof floor === "string") {
    pins.push({
      kind: "engine",
      upstream: "python/cpython",
      pinned: floor,
      where: "pyproject.toml",
    });
  }

  const declared = Array.isArray(project.dependencies) ? project.dependencies : [];
  if (declared.length === 0) return pins;

  const lock = readText(root, "uv.lock");
  if (lock === undefined) {
    blind.push("pyproject.toml: names dependencies and no uv.lock resolves them, so none was read");
    return pins;
  }
  return [...pins, ...uvPins(declared, uvLockVersions(lock), blind)];
}

/** One flake.lock node as a pin: a GitHub input at its locked commit, with the branch it follows; another kind, or one pinned to a revision, is a blind line. */
function flakePin(name: string, node: unknown, blind: string[]): Pin | undefined {
  const original = recordIn(node, "original");
  if (original.type !== "github") {
    const kind = typeof original.type === "string" ? original.type : "unknown";
    blind.push(`flake.lock: input ${name} is a ${kind} input, and only github inputs compare`);
    return undefined;
  }

  const owner = stringField(original, "owner");
  const repo = stringField(original, "repo");
  const rev = stringField(recordIn(node, "locked"), "rev");
  if (owner === null || repo === null || rev === null) return undefined;

  if (stringField(original, "rev") !== null) {
    blind.push(`flake.lock: input ${name} is pinned to a revision on purpose, so nothing compares`);
    return undefined;
  }
  const ref = stringField(original, "ref") ?? undefined;
  return {
    kind: "flake input",
    upstream: `${owner}/${repo}`,
    pinned: rev,
    where: "flake.lock",
    ref,
  };
}

/** The node an input names: a node key, or a `follows` path, which the lock always writes from its root; a cycle resolves to nothing. */
function flakeNodeOf(
  nodes: Record<string, unknown>,
  root: string,
  input: unknown,
  depth = 0,
): string | undefined {
  if (typeof input === "string") return input;
  if (!Array.isArray(input) || depth > FOLLOWS_DEPTH) return undefined;

  let at = root;
  for (const step of input) {
    const next = recordIn(nodes[at], "inputs")[String(step)];
    const key = flakeNodeOf(nodes, root, next, depth + 1);
    if (key === undefined) return undefined;
    at = key;
  }
  return at;
}

/** The flake's own inputs, not their inputs, each at its locked commit. */
function flakePins(root: string, blind: string[]): Pin[] {
  const text = readText(root, "flake.lock");
  if (text === undefined) return [];

  const lock = parsed("flake.lock", () => JSON.parse(text));
  const nodes = recordIn(lock, "nodes");
  const rootName = (isRecord(lock) ? stringField(lock, "root") : null) ?? "root";
  const pins: Pin[] = [];
  const seen = new Set<string>();
  for (const [name, input] of Object.entries(recordIn(nodes[rootName], "inputs"))) {
    const key = flakeNodeOf(nodes, rootName, input);
    if (key === undefined) {
      blind.push(`flake.lock: input ${name} does not resolve to a node, so nothing compares`);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);

    const pin = flakePin(name, nodes[key], blind);
    if (pin !== undefined) pins.push(pin);
  }
  return pins;
}

/** The image reference as written when a variable fills in its name or its tag, else undefined. */
function fromVariable(image: string, tag: string | undefined): string | undefined {
  const ref = tag === undefined ? image : `${image}:${tag}`;
  return ref.includes("$") ? ref : undefined;
}

/** One `FROM` or `image:` line as a pin; an image off GitHub's registry, with no tag, by digest, or from a variable, is a blind line. */
function imagePin(
  file: string,
  line: string,
  stages: Set<string>,
  blind: string[],
): Pin | undefined {
  const match = IMAGE_LINE.exec(line);
  if (match === null) return undefined;

  const [, image = "", tag, digest, stage] = match;
  const base = image.toLowerCase();
  const bare = tag === undefined && digest === undefined;
  const named = bare && (base === NO_IMAGE_BASE || stages.has(base));
  if (stage !== undefined) stages.add(stage.toLowerCase());
  if (named) return undefined;

  const variable = fromVariable(image, tag);
  if (variable !== undefined) {
    blind.push(`${file}: ${variable} is filled in from a variable, so which tag runs is not known`);
    return undefined;
  }

  const ghcr = GHCR_IMAGE.exec(image)?.[1];
  if (ghcr === undefined) {
    const why = image.startsWith("ghcr.io/")
      ? `${image} is deeper than ghcr.io/owner/repo, so which repository releases it is not known`
      : `no registry read for image ${image}, so its tags are not compared`;
    blind.push(`${file}: ${why}`);
    return undefined;
  }
  if (digest !== undefined) {
    blind.push(`${file}: ${image} is pinned by digest, which no tag names, so nothing compares`);
    return undefined;
  }
  if (tag === undefined || tag === "latest") {
    blind.push(`${file}: ${image} is pinned to no tag, so nothing compares`);
    return undefined;
  }
  return { kind: "image", upstream: ghcr, pinned: tag, where: file };
}

/** What a root entry named like an image file is, a link followed: a file, or nothing (a directory, a dangling or looping link); a look the system refused breaks the run. */
function imageFileKind(root: string, entry: Dirent): "file" | "none" {
  if (!entry.isSymbolicLink()) return entry.isFile() ? "file" : "none";
  try {
    return statSync(join(root, entry.name)).isFile() ? "file" : "none";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return "none";
    throw error;
  }
}

/** Container images pinned by tag in the Dockerfiles and compose files at the root, a linked file followed. */
function imagePins(root: string, blind: string[]): Pin[] {
  const pins: Pin[] = [];
  const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!IMAGE_FILES.test(entry.name)) continue;
    if (imageFileKind(root, entry) !== "file") continue;

    const stages = new Set<string>();
    for (const line of (readText(root, entry.name) ?? "").split("\n")) {
      const pin = imagePin(entry.name, line, stages, blind);
      if (pin !== undefined) pins.push(pin);
    }
  }
  return pins;
}

/** Platform manifests: the Home Assistant floor in hacs.json, the Cockpit floor in a manifest.json. */
function platformPins(root: string): Pin[] {
  const pins: Pin[] = [];
  const hacs = readText(root, "hacs.json");
  const assistant =
    hacs === undefined
      ? null
      : stringField(recordOf0(parsed("hacs.json", () => JSON.parse(hacs))), "homeassistant");
  if (assistant !== null) {
    const upstream = "home-assistant/core";
    pins.push({ kind: "platform", upstream, pinned: assistant, where: "hacs.json" });
  }

  const manifest = readText(root, "manifest.json");
  const cockpit =
    manifest === undefined
      ? undefined
      : recordIn(
          parsed("manifest.json", () => JSON.parse(manifest)),
          "requires",
        ).cockpit;
  if (typeof cockpit === "string" || typeof cockpit === "number") {
    const upstream = "cockpit-project/cockpit";
    pins.push({ kind: "platform", upstream, pinned: String(cockpit), where: "manifest.json" });
  }
  return pins;
}

/** A registry's latest as the reading, unless it is a pre-release and none was asked for; on npm any hyphen suffix is one. */
function registryLatest(name: string, version: string, notes: string, preRelease: boolean): Latest {
  const semverPre = name.startsWith("npm:") && version.includes("-");
  if (!preRelease && (semverPre || versionOf(version)?.preRelease === true)) {
    return blindUnreadable(
      name,
      `the latest, ${version}, is a pre-release, compared only with --pre-release`,
    );
  }
  return { version, publishedAt: null, notes, blind: null };
}

/** npm's latest through `bun info`, run in the repository so its own registry settings apply. */
function npmLatest(name: string, preRelease: boolean, root: string): Latest {
  const run = spawnSync("bun", ["info", name, "version"], { encoding: "utf8", cwd: root });
  const version = run.status === 0 ? (run.stdout.trim().split("\n").at(-1) ?? "") : "";
  if (version === "") {
    const stderr = typeof run.stderr === "string" ? oneLine(run.stderr) : "";
    const said = run.error?.message ?? stderr;
    const why = `bun info ${name} version failed${said === "" ? "" : `, ${said}`}`;
    return blindUnreadable(`npm:${name}`, why);
  }

  const notes = `https://www.npmjs.com/package/${name}?activeTab=versions`;
  return registryLatest(`npm:${name}`, version, notes, preRelease);
}

async function pypiLatest(name: string, preRelease: boolean): Promise<Latest> {
  const api = (process.env.PYPI_URL ?? PYPI_DEFAULT).replace(/\/+$/, "");
  let version: string | null = null;
  let why = "";
  try {
    const response = await fetch(`${api}/${name}/json`);
    const body: unknown = response.ok ? await response.json() : undefined;
    version = stringField(recordIn(body, "info"), "version");
    why = `${api} answered ${response.status} with no version`;
  } catch (error) {
    why = `${api} not reachable, ${describe(error)}`;
  }
  if (version === null) return blindUnreadable(`pypi:${name}`, why);

  const notes = `https://pypi.org/project/${name}/#history`;
  return registryLatest(`pypi:${name}`, version, notes, preRelease);
}

/** The repository's latest versioned tag that is not a pre-release, by its spelling or by GitHub's release flag, or any versioned tag with `preRelease`, from one page. */
function latestTag(
  gh: Gh,
  repo: string,
  preRelease: boolean,
  preReleaseTags: ReadonlySet<string>,
): TagReading {
  const reply = gh(["api", `repos/${repo}/tags?per_page=${TAGS_PAGE}`]);
  const tags = arrayOf(reply);
  if (tags === undefined) return { kind: "failed", why: failureOf(reply) };

  for (const tag of tags) {
    const name = isRecord(tag) ? stringField(tag, "name") : null;
    const version = name === null ? undefined : versionOf(name);
    if (name === null || version === undefined) continue;
    if (preRelease || !(version.preRelease || preReleaseTags.has(name)))
      return { kind: "tag", name };
  }
  return { kind: "none" };
}

/** The highest version among releases, a tag with digits before one without; publication order decides between versions that do not order. */
function highestRelease(releases: readonly Release[]): Release | undefined {
  const versioned = releases.filter((release) => versionOf(release.tag) !== undefined);
  let best: Release | undefined;
  for (const release of versioned.length > 0 ? versioned : releases) {
    if (best === undefined) {
      best = release;
      continue;
    }
    const gap = gapOf(best.tag, release.tag);
    if (gap !== "ahead") best = release;
  }
  return best;
}

/** A GitHub repository's latest release, else its latest tag. */
function githubLatest(gh: Gh, repo: string, preRelease: boolean): Latest {
  const notes = `https://github.com/${repo}/releases`;
  const releases = releasesOf(gh, repo, preRelease ? "all" : "stable");
  if (releases === undefined) {
    const flag = preRelease ? "" : " --exclude-pre-releases";
    return blindUnreadable(repo, `gh release list --repo ${repo}${flag} failed`);
  }

  const candidates = preRelease ? releases : releases.filter((release) => !release.prerelease);
  const latest = highestRelease(candidates);
  if (latest !== undefined) {
    return { version: latest.tag, publishedAt: latest.publishedAt, notes, blind: null };
  }

  const every = preRelease ? releases : releasesOf(gh, repo, "all");
  if (every === undefined) {
    return blindUnreadable(repo, `gh release list --repo ${repo} failed`);
  }
  const flagged = new Set(
    every.filter((release) => release.prerelease).map((release) => release.tag),
  );
  const tag = latestTag(gh, repo, preRelease, flagged);
  const none = preRelease ? "no release" : `no stable release among the newest ${RELEASES_READ}`;
  if (tag.kind === "failed") {
    return blindUnreadable(repo, `${none}, and the tags were not readable, ${tag.why}`);
  }
  if (tag.kind === "none") {
    const which = preRelease ? "no versioned tag" : "no versioned tag that is not a pre-release";
    return blindUnreadable(repo, `${none}, and ${which} in the first ${TAGS_PAGE}`);
  }
  return {
    version: tag.name,
    publishedAt: null,
    notes: `https://github.com/${repo}/tags`,
    blind: null,
  };
}

/** The head of the branch a flake input follows, or of the default branch. */
function branchHead(gh: Gh, repo: string, ref: string | undefined): Latest {
  const at = ref ?? "HEAD";
  const reply = gh(["api", `repos/${repo}/commits/${refPath(at)}`]);
  const commit = recordOf(reply);
  const sha = stringField(commit, "sha");
  if (sha === null) {
    return blindUnreadable(repo, `the head of ${at} could not be read, ${failureOf(reply)}`);
  }

  const committer = recordIn(commit?.commit, "committer");
  const notes = `https://github.com/${repo}/commits/${refPath(at)}`;
  return { version: sha, publishedAt: stringField(committer, "date"), notes, blind: null };
}

async function latestOf(gh: Gh, pin: Pin, preRelease: boolean, root: string): Promise<Latest> {
  if (pin.kind === "flake input") return branchHead(gh, pin.upstream, pin.ref);
  if (pin.upstream.startsWith("npm:")) return npmLatest(pin.upstream.slice(4), preRelease, root);
  if (pin.upstream.startsWith("pypi:")) return pypiLatest(pin.upstream.slice(5), preRelease);
  return githubLatest(gh, pin.upstream, preRelease);
}

/** A flake input's gap: `newer` only when the branch head descends from the locked commit; a reset branch is blind. */
function flakeGap(gh: Gh, pin: Pin, head: string, blind: string[]): Gap {
  if (head.startsWith(pin.pinned)) return "same";

  const status = compareStatus(gh, pin.upstream, pin.pinned, head);
  if (status === "ahead") return "newer";
  if (status === "identical") return "same";

  const at = `${pin.ref ?? "HEAD"} at ${shortSha(head)}`;
  const locked = `the locked ${shortSha(pin.pinned)}`;
  blind.push(
    status === undefined
      ? `${pin.upstream}: ${at} could not be compared with ${locked}`
      : `${pin.upstream}: ${at} does not descend from ${locked}, the compare reads ${status}`,
  );
  return "unknown";
}

/** The pin's gap to its latest; a side with no digits is said so, never a quiet unknown. */
function gapFor(gh: Gh, pin: Pin, latest: string, blind: string[]): Gap {
  if (pin.kind === "flake input") return flakeGap(gh, pin, latest, blind);

  const gap = gapOf(pin.pinned, latest);
  if (gap === "unknown") {
    const why =
      versionOf(pin.pinned) === undefined || versionOf(latest) === undefined
        ? "no digits to order"
        : "the pre-release markers do not order";
    const pinned = oneLine(pin.pinned);
    blind.push(`${pin.upstream}: ${why} the pin ${pinned} against the latest ${oneLine(latest)}`);
  }
  return gap;
}

/** Each pin against its latest, one lookup per upstream however many pins share it. */
async function pinReports(
  gh: Gh,
  pins: readonly Pin[],
  preRelease: boolean,
  root: string,
  blind: string[],
): Promise<PinReport[]> {
  const cache = new Map<string, Promise<Latest>>();
  const reports: PinReport[] = [];
  for (const pin of pins) {
    const key = `${pin.kind === "flake input" ? "head:" : ""}${pin.upstream}@${pin.ref ?? ""}`;
    let lookup = cache.get(key);
    if (lookup === undefined) {
      lookup = latestOf(gh, pin, preRelease, root);
      cache.set(key, lookup);
    }
    const latest = await lookup;
    if (latest.blind !== null && !blind.includes(latest.blind)) blind.push(latest.blind);

    const gap: Gap = latest.version === null ? "unknown" : gapFor(gh, pin, latest.version, blind);
    const { version, publishedAt, notes } = latest;
    reports.push({ pin, latest: version, publishedAt, gap, notes });
  }
  return reports;
}

function commentState(record: Record<string, unknown> | undefined): CommentReport["state"] {
  const state = stringField(record, "state");
  if (state === "open") return "open";
  if (state === "closed") return "closed";
  return "unreadable";
}

/** Why a closed item closed: an issue's own reason, a pull request's merge or the lack of one; null while it is open. */
function commentReason(record: Record<string, unknown> | undefined): string | null {
  if (stringField(record, "state") !== "closed") return null;

  const pullRequest = isRecord(record?.pull_request) ? record.pull_request : undefined;
  if (pullRequest === undefined) return stringField(record, "state_reason");
  return stringField(pullRequest, "merged_at") === null ? "not merged" : "merged";
}

function commentReports(
  gh: Gh,
  root: string,
  blind: string[],
): { comments: CommentReport[]; scanned: number } {
  const { references, scanned } = referencesOf(root);
  if (references.length > REFERENCES_CAP) {
    const beyond = references.length - REFERENCES_CAP;
    const named = `${plural(beyond, "upstream item")} named beyond the first ${REFERENCES_CAP}`;
    blind.push(`${named} ${beyond === 1 ? "was" : "were"} not checked`);
  }
  const comments: CommentReport[] = [];
  for (const reference of references.slice(0, REFERENCES_CAP)) {
    const reply = gh(["api", `repos/${reference.repo}/issues/${reference.number}`]);
    const record = recordOf(reply);
    const state = commentState(record);
    if (state === "unreadable") {
      const named = `${reference.repo}#${reference.number}: named at ${reference.where}`;
      blind.push(`${named}, could not be read, ${failureOf(reply)}`);
    }
    const fallback = `https://github.com/${reference.repo}/issues/${reference.number}`;
    comments.push({
      repo: reference.repo,
      number: reference.number,
      url: stringField(record, "html_url") ?? fallback,
      where: reference.where,
      state,
      closedAt: stringField(record, "closed_at"),
      stateReason: commentReason(record),
    });
  }
  return { comments, scanned };
}

/** The whole `repo` reading: every pin against its latest, and every upstream item a comment names. */
export async function sweepRepo(gh: Gh, options: RepoOptions): Promise<RepoDocument> {
  const { root } = options;
  const blind: string[] = [];
  const pins = [
    ...declaredWraps(root),
    ...packagePins(root, blind),
    ...pythonPins(root, blind),
    ...flakePins(root, blind),
    ...imagePins(root, blind),
    ...platformPins(root),
  ];
  const { comments, scanned } = commentReports(gh, root, blind);
  if (pins.length === 0 && comments.length === 0) {
    throw new BlindReading(
      `nothing to check under ${root}`,
      ["no comparable pin was read, and no comment names an upstream item", ...blind],
      "run it in a repository with a manifest, or declare what it wraps in upstreams.yml",
    );
  }

  const reports = await pinReports(gh, pins, options.preRelease, root, blind);
  const shown = reports.filter(
    (report) => !(report.pin.kind === "dependency" && report.gap === "patch"),
  );
  return { root, pins: shown, patchGaps: reports.length - shown.length, comments, scanned, blind };
}
