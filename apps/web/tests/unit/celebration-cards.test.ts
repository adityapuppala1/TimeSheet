/** The celebration cards' labels, the shared ProfileCard's helpers, and the user CSV header map. */
import { describe, expect, it } from "vitest";
import { celebrationAccent, inDaysLabel, isNewWish, milestoneLabel, newestFirst, NOTHING_SEEN, occasionBadge, parseOccasionParam, unseenCount, wishTimeLabel } from "../../src/lib/celebrations";
import { githubHandle, profileInitials } from "../../src/components/ProfileCard";
import { isRealIsoDate, userCsvColumns, userCsvDateProblem, userCsvHeaderKey, userCsvSample } from "../../src/lib/user-csv";

describe("occasion labels", () => {
  it("badges birthdays and N-year anniversaries, never an age", () => {
    expect(occasionBadge({ kind: "BIRTHDAY" })).toBe("Birthday");
    expect(occasionBadge({ kind: "ANNIVERSARY", years: 5 })).toBe("5-year work anniversary");
    expect(occasionBadge({ kind: "ANNIVERSARY", years: 0 })).toBe("Work anniversary");
  });
  it("marks the first year, five years and ten or more as milestones", () => {
    expect([1, 2, 5, 7, 10, 12].map((years) => milestoneLabel({ kind: "ANNIVERSARY", years }))).toEqual(["First year", null, "Milestone", null, "Milestone", "Milestone"]);
    expect(milestoneLabel({ kind: "BIRTHDAY" })).toBeNull();
  });
  it("gives each occasion one accent, gold for milestone anniversaries", () => {
    expect(celebrationAccent({ kind: "BIRTHDAY" })).toBe("birthday");
    expect(celebrationAccent({ kind: "ANNIVERSARY" })).toBe("anniversary");
    expect([1, 3, 5, 10, 12].map((years) => celebrationAccent({ kind: "ANNIVERSARY", years }))).toEqual(["anniversary", "anniversary", "milestone", "milestone", "milestone"]);
  });
  it("says when a day earlier this week was", () => {
    expect(inDaysLabel("2026-12-09", "2026-12-10")).toBe("yesterday");
    expect(inDaysLabel("2026-12-08", "2026-12-10")).toBe("2 days ago");
  });
});

describe("ProfileCard helpers", () => {
  it("builds initials from words that hold a letter", () => {
    expect(profileInitials("Priya Sharma (Demo)")).toBe("PS");
    expect(profileInitials("Demo — Priya")).toBe("DP");
    expect(profileInitials("asha")).toBe("A");
    expect(profileInitials("—")).toBe("?");
  });
  it("links only a login GitHub would accept", () => {
    expect(githubHandle("@octo-cat")).toBe("octo-cat");
    expect(githubHandle("bad--name")).toBeNull();
    expect(githubHandle("-lead")).toBeNull();
    expect(githubHandle("a/b?c")).toBeNull();
    expect(githubHandle("")).toBeNull();
  });
});

describe("user CSV, web half", () => {
  it("maps the export's headers and common names to the template's keys", () => {
    expect(["Job title", "Designation", "Employee ID", "DOB", "Join date", "Manager email", "Face verification"].map(userCsvHeaderKey)).toEqual([
      "designation",
      "designation",
      "employeeCode",
      "dateOfBirth",
      "joinDate",
      "managerEmail",
      "faceVerification"
    ]);
    expect(userCsvHeaderKey("Online")).toBe("Online"); // kept, and ignored
    expect(["Department", "dept", "Team"].map(userCsvHeaderKey)).toEqual(["department", "department", "department"]);
  });
  it("offers the birthday column to super admins only", () => {
    expect(userCsvColumns(false).some((c) => c.key === "dateOfBirth")).toBe(false);
    expect(userCsvColumns(true).some((c) => c.key === "dateOfBirth")).toBe(true);
    const header = (sample: string) => sample.split("\n").find((l) => l.startsWith("name,"));
    expect(header(userCsvSample(false))).not.toContain("dateOfBirth");
    expect(header(userCsvSample(true))).toContain("dateOfBirth");
  });
  it("flags dates that are not real in the preview", () => {
    expect(isRealIsoDate("2024-02-29")).toBe(true);
    expect(isRealIsoDate("2026-02-29")).toBe(false);
    expect(userCsvDateProblem({ joinDate: "31/01/2020" })).toMatch(/Join date/);
    expect(userCsvDateProblem({ joinDate: "2020-01-31" })).toBeNull();
  });
});

describe("receiving wishes", () => {
  it("reads the notification's occasion link, and nothing else", () => {
    expect(parseOccasionParam("birthday-2026-12-12")).toEqual({ kind: "BIRTHDAY", date: "2026-12-12" });
    expect(parseOccasionParam("anniversary-2026-12-11")).toEqual({ kind: "ANNIVERSARY", date: "2026-12-11" });
    expect(parseOccasionParam("birthday-2026-02-30")).toBeNull();
    expect(parseOccasionParam("party-2026-12-12")).toBeNull();
    expect(parseOccasionParam(null)).toBeNull();
  });
  it("lists wishes newest first", () => {
    const w = [
      { id: "a", createdAt: "2026-12-10T08:00:00.000Z" },
      { id: "b", createdAt: "2026-12-10T10:00:00.000Z" },
      { id: "c", createdAt: "2026-12-09T23:00:00.000Z" }
    ];
    expect(newestFirst(w).map((x) => x.id)).toEqual(["b", "a", "c"]);
  });
  it("counts and marks what is new since the celebrant last looked", () => {
    const seen = { count: 1, at: "2026-12-10T08:00:00.000Z" };
    expect(unseenCount(3, seen)).toBe(2);
    expect(unseenCount(0, seen)).toBe(0);
    expect(unseenCount(2, NOTHING_SEEN)).toBe(2);
    expect(isNewWish("2026-12-10T09:00:00.000Z", seen)).toBe(true);
    expect(isNewWish("2026-12-10T08:00:00.000Z", seen)).toBe(false);
    expect(isNewWish("2026-12-01T00:00:00.000Z", NOTHING_SEEN)).toBe(true);
  });
  it("says when a wish was sent", () => {
    const now = new Date("2026-12-10T12:00:00.000Z");
    expect(wishTimeLabel("2026-12-10T11:59:40.000Z", now)).toBe("just now");
    expect(wishTimeLabel("2026-12-10T11:55:00.000Z", now)).toBe("5 min ago");
    expect(wishTimeLabel("2026-12-10T09:00:00.000Z", now)).toBe("3 h ago");
    expect(wishTimeLabel("2026-12-09T09:00:00.000Z", now)).toBe("yesterday");
    expect(wishTimeLabel("2026-12-07T09:00:00.000Z", now)).toBe("Mon 7 Dec");
  });
});
