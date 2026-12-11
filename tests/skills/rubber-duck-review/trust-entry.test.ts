// The trust entry codex persists for the snapshot copy. codex-acp's session config trusts the directory a
// session runs from, a codex that persists that trust writes one [projects."<dir>"] table per review into
// config.toml, keyed by its git root, and a user's file fills with tables for directories that no longer exist.
// The launcher removes its own on exit: the tables whose keys are exactly the copy's root and the session's
// directory inside it, the rest of the file byte for byte, written by a rename beside the file.

import { describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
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
    removeTrustEntries([COPY, sub], { CODEX_HOME: home }, (line) => lines.push(line));
    expect({ text: readFileSync(config, "utf-8"), entries: readdirSync(home), lines }).toEqual({
      text: OWN,
      entries: ["config.toml"],
      lines: [
        `trust entry for ${COPY} removed from ${config}`,
        `trust entry for ${sub} removed from ${config}`,
      ],
    });
  });

  test("a config kept as a symlink stays one: the target holds the edit", () => {
    const { home, config } = codexHome(null);
    const dotfiles = temp.dir("trust-entry-dotfiles-");
    const target = join(dotfiles, "codex-config.toml");
    writeFileSync(target, `${OWN}${trustTable(COPY)}`);
    symlinkSync(target, config);
    removeTrustEntries([COPY], { CODEX_HOME: home }, () => {});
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
    removeTrustEntries([COPY], { CODEX_HOME: absent.home }, (line) => lines.push(line));
    removeTrustEntries([COPY], { CODEX_HOME: without.home }, (line) => lines.push(line));
    expect({
      created: existsSync(absent.config),
      entries: [readdirSync(absent.home), readdirSync(without.home)],
      sameFile: statSync(without.config).ino === inode,
      lines,
    }).toEqual({ created: false, entries: [[], ["config.toml"]], sameFile: true, lines: [] });
  });

  test("a file the launcher cannot edit safely is left as it was and reported, never thrown: the table as a dotted key, a config with the table twice, a byte that is not UTF-8, a temp file already at the name it would take", () => {
    // Ahead of every table header, so the dotted key is the top-level projects table, not a key of the last one.
    const dotted = `projects.${JSON.stringify(COPY)}.trust_level = "trusted"\n\n${OWN}`;
    const twice = `${OWN}${trustTable(COPY)}${trustTable(COPY)}`;
    // A lone Latin-1 byte in a comment: a lenient decode would rewrite it as U+FFFD.
    const latin = Buffer.concat([
      Buffer.from(`${OWN}# caf`),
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
      removeTrustEntries([COPY], { CODEX_HOME: home }, (line) => lines.push(line));
    }
    expect({
      unchanged: homes.map((home, i) =>
        readFileSync(home.config).equals(Buffer.from(texts[i] as string)),
      ),
      stranger: readFileSync(stranger, "utf-8"),
      entries: homes.slice(0, 3).map((home) => readdirSync(home.home)),
      lines: lines.map((line) => line.split(":")[0]),
    }).toEqual({
      unchanged: [true, true, true, true],
      stranger: "not ours\n",
      entries: [["config.toml"], ["config.toml"], ["config.toml"]],
      lines: Array(4).fill(`trust entry for ${COPY} left in place`),
    });
  });
});
