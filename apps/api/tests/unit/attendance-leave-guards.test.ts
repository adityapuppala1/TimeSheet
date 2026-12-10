/**
 * Punch / leave guards (services/attendance-leave-guards.service.ts): the leave form's punch
 * overlap, the punch-in pop-up's leave prompt, unexplained days (person, team, weekly digest) and
 * the short-day hint. None of these may change a day's status or create/cancel anything; the
 * visibility tests pin "self or the Team Activity scope" on every read.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

type Row = { userId: string; date: string };
const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  people: [] as Array<{ id: string; name: string; avatarUrl: null; timezone: string | null; holidayCalendarId: null; managerId: string | null; status?: string }>,
  managers: [] as Array<{ id: string; timezone: string | null; role: { name: string } }>,
  records: [] as Array<Row & { punchInAt?: Date; punchOutAt?: Date | null }>,
  reasons: [] as Row[],
  corrections: [] as Array<Row & { status: string }>,
  leave: [] as Array<{ id?: string; userId: string; start: string; end: string; startHalf?: string; endHalf?: string; status: string; typeName?: string }>,
  holidays: [] as string[],
  claims: new Set<string>(),
  dismissals: [] as Array<{ userId: string; insightId: string; period: string }>,
  sent: [] as any[],
  userWheres: [] as any[],
  recordWheres: [] as any[],
  expectedHours: 8
}));

const inRange = (d: string, w: any) => (!w?.gte || d >= w.gte.toISOString().slice(0, 10)) && (!w?.lte || d <= w.lte.toISOString().slice(0, 10));
const ids = (w: any): string[] | null => (typeof w === "string" ? [w] : (w?.in ?? null));
const day = (d: string) => new Date(`${d}T00:00:00Z`);

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }: any) => h.people.find((p) => p.id === where.id) ?? null),
      findMany: vi.fn(async ({ where }: any) => {
        h.userWheres.push(where);
        if (where?.id?.in) return h.managers.filter((m) => where.id.in.includes(m.id));
        return h.people.filter((p) => {
          if (where?.managerId === null) return true;
          if (typeof where?.managerId === "string") return p.managerId === where.managerId;
          if (where?.managerId?.not === null) return p.managerId !== null;
          return true;
        });
      })
    },
    attendanceRecord: {
      findMany: vi.fn(async ({ where }: any) => {
        h.recordWheres.push(where);
        const allowed = ids(where.userId);
        return h.records
          .filter((r) => (!allowed || allowed.includes(r.userId)) && inRange(r.date, where.workDate))
          .filter((r) => where.punchOutAt?.not !== null || r.punchOutAt)
          .map((r) => ({ userId: r.userId, workDate: day(r.date), punchInAt: r.punchInAt ?? new Date(`${r.date}T03:32:00Z`), punchOutAt: r.punchOutAt ?? null }));
      })
    },
    missedDayReason: { findMany: vi.fn(async ({ where }: any) => h.reasons.filter((r) => ids(where.userId)!.includes(r.userId) && inRange(r.date, where.workDate)).map((r) => ({ userId: r.userId, workDate: day(r.date) }))) },
    attendanceRegularizationRequest: {
      findMany: vi.fn(async ({ where }: any) =>
        h.corrections.filter((r) => ids(where.userId)!.includes(r.userId) && where.status.in.includes(r.status) && inRange(r.date, where.workDate)).map((r) => ({ userId: r.userId, workDate: day(r.date) }))
      )
    },
    leaveRequest: {
      findMany: vi.fn(async ({ where }: any) => {
        const allowed = ids(where.userId);
        const statuses: string[] = typeof where.status === "string" ? [where.status] : where.status.in;
        return h.leave
          .filter((l) => (!allowed || allowed.includes(l.userId)) && statuses.includes(l.status))
          .filter((l) => l.start <= where.startDate.lte.toISOString().slice(0, 10) && l.end >= where.endDate.gte.toISOString().slice(0, 10))
          .map((l) => ({
            id: l.id ?? "req",
            userId: l.userId,
            status: l.status,
            startDate: day(l.start),
            endDate: day(l.end),
            startHalf: l.startHalf ?? "FULL",
            endHalf: l.endHalf ?? l.startHalf ?? "FULL",
            leaveType: { code: "PL", name: l.typeName ?? "Privilege leave" }
          }));
      })
    },
    attendanceInsightDismissal: {
      findMany: vi.fn(async ({ where }: any) => h.dismissals.filter((d) => d.userId === where.userId && where.insightId.in.includes(d.insightId))),
      upsert: vi.fn(async ({ create }: any) => h.dismissals.push(create)),
      create: vi.fn(async ({ data }: any) => {
        const k = `${data.userId}|${data.insightId}|${data.period}`;
        if (h.claims.has(k)) throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });
        h.claims.add(k);
      })
    }
  }
}));
vi.mock("../../src/services/attendance-settings.service.js", () => ({ getAttendanceSettings: vi.fn(async () => h.settings) }));
vi.mock("../../src/services/attendance-punch.service.js", () => ({ isAttendanceOn: vi.fn(async () => true) }));
vi.mock("../../src/services/planning.service.js", () => ({ getPlanningSettings: vi.fn(async () => ({ workingDays: [1, 2, 3, 4, 5] })) }));
vi.mock("../../src/services/attendance-shift.service.js", () => ({ shiftsForUsersInRange: vi.fn(async () => new Map()) }));
vi.mock("../../src/services/leave-capacity.service.js", () => ({
  expectedHoursByDay: vi.fn(async (userIds: string[], from: string, to: string) => {
    const m = new Map<string, number>();
    for (let d = from; d <= to; d = new Date(new Date(`${d}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10)) m.set(d, h.expectedHours);
    return new Map(userIds.map((u) => [u, m]));
  })
}));
vi.mock("../../src/services/attendance-team.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-team.service.js")>();
  return { ...real, loadHolidays: vi.fn(async () => (_cal: unknown, d: string) => (h.holidays.includes(d) ? { name: "Holiday" } : null)) };
});
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: vi.fn(async (n: any) => h.sent.push(n)) }));

const g = await import("../../src/services/attendance-leave-guards.service.js");
const inTenant = <T>(fn: () => Promise<T>) => runInTenant({} as PrismaClient, fn);

// Thursday 10 December 2026, 10:00 IST.
const NOW = new Date("2026-12-10T04:30:00Z");
const ASHA = { id: "asha", name: "Asha", avatarUrl: null, timezone: "Asia/Kolkata", holidayCalendarId: null, managerId: "meera" } as const;
const BEN = { id: "ben", name: "Ben", avatarUrl: null, timezone: "Asia/Kolkata", holidayCalendarId: null, managerId: "other" } as const;

beforeEach(() => {
  h.settings = { attendanceEnabled: true, leaveEnabled: true, unexplainedDayNudgeEnabled: true, unexplainedDayDigestEnabled: true };
  h.people = [{ ...ASHA }, { ...BEN }];
  h.managers = [
    { id: "meera", timezone: "Asia/Kolkata", role: { name: "MANAGER" } },
    { id: "other", timezone: "Asia/Kolkata", role: { name: "EMPLOYEE" } }
  ];
  h.records = [];
  h.reasons = [];
  h.corrections = [];
  h.leave = [];
  h.holidays = [];
  h.claims.clear();
  h.dismissals = [];
  h.sent = [];
  h.userWheres = [];
  h.recordWheres = [];
  h.expectedHours = 8;
});

/* ------------------------------ 1. leave form overlap ------------------------------ */

