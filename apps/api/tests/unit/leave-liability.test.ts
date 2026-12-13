/**
 * Leave liability, balance forecast and the lapse report (leave-forecast.ts, leave-liability.service.ts)
 * against the in-memory tenant of the leave tests (tests/helpers/leave-world.ts).
 *
 * Covered: the pure forecast (mid-year joiner on monthly accrual, a cap smaller and larger than the
 * balance, a type where nothing carries, the rules the product does NOT have, pending vs approved
 * future leave, an April leave year, half days and the last day to start), agreement with the balance
 * screen (getBalances), a person on each side of the leave-year boundary by timezone, who sees what,
 * minGroupSize suppression, feature off = nothing, the CSV's formula guard, the notices (once per lead
 * time, the hour gate, the email toggles, no audit BCC, nothing when nothing lapses) and that NO code
 * path in this round writes a ledger row.
 *
 * The SMTP layer (mail.service.ts#sendMail) is mocked: nothing here can send real mail.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

type Row = Record<string, any>;

let world: LeaveWorld = emptyWorld();
let client: Record<string, any> = fakePrisma(world);
let mailSettings: Record<string, unknown> = {};

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async () => true,
  getPlanningEntitlements: async () => ({ attendanceEnabled: true, leaveManagementEnabled: true })
}));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/audit.service.js", () => ({
  // Never asserted on in this file: the liability report writes no audit rows worth checking.
  audit: async () => undefined
}));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({ tenantBaseUrl: () => "https://acme.timesphere.test" }));

const { sendMail } = await import("../../src/services/mail.service.js");
const fc = await import("../../src/services/leave-forecast.js");
const svc = await import("../../src/services/leave-liability.service.js");
const { getBalances } = await import("../../src/services/leave.service.js");
const { emptyBalanceFacts } = await import("../../src/services/leave-calc.js");

// Friday 2026-12-11, noon UTC: 20 days before a January leave year ends.
const NOW = new Date("2026-12-11T12:00:00Z");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const mailCalls = () => vi.mocked(sendMail).mock.calls.map((c) => c[0] as any);
const ADMIN = { id: "admin", role: "ADMIN" };
const MGR = { id: "mgr", role: "MANAGER" };
const EMP = { id: "emp", role: "EMPLOYEE" };

function clientFor(w: LeaveWorld): Record<string, any> {
  const c = fakePrisma(w) as Record<string, any>;
  c.notification = { create: async ({ data }: { data: Row }) => w.notifications.push({ ...data, createdAt: new Date() }) };
  c.globalNotificationSettings = {
    upsert: async () => ({ id: "global", emailRoleMutes: null, bccSuperAdminOnAllEmails: true, ...mailSettings }),
    findUnique: async () => ({ id: "global", ...mailSettings })
  };
  c.emailTemplate = { findUnique: async () => null };
  return c;
}

const person = (w: LeaveWorld, id: string, extra: Row = {}) => addUser(w, { id, name: `${id} Person`, userRoles: [], timezone: "UTC", department: "Engineering", ...extra });

function reset(settings: Row = {}) {
  world = emptyWorld();
  world.attendanceInsightDismissal = [];
  world.sites = [{ id: "site-hq", name: "Head office" }];
  Object.assign(world.settings, { leaveEnabled: true, leaveLiabilityEnabled: true, leaveLapseNoticeFirstDays: 60, leaveLapseNoticeSecondDays: 30, minGroupSize: 3, payrollLockEnabled: false, ...settings });
  client = clientFor(world);
  mailSettings = { emailLeaveLapseWarning: true, emailLeaveLapseDigest: false, emailLeaveLapseSummary: false };
  vi.mocked(sendMail).mockReset().mockResolvedValue({ ok: true, status: "SENT" } as never);
  person(world, "super", { role: "SUPER_ADMIN" });
  person(world, "admin", { role: "ADMIN" });
  person(world, "mgr", { role: "MANAGER" });
  person(world, "emp", { managerId: "mgr", siteId: "site-hq" });
  person(world, "emp2", { managerId: "mgr" });
  person(world, "peer", { managerId: "other", department: "Sales" });
  // PL: 12 a year, up to 5 carry. CL: 6 a year, nothing carries.
  addType(world, { code: "PL", name: "Privilege leave", annualQuota: 12, carryForwardMax: 5 });
  addType(world, { code: "CL", name: "Casual leave", annualQuota: 6, carryForwardMax: 0 });
  for (const u of world.users) {
    credit(world, u.id, "type-PL", 2026, 12, "ACCRUAL", `ACCRUAL:${u.id}:type-PL:2026-01`);
    credit(world, u.id, "type-CL", 2026, 6, "ACCRUAL", `ACCRUAL:${u.id}:type-CL:2026-01`);
  }
}

/** emp2 has used everything: nothing of theirs lapses. */
function spendAll(userId: string) {
  credit(world, userId, "type-PL", 2026, -12, "DEBIT", `DEBIT:x-${userId}-pl`);
  credit(world, userId, "type-CL", 2026, -6, "DEBIT", `DEBIT:x-${userId}-cl`);
}

