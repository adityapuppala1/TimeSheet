/**
 * The email side of the unexplained-day guards (services/attendance-leave-guards.service.ts):
 *
 *   - the weekly digest is ONE message per manager listing only that manager's own direct reports,
 *     with their day counts, never one message per person and never anybody else's team;
 *   - the next-day nudge goes to the person only, once per missed day (claim first), at 09:00 on a
 *     working day in their own timezone, only while its email copy is switched on, and never for a
 *     day they already hid.
 *
 * The gates inside dispatchNotification (category toggle, role matrix, no audit BCC, failed sends)
 * are pinned by attendance-alert-emails.test.ts; here dispatchNotification is captured.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

type Row = { userId: string; date: string };
type P = { id: string; name: string; avatarUrl: null; timezone: string | null; holidayCalendarId: null; managerId: string | null };
const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  mail: {} as Record<string, unknown>,
  people: [] as P[],
  managers: [] as Array<{ id: string; name: string; timezone: string | null; role: { name: string } }>,
  records: [] as Row[],
  reasons: [] as Row[],
  claims: new Set<string>(),
  dismissals: [] as Array<{ userId: string; insightId: string; period: string }>,
  sent: [] as any[],
  failDispatch: false,
  roster: new Map<string, boolean>()
}));

const inRange = (d: string, w: any) => (!w?.gte || d >= w.gte.toISOString().slice(0, 10)) && (!w?.lte || d <= w.lte.toISOString().slice(0, 10));
const ids = (w: any): string[] | null => (typeof w === "string" ? [w] : (w?.in ?? null));
const rosterShift = (d: string, works: boolean) => ({ startMinute: 540, endMinute: 1020, breakMinutes: 0, workingDays: works ? [new Date(`${d}T12:00:00Z`).getUTCDay()] : [] });
const day = (d: string) => new Date(`${d}T00:00:00Z`);

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    user: {
      findMany: vi.fn(async ({ where }: any) => {
        if (where?.id?.in) return h.managers.filter((m) => where.id.in.includes(m.id));
        if (where?.managerId?.not === null) return h.people.filter((p) => p.managerId !== null);
        return h.people;
      })
    },
    attendanceRecord: {
      findMany: vi.fn(async ({ where }: any) =>
        h.records.filter((r) => ids(where.userId)!.includes(r.userId) && inRange(r.date, where.workDate)).map((r) => ({ userId: r.userId, workDate: day(r.date) }))
      )
    },
    missedDayReason: {
      findMany: vi.fn(async ({ where }: any) =>
        h.reasons.filter((r) => ids(where.userId)!.includes(r.userId) && inRange(r.date, where.workDate)).map((r) => ({ userId: r.userId, workDate: day(r.date) }))
      )
    },
    attendanceRegularizationRequest: { findMany: vi.fn(async () => []) },
    leaveRequest: { findMany: vi.fn(async () => []) },
    attendanceInsightDismissal: {
      findMany: vi.fn(async ({ where }: any) => {
        const users = ids(where.userId)!;
        const all = [...h.dismissals, ...[...h.claims].map((k) => ({ userId: k.split("|")[0], insightId: k.split("|")[1], period: k.split("|")[2] }))];
        return all.filter((d) => users.includes(d.userId) && where.insightId.in.includes(d.insightId));
      }),
      createMany: vi.fn(async ({ data }: any) => {
        const k = `${data[0].userId}|${data[0].insightId}|${data[0].period}`;
        if (h.claims.has(k)) return { count: 0 };
        h.claims.add(k);
        return { count: 1 };
      })
    }
  }
}));
vi.mock("../../src/services/workspace-directory.service.js", () => ({ tenantBaseUrl: () => "https://acme.timesphere.test" }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({ getAttendanceSettings: vi.fn(async () => h.settings) }));
vi.mock("../../src/services/attendance-punch.service.js", () => ({ isAttendanceOn: vi.fn(async () => true) }));
vi.mock("../../src/services/planning.service.js", () => ({ getPlanningSettings: vi.fn(async () => ({ workingDays: [1, 2, 3, 4, 5] })) }));
vi.mock("../../src/services/attendance-shift.service.js", () => ({
  shiftsForUsersInRange: vi.fn(async () => new Map([...h.roster].map(([key, works]) => [key.split("|")[0], (d: string) => (d === key.split("|")[1] ? rosterShift(d, works) : null)]))),
  rosterWorksInRange: vi.fn(async () => (id: string, d: string) => h.roster.get(`${id}|${d}`) ?? null)
}));
vi.mock("../../src/services/leave-query.service.js", () => ({ loadApprovedLeave: vi.fn(async () => () => null) }));
vi.mock("../../src/services/attendance-team.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-team.service.js")>();
  return { ...real, loadHolidays: vi.fn(async () => () => null) };
});
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: vi.fn(async (n: any) => {
    if (h.failDispatch) throw new Error("dispatch failed");
    h.sent.push(n);
  }),
  getGlobalNotificationSettings: vi.fn(async () => h.mail)
}));

const g = await import("../../src/services/attendance-leave-guards.service.js");
const inTenant = <T>(fn: () => Promise<T>) => runInTenant({} as PrismaClient, fn);

const person = (id: string, name: string, managerId: string | null, timezone = "Asia/Kolkata"): P => ({ id, name, avatarUrl: null, timezone, holidayCalendarId: null, managerId });
/** Every working day in the last two weeks before 14 Dec 2026 punched, except `gaps`. */
function punchedExcept(userId: string, gaps: string[]): Row[] {
  const out: Row[] = [];
  for (let d = "2026-11-25"; d < "2026-12-15"; d = g.addDays(d, 1)) if (!gaps.includes(d)) out.push({ userId, date: d });
  return out;
}

