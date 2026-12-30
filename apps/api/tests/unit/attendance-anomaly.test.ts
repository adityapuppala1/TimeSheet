/**
 * Attendance anomaly alerts (attendance-anomaly.ts + attendance-anomaly.service.ts): each rule fires
 * on its own fixture, the 14-day claim, the silent baseline, who hears (manager and admins, never the
 * person), coordinates never leaving the server, location off, and the feature switched off.
 *
 * No mail is sent: notify.service.js and mail.service.js are mocked. No AI is involved.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

function matches(row: Row, where: unknown): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(([key, cond]) => {
    if (key === "AND") return (cond as unknown[]).every((w) => matches(row, w));
    if (key === "OR") return (cond as unknown[]).some((w) => matches(row, w));
    const value = row[key] ?? null;
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { not?: unknown; in?: unknown[]; lt?: Date; gt?: unknown };
      if ("not" in c) return c.not === null ? value !== null : value !== c.not;
      if ("in" in c) return c.in!.includes(value);
      if ("lt" in c) return value instanceof Date && value < c.lt!;
      if ("gt" in c) return String(value) > String(c.gt);
      if (value && typeof value === "object") return matches(value as Row, cond);
      return true;
    }
    return value === cond;
  });
}

const base = { status: "ACTIVE", deletedAt: null, isAgent: false, accountType: "EMPLOYEE", timezone: "UTC", holidayCalendarId: null, weeklyCapacityHours: null };
let users: Row[] = [];
let alerts: Array<{ userId: string; rule: string; alertedAt: Date }> = [];
let geoRows: Array<{ userId: string; workDate: Date; lat: number; lng: number }> = [];
let settings: Row = {};

const prismaMock = {
  user: {
    findMany: vi.fn(async (a: { where: unknown }) => users.filter((u) => matches(u, a.where)).sort((x, y) => String(x.id).localeCompare(String(y.id)))),
    findFirst: vi.fn(async (a: { where: unknown }) => users.find((u) => matches(u, a.where)) ?? null)
  },
  globalAttendanceSettings: {
    updateMany: vi.fn(async (a: { where: { anomalyBaselineAt: null }; data: { anomalyBaselineAt: Date } }) => {
      if (settings.anomalyBaselineAt) return { count: 0 };
      settings.anomalyBaselineAt = a.data.anomalyBaselineAt;
      return { count: 1 };
    })
  },
  attendanceRecord: {
    findMany: vi.fn(async (a: { where: { userId: { in: string[] } } }) => geoRows.filter((r) => a.where.userId.in.includes(r.userId)))
  },
  attendanceAnomalyAlert: {
    createMany: vi.fn(async ({ data: [data], skipDuplicates }: { data: Array<{ userId: string; rule: string; alertedAt: Date }>; skipDuplicates: boolean }) => {
      expect(skipDuplicates).toBe(true);
      if (alerts.some((x) => x.userId === data.userId && x.rule === data.rule)) return { count: 0 };
      alerts.push({ ...data });
      return { count: 1 };
    }),
    updateMany: vi.fn(async (a: { where: { userId: string; rule: string; alertedAt: { lt: Date } }; data: { alertedAt: Date } }) => {
      const row = alerts.find((x) => x.userId === a.where.userId && x.rule === a.where.rule && x.alertedAt < a.where.alertedAt.lt);
      if (!row) return { count: 0 };
      row.alertedAt = a.data.alertedAt;
      return { count: 1 };
    })
  }
};

const dispatch = vi.fn(async (_a: Row) => undefined);
let attendanceOn = true;

vi.mock("../../src/config/prisma.js", () => ({ prisma: prismaMock }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: (a: Row) => dispatch(a) }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({ getAttendanceSettings: async () => settings }));
vi.mock("../../src/services/attendance-punch.service.js", () => ({ isAttendanceOn: async () => attendanceOn }));
vi.mock("../../src/services/attendance-analytics.service.js", () => ({
  loadPersonFacts: async (people: Array<{ id: string }>) => ({ planning: {}, people: people.map((p) => ({ userId: p.id, days: daysFor(p.id) })) })
}));

const rules = await import("../../src/services/attendance-anomaly.js");
const svc = await import("../../src/services/attendance-anomaly.service.js");
const { addDaysKey } = await import("../../src/services/attendance-ai-summary.js");

// Friday 11 December 2026, midday UTC.
const NOW = new Date("2026-12-11T12:00:00Z");
const TODAY = "2026-12-11";
const HOME = { lat: 12.9716, lng: 77.5946 };
/** 7.2 km due north of HOME (1 degree of latitude is about 111.2 km). */
const AWAY = { lat: HOME.lat + 7.2 / 111.195, lng: HOME.lng };