beforeEach(() => reset());

/* ------------------------------------------------------------------ *
 * Pure forecast
 * ------------------------------------------------------------------ */

const TYPE = { id: "t", code: "PL", name: "Privilege leave", annualQuota: 12, accrual: "YEARLY_UPFRONT" as const, carryForwardMax: 5, allowNegative: false, isPaid: true };

function input(extra: Partial<Parameters<typeof fc.forecastType>[0]> = {}): Parameters<typeof fc.forecastType>[0] {
  return { type: TYPE, facts: emptyBalanceFacts(), leaveYear: 2026, startMonth: 1, asOf: "2026-09-10", today: "2026-09-10", joinedKey: "2020-01-01", pendingDays: 0, scheduledDays: 0, ...extra };
}

describe("the forecast (pure)", () => {
  it("a mid-year joiner on monthly accrual: accrued to date, still to come, and the split at year end", () => {
    const r = fc.forecastType(input({ type: { ...TYPE, accrual: "MONTHLY_PRORATA", carryForwardMax: 2 }, joinedKey: "2026-07-15" }));
    expect(r.accruedToDate).toBe(3); // July, August, September
    expect(r.projectedAccrual).toBe(3); // October to December
    expect(r.projectedYearEnd).toBe(6);
    expect(r).toMatchObject({ carryForward: 2, lapse: 4 });
    expect(r.monthly.map((m) => m.month)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(r.monthly.at(-1)).toMatchObject({ accrued: 6, available: 6, wouldLapse: 4 });
  });

  it("a cap smaller than the balance carries the cap; a larger cap carries everything", () => {
    const facts = { ...emptyBalanceFacts(), ledgerSum: 12, accrued: 12 };
    expect(fc.forecastType(input({ facts }))).toMatchObject({ projectedYearEnd: 12, carryForward: 5, lapse: 7, carryRule: { kind: "CAP", max: 5 } });
    expect(fc.forecastType(input({ facts, type: { ...TYPE, carryForwardMax: 20 } }))).toMatchObject({ carryForward: 12, lapse: 0 });
  });

  it("a type where nothing carries lapses in full; the rules the product lacks are reported as 'no rule'", () => {
    const r = fc.forecastType(input({ facts: { ...emptyBalanceFacts(), ledgerSum: 6, accrued: 6 }, type: { ...TYPE, annualQuota: 6, carryForwardMax: 0 } }));
    expect(r).toMatchObject({ carryForward: 0, lapse: 6, carryRule: { kind: "NONE" }, carriedExpiry: "NO_RULE" });
    // No encashment anywhere in the product: no figure is invented for it.
    expect(Object.keys(r).some((k) => /encash/i.test(k))).toBe(false);
  });

  it("a debt carries in full and nothing lapses (the rollover's own rule)", () => {
    const r = fc.forecastType(input({ facts: { ...emptyBalanceFacts(), ledgerSum: -2, used: 14, accrued: 12 }, type: { ...TYPE, allowNegative: true } }));
    expect(r).toMatchObject({ projectedYearEnd: -2, carryForward: -2, lapse: 0, debt: true });
  });

  it("pending requests are reserved; approved future leave is already off the balance and shown as scheduled", () => {
    // 12 accrued, 3 approved for October (debited at approval), 2 pending.
    const r = fc.forecastType(input({ facts: { ...emptyBalanceFacts(), ledgerSum: 9, accrued: 12, used: 3 }, pendingDays: 2, scheduledDays: 3 }));
    expect(r).toMatchObject({ balance: 9, taken: 0, scheduled: 3, pending: 2, available: 7, projectedYearEnd: 7, carryForward: 5, lapse: 2 });
  });

  it("a leave year starting in April ends on 31 March and forecasts to then", () => {
    const r = fc.forecastType(input({ leaveYear: 2026, startMonth: 4, asOf: "2027-02-10", today: "2027-02-10", type: { ...TYPE, accrual: "MONTHLY_PRORATA" } }));
    expect(r.yearEnd).toBe("2027-03-31");
    expect(r.accruedToDate).toBe(11); // April 2026 to February 2027
    expect(r.projectedAccrual).toBe(1);
    expect(r.monthly.map((m) => m.month)).toEqual(["2027-02", "2027-03"]);
  });

  it("half days: 2.5 days to use need three working days, counted back from the year end", () => {
    const working = (d: string) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());
    expect(fc.lastDayToStart(2.5, "2026-12-31", working)).toBe("2026-12-29");
    expect(fc.lastDayToStart(0.5, "2026-12-31", working)).toBe("2026-12-31");
    expect(fc.lastDayToStart(0, "2026-12-31", working)).toBeNull();
    // A weekend at the year end is skipped (2027-01-31 is a Sunday).
    expect(fc.lastDayToStart(1, "2027-01-31", working)).toBe("2027-01-29");
    const r = fc.forecastType(input({ facts: { ...emptyBalanceFacts(), ledgerSum: 7.5, accrued: 12, used: 4.5 } }));
    expect(r).toMatchObject({ projectedYearEnd: 7.5, lapse: 2.5 });
  });

  it("the due lead time is the smallest one the remaining days fit inside", () => {
    expect(fc.dueLeadTime(61, [60, 30])).toBeNull();
    expect(fc.dueLeadTime(60, [60, 30])).toBe(60);
    expect(fc.dueLeadTime(31, [60, 30])).toBe(60);
    expect(fc.dueLeadTime(30, [60, 30])).toBe(30);
    expect(fc.dueLeadTime(2, [60, 30])).toBe(30);
    expect(fc.dueLeadTime(-1, [60, 30])).toBeNull();
    expect(fc.leadTimesOf(60, null)).toEqual([60]);
    expect(fc.leadTimesOf(30, 60)).toEqual([60, 30]);
  });

  it("the second notice must come after the first", async () => {
    const { lapseLeadProblem } = await import("../../src/services/leave.service.js");
    expect(lapseLeadProblem({ leaveLapseNoticeFirstDays: 60, leaveLapseNoticeSecondDays: 30 })).toBeNull();
    expect(lapseLeadProblem({ leaveLapseNoticeFirstDays: 60, leaveLapseNoticeSecondDays: null })).toBeNull();
    expect(lapseLeadProblem({ leaveLapseNoticeFirstDays: 30, leaveLapseNoticeSecondDays: 30 })).toMatch(/after the first/);
    expect(svc.liabilityConfigOf({ leaveLiabilityEnabled: false } as never)).toBeNull();
    expect(svc.liabilityConfigOf({ leaveLiabilityEnabled: true, leaveLapseNoticeFirstDays: 45, leaveLapseNoticeSecondDays: null } as never)?.leads).toEqual([45]);
  });

  it("group totals count paid types only and hide groups below minGroupSize", () => {
    const row = (userId: string, balance: number, isPaid = true) => ({ userId, types: [{ leaveTypeId: "t", isPaid, balance, projectedYearEnd: balance, carryForward: 1, lapse: balance - 1 }] });
    const groups = fc.groupTotals([row("a", 4), row("b", 4), row("c", 4, false), row("d", 9)], (p) => (p.userId === "d" ? { key: "x", label: "Solo" } : { key: "y", label: "Team" }), 3);
    expect(groups.find((g) => g.label === "Solo")).toEqual({ key: "x", label: "Solo", suppressed: true });
    expect(groups.find((g) => g.label === "Team")).toMatchObject({ suppressed: false, people: 3, balance: 8, lapse: 6 });
  });
});