beforeEach(() => {
  h.settings = { attendanceEnabled: true, unexplainedDayNudgeEnabled: true, unexplainedDayNudgeNotifyEnabled: true, unexplainedDayDigestEnabled: true };
  h.mail = { emailUnexplainedDayNudge: true, emailUnexplainedDayDigest: true };
  h.people = [];
  h.managers = [];
  h.records = [];
  h.reasons = [];
  h.claims.clear();
  h.dismissals = [];
  h.sent = [];
  h.failDispatch = false;
  h.roster.clear();
});

/* ================================ weekly digest ================================ */

describe("weekly digest email", () => {
  // Monday 14 December 2026, 10:00 IST.
  const MONDAY = new Date("2026-12-14T04:30:00Z");

  beforeEach(() => {
    h.people = [person("asha", "Asha", "meera"), person("ravi", "Ravi", "meera"), person("zoe", "Zoe", "omar"), person("kai", "Kai", "meera")];
    h.managers = [
      { id: "meera", name: "Meera Rao", timezone: "Asia/Kolkata", role: { name: "MANAGER" } },
      { id: "omar", name: "Omar Ali", timezone: "Asia/Kolkata", role: { name: "MANAGER" } }
    ];
    h.records = [
      ...punchedExcept("asha", ["2026-12-09", "2026-12-10", "2026-12-11"]),
      ...punchedExcept("ravi", ["2026-12-11"]),
      ...punchedExcept("zoe", ["2026-12-08"]),
      ...punchedExcept("kai", [])
    ];
  });

  it("sends ONE message per manager listing only that manager's people, with day counts", async () => {
    expect((await inTenant(() => g.runUnexplainedDigest(MONDAY))).sent).toBe(2);
    expect(h.sent.map((s) => s.userId).sort()).toEqual(["meera", "omar"]);

    const meera = h.sent.find((s) => s.userId === "meera");
    expect(meera.email.templateKey).toBe("attendance.unexplained_digest");
    expect(meera.email.vars).toMatchObject({ name: "Meera Rao", totalDays: 4, peopleCount: 2, windowDays: 14 });
    const html: string = meera.email.fallback.html;
    expect(html).toContain("Asha");
    expect(html).toContain("Ravi");
    expect(html).not.toContain("Zoe"); // Omar's report
    expect(html).not.toContain("Kai"); // nothing unexplained
    // Most days first, then counts only: no dates, no reasons.
    expect(html.indexOf("Asha")).toBeLessThan(html.indexOf("Ravi"));
    expect(meera.email.vars.rowsHtml).not.toMatch(/2026-\d\d-\d\d/);
    expect(html).toContain("https://acme.timesphere.test/app/attendance/team?view=insights");
    expect(meera.email.fallback.subject).toBe("4 unexplained days in your team");
    expect(meera.email.text).toContain("- Asha: 3 days");
    expect(meera.email.text).toContain("- Ravi: 1 day");
    expect(meera.email.text).not.toContain("Zoe");
    expect(meera.email.text).toContain("{{appUrl}}/app/attendance/team?view=insights");

    const omar = h.sent.find((s) => s.userId === "omar");
    expect(omar.email.fallback.html).toContain("Zoe");
    expect(omar.email.fallback.html).not.toContain("Asha");
  });

  it("never sends twice in a week, however many ticks or workers run", async () => {
    await Promise.all([inTenant(() => g.runUnexplainedDigest(MONDAY)), inTenant(() => g.runUnexplainedDigest(MONDAY))]);
    await inTenant(() => g.runUnexplainedDigest(new Date("2026-12-14T10:30:00Z")));
    expect(h.sent.filter((s) => s.userId === "meera")).toHaveLength(1);
  });

  it("a manager whose role may not open Team gets nothing", async () => {
    h.managers[1].role.name = "EMPLOYEE";
    await inTenant(() => g.runUnexplainedDigest(MONDAY));
    expect(h.sent.map((s) => s.userId)).toEqual(["meera"]);
  });

  it("the digest's attendance switch off sends nothing at all", async () => {
    h.settings.unexplainedDayDigestEnabled = false;
    expect((await inTenant(() => g.runUnexplainedDigest(MONDAY))).sent).toBe(0);
    expect(h.sent).toHaveLength(0);
  });

  it("caps a long list and says how many more", () => {
    const rows = Array.from({ length: 53 }, (_, i) => ({ name: `P${i}`, days: 1 }));
    expect(g.unexplainedDigestText("t", rows)).toContain("and 3 more in Team insights");
  });
});