const isWeekday = (d: string) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());
function range(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysKey(d, 1)) if (isWeekday(d)) out.push(d);
  return out;
}
const BASELINE = range(addDaysKey(TODAY, -35), addDaysKey(TODAY, -8));
const RECENT = range(addDaysKey(TODAY, -7), addDaysKey(TODAY, -1));

type Day = { date: string; punchMinute: number | null; unexplained?: boolean; source: string | null };

/** Priya: punch-in 100 min later this week, and a kiosk punch today. Ravi: 3 unexplained days after none. Sam: steady. */
function daysFor(userId: string): Day[] {
  const days: Day[] = [];
  for (const d of BASELINE) days.push({ date: d, punchMinute: 540, source: "WEB" });
  for (const d of RECENT) {
    if (userId === "u-priya") days.push({ date: d, punchMinute: 640, source: "WEB" });
    else if (userId === "u-ravi" && d >= "2026-12-08") days.push({ date: d, punchMinute: null, unexplained: true, source: null });
    else days.push({ date: d, punchMinute: 545, source: "WEB" });
  }
  days.push({ date: TODAY, punchMinute: userId === "u-priya" ? 650 : 540, source: userId === "u-priya" ? "KIOSK" : "WEB" });
  return days;
}

function geoFor(userId: string, todayPoint: { lat: number; lng: number }) {
  const out = range(addDaysKey(TODAY, -30), addDaysKey(TODAY, -1)).map((d, i) => ({ userId, workDate: new Date(`${d}T00:00:00Z`), lat: HOME.lat + (i % 3) * 0.0005, lng: HOME.lng }));
  out.push({ userId, workDate: new Date(`${TODAY}T00:00:00Z`), ...todayPoint });
  return out;
}

const PRIYA_COORDS = [String(HOME.lat), String(AWAY.lat).slice(0, 7), String(HOME.lng), "12.97", "77.59", "13.03"];

beforeEach(() => {
  attendanceOn = true;
  alerts = [];
  settings = { attendanceAnomalyAlertsEnabled: true, locationMode: "OPTIONAL", anomalyLocationKm: 5, anomalyPunchShiftMinutes: 60, anomalyBaselineAt: new Date("2026-11-01T00:00:00Z") };
  geoRows = [...geoFor("u-priya", AWAY), ...geoFor("u-sam", HOME)];
  users = [
    { ...base, id: "u-adm", name: "Ada Admin", managerId: null, role: { name: "ADMIN" } },
    { ...base, id: "u-mgr", name: "Mo Manager", managerId: null, role: { name: "MANAGER" } },
    { ...base, id: "u-priya", name: "Priya", managerId: "u-mgr", role: { name: "EMPLOYEE" } },
    { ...base, id: "u-ravi", name: "Ravi", managerId: "u-mgr", role: { name: "EMPLOYEE" } },
    { ...base, id: "u-sam", name: "Sam", managerId: "u-mgr", role: { name: "EMPLOYEE" } },
    { ...base, id: "u-peer", name: "Pat Peer", managerId: "u-other", role: { name: "EMPLOYEE" } }
  ];
  vi.clearAllMocks();
});

const cfg = { locationOn: true, locationKm: 5, punchShiftMinutes: 60 };

