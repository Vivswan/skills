// What both commands share below the needle file: the text they print (a path as git quotes it,
// a hit's text or a diagnostic with its control characters as git's escapes, so no published line
// steers the terminal and every diagnostic stays one line), the file arguments they read, and the
// git variables no child of theirs inherits.

import { readFileSync } from "node:fs";

/**
 * The variables that choose which repository or config file git reads: a hook exports them for
 * its own repository, and GIT_CONFIG redirects git config to one file, so no child of either
 * command inherits them. Every other variable stays, the user's config included.
 */
export const GIT_ENV_CLEARED = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_CONFIG",
];

/** The one decoder for file arguments and command output: a byte no UTF-8 text holds is a stop, never a replacement character that matches no needle, and a byte order mark stays, so the bytes read as UTF-16 are the bytes read. */
export const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The encoder for a quoted path's literal characters: git keeps them literal when core.quotePath is false. */
export const UTF8_ENCODER = new TextEncoder();

/** A command's stop: the fact, its detail lines, and the exit the command owns. */
export type Stop = (fact: string, detail?: readonly string[]) => never;

/** The escapes git's C-style path quoting uses besides three-digit octal bytes. */
export const ESCAPES: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  '"': 34,
  "\\": 92,
};

/** The same escapes the other way, for printing a path as git quotes it: the character to its escape. */
const QUOTED: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(ESCAPES).map(([letter, byte]) => [String.fromCharCode(byte), `\\${letter}`]),
);

/**
 * The UTF-8 text of `bytes`, named `what` in a stop: a byte no UTF-8 holds, or a NUL (UTF-16
 * without a BOM reads as UTF-8 with one between every character), is a stop naming the input,
 * never a needle or a figure that matches nothing.
 */
export function textOf(bytes: Uint8Array, what: string, broken: Stop): string {
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    broken(`${what} is not valid UTF-8`);
  }
  if (text.includes("\0")) {
    broken(`${what} holds a NUL byte, so it is not UTF-8 text`, [
      "UTF-16 without a byte order mark reads this way",
    ]);
  }
  return text;
}

/** A file argument's text, named by its flag and quoted path. One that does not exist is a usage error. One that exists and cannot be read (a directory, no permission), or is not UTF-8 text, is a stop. */
export function readInput(
  flag: string,
  path: string,
  usage: (fact: string) => never,
  broken: Stop,
): string {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") usage(`${flag} ${quoted(path)} does not exist`);
    broken(`${flag} ${quoted(path)} could not be read`, [
      error instanceof Error ? error.message : String(error),
    ]);
  }
  return textOf(bytes, `${flag} ${quoted(path)}`, broken);
}

/** Whether a character steers a line or a terminal: a C0 control, DEL, or a C1 control. The tab alone is content. */
export function isControl(char: string, code: number): boolean {
  return (code < 0x20 && char !== "\t") || code === 0x7f || (code >= 0x80 && code <= 0x9f);
}

/** A control character as git's C-style escape: its letter (`\a`, `\033` as octal), a C1 character as its UTF-8 bytes in octal. */
function escaped(char: string, code: number): string {
  if (code < 0x80) return QUOTED[char] ?? `\\${code.toString(8).padStart(3, "0")}`;
  return [...UTF8_ENCODER.encode(char)].map((byte) => `\\${byte.toString(8)}`).join("");
}

/** A path as git prints it under core.quotePath=false: quoted only when a character would break the line, the quoting, or the terminal (a control character, a newline or a tab included, a double quote, a backslash), so a label stays one line. */
export function quoted(path: string): string {
  if (path === "") return '""';
  let out = "";
  let quote = false;
  for (const char of path) {
    const code = char.codePointAt(0) ?? 0;
    const named = QUOTED[char];
    if (named !== undefined || isControl(char, code)) {
      out += named ?? escaped(char, code);
      quote = true;
    } else out += char;
  }
  return quote ? `"${out}"` : path;
}

/** A hit's text or a diagnostic as printed: a control character as git's escape, so no published line steers the terminal and a diagnostic stays one line, the tab kept. */
export function shown(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += isControl(char, code) ? escaped(char, code) : char;
  }
  return out;
}
