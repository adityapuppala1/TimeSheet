/**
 * Ask AI round B: the attendance / approvals / team / trend reads.
 *
 * The services each tool reuses are mocked so their rows deliberately CARRY what must never reach a
 * model — coordinates, IPs, face attempt ids, leave reasons, decision notes — and the tests assert
 * those strings are absent from every result, whoever asks.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "SECRET-REASON-medical";
const LAT = "12.97161";
const IP = "203.0.113.77";

const m = vi.hoisted(() => ({
  attendanceOn: true,
  leaveOn: true,
  getDayGrid: vi.fn(),
  getTeamDay: vi.fn(),
  listLeaveInbox: vi.fn(),
  listRegInbox: vi.fn(),
  listOtInbox: vi.fn(),
  buildTimesheetReport: vi.fn(),
  prisma: {} as Record<string, any>
}));

vi.mock("../../src/config/prisma.js", () => ({ prisma: m.prisma }));
vi.mock("../../src/services/ticket.service.js", () => ({ ticketProjectScope: async () => ({ unrestricted: true, projectIds: [] }) }));
vi.mock("../../src/services/planning.service.js", () => ({ assertGoalsEnabled: async () => undefined }));
vi.mock("../../src/services/ai.service.js", () => ({ redactSecrets: (t: string) => t }));
vi.mock("../../src/services/user-clock.service.js", () => ({ userClock: async () => ({ today: new Date("2026-12-09T00:00:00Z") }) }));
vi.mock("../../src/services/attendance-settings.service.js", () => ({
  getAttendanceSettings: async () => ({ latenessEnabled: true, expectedStartMinute: 600 })
}));
vi.mock("../../src/services/attendance-punch.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    isAttendanceOn: async () => m.attendanceOn,
    assertAttendanceOn: async () => {
      if (!m.attendanceOn) throw new AppError(403, "Attendance is off for this workspace.");
    }
  };
});
vi.mock("../../src/services/attendance-day-grid.service.js", () => ({ getDayGrid: m.getDayGrid, MAX_GRID_DAYS: 93 }));
vi.mock("../../src/services/attendance-team.service.js", () => ({ getTeamDay: m.getTeamDay }));
vi.mock("../../src/services/attendance-regularization.service.js", () => ({ listRegularizationInbox: m.listRegInbox }));
vi.mock("../../src/services/attendance-overtime.service.js", () => ({ listOvertimeInbox: m.listOtInbox }));
vi.mock("../../src/services/leave.service.js", () => ({
  isLeaveOn: async () => m.leaveOn,
  listInbox: m.listLeaveInbox,
  getBalances: vi.fn(),
  listMyRequests: vi.fn()
}));
vi.mock("../../src/services/timesheet-approval-scope.service.js", () => ({
  loadApprovalAuthority: async (id: string) => ({ reviewerId: id }),
  awaitingReviewWhere: (a: { reviewerId: string }) => ({ status: "SUBMITTED", scopedTo: a.reviewerId })
}));
vi.mock("../../src/services/timesheet-report.service.js", () => ({ buildTimesheetReport: m.buildTimesheetReport }));
vi.mock("../../src/services/attendance-analytics.service.js", () => ({
  // UTC minutes: deterministic whatever zone the test machine is in.
  localMinuteOf: (d: Date) => d.getUTCHours() * 60 + d.getUTCMinutes()
}));

const { AI_CHAT_TOOLS } = await import("../../src/services/ai-chat-tools.js");
const { AppError } = await import("../../src/middleware/error.js");
const tool = (name: string) => AI_CHAT_TOOLS.find((t) => t.name === name)!;
const ctx = (role: string, perms: string[] = [], id = "me") => ({ req: { user: { id, role, permissions: perms } } });
const text = (out: unknown) => (typeof out === "string" ? out : (out as { content: string }).content);
const SENSITIVE = [SECRET, LAT, IP, "faceAttemptId", "fa-1", "FLAGGED", "flagged"];
const expectClean = (s: string) => {
  for (const bad of SENSITIVE) expect(s.includes(bad), `result must not contain ${bad}`).toBe(false);
  expect(s, "no coordinate keys").not.toMatch(/(lat|lng|ip)/i);
};

beforeEach(() => {
  vi.clearAllMocks();
  m.attendanceOn = true;
  m.leaveOn = true;
  for (const k of Object.keys(m.prisma)) delete m.prisma[k];
  m.prisma.user = { findUnique: vi.fn(async () => ({ timezone: "UTC" })), findMany: vi.fn(async () => []) };
});

/* ------------------------------------------------------------------ my_attendance */

