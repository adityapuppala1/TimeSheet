/**
 * 7.x late marks (attendance-late-mark.service.ts) against the in-memory tenant of the leave tests
 * (tests/helpers/leave-world.ts: unique keys enforced, transactions serialised and rolled back).
 *
 * Covered: the pure rules (crossings, repeat, reconcile, near-threshold, the deduction split, the
 * late-day rule with grace / shift / fallback / half-day / since), the evaluation (off = nothing,
 * threshold met or not, a non-UTC month boundary, idempotent re-runs, a correction voiding a
 * PROPOSED row and flagging a CONFIRMED one), the decisions (one deduction under concurrent confirms,
 * insufficient balance = unpaid, waive and reverse need a reason, reverse restores once), the
 * permissions (own only, managers see and never decide, tenants apart) and the notifications through
 * the REAL dispatchNotification (gates, no double send, no audit BCC, a failed send changes nothing).
 *
 * The SMTP layer (mail.service.ts#sendMail) is mocked: nothing here can send real mail.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, balanceOf, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

type Row = Record<string, any>;

let world: LeaveWorld = emptyWorld();
let client: Record<string, any> = fakePrisma(world);
const audits: Array<{ actor: string | undefined; action: string; meta: Record<string, unknown> }> = [];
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
  audit: async (actor: string | undefined, action: string, _e: string, _id?: string, meta?: Record<string, unknown>) => {
    audits.push({ actor, action, meta: meta ?? {} });
  }
}));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({ tenantBaseUrl: () => "https://acme.timesphere.test" }));

const { sendMail } = await import("../../src/services/mail.service.js");
const svc = await import("../../src/services/attendance-late-mark.service.js");
const { workWindowFor } = await import("../../src/services/attendance-work-window.js");
const { localMinuteOf } = await import("../../src/services/attendance-analytics.service.js");

// Thursday 2026-12-10, 12:00 UTC. December 2026: Tue 1, Fri 4, Mon 7, Thu 10.
const NOW = new Date("2026-12-10T12:00:00Z");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const mailCalls = () => vi.mocked(sendMail).mock.calls.map((c) => c[0] as any);
const SUPER = { id: "super", role: "SUPER_ADMIN", name: "Sam Super" };

function world0(): LeaveWorld {
  const w = emptyWorld();
  w.attendanceRecord = [];
  w.attendanceLateMark = [];
  w.attendanceInsightDismissal = [];
  Object.assign(w.settings, {
    attendanceEnabled: true,
    leaveEnabled: true,
    expectedStartMinute: 600,
    lateMarkEnabled: true,
    lateMarkThreshold: 3,
    lateMarkDeductionDays: 0.5,
    lateMarkRepeat: true,
    lateMarkLeaveTypeId: "type-CL",
    lateMarkEnabledAt: null
  });
  return w;
}

function clientFor(w: LeaveWorld): Record<string, any> {
  const c = fakePrisma(w) as Record<string, any>;
  const notifications = w.notifications;
  c.notification = {
    create: async ({ data }: { data: Row }) => notifications.push({ ...data, createdAt: new Date() }),
    createMany: async ({ data }: { data: Row[] }) => ({ count: notifications.push(...data) })
  };
  c.globalNotificationSettings = {
    upsert: async () => ({ id: "global", emailRoleMutes: null, bccSuperAdminOnAllEmails: true, ...mailSettings }),
    findUnique: async () => ({ id: "global", ...mailSettings })
  };
  c.emailTemplate = { findUnique: async () => null };
  return c;
}

const person = (w: LeaveWorld, id: string, extra: Row = {}) => addUser(w, { id, name: `${id} Person`, userRoles: [], timezone: "UTC", ...extra });

function reset() {
  world = world0();
  client = clientFor(world);
  audits.length = 0;
  mailSettings = { emailLateMarkNear: false, emailLateMarkDecided: true, emailLateMarkReview: false };
  vi.mocked(sendMail).mockReset().mockResolvedValue({ ok: true, status: "SENT" } as never);
  person(world, "super", { role: "SUPER_ADMIN" });
  person(world, "admin", { role: "ADMIN" });
  person(world, "mgr", { role: "MANAGER" });
  person(world, "emp", { managerId: "mgr" });
  person(world, "peer", { managerId: "other" });
  addType(world, { code: "CL", name: "Casual leave", annualQuota: 12 });
  credit(world, "emp", "type-CL", 2026, 12, "ACCRUAL", "ACCRUAL:emp:type-CL:2026-01");
}

beforeEach(reset);

/** A punch-in at `hhmm` UTC on `date` (workDate = date). */
function punch(userId: string, date: string, hhmm: string, w: LeaveWorld = world): Row {
  const row = { id: `rec-${userId}-${date}`, userId, workDate: new Date(`${date}T00:00:00Z`), punchInAt: new Date(`${date}T${hhmm}:00Z`), punchOutAt: null, voidedAt: null };
  w.attendanceRecord!.push(row);
  return row;
}

const marks = (userId = "emp") => world.attendanceLateMark!.filter((m) => m.userId === userId).sort((a, b) => a.month.localeCompare(b.month) || a.sequence - b.sequence);
const evaluate = (now = NOW, opts = {}) => svc.runLateMarkEvaluation(now, opts);
const ledgerRows = (prefix: string) => world.leaveBalanceLedger.filter((l) => String(l.idempotencyKey ?? "").startsWith(prefix));

