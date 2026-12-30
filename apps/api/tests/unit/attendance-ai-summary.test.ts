/**
 * The weekly team summary (attendance-ai-summary.ts + attendance-ai-summary.service.ts): the fact
 * sheet from fixtures, what reaches the model (pseudonymised, no forbidden field), the template
 * fallback, the link allowlist, once per manager per week, regenerate once a day, team scope, and the
 * notification (manager only, never a BCC).
 *
 * The AI provider is never called: ai.service.js is mocked. No mail is sent: notify.service.js is
 * mocked (and mail.service.js too, for anything that would reach it).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

/** Enough of Prisma's where semantics for the shapes the service builds. */
function matches(row: Row, where: unknown): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as Record<string, unknown>).every(([key, cond]) => {
    if (key === "AND") return (cond as unknown[]).every((w) => matches(row, w));
    if (key === "OR") return (cond as unknown[]).some((w) => matches(row, w));
    const value = row[key] ?? null;
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { not?: unknown; in?: unknown[]; lt?: Date; lte?: Date; gt?: unknown };
      if ("not" in c) return c.not === null ? value !== null : value !== c.not;
      if ("in" in c) return c.in!.includes(value);
      if ("lt" in c) return value instanceof Date && value < c.lt!;
      if ("lte" in c) return value instanceof Date && value <= c.lte!;
      if ("gt" in c) return String(value) > String(c.gt);
      if (value && typeof value === "object") return matches(value as Row, cond);
      return true;
    }
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    return value === cond;
  });
}

const base = { status: "ACTIVE", deletedAt: null, isAgent: false, accountType: "EMPLOYEE", timezone: "UTC", holidayCalendarId: null, weeklyCapacityHours: null };
let users: Row[] = [];
let summaries: Row[] = [];

const prismaMock = {
  user: {
    findMany: vi.fn(async (a: { where: unknown }) => users.filter((u) => matches(u, a.where))),
    findFirst: vi.fn(async (a: { where: unknown }) => users.find((u) => matches(u, a.where)) ?? null),
    findUnique: vi.fn(async (a: { where: { id: string } }) => users.find((u) => u.id === a.where.id) ?? null),
    count: vi.fn(async (a: { where: unknown }) => users.filter((u) => matches(u, a.where)).length)
  },
  attendanceAiSummary: {
    // No `create`: a claim that is refused would be logged as an error on every tick.
    createMany: vi.fn(async ({ data: [data], skipDuplicates }: { data: Row[]; skipDuplicates: boolean }) => {
      expect(skipDuplicates).toBe(true);
      if (summaries.some((s) => s.managerId === data.managerId && (s.weekStart as Date).getTime() === (data.weekStart as Date).getTime())) return { count: 0 };
      summaries.push({ facts: null, text: null, actions: null, source: null, model: null, generatedAt: null, regeneratedAt: null, lockedUntil: null, ...data });
      return { count: 1 };
    }),
    findUnique: vi.fn(async (a: { where: { managerId_weekStart: { managerId: string; weekStart: Date } } }) => {
      const k = a.where.managerId_weekStart;
      return summaries.find((s) => s.managerId === k.managerId && (s.weekStart as Date).getTime() === k.weekStart.getTime()) ?? null;
    }),
    findFirst: vi.fn(async (a: { where: unknown }) => {
      const rows = summaries.filter((s) => matches(s, a.where)).sort((x, y) => (y.weekStart as Date).getTime() - (x.weekStart as Date).getTime());
      return rows[0] ?? null;
    }),
    update: vi.fn(async (a: { where: { id: string }; data: Row }) => Object.assign(summaries.find((s) => s.id === a.where.id)!, a.data)),
    updateMany: vi.fn(async (a: { where: Row; data: Row }) => {
      const rows = summaries.filter((s) => matches(s, a.where));
      for (const r of rows) Object.assign(r, a.data);
      return { count: rows.length };
    })
  },
  leaveRequest: { count: vi.fn(async (a: { where: { userId: { in: string[] } } }) => a.where.userId.in.length) },
  attendanceRegularizationRequest: { count: vi.fn(async () => 0) },
  timesheet: { count: vi.fn(async () => 2) },
  // resolvePrompt's lookup: a database failure must never become an error (it falls back to the default).
  aIPromptTemplate: { findUnique: vi.fn(async () => Promise.reject(new Error("ECONNREFUSED"))) }
};