/* ------------------------------------------------------------------ *
 * Service
 * ------------------------------------------------------------------ */

describe("the report agrees with the balance screen", () => {
  it("at today's date the projected year-end and the lapse equal getBalances' projectedYearEnd and expiringAtYearEnd", async () => {
    world.leaveRequest.push({ id: "req-1", userId: "emp", leaveTypeId: "type-PL", leaveYear: 2026, status: "PENDING", startDate: new Date("2026-12-21T00:00:00Z"), endDate: new Date("2026-12-22T00:00:00Z"), days: 2 });
    const balances = await getBalances("emp", { now: NOW });
    const mine = await svc.getMyLapseForecast("emp", NOW);
    expect(mine.enabled).toBe(true);
    if (!mine.enabled) return;
    for (const b of balances.balances) {
      const t = mine.types.find((x) => x.leaveTypeId === b.leaveType.id)!;
      expect(t.projectedYearEnd).toBe(b.projectedYearEnd);
      expect(t.lapse).toBe(b.expiringAtYearEnd);
    }
    // PL: 12 − 2 pending = 10 → 5 carry, 5 lapse. CL: 6, nothing carries.
    expect(mine.types.map((t) => [t.code, t.carryForward, t.lapse])).toEqual([["CL", 0, 6], ["PL", 5, 5]]);
    expect(mine.totalLapse).toBe(11);
  });

  it("each person's own timezone decides which leave year 'today' is in", async () => {
    const boundary = new Date("2026-12-31T20:00:00Z");
    world.users.find((u) => u.id === "emp2")!.timezone = "Asia/Kolkata"; // already 1 January 2027 there
    const report = await svc.getLiabilityReport(MGR, null, { now: boundary });
    if (!report.enabled) throw new Error("off");
    const by = new Map(report.people.map((p) => [p.userId, p]));
    expect(by.get("emp")).toMatchObject({ today: "2026-12-31", leaveYear: 2026, yearEnd: "2026-12-31" });
    expect(by.get("emp2")).toMatchObject({ today: "2027-01-01", leaveYear: 2027, yearEnd: "2027-12-31" });
  });
});