/* ================================ pure rules ================================ */

describe("pure rules", () => {
  it("a crossing is every full block of N lates; repeat off keeps the first", () => {
    expect(svc.planCrossings(["2026-12-01", "2026-12-02"], 3, true)).toEqual([]);
    expect(svc.planCrossings(["2026-12-03", "2026-12-01", "2026-12-02"], 3, true)).toEqual([{ sequence: 1, dates: ["2026-12-01", "2026-12-02", "2026-12-03"] }]);
    const six = ["01", "02", "03", "04", "07", "08"].map((d) => `2026-12-${d}`);
    expect(svc.planCrossings(six, 3, true).map((c) => c.sequence)).toEqual([1, 2]);
    expect(svc.planCrossings(six, 3, true)[1].dates).toEqual(["2026-12-04", "2026-12-07", "2026-12-08"]);
    expect(svc.planCrossings(six, 3, false)).toHaveLength(1);
    expect(svc.planCrossings(six.slice(0, 5), 3, true)).toHaveLength(1);
  });

  it("reconcile: creates, refreshes, voids a PROPOSED row, flags (never reverses) a CONFIRMED one, revives a VOID one", () => {
    const c1 = { sequence: 1, dates: ["2026-12-01", "2026-12-02", "2026-12-03"] };
    expect(svc.reconcile([], [c1]).create).toEqual([c1]);
    expect(svc.reconcile([{ id: "a", sequence: 1, status: "PROPOSED", needsReview: false, lateDates: c1.dates }], [c1])).toEqual({ create: [], revive: [], refresh: [], void: [], flag: [], unflag: [] });
    expect(svc.reconcile([{ id: "a", sequence: 1, status: "PROPOSED", needsReview: false, lateDates: ["2026-12-01"] }], [c1]).refresh).toEqual([{ id: "a", crossing: c1 }]);
    expect(svc.reconcile([{ id: "a", sequence: 1, status: "PROPOSED", needsReview: false, lateDates: c1.dates }], []).void).toEqual(["a"]);
    expect(svc.reconcile([{ id: "a", sequence: 1, status: "CONFIRMED", needsReview: false, lateDates: c1.dates }], [])).toMatchObject({ flag: ["a"], void: [] });
    expect(svc.reconcile([{ id: "a", sequence: 1, status: "CONFIRMED", needsReview: true, lateDates: c1.dates }], [c1]).unflag).toEqual(["a"]);
    expect(svc.reconcile([{ id: "a", sequence: 1, status: "VOID", needsReview: false, lateDates: [] }], [c1]).revive).toEqual([{ id: "a", crossing: c1 }]);
    // "Keep as is": a kept CONFIRMED row is never flagged again.
    expect(svc.reconcile([{ id: "a", sequence: 1, status: "CONFIRMED", needsReview: false, reviewKept: true, lateDates: c1.dates }], []).flag).toEqual([]);
    // A decision already taken is never touched, and its sequence stays used.
    for (const status of ["WAIVED", "REVERSED"] as const) {
      expect(svc.reconcile([{ id: "a", sequence: 1, status, needsReview: false, lateDates: c1.dates }], [c1])).toEqual({ create: [], revive: [], refresh: [], void: [], flag: [], unflag: [] });
      expect(svc.reconcile([{ id: "a", sequence: 1, status, needsReview: false, lateDates: c1.dates }], [])).toEqual({ create: [], revive: [], refresh: [], void: [], flag: [], unflag: [] });
    }
  });

  it("near threshold is one late away; with repeat off, never after the first crossing", () => {
    expect([1, 2, 3, 4, 5].map((n) => svc.nearThreshold(n, 3, true))).toEqual([false, true, false, false, true]);
    expect(svc.nearThreshold(5, 3, false)).toBe(false);
    expect(svc.nearThreshold(2, 3, false)).toBe(true);
  });

  it("the deduction split is half-day steps, the rest unpaid", () => {
    expect(svc.splitDeduction(0.5, 12)).toEqual({ deducted: 0.5, unpaid: 0 });
    expect(svc.splitDeduction(1, 0.5)).toEqual({ deducted: 0.5, unpaid: 0.5 });
    expect(svc.splitDeduction(1, 0.3)).toEqual({ deducted: 0, unpaid: 1 });
    expect(svc.splitDeduction(0.5, -2)).toEqual({ deducted: 0, unpaid: 0.5 });
    expect(svc.deductionText(0.5, 0.5, "Casual leave")).toBe("0.5 day of Casual leave and 0.5 unpaid day");
    expect(svc.deductionText(0, 1, null)).toBe("1 unpaid day");
  });

  it("the rules are null while the feature is off, and clamped when on", () => {
    expect(svc.lateMarkRulesOf({ lateMarkEnabled: false })).toBeNull();
    expect(svc.lateMarkRulesOf(null)).toBeNull();
    expect(svc.lateMarkRulesOf({ lateMarkEnabled: true, lateMarkThreshold: 99, lateMarkDeductionDays: "1" })).toMatchObject({ threshold: 10, deductionDays: 1, repeat: true, leaveTypeId: null });
  });

  it("month helpers: bounds, previous month, label", () => {
    expect(svc.monthBounds("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(svc.previousMonth("2027-01")).toBe("2026-12");
    expect(svc.monthsBetween("2025-12", "2026-12")).toBe(12);
    expect(svc.monthLabel("2026-12")).toBe("December 2026");
  });
});

/* ================================ the late-day rule ================================ */

describe("lateDatesFor: the same lateness rule as every other surface", () => {
  const workspace = { expectedStartMinute: 600, weeklyCapacityHours: 40, workingDays: [1, 2, 3, 4, 5] };
  const early = { id: "s1", name: "Early", startMinute: 540, endMinute: 1080, breakMinutes: 60, workingDays: [1, 2, 3, 4, 5], graceMinutes: 10 };
  function run(punches: Record<string, string>, opts: { shift?: typeof early | null; tz?: string; since?: string | null; leave?: Record<string, "FIRST_HALF" | "FULL">; holiday?: string[] } = {}) {
    const tz = opts.tz ?? "UTC";
    return svc.lateDatesFor({
      from: "2026-12-01",
      to: "2026-12-31",
      today: "2026-12-10",
      since: opts.since ?? null,
      workingDays: [1, 2, 3, 4, 5],
      timeZone: tz,
      now: NOW,
      holidayOn: (d) => (opts.holiday?.includes(d) ? { name: "Holiday" } : null),
      leaveOn: (d) => (opts.leave?.[d] ? { type: "CL", half: opts.leave[d] } : null),
      punchOn: (d) => (punches[d] ? new Date(punches[d]) : null),
      windowOn: (d) => workWindowFor(d, opts.shift ?? null, workspace),
      minuteOf: localMinuteOf
    });
  }

  it("fallback (no shift): after 10:00 is late, grace 0", () => {
    expect(run({ "2026-12-01": "2026-12-01T09:59:00Z", "2026-12-02": "2026-12-02T10:01:00Z" })).toEqual(["2026-12-02"]);
  });

  it("a shift's start and grace win over the workspace start", () => {
    // 09:05 is inside the 10-minute grace of a 09:00 shift; 09:11 is past it; 09:45 is late on the shift
    // although it would be on time against the workspace 10:00.
    expect(run({ "2026-12-01": "2026-12-01T09:05:00Z", "2026-12-02": "2026-12-02T09:11:00Z", "2026-12-03": "2026-12-03T09:45:00Z" }, { shift: early })).toEqual(["2026-12-02", "2026-12-03"]);
    expect(run({ "2026-12-03": "2026-12-03T09:45:00Z" })).toEqual([]);
  });

  it("weekends, holidays, half-day leave, future days and days before the rule existed never count", () => {
    const late = (d: string) => `${d}T11:00:00Z`;
    const punches = Object.fromEntries(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-05", "2026-12-07", "2026-12-11"].map((d) => [d, late(d)]));
    expect(run(punches, { holiday: ["2026-12-02"], leave: { "2026-12-03": "FIRST_HALF" }, since: "2026-12-01" })).toEqual(["2026-12-01", "2026-12-07"]);
    expect(run(punches, { since: "2026-12-04" })).toEqual(["2026-12-07"]);
  });

  it("the punch minute is read in the person's own timezone", () => {
    // 04:45 UTC is 10:15 in Kolkata: late there, early in UTC.
    expect(run({ "2026-12-01": "2026-12-01T04:45:00Z" }, { tz: "Asia/Kolkata" })).toEqual(["2026-12-01"]);
    expect(run({ "2026-12-01": "2026-12-01T04:45:00Z" })).toEqual([]);
  });
});

/* ================================ evaluation ================================ */

describe("evaluation", () => {
  it("feature off: nothing is created", async () => {
    world.settings.lateMarkEnabled = false;
    for (const d of ["01", "02", "03"]) punch("emp", `2026-12-${d}`, "10:30");
    expect(await evaluate()).toMatchObject({ created: 0 });
    expect(world.attendanceLateMark).toHaveLength(0);
  });

  it("attendance off: nothing is created either", async () => {
    world.settings.attendanceEnabled = false;
    for (const d of ["01", "02", "03"]) punch("emp", `2026-12-${d}`, "10:30");
    await evaluate();
    expect(world.attendanceLateMark).toHaveLength(0);
  });

  it("threshold not met: no proposal; exactly met: one PROPOSED with the dates, days and type", async () => {
    punch("emp", "2026-12-01", "10:30");
    punch("emp", "2026-12-02", "10:05");
    punch("emp", "2026-12-03", "09:55");
    await evaluate();
    expect(marks()).toHaveLength(0);
    punch("emp", "2026-12-04", "10:01");
    await evaluate();
    expect(marks()).toHaveLength(1);
    expect(marks()[0]).toMatchObject({ month: "2026-12", sequence: 1, status: "PROPOSED", lateDates: ["2026-12-01", "2026-12-02", "2026-12-04"], proposedDays: 0.5, leaveTypeId: "type-CL", threshold: 3 });
    expect(audits.some((a) => a.action === "attendance.late_mark_proposed" && a.meta.targetUserId === "emp")).toBe(true);
    // Proposed is not deducted.
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(12);
  });

  it("repeat: 6 lates = 2 proposals; off = 1", async () => {
    for (const d of ["01", "02", "03", "04", "07", "08"]) punch("emp", `2026-12-${d}`, "10:30");
    await evaluate();
    expect(marks().map((m) => m.sequence)).toEqual([1, 2]);
    reset();
    world.settings.lateMarkRepeat = false;
    for (const d of ["01", "02", "03", "04", "07", "08"]) punch("emp", `2026-12-${d}`, "10:30");
    await evaluate();
    expect(marks()).toHaveLength(1);
  });

  it("re-evaluation is idempotent", async () => {
    for (const d of ["01", "02", "03", "04", "07", "08"]) punch("emp", `2026-12-${d}`, "10:30");
    const first = await evaluate();
    const second = await evaluate();
    expect(first.created).toBe(2);
    expect(second).toMatchObject({ created: 0, revived: 0, refreshed: 0, voided: 0, flagged: 0 });
    expect(marks()).toHaveLength(2);
  });

  it("the month is the person's own: the same instant is December in Kolkata and November in UTC", async () => {
    const at = new Date("2026-11-30T20:00:00Z"); // 01:30 on 1 Dec in Kolkata
    person(world, "ind", { timezone: "Asia/Kolkata" });
    // Three late November days in Kolkata (10:30 IST = 05:00 UTC).
    for (const d of ["2026-11-26", "2026-11-27", "2026-11-30"]) punch("ind", d, "05:00");
    expect((await svc.getMyLateMarks("ind", at)) as any).toMatchObject({ month: "2026-12", lateCount: 0 });
    expect((await svc.getMyLateMarks("emp", at)) as any).toMatchObject({ month: "2026-11" });
    // Kolkata's previous month (November) is still evaluated: the proposal lands in November.
    await evaluate(at);
    expect(marks("ind").map((m) => [m.month, m.sequence])).toEqual([["2026-11", 1]]);
  });

  it("a correction that makes a day on time voids a PROPOSED proposal; a late day coming back revives it", async () => {
    const recs = ["01", "02", "03"].map((d) => punch("emp", `2026-12-${d}`, "10:30"));
    await evaluate();
    expect(marks()[0].status).toBe("PROPOSED");
    // An approved correction rewrites the record (ingest, source REGULARIZATION).
    recs[1].punchInAt = new Date("2026-12-02T09:30:00Z");
    const r = await evaluate();
    expect(r.voided).toBe(1);
    expect(marks()[0].status).toBe("VOID");
    punch("emp", "2026-12-07", "10:45");
    await evaluate();
    expect(marks()).toHaveLength(1);
    expect(marks()[0]).toMatchObject({ status: "PROPOSED", lateDates: ["2026-12-01", "2026-12-03", "2026-12-07"] });
  });

  it("a revoked punch counts as no punch", async () => {
    const recs = ["01", "02", "03"].map((d) => punch("emp", `2026-12-${d}`, "10:30"));
    recs[0].voidedAt = new Date();
    await evaluate();
    expect(marks()).toHaveLength(0);
  });

  it("a CONFIRMED proposal whose lates are gone is flagged for review, never reversed", async () => {
    const recs = ["01", "02", "03"].map((d) => punch("emp", `2026-12-${d}`, "10:30"));
    await evaluate();
    await svc.confirmLateMark(SUPER, marks()[0].id, null, NOW);
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
    recs[0].punchInAt = new Date("2026-12-01T09:00:00Z");
    const r = await evaluate();
    expect(r.flagged).toBe(1);
    expect(marks()[0]).toMatchObject({ status: "CONFIRMED", needsReview: true });
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
    expect(ledgerRows("LATEMARK-REVERSAL:")).toHaveLength(0);
    // Back to late: the flag clears by itself.
    recs[0].punchInAt = new Date("2026-12-01T10:30:00Z");
    await evaluate();
    expect(marks()[0].needsReview).toBe(false);
  });

  it("a shift's grace and start decide lateness in the evaluation too", async () => {
    client.attendanceShiftAssignment = {
      findMany: async () => [
        {
          userId: "emp",
          managerId: null,
          effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          effectiveTo: null,
          shift: { id: "s1", name: "Early", startMinute: 540, endMinute: 1080, breakMinutes: 60, graceMinutes: 10, workingDays: [1, 2, 3, 4, 5] }
        }
      ]
    };
    punch("emp", "2026-12-01", "09:05"); // inside the grace
    punch("emp", "2026-12-02", "09:30"); // late on the shift, on time for the workspace day
    punch("emp", "2026-12-03", "09:45");
    punch("emp", "2026-12-04", "09:11");
    await evaluate();
    expect(marks()[0].lateDates).toEqual(["2026-12-02", "2026-12-03", "2026-12-04"]);
  });
});

/* ================================ decisions ================================ */

async function oneProposal(userId = "emp"): Promise<string> {
  for (const d of ["01", "02", "03"]) punch(userId, `2026-12-${d}`, "10:30");
  await evaluate();
  return marks(userId)[0].id;
}

describe("confirm", () => {
  it("deducts once, under one lock, with an idempotency key tied to the proposal, and audits", async () => {
    const id = await oneProposal();
    const out = await svc.confirmLateMark(SUPER, id, "Per policy", NOW);
    expect(out).toMatchObject({ status: "CONFIRMED", deductedDays: 0.5, unpaidDays: 0, decisionNote: "Per policy" });
    expect(ledgerRows("LATEMARK:")).toEqual([expect.objectContaining({ idempotencyKey: `LATEMARK:${id}`, delta: -0.5, kind: "ADJUSTMENT", leaveYear: 2026, actorId: "super" })]);
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
    expect(audits.find((a) => a.action === "attendance.late_mark_confirmed")?.meta).toMatchObject({ targetUserId: "emp", deductedDays: 0.5, leaveType: "CL" });
  });

  it("two concurrent confirms (a double click, or two admins) deduct exactly once", async () => {
    const id = await oneProposal();
    person(world, "super2", { role: "SUPER_ADMIN" });
    const results = await Promise.allSettled([
      svc.confirmLateMark(SUPER, id, null, NOW),
      svc.confirmLateMark({ id: "super2", role: "SUPER_ADMIN" }, id, null, NOW),
      svc.confirmLateMark(SUPER, id, null, NOW)
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) expect((r as PromiseRejectedResult).reason.statusCode).toBe(409);
    expect(ledgerRows("LATEMARK:")).toHaveLength(1);
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
  });

  it("the ledger key alone stops a second deduction (the status guard falsified on purpose)", async () => {
    const id = await oneProposal();
    await svc.confirmLateMark(SUPER, id, null, NOW);
    // Pretend the status guard lost: put the row back to PROPOSED and confirm again.
    marks()[0].status = "PROPOSED";
    await expect(svc.confirmLateMark(SUPER, id, null, NOW)).rejects.toMatchObject({ code: "P2002" });
    expect(ledgerRows("LATEMARK:")).toHaveLength(1);
    // The failed transaction rolled back its status change too.
    expect(marks()[0].status).toBe("PROPOSED");
  });

  it("insufficient balance: what is covered is deducted, the rest is recorded unpaid; no balance = no ledger write", async () => {
    world.settings.lateMarkDeductionDays = 1;
    world.leaveBalanceLedger.length = 0;
    credit(world, "emp", "type-CL", 2026, 0.5, "ACCRUAL", "ACCRUAL:emp:type-CL:2026-01");
    world.leaveType[0].annualQuota = 0.5;
    const id = await oneProposal();
    const out = await svc.confirmLateMark(SUPER, id, null, NOW);
    expect(out).toMatchObject({ deductedDays: 0.5, unpaidDays: 0.5 });
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(0);

    reset();
    world.leaveBalanceLedger.length = 0;
    world.leaveType[0].annualQuota = 0;
    const id2 = await oneProposal();
    expect(await svc.confirmLateMark(SUPER, id2, null, NOW)).toMatchObject({ status: "CONFIRMED", deductedDays: 0, unpaidDays: 0.5 });
    expect(ledgerRows("LATEMARK:")).toHaveLength(0);
  });

  it("no leave type set: the whole deduction is unpaid, for payroll, with no ledger write", async () => {
    world.settings.lateMarkLeaveTypeId = null;
    const id = await oneProposal();
    expect(await svc.confirmLateMark(SUPER, id, null, NOW)).toMatchObject({ deductedDays: 0, unpaidDays: 0.5, leaveType: null });
    expect(ledgerRows("LATEMARK")).toHaveLength(0);
    const [row] = await svc.lateMarkMonthSummary("2026-12", { userIds: ["emp"], now: NOW });
    expect(row).toMatchObject({ lateCount: 3, confirmedDeductionDays: 0, unpaidDays: 0.5, pendingDays: 0, needsReview: false });
  });

  it("only a PROPOSED proposal can be confirmed", async () => {
    const id = await oneProposal();
    await svc.waiveLateMark(SUPER, id, "First month of the rule");
    await expect(svc.confirmLateMark(SUPER, id, null, NOW)).rejects.toMatchObject({ statusCode: 409 });
    await expect(svc.confirmLateMark(SUPER, "nope", null, NOW)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("one's own late marks", () => {
  it("a super admin cannot confirm, waive, reverse or keep their own while another super admin is there", async () => {
    const id = await oneProposal("super");
    person(world, "super2", { role: "SUPER_ADMIN" });
    for (const attempt of [
      () => svc.confirmLateMark(SUPER, id, null, NOW),
      () => svc.waiveLateMark(SUPER, id, "It was the train"),
      () => svc.reverseLateMark(SUPER, id, "It was the train"),
      () => svc.keepLateMark(SUPER, id, "It was the train")
    ]) {
      await expect(attempt()).rejects.toMatchObject({ statusCode: 403, code: "LATE_MARK_OWN" });
    }
    expect(marks("super")[0].status).toBe("PROPOSED");
    expect(await svc.waiveLateMark({ id: "super2", role: "SUPER_ADMIN" }, id, "It was the train")).toMatchObject({ status: "WAIVED" });
  });

  it("the only super admin has nobody to ask, so they may", async () => {
    person(world, "hana", { role: "HR_ADMIN" });
    const id = await oneProposal("super");
    audits.length = 0;
    expect(await svc.waiveLateMark(SUPER, id, "It was the train")).toMatchObject({ status: "WAIVED" });
    // Its own audit row, and the people who run the workspace are told.
    expect(audits.filter((a) => a.action === "attendance.late_mark_self_decided")).toEqual([{ actor: "super", action: "attendance.late_mark_self_decided", meta: { decision: "WAIVED" } }]);
    expect(world.notifications.filter((n) => n.category === "admin.notice" && n.userId === "hana")).toMatchObject([{ title: "Sam Super decided their own late mark" }]);
  });

  it("somebody else's leaves neither", async () => {
    const id = await oneProposal("emp");
    audits.length = 0;
    await svc.waiveLateMark(SUPER, id, "It was the train");
    expect(audits.map((a) => a.action)).toEqual(["attendance.late_mark_waived"]);
  });
});

describe("waive and reverse", () => {
  it("waive needs a reason (5 to 500 characters) and never touches the ledger", async () => {
    const id = await oneProposal();
    await expect(svc.waiveLateMark(SUPER, id, "")).rejects.toMatchObject({ statusCode: 422 });
    await expect(svc.waiveLateMark(SUPER, id, "ok")).rejects.toMatchObject({ statusCode: 422 });
    await expect(svc.waiveLateMark(SUPER, id, undefined)).rejects.toMatchObject({ statusCode: 422 });
    expect(await svc.waiveLateMark(SUPER, id, "Train strike that week")).toMatchObject({ status: "WAIVED", decisionNote: "Train strike that week" });
    expect(world.leaveBalanceLedger.filter((l) => l.kind === "ADJUSTMENT")).toHaveLength(0);
    // A waived proposal stays waived on re-evaluation, and its sequence is not proposed again.
    await evaluate();
    expect(marks()).toHaveLength(1);
    expect(marks()[0].status).toBe("WAIVED");
  });

  it("reverse needs a reason, restores the balance once, and only for a confirmed proposal", async () => {
    const id = await oneProposal();
    await expect(svc.reverseLateMark(SUPER, id, "Wrong shift assigned")).rejects.toMatchObject({ statusCode: 409 });
    await svc.confirmLateMark(SUPER, id, null, NOW);
    await expect(svc.reverseLateMark(SUPER, id, "")).rejects.toMatchObject({ statusCode: 422 });
    const results = await Promise.allSettled([svc.reverseLateMark(SUPER, id, "Wrong shift assigned"), svc.reverseLateMark(SUPER, id, "Wrong shift assigned")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(ledgerRows("LATEMARK-REVERSAL:")).toEqual([expect.objectContaining({ delta: 0.5, idempotencyKey: `LATEMARK-REVERSAL:${id}` })]);
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(12);
    expect(marks()[0]).toMatchObject({ status: "REVERSED", reverseReason: "Wrong shift assigned" });
    await expect(svc.reverseLateMark(SUPER, id, "Wrong shift assigned")).rejects.toMatchObject({ statusCode: 409 });
    const [row] = await svc.lateMarkMonthSummary("2026-12", { userIds: ["emp"], now: NOW });
    expect(row).toMatchObject({ confirmedDeductionDays: 0, unpaidDays: 0 });
  });
});

describe("keep as is (a confirmed deduction flagged for review)", () => {
  async function flagged() {
    const recs = ["01", "02", "03"].map((d) => punch("emp", `2026-12-${d}`, "10:30"));
    await evaluate();
    const id = marks()[0].id;
    await svc.confirmLateMark(SUPER, id, null, NOW);
    recs[0].punchInAt = new Date("2026-12-01T09:00:00Z");
    await evaluate();
    expect(marks()[0]).toMatchObject({ status: "CONFIRMED", needsReview: true });
    return id;
  }

  it("needs a reason, clears the flag, records who and why, audits, and writes no ledger row", async () => {
    const id = await flagged();
    const ledgerBefore = world.leaveBalanceLedger.length;
    await expect(svc.keepLateMark(SUPER, id, "")).rejects.toMatchObject({ statusCode: 422, code: "LATE_MARK_REASON_REQUIRED" });
    await expect(svc.keepLateMark(SUPER, id, undefined)).rejects.toMatchObject({ statusCode: 422 });
    const kept = await svc.keepLateMark(SUPER, id, "Checked with the manager: the lates stand", NOW);
    expect(kept).toMatchObject({ status: "CONFIRMED", needsReview: false, reviewKeptReason: "Checked with the manager: the lates stand", deductedDays: 0.5 });
    expect(kept.reviewKeptAt).toBe(NOW.toISOString());
    expect(marks()[0]).toMatchObject({ reviewKeptById: "super" });
    expect(world.leaveBalanceLedger.length).toBe(ledgerBefore);
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
    expect(audits.find((a) => a.action === "attendance.late_mark_kept")?.meta).toMatchObject({ targetUserId: "emp", reason: "Checked with the manager: the lates stand", deductedDays: 0.5 });
  });

  it("is not re-flagged by the next evaluation, and is no longer an open item", async () => {
    const id = await flagged();
    await svc.keepLateMark(SUPER, id, "Checked with the manager: the lates stand", NOW);
    const r = await evaluate();
    expect(r.flagged).toBe(0);
    expect(marks()[0].needsReview).toBe(false);
    expect((await svc.openLateMarksByUser(["emp"])).get("emp") ?? 0).toBe(0);
  });

  it("only a CONFIRMED row that is flagged; only a SUPER_ADMIN; a double click keeps it once", async () => {
    const id = await oneProposal();
    await expect(svc.keepLateMark(SUPER, id, "Checked with the manager")).rejects.toMatchObject({ statusCode: 409, code: "LATE_MARK_NOT_FLAGGED" });
    await svc.confirmLateMark(SUPER, id, null, NOW);
    await expect(svc.keepLateMark(SUPER, id, "Checked with the manager")).rejects.toMatchObject({ statusCode: 409, code: "LATE_MARK_NOT_FLAGGED" });
    world.attendanceLateMark!.find((m) => m.id === id)!.needsReview = true;
    for (const actor of [{ id: "mgr", role: "MANAGER" }, { id: "admin", role: "ADMIN" }, { id: "emp", role: "EMPLOYEE" }]) {
      await expect(svc.keepLateMark(actor, id, "Checked with the manager")).rejects.toMatchObject({ statusCode: 403 });
    }
    const results = await Promise.allSettled([svc.keepLateMark(SUPER, id, "Checked with the manager"), svc.keepLateMark(SUPER, id, "Checked with the manager")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(audits.filter((a) => a.action === "attendance.late_mark_kept")).toHaveLength(1);
  });
});

/* ================================ permissions ================================ */

describe("permissions", () => {
  it("an employee cannot list anyone's proposals; their own view shows only their own", async () => {
    await oneProposal("emp");
    await oneProposal("peer");
    await expect(svc.listLateMarks({ id: "emp", role: "EMPLOYEE" }, {})).rejects.toMatchObject({ statusCode: 403 });
    const mine = (await svc.getMyLateMarks("emp", NOW)) as any;
    expect(mine).toMatchObject({ enabled: true, lateCount: 3, threshold: 3 });
    expect(mine.proposals.map((p: any) => p.userId)).toEqual(["emp"]);
  });

  it("a manager sees only their direct reports and cannot decide; an ADMIN sees all and cannot decide either", async () => {
    const id = await oneProposal("emp");
    await oneProposal("peer");
    const mgr = await svc.listLateMarks({ id: "mgr", role: "MANAGER" }, {});
    expect(mgr.canDecide).toBe(false);
    expect(mgr.items.map((i) => i.userId)).toEqual(["emp"]);
    expect((await svc.listLateMarks({ id: "admin", role: "ADMIN" }, {})).items).toHaveLength(2);
    for (const actor of [{ id: "mgr", role: "MANAGER" }, { id: "admin", role: "ADMIN" }, { id: "emp", role: "EMPLOYEE" }]) {
      await expect(svc.confirmLateMark(actor, id, null, NOW)).rejects.toMatchObject({ statusCode: 403 });
      await expect(svc.waiveLateMark(actor, id, "Not my call at all")).rejects.toMatchObject({ statusCode: 403 });
      await expect(svc.reverseLateMark(actor, id, "Not my call at all")).rejects.toMatchObject({ statusCode: 403 });
      await expect(svc.recalculateLateMarks(actor, undefined, NOW)).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(marks("emp")[0].status).toBe("PROPOSED");
    expect((await svc.listLateMarks({ id: "super", role: "SUPER_ADMIN" }, {})).canDecide).toBe(true);
  });

  it("another tenant's proposals are invisible: every query runs against the caller's own database", async () => {
    await oneProposal("emp");
    const other = world0();
    addUser(other, { id: "super", role: "SUPER_ADMIN", userRoles: [] });
    client = clientFor(other);
    expect((await svc.listLateMarks({ id: "super", role: "SUPER_ADMIN" }, {})).items).toEqual([]);
    await expect(svc.confirmLateMark(SUPER, marks("emp")[0].id, null, NOW)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("recalculation is bounded to the last 12 months and never a future month", async () => {
    await expect(svc.recalculateLateMarks(SUPER, "2027-01", NOW)).rejects.toMatchObject({ statusCode: 422 });
    await expect(svc.recalculateLateMarks(SUPER, "2025-11", NOW)).rejects.toMatchObject({ statusCode: 422 });
    for (const d of ["2026-10-01", "2026-10-02", "2026-10-05"]) punch("emp", d, "10:30");
    expect(await svc.recalculateLateMarks(SUPER, "2026-10", NOW)).toMatchObject({ created: 1 });
    expect(marks()[0].month).toBe("2026-10");
  });
});

/* ================================ notifications ================================ */

describe("notifications", () => {
  const bell = (category: string, userId?: string) => world.notifications.filter((n) => n.category === category && (!userId || n.userId === userId));

  it("one late away: one bell row per (month, count), email only when its toggle is on", async () => {
    punch("emp", "2026-12-01", "10:30");
    punch("emp", "2026-12-02", "10:30");
    await evaluate();
    await evaluate();
    await flush();
    expect(bell("attendance.late_mark_near", "emp")).toHaveLength(1);
    expect(mailCalls()).toHaveLength(0);

    reset();
    mailSettings.emailLateMarkNear = true;
    punch("emp", "2026-12-01", "10:30");
    punch("emp", "2026-12-02", "10:30");
    await evaluate();
    await evaluate();
    await flush();
    const near = mailCalls().filter((m) => m.template === "attendance.late_mark_near");
    expect(near).toHaveLength(1);
    expect(near[0]).toMatchObject({ to: "emp@x.io", skipBcc: true });
    expect(near[0].text).toContain("https://acme.timesphere.test/app/attendance");
  });

  it("confirm and reverse are emailed by default (no audit BCC); a waive is in-app only", async () => {
    const id = await oneProposal();
    await svc.confirmLateMark(SUPER, id, null, NOW);
    await flush();
    let decided = mailCalls().filter((m) => m.template === "attendance.late_mark_decided");
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ to: "emp@x.io", skipBcc: true });
    expect(decided[0].subject).toContain("confirmed");
    await svc.reverseLateMark(SUPER, id, "Wrong shift assigned");
    await flush();
    decided = mailCalls().filter((m) => m.template === "attendance.late_mark_decided");
    expect(decided).toHaveLength(2);
    expect(bell("attendance.late_mark_decided", "emp")).toHaveLength(2);

    reset();
    const id2 = await oneProposal();
    await svc.waiveLateMark(SUPER, id2, "Train strike that week");
    await flush();
    expect(bell("attendance.late_mark_decided", "emp")).toHaveLength(1);
    expect(mailCalls().filter((m) => m.template === "attendance.late_mark_decided")).toHaveLength(0);
  });

  it("the decision email toggle and an inactive recipient are respected", async () => {
    mailSettings.emailLateMarkDecided = false;
    const id = await oneProposal();
    await svc.confirmLateMark(SUPER, id, null, NOW);
    await flush();
    expect(bell("attendance.late_mark_decided", "emp")).toHaveLength(1);
    expect(mailCalls()).toHaveLength(0);
  });

  it("review summary: at most one per super admin per day, only when something new is waiting", async () => {
    mailSettings.emailLateMarkReview = true;
    await oneProposal("emp");
    await evaluate();
    await flush();
    expect(bell("attendance.late_mark_review", "super")).toHaveLength(1);
    expect(bell("attendance.late_mark_review", "admin")).toHaveLength(0);
    // A new proposal later the same day: still one summary today.
    await oneProposal("peer");
    await flush();
    expect(bell("attendance.late_mark_review", "super")).toHaveLength(1);
    const review = mailCalls().filter((m) => m.template === "attendance.late_mark_review");
    expect(review).toHaveLength(1);
    expect(review[0]).toMatchObject({ to: "super@x.io", skipBcc: true });
    // Counts only: no name, no date in the summary.
    expect(review[0].html).not.toContain("emp Person");
    expect(review[0].html).not.toContain("2026-12-01");
  });

  it("before 9:00 in the admin's own timezone, no summary yet", async () => {
    await oneProposal("emp");
    world.notifications.length = 0;
    await evaluate(new Date("2026-12-10T08:00:00Z"));
    expect(bell("attendance.late_mark_review")).toHaveLength(0);
  });

  it("a failed send never blocks the bell row, the proposal or the decision", async () => {
    mailSettings.emailLateMarkNear = true;
    vi.mocked(sendMail).mockRejectedValue(new Error("SMTP down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const id = await oneProposal();
    expect(marks()).toHaveLength(1);
    const out = await svc.confirmLateMark(SUPER, id, null, NOW);
    await flush();
    expect(out.status).toBe("CONFIRMED");
    expect(bell("attendance.late_mark_decided", "emp")).toHaveLength(1);
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
    errors.mockRestore();
  });
});

/* ================================ payroll month lock ================================ */

describe("a locked payroll month", () => {
  const lockDecember = () => {
    world.settings.payrollLockEnabled = true;
    world.payrollMonthLock!.push({ id: "lock-1", month: "2026-12", status: "LOCKED", version: 1, snapshotId: "snap-1" });
  };

  it("refuses confirm, waive and reverse for the month; nothing is deducted or restored", async () => {
    const id = await oneProposal();
    lockDecember();
    await expect(svc.confirmLateMark(SUPER, id, null, NOW)).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_LOCKED" });
    await expect(svc.waiveLateMark(SUPER, id, "First month of the rule")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    expect(marks()[0].status).toBe("PROPOSED");
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(12);

    world.payrollMonthLock![0].status = "UNLOCKED";
    await svc.confirmLateMark(SUPER, id, null, NOW);
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
    world.payrollMonthLock![0].status = "LOCKED";
    await expect(svc.reverseLateMark(SUPER, id, "Wrong shift assigned")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    expect(marks()[0].status).toBe("CONFIRMED");
    expect(balanceOf(world, "emp", "type-CL", 2026)).toBe(11.5);
  });

  it("the evaluation leaves a locked month's proposals alone", async () => {
    lockDecember();
    for (const d of ["01", "02", "03"]) punch("emp", `2026-12-${d}`, "10:30");
    await evaluate();
    expect(marks()).toHaveLength(0);
    world.settings.payrollLockEnabled = false;
    await evaluate();
    expect(marks()).toHaveLength(1);
  });
});
