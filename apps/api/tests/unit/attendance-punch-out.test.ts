/**
 * Punch-out reminder and auto-close (services/attendance-punch-out.service.ts) against an in-memory
 * AttendanceRecord table whose updateMany honours its `where` the way MySQL does, so "conditional
 * update" claims are tested for real: a second sweep, a concurrent sweep or a punch-out that lands
 * first all lose the claim and send nothing.
 *
 * Covered: the reminder fires once (re-run and concurrent run), not before its threshold, not once
 * punched out, in the person's own timezone; auto-close sets the shift end, marks the record, audits
 * and notifies once; voided / corrected / already-closed days are skipped; the person's own punch-out
 * wins a race; settings off (or attendance off) do nothing; settings validation and bounds.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Rec = {
  id: string;
  userId: string;
  workDate: Date;
  punchInAt: Date;
  punchOutAt: Date | null;
  voidedAt: Date | null;
  autoClosedAt: Date | null;
  punchOutReminderAt: Date | null;
  source: string;
};

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  attendanceOn: true,
  users: [] as Array<{ id: string; managerId: string | null; timezone: string | null }>,
  records: [] as Rec[],
  corrections: [] as Array<{ userId: string; workDate: Date; status: string }>,
  shiftRows: [] as Array<Record<string, unknown>>,
  locks: [] as Array<{ month: string; status: string }>,
  sent: [] as Array<{ userId: string; category: string; title: string; body: string; link?: string }>,
  audits: [] as Array<{ action: string; entityId?: string; metadata?: any; provenance?: any }>,
  /** Runs between the sweep's read and its first write: a punch-out "at the same moment". */
  afterRead: null as null | (() => void)
}));

function matches(row: Record<string, unknown>, where: Record<string, any>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    const value = row[key];
    if (cond === null) {
      if (value != null) return false;
    } else if (cond instanceof Date) {
      if (!(value instanceof Date) || value.getTime() !== cond.getTime()) return false;
    } else if (typeof cond === "object") {
      if ("not" in cond && value === cond.not) return false;
      if ("gte" in cond && (value as Date).getTime() < cond.gte.getTime()) return false;
      if ("lte" in cond && (value as Date).getTime() > cond.lte.getTime()) return false;
      if ("in" in cond && !cond.in.includes(value)) return false;
    } else if (value !== cond) return false;
  }
  return true;
}

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    globalAttendanceSettings: {
      upsert: async () => h.settings,
      findUnique: async () => h.settings
    },
    attendanceRecord: {
      findMany: async ({ where }: any) => {
        const rows = h.records
          .filter((r) => matches(r, where))
          .map((r) => ({ ...r, user: h.users.find((u) => u.id === r.userId)! }))
          .map((r) => structuredClone(r));
        const hook = h.afterRead;
        h.afterRead = null;
        hook?.();
        return rows;
      },
      // The atomic conditional write: check and set happen with no await in between.
      updateMany: async ({ where, data }: any) => {
        const hits = h.records.filter((r) => matches(r, where));
        for (const r of hits) Object.assign(r, data);
        return { count: hits.length };
      }
    },
    attendanceRegularizationRequest: {
      findMany: async ({ where }: any) => h.corrections.filter((c) => where.userId.in.includes(c.userId) && c.status === where.status && matches(c, { workDate: where.workDate }))
    },
    attendanceRosterDay: { findMany: async () => [] },
    attendanceShiftAssignment: { findMany: async () => h.shiftRows },
    payrollMonthLock: { findMany: async ({ where }: any) => h.locks.filter((l) => where.month.in.includes(l.month) && l.status === where.status) }
  }
}));
vi.mock("../../src/config/env.js", () => ({ serverTimezone: "UTC", env: {} }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
// The email fallback templates build links from the tenant host; `env` is stubbed above, so the real
// module (and the control-plane client it imports) cannot load here.
vi.mock("../../src/services/workspace-directory.service.js", () => ({ tenantBaseUrl: () => "https://acme.timesphere.test" }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async () => true,
  getPlanningEntitlements: async () => ({ attendanceEnabled: true })
}));
vi.mock("../../src/services/attendance-punch.service.js", () => ({ isAttendanceOn: async () => h.attendanceOn }));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: async (_actor: unknown, action: string, _entity: string, entityId?: string, metadata?: unknown, provenance?: unknown) => {
    h.audits.push({ action, entityId, metadata, provenance });
  }
}));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (args: any) => {
    h.sent.push(args);
  }
}));

