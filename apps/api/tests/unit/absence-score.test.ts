/**
 * 7.x absence insights: the Bradford factor and the absence pattern (absence-score.ts, pure, and
 * absence-score.service.ts against the in-memory tenant of the leave tests, tests/helpers/leave-world.ts).
 *
 * Covered: the day rules in order, spells across weekends / holidays / shift off-days / other leave,
 * S x S x D with half days, bands (at a threshold is in it), the pattern's share and minimum, the
 * 52-week window edges in the person's own timezone, flagged vs unflagged leave types, unapproved
 * absence (from the first punch, explained days excluded), the visibility matrix (admin, manager,
 * team lead, employee self on/off, peers), the pooled summary's smallest group, "off = nothing", and
 * the alert sweep (silent baseline, once per band, upward only, gates, never the person, no BCC).
 *
 * The SMTP layer (mail.service.ts#sendMail) is mocked: nothing here can send real mail.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

type Row = Record<string, any>;

let world: LeaveWorld = emptyWorld();
let client: Record<string, any> = fakePrisma(world);
let mailSettings: Record<string, unknown> = {};
let shiftRows: Row[] = [];
let alerts: Row[] = [];

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async () => true,
  getPlanningEntitlements: async () => ({ attendanceEnabled: true, leaveManagementEnabled: true })
}));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/audit.service.js", () => ({ audit: async () => undefined }));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({ tenantBaseUrl: () => "https://acme.timesphere.test" }));

const { sendMail } = await import("../../src/services/mail.service.js");
const pure = await import("../../src/services/absence-score.js");
const svc = await import("../../src/services/absence-score.service.js");

// Thursday 2026-12-10, 12:00 UTC. The UTC window is 2025-12-12 .. 2026-12-10.
const NOW = new Date("2026-12-10T12:00:00Z");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const mailCalls = () => vi.mocked(sendMail).mock.calls.map((c) => c[0] as any);
const ADMIN = { id: "admin", role: "ADMIN" };
const SUPER = { id: "super", role: "SUPER_ADMIN" };
const MGR = { id: "mgr", role: "MANAGER" };
const LEAD = { id: "lead", role: "TEAM_LEAD" };
const EMP = { id: "emp", role: "EMPLOYEE" };

const day = (k: string) => new Date(`${k}T00:00:00Z`);
function addDays(k: string, n: number): string {
  const d = day(k);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function clientFor(w: LeaveWorld): Record<string, any> {
  const c = fakePrisma(w) as Record<string, any>;
  c.notification = { create: async ({ data }: { data: Row }) => w.notifications.push({ ...data, createdAt: new Date() }) };
  c.globalNotificationSettings = {
    upsert: async () => ({ id: "global", emailRoleMutes: null, bccSuperAdminOnAllEmails: true, ...mailSettings }),
    findUnique: async () => ({ id: "global", ...mailSettings })
  };
  c.emailTemplate = { findUnique: async () => null };
  c.attendanceShiftAssignment = { findMany: async () => shiftRows };
  c.globalAttendanceSettings.updateMany = async ({ where, data }: { where: Row; data: Row }) => {
    if (where.bradfordBaselineAt === null && w.settings.bradfordBaselineAt) return { count: 0 };
    Object.assign(w.settings, data);
    return { count: 1 };
  };
  // First punch ever per person (the fake's groupBy has no _min).
  const records = c.attendanceRecord;
  records.groupBy = async ({ where }: { where: Row }) => {
    const ids: string[] = where.userId.in;
    return ids
      .map((userId) => {
        const mine = (w.attendanceRecord ?? []).filter((r) => r.userId === userId && !r.voidedAt).map((r) => r.workDate.getTime());
        return { userId, _min: { workDate: mine.length ? new Date(Math.min(...mine)) : null } };
      })
      .filter((g) => g._min.workDate);
  };
  c.absenceScoreAlert = {
    createMany: async ({ data: [data], skipDuplicates }: { data: Row[]; skipDuplicates: boolean }) => {
      expect(skipDuplicates).toBe(true);
      if (alerts.some((a) => a.userId === data.userId && a.band === data.band)) return { count: 0 };
      alerts.push({ ...data });
      return { count: 1 };
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const hit = alerts.filter((a) => a.userId === where.userId && a.band === where.band && a.alertedAt.getTime() < where.alertedAt.lt.getTime());
      for (const a of hit) Object.assign(a, data);
      return { count: hit.length };
    }
  };
  return c;
}

const person = (w: LeaveWorld, id: string, extra: Row = {}) => addUser(w, { id, name: `${id} Person`, department: "Engineering", userRoles: [], ...extra });

function reset(settings: Row = {}) {
  world = emptyWorld();
  world.attendanceRecord = [];
  Object.assign(world.settings, {
    attendanceEnabled: true,
    leaveEnabled: true,
    expectedStartMinute: 600,
    minGroupSize: 3,
    bradfordEnabled: true,
    bradfordCountUnapproved: false,
    bradfordVisibleToEmployee: false,
    bradfordReviewThreshold: 50,
    bradfordConcernThreshold: 125,
    bradfordSeriousThreshold: 400,
    bradfordReviewLabel: "Review",
    bradfordConcernLabel: "Concern",
    bradfordSeriousLabel: "Serious",
    bradfordBaselineAt: new Date("2026-01-01T00:00:00Z"),
    absencePatternEnabled: false,
    absencePatternWindowDays: 90,
    absencePatternSharePercent: 60,
    absencePatternMinDays: 3,
    ...settings
  });
  client = clientFor(world);
  shiftRows = [];
  alerts = [];
  mailSettings = { emailAbsenceScoreAlert: false };
  vi.mocked(sendMail).mockReset().mockResolvedValue({ ok: true, status: "SENT" } as never);
  person(world, "super", { role: "SUPER_ADMIN" });
  person(world, "admin", { role: "ADMIN" });
  person(world, "mgr", { role: "MANAGER" });
  person(world, "lead", { role: "TEAM_LEAD" });
  person(world, "emp", { managerId: "mgr" });
  person(world, "emp2", { managerId: "mgr" });
  person(world, "peer", { managerId: "lead" });
  addType(world, { code: "SICK", name: "Sick leave", countsTowardAbsenceScore: true });
  addType(world, { code: "CL", name: "Casual leave", countsTowardAbsenceScore: false });
  world.holidayCalendar.push({ id: "cal", name: "Default", isDefault: true, scopeEmploymentTypes: [], scopeSiteIds: [] });
}

let leaveSeq = 0;
function leave(userId: string, code: string, start: string, end = start, extra: Row = {}) {
  world.leaveRequest.push({
    id: `lr-${++leaveSeq}`,
    userId,
    leaveTypeId: `type-${code}`,
    status: "APPROVED",
    startDate: day(start),
    endDate: day(end),
    startHalf: "FULL",
    endHalf: "FULL",
    ...extra
  });
}
const holiday = (date: string, name = "Holiday") => world.holiday.push({ id: `h-${date}`, calendarId: "cal", date: day(date), name, isOptional: false });

/** Sep 7-9 (Sick, CL, Sick), Oct 12 half, Nov 10-12 around a holiday, Nov 27-30 over a weekend: S=4, D=6.5, score 104. */
function seedSpells(userId = "emp") {
  leave(userId, "SICK", "2026-09-07");
  leave(userId, "CL", "2026-09-08");
  leave(userId, "SICK", "2026-09-09");
  leave(userId, "SICK", "2026-10-12", "2026-10-12", { startHalf: "FIRST_HALF", endHalf: "FIRST_HALF" });
  leave(userId, "CL", "2026-10-05");
  holiday("2026-11-11");
  leave(userId, "SICK", "2026-11-10");
  leave(userId, "SICK", "2026-11-12");
  leave(userId, "SICK", "2026-11-27");
  leave(userId, "SICK", "2026-11-30");
}

