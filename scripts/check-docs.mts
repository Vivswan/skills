#!/usr/bin/env bun
// The docs gate behind `bun run check:docs`: the dead-path check over the pages that name this
// repository's own files. Skill pages and references describe other repositories' layouts, so
// they are not in the set.
//   check-docs.mts [<root>]    the root defaults to this repository; a test points it at a fixture tree

import { join } from "node:path";
import { ROOT } from "./lib.mts";

const DEAD_PATHS = join(ROOT, "skills", "working-text", "scripts", "dead-paths.mts");

export const PAGE_PATTERNS: readonly string[] = [
  "README.md",
  "CONTRIBUTING.md",
  ".github/actions/validate-skills/README.md",
  "skills/README.md",
  "skills/*/README.md",
  "memories/*.md",
  "template/README.md",
  "template/references/*.md",
];

/** A pattern matching nothing is an error, not a shorter gate: a page set that shrank silently would pass vacuously. */
export function expand(root: string, pattern: string): string[] {
  const pages = [...new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true })].sort();
  if (pages.length === 0) throw new Error(`${pattern} matches no page under ${root}`);
  return pages;
}

if (import.meta.main) {
  const root = process.argv[2] ?? ROOT;
  let pages: string[];
  try {
    pages = PAGE_PATTERNS.flatMap((pattern) => expand(root, pattern));
  } catch (error) {
    console.error(`check-docs: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  // The check exits 1 for findings and 2 for a broken run (usage, an unreadable page); the gate ends as it did.
  const proc = Bun.spawnSync(["bun", DEAD_PATHS, ...pages], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exit(proc.exitCode ?? 1);
}
