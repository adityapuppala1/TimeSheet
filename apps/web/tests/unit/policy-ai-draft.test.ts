import { describe, expect, it } from "vitest";
import {
  applyConflictChoice,
  conflictPaths,
  fieldSource,
  conflictLabel,
  outgoingDocument,
  sectionOfPath,
  sourceStatus,
  withClientIds,
  flaggedFirst,
  holidayIsFlagged,
  indexSources,
  parseSourcePath,
  removeHoliday,
  removeLeaveType,
  summarise,
  summaryLine,
  typeIsFlagged,
  updateHoliday,
  updateLeaveType,
  valueAtPath,
  type PolicyDraft
} from "../../src/lib/policy-ai-draft";

const draft = (): PolicyDraft => ({
  format: "timesphere-hr-policy",
  version: 1,
  leaveTypes: [{ code: "CL", name: "Casual", annualQuota: 12 }, { code: "SL", name: "Sick", annualQuota: 6, colour: "red", enabled: false, sortOrder: 5 }],
  holidayCalendars: [{ name: "Holidays 2026", holidays: [{ date: "2026-01-26", name: "Republic Day", isOptional: false }, { date: "2026-03-04", name: "Holi", isOptional: true }] }],
  attendanceSettings: { expectedStartMinute: 570 },
  leaveSettings: { leaveYearStartMonth: 1 }
});

describe("parseSourcePath", () => {
  it("reads every path shape", () => {
    expect(parseSourcePath("leaveTypes[CL].annualQuota")).toEqual({ kind: "type", code: "CL", field: "annualQuota" });
    expect(parseSourcePath("leaveTypes[CL]")).toEqual({ kind: "type", code: "CL", field: undefined });
    expect(parseSourcePath("holidayCalendars[Holidays 2026].holidays[2026-01-26]")).toEqual({ kind: "holiday", calendar: "Holidays 2026", date: "2026-01-26" });
    expect(parseSourcePath("holidayCalendars[Holidays 2026].maxOptionalPerYear")).toEqual({ kind: "calendar", name: "Holidays 2026", field: "maxOptionalPerYear" });
    expect(parseSourcePath("leaveSettings.leaveYearStartMonth")).toEqual({ kind: "setting", section: "leaveSettings", key: "leaveYearStartMonth" });
    expect(parseSourcePath("nonsense")).toBeNull();
  });
});

describe("source lookup and flags", () => {
  const index = indexSources([
    { path: "leaveTypes[CL].annualQuota", quote: "12 days", confirmed: true },
    { path: "leaveTypes[SL].annualQuota", quote: null, confirmed: false },
    { path: "holidayCalendars[Holidays 2026].holidays[2026-01-26]", quote: "26 January", confirmed: true },
    { path: "holidayCalendars[Holidays 2026].holidays[2026-03-04]", quote: "Holi", confirmed: false }
  ]);
  it("finds a field source", () => {
    expect(fieldSource(index, "CL", "annualQuota")?.quote).toBe("12 days");
    expect(fieldSource(index, "CL", "carryForwardMax")).toBeUndefined();
  });
  it("flags a type with an unconfirmed value or a conflict", () => {
    expect(typeIsFlagged(index, new Set(), "CL")).toBe(false);
    expect(typeIsFlagged(index, new Set(), "SL")).toBe(true);
    expect(typeIsFlagged(index, conflictPaths([{ path: "leaveTypes[CL].annualQuota", values: [] }]), "CL")).toBe(true);
  });
  it("flags a holiday", () => {
    expect(holidayIsFlagged(index, new Set(), "Holidays 2026", "2026-01-26")).toBe(false);
    expect(holidayIsFlagged(index, new Set(), "Holidays 2026", "2026-03-04")).toBe(true);
  });
  it("sorts flagged first and keeps order otherwise", () => {
    expect(flaggedFirst([1, 2, 3, 4], (n) => n % 2 === 0)).toEqual([2, 4, 1, 3]);
  });
});

describe("applyConflictChoice", () => {
  it("writes a leave type field without touching the original", () => {
    const d = draft();
    const next = applyConflictChoice(d, "leaveTypes[CL].annualQuota", 10);
    expect(next.leaveTypes[0].annualQuota).toBe(10);
    expect(d.leaveTypes[0].annualQuota).toBe(12);
  });
  it("writes a setting and a holiday", () => {
    const d = draft();
    expect(applyConflictChoice(d, "leaveSettings.leaveYearStartMonth", 4).leaveSettings.leaveYearStartMonth).toBe(4);
    const h = applyConflictChoice(d, "holidayCalendars[Holidays 2026].holidays[2026-03-04]", { name: "Holi day", isOptional: false });
    expect(h.holidayCalendars[0].holidays[1]).toEqual({ date: "2026-03-04", name: "Holi day", isOptional: false });
  });
  it("ignores an unknown path or a missing target", () => {
    const d = draft();
    expect(applyConflictChoice(d, "bogus", 1)).toBe(d);
    expect(applyConflictChoice(d, "leaveTypes[ZZ].annualQuota", 1)).toBe(d);
  });
});

