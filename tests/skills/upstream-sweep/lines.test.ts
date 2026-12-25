import { afterEach, describe, expect, test } from "bun:test";
import { localDate, localIso } from "../../../skills/upstream-sweep/scripts/sweep/lines.mts";

// What would drift silently: the offset's spelling, which `mark` and GitHub's search read as
// `+HH:MM` while Intl spells it `GMT+05:30`, and at zero `GMT+00:00` or `GMT` alone, by the ICU
// build.
// The clock would drift too: every part follows the zone the process runs under at the call, an
// hour that daylight saving skips or repeats included, and midnight as `00`.

describe("a time in the process's zone", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  test.each<[string, string, string, string]>([
    ["UTC", "2026-12-25T07:00:00Z", "2026-12-25 07:00", "2026-12-25T07:00:00+00:00"],
    ["UTC", "2026-12-14T19:00:00-05:00", "2026-12-15 00:00", "2026-12-15T00:00:00+00:00"],
    ["Europe/Berlin", "2026-12-25T07:00:00Z", "2026-12-25 08:00", "2026-12-25T08:00:00+01:00"],
    ["America/New_York", "2026-12-25T07:00:00Z", "2026-12-25 02:00", "2026-12-25T02:00:00-05:00"],
    ["America/New_York", "2026-03-08T06:59:59Z", "2026-03-08 01:59", "2026-03-08T01:59:59-05:00"],
    ["America/New_York", "2026-03-08T07:00:00Z", "2026-03-08 03:00", "2026-03-08T03:00:00-04:00"],
    ["America/New_York", "2026-11-01T05:59:59Z", "2026-11-01 01:59", "2026-11-01T01:59:59-04:00"],
    ["America/New_York", "2026-11-01T06:00:00Z", "2026-11-01 01:00", "2026-11-01T01:00:00-05:00"],
    ["Asia/Kolkata", "2026-12-25T07:00:00Z", "2026-12-25 12:30", "2026-12-25T12:30:00+05:30"],
    ["Asia/Kolkata", "2026-01-01T23:30:00Z", "2026-01-02 05:00", "2026-01-02T05:00:00+05:30"],
    ["Asia/Kathmandu", "2026-12-25T07:00:00Z", "2026-12-25 12:45", "2026-12-25T12:45:00+05:45"],
    ["America/St_Johns", "2026-12-25T07:00:00Z", "2026-12-25 03:30", "2026-12-25T03:30:00-03:30"],
  ])("under TZ=%s, %s reads %s, and %s for mark", (tz, iso, shown, full) => {
    process.env.TZ = tz;
    expect(localDate(iso)).toBe(shown);
    expect(localIso(iso)).toBe(full);
  });

  test("an input that is no time comes back as given", () => {
    expect(localDate("soon")).toBe("soon");
    expect(localIso("soon")).toBe("soon");
  });
});
