// The trust entry codex persists for the snapshot copy. codex-acp's session config trusts the directory a
// session runs from, a codex that persists that trust writes one [projects."<dir>"] table per review into
// config.toml, keyed by its git root, and a user's file fills with tables for directories that no longer exist.
// The launcher removes its own on exit: the tables whose keys are exactly the copy's root and the session's
// directory inside it, the rest of the file byte for byte, written by a rename beside the file under a lock
// beside it, since reviews run in parallel and settle together.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  removeTrustEntries,
  withoutProjectTable,
} from "../../../skills/rubber-duck-review/scripts/trust-entry.mts";
import { tempDirs } from "../../helpers/temp-dirs";

const temp = tempDirs();

const COPY = "/tmp/rubber-duck-abc123/repo";

/** One trust table as toml_edit appends it: a blank line, the header, the key. */
function trustTable(key: string): string {
  return `\n[projects.${JSON.stringify(key)}]\ntrust_level = "trusted"\n`;
}

/** A config before any review: the user's own keys, a table whose comment mentions a header, their own trusted project. */
const OWN = [
  'model = "gpt-5"',
  "",
  "[tui]",
  'notifications = true # a [projects."/tmp/rubber-duck-abc123/repo"] in a comment is text',
  "",
  '[projects."/home/user/project"]',
  'trust_level = "trusted"',
  "",
].join("\n");

/** A key that merely starts with the copy's path. */
const LOOKALIKE = trustTable(`${COPY}/sub`);

/** The module under test, by the path the worker process imports it from. */
const MODULE = join(import.meta.dir, "../../../skills/rubber-duck-review/scripts/trust-entry.mts");

/** One cleanup in a process of its own, as each settling launcher is; with a gate it starts once the other worker has arrived, so the two cleanups begin at the same instant. */
const WORKER = `import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTrustEntries } from ${JSON.stringify(MODULE)};
const [home, key, gate, me, other] = process.argv.slice(2);
if (gate !== undefined) {
  writeFileSync(join(gate, me), "");
  while (!existsSync(join(gate, other))) Bun.sleepSync(1);
}
removeTrustEntries([key], home, (line) => process.stdout.write(line + "\\n"));
`;

/** A table whose edit takes a measurable while (tens of milliseconds here, a measurement, not a guarantee), so two cleanups begun together contend for the file lock. */
const FILLER = ["[filler]", ...Array.from({ length: 5000 }, (_, i) => `k${i} = ${i}`), ""].join(
  "\n",
);

describe("withoutProjectTable", () => {
  test("the copy's table alone goes, wherever it sits; the other project, a key that merely starts with the copy's path, a comment, a blank line, and an explicit [projects] header stay byte for byte; a second pass finds nothing", () => {
    const EOF_NOTE = "# keep this end-of-file note\n";
    const NEXT = '\n# about the history\n[history]\npersistence = "none"\n';
    const BY_HAND = `\n[ "projects" . '${COPY}' ] # trusted by hand\ntrust_level = "trusted"\n`;
    const cases: [string, string, string][] = [
      ["between tables", `${OWN}${trustTable(COPY)}${LOOKALIKE}`, `${OWN}${LOOKALIKE}`],
      ["last table", `${OWN}${LOOKALIKE}${trustTable(COPY)}`, `${OWN}${LOOKALIKE}`],
      ["first table", `${trustTable(COPY).slice(1)}${LOOKALIKE}`, LOOKALIKE],
      ["only table", trustTable(COPY).slice(1), ""],
      ["end-of-file comment", `${OWN}${trustTable(COPY)}${EOF_NOTE}`, `${OWN}${EOF_NOTE}`],
      ["comment before the next header", `${OWN}${trustTable(COPY)}${NEXT}`, `${OWN}${NEXT}`],
      ["explicit [projects] header", `[projects]\n${trustTable(COPY)}`, "[projects]\n"],
      ["header spelled by hand", `${OWN}${BY_HAND}${LOOKALIKE}`, `${OWN}${LOOKALIKE}`],
      [
        "whitespace-only line before the header is content and stays",
        `${OWN} \t\r\n${trustTable(COPY).slice(1)}`,
        `${OWN} \t\r\n`,
      ],
    ];
    for (const [id, text, expected] of cases) {
      const edited = withoutProjectTable(text, COPY);
      expect(edited, id).toBe(expected);
      expect(withoutProjectTable(edited as string, COPY), id).toBeNull();
    }
  });

  test("a header-shaped line inside a multi-line string is text: the real table goes and the string stays", () => {
    const quoted = `[notes]\ntext = """\n[projects.${JSON.stringify(COPY)}]\ntrust_level = "trusted"\n"""\n`;
    expect(withoutProjectTable(`${quoted}${trustTable(COPY)}`, COPY)).toBe(quoted);
  });

  test("a CRLF config is edited and keeps CRLF everywhere: the table whose header carries a comment goes, and so does an LF table appended to a CRLF file", () => {
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");
    const commented = crlf(
      `\n[projects.${JSON.stringify(COPY)}] # trusted\ntrust_level = "trusted"\n`,
    );
    const cases: [string, string][] = [
      ["CRLF throughout", `${crlf(OWN)}${commented}${crlf(LOOKALIKE)}`],
      ["LF table in a CRLF file", `${crlf(OWN)}${trustTable(COPY)}${crlf(LOOKALIKE)}`],
    ];
    for (const [id, text] of cases) {
      expect(withoutProjectTable(text, COPY), id).toBe(`${crlf(OWN)}${crlf(LOOKALIKE)}`);
    }
  });

  test("a BOM stays when the first table goes: the bytes after it are the rest of the file", () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const first = trustTable(COPY).slice(1);
    const edited = withoutProjectTable(`\uFEFF${first}${LOOKALIKE}`, COPY) as string;
    expect({
      withRest: Buffer.from(edited),
      alone: Buffer.from(withoutProjectTable(`\uFEFF${first}`, COPY) as string),
    }).toEqual({ withRest: Buffer.concat([bom, Buffer.from(LOOKALIKE)]), alone: bom });
  });
});

