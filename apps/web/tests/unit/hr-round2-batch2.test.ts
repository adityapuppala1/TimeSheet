import { describe, expect, it } from "vitest";
import type { HrProfileView } from "@timesheet/shared";
import { exitLifecycle } from "../../src/lib/hr-offboarding";
import { pendingByTab, profileCompleteness, tenureLabel } from "../../src/lib/hr-profile";
import { joinerKpis, nextBlocker } from "../../src/lib/hr-pre-joiners";

const progress = (done: number, total: number, overdue = 0) => ({ runId: "r", progress: { done, total, overdue } });
const sens = (masked: string | null, pending = false) => ({ masked, pending });
const view = (over: Partial<HrProfileView> = {}): HrProfileView =>
  ({
    personalEmail: null,
    currentAddress: null,
    permanentAddress: null,
    emergencyContacts: [],
    bloodGroup: null,
    maritalStatus: null,
    nationality: null,
    sensitive: { legalName: sens("A"), dateOfBirth: sens(null, true), pan: sens(null), aadhaarLast4: sens(null), uan: sens(null), bank: sens(null, true) },
    ...over
  }) as HrProfileView;

describe("nextBlocker and joinerKpis", () => {
  it("ranks overdue above documents above tasks left", () => {
    const base = { status: "ACCEPTED", joinState: "upcoming" } as const;
    expect(nextBlocker({ ...base, checklist: null, documentsToCheck: 0 })?.text).toBe("No checklist yet");
    expect(nextBlocker({ ...base, checklist: progress(1, 5, 2), documentsToCheck: 3 })?.text).toBe("2 tasks overdue");
    expect(nextBlocker({ ...base, checklist: progress(1, 5), documentsToCheck: 1 })?.text).toBe("1 document to check");
    expect(nextBlocker({ ...base, checklist: progress(4, 5), documentsToCheck: 0 })?.text).toBe("1 task left");
    expect(nextBlocker({ ...base, checklist: progress(5, 5), documentsToCheck: 0 })?.tone).toBe("success");
    expect(nextBlocker({ status: "JOINED", joinState: "past", checklist: null, documentsToCheck: 0 })).toBeNull();
  });
  it("counts the strip from the rows", () => {
    const k = joinerKpis([
      { joinState: "upcoming", daysToJoin: 3, checklist: progress(0, 4, 1), documentsToCheck: 2 },
      { joinState: "upcoming", daysToJoin: 30, checklist: null, documentsToCheck: 0 },
      { joinState: "past", daysToJoin: -2, checklist: null, documentsToCheck: 1 }
    ]);
    expect(k).toEqual({ joiningThisWeek: 1, overdueTasks: 1, noChecklist: 2, documentsToCheck: 3 });
  });
});

describe("profile helpers", () => {
  it("measures completeness and names what is missing", () => {
    const c = profileCompleteness(view());
    expect(c).toMatchObject({ done: 1, total: 13 });
    expect(c.missing[0]).toBe("Personal email");
  });
  it("counts waiting requests per tab", () => {
    expect(pendingByTab(view())).toEqual({ personal: 1, "bank-ids": 1 });
  });
  it("words tenure", () => {
    const now = new Date("2026-12-18T00:00:00Z");
    expect(tenureLabel("2023-10-01", now)).toBe("3 years 2 months");
    expect(tenureLabel("2026-12-01", now)).toBe("New this month");
    expect(tenureLabel(null, now)).toBeNull();
  });
});

describe("exitLifecycle", () => {
  it("walks submitted to last day and hides for withdrawn", () => {
    const e = { submittedOn: "2026-12-01", lastWorkingDate: null, interview: null, fnfStatus: "PENDING" } as const;
    expect(exitLifecycle({ ...e, status: "SUBMITTED" })?.current).toBe(1);
    expect(exitLifecycle({ ...e, status: "ACCEPTED" })?.current).toBe(2);
    expect(exitLifecycle({ ...e, status: "COMPLETED", fnfStatus: "SIGNED_OFF", interview: {} as never })?.current).toBe(5);
    expect(exitLifecycle({ ...e, status: "WITHDRAWN" })).toBeNull();
  });
});
