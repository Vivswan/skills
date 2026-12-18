// Path readings the three commands share: how a message names a path, and
// whether a file sits inside the repository root.

import { realpathSync, type Stats, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export function toPosix(path: string): string {
  return path.split("\\").join("/");
}

/** ENOENT and ENOTDIR: nothing is at the path. Any other error (EACCES, ELOOP) is a path that could not be read, which no reading here takes as absent. */
function isAbsence(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The stat of `path`, following links, or undefined when nothing is there. A path that cannot be read throws. */
export function statIfPresent(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch (error) {
    if (isAbsence(error)) return undefined;
    throw error;
  }
}

export function isFile(path: string): boolean {
  return statIfPresent(path)?.isFile() ?? false;
}

/** How messages name `path`: relative to `root` when it lives inside, absolute otherwise. Symlinked temp dirs compare by real path. */
export function pathLabel(root: string, path: string): string {
  const real = (candidate: string): string => {
    try {
      return realpathSync(candidate);
    } catch (error) {
      if (isAbsence(error)) return candidate;
      throw error;
    }
  };
  const rel = toPosix(relative(real(root), real(path)));
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? toPosix(path) : rel;
}

/** True when `file` is `root` or sits under it, judged by the relative path so the host's separator does not matter. */
export function withinRoot(root: string, file: string): boolean {
  const rel = relative(resolve(root), file);
  return !rel.startsWith("..") && !isAbsolute(rel);
}
