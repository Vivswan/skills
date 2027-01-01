// The flag read both commands share: parseArgs in strict mode with no positionals, each flag once
// unless the command names it repeatable, and parseArgs's own words cut to the fact.

import { type ParseArgsConfig, parseArgs } from "node:util";

type Options = NonNullable<ParseArgsConfig["options"]>;

/** The values parseArgs reads under `options`. */
export type Values<O extends Options> = ReturnType<typeof parseArgs<{ options: O }>>["values"];

/**
 * What parseArgs said without the explanation its error code appends: that text is fixed, so
 * cutting by it keeps a token holding any punctuation whole. Positionals are refused here, so an
 * unknown option carries no advice to cut.
 */
function firstSentence(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    return (message.split("\n")[0] ?? message).replace(/\.$/, "");
  }
  if (code === "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL") {
    return message.replace(/\. This command does not take positional arguments$/, "");
  }
  return message;
}

/** argv as parseArgs reads it: a flag given twice goes to `usage` unless it is repeatable, never a silent override. */
export function readFlags<O extends Options>(
  argv: readonly string[],
  options: O,
  repeatable: readonly string[],
  usage: (fact: string) => never,
): Values<O> {
  try {
    const { values, tokens } = parseArgs({
      args: [...argv],
      options,
      strict: true,
      allowPositionals: false,
      tokens: true,
    });
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option" || repeatable.includes(token.name)) continue;
      if (seen.has(token.name)) usage(`--${token.name} given twice`);
      seen.add(token.name);
    }
    return values;
  } catch (error) {
    usage(firstSentence(error));
  }
}
