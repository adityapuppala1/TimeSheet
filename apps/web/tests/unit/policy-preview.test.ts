import { describe, expect, it } from "vitest";
import { humaniseKey, parsePolicyPreview, settingLabel, settingValueText } from "../../src/lib/policy-preview";

const file = {
  format: "timesphere-hr-policy",
  version: 1,
  attendanceSettings: { attendanceEnabled: true, punchInMode: "ANYWHERE", mysteryKey: 4, note: null },
  leaveSettings: { leaveYearStartMonth: 4, trustExternalApprovals: false },
  leaveTypes: [
    { code: "CL", name: "Casual", annualQuota: 12, accrual: "MONTHLY_PRORATA", carryForwardMax: 0, isPaid: true, scopeGenders: null },
    { code: "ML", name: "Maternity", annualQuota: 182, accrual: "YEARLY_UPFRONT", carryForwardMax: 1, isPaid: true, scopeGenders: ["FEMALE"], grantedPerEvent: true },
    { code: "LOP", name: "Loss of pay", annualQuota: 0, accrual: "YEARLY_UPFRONT", carryForwardMax: 0, isPaid: false, scopeGenders: ["MALE"] }
  ],
  holidayCalendars: [
    {
      name: "India",
      isDefault: true,
      maxOptionalPerYear: 2,
      holidays: [
        { date: "2026-03-04", name: "Holi", isOptional: false },
        { date: "2026-01-26", name: "Republic Day", isOptional: false },
        { date: "2026-03-20", name: "Eid", isOptional: true },
        { date: "bad", name: "Broken" }
      ]
    },
    { name: "Empty", isDefault: false, maxOptionalPerYear: null, holidays: [] }
  ]
};

const parse = (v: unknown) => {
  const r = parsePolicyPreview(typeof v === "string" ? v : JSON.stringify(v));
  if (!r.ok) throw new Error(r.message);
  return r.preview;
};

describe("parsePolicyPreview", () => {
  it("rejects text that is not JSON, without throwing", () => {
    const r = parsePolicyPreview("Email,Name\na@b.c,Ann");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/not valid JSON/);
  });

  it("rejects JSON with the wrong format, arrays and null", () => {
    for (const v of [{ format: "something-else" }, [], null, "text", 4]) {
      const r = parsePolicyPreview(JSON.stringify(v));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/not a policy file/);
    }
  });

  it("reads leave types into readable columns", () => {
    const [cl, ml, lop] = parse(file).leaveTypes;
    expect(cl).toMatchObject({ code: "CL", quota: "12 days", accrual: "Monthly", carryForward: "None", who: "Everyone", perEvent: "No", paid: "Yes" });
    expect(ml).toMatchObject({ accrual: "All at once", carryForward: "1 day", who: "Women only", perEvent: "Yes" });
    expect(lop).toMatchObject({ who: "Men only", paid: "No" });
  });

  it("counts public and optional holidays, and drops undated rows", () => {
    const [india, empty] = parse(file).calendars;
    expect(india).toMatchObject({ name: "India", isDefault: true, publicCount: 2, optionalCount: 1, optionalText: "1 (any 2 a year)" });
    expect(india.months.map((m) => m.key)).toEqual(["2026-01", "2026-03"]);
    expect(india.months[1].items.map((h) => h.name)).toEqual(["Holi", "Eid"]);
    expect(empty).toMatchObject({ publicCount: 0, optionalCount: 0, optionalText: "0", months: [] });
  });

  it("labels known settings, shows unknown keys as themselves, booleans as On/Off", () => {
    const p = parse(file);
    expect(p.attendanceSettings).toEqual([
      { key: "attendanceEnabled", label: "Attendance", value: "On" },
      { key: "punchInMode", label: "Punch-in prompt", value: "ANYWHERE" },
      { key: "mysteryKey", label: "Mystery key", value: "4" },
      { key: "note", label: "Note", value: "Not set" }
    ]);
    expect(p.leaveSettings[1]).toEqual({ key: "trustExternalApprovals", label: "Trust external approvals", value: "Off" });
  });

  it("copes with missing sections", () => {
    expect(parse({ format: "timesphere-hr-policy" })).toMatchObject({ leaveTypes: [], calendars: [], attendanceSettings: [], leaveSettings: [] });
  });

  it("formats setting values", () => {
    expect(settingValueText(["A", "B"])).toBe("A, B");
    expect(settingValueText([])).toBe("None");
    expect(settingValueText({ a: 1 })).toBe("a: 1");
  });

  it("survives 50k nested arrays inside a setting", () => {
    const deep = `{"format":"timesphere-hr-policy","attendanceSettings":{"x":${"[".repeat(50000)}}}`;
    expect(() => parsePolicyPreview(deep)).not.toThrow();
    const nested = JSON.stringify({ format: "timesphere-hr-policy", attendanceSettings: { x: JSON.parse(`${"[".repeat(500)}${"]".repeat(500)}`) } });
    const r = parsePolicyPreview(nested);
    expect(r.ok).toBe(true);
  });

  it("treats 1e999 and string booleans as plain values", () => {
    const p = parse({ format: "timesphere-hr-policy", leaveTypes: [{ code: "A", name: "A", annualQuota: "1e999", carryForwardMax: "x", grantedPerEvent: "false", isPaid: "false" }] });
    expect(p.leaveTypes[0]).toMatchObject({ quota: "0 days", carryForward: "None", perEvent: "No", paid: "Yes" });
  });

  it("caps long lists and counts the rest", () => {
    const types = Array.from({ length: 503 }, (_, i) => ({ code: `T${i}`, name: "t" }));
    const p = parse({ format: "timesphere-hr-policy", leaveTypes: types });
    expect(p.leaveTypes).toHaveLength(500);
    expect(p.omitted.leaveTypes).toBe(3);
  });
});

describe("setting labels", () => {
  it("uses the settings pages' labels", () => {
    expect(settingLabel("aiInsightsManager")).toBe("AI insights for managers");
    expect(settingLabel("locationConsentText")).toBe("Location consent text");
    expect(settingLabel("apiPriority")).toBe("Priority: public API");
    expect(settingLabel("leaveLapseNoticeFirstDays")).toBe("First lapse reminder");
  });
  it("humanises an unknown key instead of printing camelCase", () => {
    expect(humaniseKey("unexplainedDayNudgeEnabled")).toBe("Unexplained day nudge enabled");
    expect(settingLabel("someBrandNewFlag")).toBe("Some brand new flag");
  });
});
