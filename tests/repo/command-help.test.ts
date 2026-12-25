// reaches: skills/*/scripts/**/*.mts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../scripts/lib.mts";

/**
 * A page points its reader at a command's `--help` instead of quoting it, so the help is the
 * contract, and nothing else would notice a command that stopped answering it: every command
 * (a skill script with a shebang) prints a `usage:` block on `--help`, to stdout, exit 0, with
 * nothing on stderr, and `-h` prints the same block. The block has one shape across the catalog:
 * every line under 100 columns, a `--help, -h` row, and `prints:` and `exits:` rows.
 */

/** Not scripts of this repository: dependencies. Dot directories (.git, .build, .claude) are outside a glob by default. */
const SKIPPED_DIRS = new Set(["node_modules"]);

/** A dependency install plus a bundle on the first run; the next runs take the built bundle. */
const BUILD_TIMEOUT_MS = 180_000;

/** Every command: a script under a skill's scripts/ that starts with a shebang. */
function commands(): string[] {
  return [...new Bun.Glob("skills/*/scripts/**/*.mts").scanSync({ cwd: ROOT, onlyFiles: true })]
    .filter((path) => !path.split("/").some((segment) => SKIPPED_DIRS.has(segment)))
    .filter((path) => readFileSync(join(ROOT, path), "utf8").startsWith("#!"))
    .sort();
}

function help(script: string, flag: "--help" | "-h") {
  const run = Bun.spawnSync(["bun", join(ROOT, script), flag], {
    cwd: ROOT,
    env: { ...process.env, NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

const COMMANDS = commands();

// The control for the generated cases below: a glob that matched nothing would pass vacuously.
test("the repository ships commands", () => {
  expect(COMMANDS.length).toBeGreaterThan(0);
});

describe("each command prints its usage block on --help and -h", () => {
  for (const script of COMMANDS) {
    test(
      script,
      () => {
        const long = help(script, "--help");
        expect({ code: long.code, stderr: long.stderr }, `bun ${script} --help`).toEqual({
          code: 0,
          stderr: "",
        });
        expect(
          long.stdout.startsWith("usage:"),
          `bun ${script} --help prints its usage block`,
        ).toBe(true);
        const lines = long.stdout.replace(/\n$/, "").split("\n");
        // Terminal columns, not code units, and no tab, whose width depends on the column it lands in.
        const wide = lines.filter((line) => Bun.stringWidth(line) > 99 || line.includes("\t"));
        expect(wide, `bun ${script} --help lines under 100 columns, no tab`).toEqual([]);
        expect(
          {
            helpRow: lines.some((line) => /^ {2}--help, -h(\s|$)/.test(line)),
            prints: lines.some((line) => line.startsWith("prints:")),
            exits: lines.some((line) => line.startsWith("exits:")),
          },
          `bun ${script} --help carries the --help, -h row and the prints: and exits: rows`,
        ).toEqual({ helpRow: true, prints: true, exits: true });
        const short = help(script, "-h");
        expect(
          { code: short.code, stdout: short.stdout, stderr: short.stderr },
          `bun ${script} -h`,
        ).toEqual({ code: 0, stdout: long.stdout, stderr: "" });
      },
      BUILD_TIMEOUT_MS,
    );
  }
});
