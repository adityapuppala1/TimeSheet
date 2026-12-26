/** A day is the same day everywhere; an instant is shown on the reader's own day, not the UTC day. */
import { afterEach, describe, expect, it } from "vitest";
import { shortDay } from "../../src/lib/hr-hiring-view";
import { longDay } from "../../src/lib/hr-requisitions";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("days on hiring pages", () => {
  it.each(["Asia/Kolkata", "America/Los_Angeles", "UTC"])("a plain day, or midnight UTC, never moves (%s)", (tz) => {
    process.env.TZ = tz;
    expect([longDay("2027-02-15"), longDay("2027-02-15T00:00:00.000Z"), shortDay("2027-02-15")]).toEqual(["15 Feb 2027", "15 Feb 2027", "15 Feb"]);
  });

  it("an instant just after midnight in India is on the new day there", () => {
    process.env.TZ = "Asia/Kolkata";
    expect([longDay("2026-12-25T18:45:00.000Z"), shortDay("2026-12-25T18:45:00.000Z")]).toEqual(["26 Dec 2026", "26 Dec"]);
  });
});