describe("punchOverlap", () => {
  const rec = (date: string, isoIn: string) => ({ date, punchInAt: new Date(isoIn), punchOutAt: null });
  const full = (s: string, e: string) => ({ startDate: s, endDate: e, startHalf: "FULL" as const, endHalf: "FULL" as const });

  it("finds a morning punch on a full day and suggests leaving the SECOND half", () => {
    const out = g.punchOverlap(full("2026-12-10", "2026-12-10"), [rec("2026-12-10", "2026-12-10T03:32:00Z")], "Asia/Kolkata");
    expect(out).toEqual([expect.objectContaining({ date: "2026-12-10", leaveHalf: "FULL", suggestHalf: "SECOND_HALF" })]);
  });

  it("counts only the punched days of a multi-day span", () => {
    const out = g.punchOverlap(full("2026-12-07", "2026-12-11"), [rec("2026-12-08", "2026-12-08T03:30:00Z"), rec("2026-12-10", "2026-12-10T04:00:00Z"), rec("2026-12-14", "2026-12-14T04:00:00Z")], "Asia/Kolkata");
    expect(out.map((d) => d.date)).toEqual(["2026-12-08", "2026-12-10"]);
  });

  it("half-day leave on the half that was NOT punched into is no clash; the other half is", () => {
    const morning = [rec("2026-12-10", "2026-12-10T03:32:00Z")];
    expect(g.punchOverlap({ startDate: "2026-12-10", endDate: "2026-12-10", startHalf: "SECOND_HALF", endHalf: "SECOND_HALF" }, morning, "Asia/Kolkata")).toEqual([]);
    expect(g.punchOverlap({ startDate: "2026-12-10", endDate: "2026-12-10", startHalf: "FIRST_HALF", endHalf: "FIRST_HALF" }, morning, "Asia/Kolkata")).toHaveLength(1);
  });

  it("judges morning/afternoon in the person's timezone, not UTC", () => {
    // 08:00 UTC = 13:30 IST (afternoon) but 03:00 New York (morning).
    const r = [rec("2026-12-10", "2026-12-10T08:00:00Z")];
    expect(g.punchOverlap(full("2026-12-10", "2026-12-10"), r, "Asia/Kolkata")[0].suggestHalf).toBe("FIRST_HALF");
    expect(g.punchOverlap(full("2026-12-10", "2026-12-10"), r, "America/New_York")[0].suggestHalf).toBe("SECOND_HALF");
  });

  it("getLeavePunchOverlap reads only the caller's own records, voided ones excluded", async () => {
    h.records = [{ userId: "asha", date: "2026-12-10" }, { userId: "ben", date: "2026-12-10" }];
    const out = await inTenant(() => g.getLeavePunchOverlap("asha", full("2026-12-10", "2026-12-10")));
    expect(out.days).toHaveLength(1);
    expect(h.recordWheres[0]).toMatchObject({ userId: "asha", voidedAt: null });
  });

  it("punchDaysForRequests counts the punched days per request", async () => {
    h.records = [{ userId: "asha", date: "2026-12-08" }, { userId: "asha", date: "2026-12-09" }, { userId: "ben", date: "2026-12-08" }];
    const m = await inTenant(() =>
      g.punchDaysForRequests([
        { id: "r1", userId: "asha", startDate: day("2026-12-07"), endDate: day("2026-12-09"), startHalf: "FULL", endHalf: "FULL" },
        { id: "r2", userId: "ben", startDate: day("2026-12-09"), endDate: day("2026-12-09"), startHalf: "FULL", endHalf: "FULL" }
      ])
    );
    expect(m.get("r1")).toBe(2);
    expect(m.get("r2")).toBe(0);
  });
});