let summaryOn = true;
let aiEnabled = false;
let planAllows = true;
const dispatch = vi.fn(async (_a: Row) => undefined);
const generate = vi.fn(async (_a: { facts: string; actions: string; userId?: string }) => ({
  text: "- P1 had 2 working days with nothing recorded.\n- Attendance held steady.\nACTION: insights | See unexplained days\nACTION: evil | Click me",
  model: "test-model",
  inputTokens: 120,
  outputTokens: 40,
  costUsd: 0.0001,
  promptVersionId: null
}));
/** userIds loadPersonFacts was asked about, per call. */
const loadedFor: string[][] = [];
/** Makes the next fact load fail (a database error while regenerating). */
let factsFail = false;

vi.mock("../../src/config/prisma.js", () => ({ prisma: prismaMock }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }), getTenantContext: () => undefined }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: (a: Row) => dispatch(a) }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({
  getAttendanceSettings: async () => ({ aiAttendanceSummaryEnabled: summaryOn, latenessEnabled: true, minGroupSize: 3 })
}));
vi.mock("../../src/services/attendance-punch.service.js", () => ({ isAttendanceOn: async () => true }));
vi.mock("../../src/services/leave-coverage.service.js", () => ({ coverageConfigOf: () => null, teamCalendarCoverage: async () => ({ enabled: false, days: [] }) }));
vi.mock("../../src/services/leave-liability.service.js", () => ({ liabilityConfigOf: () => null, computeForecasts: async () => new Map() }));
vi.mock("../../src/services/leave.service.js", () => ({ isLeaveOn: async () => true }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: async () => planAllows }));
vi.mock("../../src/services/ai.service.js", () => ({
  generateAttendanceWeeklySummary: (a: { facts: string; actions: string; userId?: string }) => generate(a),
  getGlobalAISettings: async () => ({ aiEnabled })
}));
vi.mock("../../src/services/attendance-analytics.service.js", () => ({
  loadPersonFacts: async (people: Array<{ id: string; name: string; managerId: string | null }>) => {
    if (factsFail) throw new Error("database went away");
    loadedFor.push(people.map((p) => p.id));
    return { planning: {}, people: people.map((p) => ({ userId: p.id, name: p.name, managerId: p.managerId, days: daysFor(p.id) })) };
  }
}));

const pure = await import("../../src/services/attendance-ai-summary.js");
const svc = await import("../../src/services/attendance-ai-summary.service.js");
const { resolvePrompt } = await import("../../src/services/ai-prompt.service.js");

// Monday 7 December 2026, 09:00 UTC: the summary is due for a manager on UTC.
const NOW = new Date("2026-12-07T09:00:00Z");
const WEEKS = pure.summaryWeeks("2026-12-07");

/** A working day fact. Extra sensitive-looking fields ride along to prove they never reach the prompt. */
function day(date: string, extra: Row = {}): Row {
  return {
    date,
    weekday: new Date(`${date}T12:00:00Z`).getUTCDay(),
    status: "PRESENT",
    isWorkingDay: true,
    closed: true,
    punchMinute: 540,
    late: false,
    source: "WEB",
    face: { result: "MATCH", score: 0.97 },
    siteLabel: "At Secret Bunker",
    hoursLogged: 8,
    hasTimesheet: true,
    reasonCode: "MEDICAL_NOTE",
    ...extra
  };
}

function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = pure.addDaysKey(d, 1)) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d);
  }
  return out;
}

/** Priya: 2 unexplained days and a late punch last week, none the week before; leave on Wed next week. */
function daysFor(userId: string): Row[] {
  const all = weekdays(WEEKS.previous.from, WEEKS.next.to);
  return all.map((d) => {
    if (userId === "u-priya" && (d === "2026-12-01" || d === "2026-12-02")) return day(d, { status: "ABSENT", punchMinute: null, unexplained: true });
    if (userId === "u-priya" && d === "2026-12-03") return day(d, { late: true, punchMinute: 610 });
    if (userId === "u-priya" && d === "2026-12-09") return day(d, { status: "LEAVE", punchMinute: null, closed: false });
    if (d >= WEEKS.next.from) return day(d, { status: "PENDING", punchMinute: null, closed: false });
    return day(d);
  });
}