describe("leave granted per event (7.6)", () => {
  it("maternity and bereavement never lapse and are no liability; the person keeps the balance", async () => {
    addType(world, { code: "ML", name: "Maternity leave", annualQuota: 182, carryForwardMax: 0, grantedPerEvent: true });
    addType(world, { code: "BL", name: "Bereavement leave", annualQuota: 3, carryForwardMax: 0, grantedPerEvent: true });
    const mine = await svc.getMyLapseForecast("emp", NOW);
    if (!mine.enabled) throw new Error("off");
    expect(mine.types.map((t) => t.code).sort()).toEqual(["CL", "PL"]);
    expect(mine.totalLapse).toBe(13);
    const report = await svc.getLiabilityReport(ADMIN, null, { now: NOW });
    if (!report.enabled) throw new Error("off");
    expect(report.atRisk.every((r) => r.types.every((t) => t.code !== "ML" && t.code !== "BL"))).toBe(true);
    expect((await getBalances("emp", { now: NOW })).balances.map((b) => b.leaveType.code).sort()).toEqual(["BL", "CL", "ML", "PL"]);
  });
});

describe("who sees what", () => {
  it("an employee gets 403 for the report and someone else's forecast, and only ever their own", async () => {
    await expect(svc.getLiabilityReport(EMP, null, { now: NOW })).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.getPersonForecast(EMP, "emp2", { now: NOW })).rejects.toMatchObject({ statusCode: 403 });
    const own = await svc.getPersonForecast(EMP, "emp", { now: NOW });
    expect(own.enabled && own.person.userId).toBe("emp");
  });

  it("a manager sees their direct reports only; another team's id answers 403 (IDOR)", async () => {
    const report = await svc.getLiabilityReport(MGR, null, { now: NOW });
    if (!report.enabled) throw new Error("off");
    expect(report.people.map((p) => p.userId).sort()).toEqual(["emp", "emp2"]);
    await expect(svc.getPersonForecast(MGR, "peer", { now: NOW })).rejects.toMatchObject({ statusCode: 403 });
    const one = await svc.getPersonForecast(MGR, "emp", { now: NOW });
    expect(one.enabled && one.person.types[0].monthly?.length).toBeGreaterThan(0);
  });

  it("an admin sees everyone; the at-risk list is sorted by days with the last day to start", async () => {
    spendAll("emp2");
    world.leaveBalanceLedger.push({ id: "x", userId: "peer", leaveTypeId: "type-PL", leaveYear: 2026, delta: 3, kind: "ADJUSTMENT", idempotencyKey: null, createdAt: new Date() });
    const report = await svc.getLiabilityReport(ADMIN, null, { now: NOW });
    if (!report.enabled) throw new Error("off");
    expect(report.people).toHaveLength(6);
    expect(report.atRisk[0]).toMatchObject({ userId: "peer", totalLapse: 16 });
    expect(report.atRisk.some((r) => r.userId === "emp2")).toBe(false);
    // 7 PL + 6 CL = 13 working days, counted back from Thu 31 Dec 2026.
    expect(report.atRisk.find((r) => r.userId === "emp")).toMatchObject({ totalLapse: 13, lastDayToStart: "2026-12-15" });
  });

  it("pooled figures are hidden below minGroupSize; groups by department, manager and location", async () => {
    const mgr = await svc.getLiabilityReport(MGR, null, { now: NOW });
    if (!mgr.enabled) throw new Error("off");
    expect(mgr.totals).toEqual({ suppressed: true }); // 2 people < 3
    expect(mgr.byType.every((t) => t.suppressed)).toBe(true);
    const admin = await svc.getLiabilityReport(ADMIN, null, { now: NOW });
    if (!admin.enabled) throw new Error("off");
    expect(admin.totals).toMatchObject({ suppressed: false, people: 6, balance: 108, carryForward: 30, lapse: 78 });
    expect(admin.byDepartment.find((g) => g.label === "Sales")).toMatchObject({ suppressed: true });
    expect(admin.byDepartment.find((g) => g.label === "Engineering")).toMatchObject({ suppressed: false, people: 5 });
    expect(admin.byLocation.find((g) => g.label === "Head office")).toMatchObject({ suppressed: true });
    expect(admin.byManager.find((g) => g.label === "mgr Person")).toMatchObject({ suppressed: true });
  });

  it("the Team filters only narrow the scope", async () => {
    const report = await svc.getLiabilityReport(ADMIN, { departments: ["Sales"], managerIds: [], siteIds: [] }, { now: NOW });
    if (!report.enabled) throw new Error("off");
    expect(report.people.map((p) => p.userId)).toEqual(["peer"]);
  });
});

