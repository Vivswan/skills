// reaches: skills/**/*.yml skills/natural-writing/references/words-to-avoid.md
// One owner per token: no word or phrase is listed by two rules, so a word-level hit is reported
// once (the assertion below covers the existence rules; PlainWords is a substitution rule). A phrase
// rule can still overlap a word rule (`pivotal role` in Significance, `pivotal` in AIVocabulary), and
// then both report, which is right: two different tells.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ROOT, walkFiles } from "../../scripts/lib.mts";

/** Vale reads every *.yml under the folder a consumer names as its style, so every one of them must be a rule. */
const STYLE_ROOT = "skills";

/** The rules derived from the upstream /unslop skill's text, which this repository does not hold, so the token-in-source test cannot read it for them. */
const UPSTREAM_DERIVED = new Set([
  "skills.natural-writing.vale.AIVocabulary",
  "skills.natural-writing.vale.PlainWords",
]);

type Rule = {
  extends: string;
  message: string;
  level: string;
  tokens?: string[];
  swap?: Record<string, string>;
};

function ruleFiles(): string[] {
  return readdirSync(join(ROOT, STYLE_ROOT), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const dir = join(ROOT, STYLE_ROOT, entry.name, "vale");
      return statSync(dir, { throwIfNoEntry: false })?.isDirectory()
        ? readdirSync(dir)
            .filter((file) => file.endsWith(".yml"))
            .map((file) => join(dir, file))
        : [];
    })
    .sort();
}

/** The id Vale gives a rule: the path from the styles root with slashes as dots and no extension. */
const ruleId = (file: string) =>
  relative(ROOT, file)
    .replace(/\.yml$/, "")
    .replaceAll("/", ".");

function rules(): { id: string; skill: string; rule: Rule }[] {
  return ruleFiles().map((file) => ({
    id: ruleId(file),
    skill: relative(ROOT, file).split("/")[1] ?? "",
    rule: Bun.YAML.parse(readFileSync(file, "utf8")) as Rule,
  }));
}

const lower = (text: string) => text.toLowerCase();

/** True when the skill text lists `entry` as a whole word or phrase, so `bust` does not ride on `robust`. */
function listsEntry(source: string, entry: string): boolean {
  const escaped = lower(entry).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`).test(source);
}

/** The trailing-participle rule is one alternation; its members are the words the skill lists. */
function participles(tokens: string[]): string[] {
  return tokens.flatMap((token) => {
    const group = /\(([^)]*)\)/.exec(token)?.[1] ?? "";
    return group.split("|").map((word) => `, ${word}`);
  });
}

/** The entries a rule takes from the skill text: the participle alternation's members, else its tokens or its swap keys. */
function sourceEntries(id: string, rule: Rule): string[] {
  if (id.endsWith(".TrailingParticiple")) return participles(rule.tokens ?? []);

  return rule.tokens ?? Object.keys(rule.swap ?? {});
}

describe("vale styles", () => {
  // Vale parses every .yml under a style folder as a rule; a stray one (a registry, a config) breaks every consumer.
  test("the only .yml files under skills/ are Vale rules in a vale/ folder", () => {
    const stray = walkFiles(join(ROOT, STYLE_ROOT))
      .filter((file) => file.endsWith(".yml"))
      .map((file) => relative(ROOT, file))
      .filter((file) => !/^skills\/[^/]+\/vale\/[^/]+\.yml$/.test(file));
    expect(stray).toEqual([]);
  });

  // Two rules naming one word report every hit twice; nothing in Vale forbids it.
  test("one owner per word across the existence rules", () => {
    const owners = new Map<string, string[]>();
    for (const { id, rule } of rules()) {
      if (rule.extends !== "existence") continue;
      for (const token of rule.tokens ?? []) {
        const key = lower(token);
        owners.set(key, [...(owners.get(key) ?? []), id]);
      }
    }
    const shared = [...owners].filter(([, where]) => where.length > 1);
    expect(shared).toEqual([]);
  });

  // The rules are derived from skill text; a word the skill drops must leave the rule too.
  test("every natural-writing token appears in the skill text it comes from", () => {
    const sources: Record<string, string> = {
      "natural-writing": lower(
        readFileSync(
          join(ROOT, "skills", "natural-writing", "references", "words-to-avoid.md"),
          "utf8",
        ),
      ),
    };
    const missing: string[] = [];
    for (const { id, skill, rule } of rules()) {
      const source = sources[skill];
      if (source === undefined || UPSTREAM_DERIVED.has(id)) continue;

      for (const entry of sourceEntries(id, rule)) {
        if (!listsEntry(source, entry)) missing.push(`${id}: ${entry}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