beforeEach(() => reset());

/* ------------------------------------------------------------------ */

describe("the day rules (pure)", () => {
  const base = { date: "2026-12-07", flaggedLeave: 0, otherLeave: 0, countUnapproved: true, explained: false };
  it("weekly offs and holidays are neutral even with flagged leave on them", () => {
    expect(pure.classifyAbsenceDay({ ...base, status: "WEEKEND", flaggedLeave: 1 })).toMatchObject({ kind: "NEUTRAL", off: "WEEKLY_OFF" });
    expect(pure.classifyAbsenceDay({ ...base, status: "HOLIDAY", flaggedLeave: 1 })).toMatchObject({ kind: "NEUTRAL", off: "HOLIDAY" });
  });
  it("flagged leave counts (half = 0.5); other leave is neutral planned leave", () => {
    expect(pure.classifyAbsenceDay({ ...base, status: "LEAVE", flaggedLeave: 0.5, flaggedLeaveType: "Sick" })).toMatchObject({ kind: "COUNTED", amount: 0.5, source: "LEAVE", leaveType: "Sick" });
    expect(pure.classifyAbsenceDay({ ...base, status: "LEAVE", otherLeave: 1 })).toMatchObject({ kind: "NEUTRAL", off: "PLANNED_LEAVE" });
  });
  it("an absent day counts only when unapproved absence counts and nothing explains it", () => {
    expect(pure.classifyAbsenceDay({ ...base, status: "ABSENT" })).toMatchObject({ kind: "COUNTED", amount: 1, source: "UNAPPROVED" });
    expect(pure.classifyAbsenceDay({ ...base, status: "ABSENT", explained: true }).kind).toBe("BREAK");
    expect(pure.classifyAbsenceDay({ ...base, status: "ABSENT", countUnapproved: false }).kind).toBe("BREAK");
    expect(pure.classifyAbsenceDay({ ...base, status: "ABSENT", otherLeave: 0.5 })).toMatchObject({ kind: "COUNTED", amount: 0.5 });
  });
  it("a worked day breaks; a day not over yet is neutral", () => {
    expect(pure.classifyAbsenceDay({ ...base, status: "PRESENT" }).kind).toBe("BREAK");
    expect(pure.classifyAbsenceDay({ ...base, status: "PENDING" }).kind).toBe("NEUTRAL");
  });
});

