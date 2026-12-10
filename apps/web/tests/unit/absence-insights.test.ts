import { describe, expect, it } from "vitest";
import {
  absenceAttention,
  bandBadgeText,
  bandVariant,
  calendarCoverageMarks,
  coverageLines,
  daysWord,
  patternDateLines,
  patternSummary,
  scoreExplanation,
  sortAbsenceRows,
  spellRangeText,
  spellSourceText,
  thresholdText
} from "../../src/lib/absence-insights";
import { attentionRows } from "../../src/lib/attendance-insights";
import { absenceSettingsProblem, settingsSections, valueText } from "../../src/lib/attendance-settings-model";
import type { TeamAbsenceRow } from "../../src/services/absence-api";
import type { CoverageResult } from "../../src/services/leave-api";

const row = (userId: string, name: string, over: Partial<TeamAbsenceRow> = {}): TeamAbsenceRow => ({
  userId,
  name,
  avatarUrl: null,
  designation: null,
  department: null,
  score: null,
  band: null,
  spells: null,
  days: null,
  pattern: null,
  ...over
});

describe("absence score wording", () => {
  it("names a band with its score, and nothing below the first band", () => {
    expect(bandBadgeText({ level: 1, label: "Review" }, 64)).toBe("Review · 64");
    expect(bandBadgeText({ level: 0, label: null }, 12)).toBeNull();
    expect(bandBadgeText(null, null)).toBeNull();
    expect(bandVariant(3)).toBe("destructive");
    expect(bandVariant(1)).toBe("warning");
    expect(bandVariant(0)).toBe("muted");
  });

  it("explains S x S x D in plain words", () => {
    expect(scoreExplanation(0, 0, 0)).toMatch(/score is 0/);
    expect(scoreExplanation(4, 6.5, 104)).toBe("4 separate absences adding up to 6.5 days in the last 52 weeks: 4 × 4 × 6.5 = 104. Several short absences score higher than one long one.");
    expect(daysWord(1)).toBe("1 day");
    expect(daysWord(0.5)).toBe("0.5 days");
  });

  it("words a spell's dates and what it was made of", () => {
    expect(spellRangeText({ start: "2026-11-27", end: "2026-11-30" })).toBe("27–30 Nov");
    expect(spellRangeText({ start: "2026-11-30", end: "2026-12-01" })).toBe("30 Nov – 1 Dec");
    expect(spellRangeText({ start: "2026-12-07", end: "2026-12-07" })).toBe("7 Dec");
    const spell = { start: "a", end: "b", days: 2, items: [{ date: "a", amount: 1, source: "LEAVE" as const, leaveType: "Sick leave" }, { date: "b", amount: 1, source: "UNAPPROVED" as const, leaveType: null }] };
    expect(spellSourceText(spell)).toBe("Sick leave, Unapproved absence");
  });

  it("lists pattern dates newest first with their reasons", () => {
    expect(patternDateLines([{ date: "2026-11-16", reasons: ["WEEK_START"] }, { date: "2026-11-20", reasons: ["WEEK_END", "NEXT_TO_HOLIDAY"] }])).toEqual([
      "Fri 20 Nov (last day of the working week, next to a holiday)",
      "Mon 16 Nov (first day of the working week)"
    ]);
    expect(patternSummary(3, 4)).toBe("3 of 4 counted days fall around weekends or holidays");
  });
});

describe("the absence people table", () => {
  const rows = [
    row("a", "Asha", { score: 10, spells: 2, days: 2.5, pattern: { flagged: false, matching: 1, total: 3, dates: [] } }),
    row("b", "Ben", { score: 104, spells: 4, days: 6.5 }),
    row("c", "Cara"),
    row("d", "Dev", { score: 10 })
  ];
  it("sorts by score either way, ties by name, missing values always last", () => {
    expect(sortAbsenceRows(rows, "score", "desc").map((r) => r.name)).toEqual(["Ben", "Asha", "Dev", "Cara"]);
    expect(sortAbsenceRows(rows, "score", "asc").map((r) => r.name)).toEqual(["Asha", "Dev", "Ben", "Cara"]);
    expect(sortAbsenceRows(rows, "pattern", "desc").map((r) => r.name)).toEqual(["Asha", "Ben", "Cara", "Dev"]);
    expect(sortAbsenceRows(rows, "name", "desc").map((r) => r.name)).toEqual(["Dev", "Cara", "Ben", "Asha"]);
  });

  it("only a band or a flagged pattern earns attention", () => {
    const out = absenceAttention([
      row("a", "Asha", { score: 104, band: { level: 1, label: "Review" } }),
      row("b", "Ben", { score: 20, band: { level: 0, label: null }, pattern: { flagged: true, matching: 3, total: 4, dates: [{ date: "2026-11-16", reasons: ["WEEK_START"] }] } }),
      row("c", "Cara", { score: 20, band: { level: 0, label: null }, pattern: { flagged: false, matching: 1, total: 4, dates: [] } })
    ]);
    expect([...out.keys()]).toEqual(["a", "b"]);
    expect(out.get("b")).toEqual({ band: null, score: null, pattern: [{ date: "2026-11-16", reasons: ["WEEK_START"] }] });
  });
});