describe("feature off = nothing", () => {
  it("every read answers { enabled: false } while the report or leave is off", async () => {
    for (const off of [{ leaveLiabilityEnabled: false }, { leaveEnabled: false }]) {
      reset(off);
      expect(await svc.getMyLapseForecast("emp", NOW)).toEqual({ enabled: false });
      expect(await svc.getLiabilityReport(ADMIN, null, { now: NOW })).toEqual({ enabled: false });
      expect(await svc.getPersonForecast(ADMIN, "emp", { now: NOW })).toEqual({ enabled: false });
      expect(await svc.runLeaveLapseNotices(new Date("2026-12-01T09:10:00Z"))).toEqual({ employees: 0, managers: 0, admins: 0 });
      expect(world.notifications).toHaveLength(0);
    }
  });
});

describe("the CSV export", () => {
  it("is for admins only, neutralises formulas and labels a payroll-locked as-of month", async () => {
    expect(() => svc.assertLiabilityExportRole(MGR)).toThrow();
    expect(() => svc.assertLiabilityExportRole(ADMIN)).not.toThrow();
    world.users.find((u) => u.id === "emp")!.name = "=HYPERLINK(\"http://x\")";
    const report = await svc.getLiabilityReport(ADMIN, null, { now: NOW });
    if (!report.enabled) throw new Error("off");
    const csv = svc.liabilityCsv({ ...report, payrollMonthLocked: true });
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
    expect(csv).toContain("live forecast");
    expect(csv).toContain("No rule (no encashment)");
  });

  it("an as-of date in a locked payroll month is still computed live, and flagged", async () => {
    reset({ payrollLockEnabled: true });
    world.payrollMonthLock!.push({ id: "l1", month: "2026-11", status: "LOCKED" });
    const report = await svc.getLiabilityReport(ADMIN, null, { now: NOW, asOf: "2026-11-15" });
    if (!report.enabled) throw new Error("off");
    expect(report.payrollMonthLocked).toBe(true);
    expect(report.people[0].asOf).toBe("2026-11-15");
  });

  it("rejects a malformed as-of date", () => {
    expect(() => svc.parseAsOf("2026-13-40", NOW)).toThrow();
    expect(() => svc.parseAsOf("yesterday", NOW)).toThrow();
    expect(svc.parseAsOf(undefined, NOW)).toBeUndefined();
    expect(svc.parseAsOf("2026-06-30", NOW)).toBe("2026-06-30");
  });
});

