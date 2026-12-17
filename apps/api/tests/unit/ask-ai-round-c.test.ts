/**
 * Ask AI round C: sprint status, portfolio roll-up, workload, holidays, notifications, goal trend,
 * and my_attendance's calendar-week default.
 *
 * Each screen's service is mocked so its rows deliberately CARRY what must never reach a model —
 * rates, salaries, emails, notification bodies, check-in notes — and the tests assert those strings
 * are absent. The gates are the screens' own (switchable per test), and the scope assertions check
 * the chat passes exactly the scope the page would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const RATE = "987.65";
const SALARY = "salary-123456";
const EMAIL = "hidden@secret.test";
const BODY = "BODY-quoted-email-text";
const NOTE = "NOTE-private-reason";

const m = vi.hoisted(() => ({
  sprintsOff: false,
  resourcesOff: false,
  goalsOff: false,
  attendanceOff: false,
  scope: { unrestricted: true, projectIds: [] as string[] },
  rollup: vi.fn(),
  burndown: vi.fn(),
  loadWorkload: vi.fn(),
  getMyHolidays: vi.fn(),
  prisma: {} as Record<string, any>
}));

vi.mock("../../src/config/prisma.js", () => ({ prisma: m.prisma }));
vi.mock("../../src/services/ai.service.js", () => ({ redactSecrets: (t: string) => t }));
vi.mock("../../src/services/ticket.service.js", () => ({ ticketProjectScope: async () => m.scope }));
vi.mock("../../src/services/planning.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  const gate = (key: "sprintsOff" | "resourcesOff" | "goalsOff", msg: string) => async () => {
    if (m[key]) throw new AppError(403, msg);
  };
  return {
    assertSprintsEnabled: gate("sprintsOff", "Sprints are off for this workspace."),
    assertResourcesEnabled: gate("resourcesOff", "Resource management is off."),
    assertGoalsEnabled: gate("goalsOff", "Goals are off for this workspace.")
  };
});
vi.mock("../../src/services/portfolio-rollup.service.js", () => ({ buildPortfolioRollup: m.rollup }));
vi.mock("../../src/services/sprint-burndown.service.js", () => ({ sprintBurndownFor: m.burndown }));
vi.mock("../../src/services/workload.service.js", () => ({ loadWorkload: m.loadWorkload }));
vi.mock("../../src/services/user-clock.service.js", () => ({ userClock: async () => ({ today: new Date("2026-12-09T00:00:00Z") }) }));
vi.mock("../../src/services/inbox.service.js", () => ({ shownInBell: (userId: string) => ({ userId, handledAt: null }) }));
vi.mock("../../src/services/attendance-punch.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    isAttendanceOn: async () => !m.attendanceOff,
    assertAttendanceOn: async () => {
      if (m.attendanceOff) throw new AppError(403, "Attendance is off for this workspace.");
    },
    getMyHolidays: m.getMyHolidays
  };
});

const { AI_CHAT_TOOLS } = await import("../../src/services/ai-chat-tools.js");
const { visibleTools, assertToolAllowed, canUseTool } = await import("../../src/services/ai-chat-guardrails.js");
const { workloadRange } = await import("../../src/services/ai-chat-plan-tools.js");
const { holidayRange } = await import("../../src/services/ai-chat-self-tools.js");
const { attendanceRange } = await import("../../src/services/ai-chat-people-tools.js");

const tool = (name: string) => AI_CHAT_TOOLS.find((t) => t.name === name)!;
const actor = (role: string, perms: string[] = [], id = "me") => ({ id, role, permissions: perms });
const ctx = (role: string, perms: string[] = [], id = "me") => ({ req: { user: actor(role, perms, id) } });
const text = (out: unknown) => (typeof out === "string" ? out : (out as { content: string }).content);
const expectClean = (s: string) => {
  for (const bad of [RATE, SALARY, EMAIL, BODY, NOTE]) expect(s.includes(bad), `result must not contain ${bad}`).toBe(false);
  expect(s).not.toMatch(/hourlyRate|costRate|salary/i);
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(m, { sprintsOff: false, resourcesOff: false, goalsOff: false, attendanceOff: false, scope: { unrestricted: true, projectIds: [] } });
  for (const k of Object.keys(m.prisma)) delete m.prisma[k];
});

/* ------------------------------------------------------------------ access */

