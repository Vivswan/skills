import { describe, expect, test } from "bun:test";
import {
  closing,
  listed,
  oneLine,
  plural,
  shellWord,
  wrapped,
} from "../../../skills/upstream-sweep/scripts/sweep/text.mts";

// What would drift silently: the wrap boundary every pinned block rests on, which breaks after a
// comma in a line's second half, else at the last space, and never a token; and the words the
// closing block and the counts are built from.

/** A line of `n` columns from the words of a sentence, the indent counted. */
function filler(n: number): string {
  return Array.from({ length: n }, (_, i) => (i % 5 === 4 ? " " : "x"))
    .join("")
    .trim()
    .slice(0, n);
}

describe("the wrap boundary", () => {
  test("a line of 99 columns stays whole, and one of 100 breaks at its last space", () => {
    const whole = filler(97);
    expect(wrapped(whole, "  ")).toEqual([`  ${whole}`]);
    const over = `${filler(93)} abcd`;
    expect(`  ${over}`.length).toBe(100);
    expect(wrapped(over, "  ")).toEqual([`  ${filler(93)}`, "    abcd"]);
  });

  test("a comma in the second half ends the line, a comma in the first half does not", () => {
    const late = `${filler(60)}, ${filler(50)}`;
    expect(wrapped(late, "  ")).toEqual([`  ${filler(60)},`, `    ${filler(50)}`]);
    const early = `${filler(20)}, ${filler(90)}`;
    const [first, second] = wrapped(early, "  ");
    expect(first?.length).toBeLessThan(100);
    expect(first?.endsWith(",")).toBe(false);
    expect(second?.startsWith("    ")).toBe(true);
  });

  test("a token longer than the width takes its own line, and the list after it still wraps", () => {
    const token = "x".repeat(120);
    expect(wrapped(token, "  ")).toEqual([`  ${token}`]);
    const names = Array.from({ length: 15 }, (_, i) => `feature-${i}`).join(", ");
    const lines = wrapped(`at 0 ahead: ${token}, ${names}`, "  ");
    expect(lines[0]).toBe("  at 0 ahead:");
    expect(lines[1]).toBe(`    ${token},`);
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.slice(2).every((line) => line.length < 100)).toBe(true);
  });

  test("a wide character counts two columns, so a list of short wide names still wraps", () => {
    const names = Array.from(
      { length: 6 },
      (_, i) => `\u4fee\u590d\u767b\u5f55\u95ee\u9898-${i}`,
    ).join(", ");
    const lines = wrapped(`at 0 ahead: ${names}`, "  ");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => Bun.stringWidth(line) < 100)).toBe(true);
    expect(lines.join(" ").replace(/\s+/g, " ").trim()).toBe(`at 0 ahead: ${names}`);
  });

  test("a third line keeps the continuation indent", () => {
    const three = [filler(90), filler(90), filler(30)].join(" ");
    const lines = wrapped(three, "  ");
    expect(lines).toHaveLength(3);
    expect(
      lines.slice(1).every((line) => line.startsWith("    ") && !line.startsWith("     ")),
    ).toBe(true);
  });
});

describe("the words of a block", () => {
  // a trace path on a half command is pasted into a shell, so a space or a quote must survive the paste
  test.each<[string, string]>([
    ["/repo/dotfiles", "/repo/dotfiles"],
    ["/repo/my dotfiles", "'/repo/my dotfiles'"],
    ["/repo/it's", "'/repo/it'\\''s'"],
  ])("%s as a shell word is %s", (value, expected) => {
    expect(shellWord(value)).toBe(expected);
  });

  test.each<[number, string, string | undefined, string]>([
    [1, "item", undefined, "1 item"],
    [2, "item", undefined, "2 items"],
    [1, "branch", "branches", "1 branch"],
    [3, "branch", "branches", "3 branches"],
  ])("%d %s reads %s", (count, noun, nouns, expected) => {
    expect(nouns === undefined ? plural(count, noun) : plural(count, noun, nouns)).toBe(expected);
  });

  test.each<[string[], string]>([
    [[], ""],
    [["a"], "a"],
    [["a", "b"], "a and b"],
    [["a", "b", "c"], "a, b, and c"],
  ])("%j lists as %s", (items, expected) => {
    expect(listed(items)).toBe(expected);
  });

  test.each<[string, string]>([
    ["gh: first\nsecond", "gh: first second"],
    ["gh: first\r\nsecond\r\n", "gh: first second"],
    ["  spaced  \n\n\n  lines  ", "spaced lines"],
    ["", ""],
  ])("%j on one line is %j", (text, expected) => {
    expect(oneLine(text)).toBe(expected);
  });

  test("the closing block is the verdict and fact, each reason indented and wrapped, next last with its own lines under it", () => {
    const long = `${filler(60)}, ${filler(50)}`;
    expect(
      closing({ verdict: "refused", fact: "a fact", detail: ["one reason", long], next: "a step" }),
    ).toBe(
      [
        "refused: a fact",
        "  one reason",
        `  ${filler(60)},`,
        `    ${filler(50)}`,
        "next: a step",
      ].join("\n"),
    );
    expect(closing({ verdict: "ok", fact: "done" })).toBe("ok: done");
    expect(closing({ verdict: "ok", fact: "done", next: "a step\nits command\nits other" })).toBe(
      "ok: done\nnext: a step\n  its command\n  its other",
    );
    expect(closing({ verdict: "broken", fact: "a fact", detail: ["two\nlines"] })).toBe(
      "broken: a fact\n  two\n  lines",
    );
    expect(closing({ verdict: "broken", fact: "a fact", detail: ["two\r\nlines"] })).toBe(
      "broken: a fact\n  two\n  lines",
    );
  });
});
