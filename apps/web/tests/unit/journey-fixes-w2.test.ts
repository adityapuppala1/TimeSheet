// @vitest-environment jsdom
/** Journey fixes, half W2: the small rules behind what each screen shows. Invented data only. */
import { describe, expect, it } from "vitest";
import { ClipboardList, Wallet } from "lucide-react";
import { nextYearPart } from "../../src/components/attendance/NextYearLeave";
import { withPreview } from "../../src/components/attendance/LeaveScreens";
import { dayKey, localDay, nextDay, onDay, timeSpan } from "../../src/components/phone/change/calendar";
import { formatDayMonth } from "../../src/lib/format";
import { withPayslips } from "../../src/components/phone/me/MeParts";
import { selfSubmitBlocked } from "../../src/components/performance/HrSelfReview";
import { changeWords, humanizeChange, riskAssessed } from "../../src/lib/change-visuals";
import { exitNextStep } from "../../src/lib/hr-offboarding";
import { sentBackBy } from "../../src/pages/ExpenseClaim";
import { movesOffered } from "../../src/utils/change-runbook";

describe("sent-back expense claim", () => {
  const mira = { id: "u-mira", name: "Mira Test", avatarUrl: null };
  it("names who sent it back, from the claim or from the rejected approval step", () => {
    const returned = { by: mira, note: "Add the receipt" };
    expect(sentBackBy({ status: "DRAFT", returned, approval: null } as never)).toEqual(returned);
    const approval = { steps: [{ status: "REJECTED", note: "Wrong month", person: mira }] };
    expect(sentBackBy({ status: "REJECTED", returned: null, approval } as never)).toEqual({ by: mira, note: "Wrong month" });
    expect(sentBackBy({ status: "DRAFT", returned: null, approval } as never)).toBeNull();
  });
});

describe("change moves", () => {
  // The server's rule: changes:write, and change manager, requester or implementer. An approver alone may not.
  it.each([
    ["requester", true, false, true, 1],
    ["requester of a frozen change", false, true, true, 1],
    ["implementer", true, false, true, 1],
    ["approver only", false, false, true, 0],
    ["change manager", true, false, true, 1],
    ["nobody", false, false, true, 0],
    ["party without changes:write", true, true, false, 0]
  ])("%s", (_who, canEdit, isParty, canWrite, count) => {
    expect(movesOffered({ canEdit }, isParty, canWrite, ["SUBMITTED"])).toHaveLength(count);
  });
  it("words the review state and an unassessed risk plainly", () => {
    expect(humanizeChange("PIR")).toBe("Review after the change");
    expect(changeWords("Before this change can move to pir it needs: an outcome")).toContain("move to the review after the change it needs");
    expect(riskAssessed({ riskScore: 0, riskInputs: {} })).toBe(false);
    expect(riskAssessed({ riskScore: 0, riskInputs: { a: 1 } })).toBe(true);
    expect(riskAssessed({ riskScore: 10, state: "DRAFT", blockingForSubmit: ["Risk assessment is not finished"] })).toBe(false);
  });
});

describe("change calendar days", () => {
  it("uses the reader's own days and times", () => {
    const day = localDay(0);
    const at = (h: number, plus = 0) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + plus, h, 30).toISOString();
    expect(dayKey(new Date(at(0)))).toBe(dayKey(day));
    expect(nextDay(day)).toBe(localDay(1).getTime());
    expect(onDay(at(0), at(1), day)).toBe(true);
    expect(onDay(at(0, 1), at(1, 1), day)).toBe(false);
    expect(timeSpan(at(9), at(10))).toBe("09:30 – 10:30");
    expect(timeSpan(at(23), at(1, 1))).toContain(formatDayMonth(localDay(1)));
  });
});

describe("leave, payslips, reviews and exits", () => {
  it("shows the previewed balance for the chosen leave type", () => {
    const now = new Map([["annual", 12]]);
    expect(withPreview(now, "annual", 18).get("annual")).toBe(18);
    expect(withPreview(now, "annual", undefined)).toBe(now);
    expect(withPreview(now, "annual", 18, true)).toBe(now);
  });
  it("words next year's balance before any days are added", () => {
    const b = { leaveType: { name: "Annual leave" }, accrued: 0, carriedForward: 0, adjusted: 0, available: -5, used: 0, pending: 5 };
    expect(nextYearPart({ ...b, projectedYearEnd: 20 } as never)).toBe("Annual leave 5 days booked, 20 to spare by the end of that year");
    expect(nextYearPart({ ...b, projectedYearEnd: 0 } as never)).toBe("Annual leave 5 days booked, none added for that year yet");
    expect(nextYearPart({ ...b, accrued: 20, available: 15 } as never)).toBe("Annual leave 15 of 20 days left");
  });
  it("Me says Payslips, only where salary is on", () => {
    const work = { to: "/app/work", label: "Work", icon: ClipboardList };
    expect(withPayslips([work], false)).toEqual([work]);
    expect(withPayslips([work], true).map((i) => i.label)).toEqual(["Work", "Payslips"]);
    expect(withPayslips([{ to: "/app/my-salary", label: "My salary", icon: Wallet }], true).map((i) => i.label)).toEqual(["Payslips"]);
  });
  it("says why a self review cannot be submitted yet", () => {
    const entry = (status: string, changes: unknown[] = []) => ({ cycle: { phases: { GOALS: {} } }, goalsLeftOut: false, sheet: { status, changes } }) as never;
    expect(selfSubmitBlocked(entry("SUBMITTED"))).toBe("You can submit once your goals are approved.");
    expect(selfSubmitBlocked(entry("APPROVED", [{ status: "PENDING" }]))).toContain("change to your goals");
    expect(selfSubmitBlocked(entry("APPROVED"))).toBeNull();
  });
  it("does not say Accept is next while a notice waiver waits", () => {
    const can = { accept: true, handOffFnf: false, requestFnfSignoff: false, interview: false };
    expect(exitNextStep({ status: "SUBMITTED", interview: null, pendingRequestKind: "NOTICE_WAIVE" }, can)?.key).toBe("wait");
    expect(exitNextStep({ status: "SUBMITTED", interview: null, pendingRequestKind: null }, can)?.key).toBe("accept");
  });
});