describe("removeTrustEntries", () => {
  /** A codex home holding `text` as its config, with the mode a file that may carry credentials has. */
  function codexHome(text: string | null): { home: string; config: string } {
    const home = temp.dir("trust-entry-home-");
    const config = join(home, "config.toml");
    if (text !== null) writeFileSync(config, text, { mode: 0o600 });
    return { home, config };
  }

  test("the copy's root and the session's subdirectory both go, a line each; the rest stays and nothing is left beside the file", () => {
    const sub = `${COPY}/sub`;
    const { home, config } = codexHome(`${OWN}${trustTable(COPY)}${trustTable(sub)}`);
    const lines: string[] = [];
    removeTrustEntries([COPY, sub], home, (line) => lines.push(line));
    expect({ text: readFileSync(config, "utf-8"), entries: readdirSync(home), lines }).toEqual({
      text: OWN,
      entries: ["config.toml"],
      lines: [
        `warning: the trust entry codex persisted for ${COPY} was removed from ${config}`,
        `warning: the trust entry codex persisted for ${sub} was removed from ${config}`,
      ],
    });
  });

  test("a config kept as a symlink stays one: the target holds the edit", () => {
    const { home, config } = codexHome(null);
    const dotfiles = temp.dir("trust-entry-dotfiles-");
    const target = join(dotfiles, "codex-config.toml");
    writeFileSync(target, `${OWN}${trustTable(COPY)}`);
    symlinkSync(target, config);
    removeTrustEntries([COPY], home, () => {});
    expect({
      link: lstatSync(config).isSymbolicLink(),
      text: readFileSync(target, "utf-8"),
    }).toEqual({ link: true, text: OWN });
  });

  test("an absent file or an absent table is nothing to do: no write, no line", () => {
    const absent = codexHome(null);
    const without = codexHome(`${OWN}${LOOKALIKE}`);
    const inode = statSync(without.config).ino;
    const lines: string[] = [];
    removeTrustEntries([COPY], absent.home, (line) => lines.push(line));
    removeTrustEntries([COPY], without.home, (line) => lines.push(line));
    expect({
      created: existsSync(absent.config),
      entries: [readdirSync(absent.home), readdirSync(without.home)],
      sameFile: statSync(without.config).ino === inode,
      lines,
    }).toEqual({ created: false, entries: [[], ["config.toml"]], sameFile: true, lines: [] });
  });

  test("two roots left in place are reported as trust entries, one warning for both", () => {
    const sub = `${COPY}/sub`;
    const home = codexHome(null);
    writeFileSync(
      home.config,
      `projects.${JSON.stringify(COPY)}.trust_level = "trusted"\nprojects.${JSON.stringify(sub)}.trust_level = "trusted"\n\n${OWN}`,
      { mode: 0o600 },
    );
    const lines: string[] = [];
    removeTrustEntries([COPY, sub], home.home, (line) => lines.push(line));
    expect(lines).toEqual([
      `warning: the trust entries were left in place for ${COPY} and ${sub}`,
      `  the table for ${COPY} is not a plain [projects."<dir>"] table`,
    ]);
  });

  test("a file the launcher cannot edit safely is left as it was and reported, never thrown: the table as a dotted key, a config with the table twice, a byte that is not UTF-8, a temp file already at the name it would take", () => {
    // Ahead of every table header, so the dotted key is the top-level projects table, not a key of the last one.
    const dotted = `projects.${JSON.stringify(COPY)}.trust_level = "trusted"\n\n${OWN}`;
    const twice = `${OWN}${trustTable(COPY)}${trustTable(COPY)}`;
    // A lone Latin-1 byte in a comment: a lenient decode would rewrite it as U+FFFD.
    const latin = Buffer.concat([
      Buffer.from(`${OWN}# attach`),
      Buffer.from([0xe9]),
      Buffer.from(`\n${trustTable(COPY)}`),
    ]);
    const taken = `${OWN}${trustTable(COPY)}`;
    const texts: (string | Buffer)[] = [dotted, twice, latin, taken];
    const homes = texts.map((text) => {
      const home = codexHome(null);
      writeFileSync(home.config, text, { mode: 0o600 });
      return home;
    });
    const stranger = `${homes[3]?.config}.${process.pid}.rubber-duck`;
    writeFileSync(stranger, "not ours\n");
    const lines: string[] = [];
    for (const { home } of homes) {
      removeTrustEntries([COPY], home, (line) => lines.push(line));
    }
    expect({
      unchanged: homes.map((home, i) =>
        readFileSync(home.config).equals(Buffer.from(texts[i] as string)),
      ),
      stranger: readFileSync(stranger, "utf-8"),
      entries: homes.slice(0, 3).map((home) => readdirSync(home.home)),
      lines: lines.filter((line) => !line.startsWith("  ")),
      details: lines.filter((line) => line.startsWith("  ")).length,
    }).toEqual({
      unchanged: [true, true, true, true],
      stranger: "not ours\n",
      entries: [["config.toml"], ["config.toml"], ["config.toml"]],
      lines: Array(4).fill(`warning: the trust entry was left in place for ${COPY}`),
      details: 4,
    });
  });

  /** The worker script on disk, written once; the gate and marker names are the caller's. */
  function workerScript(): string {
    const script = join(temp.dir("trust-entry-worker-"), "worker.ts");
    writeFileSync(script, WORKER);
    return script;
  }

  test("a config that is not a regular file is left alone and reported: a FIFO never blocks the settling run, a directory is refused the same way", () => {
    const script = workerScript();
    const fifo = codexHome(null);
    const dir = codexHome(null);
    expect(spawnSync("mkfifo", [fifo.config]).status).toBe(0);
    mkdirSync(dir.config);
    const runs = [fifo, dir].map(({ home }) =>
      spawnSync(process.execPath, [script, home, COPY], { encoding: "utf-8", timeout: 3000 }),
    );
    expect({
      runs: runs.map((run) => ({
        signal: run.signal,
        status: run.status,
        lines: run.stdout.split("\n").filter(Boolean),
      })),
      kinds: [statSync(fifo.config).isFIFO(), statSync(dir.config).isDirectory()],
      entries: [readdirSync(fifo.home), readdirSync(dir.home)],
    }).toEqual({
      runs: [fifo, dir].map(({ config }) => ({
        signal: null,
        status: 0,
        lines: [
          `warning: the trust entry was left in place for ${COPY}`,
          `  not a regular file: ${config}`,
        ],
      })),
      kinds: [true, true],
      entries: [["config.toml"], ["config.toml"]],
    });
  });

  test("two cleanups settling at once, no lock or a dead run's stale lock beside the config, each take out its own table: the second reads the first's edit, not its stale copy; both tables go, the rest stays, nothing left beside the file", async () => {
    const script = workerScript();
    const sub = `${COPY}/sub`;
    const minuteAgo = new Date(Date.now() - 60_000);
    const staleLock = (config: string) => {
      const lock = `${realpathSync(config)}.rubber-duck-lock`;
      writeFileSync(lock, "");
      utimesSync(lock, minuteAgo, minuteAgo);
    };
    const cases: [string, ((config: string) => void) | null][] = [
      ["no lock", null],
      ["a stale lock beside the config", staleLock],
    ];
    for (const [id, beside] of cases) {
      for (let round = 0; round < 6; round += 1) {
        const { home, config } = codexHome(`${OWN}${FILLER}${trustTable(COPY)}${trustTable(sub)}`);
        beside?.(config);
        const gate = temp.dir("trust-entry-gate-");
        const callers: [string, string, string][] = [
          [COPY, "a", "b"],
          [sub, "b", "a"],
        ];
        const workers = callers.map(([key, me, other]) =>
          Bun.spawn([process.execPath, script, home, key, gate, me, other], {
            stdout: "pipe",
            stderr: "pipe",
          }),
        );
        const exits = await Promise.all(workers.map((worker) => worker.exited));
        const outputs = await Promise.all(
          workers.map((worker) => new Response(worker.stdout).text()),
        );
        expect(
          { exits, outputs, text: readFileSync(config, "utf-8"), entries: readdirSync(home) },
          `${id}, round ${round}`,
        ).toEqual({
          exits: [0, 0],
          outputs: [
            `warning: the trust entry codex persisted for ${COPY} was removed from ${config}\n`,
            `warning: the trust entry codex persisted for ${sub} was removed from ${config}\n`,
          ],
          text: `${OWN}${FILLER}`,
          entries: ["config.toml"],
        });
      }
    }
  }, 60000);

  test("the lock beside the config: a sibling's fresh lock is waited on and the file read after its edit, a stale one is taken over, and one nobody releases is taken over once it is stale, before the waiter gives up", async () => {
    const script = workerScript();
    const sub = `${COPY}/sub`;
    const lockOf = (config: string) => `${realpathSync(config)}.rubber-duck-lock`;

    // A sibling holding the lock has read the file. The waiter is let through its gate once it stands there, so a
    // read ahead of the lock would land now, before the sibling's edit; the edit lands and the lock goes after.
    const held = codexHome(`${OWN}${trustTable(COPY)}${trustTable(sub)}`);
    const siblingsCopy = readFileSync(held.config, "utf-8");
    writeFileSync(lockOf(held.config), "");
    const gate = temp.dir("trust-entry-gate-");
    const waiter = Bun.spawn([process.execPath, script, held.home, sub, gate, "waiter", "go"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    while (!existsSync(join(gate, "waiter"))) await Bun.sleep(5);
    writeFileSync(join(gate, "go"), "");
    await Bun.sleep(100);
    writeFileSync(held.config, siblingsCopy.replace(trustTable(COPY), ""));
    rmSync(lockOf(held.config));
    const waited = { exit: await waiter.exited, text: readFileSync(held.config, "utf-8") };

    const stale = codexHome(`${OWN}${trustTable(COPY)}`);
    writeFileSync(lockOf(stale.config), "");
    const minuteAgo = new Date(Date.now() - 60_000);
    utimesSync(lockOf(stale.config), minuteAgo, minuteAgo);
    const staleLines: string[] = [];
    removeTrustEntries([COPY], stale.home, (line) => staleLines.push(line));

    // A fresh lock nobody releases: what a holder's release during a takeover's rename gap leaves behind.
    const orphan = codexHome(`${OWN}${trustTable(COPY)}`);
    writeFileSync(lockOf(orphan.config), "");
    const orphanLines: string[] = [];
    const started = Date.now();
    removeTrustEntries([COPY], orphan.home, (line) => orphanLines.push(line));
    const waitedMs = Date.now() - started;

    expect({
      waited,
      stale: {
        text: readFileSync(stale.config, "utf-8"),
        entries: readdirSync(stale.home),
        lines: staleLines,
      },
      orphan: {
        text: readFileSync(orphan.config, "utf-8"),
        entries: readdirSync(orphan.home),
        lines: orphanLines,
        outlasted: waitedMs > 10000 && waitedMs < 25000,
      },
    }).toEqual({
      waited: { exit: 0, text: OWN },
      stale: {
        text: OWN,
        entries: ["config.toml"],
        lines: [
          `warning: the trust entry codex persisted for ${COPY} was removed from ${stale.config}`,
        ],
      },
      orphan: {
        text: OWN,
        entries: ["config.toml"],
        lines: [
          `warning: the trust entry codex persisted for ${COPY} was removed from ${orphan.config}`,
        ],
        outlasted: true,
      },
    });
  }, 40000);
});
