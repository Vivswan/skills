// The typed needle file both commands share: its kinds, the id an entry carries, and the read that
// holds a file to the shape, so a hit is named by id and kind the same on every machine.

import { createHash } from "node:crypto";

/** The kinds an entry may carry, in the order the file lists them. */
export const KINDS = ["name", "email", "handle", "path", "host", "provenance", "figure"] as const;

/** The kinds that name a person or a machine: met as whole tokens, and a hit on one is a privacy finding. */
export const IDENTIFIER_KINDS: ReadonlySet<Kind> = new Set<Kind>([
  "name",
  "email",
  "handle",
  "path",
  "host",
]);

/** The fields an entry carries in the file, and nothing else. */
const FIELDS = ["id", "kind", "value"] as const;

/** An id is the first 12 hex digits of the sha256 of the kind, a newline, and the value: 48 bits, so an old fixture's hundred thousand figures collide on none. */
const ID_LENGTH = 12;

/** How the file splits into lines, CRLF, a bare CR, or LF alike. */
const LINE_BREAK = /\r\n|\r|\n/;

/** One of the seven kinds an entry carries. */
export type Kind = (typeof KINDS)[number];

/** One needle: what to find, what kind of thing it is, and the id a hit names it by. */
export interface NeedleEntry {
  readonly id: string;
  readonly kind: Kind;
  readonly value: string;
}

/** What a read of a file's text ends on: its entries, or the first line that is not one. */
export type Parsed = { readonly entries: readonly NeedleEntry[] } | { readonly fault: string };

/** Whether `text` names one of the kinds. */
export function isKind(text: string): text is Kind {
  return (KINDS as readonly string[]).includes(text);
}

/** The id of a kind and value: the same on every machine, so a hit named by it needs no copy of the file. */
export function needleId(kind: Kind, value: string): string {
  return createHash("sha256").update(`${kind}\n${value}`).digest("hex").slice(0, ID_LENGTH);
}

/** The entry of a kind and value, its id computed. */
export function entryOf(kind: Kind, value: string): NeedleEntry {
  return { id: needleId(kind, value), kind, value };
}

/** What makes two entries one: the kind and the value, never the id alone. */
export function entryKey(entry: NeedleEntry): string {
  return `${entry.kind}\n${entry.value}`;
}

/** An entry as the file writes it: one JSON object on one line, the fields in their order. */
export function entryLine(entry: NeedleEntry): string {
  return JSON.stringify({ id: entry.id, kind: entry.kind, value: entry.value });
}

/** The kinds in their listed order, then the value, so a rebuilt file has the same bytes. */
export function compareEntries(a: NeedleEntry, b: NeedleEntry): number {
  const byKind = KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind);
  if (byKind !== 0) return byKind;
  if (a.value === b.value) return 0;
  return a.value < b.value ? -1 : 1;
}

/** The fault in one line's object, or null: the fields, the kind, the value, and the id when the file carries one. */
function entryFault(record: Record<string, unknown>, withId: boolean): string | null {
  const allowed: readonly string[] = withId ? FIELDS : FIELDS.slice(1);
  const stray = Object.keys(record).find((key) => !allowed.includes(key));
  if (stray !== undefined) return `carries a field no entry has, ${JSON.stringify(stray)}`;
  for (const field of allowed) if (!(field in record)) return `has no ${field}`;

  const { kind, value, id } = record;
  if (typeof kind !== "string" || !isKind(kind))
    return `names the kind ${JSON.stringify(kind)}, which is none of the seven kinds`;
  if (typeof value !== "string" || value === "") return "has no value";
  if (LINE_BREAK.test(value)) return "holds a line break in its value";
  if (withId && id !== needleId(kind, value))
    return "carries an id that is not its kind and value's";
  return null;
}

/**
 * The entries of a file's text, one JSON object per line, blank lines skipped: the file of record
 * with its ids (`withId`), or an extras file whose ids are computed here. The first line that is
 * not an entry, or that repeats one, is the fault, named by its line number.
 */
export function parseEntries(text: string, withId: boolean): Parsed {
  const entries: NeedleEntry[] = [];
  const seen = new Map<string, number>();
  const lines = text.replace(/^\uFEFF/, "").split(LINE_BREAK);
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    const n = index + 1;

    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return { fault: `line ${n} is not a JSON object` };
    }
    if (typeof record !== "object" || record === null || Array.isArray(record))
      return { fault: `line ${n} is not a JSON object` };

    const fault = entryFault(record as Record<string, unknown>, withId);
    if (fault !== null) return { fault: `line ${n} ${fault}` };

    const { kind, value } = record as { kind: Kind; value: string };
    const entry = entryOf(kind, value);
    const earlier = seen.get(entryKey(entry));
    if (earlier !== undefined) return { fault: `line ${n} repeats line ${earlier}` };
    seen.set(entryKey(entry), n);
    entries.push(entry);
  }
  return { entries };
}