describe("the rules, each on its own", () => {
  it("LOCATION: a punch far from the median of the person's own last 30 days", () => {
    const geo = geoFor("u-priya", AWAY).map((r) => ({ date: r.workDate.toISOString().slice(0, 10), lat: r.lat, lng: r.lng }));
    const hit = rules.locationAnomaly(geo, TODAY, 5);
    expect(hit?.km).toBeGreaterThan(6.9);
    expect(hit?.km).toBeLessThan(7.5);
    expect(rules.locationAnomaly(geo, TODAY, 10)).toBeNull();
    // Too few points to know what "usual" is: never fires.
    expect(rules.locationAnomaly(geo.slice(-3), TODAY, 5)).toBeNull();
    expect(rules.haversineKm(HOME, HOME)).toBe(0);
  });

  it("PUNCH_TIME: the week's average moved more than the threshold against 4 weeks", () => {
    const hit = rules.punchTimeAnomaly(daysFor("u-priya"), TODAY, 60);
    expect(hit).toEqual({ recentMinute: 640, baselineMinute: 540, deltaMin: 100 });
    expect(rules.punchTimeAnomaly(daysFor("u-priya"), TODAY, 120)).toBeNull();
    expect(rules.punchTimeAnomaly(daysFor("u-sam"), TODAY, 60)).toBeNull();
  });

  it("UNEXPLAINED: 3+ in the last week after none in the 4 weeks before", () => {
    expect(rules.unexplainedAnomaly(daysFor("u-ravi"), TODAY)).toEqual({ recent: 3 });
    const before = daysFor("u-ravi").map((d) => (d.date === BASELINE[0] ? { ...d, unexplained: true } : d));
    expect(rules.unexplainedAnomaly(before, TODAY)).toBeNull();
  });

  it("SOURCE: a new way of punching in; a correction is not a source", () => {
    expect(rules.sourceAnomaly(daysFor("u-priya"), TODAY)).toEqual({ date: TODAY, source: "KIOSK" });
    const corrected = daysFor("u-sam").map((d) => (d.date === TODAY ? { ...d, source: "REGULARIZATION" } : d));
    expect(rules.sourceAnomaly(corrected, TODAY)).toBeNull();
  });

  it("the detail is factual and carries a distance, never a coordinate", () => {
    const text = rules.anomalyDetail({ rule: "LOCATION", date: "2026-12-11", km: 7.2 }, "Priya");
    expect(text).toBe("Punch-in 7.2 km from Priya's usual location on 11 Dec.");
    expect(rules.anomalyDetail({ rule: "PUNCH_TIME", recentMinute: 640, baselineMinute: 540, deltaMin: 100 }, "Priya")).toContain("100 min later than the usual 09:00");
  });

  it("location rules stay off while location capture is off", () => {
    const geo = geoFor("u-priya", AWAY).map((r) => ({ date: r.workDate.toISOString().slice(0, 10), lat: r.lat, lng: r.lng }));
    const found = rules.findAnomalies({ days: daysFor("u-priya"), geo, today: TODAY }, { ...cfg, locationOn: false });
    expect(found.map((f) => f.rule)).not.toContain("LOCATION");
  });
});