/* ------------------------------ 2. punch-in prompt ------------------------------ */

describe("leave-day punch prompt", () => {
  it("full approved leave blocks; pending is soft; half-day only for the half being punched into", () => {
    expect(g.leaveTodayPromptKind("FULL", "APPROVED", 9)).toBe("BLOCKING");
    expect(g.leaveTodayPromptKind("FULL", "PENDING", 9)).toBe("SOFT");
    expect(g.leaveTodayPromptKind("FIRST_HALF", "APPROVED", 9)).toBe("BLOCKING");
    expect(g.leaveTodayPromptKind("FIRST_HALF", "APPROVED", 14)).toBeNull();
    expect(g.leaveTodayPromptKind("SECOND_HALF", "APPROVED", 9)).toBeNull();
    expect(g.leaveTodayPromptKind("SECOND_HALF", "APPROVED", 14)).toBe("BLOCKING");
  });

  it("cancel follows cancelLeave: approved leave starting today with a reason, started earlier only by an admin, pending always", () => {
    expect(g.canCancelOwnLeave("APPROVED", "2026-12-10", "2026-12-10", "EMPLOYEE")).toBe(true);
    expect(g.ownCancelRule("APPROVED", "2026-12-10", "2026-12-10", "EMPLOYEE")).toBe("NEEDS_REASON");
    expect(g.canCancelOwnLeave("APPROVED", "2026-12-09", "2026-12-10", "EMPLOYEE")).toBe(false);
    expect(g.ownCancelRule("APPROVED", "2026-12-11", "2026-12-10", "EMPLOYEE")).toBe("ALLOWED");
    expect(g.ownCancelRule("APPROVED", "2026-12-10", "2026-12-10", "ADMIN")).toBe("ALLOWED");
    expect(g.canCancelOwnLeave("PENDING", "2026-12-01", "2026-12-10", "EMPLOYEE")).toBe(true);
  });

  it("leaveTodayPrompt offers the cancel, with a reason, for approved leave starting today", async () => {
    h.leave = [{ id: "t", userId: "asha", start: "2026-12-10", end: "2026-12-11", status: "APPROVED", typeName: "Privilege leave" }];
    const p = await inTenant(() => g.leaveTodayPrompt("asha", "2026-12-10", { now: NOW, timeZone: "Asia/Kolkata", role: "EMPLOYEE" }));
    expect(p).toMatchObject({ kind: "BLOCKING", requestId: "t", canCancel: true, cancelNeedsReason: true });
  });

  it("leaveTodayPrompt prefers approved over pending and names the type", async () => {
    h.leave = [
      { id: "p", userId: "asha", start: "2026-12-10", end: "2026-12-10", status: "PENDING" },
      { id: "a", userId: "asha", start: "2026-12-09", end: "2026-12-11", status: "APPROVED", typeName: "Privilege leave" }
    ];
    const p = await inTenant(() => g.leaveTodayPrompt("asha", "2026-12-10", { now: NOW, timeZone: "Asia/Kolkata", role: "EMPLOYEE" }));
    expect(p).toMatchObject({ kind: "BLOCKING", requestId: "a", leaveTypeName: "Privilege leave", canCancel: false, cancelNeedsReason: false });
  });

  it("is silent with leave off and never reads someone else's leave", async () => {
    h.leave = [{ userId: "ben", start: "2026-12-10", end: "2026-12-10", status: "APPROVED" }];
    expect(await inTenant(() => g.leaveTodayPrompt("asha", "2026-12-10", { now: NOW, timeZone: "Asia/Kolkata" }))).toBeNull();
    h.settings.leaveEnabled = false;
    h.leave = [{ userId: "asha", start: "2026-12-10", end: "2026-12-10", status: "APPROVED" }];
    expect(await inTenant(() => g.leaveTodayPrompt("asha", "2026-12-10", { now: NOW, timeZone: "Asia/Kolkata" }))).toBeNull();
  });

  it("punchedOnLeave marks a punch on FULL leave only", () => {
    expect(g.punchedOnLeave({ half: "FULL" }, true)).toBe(true);
    expect(g.punchedOnLeave({ half: "FIRST_HALF" }, true)).toBe(false);
    expect(g.punchedOnLeave(null, true)).toBe(false);
    expect(g.punchedOnLeave({ half: "FULL" }, false)).toBe(false);
  });
});

