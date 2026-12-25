import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { ROOT } from "../../../scripts/lib.mts";
import { fakeGh, type PlannedCall } from "../../helpers/fake-gh";
import { tempDirs } from "../../helpers/temp-dirs";

// What would drift silently: which manifests the `repo` command reads and how it reads a pin from each
// (an engine range, a lockfile's resolved version, a flake input's commit, an image tag, a platform
// floor, a declared wrap), where each kind's latest comes from, the gap it reads, the patch gaps it
// leaves out, and the comment scan's check of each item's state. The fixture repository is
// hand-written; gh, bun's registry read, and PyPI's JSON API are stubbed, so nothing reaches the
// network. The child is spawned without blocking, since the PyPI stub answers from this process's
// event loop.

const SCRIPT = join(ROOT, "skills", "upstream-sweep", "scripts", "upstream-sweep.mts");
const RELEASE_FIELDS = "tagName,publishedAt,isPrerelease,isDraft";
const NIXPKGS_LOCKED = "abc123def4567890abc123def4567890abc123de";

const temps = tempDirs();

const pypi = Bun.serve({
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/pypi/requests/json") return Response.json({ info: { version: "2.33.0" } });
    if (path === "/pypi/typing_extensions/json") {
      return Response.json({ info: { version: "4.13.0" } });
    }
    if (path === "/pypi/nightly-thing/json")
      return Response.json({ info: { version: "2.0.0rc1" } });
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => pypi.stop(true));

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: string[][];
}

/** A `bun` first on PATH that answers `info <package> version` itself and hands anything else to the real bun. */
function fakeBun(dir: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const script = [
    "#!/usr/bin/env bash",
    'if [ "$1" = "info" ] && [ "$3" = "version" ]; then',
    '  if [ -n "$BUN_INFO_CWD_LOG" ]; then pwd >> "$BUN_INFO_CWD_LOG"; fi',
    '  case "$2" in',
    "    zod) echo 4.2.0 ;;",
    "    yaml) echo 2.9.2 ;;",
    "    next-thing) echo 2.0.0-beta.1 ;;",
    "    edge-thing) echo 2.0.0-next.1 ;;",
    "    @scope/very-long-package-name-for-the-table) echo 1.1.0 ;;",
    '    broken-thing) echo "error: the registry said no" >&2; echo "and gave a reason" >&2; exit 1 ;;',
    '    *) echo "no such package: $2" >&2; exit 1 ;;',
    "  esac",
    "  exit 0",
    "fi",
    'exec "$REAL_BUN" "$@"',
  ].join("\n");
  writeFileSync(join(bin, "bun"), `${script}\n`, { mode: 0o755 });
  chmodSync(join(bin, "bun"), 0o755);
  return bin;
}