describe("spells, score and bands (pure)", () => {
  const c = (date: string, amount = 1) => ({ date, kind: "COUNTED" as const, amount });
  const n = (date: string, off?: "WEEKLY_OFF" | "HOLIDAY" | "PLANNED_LEAVE") => ({ date, kind: "NEUTRAL" as const, amount: 0, off });
  const b = (date: string) => ({ date, kind: "BREAK" as const, amount: 0 });

  it("weekends, holidays, shift off-days and other leave between counted days do not split a spell", () => {
    const spells = pure.spellsOf([c("2026-11-27"), n("2026-11-28", "WEEKLY_OFF"), n("2026-11-29", "WEEKLY_OFF"), n("2026-11-30", "HOLIDAY"), n("2026-12-01", "PLANNED_LEAVE"), c("2026-12-02")]);
    expect(spells).toEqual([{ start: "2026-11-27", end: "2026-12-02", days: 2, dates: ["2026-11-27", "2026-12-02"] }]);
  });
  it("a worked day splits; input order does not matter", () => {
    expect(pure.spellsOf([c("2026-12-03"), b("2026-12-02"), c("2026-12-01")]).map((s) => s.start)).toEqual(["2026-12-01", "2026-12-03"]);
  });
  it("S x S x D, with half days", () => {
    const spells = pure.spellsOf([c("2026-12-01"), b("2026-12-02"), c("2026-12-03", 0.5), b("2026-12-04"), c("2026-12-07")]);
    expect(pure.bradfordOf(spells)).toEqual({ spells: 3, days: 2.5, score: 23 });
    expect(pure.bradfordOf([])).toEqual({ spells: 0, days: 0, score: 0 });
  });
  it("at a threshold is in its band; below the first is none", () => {
    expect(pure.bandOf(49, pure.DEFAULT_BANDS).level).toBe(0);
    expect(pure.bandOf(50, pure.DEFAULT_BANDS)).toEqual({ level: 1, label: "Review", threshold: 50 });
    expect(pure.bandOf(125, pure.DEFAULT_BANDS).level).toBe(2);
    expect(pure.bandOf(10_000, pure.DEFAULT_BANDS)).toEqual({ level: 3, label: "Serious", threshold: 400 });
    expect(pure.bandsProblem([50, 125, 400])).toBeNull();
    expect(pure.bandsProblem([50, 50, 400])).toMatch(/rise/);
    expect(pure.bandsProblem([0, 125, 400])).toMatch(/whole number/);
  });
  it("only a newly claimed current band is announced", () => {
    expect(svc.bandToAnnounce(2, [1, 2])).toBe(2);
    expect(svc.bandToAnnounce(2, [1])).toBeNull();
    expect(svc.bandToAnnounce(0, [])).toBeNull();
  });
  it("both features off = no config", () => {
    expect(svc.absenceConfigOf({ bradfordEnabled: false, absencePatternEnabled: false } as never)).toBeNull();
    expect(svc.absenceConfigOf(null)).toBeNull();
    expect(svc.absenceConfigOf({ absencePatternEnabled: true } as never)).toMatchObject({ bradford: false, pattern: true, countUnapproved: true });
  });
});

