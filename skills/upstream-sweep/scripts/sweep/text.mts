// The words every line a human reads shares: a count with its noun, a list with its "and", a commit
// by its short sha, and the closing block a run ends on. Kept in one module so the collectors'
// blind lines and the printer's lines read alike.

/** A line a human reads stays under this many columns; a longer one breaks at a space. */
const WIDTH = 100;

/** A commit is shown by its first characters, as a short sha. */
const SHORT_SHA = 7;

/** The characters a shell reads as one plain word; a value with any other is quoted. */
const SHELL_PLAIN = /^[A-Za-z0-9_/.,:@%+=-]+$/;

/** How a run ends: the verdict and its fact, the reasons under it, and the one next step, with the commands it names on lines of its own. */
export interface Closing {
  readonly verdict: "ok" | "refused" | "broken" | "usage";
  readonly fact: string;
  readonly detail?: readonly string[];
  readonly next?: string;
}

/** `1 item`, `2 items`; the plural is given where it is not the noun plus `s`. */
export function plural(count: number, noun: string, nouns: string = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : nouns}`;
}

/** `a`, `a and b`, `a, b, and c`. */
export function listed(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

/** A tool's words on one line: its lines trimmed, the empty ones dropped, the rest joined by a space. */
export function oneLine(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
}

/** A commit by its first seven characters. */
export function shortSha(sha: string): string {
  return sha.slice(0, SHORT_SHA);
}

/** A value as a shell reads it whole: as is when every character is plain, else in single quotes with each quote escaped. */
export function shellWord(value: string): string {
  if (SHELL_PLAIN.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** The columns a string takes on a terminal, where a wide character counts as two. */
function columns(text: string): number {
  return Bun.stringWidth(text);
}

/**
 * Where a line of `room` columns breaks: after the last comma in its second half, so a clause stays
 * whole, else at its last space, else at its first space when no token fits; 0 when it has none.
 */
function breakAt(rest: string, room: number): number {
  let space = 0;
  let clause = 0;
  for (let i = 1; i < rest.length; i += 1) {
    if (rest[i] !== " ") continue;

    const width = columns(rest.slice(0, i));
    if (width > room) break;
    space = i;
    if (rest[i - 1] === "," && width >= room / 2) clause = i;
  }
  if (clause > 0) return clause;
  if (space > 0) return space;
  return Math.max(rest.indexOf(" "), 0);
}

/** The text on lines under the width, broken where `breakAt` says; a continuation line sits two columns further in. */
export function wrapped(text: string, indent: string): string[] {
  const lines: string[] = [];
  let lead = indent;
  let rest = text;
  while (columns(lead) + columns(rest) >= WIDTH) {
    const cut = breakAt(rest, WIDTH - 1 - columns(lead));
    if (cut === 0) break;

    lines.push(`${lead}${rest.slice(0, cut).trimEnd()}`);
    rest = rest.slice(cut).trimStart();
    lead = `${indent}  `;
  }
  lines.push(`${lead}${rest}`);
  return lines;
}

/** The closing block: `<verdict>: <fact>`, each reason's lines indented and wrapped, `next:` last, its own further lines indented whole. */
export function closing({ verdict, fact, detail = [], next }: Closing): string {
  const lines = [`${verdict}: ${oneLine(fact)}`];
  for (const reason of detail) {
    for (const line of reason.split(/\r?\n/)) lines.push(...wrapped(line, "  "));
  }
  if (next !== undefined) {
    const [step = "", ...own] = next.split(/\r?\n/);
    lines.push(`next: ${step}`, ...own.map((line) => `  ${line}`));
  }
  return lines.join("\n");
}
