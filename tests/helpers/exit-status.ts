// The exit status a test reads from a finished child. A child a signal killed produced no verdict,
// and a sentinel exit code in its place would read as one, so that child is a thrown error instead.

/** `child`'s exit code, or a thrown error naming the signal that killed it, with `argv` and its `stderr`. */
export function exitStatus(
  child: { readonly exitCode: number | null; readonly signalCode?: NodeJS.Signals | number | null },
  argv: readonly string[],
  stderr: string,
): number {
  if (child.exitCode === null) {
    throw new Error(
      `${argv.join(" ")} was killed by ${child.signalCode ?? "an unknown signal"} (stderr: ${stderr})`,
    );
  }
  return child.exitCode;
}