beforeEach(() => {
  summaryOn = true;
  aiEnabled = false;
  planAllows = true;
  summaries = [];
  loadedFor.length = 0;
  users = [
    { ...base, id: "u-mgr", name: "Mo Manager", email: "mo@acme.test", managerId: null, role: { name: "MANAGER" } },
    { ...base, id: "u-priya", name: "Priya Shah", email: "priya@acme.test", managerId: "u-mgr", role: { name: "EMPLOYEE" }, dateOfBirth: new Date("1990-12-09") },
    { ...base, id: "u-ravi", name: "Ravi Iyer", email: "ravi@acme.test", managerId: "u-mgr", role: { name: "EMPLOYEE" } },
    { ...base, id: "u-sam", name: "Sam Ortiz", email: "sam@acme.test", managerId: "u-mgr", role: { name: "EMPLOYEE" } },
    // Another manager and their report: never in Mo's summary.
    { ...base, id: "u-other", name: "Olga Other", email: "olga@acme.test", managerId: null, role: { name: "MANAGER" } },
    { ...base, id: "u-zed", name: "Zed Outsider", email: "zed@acme.test", managerId: "u-other", role: { name: "EMPLOYEE" } },
    // An admin with no reports: no summary at all.
    { ...base, id: "u-adm", name: "Ada Admin", email: "ada@acme.test", managerId: null, role: { name: "ADMIN" } }
  ];
  vi.clearAllMocks();
});

const mo = { id: "u-mgr", role: "MANAGER" };
const moRow = () => summaries.find((s) => s.managerId === "u-mgr")!;
const moCall = () => generate.mock.calls.find((c) => c[0].userId === "u-mgr")![0];
const moDispatches = () => dispatch.mock.calls.map((c) => c[0]).filter((a) => a.userId === "u-mgr");

describe("the fact sheet", () => {
  it("compares last week with the week before, from the day facts", async () => {
    const sheet = await svc.loadFactSheet({ id: "u-mgr", timezone: "UTC" }, NOW);
    expect(sheet.weeks.last).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(sheet.weeks.previous).toEqual({ from: "2026-11-23", to: "2026-11-29" });
    expect(sheet.teamSize).toBe(3);
    // 15 working days last week, 2 absent; 15 the week before, none absent.
    expect(sheet.team?.attendanceRate).toEqual({ last: Math.round((13 / 15) * 100) / 100, previous: 1 });
    expect(sheet.team?.unexplainedDays).toEqual({ last: 2, previous: 0 });
    expect(sheet.team?.lateDays).toEqual({ last: 1, previous: 0 });
    // 13 punches last week, 1 late.
    expect(sheet.team?.onTimeRate).toEqual({ last: Math.round((12 / 13) * 100) / 100, previous: 1 });
    expect(sheet.team?.leaveDaysNextWeek).toBe(1);
    // Work hours are off: no overtime or short hours at all.
    expect(sheet.team?.overtimeHours).toBeUndefined();
    // Pending approvals: 3 leave (one per report in the mock), 0 corrections, 2 timesheets.
    expect(sheet.pendingApprovals).toEqual({ leave: 3, corrections: 0, timesheets: 2 });
    // Only Priya has something to say; she is P1.
    expect(sheet.people.map((p) => p.label)).toEqual(["P1"]);
    expect(sheet.labels).toEqual({ P1: "u-priya" });
  });

  it("hides team rates below the smallest group size", () => {
    const sheet = pure.buildFactSheet({
      people: [{ userId: "a", days: daysFor("u-priya") as never }],
      weeks: WEEKS,
      minGroupSize: 3,
      lateness: false,
      workHours: false,
      pendingApprovals: { leave: 0, corrections: 0, timesheets: 0 },
      coverageRiskDays: null,
      lapseRiskPeople: null
    });
    expect(sheet.team).toBeNull();
    expect(pure.promptFacts(sheet)).not.toHaveProperty("team");
    expect(JSON.stringify(pure.promptFacts(sheet))).not.toContain("attendanceRate");
  });

  it("team scope: another manager's people are never loaded, counted or labelled", async () => {
    const sheet = await svc.loadFactSheet({ id: "u-mgr", timezone: "UTC" }, NOW);
    expect(loadedFor.flat().sort()).toEqual(["u-priya", "u-ravi", "u-sam"]);
    expect(Object.values(sheet.labels)).not.toContain("u-zed");
    // An ADMIN gets their own direct reports too, never the whole workspace.
    users.push({ ...base, id: "u-amy", name: "Amy Report", managerId: "u-adm", role: { name: "EMPLOYEE" } });
    loadedFor.length = 0;
    await svc.loadFactSheet({ id: "u-adm", timezone: "UTC" }, NOW);
    expect(loadedFor.flat()).toEqual(["u-amy"]);
  });
});