describe("round C access gates mirror the screens", () => {
  const gated = { sprint_status: "tickets:view", portfolio_rollup: "reports:view", workload: "resources:manage" } as const;

  it("refuses each gated tool to a role without the screen's permission", () => {
    const bare = actor("EMPLOYEE");
    for (const [name, perm] of Object.entries(gated)) {
      expect(tool(name).access?.permission, name).toBe(perm);
      expect(visibleTools(AI_CHAT_TOOLS, bare).map((t) => t.name), name).not.toContain(name);
      expect(() => assertToolAllowed(tool(name), bare), name).toThrow(new RegExp(perm));
      expect(canUseTool(tool(name), actor("EMPLOYEE", [perm])), name).toBe(true);
    }
  });

  it("leaves the self-only reads and goal_trend (Goals pages need only sign-in) ungated", () => {
    for (const name of ["my_holidays", "my_notifications", "goal_trend"]) expect(tool(name).access, name).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ sprint_status */

const sprint = { id: "s1", name: "Sprint 7", goal: "Ship login", status: "ACTIVE", startDate: new Date("2026-12-07"), endDate: new Date("2026-12-11"), project: { code: "WEB" } };

describe("sprint_status", () => {
  beforeEach(() => {
    m.prisma.sprint = { findMany: vi.fn(async (q: any) => (q.where.status === "ACTIVE" ? [sprint] : [])) };
    m.prisma.ticket = {
      findMany: vi.fn(async () => [
        { status: "RESOLVED", storyPoints: 3 },
        { status: "OPEN", storyPoints: 5 },
        { status: "CLOSED", storyPoints: 2 }
      ])
    };
    m.burndown.mockResolvedValue({
      points: [
        { date: "2026-12-07", remainingPoints: 10, remainingCount: 3, idealPoints: 10 },
        { date: "2026-12-08", remainingPoints: 5, remainingCount: 1, idealPoints: 7.5 },
        { date: "2026-12-09", remainingPoints: null, remainingCount: null, idealPoints: 5 }
      ]
    });
  });

  it("reports goal, committed vs done, carry-over and a past-only burndown series", async () => {
    const out = text(await tool("sprint_status").run({}, ctx("ADMIN", ["tickets:view"])));
    expect(out).toContain("WEB · Sprint 7 (ACTIVE) 2026-12-07 to 2026-12-11");
    expect(out).toContain("Goal: Ship login");
    expect(out).toContain("Committed: 3 ticket(s), 10 point(s) · Done: 2 ticket(s), 5 point(s)");
    expect(out).toContain("Still open (would carry over if the sprint ended now): 1 ticket(s)");
    expect(out).toContain('labels=["2026-12-07","2026-12-08"] values=[10,5]');
  });

  it("an employee's read is clipped to their projects, an admin's is not", async () => {
    m.scope = { unrestricted: false, projectIds: ["p1"] };
    await tool("sprint_status").run({}, ctx("EMPLOYEE", ["tickets:view"]));
    expect(m.prisma.sprint.findMany.mock.calls[0][0].where.projectId).toEqual({ in: ["p1"] });
    expect(m.prisma.ticket.findMany.mock.calls[0][0].where.projectId).toEqual({ in: ["p1"] });
    expect(m.burndown).toHaveBeenCalledWith({ user: expect.objectContaining({ id: "me", role: "EMPLOYEE" }) }, sprint);

    vi.clearAllMocks();
    m.scope = { unrestricted: true, projectIds: [] };
    await tool("sprint_status").run({}, ctx("ADMIN", ["tickets:view"]));
    expect(m.prisma.sprint.findMany.mock.calls[0][0].where.projectId).toBeUndefined();
  });

  it("answers sprints-off as data and reads nothing", async () => {
    m.sprintsOff = true;
    expect(text(await tool("sprint_status").run({}, ctx("ADMIN", ["tickets:view"])))).toMatch(/Sprints are not available: Sprints are off/);
    expect(m.prisma.sprint.findMany).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ portfolio_rollup */

const project = (code: string, budget: number | null, burn: number, risk = false) => ({
  code,
  name: code + " project",
  status: "ACTIVE",
  progressPct: 40,
  plannedHours: 100,
  loggedHours: 60,
  budget,
  burn,
  burnPct: budget ? Math.round((burn / budget) * 100) : null,
  currency: "USD",
  forecastAtCompletion: budget ? burn * 2 : null,
  overBudgetRisk: risk,
  // Must never surface.
  hourlyRate: Number(RATE),
  salary: SALARY,
  owner: { email: EMAIL }
});

describe("portfolio_rollup", () => {
  it("reads the Portfolio page's roll-up as the asker, over-budget first, aggregate money only", async () => {
    m.rollup.mockResolvedValue({ projects: [project("AAA", null, 0), project("BBB", 1000, 1200), project("CCC", 1000, 500, true)], portfolios: [] });
    const out = text(await tool("portfolio_rollup").run({}, ctx("MANAGER", ["reports:view"])));
    expect(m.rollup).toHaveBeenCalledWith({ user: expect.objectContaining({ id: "me", role: "MANAGER" }) });
    expect(out).toContain("3 project(s): 1 over budget, 1 at risk.");
    expect(out.indexOf("BBB")).toBeLessThan(out.indexOf("CCC"));
    expect(out).toContain("BBB BBB project (ACTIVE): 40% done · planned 100h vs logged 60h · budget 1000 USD · burn 1200 USD (120%) · forecast at completion 2400 USD · OVER BUDGET");
    expect(out).toContain("AAA AAA project (ACTIVE): 40% done · planned 100h vs logged 60h · no budget set");
    expectClean(out);
  });

  it("relays planning-off as data", async () => {
    const { AppError } = await import("../../src/middleware/error.js");
    m.rollup.mockRejectedValue(new AppError(403, "Planning is off."));
    expect(text(await tool("portfolio_rollup").run({}, ctx("ADMIN", ["reports:view"])))).toMatch(/not available: Planning is off/);
  });
});

/* ------------------------------------------------------------------ workload */

const wrow = (name: string, pct: number, over: number) => ({
  person: { id: name, name, email: EMAIL, avatarUrl: null, weeklyCapacityHours: 40, plannedUtilizationPct: null },
  cells: [],
  totals: { capacityHours: 40, bookedHours: (40 * pct) / 100, loggedHours: 10, timeOffHours: 0, allocationPct: pct, overAllocatedBuckets: over, ticketCount: 0, storyPoints: 0 }
});

describe("workload", () => {
  it("defaults to the current calendar week and flags the overloaded, names only", async () => {
    m.loadWorkload.mockResolvedValue({ rows: [wrow("Ana", 80, 0), wrow("Bo", 125, 1)], buckets: [], workingDays: [] });
    const out = text(await tool("workload").run({ from: "2026-12-14", to: "2026-12-20" }, ctx("ADMIN", ["resources:manage"])));
    expect(m.loadWorkload).toHaveBeenCalledWith({ from: new Date("2026-12-14T00:00:00Z"), to: new Date("2026-12-20T00:00:00Z"), granularity: "week" });
    expect(out).toContain("2 people, 1 overloaded");
    expect(out).toContain("Bo: booked 50h of 40h capacity (125%) · logged 10h · OVERLOADED in 1 week(s)");
    expect(out.indexOf("Bo:")).toBeLessThan(out.indexOf("Ana:"));
    expectClean(out);
  });

  it("workloadRange: Monday to Sunday by default; bad ranges are refused before any read", async () => {
    expect(workloadRange({}, new Date("2026-12-09T00:00:00Z"))).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(workloadRange({ from: "2026-12-09", to: "2026-12-01" }, new Date())).toMatch(/after the to date/);
    expect(text(await tool("workload").run({ from: "soon" }, ctx("ADMIN", ["resources:manage"])))).toMatch(/Invalid dates/);
    expect(m.loadWorkload).not.toHaveBeenCalled();
  });

  it("answers resource-management-off as data", async () => {
    m.resourcesOff = true;
    expect(text(await tool("workload").run({}, ctx("ADMIN", ["resources:manage"])))).toMatch(/Resource management is not available/);
    expect(m.loadWorkload).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ my_holidays */

describe("my_holidays", () => {
  it("reads the asker's own calendar and marks the next holiday", async () => {
    m.getMyHolidays.mockResolvedValue({
      calendar: { id: "c", name: "India 2026" },
      holidays: [
        { id: "h1", date: "2026-12-20", name: "Optional Day", isOptional: true, optedIn: false },
        { id: "h2", date: "2026-12-25", name: "Christmas", isOptional: false, optedIn: false }
      ],
      maxOptionalPerYear: null,
      optionalTakenByYear: {}
    });
    const out = text(await tool("my_holidays").run({ who: "someone-else" }, ctx("EMPLOYEE", [], "me")));
    expect(m.getMyHolidays).toHaveBeenCalledWith("me", "2026-12-09", "2027-12-09");
    expect(out).toContain("2026-12-25 Christmas ← NEXT");
    expect(out).toContain("2026-12-20 Optional Day (optional, not taken)");
  });

  it("holidayRange: a year is that calendar year; nonsense is refused", () => {
    expect(holidayRange({ year: 2027 }, "2026-12-09")).toEqual({ from: "2027-01-01", to: "2027-12-31", upcoming: false });
    expect(holidayRange({ year: "next" }, "2026-12-09")).toMatch(/Invalid year/);
  });

  it("answers attendance-off as data", async () => {
    m.attendanceOff = true;
    expect(text(await tool("my_holidays").run({}, ctx("EMPLOYEE")))).toMatch(/Holidays are not available: Attendance is off/);
    expect(m.getMyHolidays).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ my_notifications */

describe("my_notifications", () => {
  it("reads only the asker's bell and never selects the body", async () => {
    m.prisma.notification = {
      findMany: vi.fn(async () => [{ title: "Timesheet approved", category: "timesheet.approved", createdAt: new Date("2026-12-08T10:00:00Z"), readAt: null, body: BODY }]),
      count: vi.fn(async () => 1)
    };
    const out = text(await tool("my_notifications").run({ unreadOnly: true }, ctx("EMPLOYEE", [], "me")));
    const q = m.prisma.notification.findMany.mock.calls[0][0];
    // Plan 3b D18: never an hr.* notice (uncategorised ones kept), in the list and in the unread count.
    const notHr = { OR: [{ category: null }, { NOT: { category: { startsWith: "hr." } } }] };
    expect(q.where).toEqual({ AND: [{ userId: "me", handledAt: null }, notHr], readAt: null });
    expect(m.prisma.notification.count.mock.calls[0][0].where).toEqual({ AND: [{ userId: "me", handledAt: null }, notHr], readAt: null });
    expect(q.select.body).toBeUndefined();
    expect(out).toContain("2026-12-08 · timesheet.approved · Timesheet approved · UNREAD");
    expectClean(out);
  });
});

/* ------------------------------------------------------------------ goal_trend */

describe("goal_trend", () => {
  it("charts check-ins without their notes", async () => {
    m.prisma.goal = {
      findMany: vi.fn(async () => [
        {
          title: "Grow ARR",
          status: "ACTIVE",
          overrides: [
            { progressPct: 20, measuredPct: 15, createdAt: new Date("2026-10-01"), note: NOTE },
            { progressPct: 45, measuredPct: null, createdAt: new Date("2026-11-01"), note: NOTE }
          ]
        }
      ])
    };
    const out = text(await tool("goal_trend").run({ goal: "ARR" }, ctx("EMPLOYEE")));
    expect(m.prisma.goal.findMany.mock.calls[0][0].select.overrides.select.note).toBeUndefined();
    expect(out).toContain("2026-10-01: stated 20% (measured 15%)");
    expect(out).toContain('labels=["2026-10-01","2026-11-01"] values=[20,45]');
    expectClean(out);
  });

  it("answers goals-off as data", async () => {
    m.goalsOff = true;
    m.prisma.goal = { findMany: vi.fn() };
    expect(text(await tool("goal_trend").run({}, ctx("EMPLOYEE")))).toMatch(/Goals are not available: Goals are off/);
    expect(m.prisma.goal.findMany).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ my_attendance default */

describe("my_attendance range", () => {
  it("defaults to this calendar week, Monday to today; explicit from/to still wins", () => {
    expect(attendanceRange({}, "2026-12-09")).toEqual({ from: "2026-12-07", to: "2026-12-09" });
    expect(attendanceRange({}, "2026-12-07")).toEqual({ from: "2026-12-07", to: "2026-12-07" });
    expect(attendanceRange({}, "2026-12-13")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    expect(attendanceRange({ from: "2026-12-03", to: "2026-12-09" }, "2026-12-09")).toEqual({ from: "2026-12-03", to: "2026-12-09" });
  });
});