describe("the absence pattern (pure)", () => {
  const monFri = () => [1, 2, 3, 4, 5];
  const c = (date: string) => ({ date, kind: "COUNTED" as const, amount: 1 });
  const off = (date: string, kind: "WEEKLY_OFF" | "HOLIDAY" | "PLANNED_LEAVE") => ({ date, kind: "NEUTRAL" as const, amount: 0, off: kind });

  it("week edges follow the working pattern, cyclically", () => {
    expect(pure.weekEdges([1, 2, 3, 4, 5])).toEqual({ first: new Set([1]), last: new Set([5]) });
    expect(pure.weekEdges([0, 1, 2, 3, 4])).toEqual({ first: new Set([0]), last: new Set([4]) });
    expect(pure.weekEdges([0, 1, 2, 3, 4, 5, 6])).toEqual({ first: new Set(), last: new Set() });
  });
  it("flags at the share AND the minimum; lists the matching dates with reasons", () => {
    // Mon, Fri, Mon match; Wed does not: 3 of 4 = 75%.
    const r = pure.absencePatternOf([c("2026-11-16"), c("2026-11-20"), c("2026-11-30"), c("2026-11-04")], monFri, { sharePercent: 60, minDays: 3 });
    expect(r).toMatchObject({ flagged: true, total: 4, matching: 3, share: 0.75 });
    expect(r.dates).toContainEqual({ date: "2026-11-20", reasons: ["WEEK_END"] });
  });
  it("below the minimum is never flagged, whatever the share", () => {
    expect(pure.absencePatternOf([c("2026-11-16"), c("2026-11-20")], monFri, { sharePercent: 60, minDays: 3 })).toMatchObject({ flagged: false, share: 1, matching: 2 });
  });
  it("below the share is not flagged", () => {
    const days = [c("2026-11-16"), c("2026-11-20"), c("2026-11-23"), c("2026-11-03"), c("2026-11-04"), c("2026-11-11")];
    expect(pure.absencePatternOf(days, monFri, { sharePercent: 60, minDays: 3 })).toMatchObject({ flagged: false, matching: 3, total: 6 });
  });
  it("next to a holiday or planned leave, walking over weekly offs", () => {
    // Wed 11-25 before a Thursday holiday; Tue 12-08 after Mon leave; Thu 12-03 next to nothing.
    const days = [c("2026-11-25"), off("2026-11-26", "HOLIDAY"), off("2026-12-07", "PLANNED_LEAVE"), c("2026-12-08"), c("2026-12-03")];
    const r = pure.absencePatternOf(days, monFri, { sharePercent: 60, minDays: 2 });
    expect(r.dates).toEqual([
      { date: "2026-11-25", reasons: ["NEXT_TO_HOLIDAY"] },
      { date: "2026-12-08", reasons: ["NEXT_TO_LEAVE"] }
    ]);
    expect(r.flagged).toBe(true);
    // A Friday holiday seen from the following Monday, over the weekend.
    expect(pure.neighbourOff("2026-12-07", -1, (k) => ({ "2026-12-06": off(k, "WEEKLY_OFF"), "2026-12-05": off(k, "WEEKLY_OFF"), "2026-12-04": off(k, "HOLIDAY") })[k])).toBe("HOLIDAY");
  });
  it("only days on or after `from` are judged", () => {
    expect(pure.absencePatternOf([c("2026-08-03"), c("2026-11-16")], monFri, { sharePercent: 60, minDays: 1 }, "2026-09-01")).toMatchObject({ total: 1, matching: 1 });
  });
});

/* ------------------------------------------------------------------ */