describe("what reaches the model", () => {
  it("is pseudonymised: no name, email or user id, and no forbidden field", async () => {
    aiEnabled = true;
    await svc.runWeeklySummaries(NOW);
    // One call per manager with reports (Mo and Olga), each about their own team.
    expect(generate.mock.calls.map((c) => c[0].userId).sort()).toEqual(["u-mgr", "u-other"]);
    for (const [{ facts }] of generate.mock.calls) {
      for (const u of users) {
        expect(facts).not.toContain(String(u.name));
        expect(facts).not.toContain(String(u.email));
        expect(facts).not.toContain(String(u.id));
      }
      // Never a Bradford score, a pattern flag, a birth date, a coordinate, face data, a site or a reason.
      for (const banned of ["bradford", "pattern", "dateOfBirth", "1990-12-09", '"lat"', '"lng"', "latitude", "longitude", "face", "MATCH", "Secret Bunker", "siteLabel", "MEDICAL_NOTE", "reason", "labels"]) {
        expect(facts.toLowerCase()).not.toContain(banned.toLowerCase());
      }
    }
    expect(moCall().facts).toContain("P1");
  });

  it("the stored text keeps labels; names are put back only when shown", async () => {
    aiEnabled = true;
    await svc.runWeeklySummaries(NOW);
    expect(moRow().text).toContain("P1");
    expect(moRow().text).not.toContain("Priya");
    const view = await svc.getMyWeeklySummary(mo, NOW);
    expect(view.enabled && view.summary?.lines[0]).toBe("Priya Shah had 2 working days with nothing recorded.");
    expect(view.enabled && view.summary?.source).toBe("AI");
  });

  it("resolvePrompt never throws for this capability, even when the prompt lookup fails", async () => {
    const r = await resolvePrompt("attendance_weekly_summary", { facts: '{"teamSize":3}', actions: "- insights: x" });
    expect(r.text).toContain('<facts>\n{"teamSize":3}\n</facts>');
    expect(r.fallbackReason).toBe("lookup_failed");
  });
});

describe("the template fallback", () => {
  it("is used when workspace AI is off", async () => {
    aiEnabled = false;
    await svc.runWeeklySummaries(NOW);
    expect(generate).not.toHaveBeenCalled();
    expect(moRow().source).toBe("TEMPLATE");
    expect(moRow().model).toBeNull();
    expect(String(moRow().text)).toContain("P1 (2)");
    // "How this was made" must not claim anything was sent to an AI.
    const shown = await svc.getMyWeeklySummary(mo, NOW);
    const facts = shown.enabled && shown.summary ? shown.summary.factsUsed.join(" ") : "";
    expect(facts).toContain("Per person:");
    expect(facts).not.toMatch(/sent to the AI/);
    expect(facts).toMatch(/nothing was sent to an AI/);
  });

  it("is used when the plan has no attendance AI", async () => {
    aiEnabled = true;
    planAllows = false;
    await svc.runWeeklySummaries(NOW);
    expect(generate).not.toHaveBeenCalled();
    expect(moRow().source).toBe("TEMPLATE");
  });

  it("is used when the AI is over budget or fails", async () => {
    aiEnabled = true;
    generate.mockRejectedValue(Object.assign(new Error("AI budget exceeded"), { status: 429 }));
    try {
      await svc.runWeeklySummaries(NOW);
    } finally {
      generate.mockReset();
    }
    expect(moRow().source).toBe("TEMPLATE");
    expect(moRow().text).toBeTruthy();
  });

  it("is used when the answer has no usable line", async () => {
    aiEnabled = true;
    await svc.composeSummary(await svc.loadFactSheet({ id: "u-mgr", timezone: "UTC" }, NOW), "u-mgr", true);
    generate.mockResolvedValueOnce({ text: "<script>alert(1)</script>", model: "m", inputTokens: 1, outputTokens: 1, costUsd: 0, promptVersionId: null });
    const c = await svc.composeSummary(await svc.loadFactSheet({ id: "u-mgr", timezone: "UTC" }, NOW), "u-mgr", true);
    expect(c.source).toBe("TEMPLATE");
  });
});