describe("outgoingDocument", () => {
  it("sends an existing type without colour, enabled or sortOrder, and strips client fields", () => {
    const d = draft();
    const sent = outgoingDocument(withClientIds(d));
    expect(sent).toEqual(d);
    expect(sent.leaveTypes[0]).not.toHaveProperty("colour");
    expect(sent.leaveTypes[0]).not.toHaveProperty("enabled");
    expect(sent.leaveTypes[0]).not.toHaveProperty("sortOrder");
    expect(JSON.stringify(sent)).not.toMatch(/uid|origDate/);
  });
  it("keeps keys the server set on a new type", () => {
    const d = draft();
    d.leaveTypes.push({ code: "NEW", colour: "primary", enabled: true, sortOrder: 30, requiresDocumentAfterDays: null });
    expect(outgoingDocument(withClientIds(d)).leaveTypes[2]).toEqual(d.leaveTypes[2]);
  });
});

describe("holiday client ids", () => {
  it("keeps source lookups working after the date is edited", () => {
    const d = withClientIds(draft());
    const edited = updateHoliday(d, "Holidays 2026", 1, { date: "2026-03-05" });
    expect(edited.holidayCalendars[0].holidays[1].uid).toBe(d.holidayCalendars[0].holidays[1].uid);
    expect(valueAtPath(edited, "holidayCalendars[Holidays 2026].holidays[2026-03-04]")).toEqual({ name: "Holi", isOptional: true });
    const next = applyConflictChoice(edited, "holidayCalendars[Holidays 2026].holidays[2026-03-04]", { name: "Holi day", isOptional: false });
    expect(next.holidayCalendars[0].holidays[1]).toMatchObject({ date: "2026-03-05", name: "Holi day" });
  });
});

describe("labels and sections", () => {
  it("words a path", () => {
    expect(conflictLabel("leaveTypes[CL].annualQuota", { ...draft(), leaveTypes: [{ code: "CL", name: "Casual Leave" }] })).toBe("Casual Leave (CL): days per year");
    expect(conflictLabel("bogus")).toBe("bogus");
    expect(sectionOfPath("leaveTypes[CL].annualQuota")).toBe("types");
    expect(sectionOfPath("leaveSettings.x")).toBe("settings");
    expect(sectionOfPath("holidayCalendars[A].holidays[2026-01-01]")).toBe("calendars");
  });
  it("reads the three-state status", () => {
    expect(sourceStatus({ path: "a", quote: null, confirmed: false, status: "inferred" })).toBe("inferred");
    expect(sourceStatus({ path: "a", quote: null, confirmed: true })).toBe("confirmed");
  });
});

describe("edits", () => {
  it("updates and removes a leave type", () => {
    expect(updateLeaveType(draft(), 0, { annualQuota: 8 }).leaveTypes[0].annualQuota).toBe(8);
    expect(removeLeaveType(draft(), 0).leaveTypes.map((t) => t.code)).toEqual(["SL"]);
  });
  it("updates and removes a holiday by index", () => {
    expect(updateHoliday(draft(), "Holidays 2026", 0, { name: "R Day" }).holidayCalendars[0].holidays[0].name).toBe("R Day");
    expect(removeHoliday(draft(), "Holidays 2026", 0).holidayCalendars[0].holidays).toHaveLength(1);
  });
});

describe("summary", () => {
  it("counts and words the line", () => {
    const s = summarise({
      draft: draft(),
      sources: [{ path: "a", quote: null, confirmed: false }, { path: "b", quote: "x", confirmed: true }],
      notFound: ["Probation period"],
      conflicts: [{ path: "x", values: [] }]
    });
    expect(s).toMatchObject({ leaveTypes: 2, calendars: 1, holidays: 2, settings: 2, notConfirmed: 1, notFound: 1, conflicts: 1 });
    expect(summaryLine(s)).toBe("2 leave types, 1 calendar with 2 holidays, 2 settings · 1 not confirmed · 1 not found · 1 conflict");
  });
  it("omits zero flags", () => {
    const s = summarise({ draft: draft(), sources: [], notFound: [], conflicts: [] });
    expect(summaryLine(s)).toBe("2 leave types, 1 calendar with 2 holidays, 2 settings");
  });
});

describe("valueAtPath", () => {
  it("reads each kind", () => {
    const d = draft();
    expect(valueAtPath(d, "leaveTypes[CL].annualQuota")).toBe(12);
    expect(valueAtPath(d, "leaveSettings.leaveYearStartMonth")).toBe(1);
    expect(valueAtPath(d, "holidayCalendars[Holidays 2026].holidays[2026-03-04]")).toEqual({ name: "Holi", isOptional: true });
    expect(valueAtPath(d, "nope")).toBeUndefined();
  });
});