/* ================================ next-day nudge ================================ */

describe("next-day nudge email", () => {
  // Thursday 10 December 2026, 09:10 IST: Asha's previous working day is Wednesday 9 December.
  const THU_0910 = new Date("2026-12-10T03:40:00Z");

  beforeEach(() => {
    h.people = [person("asha", "Asha Rao", "meera"), person("ravi", "Ravi", "meera")];
    h.records = [...punchedExcept("asha", ["2026-12-09"]), ...punchedExcept("ravi", [])];
  });

  it("previousWorkingDay skips the weekend", () => {
    expect(g.previousWorkingDay("2026-12-14", [1, 2, 3, 4, 5])).toBe("2026-12-11");
    expect(g.previousWorkingDay("2026-12-10", [1, 2, 3, 4, 5])).toBe("2026-12-09");
    expect(g.previousWorkingDay("2026-12-10", [])).toBeNull();
  });

  it("follows a published roster: silent on a day off, asks about a rostered Saturday, and never about a rostered day off", async () => {
    h.people = [person("asha", "Asha Rao", "meera")];
    h.roster.set("asha|2026-12-10", false);
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);

    // Wednesday was rostered off: her last day of work was Tuesday, which has a punch.
    h.roster.clear();
    h.roster.set("asha|2026-12-09", false);
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);

    // Monday 14 December asks about the rostered Saturday, not about Friday.
    h.roster.clear();
    h.roster.set("asha|2026-12-12", true);
    h.records = punchedExcept("asha", ["2026-12-12"]);
    expect((await inTenant(() => g.runUnexplainedNudge(new Date("2026-12-14T03:40:00Z")))).sent).toBe(1);
    expect(h.sent[0].email.vars.date).toBe("2026-12-12");
  });

  it("tells the person only, about their own previous working day, with a link to that day", async () => {
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(1);
    expect(h.sent).toHaveLength(1);
    const n = h.sent[0];
    expect(n).toMatchObject({ userId: "asha", category: "attendance.unexplained_day", link: "/app/attendance?day=2026-12-09" });
    expect(n.email.templateKey).toBe("attendance.unexplained_day");
    expect(n.email.vars).toEqual({ name: "Asha Rao", date: "2026-12-09" });
    expect(n.email.fallback.subject).toBe("Nothing recorded for 2026-12-09");
    expect(n.email.fallback.html).toContain("https://acme.timesphere.test/app/attendance?day=2026-12-09");
    expect(n.email.text).toContain("{{appUrl}}/app/attendance?day=2026-12-09");
    // Nobody else's name in an employee's mail.
    expect(n.email.fallback.html).not.toContain("Ravi");
    expect(n.email.fallback.html).not.toContain("Meera");
  });

  it("once per missed day: re-runs, the :30 tick and a second worker send nothing more", async () => {
    await Promise.all([inTenant(() => g.runUnexplainedNudge(THU_0910)), inTenant(() => g.runUnexplainedNudge(THU_0910))]);
    await inTenant(() => g.runUnexplainedNudge(new Date("2026-12-10T04:00:00Z")));
    expect(h.sent).toHaveLength(1);
  });

  it("claims before dispatching, so a dispatch that fails is not retried as a second nudge", async () => {
    h.failDispatch = true;
    await expect(inTenant(() => g.runUnexplainedNudge(THU_0910))).rejects.toThrow();
    expect(h.claims.has(`asha|${g.NUDGE_CLAIM_ID}|2026-12-09`)).toBe(true);
    h.failDispatch = false;
    await inTenant(() => g.runUnexplainedNudge(new Date("2026-12-10T04:00:00Z")));
    expect(h.sent).toHaveLength(0);
  });

  it("its own switch, OFF by default, starts it: the email toggle (now ON by default) alone never does", async () => {
    h.settings.unexplainedDayNudgeNotifyEnabled = false;
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);
    delete h.settings.unexplainedDayNudgeNotifyEnabled; // a column the client does not know yet reads as off
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);
    expect(h.sent).toHaveLength(0);
  });

  it("with its switch on and the email copy off, it still notifies (dispatchNotification drops the email)", async () => {
    h.mail = { emailUnexplainedDayNudge: false };
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(1);
    expect(h.sent[0]).toMatchObject({ userId: "asha", category: "attendance.unexplained_day" });
  });

  it("nothing when the card itself is off, or attendance is off", async () => {
    h.settings.unexplainedDayNudgeEnabled = false;
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);
    h.settings = { attendanceEnabled: false, unexplainedDayNudgeEnabled: true };
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);
  });

  it("only at 09:00 in the person's own timezone, and never on their weekend", async () => {
    expect((await inTenant(() => g.runUnexplainedNudge(new Date("2026-12-10T02:00:00Z")))).sent).toBe(0); // 07:30 IST
    expect((await inTenant(() => g.runUnexplainedNudge(new Date("2026-12-12T03:40:00Z")))).sent).toBe(0); // Saturday
    h.people = [person("asha", "Asha Rao", "meera", "America/New_York")];
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0); // 22:40 the evening before in New York
    expect((await inTenant(() => g.runUnexplainedNudge(new Date("2026-12-10T14:10:00Z")))).sent).toBe(1); // 09:10 New York
  });

  it("skips a day the person explained or hid", async () => {
    h.reasons = [{ userId: "asha", date: "2026-12-09" }];
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);
    h.reasons = [];
    h.dismissals = [{ userId: "asha", insightId: g.UNEXPLAINED_HINT_ID, period: "2026-12-09" }];
    expect((await inTenant(() => g.runUnexplainedNudge(THU_0910))).sent).toBe(0);
  });

  it("on Monday it asks about Friday", async () => {
    h.records = punchedExcept("asha", ["2026-12-11"]);
    h.people = [person("asha", "Asha Rao", "meera")];
    await inTenant(() => g.runUnexplainedNudge(new Date("2026-12-14T03:40:00Z")));
    expect(h.sent.map((s) => s.email.vars.date)).toEqual(["2026-12-11"]);
  });
});