const svc = await import("../../src/services/attendance-punch-out.service.js");
const settingsSvc = await import("../../src/services/attendance-settings.service.js");

const WORK_DATE = "2026-12-09"; // a Wednesday
const day = (k: string) => new Date(`${k}T00:00:00Z`);
const at = (iso: string) => new Date(iso);

function addRecord(partial: Partial<Rec> & { id: string; userId: string }): Rec {
  const rec: Rec = {
    workDate: day(WORK_DATE),
    punchInAt: at(`${WORK_DATE}T04:00:00Z`),
    punchOutAt: null,
    voidedAt: null,
    autoClosedAt: null,
    punchOutReminderAt: null,
    source: "WEB",
    ...partial
  };
  h.records.push(rec);
  return rec;
}

beforeEach(() => {
  h.settings = {
    attendanceEnabled: true,
    expectedStartMinute: 600, // workspace day 10:00-18:00 (40h / 5 days)
    regularizationEnabled: true,
    punchOutReminderEnabled: true,
    punchOutReminderAfterMinutes: 30,
    autoPunchOutEnabled: true,
    autoPunchOutAfterMinutes: 240
  };
  h.attendanceOn = true;
  // UTC person: the workspace day ends 18:00Z, reminder at 18:30Z, auto-close at 22:00Z.
  h.users = [
    { id: "utc", managerId: null, timezone: "UTC" },
    { id: "ny", managerId: null, timezone: "America/New_York" },
    { id: "night", managerId: null, timezone: "UTC" }
  ];
  h.records = [];
  h.corrections = [];
  h.shiftRows = [];
  h.locks = [];
  h.sent = [];
  h.audits = [];
  h.afterRead = null;
});

describe("pure rules", () => {
  it("the workspace day is the expected start plus the expected daily hours", () => {
    expect(svc.workspaceDayWindow(600, 40, [1, 2, 3, 4, 5])).toMatchObject({ startMinute: 600, endMinute: 1080 });
    expect(svc.workspaceDayWindow(540, 45, [1, 2, 3, 4, 5]).endMinute).toBe(540 + 540);
    // A capacity of 0 still has an end (an hour), and a very long day wraps past midnight.
    expect(svc.workspaceDayWindow(600, 0, [1, 2, 3, 4, 5]).endMinute).toBe(600 + 8 * 60);
    expect(svc.workspaceDayWindow(1200, 60, [1, 2, 3, 4, 5]).endMinute).toBe((1200 + 720) % 1440);
  });

  it("measures from the punch-in when it came after the shift end", () => {
    const end = at("2026-12-09T18:00:00Z");
    expect(svc.punchOutBaseline(at("2026-12-09T09:00:00Z"), end)).toBe(end);
    expect(svc.punchOutBaseline(at("2026-12-09T20:00:00Z"), end).toISOString()).toBe("2026-12-09T20:00:00.000Z");
  });

  it("decides remind / close / nothing", () => {
    const base = at("2026-12-09T18:00:00Z");
    const act = (now: string, over: Partial<Parameters<typeof svc.punchOutActionFor>[0]> = {}) =>
      svc.punchOutActionFor({ now: at(now), baseline: base, reminderAfterMinutes: 30, autoAfterMinutes: 240, alreadyReminded: false, protectedDay: false, ...over });
    expect(act("2026-12-09T18:29:59Z")).toBeNull();
    expect(act("2026-12-09T18:30:00Z")).toBe("REMIND");
    expect(act("2026-12-09T18:30:00Z", { alreadyReminded: true })).toBeNull();
    expect(act("2026-12-09T22:00:00Z")).toBe("AUTO_CLOSE");
    expect(act("2026-12-09T22:00:00Z", { protectedDay: true })).toBeNull();
    expect(act("2026-12-09T22:00:00Z", { autoAfterMinutes: null })).toBe("REMIND");
    // A reminder is not sent long after its window (switching the feature on must not nag about old days).
    expect(act("2026-12-10T07:00:00Z", { autoAfterMinutes: null })).toBeNull();
  });
});

