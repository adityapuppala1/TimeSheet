import { describe, expect, it } from "vitest";
import { accuracyText, locationIssueOf } from "../../src/lib/punch-location";

describe("locationIssueOf", () => {
  it("names the browser's reasons", () => {
    expect(locationIssueOf({ code: 1 })).toBe("denied");
    expect(locationIssueOf({ code: 2 })).toBe("unavailable");
    expect(locationIssueOf({ code: 3 })).toBe("timeout");
    expect(locationIssueOf(new Error("unsupported"))).toBe("unsupported");
    expect(locationIssueOf(null)).toBe("unavailable");
  });
});

describe("accuracyText", () => {
  it("rounds up and switches to km", () => {
    expect(accuracyText(11.2)).toBe("±12 m");
    expect(accuracyText(0.2)).toBe("±1 m");
    expect(accuracyText(2400)).toBe("±2.4 km");
    expect(accuracyText(null)).toBeNull();
    expect(accuracyText(-3)).toBeNull();
  });
});
