// The gap between a pinned version and the latest. Each side is read as its first version-shaped
// token: the numbers, and whether a pre-release marker follows them. A range reads as its lower
// bound (`^1.104.0`, `>=3.12,<3.14`), a tag's `v` and a calendar version read like any other, and a
// side with no digits is unknown. Numbers decide first; with equal numbers a pre-release sits below
// its final release, and two pre-releases of one kind compare by the numbers in their markers.

import type { Gap } from "./records.mts";

/** The first version-shaped token: digits and dots, then whatever marker follows up to a space or comma. */
const VERSION_TOKEN = /(\d+(?:\.\d+)*)([^\s,|]*)/;

/** A calendar tag with dashes, `2026-12-24`, whose day and month are segments, not a marker; read only where the version itself starts. */
const DATE_TOKEN = /(\d{4}-\d{2}-\d{2})([^\s,|]*)/;

/** A range's lower bound, `>=3.12` or `^1.104.0`, read before any other token whatever the clause order. */
const LOWER_BOUND = /(?:>=|>|~=|\^|~)\s*(\d+(?:\.\d+)*)([^\s,|]*)/;

/** A marker that names a pre-release: `-beta2`, `a3`, `rc1`, `.dev4`, `-nightly`, `-next.1`; a flavor such as `-alpine` is none. */
const PRE_RELEASE =
  /^(?:[-.]|(?=[a-z]))(?:a|b|c|rc|alpha|beta|dev|pre|nightly|preview|canary|snapshot|next)\d*(?![a-z])/i;

interface Version {
  /** The dotted numbers, in order. */
  readonly numbers: readonly number[];

  /** Whether the marker after the numbers names a pre-release. */
  readonly preRelease: boolean;

  /** The text after the numbers, lowercased: `-beta2`, `rc.1`, empty for a final release. */
  readonly marker: string;
}

/** A pre-release marker taken apart: its kind and the numbers it carries, in order. */
interface Marker {
  /** The word: `alpha`, `rc`, `nightly`. */
  readonly kind: string;

  /** Every run of digits after the word: `nightly.20261223.6701` carries two. */
  readonly numbers: readonly number[];
}

/** The numbers, pre-release flag, and marker of a version string, or undefined when it holds no digits. */
export function versionOf(text: string): Version | undefined {
  const plain = VERSION_TOKEN.exec(text);
  const dated = DATE_TOKEN.exec(text);
  const calendar = dated !== null && plain !== null && dated.index === plain.index ? dated : null;
  const match = LOWER_BOUND.exec(text) ?? calendar ?? plain;
  if (match === null) return undefined;

  const numbers = (match[1] ?? "").split(/[.-]/).map(Number);
  const marker = (match[2] ?? "").toLowerCase();
  return { numbers, preRelease: PRE_RELEASE.test(marker), marker };
}

/** The numeric segments of a version, for the tests and the lines: `v1.2.3-beta2` reads 1, 2, 3. */
export function segmentsOf(text: string): number[] {
  return [...(versionOf(text)?.numbers ?? [])];
}

/** The gap the numeric segments alone show; a missing segment reads as zero. */
function numericGap(have: readonly number[], want: readonly number[]): Gap {
  const length = Math.max(have.length, want.length);
  for (let index = 0; index < length; index += 1) {
    const mine = have[index] ?? 0;
    const theirs = want[index] ?? 0;
    if (mine === theirs) continue;
    if (mine > theirs) return "ahead";
    if (index === 0) return "major";
    if (index === 1) return "minor";
    return "patch";
  }
  return "same";
}

function markerOf(marker: string): Marker {
  const kind = /[a-z]+/.exec(marker)?.[0] ?? "";
  const numbers = [...marker.matchAll(/\d+/g)].map((run) => Number(run[0]));
  return { kind, numbers };
}

/** Two pre-releases on equal numbers: one kind orders by its numbers, `rc.1` to `rc.2` a patch; kinds apart do not order. */
function markerGap(have: string, want: string): Gap {
  if (have === want) return "same";

  const mine = markerOf(have);
  const theirs = markerOf(want);
  if (mine.kind !== theirs.kind) return "unknown";

  const numeric = numericGap(mine.numbers, theirs.numbers);
  if (numeric === "same" || numeric === "ahead") return numeric;
  return "patch";
}

/** The gap from `pinned` up to `latest`: the numbers decide, then the pre-release markers. */
export function gapOf(pinned: string, latest: string): Gap {
  const have = versionOf(pinned);
  const want = versionOf(latest);
  if (have === undefined || want === undefined) return "unknown";

  const numeric = numericGap(have.numbers, want.numbers);
  if (numeric !== "same") return numeric;

  if (have.preRelease && !want.preRelease) return "patch";
  if (!have.preRelease && want.preRelease) return "ahead";
  if (have.preRelease && want.preRelease) return markerGap(have.marker, want.marker);
  return "same";
}