describe("settings", () => {
  it("are bounded", () => {
    const body = settingsSvc.attendanceSettingsBody;
    expect(body.safeParse({ punchOutReminderAfterMinutes: 30, autoPunchOutAfterMinutes: 240 }).success).toBe(true);
    expect(body.safeParse({ punchOutReminderAfterMinutes: -1 }).success).toBe(false);
    expect(body.safeParse({ punchOutReminderAfterMinutes: 721 }).success).toBe(false);
    expect(body.safeParse({ punchOutReminderAfterMinutes: 30.5 }).success).toBe(false);
    expect(body.safeParse({ autoPunchOutAfterMinutes: 29 }).success).toBe(false);
    expect(body.safeParse({ autoPunchOutAfterMinutes: 1441 }).success).toBe(false);
    expect(body.safeParse({ autoPunchOutEnabled: "yes" }).success).toBe(false);
  });

  it("refuses an auto-close that would come before the reminder, only when both are on", () => {
    const base = { punchOutReminderEnabled: true, punchOutReminderAfterMinutes: 60, autoPunchOutEnabled: true };
    expect(settingsSvc.punchOutSettingsProblem({ ...base, autoPunchOutAfterMinutes: 60 })).toMatch(/after the punch-out reminder/);
    expect(settingsSvc.punchOutSettingsProblem({ ...base, autoPunchOutAfterMinutes: 61 })).toBeNull();
    expect(settingsSvc.punchOutSettingsProblem({ ...base, autoPunchOutEnabled: false, autoPunchOutAfterMinutes: 30 })).toBeNull();
  });
});

describe("reminder", () => {
  beforeEach(() => {
    h.settings.autoPunchOutEnabled = false;
  });

  it("does nothing before the threshold", async () => {
    addRecord({ id: "r1", userId: "utc" });
    expect(await svc.runPunchOutSweep(at("2026-12-09T18:29:00Z"))).toEqual({ reminded: 0, closed: 0 });
    expect(h.sent).toHaveLength(0);
  });

  it("fires once, however often the sweep runs", async () => {
    addRecord({ id: "r1", userId: "utc" });
    expect((await svc.runPunchOutSweep(at("2026-12-09T18:31:00Z"))).reminded).toBe(1);
    expect((await svc.runPunchOutSweep(at("2026-12-09T18:41:00Z"))).reminded).toBe(0);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ userId: "utc", category: "reminder.punch_out", link: "/app/attendance" });
    expect(h.sent[0].body).toContain("18:00");
    expect(h.records[0].punchOutReminderAt).toEqual(at("2026-12-09T18:31:00Z"));
  });

  it("fires once when two workers sweep at the same moment", async () => {
    addRecord({ id: "r1", userId: "utc" });
    const now = at("2026-12-09T18:31:00Z");
    const [a, b] = await Promise.all([svc.runPunchOutSweep(now), svc.runPunchOutSweep(now)]);
    expect(a.reminded + b.reminded).toBe(1);
    expect(h.sent).toHaveLength(1);
  });

  it("is not sent once the person has punched out", async () => {
    addRecord({ id: "r1", userId: "utc", punchOutAt: at("2026-12-09T17:55:00Z") });
    await svc.runPunchOutSweep(at("2026-12-09T18:31:00Z"));
    expect(h.sent).toHaveLength(0);
  });

  it("uses the person's own timezone, not the server's", async () => {
    // New York in December is UTC-5: their 18:00 is 23:00Z, so the reminder is due at 23:30Z.
    addRecord({ id: "r1", userId: "ny", punchInAt: at("2026-12-09T14:00:00Z") });
    await svc.runPunchOutSweep(at("2026-12-09T18:31:00Z")); // 18:31 UTC = 13:31 in New York
    await svc.runPunchOutSweep(at("2026-12-09T23:29:00Z"));
    expect(h.sent).toHaveLength(0);
    await svc.runPunchOutSweep(at("2026-12-09T23:31:00Z"));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].userId).toBe("ny");
  });

  it("follows a night shift across midnight", async () => {
    h.shiftRows = [
      {
        userId: "night",
        managerId: null,
        effectiveFrom: day("2026-12-01"),
        effectiveTo: null,
        shift: { id: "s-night", name: "Night", startMinute: 22 * 60, endMinute: 6 * 60, breakMinutes: 0, workingDays: [0, 1, 2, 3, 4, 5, 6] }
      }
    ];
    addRecord({ id: "r1", userId: "night", punchInAt: at("2026-12-09T22:00:00Z") });
    await svc.runPunchOutSweep(at("2026-12-10T06:20:00Z"));
    expect(h.sent).toHaveLength(0);
    await svc.runPunchOutSweep(at("2026-12-10T06:31:00Z"));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].body).toContain("06:00");
  });
});

