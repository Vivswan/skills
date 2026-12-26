// The launcher's usage: the text --help prints, and the usage block a wrong call gets, exit 2.
// run-review.mts, scratch.mts, launch.mts, and report.mts refuse a bad argument or a bad state through
// usageError, and run-review.mts prints the text on --help and ends on the exit it throws.

const SYNOPSIS = [
  "run-review.mts <codex|claude|copilot> <prompt-file> [--background] [--network] [--stall <s>]",
  "  [--criteria <names>|none]",
  "run-review.mts <codex|claude|copilot> --extract <output-file>",
  "run-review.mts <codex|claude|copilot> --extract --wait <output-file> [--timeout <s>]",
  "run-review.mts <codex|claude|copilot> <prompt-file> --capture <dir> [--network]",
  "  [--stall <s>]",
  "run-review.mts prepare <section>",
  "run-review.mts criteria [--criteria <names>|none]",
];
export const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  ...SYNOPSIS.slice(1).map((line) => `       ${line}`),
  "  --background        return at once with output-file: <path> and pid: <n>",
  "  --network           codex only: review the snapshot copy, so its shell reaches the network",
  "  --stall <s>         the seconds of silence that kill the reviewer as stalled (default: 900)",
  "  --criteria <names>  the skills whose Review Criteria ride along, comma-separated, or none",
  "  --extract           the verdict of an earlier launch, read from its output file",
  "  --wait              with --extract: poll every 2 s until the status lands",
  "  --timeout <s>       with --wait: give up, exit 1 (default: 3600)",
  "  --capture <dir>     internal: the launch record names the pages to review",
  "  --help, -h          this text, as the first argument",
  "prints: the JSON report: verdict, tool_calls, capture, trajectory, criteria",
  "        sandbox too, when codex reviewed the snapshot copy",
  "        --background: output-file: <path> and pid: <n>",
  "        prepare: the minted prompt file path",
  "        criteria: the companion block a launch appends, with its ok: block on stderr",
  "exits:  0  a verdict printed, or a background launch started",
  "        1  no usable verdict, a stall, or --wait timed out, never a clean pass",
  "        2  usage, a reviewer binary missing, or codex's sandbox unavailable outside a repository",
].join("\n");

/** Thrown after exit output is queued, so `never`-typed helpers stay honest. */
export class SilentExit extends Error {}

/**
 * The usage block, exit 2: the fact, the detail lines the message carries after it, the command forms, and
 * the way out, `rerun with --help` unless the caller names another.
 */
export function reportUsage(message: string, next = "rerun with --help"): void {
  const [fact, ...detail] = message.split("\n");
  const lines = [
    `usage: ${fact}`,
    ...detail.map((line) => `  ${line}`),
    ...SYNOPSIS.map((line) => `  ${line}`),
    `next: ${next}`,
  ];
  process.stderr.write(`${lines.join("\n")}\n`);
  process.exitCode = 2;
}

export function usageError(message: string, next?: string): never {
  reportUsage(message, next);
  throw new SilentExit();
}