describe("links are an allowlist, checked on the server", () => {
  it("drops an unknown action key from the model", async () => {
    aiEnabled = true;
    await svc.runWeeklySummaries(NOW);
    const actions = moRow().actions as Array<{ key: string; href: string }>;
    expect(actions.map((a) => a.key)).toEqual(["insights"]);
  });

  it("rejects any route that is not on the list", () => {
    // eslint-disable-next-line sonarjs/code-eval -- an address the check must refuse
    for (const bad of ["/app/admin", "https://evil.test/app/attendance/team?view=insights", "/app/attendance/team?view=insights&x=1", "javascript:alert(1)", "//evil.test", "", null, 42]) {
      expect(pure.safeActionHref(bad)).toBeNull();
    }
    expect(pure.safeActionHref("/app/approvals")).toBe("/app/approvals");
    expect(pure.actionFor("../admin")).toBeNull();
    expect(pure.actionFor("__proto__")).toBeNull();
  });

  it("a tampered stored link is never served", async () => {
    await svc.runWeeklySummaries(NOW);
    moRow().actions = [{ key: "insights", label: "Go", href: "https://evil.test" }, { key: "approvals", label: "Fine", href: "/app/attendance/team?view=approvals" }];
    const view = await svc.getMyWeeklySummary(mo, NOW);
    expect(view.enabled && view.summary?.actions).toEqual([{ label: "Fine", href: "/app/attendance/team?view=approvals" }]);
  });

  it("model output is plain text: markup, URLs and unknown labels are stripped", () => {
    const parsed = pure.parseSummaryOutput("- **P1** <b>was</b> late, see https://evil.test and [here](http://x)\n- P9 too", ["P1"]);
    expect(parsed?.bullets).toEqual(["P1 was late, see and here", "a team member too"]);
  });
});