describe("auto-close", () => {
  it("closes at the shift end, marks the record, audits and notifies once", async () => {
    const rec = addRecord({ id: "r1", userId: "utc" });
    const now = at("2026-12-09T22:05:00Z");
    expect(await svc.runPunchOutSweep(now)).toEqual({ reminded: 0, closed: 1 });
    expect(rec.punchOutAt).toEqual(at("2026-12-09T18:00:00Z")); // the shift end, not when the sweep ran
    expect(rec.autoClosedAt).toEqual(now);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ action: "attendance.auto_punched_out", entityId: "r1", provenance: { actorType: "SYSTEM" } });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ userId: "utc", category: "attendance.auto_punch_out", link: `/app/attendance?day=${WORK_DATE}` });
    expect(h.sent[0].body).toContain(`Your punch-out for ${WORK_DATE} was closed automatically`);
    expect(h.sent[0].body).toContain("Request a correction if the time is wrong.");

    await svc.runPunchOutSweep(at("2026-12-09T22:15:00Z"));
    expect(h.audits).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
  });

  it("never sets the punch-out before the punch-in: a late start is measured from the punch-in", async () => {
    const rec = addRecord({ id: "r1", userId: "utc", punchInAt: at("2026-12-09T20:00:00Z") });
    await svc.runPunchOutSweep(at("2026-12-09T22:05:00Z"));
    expect(rec.punchOutAt).toBeNull();
    await svc.runPunchOutSweep(at("2026-12-10T00:01:00Z"));
    expect(rec.punchOutAt).toEqual(at("2026-12-09T20:00:00Z"));
    expect(h.sent.at(-1)!.body).toContain("at your punch-in time");
  });

  it("skips voided, corrected and already-closed days", async () => {
    addRecord({ id: "voided", userId: "utc", voidedAt: at("2026-12-09T12:00:00Z") });
    addRecord({ id: "closed", userId: "ny", autoClosedAt: at("2026-12-09T23:00:00Z"), punchOutAt: at("2026-12-09T23:00:00Z") });
    addRecord({ id: "reg-source", userId: "night", source: "REGULARIZATION" });
    h.users.push({ id: "corrected", managerId: null, timezone: "UTC" });
    addRecord({ id: "corrected-day", userId: "corrected" });
    h.corrections.push({ userId: "corrected", workDate: day(WORK_DATE), status: "APPROVED" });
    const before = structuredClone(h.records);
    expect(await svc.runPunchOutSweep(at("2026-12-10T05:00:00Z"))).toEqual({ reminded: 0, closed: 0 });
    expect(h.records).toEqual(before);
    expect(h.sent).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });

  it("closes once when two workers sweep at the same moment", async () => {
    addRecord({ id: "r1", userId: "utc" });
    const now = at("2026-12-09T22:05:00Z");
    const [a, b] = await Promise.all([svc.runPunchOutSweep(now), svc.runPunchOutSweep(now)]);
    expect(a.closed + b.closed).toBe(1);
    expect(h.audits).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
  });

  it("the person's own punch-out wins when it lands as the sweep runs", async () => {
    const rec = addRecord({ id: "r1", userId: "utc" });
    h.afterRead = () => {
      rec.punchOutAt = at("2026-12-09T22:04:00Z");
    };
    expect((await svc.runPunchOutSweep(at("2026-12-09T22:05:00Z"))).closed).toBe(0);
    expect(rec.punchOutAt).toEqual(at("2026-12-09T22:04:00Z"));
    expect(rec.autoClosedAt).toBeNull();
    expect(h.sent).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });

  it("an approval that turns the day into a correction meanwhile is not closed", async () => {
    const rec = addRecord({ id: "r1", userId: "utc" });
    h.afterRead = () => {
      rec.source = "REGULARIZATION";
    };
    expect((await svc.runPunchOutSweep(at("2026-12-09T22:05:00Z"))).closed).toBe(0);
    expect(rec.autoClosedAt).toBeNull();
  });

  it("says to ask the manager when corrections are off", async () => {
    h.settings.regularizationEnabled = false;
    addRecord({ id: "r1", userId: "utc" });
    await svc.runPunchOutSweep(at("2026-12-09T22:05:00Z"));
    expect(h.sent[0].body).toContain("Ask your manager");
  });

  it("leaves days older than the lookback alone", async () => {
    const old = addRecord({ id: "old", userId: "utc", workDate: day("2026-12-01"), punchInAt: at("2026-12-01T04:00:00Z") });
    await svc.runPunchOutSweep(at("2026-12-09T22:05:00Z"));
    expect(old.punchOutAt).toBeNull();
  });
});