/* ------------------------------ 3. unexplained days ------------------------------ */

describe("unexplainedDays (pure)", () => {
  const base = {
    dates: ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"],
    now: NOW,
    timeZone: "Asia/Kolkata",
    workingDays: [1, 2, 3, 4, 5],
    isHoliday: (d: string) => d === "2026-12-08",
    approvedLeave: () => null,
    pendingLeave: new Set<string>(),
    reasons: new Set<string>(),
    corrections: new Set<string>(),
    punched: new Set<string>()
  };

  it("skips weekends, holidays and today (not over yet)", () => {
    expect(g.unexplainedDays(base)).toEqual(["2026-12-07", "2026-12-09"]);
  });

  it("approved full leave, pending leave, a reason or a correction each explain a day", () => {
    expect(g.unexplainedDays({ ...base, approvedLeave: (d) => (d === "2026-12-07" ? { type: "PL", half: "FULL" } : null) })).toEqual(["2026-12-09"]);
    expect(g.unexplainedDays({ ...base, pendingLeave: new Set(["2026-12-07"]) })).toEqual(["2026-12-09"]);
    expect(g.unexplainedDays({ ...base, reasons: new Set(["2026-12-09"]) })).toEqual(["2026-12-07"]);
    expect(g.unexplainedDays({ ...base, corrections: new Set(["2026-12-09"]), punched: new Set(["2026-12-07"]) })).toEqual([]);
  });

  it("half-day approved leave with no punch is still unexplained (the other half was owed)", () => {
    expect(g.unexplainedDays({ ...base, approvedLeave: (d) => (d === "2026-12-07" ? { type: "PL", half: "FIRST_HALF" } : null) })).toContain("2026-12-07");
  });

  it("INVARIANT: every unexplained day is an ABSENT day under the one day-status rule (the analytics split relies on it)", async () => {
    const { resolveDayStatus, isUnexplainedDay } = await import("../../src/services/attendance-day-status.js");
    const shift = { startMinute: 600, endMinute: 1080, breakMinutes: 60, workingDays: [0, 6] };
    const cases = [
      { ...base },
      { ...base, shiftOn: () => shift },
      { ...base, approvedLeave: (d: string) => (d === "2026-12-07" ? { type: "PL", half: "FIRST_HALF" as const } : null) },
      { ...base, approvedLeave: (d: string) => (d === "2026-12-07" ? { type: "PL", half: "FULL" as const } : null) }
    ];
    for (const c of cases) {
      for (const d of g.unexplainedDays(c)) {
        const status = resolveDayStatus({ dateKey: d, workingDays: c.workingDays, holiday: c.isHoliday(d) ? { name: "h" } : null, leave: c.approvedLeave(d), punchedIn: false, now: c.now, timeZone: c.timeZone, shift: "shiftOn" in c ? c.shiftOn() : null }).status;
        expect(status).toBe("ABSENT");
        expect(isUnexplainedDay(status, { punched: false, reason: false, correction: false, pendingLeave: false })).toBe(true);
      }
    }
    // Any explanation flips it, and a non-ABSENT status is never unexplained.
    for (const flag of ["reason", "correction", "pendingLeave", "punched"] as const) {
      expect(isUnexplainedDay("ABSENT", { punched: false, reason: false, correction: false, pendingLeave: false, [flag]: true })).toBe(false);
    }
    for (const s of ["PRESENT", "PENDING", "LEAVE", "HOLIDAY", "WEEKEND"] as const) {
      expect(isUnexplainedDay(s, { punched: false, reason: false, correction: false, pendingLeave: false })).toBe(false);
    }
  });

  it("a shift's own working days replace the workspace week", () => {
    const shift = { startMinute: 600, endMinute: 1080, breakMinutes: 60, workingDays: [0, 6] };
    expect(g.unexplainedDays({ ...base, shiftOn: () => shift })).toEqual(["2026-12-05", "2026-12-06"]);
  });
});