const gridFor = (ids: string[]) => ({
  enabled: true,
  attendanceEnabled: true,
  leaveEnabled: true,
  from: "2026-12-07",
  to: "2026-12-09",
  leaveTypes: [],
  people: ids.map((userId) => ({
    userId,
    name: userId,
    days: {
      "2026-12-07": { status: "PRESENT", punchInAt: "2026-12-07T09:30:00Z", punchOutAt: "2026-12-07T18:00:00Z" },
      "2026-12-08": { status: "PRESENT", punchInAt: "2026-12-08T10:15:00Z", punchOutAt: "2026-12-08T18:15:00Z" },
      "2026-12-09": { status: "ABSENT" }
    },
    summary: { workingDays: 3, holidays: 0, leaveDays: {}, presentDays: 2, absentDays: 1, loggedHours: 0 }
  }))
});

describe("my_attendance", () => {
  it("returns only the asker's row, with late and the module's attendance %", async () => {
    m.getDayGrid.mockResolvedValue(gridFor(["someone-else", "me"]));
    const out = text(await tool("my_attendance").run({ from: "2026-12-07", to: "2026-12-09" }, ctx("ADMIN", ["users:manage"])));
    expect(out).toContain("present=2 (of which late=1) absent=1");
    expect(out).toContain("attendance=66.7%");
    expect(out).toContain("2026-12-08 LATE · in 10:15 · out 18:15 · 8h");
    expect(out).not.toContain("someone-else");
    expect(m.getDayGrid).toHaveBeenCalledWith({ id: "me", permissions: ["users:manage"] }, { from: "2026-12-07", to: "2026-12-09" }, expect.any(Date), { punches: true });
    expectClean(out);
  });

  it("answers module-off as data and reads nothing", async () => {
    m.attendanceOn = false;
    expect(text(await tool("my_attendance").run({}, ctx("EMPLOYEE")))).toMatch(/Attendance is not available: Attendance is off/);
    expect(m.getDayGrid).not.toHaveBeenCalled();
  });

  it("rejects a bad or reversed range before any read", async () => {
    expect(text(await tool("my_attendance").run({ from: "last week" }, ctx("EMPLOYEE")))).toMatch(/Invalid dates/);
    expect(text(await tool("my_attendance").run({ from: "2026-12-09", to: "2026-12-01" }, ctx("EMPLOYEE")))).toMatch(/after the to date/);
    expect(m.getDayGrid).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ team_attendance */

const teamRow = (id: string, name: string) => ({
  user: { id, name, email: `${name}@x.test`, avatarUrl: null, title: "EMPLOYEE" },
  status: "PRESENT",
  holidayName: undefined,
  leave: null,
  punch: { punchInAt: "2026-12-09T09:05:00Z", source: "WEB", sourceLabel: "Web", location: "Location shared", face: "FLAGGED", lat: LAT, ip: IP, faceAttemptId: "fa-1" },
  timesheet: { state: "NONE", hours: 0 },
  missedReason: { code: "X", note: SECRET },
  reminderSent: false
});

describe("team_attendance", () => {
  it("passes the actor's scope (never a model-chosen manager) and prints only the coarse label", async () => {
    m.getTeamDay.mockResolvedValue({ date: "2026-12-09", summary: { PRESENT: 1, ABSENT: 0 }, late: 0, total: 1, page: 1, pageSize: 100, rows: [teamRow("u-asha", "Asha")] });
    const out = text(await tool("team_attendance").run({ date: "2026-12-09", managerId: "someone-else" }, ctx("MANAGER")));
    expect(m.getTeamDay).toHaveBeenCalledWith({ id: "me", role: "MANAGER" }, { date: "2026-12-09", page: 1, pageSize: 100 });
    expect(out).toContain("Asha: PRESENT · in 09:05 · Location shared");
    expectClean(out);
    expect(out).not.toContain("u-asha");
    expect(out).not.toContain("@x.test");
  });

  it("relays the page's refusal for an employee", async () => {
    m.getTeamDay.mockRejectedValue(new AppError(403, "Team attendance is available to managers, team leads and admins."));
    expect(text(await tool("team_attendance").run({}, ctx("EMPLOYEE")))).toMatch(/^Not permitted: Team attendance is available to managers/);
  });

  it("module off: no team read", async () => {
    m.attendanceOn = false;
    expect(text(await tool("team_attendance").run({}, ctx("ADMIN")))).toMatch(/Attendance is not available/);
    expect(m.getTeamDay).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ my_approvals */

describe("my_approvals", () => {
  beforeEach(() => {
    m.prisma.timesheet = {
      count: vi.fn(async () => 1),
      findMany: vi.fn(async () => [
        { id: "ts-1", workDate: new Date("2026-12-01T00:00:00Z"), totalHours: 8, activityType: "DEV", submittedAt: new Date("2026-12-02T00:00:00Z"), createdAt: new Date("2026-12-01T00:00:00Z"), user: { name: "Asha" }, project: { code: "APL" } }
      ])
    };
    m.listLeaveInbox.mockResolvedValue({
      total: 1,
      items: [{ id: "lv-1", user: { id: "u-ben", name: "Ben", email: "ben@x.test" }, leaveType: { code: "SL" }, startDate: "2026-12-10", endDate: "2026-12-11", days: 2, reason: SECRET, decisionNote: SECRET, attachment: { name: `${SECRET}.pdf` }, createdAt: "2026-12-08T00:00:00Z" }]
    });
    m.listRegInbox.mockResolvedValue({ total: 1, items: [{ id: "rg-1", user: { name: "Cara" }, workDate: "2026-12-05", punchInAt: "2026-12-05T09:00:00Z", punchOutAt: null, reason: SECRET, createdAt: "2026-12-06T00:00:00Z" }] });
    m.listOtInbox.mockResolvedValue({ total: 0, items: [] });
  });

  it("declares typed ids so the approval widgets come back", () => {
    expect(tool("my_approvals").typedIds).toEqual(["timesheet", "leave"]);
  });

  it("a manager with the approve permission sees all four queues with typed ids and no reasons", async () => {
    const out = text(await tool("my_approvals").run({}, ctx("MANAGER", ["timesheets:approve"])));
    expect(out).toContain("Timesheets awaiting your review: 1");
    expect(out).toContain("timesheet:ts-1");
    expect(out).toContain("leave:lv-1");
    expect(out).toContain("Attendance corrections awaiting you: 1");
    expect(out).toContain("Overtime claims awaiting you: 0");
    expect(m.prisma.timesheet.findMany.mock.calls[0][0].where).toEqual({ status: "SUBMITTED", scopedTo: "me" });
    expect(m.listLeaveInbox).toHaveBeenCalledWith({ id: "me", role: "MANAGER" }, { scope: "mine", status: "PENDING", pageSize: 20 });
    expectClean(out);
    expect(out).not.toContain("ben@x.test");
  });

  it("an employee without the approve permission never reads the timesheet queue", async () => {
    m.listLeaveInbox.mockResolvedValue({ total: 0, items: [] });
    m.listRegInbox.mockResolvedValue({ total: 0, items: [] });
    const out = text(await tool("my_approvals").run({}, ctx("EMPLOYEE")));
    expect(m.prisma.timesheet.findMany).not.toHaveBeenCalled();
    expect(out).not.toContain("Timesheets awaiting");
  });

  it("modules off and no approval right: says so, reads nothing", async () => {
    m.attendanceOn = false;
    m.leaveOn = false;
    expect(text(await tool("my_approvals").run({}, ctx("EMPLOYEE")))).toMatch(/Nothing can wait on you/);
    expect(m.listLeaveInbox).not.toHaveBeenCalled();
    expect(m.listRegInbox).not.toHaveBeenCalled();
  });

  it("a switched-off sub-feature (corrections) is skipped, not an error", async () => {
    m.listRegInbox.mockRejectedValue(new AppError(403, "Attendance corrections are off."));
    const out = text(await tool("my_approvals").run({}, ctx("MANAGER", ["timesheets:approve"])));
    expect(out).not.toContain("Attendance corrections");
    expect(out).toContain("leave:lv-1");
  });
});

/* ------------------------------------------------------------------ my_team */

describe("my_team", () => {
  it("lists direct reports only, with today, pending and week hours", async () => {
    m.prisma.user.findMany = vi.fn(async () => [{ id: "u-asha", name: "Asha" }]);
    m.prisma.timesheet = {
      groupBy: vi.fn(async (q: { _count?: unknown }) => (q._count ? [{ userId: "u-asha", _count: { _all: 2 } }] : [{ userId: "u-asha", _sum: { totalHours: 12.5 } }]))
    };
    m.getTeamDay.mockResolvedValue({ rows: [teamRow("u-asha", "Asha")] });
    const out = text(await tool("my_team").run({}, ctx("MANAGER")));
    expect(m.prisma.user.findMany.mock.calls[0][0].where.managerId).toBe("me");
    expect(m.getTeamDay.mock.calls[0][1]).toMatchObject({ managerId: "me" });
    expect(out).toContain("Asha: today PRESENT · 2 entries pending approval · 12.5h this week");
    expect(out).toContain('labels=["Asha"] values=[12.5]');
    expectClean(out);
    expect(out).not.toContain("u-asha");
  });

  it("an employee with no reports gets a plain answer", async () => {
    expect(text(await tool("my_team").run({}, ctx("EMPLOYEE")))).toBe("You have no direct reports.");
  });
});

/* ------------------------------------------------------------------ timesheet_breakdown / my_hours_trend / change_trend */

describe("timesheet_breakdown", () => {
  it("is gated on reports:view, in the registry and inside its run", async () => {
    expect(tool("timesheet_breakdown").access?.permission).toBe("reports:view");
    expect(text(await tool("timesheet_breakdown").run({ from: "2026-12-01", to: "2026-12-31" }, ctx("EMPLOYEE")))).toMatch(/^Not permitted/);
    expect(m.buildTimesheetReport).not.toHaveBeenCalled();
  });

  it("reuses the Reports page's grouped report and returns chart arrays", async () => {
    m.buildTimesheetReport.mockResolvedValue({
      truncated: false,
      totals: { hours: 30, entries: 4, people: 2 },
      groups: [{ label: "APL — Apollo", hours: 20, entries: 3 }, { label: "ZEN — Zenith", hours: 10, entries: 1 }]
    });
    const out = text(await tool("timesheet_breakdown").run({ from: "2026-12-01", to: "2026-12-31", groupBy: "project" }, ctx("ADMIN", ["reports:view"])));
    expect(m.buildTimesheetReport).toHaveBeenCalledWith({ from: "2026-12-01", to: "2026-12-31", projectId: undefined }, "project");
    expect(out).toContain('labels=["APL — Apollo","ZEN — Zenith"] values=[20,10]');
  });
});

describe("my_hours_trend", () => {
  it("is pinned to the asker and zero-fills months", async () => {
    const findMany = vi.fn(async () => [{ workDate: new Date(), totalHours: 7.5 }]);
    m.prisma.timesheet = { findMany };
    const out = text(await tool("my_hours_trend").run({ months: 3, userId: "someone-else" }, ctx("EMPLOYEE")));
    expect((findMany.mock.calls[0] as any)[0].where.userId).toBe("me");
    expect(out).toMatch(/values=\[0,0,7\.5\]/);
  });
});

describe("change_trend", () => {
  it("buckets raised and closed per month, zero-filled", async () => {
    const now = new Date();
    m.prisma.changeRequest = { findMany: vi.fn(async () => [{ createdAt: now, closedAt: null }]) };
    const out = text(await tool("change_trend").run({ months: 2 }, ctx("ADMIN", ["tickets:view"]))).split("\n");
    expect(out.at(-2)).toMatch(/values=\[0,1\]$/);
    expect(out.at(-1)).toMatch(/values=\[0,0\]$/);
  });
});