/* ------------------------------------------------------------------ *
 * Notices
 * ------------------------------------------------------------------ */

const AT_60 = new Date("2026-11-01T09:10:00Z"); // 60 days before 31 Dec, 9 AM UTC
const AT_30 = new Date("2026-12-01T09:10:00Z");
const AT_14 = new Date("2026-12-17T09:10:00Z");
const warnings = () => world.notifications.filter((n) => n.category === "leave.lapse_warning");

describe("notices", () => {
  it("the person is told once per lead time, emailed by default, never via the audit BCC", async () => {
    spendAll("emp2");
    await svc.runLeaveLapseNotices(AT_60);
    await svc.runLeaveLapseNotices(AT_60); // a worker re-run
    await flush();
    const first = warnings().filter((n) => n.userId === "emp");
    expect(first).toHaveLength(1);
    expect(first[0].title).toContain("will lapse on 31 Dec 2026");
    expect(first[0].link).toBe("/app/attendance/leave");
    // Nothing lapses for emp2: no notice, and nothing claimed.
    expect(warnings().some((n) => n.userId === "emp2")).toBe(false);
    expect(world.attendanceInsightDismissal!.some((c) => c.userId === "emp2")).toBe(false);

    await svc.runLeaveLapseNotices(AT_30);
    await svc.runLeaveLapseNotices(AT_30);
    await flush();
    expect(warnings().filter((n) => n.userId === "emp")).toHaveLength(2);
    const mails = mailCalls().filter((m) => m.template === "leave.lapse_warning" && m.to === "emp@x.io");
    expect(mails).toHaveLength(2);
    expect(mails.every((m) => m.skipBcc === true)).toBe(true);
  });

  it("only in the recipient's 9 AM hour, and not before the first lead time", async () => {
    await svc.runLeaveLapseNotices(new Date("2026-12-01T05:00:00Z"));
    await svc.runLeaveLapseNotices(new Date("2026-10-15T09:10:00Z")); // 77 days left
    expect(world.notifications).toHaveLength(0);
    // 9 AM in Kolkata is 03:30 UTC.
    world.users.find((u) => u.id === "emp")!.timezone = "Asia/Kolkata";
    await svc.runLeaveLapseNotices(new Date("2026-12-01T03:40:00Z"));
    expect(warnings().map((n) => n.userId)).toEqual(["emp"]);
  });

  it("the email copy rides its own toggle", async () => {
    mailSettings = { emailLeaveLapseWarning: false, emailLeaveLapseDigest: false, emailLeaveLapseSummary: false };
    await svc.runLeaveLapseNotices(AT_30);
    await flush();
    expect(warnings().length).toBeGreaterThan(0);
    expect(mailCalls()).toHaveLength(0);
  });

  it("managers get one digest per leave year inside the first lead time (email off by default)", async () => {
    spendAll("emp2");
    await svc.runLeaveLapseNotices(AT_60);
    await svc.runLeaveLapseNotices(AT_30);
    await flush();
    const digests = world.notifications.filter((n) => n.category === "leave.lapse_digest");
    expect(digests.map((n) => n.userId)).toEqual(["mgr"]);
    expect(digests[0].body).toContain("emp Person");
    expect(digests[0].body).not.toContain("emp2");
    expect(mailCalls().some((m) => m.template === "leave.lapse_digest")).toBe(false);

    reset();
    mailSettings = { ...mailSettings, emailLeaveLapseDigest: true };
    await svc.runLeaveLapseNotices(AT_60);
    await flush();
    const sent = mailCalls().filter((m) => m.template === "leave.lapse_digest");
    expect(sent.map((m) => m.to)).toEqual(["mgr@x.io"]);
    expect(sent[0].skipBcc).toBe(true);
  });

  it("admins get the year-end summary 14 days before, once (email off by default)", async () => {
    await svc.runLeaveLapseNotices(AT_30);
    expect(world.notifications.some((n) => n.category === "leave.lapse_summary")).toBe(false);
    await svc.runLeaveLapseNotices(AT_14);
    await svc.runLeaveLapseNotices(AT_14);
    await flush();
    const summaries = world.notifications.filter((n) => n.category === "leave.lapse_summary");
    expect(summaries.map((n) => n.userId).sort()).toEqual(["admin", "super"]);
    expect(summaries[0].body).toContain("6 people");
    expect(mailCalls().some((m) => m.template === "leave.lapse_summary")).toBe(false);
  });

  it("nothing is sent when nothing lapses", async () => {
    for (const u of world.users) spendAll(u.id);
    await svc.runLeaveLapseNotices(AT_60);
    await svc.runLeaveLapseNotices(AT_14);
    expect(world.notifications).toHaveLength(0);
    expect(world.attendanceInsightDismissal).toHaveLength(0);
  });
});