describe("computeUnexplained / team list / visibility", () => {
  it("excludes pending and approved corrections, keeps rejected ones unexplained", async () => {
    h.corrections = [
      { userId: "asha", date: "2026-12-09", status: "PENDING" },
      { userId: "asha", date: "2026-12-08", status: "APPROVED" },
      { userId: "asha", date: "2026-12-07", status: "REJECTED" }
    ];
    const m = await inTenant(() => g.computeUnexplained([ASHA], NOW));
    const days = m.get("asha")!;
    expect(days).toContain("2026-12-07");
    expect(days).not.toContain("2026-12-08");
    expect(days).not.toContain("2026-12-09");
  });

  it("an EMPLOYEE gets a 403 from the team list", async () => {
    await expect(inTenant(() => g.getTeamUnexplained({ id: "asha", role: "EMPLOYEE" }, NOW))).rejects.toMatchObject({ statusCode: 403 });
  });

  it("a MANAGER only queries their own direct reports", async () => {
    const out = await inTenant(() => g.getTeamUnexplained({ id: "meera", role: "MANAGER" }, NOW));
    expect(h.userWheres[0]).toMatchObject({ managerId: "meera" });
    expect(out.items.map((i) => i.user.id)).toEqual(["asha"]);
    expect(out.items[0].days[0] > out.items[0].days.at(-1)!).toBe(true); // newest first
  });

  it("the team list follows the period: a 7-day period ending today looks at 6 days back, the default stays 14, 90 reaches 89", async () => {
    const asha = (p?: 7 | 14 | 30 | 90) => inTenant(() => g.getTeamUnexplained({ id: "meera", role: "MANAGER" }, NOW, null, p));
    const dflt = await asha();
    expect(dflt.windowDays).toBe(14);
    expect(dflt.items[0].days).toHaveLength(10); // 14 days before Thu 10 Dec minus 4 weekend days, today excluded
    const week = await asha(7);
    expect(week.windowDays).toBe(7);
    expect(week.items[0].days.at(-1)).toBe("2026-12-04"); // 10 Dec minus 6 days
    expect(week.items[0].days).toHaveLength(4); // Fri 4, Mon 7, Tue 8, Wed 9
    const quarter = await asha(90);
    expect(quarter.items[0].days.at(-1)! >= "2026-09-12").toBe(true); // never further back than 89 days
    expect(quarter.items[0].days.length).toBeGreaterThan(dflt.items[0].days.length);
    expect(h.recordWheres.every((w) => w.userId?.in?.length === 1)).toBe(true); // one query for the team, not one per person
  });

  it("the person's nudge is off when the setting is off, and dismissed days stay hidden", async () => {
    h.settings.unexplainedDayNudgeEnabled = false;
    expect((await inTenant(() => g.getMyGuards("asha", NOW))).unexplained).toEqual([]);
    h.settings.unexplainedDayNudgeEnabled = true;
    h.dismissals = [{ userId: "asha", insightId: g.UNEXPLAINED_HINT_ID, period: "2026-12-09" }];
    const mine = await inTenant(() => g.getMyGuards("asha", NOW));
    expect(mine.unexplained[0]).toBe("2026-12-08");
    expect(mine.unexplained).not.toContain("2026-12-09");
  });
});

