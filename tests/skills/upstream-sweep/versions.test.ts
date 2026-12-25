import { describe, expect, test } from "bun:test";
import type { Gap } from "../../../skills/upstream-sweep/scripts/sweep/records.mts";
import { gapOf, segmentsOf } from "../../../skills/upstream-sweep/scripts/sweep/versions.mts";

// What would drift silently: the reading of a version gap, which the report's `gap` column and the
// patch-gap cut both rest on. Each row is a shape seen in a real manifest or tag: a `v` prefix, a
// caret range, a calendar version, a pre-release suffix, a plain integer, and a tag with no digits.

describe("the numeric segments of a version", () => {
  test.each<[string, number[]]>([
    ["v1.2.3-beta2", [1, 2, 3]],
    ["^1.104.0", [1, 104, 0]],
    ["2024.12.1", [2024, 12, 1]],
    [">=3.12", [3, 12]],
    ["335", [335]],
    ["latest", []],
  ])("%s reads %j", (version, segments) => {
    expect(segmentsOf(version)).toEqual(segments);
  });
});

describe("the gap from a pin to the latest", () => {
  test.each<[string, string, Gap]>([
    ["1.2.3", "2.0.0", "major"],
    ["1.2.3", "1.3.0", "minor"],
    ["1.2.3", "1.2.4", "patch"],
    ["1.2.3", "1.2.3", "same"],
    ["v1.2.3", "1.2.3", "same"],
    ["1.2.3", "1.2", "ahead"],
    ["1.2", "1.2.1", "patch"],
    ["^1.104.0", "1.106.2", "minor"],
    ["2025.1.0", "2025.12.1", "minor"],
    ["4.0.1-beta2", "4.0.0", "ahead"],
    ["4.0.1-beta2", "4.0.1", "patch"],
    ["4.0.1", "4.0.1-beta2", "ahead"],
    ["1.2.0-rc.1", "1.2.0-rc.2", "patch"],
    ["3.14.0rc2", "3.14.0rc1", "ahead"],
    ["1.0.0-alpha1", "1.0.0-beta1", "unknown"],
    ["1.0.0-alpha.2", "1.0.0-beta.1", "unknown"],
    ["1.0.0-rc.1", "1.0.0-beta.2", "unknown"],
    ["1.0.0-nightly.20261201.1", "1.0.0-nightly.20261201.2", "patch"],
    ["1.0.0-nightly.20261202.1", "1.0.0-nightly.20261201.9", "ahead"],
    ["1.2.0-alpine", "v1.2.0", "same"],
    ["1.0.0-SNAPSHOT", "1.0.0", "patch"],
    ["2.0.0-next.1", "2.0.0", "patch"],
    [">=3.12,<3.14", "3.12.1", "patch"],
    ["3.14.0a3", "3.14.0", "patch"],
    [">=3.12", "v3.13.1", "minor"],
    ["<3.14,>=3.12", "3.13.1", "minor"],
    ["335", "341", "major"],
    ["2026-12-01", "2026-12-24", "patch"],
    ["2026-11-30", "2026-12-01", "minor"],
    ["v2026-12-01", "v2026-12-24", "patch"],
    ["1.2.3-2026-12-24", "1.2.4", "patch"],
    ["1.2.3+2026-12-24", "1.2.3", "same"],
    ["latest", "1.0.0", "unknown"],
    ["1.0.0", "nightly", "unknown"],
  ])("%s to %s is %s", (pinned, latest, gap) => {
    expect(gapOf(pinned, latest)).toBe(gap);
  });
});