describe("read-only: no code path in this round writes the leave ledger", () => {
  it("reports, forecasts, the CSV and every notice sweep leave the ledger byte-for-byte unchanged", async () => {
    world.leaveRequest.push({ id: "req-1", userId: "emp", leaveTypeId: "type-PL", leaveYear: 2026, status: "PENDING", startDate: new Date("2026-12-21T00:00:00Z"), endDate: new Date("2026-12-21T00:00:00Z"), days: 1 });
    const before = structuredClone(world.leaveBalanceLedger);
    const requestsBefore = structuredClone(world.leaveRequest);
    const forbidden = () => {
      throw new Error("the leave ledger must not be written");
    };
    for (const m of ["create", "createMany", "update", "updateMany", "upsert", "deleteMany"]) client.leaveBalanceLedger[m] = vi.fn(forbidden);
    for (const m of ["create", "update", "updateMany", "deleteMany"]) client.leaveRequest[m] = vi.fn(forbidden);

    await svc.getMyLapseForecast("emp", NOW);
    const report = await svc.getLiabilityReport(ADMIN, null, { now: NOW });
    if (report.enabled) svc.liabilityCsv(report);
    await svc.getPersonForecast(ADMIN, "emp", { now: NOW, asOf: "2026-06-30" });
    for (const at of [AT_60, AT_30, AT_14, new Date("2026-12-31T23:30:00Z")]) await svc.runLeaveLapseNotices(at);
    await flush();

    expect(world.leaveBalanceLedger).toEqual(before);
    expect(world.leaveRequest).toEqual(requestsBefore);
    for (const m of ["create", "createMany", "update", "updateMany", "upsert", "deleteMany"]) expect(client.leaveBalanceLedger[m]).not.toHaveBeenCalled();
    expect(world.notifications.length).toBeGreaterThan(0); // the sweeps did run
  });
});