describe("weekly digest", () => {
  // Monday 14 December 2026, 10:00 IST.
  const MONDAY = new Date("2026-12-14T04:30:00Z");

  it("isoWeekKey groups Monday..Sunday", () => {
    expect(g.isoWeekKey("2026-12-14")).toBe(g.isoWeekKey("2026-12-20"));
    expect(g.isoWeekKey("2026-12-13")).not.toBe(g.isoWeekKey("2026-12-14"));
    expect(g.isoWeekKey("2027-01-01")).toBe("2026-W53");
  });

  it("sends one digest per manager per week, only to people who may open Team", async () => {
    expect((await inTenant(() => g.runUnexplainedDigest(MONDAY))).sent).toBe(1);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({ userId: "meera", category: "attendance.unexplained_digest" });
    // The email copy is offered to dispatchNotification, which gates it (emailUnexplainedDayDigest,
    // OFF by default); see tests/unit/attendance-alert-emails.test.ts and attendance-guard-emails.test.ts.
    expect(h.sent[0].email).toMatchObject({ templateKey: "attendance.unexplained_digest" });
    // Later the same week: the claim holds.
    expect((await inTenant(() => g.runUnexplainedDigest(new Date("2026-12-14T10:30:00Z")))).sent).toBe(0);
  });

  it("does nothing on other weekdays or with the setting off", async () => {
    expect((await inTenant(() => g.runUnexplainedDigest(NOW))).sent).toBe(0);
    h.settings.unexplainedDayDigestEnabled = false;
    expect((await inTenant(() => g.runUnexplainedDigest(MONDAY))).sent).toBe(0);
  });
});

/* ------------------------------ 4. short day ------------------------------ */

describe("short-day hint", () => {
  const at = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00Z`);
  it("fires below 60% of the expected day, only with a punch-out and no leave", () => {
    expect(g.SHORT_DAY_RATIO).toBe(0.6);
    expect(g.shortDayHint({ punchInAt: at("03:30"), punchOutAt: at("07:10") }, 480, false)).toEqual({ workedMinutes: 220, expectedMinutes: 480 });
    expect(g.shortDayHint({ punchInAt: at("03:30"), punchOutAt: at("08:18") }, 480, false)).toBeNull(); // 288 = exactly 60%
    expect(g.shortDayHint({ punchInAt: at("03:30"), punchOutAt: null }, 480, false)).toBeNull();
    expect(g.shortDayHint({ punchInAt: at("03:30"), punchOutAt: at("05:00") }, 480, true)).toBeNull();
    expect(g.shortDayHint({ punchInAt: at("03:30"), punchOutAt: at("05:00") }, 0, false)).toBeNull();
  });

  it("getMyGuards lists short days and honours a dismissal", async () => {
    h.records = [
      { userId: "asha", date: "2026-12-09", punchInAt: at("03:30"), punchOutAt: at("07:10") },
      { userId: "asha", date: "2026-12-08", punchInAt: at("03:30"), punchOutAt: at("07:10") }
    ];
    h.dismissals = [{ userId: "asha", insightId: g.SHORT_DAY_HINT_ID, period: "2026-12-08" }];
    const mine = await inTenant(() => g.getMyGuards("asha", NOW));
    expect(mine.shortDays.map((s) => s.date)).toEqual(["2026-12-09"]);
  });
});