async function run(
  args: string[],
  plan: PlannedCall[],
  env: Record<string, string> = {},
): Promise<Run> {
  const dir = temps.dir("upstream-sweep-repo-");
  const gh = fakeGh(dir, plan);
  const bun = fakeBun(join(dir, "fake-bun"));
  const proc = Bun.spawn([process.execPath, SCRIPT, ...args], {
    env: {
      ...process.env,
      ...gh.env,
      PATH: `${bun}:${gh.env.PATH}`,
      REAL_BUN: process.execPath,
      PYPI_URL: `http://127.0.0.1:${pypi.port}/pypi`,
      TZ: "UTC",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { status, stdout, stderr, calls: gh.calls() };
}

function expectConversation(result: Run, plan: PlannedCall[]): void {
  expect(result.calls).toEqual(plan.map((call) => [...call.args]));
}

interface ReleaseRow {
  readonly tag: string;
  readonly at: string;
  readonly pre?: boolean;
}

function releaseRows(rows: readonly ReleaseRow[]): string {
  return JSON.stringify(
    rows.map((row) => ({
      tagName: row.tag,
      publishedAt: row.at,
      isPrerelease: row.pre === true,
      isDraft: false,
    })),
  );
}

/** The stable release list, which gh serves with `--exclude-pre-releases`: the rows not marked pre. */
function releases(repo: string, rows: readonly ReleaseRow[]): PlannedCall {
  const args = [
    "release",
    "list",
    "--repo",
    repo,
    "--exclude-pre-releases",
    "--exclude-drafts",
    "--limit",
    "30",
  ];
  return {
    args: [...args, "--json", RELEASE_FIELDS],
    stdout: releaseRows(rows.filter((row) => row.pre !== true)),
  };
}

/** The whole release list, read when the stable list is empty or `--pre-release` is given. */
function allReleases(repo: string, rows: readonly ReleaseRow[]): PlannedCall {
  return {
    args: [
      "release",
      "list",
      "--repo",
      repo,
      "--exclude-drafts",
      "--limit",
      "30",
      "--json",
      RELEASE_FIELDS,
    ],
    stdout: releaseRows(rows),
  };
}

/** A repository with one pin of each kind the readers know, and one comment naming an upstream item. */
function fixtureRepo(): string {
  const root = join(temps.dir("upstream-sweep-fixture-"), "demo");
  mkdirSync(join(root, "src"), { recursive: true });
  const write = (rel: string, text: string) => writeFileSync(join(root, rel), text);
  write(
    "package.json",
    JSON.stringify({
      name: "demo",
      engines: { vscode: "^1.104.0" },
      dependencies: { zod: "^4.0.0" },
      devDependencies: { yaml: "2.9.1" },
    }),
  );
  write(
    "bun.lock",
    [
      "{",
      '  "lockfileVersion": 1,',
      '  "packages": {',
      '    "zod": ["zod@4.1.0", "", {}, "sha512-zod"],',
      '    "yaml": ["yaml@2.9.1", "", {}, "sha512-yaml"],',
      "  },",
      "}",
      "",
    ].join("\n"),
  );
  write(
    "pyproject.toml",
    [
      "[project]",
      'name = "demo"',
      'requires-python = ">=3.12"',
      'dependencies = ["requests>=2.31", "typing_extensions>=4"]',
      "",
    ].join("\n"),
  );
  // typing_extensions is declared with an underscore and locked with a dash, twice: PEP 503 makes them one name
  write(
    "uv.lock",
    [
      "version = 1",
      "",
      "[[package]]",
      'name = "requests"',
      'version = "2.32.3"',
      "",
      "[[package]]",
      'name = "typing-extensions"',
      'version = "4.13.0"',
      "",
      "[[package]]",
      'name = "typing-extensions"',
      'version = "4.12.2"',
      "",
    ].join("\n"),
  );
  write(
    "flake.lock",
    JSON.stringify({
      nodes: {
        nixpkgs: {
          original: { type: "github", owner: "NixOS", repo: "nixpkgs", ref: "nixos-unstable" },
          locked: { rev: NIXPKGS_LOCKED },
        },
        root: { inputs: { nixpkgs: "nixpkgs" } },
      },
      root: "root",
      version: 7,
    }),
  );
  write(
    "Dockerfile",
    "FROM --platform=$BUILDPLATFORM ghcr.io/octo-org/base:1.2.0 AS build\nFROM node:20-alpine\n",
  );
  write("hacs.json", JSON.stringify({ name: "Demo", homeassistant: "2025.1.0" }));
  write("manifest.json", JSON.stringify({ name: "demo", requires: { cockpit: "300" } }));
  write("upstreams.yml", "octo-org/console: 0.1.16\n");
  write("src/watch.ts", "// works around octo-org/widgets#12 until the fix ships\n");
  return root;
}

/** The conversation for the fixture: the comment's item first, then one latest lookup per upstream. */
function fixturePlan(): PlannedCall[] {
  return [
    {
      args: ["api", "repos/octo-org/widgets/issues/12"],
      stdout: JSON.stringify({
        html_url: "https://github.com/octo-org/widgets/issues/12",
        state: "closed",
        closed_at: "2026-12-08T23:06:34Z",
        state_reason: "completed",
      }),
    },
    releases("octo-org/console", [
      { tag: "v0.1.16", at: "2026-12-10T00:00:00Z" },
      { tag: "v0.1.17", at: "2026-12-20T00:00:00Z" },
    ]),
    releases("microsoft/vscode", [{ tag: "1.106.0", at: "2026-12-11T00:00:00Z" }]),
    releases("python/cpython", []),
    allReleases("python/cpython", []),
    // no release: the newest tag that is not a pre-release answers
    {
      args: ["api", "repos/python/cpython/tags?per_page=30"],
      stdout: JSON.stringify([{ name: "v3.14.0a3" }, { name: "v3.13.1" }]),
    },
    {
      args: ["api", "repos/NixOS/nixpkgs/commits/nixos-unstable"],
      stdout: JSON.stringify({
        sha: "f".repeat(40),
        commit: { committer: { date: "2026-12-23T00:00:00Z" } },
      }),
    },
    // the head is newer only when it descends from the locked commit
    {
      args: [
        "api",
        `repos/NixOS/nixpkgs/compare/${NIXPKGS_LOCKED}...${"f".repeat(40)}`,
        "--jq",
        ".status",
      ],
      stdout: "ahead\n",
    },
    releases("octo-org/base", [{ tag: "1.3.0", at: "2026-12-15T00:00:00Z" }]),
    releases("home-assistant/core", [{ tag: "2025.12.1", at: "2026-12-12T00:00:00Z" }]),
    releases("cockpit-project/cockpit", [{ tag: "341", at: "2026-12-17T00:00:00Z" }]),
  ];
}

describe("the repo command over a repository with one pin of each kind", () => {
  test("reads each pin against its latest, leaves patch gaps out, and checks each named item", async () => {
    const root = fixtureRepo();
    const plan = fixturePlan();
    const result = await run(["repo", "--root", root], plan);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.replaceAll(root, "<root>")).toBe(
      [
        "repository: <root>",
        "",
        "pins: 11, and 1 dependency at a patch gap left out",
        "upstreams.yml: wrap octo-org/console pinned 0.1.16, latest v0.1.17, gap patch",
        "  https://github.com/octo-org/console/releases",
        "package.json: engine microsoft/vscode pinned ^1.104.0, latest 1.106.0, gap minor",
        "  https://github.com/microsoft/vscode/releases",
        "bun.lock: dependency npm:zod pinned 4.1.0, latest 4.2.0, gap minor",
        "  https://www.npmjs.com/package/zod?activeTab=versions",
        "pyproject.toml: engine python/cpython pinned >=3.12, latest v3.13.1, gap minor",
        "  https://github.com/python/cpython/tags",
        "uv.lock: dependency pypi:requests pinned 2.32.3, latest 2.33.0, gap minor",
        "  https://pypi.org/project/requests/#history",
        "uv.lock: dependency pypi:typing_extensions pinned 4.12.2, latest 4.13.0, gap minor",
        "  https://pypi.org/project/typing_extensions/#history",
        "uv.lock: dependency pypi:typing_extensions pinned 4.13.0, latest 4.13.0, gap same",
        "  https://pypi.org/project/typing_extensions/#history",
        "flake.lock: flake input NixOS/nixpkgs pinned abc123d, latest fffffff, gap newer",
        "  https://github.com/NixOS/nixpkgs/commits/nixos-unstable",
        "Dockerfile: image octo-org/base pinned 1.2.0, latest 1.3.0, gap minor",
        "  https://github.com/octo-org/base/releases",
        "hacs.json: platform home-assistant/core pinned 2025.1.0, latest 2025.12.1, gap minor",
        "  https://github.com/home-assistant/core/releases",
        "manifest.json: platform cockpit-project/cockpit pinned 300, latest 341, gap major",
        "  https://github.com/cockpit-project/cockpit/releases",
        "",
        "comments: 1 upstream item checked, 7 files scanned",
        "src/watch.ts:1: octo-org/widgets#12 closed 2026-12-08 23:06, completed",
        "",
        "ok: 12 pins and 1 upstream item checked, 1 blind line",
        "  Dockerfile: no registry read for image node, so its tags are not compared",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("--json carries the same reading as a document", async () => {
    const root = fixtureRepo();
    const plan = fixturePlan();
    const result = await run(["repo", "--root", root, "--json"], plan);
    expect(result.status).toBe(0);
    const document = JSON.parse(result.stdout);
    const rows = document.pins.map(
      (report: { pin: { upstream: string; pinned: string }; latest: string; gap: string }) => [
        report.pin.upstream,
        report.pin.pinned,
        report.latest,
        report.gap,
      ],
    );
    expect(rows).toEqual([
      ["octo-org/console", "0.1.16", "v0.1.17", "patch"],
      ["microsoft/vscode", "^1.104.0", "1.106.0", "minor"],
      ["npm:zod", "4.1.0", "4.2.0", "minor"],
      ["python/cpython", ">=3.12", "v3.13.1", "minor"],
      ["pypi:requests", "2.32.3", "2.33.0", "minor"],
      ["pypi:typing_extensions", "4.12.2", "4.13.0", "minor"],
      ["pypi:typing_extensions", "4.13.0", "4.13.0", "same"],
      ["NixOS/nixpkgs", NIXPKGS_LOCKED, "f".repeat(40), "newer"],
      ["octo-org/base", "1.2.0", "1.3.0", "minor"],
      ["home-assistant/core", "2025.1.0", "2025.12.1", "minor"],
      ["cockpit-project/cockpit", "300", "341", "major"],
    ]);
    expect(document.pins[7].pin.ref).toBe("nixos-unstable");
    expect(document.pins[7].publishedAt).toBe("2026-12-23T00:00:00Z");
    expect(document.patchGaps).toBe(1);
    expect(document.comments).toEqual([
      {
        repo: "octo-org/widgets",
        number: 12,
        url: "https://github.com/octo-org/widgets/issues/12",
        where: "src/watch.ts:1",
        state: "closed",
        closedAt: "2026-12-08T23:06:34Z",
        stateReason: "completed",
      },
    ]);
    expect(document.scanned).toBe(7);
    expect(document.blind).toEqual([
      "Dockerfile: no registry read for image node, so its tags are not compared",
    ]);
    expectConversation(result, plan);
  });
});

describe("what the repo command refuses", () => {
  test("a repository with nothing pinned and nothing named is blind, exit 3", async () => {
    const root = temps.dir("upstream-sweep-empty-");
    writeFileSync(join(root, "README.md"), "nothing here\n");
    const result = await run(["repo", "--root", root], []);
    expect(result.stderr).toBe(
      [
        `refused: nothing to check under ${root}`,
        "  no comparable pin was read, and no comment names an upstream item",
        "next: run it in a repository with a manifest, or declare what it wraps in upstreams.yml",
        "",
      ].join("\n"),
    );
    expect(result.stdout).toBe("");
    expect(result.status).toBe(3);
    expect(result.calls).toEqual([]);
  });

  test("an upstreams.yml that does not parse is blind, exit 3, never an empty map", async () => {
    const root = temps.dir("upstream-sweep-bad-yaml-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: [0.1.16\n");
    const result = await run(["repo", "--root", root], []);
    expect(result.stderr).toStartWith("refused: upstreams.yml cannot be parsed\n  ");
    expect(result.stderr).toEndWith("\nnext: fix the file, then run again\n");
    expect(result.status).toBe(3);
    expect(result.calls).toEqual([]);
  });

  test.each<[string, Record<string, string>, string]>([
    [
      "a dependency the lockfile does not resolve",
      {
        "package.json": JSON.stringify({ dependencies: { "left-pad": "^1.3.0" } }),
        "bun.lock": '{ "lockfileVersion": 1, "packages": {} }\n',
      },
      "  package.json: names left-pad, which bun.lock does not resolve",
    ],
    [
      "a dependency the lockfile resolves outside a registry",
      {
        "package.json": JSON.stringify({ dependencies: { "@scope/pkg": "workspace:*" } }),
        "bun.lock":
          '{ "lockfileVersion": 1, "packages": { "@scope/pkg": ["@scope/pkg@workspace:packages/pkg", {}] } }\n',
      },
      [
        "  package.json: names @scope/pkg, which bun.lock resolves to workspace:packages/pkg,",
        "    not a registry version, so nothing compares",
      ].join("\n"),
    ],
    [
      "a dependency whose resolved source holds a second @",
      {
        "package.json": JSON.stringify({ dependencies: { pkg: "file:../@scope/pkg" } }),
        "bun.lock":
          '{ "lockfileVersion": 1, "packages": { "pkg": ["pkg@file:../@scope/pkg", {}] } }\n',
      },
      [
        "  package.json: names pkg, which bun.lock resolves to file:../@scope/pkg, not a registry version,",
        "    so nothing compares",
      ].join("\n"),
    ],
    [
      "an image deeper than ghcr.io/owner/repo",
      { Dockerfile: "FROM ghcr.io/octo-org/widgets/worker:1.0.0\n" },
      [
        "  Dockerfile: ghcr.io/octo-org/widgets/worker is deeper than ghcr.io/owner/repo,",
        "    so which repository releases it is not known",
      ].join("\n"),
    ],
    [
      "a Python dependency uv.lock resolves from a local source",
      {
        "pyproject.toml": '[project]\nname = "demo"\ndependencies = ["requests"]\n',
        "uv.lock":
          'version = 1\n\n[[package]]\nname = "requests"\nversion = "2.32.3"\nsource = { editable = "../requests" }\n',
      },
      [
        "  pyproject.toml: names requests, which uv.lock resolves from editable ../requests at 2.32.3,",
        "    not PyPI, so nothing compares",
      ].join("\n"),
    ],
    [
      "a lockfile with no manifest beside it",
      { "bun.lock": '{ "lockfileVersion": 1, "packages": {} }\n' },
      "  bun.lock: no package.json beside it, so its dependencies were not read",
    ],
  ])(
    "%s is a blind line, so a repository with nothing else is blind, exit 3",
    async (_, files, line) => {
      const root = temps.dir("upstream-sweep-lock-");
      for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
      const result = await run(["repo", "--root", root], []);
      expect(result.stderr).toContain(`\n${line}\nnext: `);
      expect(result.status).toBe(3);
      expect(result.calls).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    "a repository whose files the system refuses to read is a broken block, never a stack trace",
    async () => {
      const root = temps.dir("upstream-sweep-sealed-root-");
      writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 0.1.16\n");
      chmodSync(root, 0o000);
      let result: Run;
      try {
        result = await run(["repo", "--root", root], []);
      } finally {
        chmodSync(root, 0o755);
      }
      expect(result).toMatchObject({ status: 3, stdout: "" });
      // the system's words name the file by its full path, which the wrap may carry onto a second line
      expect(result.stderr).toStartWith(
        "broken: the run stopped on a read or write the system refused\n  EACCES: permission denied, open",
      );
      expect(result.stderr).toEndWith(
        `'${join(root, "upstreams.yml")}'\nnext: fix what the error names, then run again\n`,
      );
      expect(result.calls).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    "a linked Dockerfile the system refuses to look at is a broken block from the image read, never a dropped pin",
    async () => {
      const root = temps.dir("upstream-sweep-sealed-link-");
      mkdirSync(join(root, "sealed"));
      writeFileSync(join(root, "sealed", "Dockerfile"), "FROM ghcr.io/octo-org/base:1.2.0\n");
      symlinkSync(join("sealed", "Dockerfile"), join(root, "Dockerfile"));
      chmodSync(join(root, "sealed"), 0o000);
      let result: Run;
      try {
        result = await run(["repo", "--root", root], []);
      } finally {
        chmodSync(join(root, "sealed"), 0o755);
      }
      expect(result).toMatchObject({ status: 3, stdout: "" });
      expect(result.stderr).toStartWith(
        "broken: the run stopped on a read or write the system refused\n  EACCES: permission denied, stat",
      );
      expect(result.stderr).toEndWith(
        `'${join(root, "Dockerfile")}'\nnext: fix what the error names, then run again\n`,
      );
      expect(result.calls).toEqual([]);
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    "a file in the repository the system refuses to read is a broken block naming it, never a zero",
    async () => {
      const root = temps.dir("upstream-sweep-sealed-file-");
      writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 0.1.16\n");
      const sealed = join(root, "sealed.md");
      writeFileSync(sealed, "see octo-org/widgets#12\n");
      chmodSync(sealed, 0o000);
      let result: Run;
      try {
        result = await run(["repo", "--root", root], []);
      } finally {
        chmodSync(sealed, 0o644);
      }
      expect(result).toMatchObject({ status: 3, stdout: "" });
      expect(result.stderr).toStartWith(
        `broken: ${basename(root)}/sealed.md cannot be read\n  EACCES: permission denied, open`,
      );
      expect(result.stderr).toEndWith(
        `'${sealed}'\nnext: fix what the error names, then run again\n`,
      );
      expect(result.calls).toEqual([]);
    },
  );

  test("an upstreams.yml whose version is not a string is refused naming the value, not the key", async () => {
    const root = temps.dir("upstream-sweep-bad-value-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 341\n");
    const result = await run(["repo", "--root", root], []);
    expect(result.stderr).toBe(
      [
        'refused: upstreams.yml gives octo-org/console no "<version>" string',
        "  got octo-org/console: 341",
        'next: write one line per platform, as owner/repo: "<version>"',
        "",
      ].join("\n"),
    );
    expect(result.status).toBe(3);
    expect(result.calls).toEqual([]);
  });

  test("an upstreams.yml that is not a map of owner/repo to version is refused before any read", async () => {
    const root = temps.dir("upstream-sweep-bad-");
    writeFileSync(join(root, "upstreams.yml"), "console: 0.1.16\n");
    const result = await run(["repo", "--root", root], []);
    expect(result.stderr).toBe(
      [
        "refused: upstreams.yml names console, which is not owner/repo",
        '  got console: "0.1.16"',
        'next: write one line per platform, as owner/repo: "<version>"',
        "",
      ].join("\n"),
    );
    expect(result.status).toBe(3);
    expect(result.calls).toEqual([]);
  });
});

describe("what the repo command says it could not read", () => {
  test("a registry latest that is a pre-release is blind without --pre-release, and the latest with it", async () => {
    const root = temps.dir("upstream-sweep-registry-");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { "next-thing": "^1" } }),
    );
    writeFileSync(
      join(root, "bun.lock"),
      '{ "lockfileVersion": 1, "packages": { "next-thing": ["next-thing@1.0.0", "", {}, "sha512-x"] } }\n',
    );
    const stable = await run(["repo", "--root", root], []);
    expect(stable.status).toBe(0);
    expect(stable.stdout).toContain(
      "bun.lock: dependency npm:next-thing pinned 1.0.0, latest not compared, gap unknown\n",
    );
    expect(stable.stdout).toContain(
      "1 blind line\n  npm:next-thing: the latest, 2.0.0-beta.1, is a pre-release, compared only with --pre-release\n",
    );

    const pre = await run(["repo", "--root", root, "--pre-release"], []);
    expect(pre.status).toBe(0);
    expect(pre.stdout).toContain(
      "bun.lock: dependency npm:next-thing pinned 1.0.0, latest 2.0.0-beta.1, gap major\n",
    );
    expect(pre.stdout).toEndWith("\nok: 1 pin and 0 upstream items checked\n");
  });

  test("a PyPI latest that is a pre-release is blind without --pre-release, and a package declared twice is read once", async () => {
    const root = temps.dir("upstream-sweep-pypi-");
    writeFileSync(
      join(root, "pyproject.toml"),
      [
        "[project]",
        'name = "demo"',
        "dependencies = [",
        "  \"nightly-thing; python_version < '3.12'\",",
        "  \"nightly-thing>=1; python_version >= '3.12'\",",
        "]",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(root, "uv.lock"),
      'version = 1\n\n[[package]]\nname = "nightly-thing"\nversion = "1.0.0"\nsource = { registry = "https://pypi.org/simple" }\n',
    );
    const result = await run(["repo", "--root", root], []);
    expect(result.status).toBe(0);
    const text = result.stdout;
    expect(text).toContain(
      "uv.lock: dependency pypi:nightly-thing pinned 1.0.0, latest not compared, gap unknown",
    );
    expect(text.split("pypi:nightly-thing").length).toBe(3);
    expect(result.stdout).toContain(
      "1 blind line\n  pypi:nightly-thing: the latest, 2.0.0rc1, is a pre-release, compared only with --pre-release\n",
    );
  });

  test("a bun that cannot run leaves the npm latest not compared with the spawn's own words, never a crash", async () => {
    const root = temps.dir("upstream-sweep-no-bun-");
    writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { zod: "^4.0.0" } }));
    writeFileSync(
      join(root, "bun.lock"),
      '{ "lockfileVersion": 1, "packages": { "zod": ["zod@4.1.0", "", {}, "sha512-x"] } }\n',
    );
    const result = await run(["repo", "--root", root], [], { PATH: "/nonexistent" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "bun.lock: dependency npm:zod pinned 4.1.0, latest not compared, gap unknown\n",
    );
    // the spawn's own words name the executable it could not find
    expect(result.stdout).toMatch(
      /\n {2}npm:zod: bun info zod version failed, [^\n]*\bbun\b[^\n]*\n/,
    );
  });

  test("a failed bun info keeps every line of its words on the blind line", async () => {
    const root = temps.dir("upstream-sweep-bun-words-");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { "broken-thing": "^1" } }),
    );
    writeFileSync(
      join(root, "bun.lock"),
      '{ "lockfileVersion": 1, "packages": { "broken-thing": ["broken-thing@1.0.0", "", {}, "sha512-x"] } }\n',
    );
    const result = await run(["repo", "--root", root], []);
    expect(result.status).toBe(0);
    expect(result.stdout).toEndWith(
      [
        "ok: 1 pin and 0 upstream items checked, 1 blind line",
        "  npm:broken-thing: bun info broken-thing version failed,",
        "    error: the registry said no and gave a reason",
        "",
      ].join("\n"),
    );
  });

  test("an npm alias is compared as the package bun.lock resolved it to, from the repository", async () => {
    const root = temps.dir("upstream-sweep-alias-");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { legacy: "npm:zod@4.1.0" } }),
    );
    writeFileSync(
      join(root, "bun.lock"),
      '{ "lockfileVersion": 1, "packages": { "legacy": ["zod@4.1.0", "", {}, "sha512-x"] } }\n',
    );
    const log = join(temps.dir("upstream-sweep-cwd-"), "cwd.log");
    const result = await run(["repo", "--root", root], [], { BUN_INFO_CWD_LOG: log });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "bun.lock: dependency npm:zod pinned 4.1.0, latest 4.2.0, gap minor\n",
    );
    expect(result.stdout).not.toContain("legacy");
    // bun info ran in the repository, so its own registry settings would apply
    expect(readFileSync(log, "utf8").trim()).toBe(realpathSync(root));
  });

  test("one version from two uv sources keeps the registry pin and names the other as blind", async () => {
    const root = temps.dir("upstream-sweep-uv-sources-");
    writeFileSync(
      join(root, "pyproject.toml"),
      '[project]\nname = "demo"\ndependencies = ["requests"]\n',
    );
    writeFileSync(
      join(root, "uv.lock"),
      [
        "version = 1",
        "",
        "[[package]]",
        'name = "requests"',
        'version = "2.32.3"',
        'source = { editable = "../requests" }',
        "",
        "[[package]]",
        'name = "requests"',
        'version = "2.32.3"',
        'source = { registry = "https://pypi.org/simple" }',
        "",
      ].join("\n"),
    );
    const result = await run(["repo", "--root", root], []);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "uv.lock: dependency pypi:requests pinned 2.32.3, latest 2.33.0, gap minor\n",
    );
    expect(result.stdout).toContain(
      [
        "1 blind line",
        "  pyproject.toml: names requests, which uv.lock resolves from editable ../requests at 2.32.3,",
        "    not PyPI, so nothing compares",
        "",
      ].join("\n"),
    );
  });

  test("pre-release markers of two kinds are said not to order, never 'no digits'", async () => {
    const root = temps.dir("upstream-sweep-markers-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 1.0.0-alpha1\n");
    const plan: PlannedCall[] = [
      {
        args: [
          "release",
          "list",
          "--repo",
          "octo-org/console",
          "--exclude-drafts",
          "--limit",
          "30",
          "--json",
          RELEASE_FIELDS,
        ],
        stdout: JSON.stringify([
          {
            tagName: "1.0.0-beta1",
            publishedAt: "2026-12-20T00:00:00Z",
            isPrerelease: true,
            isDraft: false,
          },
        ]),
      },
    ];
    const result = await run(["repo", "--root", root, "--pre-release"], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "upstreams.yml: wrap octo-org/console pinned 1.0.0-alpha1, latest 1.0.0-beta1, gap unknown\n",
    );
    expect(result.stdout).toContain(
      [
        "  octo-org/console: the pre-release markers do not order the pin 1.0.0-alpha1 against the latest",
        "    1.0.0-beta1",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a flake branch that no longer descends from the locked commit is blind, never newer", async () => {
    const root = temps.dir("upstream-sweep-flake-");
    writeFileSync(
      join(root, "flake.lock"),
      JSON.stringify({
        nodes: {
          nixpkgs: {
            original: { type: "github", owner: "NixOS", repo: "nixpkgs", ref: "nixos-unstable" },
            locked: { rev: NIXPKGS_LOCKED },
          },
          root: { inputs: { nixpkgs: "nixpkgs" } },
        },
        root: "root",
        version: 7,
      }),
    );
    const head = "e".repeat(40);
    const headRead: PlannedCall = {
      args: ["api", "repos/NixOS/nixpkgs/commits/nixos-unstable"],
      stdout: JSON.stringify({
        sha: head,
        commit: { committer: { date: "2026-12-23T00:00:00Z" } },
      }),
    };
    const compareArgs = [
      "api",
      `repos/NixOS/nixpkgs/compare/${NIXPKGS_LOCKED}...${head}`,
      "--jq",
      ".status",
    ];
    const plan: PlannedCall[] = [headRead, { args: compareArgs, stdout: "behind\n" }];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "flake.lock: flake input NixOS/nixpkgs pinned abc123d, latest eeeeeee, gap unknown\n",
    );
    expect(result.stdout).toContain(
      [
        "  NixOS/nixpkgs: nixos-unstable at eeeeeee does not descend from the locked abc123d,",
        "    the compare reads behind",
      ].join("\n"),
    );
    expectConversation(result, plan);

    // a compare that could not be read establishes no ancestry, so the line claims none
    const unread: PlannedCall[] = [
      headRead,
      { args: compareArgs, status: 1, stderr: "gh: Internal Server Error (HTTP 500)\n" },
    ];
    const failed = await run(["repo", "--root", root], unread);
    expect(failed.status).toBe(0);
    expect(failed.stdout).toContain(
      [
        "  NixOS/nixpkgs: nixos-unstable at eeeeeee could not be compared with the locked abc123d,",
        "    gh: Internal Server Error (HTTP 500)",
        "",
      ].join("\n"),
    );
    expectConversation(failed, unread);
  });

  test("a release list that fails leaves the pin not compared, with gh's words on the blind line", async () => {
    const root = temps.dir("upstream-sweep-list-failed-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 0.1.16\n");
    const stable: PlannedCall = {
      ...releases("octo-org/console", []),
      status: 1,
      stdout: "",
      stderr: "gh: API rate limit exceeded (HTTP 403)\n",
    };
    const result = await run(["repo", "--root", root], [stable]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "upstreams.yml: wrap octo-org/console pinned 0.1.16, latest not compared, gap unknown\n",
    );
    expect(result.stdout).toEndWith(
      [
        "ok: 1 pin and 0 upstream items checked, 1 blind line",
        "  octo-org/console: gh release list --repo octo-org/console --exclude-pre-releases failed,",
        "    gh: API rate limit exceeded (HTTP 403)",
        "",
      ].join("\n"),
    );
    expectConversation(result, [stable]);

    // an empty stable list reads the whole list next, whose failure is said with its own words
    const whole: PlannedCall[] = [
      releases("octo-org/console", []),
      {
        ...allReleases("octo-org/console", []),
        status: 1,
        stdout: "",
        stderr: "gh: Internal Server Error (HTTP 500)\n",
      },
    ];
    const second = await run(["repo", "--root", root], whole);
    expect(second.status).toBe(0);
    expect(second.stdout).toEndWith(
      [
        "ok: 1 pin and 0 upstream items checked, 1 blind line",
        "  octo-org/console: gh release list --repo octo-org/console failed,",
        "    gh: Internal Server Error (HTTP 500)",
        "",
      ].join("\n"),
    );
    expectConversation(second, whole);
  });

  test("a failed tags read is named as a failure, and a pin with no digits is a blind line", async () => {
    const root = temps.dir("upstream-sweep-tags-");
    writeFileSync(
      join(root, "pyproject.toml"),
      '[project]\nname = "demo"\nrequires-python = ">=3.12"\n',
    );
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: stable\n");
    const plan: PlannedCall[] = [
      releases("octo-org/console", [{ tag: "v0.1.17", at: "2026-12-20T00:00:00Z" }]),
      releases("python/cpython", []),
      allReleases("python/cpython", []),
      {
        args: ["api", "repos/python/cpython/tags?per_page=30"],
        status: 1,
        stderr: "gh: API rate limit exceeded (HTTP 403)\n",
      },
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    const text = result.stdout;
    expect(text).toContain(
      "upstreams.yml: wrap octo-org/console pinned stable, latest v0.1.17, gap unknown",
    );
    expect(text).toContain(
      "pyproject.toml: engine python/cpython pinned >=3.12, latest not compared, gap unknown",
    );
    expect(result.stdout).toContain(
      "  octo-org/console: no digits to order the pin stable against the latest v0.1.17\n",
    );
    expect(result.stdout).toContain(
      [
        "  python/cpython: no stable release among the newest 30, and the tags were not readable,",
        "    gh: API rate limit exceeded (HTTP 403)",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a tag GitHub flags as a pre-release is skipped by the tag fallback, whatever its spelling", async () => {
    const root = temps.dir("upstream-sweep-flagged-");
    writeFileSync(
      join(root, "pyproject.toml"),
      '[project]\nname = "demo"\nrequires-python = ">=3.12"\n',
    );
    const plan: PlannedCall[] = [
      releases("python/cpython", []),
      allReleases("python/cpython", [{ tag: "v3.14.0", at: "2026-12-20T00:00:00Z", pre: true }]),
      {
        args: ["api", "repos/python/cpython/tags?per_page=30"],
        stdout: JSON.stringify([{ name: "v3.14.0" }, { name: "v3.13.1" }]),
      },
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "pyproject.toml: engine python/cpython pinned >=3.12, latest v3.13.1, gap minor\n  https://github.com/python/cpython/tags\n",
    );
    expectConversation(result, plan);
  });

  test("a repository with pre-releases and a digitless tag alone has no stable release, and the default run says so", async () => {
    const root = temps.dir("upstream-sweep-pre-only-");
    writeFileSync(
      join(root, "pyproject.toml"),
      '[project]\nname = "demo"\nrequires-python = ">=3.12"\n',
    );
    const plan: PlannedCall[] = [
      releases("python/cpython", []),
      allReleases("python/cpython", [{ tag: "v3.14.0b2", at: "2026-12-20T00:00:00Z", pre: true }]),
      {
        args: ["api", "repos/python/cpython/tags?per_page=30"],
        stdout: JSON.stringify([{ name: "v3.14.0b2" }, { name: "continuous" }]),
      },
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "pyproject.toml: engine python/cpython pinned >=3.12, latest not compared, gap unknown\n",
    );
    expect(result.stdout).toEndWith(
      [
        "ok: 1 pin and 0 upstream items checked, 1 blind line",
        "  python/cpython: no stable release among the newest 30,",
        "    and no versioned tag that is not a pre-release in the first 30",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("the latest release is the highest version, not the last published", async () => {
    const root = temps.dir("upstream-sweep-highest-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 3.0.0\n");
    const plan: PlannedCall[] = [
      releases("octo-org/console", [
        { tag: "v3.1.0", at: "2026-12-10T00:00:00Z" },
        { tag: "v2.8.1", at: "2026-12-20T00:00:00Z" },
      ]),
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "upstreams.yml: wrap octo-org/console pinned 3.0.0, latest v3.1.0, gap minor\n",
    );
    expectConversation(result, plan);
  });

  test("a release tag with no digits never beats a versioned one, however late it was published", async () => {
    const root = temps.dir("upstream-sweep-continuous-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 3.0.0\n");
    const plan: PlannedCall[] = [
      releases("octo-org/console", [
        { tag: "v3.1.0", at: "2026-12-10T00:00:00Z" },
        { tag: "continuous", at: "2026-12-20T00:00:00Z" },
      ]),
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "upstreams.yml: wrap octo-org/console pinned 3.0.0, latest v3.1.0, gap minor\n",
    );
    expectConversation(result, plan);
  });

  test("a uv.lock package from the mirror PYPI_URL names compares like one from PyPI", async () => {
    const root = temps.dir("upstream-sweep-mirror-");
    writeFileSync(
      join(root, "pyproject.toml"),
      '[project]\nname = "demo"\ndependencies = ["requests"]\n',
    );
    writeFileSync(
      join(root, "uv.lock"),
      `version = 1\n\n[[package]]\nname = "requests"\nversion = "2.32.3"\nsource = { registry = "http://127.0.0.1:${pypi.port}/simple" }\n`,
    );
    const result = await run(["repo", "--root", root], []);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "uv.lock: dependency pypi:requests pinned 2.32.3, latest 2.33.0, gap minor\n",
    );
    expect(result.stdout).toEndWith("\nok: 1 pin and 0 upstream items checked\n");
  });

  test("a version with a newline is shown on one line, while the document keeps it as read", async () => {
    const root = temps.dir("upstream-sweep-newline-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: |\n  0.1.16\n");
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ engines: { node: ">=20 <21 ||\n>=22" } }),
    );
    const plan: PlannedCall[] = [
      releases("octo-org/console", [{ tag: "v0.1.17", at: "2026-12-20T00:00:00Z" }]),
      releases("nodejs/node", [{ tag: "v22.0.0", at: "2026-12-20T00:00:00Z" }]),
    ];
    const result = await run(["repo", "--root", root, "--json"], plan);
    expect(result.status).toBe(0);
    expect(
      JSON.parse(result.stdout).pins.map((pin: { pin: { pinned: string } }) => pin.pin.pinned),
    ).toEqual(["0.1.16\n", ">=20 <21 ||\n>=22"]);
    const lines = await run(["repo", "--root", root], plan);
    expect(lines.stdout).toContain(
      "upstreams.yml: wrap octo-org/console pinned 0.1.16, latest v0.1.17, gap patch\n",
    );
    expect(lines.stdout).toContain(
      "package.json: engine nodejs/node pinned >=20 <21 || >=22, latest v22.0.0, gap major\n",
    );
    expectConversation(lines, plan);
  });

  test("a version with no digits and a newline is one line in the gap reason, as read in the document", async () => {
    const root = temps.dir("upstream-sweep-newline-gap-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: |\n  stable\n");
    const plan: PlannedCall[] = [
      releases("octo-org/console", [{ tag: "v0.1.17", at: "2026-12-20T00:00:00Z" }]),
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toEndWith(
      [
        "ok: 1 pin and 0 upstream items checked, 1 blind line",
        "  octo-org/console: no digits to order the pin stable against the latest v0.1.17",
        "",
      ].join("\n"),
    );
    const asJson = await run(["repo", "--root", root, "--json"], plan);
    expect(JSON.parse(asJson.stdout).pins[0].pin.pinned).toBe("stable\n");
  });

  test("a release whose tag spells a pre-release is one, whatever GitHub's flag", async () => {
    const root = temps.dir("upstream-sweep-spelled-");
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 4.0.0\n");
    const plan: PlannedCall[] = [
      releases("octo-org/console", [
        { tag: "v4.0.0", at: "2026-12-10T00:00:00Z" },
        { tag: "v4.0.1-beta2", at: "2026-12-20T00:00:00Z" },
      ]),
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "upstreams.yml: wrap octo-org/console pinned 4.0.0, latest v4.0.0, gap same\n",
    );
    expectConversation(result, plan);
  });

  test("a Python dependency from an index other than PyPI is a blind line, and an npm latest with any hyphen suffix is a pre-release", async () => {
    const root = temps.dir("upstream-sweep-index-");
    writeFileSync(
      join(root, "pyproject.toml"),
      '[project]\nname = "demo"\ndependencies = ["widgets"]\n',
    );
    writeFileSync(
      join(root, "uv.lock"),
      'version = 1\n\n[[package]]\nname = "widgets"\nversion = "1.0.0"\nsource = { registry = "https://example.com/simple" }\n',
    );
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { "edge-thing": "^1" } }),
    );
    writeFileSync(
      join(root, "bun.lock"),
      '{ "lockfileVersion": 1, "packages": { "edge-thing": ["edge-thing@1.0.0", "", {}, "sha512-x"] } }\n',
    );
    const result = await run(["repo", "--root", root], []);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      [
        "  pyproject.toml: names widgets, which uv.lock resolves from registry https://example.com/simple at",
        "    1.0.0, not PyPI, so nothing compares",
      ].join("\n"),
    );
    expect(result.stdout).toContain(
      "  npm:edge-thing: the latest, 2.0.0-next.1, is a pre-release, compared only with --pre-release\n",
    );
  });

  test("only the flake's own inputs are pins, a follows path restarts at the root, and a pinned revision is a blind line", async () => {
    const root = temps.dir("upstream-sweep-flake-inputs-");
    writeFileSync(
      join(root, "flake.lock"),
      JSON.stringify({
        nodes: {
          "flake-utils": {
            inputs: { systems: "systems" },
            locked: { rev: "1".repeat(40) },
            original: { type: "github", owner: "octo-org", repo: "flake-utils" },
          },
          systems: {
            locked: { rev: "2".repeat(40) },
            original: { type: "github", owner: "octo-org", repo: "systems" },
          },
          pinned: {
            locked: { rev: "3".repeat(40) },
            original: { type: "github", owner: "octo-org", repo: "pinned", rev: "3".repeat(40) },
          },
          tool: {
            inputs: { pkgs: ["tool", "deep"], deep: "deep_2" },
            locked: { rev: "4".repeat(40) },
            original: { type: "github", owner: "octo-org", repo: "tool" },
          },
          deep_2: {
            locked: { rev: "5".repeat(40) },
            original: { type: "github", owner: "octo-org", repo: "deep" },
          },
          orphan: {
            locked: { rev: "6".repeat(40) },
            original: { type: "github", owner: "octo-org", repo: "orphan" },
          },
          ring: {
            inputs: { back: ["ring", "back"] },
            locked: { rev: "7".repeat(40) },
            original: { type: "github", owner: "octo-org", repo: "ring" },
          },
          root: {
            inputs: {
              "flake-utils": "flake-utils",
              pinned: "pinned",
              also: ["flake-utils", "systems"],
              tool: "tool",
              alias: ["tool", "pkgs"],
              ring: "ring",
              cycle: ["ring", "back"],
            },
          },
        },
        root: "root",
        version: 7,
      }),
    );
    const plan: PlannedCall[] = [
      {
        args: ["api", "repos/octo-org/flake-utils/commits/HEAD"],
        stdout: JSON.stringify({
          sha: "1".repeat(40),
          commit: { committer: { date: "2026-12-23T00:00:00Z" } },
        }),
      },
      {
        args: ["api", "repos/octo-org/systems/commits/HEAD"],
        stdout: JSON.stringify({
          sha: "2".repeat(40),
          commit: { committer: { date: "2026-12-23T00:00:00Z" } },
        }),
      },
      {
        args: ["api", "repos/octo-org/tool/commits/HEAD"],
        stdout: JSON.stringify({
          sha: "4".repeat(40),
          commit: { committer: { date: "2026-12-23T00:00:00Z" } },
        }),
      },
      {
        args: ["api", "repos/octo-org/deep/commits/HEAD"],
        stdout: JSON.stringify({
          sha: "5".repeat(40),
          commit: { committer: { date: "2026-12-23T00:00:00Z" } },
        }),
      },
      {
        args: ["api", "repos/octo-org/ring/commits/HEAD"],
        stdout: JSON.stringify({
          sha: "7".repeat(40),
          commit: { committer: { date: "2026-12-23T00:00:00Z" } },
        }),
      },
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    const text = result.stdout;
    expect(text).toContain(
      "flake.lock: flake input octo-org/flake-utils pinned 1111111, latest 1111111, gap same",
    );
    expect(text).toContain(
      "flake.lock: flake input octo-org/systems pinned 2222222, latest 2222222, gap same",
    );
    // `alias` follows root.tool.pkgs, which follows root.tool.deep, a node that is otherwise transitive
    expect(text).toContain(
      "flake.lock: flake input octo-org/tool pinned 4444444, latest 4444444, gap same",
    );
    expect(text).toContain(
      "flake.lock: flake input octo-org/deep pinned 5555555, latest 5555555, gap same",
    );
    expect(text).not.toContain("octo-org/pinned pinned 3333333");
    expect(text).not.toContain("octo-org/orphan");
    // `cycle` follows root.ring.back, which follows itself: no node, said so, no crash
    expect(result.stdout).toContain(
      "  flake.lock: input cycle does not resolve to a node, so nothing compares",
    );
    expect(result.stdout).toContain(
      "  flake.lock: input pinned is pinned to a revision on purpose, so nothing compares",
    );
    expectConversation(result, plan);
  });

  test("a Dockerfile's stages, scratch, and a digest pin are not images to compare, and a linked Dockerfile is read", async () => {
    const root = temps.dir("upstream-sweep-stages-");
    mkdirSync(join(root, "containers"));
    writeFileSync(
      join(root, "containers", "Dockerfile"),
      [
        "FROM ghcr.io/octo-org/base:1.2.0 AS build",
        "FROM build AS test",
        "FROM node:20 AS node",
        "FROM node:22-alpine",
        "FROM scratch",
        "FROM ghcr.io/octo-org/runtime:2.0.0@sha256:0123456789abcdef",
        `FROM ghcr.io/octo-org/base:\${BASE_VERSION:-1.2.0}`,
        "",
      ].join("\n"),
    );
    symlinkSync(join(root, "containers", "Dockerfile"), join(root, "Dockerfile"));
    const plan: PlannedCall[] = [
      releases("octo-org/base", [{ tag: "1.3.0", at: "2026-12-15T00:00:00Z" }]),
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    const text = result.stdout;
    expect(text).toContain("Dockerfile: image octo-org/base pinned 1.2.0, latest 1.3.0, gap minor");
    const nodeLine = "  Dockerfile: no registry read for image node, so its tags are not compared";
    expect(result.stdout).toContain(
      [
        "ok: 1 pin and 0 upstream items checked, 4 blind lines",
        nodeLine,
        nodeLine,
        "  Dockerfile: ghcr.io/octo-org/runtime is pinned by digest, which no tag names, so nothing compares",
        `  Dockerfile: ghcr.io/octo-org/base:\${BASE_VERSION:-1.2.0} is filled in from a variable,`,
        "    so which tag runs is not known",
        "",
      ].join("\n"),
    );
    expect(text.match(/image octo-org\/base /g)).toHaveLength(1);
    symlinkSync(join(root, "Containerfile"), join(root, "Containerfile"));
    const looped = await run(["repo", "--root", root], plan);
    expect(looped.status).toBe(0);
    expect(result.stdout).not.toContain("image build");
    expect(result.stdout).not.toContain("scratch");
    expectConversation(result, plan);
  });

  test("a flake input of another kind is a blind line, never absent", async () => {
    const root = temps.dir("upstream-sweep-git-input-");
    writeFileSync(
      join(root, "flake.lock"),
      JSON.stringify({
        nodes: {
          widgets: {
            locked: { rev: "8".repeat(40) },
            original: { type: "git", url: "https://github.com/octo-org/widgets" },
          },
          root: { inputs: { widgets: "widgets" } },
        },
        root: "root",
        version: 7,
      }),
    );
    writeFileSync(join(root, "upstreams.yml"), "octo-org/console: 0.1.16\n");
    const plan: PlannedCall[] = [
      releases("octo-org/console", [{ tag: "v0.1.17", at: "2026-12-20T00:00:00Z" }]),
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "  flake.lock: input widgets is a git input, and only github inputs compare",
    );
    expectConversation(result, plan);
  });

  test("a long notes link stays whole on its own line under the pin", async () => {
    const root = temps.dir("upstream-sweep-notes-");
    const name = "@scope/very-long-package-name-for-the-table";
    writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { [name]: "^1" } }));
    writeFileSync(
      join(root, "bun.lock"),
      `{ "lockfileVersion": 1, "packages": { "${name}": ["${name}@1.0.0", "", {}, "sha512-x"] } }\n`,
    );
    const result = await run(["repo", "--root", root], []);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `bun.lock: dependency npm:${name} pinned 1.0.0, latest 1.1.0, gap minor\n  https://www.npmjs.com/package/${name}?activeTab=versions\n`,
    );
  });

  test("more items named than the scan checks are counted as checked, and the rest as not checked", async () => {
    const root = temps.dir("upstream-sweep-cap-");
    const numbers = Array.from({ length: 201 }, (_, i) => i + 1);
    writeFileSync(
      join(root, "notes.md"),
      `${numbers.map((n) => `see octo-org/widgets#${n}`).join("\n")}\n`,
    );
    const plan: PlannedCall[] = numbers.slice(0, 200).map((n) => ({
      args: ["api", `repos/octo-org/widgets/issues/${n}`],
      stdout: JSON.stringify({
        html_url: `https://github.com/octo-org/widgets/issues/${n}`,
        state: "open",
        closed_at: null,
        state_reason: null,
      }),
    }));
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("\ncomments: 200 upstream items checked, 1 file scanned\n");
    expect(result.stdout).toEndWith(
      [
        "ok: 0 pins and 200 upstream items checked, 1 blind line",
        "  1 upstream item named beyond the first 200 was not checked",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a repository with comments and no pin prints the whole reading, pins none", async () => {
    const root = temps.dir("upstream-sweep-comments-only-");
    writeFileSync(join(root, "notes.md"), "waiting on octo-org/widgets#12\n");
    const plan: PlannedCall[] = [
      {
        args: ["api", "repos/octo-org/widgets/issues/12"],
        stdout: JSON.stringify({
          html_url: "https://github.com/octo-org/widgets/issues/12",
          state: "open",
          closed_at: null,
          state_reason: null,
        }),
      },
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout.replaceAll(root, "<root>")).toBe(
      [
        "repository: <root>",
        "",
        "pins: none",
        "",
        "comments: 1 upstream item checked, 1 file scanned",
        "notes.md:1: octo-org/widgets#12 open",
        "",
        "ok: 0 pins and 1 upstream item checked",
        "",
      ].join("\n"),
    );
    expectConversation(result, plan);
  });

  test("a closed pull request a comment names says whether it merged, since that decides the workaround", async () => {
    const root = temps.dir("upstream-sweep-pr-comment-");
    writeFileSync(
      join(root, "notes.md"),
      "until https://github.com/octo-org/tools/pull/9 lands; see https://github.com/octo-org/tools/pull/10 too; https://github.com/octo-org/tools/pull/11 is open\n",
    );
    const plan: PlannedCall[] = [
      {
        args: ["api", "repos/octo-org/tools/issues/9"],
        stdout: JSON.stringify({
          html_url: "https://github.com/octo-org/tools/pull/9",
          state: "closed",
          closed_at: "2026-12-10T20:18:12Z",
          state_reason: null,
          pull_request: { merged_at: null },
        }),
      },
      {
        args: ["api", "repos/octo-org/tools/issues/10"],
        stdout: JSON.stringify({
          html_url: "https://github.com/octo-org/tools/pull/10",
          state: "closed",
          closed_at: "2026-12-11T09:00:00Z",
          state_reason: null,
          pull_request: { merged_at: "2026-12-11T09:00:00Z" },
        }),
      },
      {
        args: ["api", "repos/octo-org/tools/issues/11"],
        stdout: JSON.stringify({
          html_url: "https://github.com/octo-org/tools/pull/11",
          state: "open",
          closed_at: null,
          state_reason: null,
          pull_request: { merged_at: null },
        }),
      },
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    const text = result.stdout;
    expect(text).toContain("notes.md:1: octo-org/tools#9 closed 2026-12-10 20:18, not merged");
    expect(text).toContain("notes.md:1: octo-org/tools#10 closed 2026-12-11 09:00, merged");
    expect(text).toContain("notes.md:1: octo-org/tools#11 open");
    expectConversation(result, plan);

    // an open pull request carries no reason, in the document as in the lines
    const asJson = await run(["repo", "--root", root, "--json"], plan);
    const reasons = JSON.parse(asJson.stdout).comments.map(
      (comment: { number: number; stateReason: string | null }) => [
        comment.number,
        comment.stateReason,
      ],
    );
    expect(reasons).toEqual([
      [9, "not merged"],
      [10, "merged"],
      [11, null],
    ]);
  });

  test("an upstream item a comment names that cannot be read is an unreadable line and a blind line", async () => {
    const root = temps.dir("upstream-sweep-comment-");
    writeFileSync(join(root, "notes.md"), "waiting on octo-org/widgets#12\n");
    const plan: PlannedCall[] = [
      {
        args: ["api", "repos/octo-org/widgets/issues/12"],
        status: 1,
        stderr: "gh: Not Found (HTTP 404)\n",
      },
    ];
    const result = await run(["repo", "--root", root], plan);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("notes.md:1: octo-org/widgets#12 unreadable\n");
    expect(result.stdout).toContain(
      "  octo-org/widgets#12: named at notes.md:1, could not be read, gh: Not Found (HTTP 404)\n",
    );
    expectConversation(result, plan);
  });
});