describe("off", () => {
  it("does nothing when both settings are off (the default)", async () => {
    h.settings.punchOutReminderEnabled = false;
    h.settings.autoPunchOutEnabled = false;
    const rec = addRecord({ id: "r1", userId: "utc" });
    expect(await svc.runPunchOutSweep(at("2026-12-10T05:00:00Z"))).toEqual({ reminded: 0, closed: 0 });
    expect(rec.punchOutAt).toBeNull();
    expect(rec.punchOutReminderAt).toBeNull();
    expect(h.sent).toHaveLength(0);
  });

  it("does nothing when attendance itself is off", async () => {
    h.attendanceOn = false;
    const rec = addRecord({ id: "r1", userId: "utc" });
    await svc.runPunchOutSweep(at("2026-12-10T05:00:00Z"));
    expect(rec.punchOutAt).toBeNull();
    h.attendanceOn = true;
    h.settings.attendanceEnabled = false;
    await svc.runPunchOutSweep(at("2026-12-10T05:00:00Z"));
    expect(rec.punchOutAt).toBeNull();
    expect(h.sent).toHaveLength(0);
  });

  it("reminder only: never closes anything", async () => {
    h.settings.autoPunchOutEnabled = false;
    const rec = addRecord({ id: "r1", userId: "utc" });
    await svc.runPunchOutSweep(at("2026-12-09T23:00:00Z"));
    expect(rec.punchOutAt).toBeNull();
    expect(h.sent.map((s) => s.category)).toEqual(["reminder.punch_out"]);
  });
});

describe("a locked payroll month", () => {
  it("is never swept: no reminder, no auto-close, the record untouched", async () => {
    h.settings.payrollLockEnabled = true;
    h.locks.push({ month: "2026-12", status: "LOCKED" });
    addRecord({ id: "r1", userId: "utc" });
    expect(await svc.runPunchOutSweep(at("2026-12-09T22:01:00Z"))).toEqual({ reminded: 0, closed: 0 });
    expect(h.records[0]).toMatchObject({ punchOutAt: null, autoClosedAt: null, punchOutReminderAt: null });
    expect(h.sent).toHaveLength(0);
    // Unlocked (or the feature off): the sweep closes it as before.
    h.locks[0].status = "UNLOCKED";
    expect((await svc.runPunchOutSweep(at("2026-12-09T22:01:00Z"))).closed).toBe(1);
  });
});