describe("computing a person's score from the tenant", () => {
  it("counts only flagged leave types; weekends, a holiday and other leave do not split spells", async () => {
    seedSpells();
    const r = await svc.getPersonAbsence(ADMIN, "emp", NOW);
    expect(r.enabled).toBe(true);
    const b = (r as any).person.bradford;
    expect(b).toMatchObject({ spells: 4, days: 6.5, score: 104, band: { level: 1, label: "Review" } });
    expect(b.spellList[0]).toMatchObject({ start: "2026-11-27", end: "2026-11-30", days: 2 });
    expect(b.spellList.at(-1)).toMatchObject({ start: "2026-09-07", end: "2026-09-09", days: 2 });
    expect(b.spellList.at(-1).items.map((i: Row) => i.leaveType)).toEqual(["Sick leave", "Sick leave"]);
  });

  it("an unflagged type never counts", async () => {
    leave("emp", "CL", "2026-11-02", "2026-11-06");
    const r = (await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any;
    expect(r.person.bradford).toMatchObject({ spells: 0, days: 0, score: 0, band: { level: 0 } });
  });

  it("the window is 52 weeks to today, in the person's own timezone", async () => {
    // Kiritimati is UTC+14: at NOW it is already 11 Dec there, so 12 Dec 2025 falls out of its window.
    person(world, "east", { managerId: "mgr", timezone: "Pacific/Kiritimati" });
    for (const u of ["emp", "east"]) {
      leave(u, "SICK", "2025-12-11");
      leave(u, "SICK", "2025-12-12");
    }
    const utc = (await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any;
    const east = (await svc.getPersonAbsence(ADMIN, "east", NOW)) as any;
    expect(utc.person).toMatchObject({ from: "2025-12-12", to: "2026-12-10" });
    expect(utc.person.bradford).toMatchObject({ spells: 1, days: 1 });
    expect(east.person).toMatchObject({ from: "2025-12-13", to: "2026-12-11" });
    expect(east.person.bradford).toMatchObject({ spells: 0, days: 0 });
  });

  it("a shift's off-days do not split a spell, and its working Sunday counts", async () => {
    // Sun-Thu shift: sick Thu 26 Nov and Sun 29 Nov, with Fri/Sat off between them.
    shiftRows = [{ id: "as-1", userId: "emp", managerId: null, effectiveFrom: day("2020-01-01"), effectiveTo: null, shift: { id: "s1", name: "Sun-Thu", startMinute: 540, endMinute: 1080, breakMinutes: 60, graceMinutes: 0, workingDays: [0, 1, 2, 3, 4] } }];
    leave("emp", "SICK", "2026-11-26");
    leave("emp", "SICK", "2026-11-29");
    const withShift = (await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any;
    expect(withShift.person.bradford).toMatchObject({ spells: 1, days: 2, score: 2 });
    // Without the shift, Sunday is a weekend (never counted) and Friday breaks: one 1-day spell.
    shiftRows = [];
    const without = (await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any;
    expect(without.person.bradford).toMatchObject({ spells: 1, days: 1 });
  });

  it("a roster published over booked leave neither adds a day to the spell nor takes one away", async () => {
    const bradford = async () => ((await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any).person.bradford;
    const rostered = (date: string, kind: "SHIFT" | "OFF") => {
      const at = kind === "SHIFT" ? { startMinute: 540, endMinute: 1080 } : { startMinute: null, endMinute: null };
      return { userId: "emp", date: day(date), kind, shiftId: null, shiftName: null, ...at, breakMinutes: 0, graceMinutes: 0, shiftWeekdays: [1, 2, 3, 4, 5] };
    };
    world.settings.rosterEnabled = true;
    // Friday to Monday, counted as two days when it was asked for.
    leave("emp", "SICK", "2026-11-27", "2026-11-30", { countedDays: { days: ["2026-11-27", "2026-11-30"], extra: [], roster: [] } });
    const before = await bradford();
    expect(before).toMatchObject({ spells: 1, days: 2, score: 2 });
    for (const row of [rostered("2026-11-28", "SHIFT"), rostered("2026-11-30", "OFF")]) {
      client.attendanceRosterDay = { findMany: async () => [row] };
      expect(await bradford()).toMatchObject({ spells: 1, days: 2, score: 2 });
    }
  });

  it("unapproved absence counts from the first punch, and never a day that is explained", async () => {
    reset({ bradfordCountUnapproved: true });
    const absent = new Set(["2026-12-07", "2026-12-08", "2026-12-02", "2026-11-25"]);
    for (let d = "2026-06-01"; d <= "2026-12-09"; d = addDays(d, 1)) {
      const wd = day(d).getUTCDay();
      if (wd === 0 || wd === 6 || absent.has(d)) continue;
      world.attendanceRecord!.push({ id: `rec-${d}`, userId: "emp", workDate: day(d), voidedAt: null });
    }
    world.timesheet.push({ id: "ts-1", userId: "emp", workDate: day("2026-12-08"), hours: 8 });
    world.attendanceRegularizationRequest.push({ id: "rr-1", userId: "emp", workDate: day("2026-12-02"), status: "PENDING" });
    leave("emp", "CL", "2026-11-25", "2026-11-25", { status: "PENDING" });
    const r = (await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any;
    // Only Mon 7 Dec: before 1 June there was no punch yet, and the other three days are explained.
    expect(r.person.bradford).toMatchObject({ spells: 1, days: 1, score: 1 });
    expect(r.person.bradford.spellList[0].items).toEqual([{ date: "2026-12-07", amount: 1, source: "UNAPPROVED", leaveType: null }]);

    // The setting off: nothing unapproved counts.
    world.settings.bradfordCountUnapproved = false;
    expect(((await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any).person.bradford.score).toBe(0);
    // Attendance off: unapproved absence cannot be judged at all.
    Object.assign(world.settings, { bradfordCountUnapproved: true, attendanceEnabled: false });
    expect(((await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any).person.bradford.score).toBe(0);
  });

  it("the pattern is computed over its own window when switched on", async () => {
    reset({ absencePatternEnabled: true, bradfordEnabled: false });
    for (const d of ["2026-11-16", "2026-11-20", "2026-11-30", "2026-11-04"]) leave("emp", "SICK", d);
    const r = (await svc.getPersonAbsence(ADMIN, "emp", NOW)) as any;
    expect(r.person.bradford).toBeNull();
    expect(r.person.pattern).toMatchObject({ flagged: true, matching: 3, total: 4, windowDays: 90, from: "2026-09-12" });
  });
});

describe("who sees what", () => {
  beforeEach(() => seedSpells());

  it("admins and super admins see anyone", async () => {
    for (const actor of [ADMIN, SUPER]) {
      expect(((await svc.getPersonAbsence(actor, "peer", NOW)) as any).enabled).toBe(true);
      const team = (await svc.getTeamAbsence(actor, null, NOW)) as any;
      expect(team.people.map((p: Row) => p.userId)).toEqual(expect.arrayContaining(["emp", "emp2", "peer", "mgr"]));
    }
  });

  it("a manager and a team lead see their direct reports only", async () => {
    expect(((await svc.getPersonAbsence(MGR, "emp", NOW)) as any).person.bradford.score).toBe(104);
    await expect(svc.getPersonAbsence(MGR, "peer", NOW)).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.getPersonAbsence(MGR, "admin", NOW)).rejects.toMatchObject({ statusCode: 403 });
    expect(((await svc.getTeamAbsence(MGR, null, NOW)) as any).people.map((p: Row) => p.userId).sort()).toEqual(["emp", "emp2"]);
    expect(((await svc.getTeamAbsence(LEAD, null, NOW)) as any).people.map((p: Row) => p.userId)).toEqual(["peer"]);
    await expect(svc.getPersonAbsence(LEAD, "emp", NOW)).rejects.toMatchObject({ statusCode: 403 });
  });

  it("an employee never sees a peer or a team, and sees their own only when the workspace allows it", async () => {
    await expect(svc.getTeamAbsence(EMP, null, NOW)).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.getPersonAbsence(EMP, "emp2", NOW)).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.getPersonAbsence(EMP, "emp", NOW)).rejects.toMatchObject({ statusCode: 403 });
    expect(await svc.getMyAbsence("emp", NOW)).toEqual({ enabled: false });
    // A manager asking about themselves follows the same self rule.
    await expect(svc.getPersonAbsence(MGR, "mgr", NOW)).rejects.toMatchObject({ statusCode: 403 });

    world.settings.bradfordVisibleToEmployee = true;
    const mine = (await svc.getMyAbsence("emp", NOW)) as any;
    expect(mine).toMatchObject({ enabled: true, person: { userId: "emp", bradford: { score: 104 } } });
    expect(((await svc.getPersonAbsence(EMP, "emp", NOW)) as any).person.userId).toBe("emp");
    await expect(svc.getPersonAbsence(EMP, "emp2", NOW)).rejects.toMatchObject({ statusCode: 403 });
  });

  it("the pooled band counts are hidden below the smallest group size", async () => {
    const mgrTeam = (await svc.getTeamAbsence(MGR, null, NOW)) as any;
    expect(mgrTeam.people).toHaveLength(2);
    expect(mgrTeam.summary).toBeNull();
    const all = (await svc.getTeamAbsence(ADMIN, null, NOW)) as any;
    expect(all.summary).toMatchObject({ byBand: [1, 0, 0] });
    expect(all.caveat).toMatch(/not a decision/);
  });

  it("everything answers 'off' while both features are off", async () => {
    Object.assign(world.settings, { bradfordEnabled: false, absencePatternEnabled: false, bradfordVisibleToEmployee: true });
    expect(await svc.getPersonAbsence(ADMIN, "emp", NOW)).toEqual({ enabled: false });
    expect(await svc.getTeamAbsence(MGR, null, NOW)).toEqual({ enabled: false });
    expect(await svc.getMyAbsence("emp", NOW)).toEqual({ enabled: false });
    expect(await svc.runAbsenceScoreAlerts(NOW)).toEqual({ notified: 0, claimed: 0, baseline: false });
    expect(world.notifications).toHaveLength(0);
  });
});

describe("band alerts", () => {
  beforeEach(() => seedSpells());

  it("the first sweep after switching on records everyone silently", async () => {
    world.settings.bradfordBaselineAt = null;
    const first = await svc.runAbsenceScoreAlerts(NOW);
    expect(first).toMatchObject({ baseline: true, notified: 0, claimed: 1 });
    expect(world.settings.bradfordBaselineAt).toEqual(NOW);
    expect(world.notifications).toHaveLength(0);
    // Nothing new afterwards: the band is already claimed.
    expect(await svc.runAbsenceScoreAlerts(NOW)).toMatchObject({ baseline: false, notified: 0, claimed: 0 });
  });

  it("a newly crossed band tells the manager and the admins once, never the person", async () => {
    const r = await svc.runAbsenceScoreAlerts(NOW);
    const to = world.notifications.map((n) => n.userId).sort();
    expect(to).toEqual(["admin", "mgr", "super"]);
    expect(r.notified).toBe(3);
    expect(world.notifications.every((n) => n.category === "attendance.absence_score")).toBe(true);
    expect(world.notifications[0].title).toBe("emp Person reached the Review absence band");
    expect(JSON.stringify(world.notifications)).not.toMatch(/104/);

    // Once per band.
    world.notifications.length = 0;
    expect((await svc.runAbsenceScoreAlerts(NOW)).notified).toBe(0);

    // Crossing upward into the next band announces that band only.
    leave("emp", "SICK", "2026-08-03");
    leave("emp", "SICK", "2026-07-06");
    const up = await svc.runAbsenceScoreAlerts(NOW);
    expect(up.notified).toBe(3);
    expect(world.notifications.every((n) => /Concern/.test(n.title))).toBe(true);
  });

  it("emails ride their own toggle (off by default), skip the audit BCC and never reach the person", async () => {
    await svc.runAbsenceScoreAlerts(NOW);
    await flush();
    expect(mailCalls()).toHaveLength(0);

    alerts = [];
    world.notifications.length = 0;
    mailSettings = { emailAbsenceScoreAlert: true };
    await svc.runAbsenceScoreAlerts(NOW);
    await flush();
    const sent = mailCalls().filter((m) => m.template === "attendance.absence_score");
    expect(sent.map((m) => m.to).sort()).toEqual(["admin@x.io", "mgr@x.io", "super@x.io"]);
    expect(sent.every((m) => m.skipBcc === true)).toBe(true);
    expect(mailCalls().some((m) => m.to === "emp@x.io")).toBe(false);
  });

  it("a claim older than 52 weeks can be claimed again; a fresh one cannot", async () => {
    const old = new Date(NOW.getTime() - 400 * 86_400_000);
    alerts.push({ userId: "emp", band: 1, score: 60, alertedAt: old });
    expect(await svc.claimBand("emp", 1, 104, NOW)).toBe(true);
    expect(await svc.claimBand("emp", 1, 104, NOW)).toBe(false);
  });

  it("does nothing while attendance is off", async () => {
    world.settings.attendanceEnabled = false;
    expect(await svc.runAbsenceScoreAlerts(NOW)).toEqual({ notified: 0, claimed: 0, baseline: false });
    expect(alerts).toHaveLength(0);
  });
});