describe("the sweep", () => {
  it("fires each rule and tells the manager and the admins, never the person or a peer", async () => {
    const r = await svc.runAnomalySweep(NOW);
    expect(r.baseline).toBe(false);
    expect(alerts.map((a) => `${a.userId}:${a.rule}`).sort()).toEqual(["u-priya:LOCATION", "u-priya:PUNCH_TIME", "u-priya:SOURCE", "u-ravi:UNEXPLAINED"]);
    const recipients = new Set(dispatch.mock.calls.map((c) => c[0].userId));
    expect([...recipients].sort()).toEqual(["u-adm", "u-mgr"]);
    expect(recipients.has("u-priya")).toBe(false);
    expect(recipients.has("u-ravi")).toBe(false);
    expect(recipients.has("u-peer")).toBe(false);
    expect(r.notified).toBe(8); // 4 findings x 2 recipients
    const loc = dispatch.mock.calls.map((c) => c[0] as { body: string; category: string; link: string; metadata: Row }).find((c) => c.metadata.rule === "LOCATION")!;
    expect(loc.category).toBe("attendance.anomaly");
    expect(loc.link).toBe("/app/attendance/team");
    expect(loc.body).toMatch(/^Punch-in 7\.\d km from Priya's usual location on 11 Dec\.$/);
    expect(loc.metadata).toEqual({ subjectUserId: "u-priya", rule: "LOCATION" });
  });

  it("an admin who is the subject never hears about themselves", async () => {
    users.find((u) => u.id === "u-ravi")!.role = { name: "ADMIN" };
    await svc.runAnomalySweep(NOW);
    const aboutRavi = dispatch.mock.calls.map((c) => c[0] as { userId: string; metadata: Row }).filter((c) => c.metadata.subjectUserId === "u-ravi");
    expect(aboutRavi.map((c) => c.userId).sort()).toEqual(["u-adm", "u-mgr"]);
  });

  it("coordinates never appear in a notification, an email or the result", async () => {
    const r = await svc.runAnomalySweep(NOW);
    const everything = JSON.stringify([r, dispatch.mock.calls]);
    for (const c of PRIYA_COORDS) expect(everything).not.toContain(c);
    expect(everything).not.toMatch(/"lat"|"lng"|latitude|longitude/);
  });

  it("at most once per person per rule per 14 days", async () => {
    await svc.runAnomalySweep(NOW);
    dispatch.mockClear();
    const again = await svc.runAnomalySweep(new Date(NOW.getTime() + 2 * 3_600_000));
    expect(again.notified).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
    // The claim itself: held for 14 days, then taken over.
    expect(await svc.claimAnomaly("u-x", "SOURCE", NOW)).toBe(true);
    expect(await svc.claimAnomaly("u-x", "SOURCE", new Date(NOW.getTime() + 13 * 86_400_000))).toBe(false);
    expect(await svc.claimAnomaly("u-x", "SOURCE", new Date(NOW.getTime() + 15 * 86_400_000))).toBe(true);
  });

  it("the first sweep after switching on is a silent baseline", async () => {
    settings.anomalyBaselineAt = null;
    const first = await svc.runAnomalySweep(NOW);
    expect(first.baseline).toBe(true);
    expect(first.notified).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
    expect(alerts).toHaveLength(4);
    // The next sweep sees the same changes already claimed: still silent.
    const second = await svc.runAnomalySweep(new Date(NOW.getTime() + 2 * 3_600_000));
    expect(second.baseline).toBe(false);
    expect(second.notified).toBe(0);
    // A NEW change after the baseline is announced.
    users.push({ ...base, id: "u-new", name: "Nia", managerId: "u-mgr", role: { name: "EMPLOYEE" } });
    geoRows.push(...geoFor("u-new", AWAY));
    const third = await svc.runAnomalySweep(new Date(NOW.getTime() + 4 * 3_600_000));
    expect(third.notified).toBeGreaterThan(0);
    expect(dispatch.mock.calls.every((c) => (c[0].metadata as Row).subjectUserId === "u-new")).toBe(true);
  });

  it("location capture off: no LOCATION rule and no coordinate is even read", async () => {
    settings.locationMode = "OFF";
    await svc.runAnomalySweep(NOW);
    expect(prismaMock.attendanceRecord.findMany).not.toHaveBeenCalled();
    expect(alerts.map((a) => a.rule)).not.toContain("LOCATION");
  });

  it("feature off (or attendance off): nothing is read, claimed or sent", async () => {
    settings.attendanceAnomalyAlertsEnabled = false;
    expect(await svc.runAnomalySweep(NOW)).toEqual({ notified: 0, claimed: 0, baseline: false });
    settings.attendanceAnomalyAlertsEnabled = true;
    attendanceOn = false;
    expect(await svc.runAnomalySweep(NOW)).toEqual({ notified: 0, claimed: 0, baseline: false });
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
    expect(alerts).toHaveLength(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("the emailed variables are plain text, escaped once by a stored template", async () => {
    users.find((u) => u.id === "u-priya")!.name = "<img src=x>";
    await svc.runAnomalySweep(NOW);
    const call = dispatch.mock.calls.map((c) => c[0] as { email: { vars: Record<string, string> } })[0];
    expect(call.email.vars.personName).toBe("<img src=x>");
    const { applyVars } = await import("../../src/services/template-store.service.js");
    expect(applyVars("{{personName}}", call.email.vars)).toBe("&lt;img src=x&gt;");
    expect(applyVars("{{detail}}", call.email.vars)).not.toContain("<img");
  });
});