describe("once per manager per week", () => {
  it("a re-run (or a second instance) writes and notifies once", async () => {
    const first = await svc.runWeeklySummaries(NOW);
    const second = await svc.runWeeklySummaries(new Date(NOW.getTime() + 3_600_000));
    expect(first.written).toBe(2); // Mo and Olga
    expect(second.written).toBe(0);
    expect(summaries.filter((s) => s.managerId === "u-mgr")).toHaveLength(1);
    expect(moDispatches()).toHaveLength(1);
  });

  it("is not written before 08:00 local on Monday, nor on another day", async () => {
    expect((await svc.runWeeklySummaries(new Date("2026-12-07T07:30:00Z"))).written).toBe(0);
    expect((await svc.runWeeklySummaries(new Date("2026-12-08T09:00:00Z"))).written).toBe(0);
  });

  it("an abandoned claim (no text, lease over) is taken over", async () => {
    summaries.push({ id: "stale", managerId: "u-mgr", weekStart: new Date("2026-12-07T00:00:00Z"), text: null, lockedUntil: new Date(NOW.getTime() - 1000) });
    expect((await svc.runWeeklySummaries(NOW)).written).toBe(2);
    expect(summaries.filter((s) => s.managerId === "u-mgr")).toHaveLength(1);
    expect(moRow().id).toBe("stale");
    expect(moRow().text).toBeTruthy();
  });

  it("feature off: nothing is written, nothing is sent, nothing is shown", async () => {
    summaryOn = false;
    expect(await svc.runWeeklySummaries(NOW)).toEqual({ written: 0, ai: 0 });
    expect(summaries).toHaveLength(0);
    expect(dispatch).not.toHaveBeenCalled();
    expect(await svc.getMyWeeklySummary(mo, NOW)).toEqual({ enabled: false });
  });

  it("goes to the manager only, with plain-text email variables (escaped once by the template) and no other recipient", async () => {
    users.find((u) => u.id === "u-mgr")!.name = "Mo <b>Manager</b>";
    await svc.runWeeklySummaries(NOW);
    // One notice per manager, each to that manager alone.
    expect(dispatch.mock.calls.map((c) => c[0].userId).sort()).toEqual(["u-mgr", "u-other"]);
    const call = moDispatches()[0] as { userId: string; category: string; link: string; email: { vars: Record<string, string> } };
    expect(call.userId).toBe("u-mgr");
    expect(call.category).toBe("attendance.ai_weekly_summary");
    expect(call.link).toBe("/app/attendance/team?view=insights");
    expect(call.email.vars.name).toBe("Mo <b>Manager</b>");
    const { applyVars } = await import("../../src/services/template-store.service.js");
    expect(applyVars("Hi {{name}}", call.email.vars)).toBe("Hi Mo &lt;b&gt;Manager&lt;/b&gt;");
    expect(call.email.vars.summaryHtml).toContain("Priya Shah");
  });
});

describe("regenerate", () => {
  it("is allowed once per day", async () => {
    await svc.runWeeklySummaries(NOW);
    const first = await svc.regenerateMyWeeklySummary(mo, new Date(NOW.getTime() + 60_000));
    expect(first.enabled && first.canRegenerate).toBe(false);
    await expect(svc.regenerateMyWeeklySummary(mo, new Date(NOW.getTime() + 2 * 3_600_000))).rejects.toMatchObject({ statusCode: 429 });
    const later = await svc.regenerateMyWeeklySummary(mo, new Date(NOW.getTime() + 25 * 3_600_000));
    expect(later.enabled && later.summary).toBeTruthy();
    // Regenerating never sends a notification: only the Monday run does.
    expect(moDispatches()).toHaveLength(1);
  });

  it("a failed regenerate gives the slot back: the manager is not locked out for 24 hours", async () => {
    await svc.runWeeklySummaries(NOW);
    factsFail = true;
    try {
      await expect(svc.regenerateMyWeeklySummary(mo, new Date(NOW.getTime() + 60_000))).rejects.toThrow("database went away");
    } finally {
      factsFail = false;
    }
    const after = await svc.getMyWeeklySummary(mo, new Date(NOW.getTime() + 120_000));
    expect(after.enabled && after.canRegenerate).toBe(true);
    expect(summaries.find((r) => r.managerId === "u-mgr")!.regeneratedAt).toBeNull();
    // And it can be used straight away.
    const again = await svc.regenerateMyWeeklySummary(mo, new Date(NOW.getTime() + 180_000));
    expect(again.enabled && again.canRegenerate).toBe(false);
  });

  it("is refused to an employee and to a manager with no reports", async () => {
    await expect(svc.regenerateMyWeeklySummary({ id: "u-priya", role: "EMPLOYEE" }, NOW)).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.regenerateMyWeeklySummary({ id: "u-adm", role: "ADMIN" }, NOW)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("an employee never sees a summary", async () => {
    expect(await svc.getMyWeeklySummary({ id: "u-priya", role: "EMPLOYEE" }, NOW)).toEqual({ enabled: false });
  });

  it("says whether the caller has direct reports, so the card hides for someone with none", async () => {
    expect(await svc.getMyWeeklySummary({ id: "u-adm", role: "ADMIN" }, NOW)).toMatchObject({ enabled: true, hasReports: false, summary: null });
    expect(await svc.getMyWeeklySummary(mo, NOW)).toMatchObject({ enabled: true, hasReports: true });
  });
});
