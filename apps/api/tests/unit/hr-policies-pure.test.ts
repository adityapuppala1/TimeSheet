/**
 * 7.6 HR policies: the pure rules behind work from home, the leave notice rule, calendar-day leave,
 * probation dates, exit encashment and the import/export row checks. No database: prisma is mocked
 * empty so importing the services never connects.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));

import { dayKeysOf, quarterBounds, quarterOf, quartersIn, quotaVerdict, remainingDays, sharedDays, wfhEligible, wfhModes, wfhWorkingDays } from "../../src/services/wfh-calc.js";
import { countLeaveDays, encashableSplit, noticeVerdict, noticeWorkingDays, purposeList } from "../../src/services/leave-calc.js";
import { defaultProbationEnd, probationState } from "../../src/services/probation.service.js";
import { balanceRowProblems, finishTransfer, peopleIndexOf, readTable, recordRowProblems, typeNameClash } from "../../src/services/data-transfer.service.js";
import { LIABILITY_NOTES, leaversOf, liabilityNotesFor } from "../../src/services/leave-liability.service.js";

const MON_FRI = [1, 2, 3, 4, 5];
const noHoliday = () => false;

describe("work-from-home quarters and quota", () => {
  it("names quarters and their bounds", () => {
    expect(quarterOf("2026-12-13")).toBe("2026-Q4");
    expect(quarterOf("2026-01-01")).toBe("2026-Q1");
    expect(quarterBounds("2026-Q1")).toEqual({ from: "2026-01-01", to: "2026-03-31" });
    expect(quarterBounds("2026-Q4")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(quartersIn("2026-03-30", "2026-04-02")).toEqual(["2026-Q1", "2026-Q2"]);
    expect(quartersIn("2026-05-01", "2026-05-05")).toEqual(["2026-Q2"]);
  });

  it("only the configured work modes get the quota; no mode recorded counts as office", () => {
    expect(wfhModes(null)).toEqual(["OFFICE"]);
    expect(wfhModes(["REMOTE", "nonsense", "REMOTE"])).toEqual(["REMOTE"]);
    expect(wfhEligible(null, ["OFFICE"])).toBe(true);
    expect(wfhEligible("REMOTE", ["OFFICE"])).toBe(false);
    expect(wfhEligible("HYBRID", ["OFFICE", "HYBRID"])).toBe(true);
  });

  it("counts working days only (Fri 11 Dec to Mon 14 Dec 2026 is two days)", () => {
    expect(wfhWorkingDays("2026-12-11", "2026-12-14", { workingDays: MON_FRI, isHoliday: noHoliday })).toEqual(["2026-12-11", "2026-12-14"]);
    expect(wfhWorkingDays("2026-12-11", "2026-12-14", { workingDays: MON_FRI, isHoliday: (d) => d === "2026-12-14" })).toEqual(["2026-12-11"]);
  });

  it("refuses or flags a request over the quarter's quota, pending days included", () => {
    const facts = { quota: 6, approved: 4, pending: 1 };
    expect(remainingDays(facts)).toBe(1);
    expect(quotaVerdict(facts, 1, "BLOCK", "2026-Q4")).toEqual({ ok: true, overQuota: false });
    const refused = quotaVerdict(facts, 2, "BLOCK", "2026-Q4");
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain("Only 1");
    expect(quotaVerdict(facts, 2, "ALLOW_FLAGGED", "2026-Q4")).toEqual({ ok: true, overQuota: true });
    const used = quotaVerdict({ quota: 6, approved: 6, pending: 0 }, 1, "BLOCK", "2026-Q4");
    if (!used.ok) expect(used.message).toContain("used your 6");
    expect(remainingDays({ quota: 6, approved: 8, pending: 0 })).toBe(0);
  });

  it("reads stored day lists defensively", () => {
    expect(dayKeysOf(["2026-12-11", 5, "x", "2026-12-14"])).toEqual(["2026-12-11", "2026-12-14"]);
    expect(dayKeysOf(null)).toEqual([]);
    expect(sharedDays(["2026-12-11", "2026-12-14"], ["2026-12-14"])).toEqual(["2026-12-14"]);
  });
});

describe("the leave notice rule and purposes", () => {
  const TYPE = {
    name: "Earned leave",
    minNoticeWorkingDays: 3,
    shortNoticeRule: "BLOCK" as const,
    purposes: [
      { label: "Sick", unplanned: true },
      { label: "Vacation", unplanned: false }
    ]
  };

  it("counts working days strictly between today and the start", () => {
    // Sun 13 Dec → Thu 17 Dec: Mon, Tue, Wed.
    expect(noticeWorkingDays("2026-12-13", "2026-12-17", { workingDays: MON_FRI, isHoliday: noHoliday })).toBe(3);
    expect(noticeWorkingDays("2026-12-13", "2026-12-14", { workingDays: MON_FRI, isHoliday: noHoliday })).toBe(0);
  });

  it("needs a purpose when the type lists them", () => {
    const v = noticeVerdict(TYPE, null, 10);
    expect(v).toMatchObject({ ok: false, code: "LEAVE_PURPOSE_REQUIRED" });
  });

  it("exempts unplanned purposes, blocks or warns on short notice otherwise", () => {
    expect(noticeVerdict(TYPE, "sick", 0)).toMatchObject({ ok: true, shortNotice: false, purpose: "Sick" });
    const blocked = noticeVerdict(TYPE, "Vacation", 2);
    expect(blocked).toMatchObject({ ok: false, code: "LEAVE_SHORT_NOTICE" });
    if (!blocked.ok) expect(blocked.message).toContain("sick");
    expect(noticeVerdict({ ...TYPE, shortNoticeRule: "WARN" }, "Vacation", 2)).toMatchObject({ ok: true, shortNotice: true, noticeDays: 2 });
    expect(noticeVerdict(TYPE, "Vacation", 3)).toMatchObject({ ok: true, shortNotice: false, noticeDays: 3 });
  });

  it("a type without a notice rule or purposes is never short", () => {
    expect(noticeVerdict({ name: "Bereavement", minNoticeWorkingDays: null, shortNoticeRule: "BLOCK", purposes: null }, undefined, 0)).toEqual({
      ok: true,
      shortNotice: false,
      noticeDays: null,
      purpose: null
    });
  });

  it("cleans stored purposes: no blanks, no duplicates", () => {
    expect(purposeList([{ label: " Sick ", unplanned: 1 }, { label: "sick" }, { label: "" }, "junk"])).toEqual([{ label: "Sick", unplanned: true }]);
    expect(purposeList("nope")).toEqual([]);
  });
});

describe("calendar-day leave (maternity)", () => {
  const span = { startDate: "2026-12-11", endDate: "2026-12-14", startHalf: "FULL" as const, endHalf: "FULL" as const };
  it("counts the weekend inside the span only for a calendar-day type", () => {
    expect(countLeaveDays(span, { workingDays: MON_FRI, isHoliday: noHoliday })).toBe(2);
    expect(countLeaveDays(span, { workingDays: MON_FRI, isHoliday: noHoliday, calendarDays: true })).toBe(4);
  });
});

describe("probation dates", () => {
  it("ends the day before the same date N months on, clamped to short months", () => {
    expect(defaultProbationEnd("2026-01-15", 3)).toBe("2026-04-14");
    expect(defaultProbationEnd("2026-11-30", 3)).toBe("2027-02-27");
    expect(defaultProbationEnd("2026-01-31", 1)).toBe("2026-02-27");
  });

  it("is due inside the reminder window, overdue after the end, confirmed once confirmed", () => {
    const facts = { joinDate: "2026-09-15", probationEndDate: null, confirmedAt: null };
    expect(probationState(facts, 3, "2026-12-13", 14)).toMatchObject({ endDate: "2026-12-14", status: "DUE", extended: false });
    expect(probationState(facts, 3, "2026-11-01", 14).status).toBe("ON_PROBATION");
    expect(probationState(facts, 3, "2026-12-20", 14).status).toBe("OVERDUE");
    expect(probationState({ ...facts, confirmedAt: "2026-12-10" }, 3, "2026-12-20", 14).status).toBe("CONFIRMED");
    expect(probationState({ joinDate: null, probationEndDate: null, confirmedAt: null }, 3, "2026-12-20", 14).status).toBe("UNKNOWN");
    expect(probationState({ ...facts, probationEndDate: "2027-01-14" }, 3, "2026-12-13", 14)).toMatchObject({ extended: true, status: "ON_PROBATION" });
  });

  it("treats a long-past, never-tracked probation as settled, not overdue", () => {
    const veteran = { joinDate: "2016-12-11", probationEndDate: null, confirmedAt: null };
    expect(probationState(veteran, 3, "2026-12-13", 14)).toMatchObject({ status: "OVERDUE", settled: true });
    // Recently overdue, or an end set by hand, still needs a decision.
    expect(probationState({ joinDate: "2026-08-01", probationEndDate: null, confirmedAt: null }, 3, "2026-12-13", 14).settled).toBe(false);
    expect(probationState({ ...veteran, probationEndDate: "2017-03-10" }, 3, "2026-12-13", 14).settled).toBe(false);
  });
});

describe("exit encashment", () => {
  it("pays encashable types in order up to the cap, never a negative balance", () => {
    expect(
      encashableSplit(
        [
          { available: 5, encashable: true },
          { available: 3, encashable: false },
          { available: 10, encashable: true }
        ],
        8
      )
    ).toEqual([5, null, 3]);
    expect(encashableSplit([{ available: -2, encashable: true }], 8)).toEqual([0]);
    expect(encashableSplit([{ available: 2.5, encashable: true }], 8)).toEqual([2.5]);
  });

  it("states the cap in the notes only when encashment is set up", () => {
    expect(liabilityNotesFor({ encashCap: null })).toBe(LIABILITY_NOTES);
    const notes = liabilityNotesFor({ encashCap: 8 });
    expect(notes.some((n) => n.includes("up to 8 days"))).toBe(true);
    expect(notes.some((n) => n.startsWith("Exit encashment is not set up"))).toBe(false);
  });

  it("lists recent and upcoming leavers, soonest first", () => {
    const base = { userId: "", name: "", department: null, manager: null, site: null, asOf: "2026-12-13", today: "2026-12-13", leaveYear: 2026, yearEnd: "2026-12-31", types: [], totalLapse: 0, lastDayToStart: null, encashable: 4 };
    const rows = leaversOf([
      { ...base, userId: "a", name: "A", lastWorkingDate: "2027-01-10" },
      { ...base, userId: "b", name: "B", lastWorkingDate: "2026-12-20" },
      { ...base, userId: "c", name: "C", lastWorkingDate: "2026-10-01" },
      { ...base, userId: "d", name: "D", lastWorkingDate: null }
    ]);
    expect(rows.map((r) => r.userId)).toEqual(["b", "a"]);
  });
});

describe("import rows", () => {
  const people = [
    { id: "1", name: "Asha Rao", email: "asha@example.com", employeeCode: "E1", holidayCalendarId: null },
    { id: "2", name: "Ravi Kumar", email: "ravi1@example.com", employeeCode: "E2", holidayCalendarId: null },
    { id: "3", name: "Ravi Kumar", email: "ravi2@example.com", employeeCode: null, holidayCalendarId: null }
  ];

  it("matches by email, then employee code, then a name only one person has", () => {
    const index = peopleIndexOf(people);
    expect(index.find("ASHA@example.com", "", "").person?.id).toBe("1");
    expect(index.find("", "e2", "").person?.id).toBe("2");
    expect(index.find("", "", "  asha   rao ").person?.id).toBe("1");
    expect(index.find("", "", "Ravi Kumar")).toMatchObject({ person: null, problem: expect.stringContaining("2 people") });
    expect(index.find("nobody@example.com", "", "")).toMatchObject({ person: null });
    expect(index.find("", "", "")).toMatchObject({ person: null, problem: expect.stringContaining("names no person") });
  });

  it("reads headers loosely and skips blank lines", () => {
    const rows = readTable("\uFEFFEMPLOYEE_CODE,leave type,Balance\nE1,EL,12.5\n,,\nE2,BL,3\n", { code: ["Employee code"], type: ["Leave type"], balance: ["Balance"] });
    expect(rows.map((r) => [r.line, r.get("code"), r.get("type"), r.get("balance")])).toEqual([
      [2, "E1", "EL", "12.5"],
      [3, "E2", "BL", "3"]
    ]);
    expect(rows[0].get("missing")).toBe("");
  });

  it("checks balances and leave record lines", () => {
    expect(balanceRowProblems("12.5", "")).toEqual([]);
    expect(balanceRowProblems("", "")).toHaveLength(1);
    expect(balanceRowProblems("1.234", "")).toEqual(["Balance can have at most two decimals."]);
    expect(balanceRowProblems("5", "26")).toHaveLength(1);
    expect(recordRowProblems("2026-12-14", "2026-12-15", "FULL", "FULL")).toEqual([]);
    expect(recordRowProblems("2026-12-15", "2026-12-14", "FULL", "FULL")).toEqual(["End date is before the start date."]);
    expect(recordRowProblems("2026-02-30", "2026-03-01", "FULL", "MORNING")).toHaveLength(2);
  });

  it("refuses a leave type code that means a different type here", () => {
    expect(typeNameClash(undefined, "Paternity leave")).toBeNull();
    expect(typeNameClash("Earned leave", "earned LEAVE ")).toBeNull();
    expect(typeNameClash("Privilege leave", "Paternity leave")).toContain("Privilege leave");
  });

  it("counts applied, unchanged, skipped and failed rows", () => {
    const r = finishTransfer("holidays", true, [
      { line: 2, subject: "", action: "CREATE", detail: "", errors: [] },
      { line: 3, subject: "", action: "UNCHANGED", detail: "", errors: [] },
      { line: 4, subject: "", action: "SKIP", detail: "", errors: [] },
      { line: 5, subject: "", action: "SKIP", detail: "", errors: ["bad"] }
    ]);
    expect(r.counts).toEqual({ total: 4, applied: 1, unchanged: 1, skipped: 1, errors: 1 });
  });
});