describe("Needs attention with absence insights", () => {
  const person = (userId: string, lateDays: number | null) => ({ userId, avatarUrl: null, designation: null, department: null, managerId: null, siteId: null, lateDays, leaveDays: 0 });
  const rows = [{ userId: "a", name: "Asha" }, { userId: "b", name: "Ben" }, { userId: "c", name: "Cara" }].map((r) => ({ ...r, presenceRate: null, medianPunchMinute: null, driftMinutesPerWeek: null, drifting: false, absentDays: 0 }));

  it("adds people in a band or with a pattern, the higher band first, after unexplained days", () => {
    const absence = [
      row("a", "Asha", { score: 60, band: { level: 1, label: "Review" } }),
      row("b", "Ben", { score: 420, band: { level: 3, label: "Serious" } }),
      row("c", "Cara", { score: 5, band: { level: 0, label: null }, pattern: { flagged: true, matching: 3, total: 3, dates: [{ date: "2026-11-16", reasons: ["WEEK_START"] }] } })
    ];
    const out = attentionRows([], [person("a", 0), person("b", 0), person("c", 0)] as never, rows as never, {}, absence);
    expect(out.map((r) => r.name)).toEqual(["Ben", "Asha", "Cara"]);
    expect(out[0]).toMatchObject({ absenceBand: { level: 3, label: "Serious" }, absenceScore: 420 });
    expect(out[2].patternDates).toHaveLength(1);
    expect(out[2].absenceBand).toBeUndefined();
  });

  it("changes nothing while the insights are off (no rows passed)", () => {
    expect(attentionRows([], [person("a", 0)] as never, rows as never)).toEqual([]);
  });
});

describe("coverage wording", () => {
  const result = (over: Partial<CoverageResult> = {}): CoverageResult =>
    ({
      evaluated: true,
      group: { kind: "DEPARTMENT", label: "Engineering", size: 10 },
      threshold: { percent: 30, people: null },
      days: [
        { date: "2026-12-18", portion: 1, approvedOff: 2.5, pendingOff: 1, wouldBeOff: 3.5, size: 10, over: true, overWithPending: true, names: { approved: ["Asha", "Ben"], pending: ["Cara"] } },
        { date: "2026-12-21", portion: 1, approvedOff: 2, pendingOff: 1, wouldBeOff: 3, size: 10, over: false, overWithPending: true },
        { date: "2026-12-22", portion: 1, approvedOff: 0, pendingOff: 0, wouldBeOff: 1, size: 10, over: false, overWithPending: false }
      ],
      message: null,
      ...over
    }) as CoverageResult;

  it("one line per day over, a softer one when only pending requests push it over, names only when sent", () => {
    expect(coverageLines(result())).toEqual([
      { date: "2026-12-18", text: "3.5 of 10 in Engineering would be off on 18 Dec", names: "Off: Asha, Ben · Asked: Cara", soft: false },
      { date: "2026-12-21", text: "4 of 10 in Engineering would be off on 21 Dec if pending requests are approved too", names: null, soft: true }
    ]);
  });

  it("nothing when the group was not judged or the warning is off", () => {
    expect(coverageLines(result({ evaluated: false, group: null, reason: "GROUP_TOO_SMALL" }))).toEqual([]);
    expect(coverageLines(null)).toEqual([]);
    expect(coverageLines(undefined)).toEqual([]);
  });

  it("words the threshold", () => {
    expect(thresholdText({ percent: 30, people: null })).toBe("more than 30%");
    expect(thresholdText({ percent: 30, people: 1 })).toBe("more than 30% or more than 1 person");
  });

  it("marks calendar days, over or only with pending", () => {
    const marks = calendarCoverageMarks([
      { date: "2026-12-18", groups: [{ label: "Engineering", size: 10, approvedOff: 3.5, pendingOff: 0, over: true, overWithPending: true }] },
      { date: "2026-12-21", groups: [{ label: "Sales", size: 5, approvedOff: 1, pendingOff: 1, over: false, overWithPending: true }] }
    ]);
    expect(marks.get("2026-12-18")).toEqual({ over: true, text: "3.5 of 10 in Engineering are off" });
    expect(marks.get("2026-12-21")).toEqual({ over: false, text: "2 of 5 in Sales would be off if pending requests are approved" });
  });
});

describe("absence insight settings", () => {
  const ok = {
    bradfordReviewThreshold: 50,
    bradfordConcernThreshold: 125,
    bradfordSeriousThreshold: 400,
    bradfordReviewLabel: "Review",
    bradfordConcernLabel: "Concern",
    bradfordSeriousLabel: "Serious",
    coverageWarningEnabled: false,
    coverageThresholdPercent: 30,
    coverageThresholdPeople: null
  };
  it("mirrors the server's save rules", () => {
    expect(absenceSettingsProblem(ok)).toBeNull();
    expect(absenceSettingsProblem({ ...ok, bradfordConcernThreshold: 40 })).toMatch(/must rise/);
    expect(absenceSettingsProblem({ ...ok, bradfordSeriousLabel: "  " })).toMatch(/needs a name/);
    expect(absenceSettingsProblem({ ...ok, bradfordReviewLabel: "<b>" })).toMatch(/plain text/);
    expect(absenceSettingsProblem({ ...ok, coverageWarningEnabled: true, coverageThresholdPercent: null })).toMatch(/needs a share/);
  });
  it("has its own section and readable values", () => {
    expect(settingsSections(false)).toContainEqual({ id: "absence", label: "Absence insights", group: "Attendance" });
    expect(valueText("coverageThresholdPercent", null)).toBe("not used");
    expect(valueText("coverageThresholdPercent", 30)).toBe("30%");
    expect(valueText("coverageGroupBy", "MANAGER")).toBe("manager's team");
    expect(valueText("bradfordEnabled", false)).toBe("off");
  });
});
