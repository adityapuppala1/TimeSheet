/**
 * The account tag (User.accountType) against a real database: the seed tags every service account, the migration tags the ones an
 * older workspace has (and can run twice), and a tagged account is in neither the People directory nor a payroll month.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/plan-limits.service.js")>()),
  isPlanningCapabilityAllowed: vi.fn(async () => true)
}));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const all = { core: true, documents: true, onboarding: true, offboarding: true, payroll: true };
  const status = async () => ({ entitled: all, enabled: all, documentStorageMb: 0 });
  return {
    ...(await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>()),
    assertHrmsModuleEnabled: vi.fn(status),
    getHrmsStatus: vi.fn(status),
    getHrmsStatusCached: vi.fn(status),
    isHrmsModuleOn: vi.fn(async () => true)
  };
});

// Nothing here may send anything: what would be sent is kept instead.
const sent = vi.hoisted(() => [] as Array<{ userId: string; title: string; body: string }>);
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dispatchNotification: vi.fn(async (args: { userId: string; title: string; body: string }) => void sent.push(args))
}));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { listHrDirectory } = await import("../../src/services/hr-profile/profile.service.js");
const { getRosterStatus, getRosterTeams, getMyRoster } = await import("../../src/services/attendance-roster/board.js");
const { runLateMarkEvaluation, listLateMarks } = await import("../../src/services/attendance-late-mark.service.js");
const { missedDayReasonState } = await import("../../src/services/missed-day-reason.service.js");
const { buildDigestTables, buildPeriods } = await import("../../src/services/weekly-digest-data.service.js");
const { countNotEmployeesWithWork, loadWorkload } = await import("../../src/services/workload.service.js");
const { getHrInsightDashboard } = await import("../../src/services/hr-insights/dashboard.js");
const { accountTypeImpact } = await import("../../src/services/account-type.service.js");
const { payrollLeftOut } = await import("../../src/services/payroll-export.service.js");
const { buildPayrollReport } = await import("../../src/services/payroll-export.service.js");
const { COUNTED_PEOPLE, EMPLOYEE_SQL } = await import("../../src/services/people-visibility.service.js");

const db = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL!), omit: TENANT_CLIENT_OMIT }) as PrismaClient;
const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(db, fn, "org-account-type");
const RUN = Date.now().toString(36);
const mail = (who: string, domain = "example.test") => `${who}-${RUN}@${domain}`;
const made: string[] = [];
const projects: string[] = [];
const dayOf = (key: string) => new Date(`${key}T00:00:00.000Z`);
/** Approved hours, on a project made for them. */
async function hours(userId: string, day: string, totalHours: number) {
  const code = `AT${RUN}${projects.length}`.toUpperCase();
  projects.push(code);
  const project = await db.project.create({ data: { code, name: `Project ${code}`, modules: { create: { name: "Work" } } }, include: { modules: true } });
  await db.timesheet.create({ data: { userId, projectId: project.id, moduleId: project.modules[0].id, activityType: "DEVELOPMENT", taskDescription: "Work", workDate: dayOf(day), startTime: "09:00", endTime: "12:00", totalHours, status: "APPROVED" } });
  return project.id;
}
let attendanceWasOn = false;

async function person(name: string, data: { email: string; accountType?: "EMPLOYEE" | "EXTERNAL" | "SYSTEM"; isAgent?: boolean }) {
  const role = await db.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" } });
  const row = await db.user.create({ data: { name, passwordHash: "x", roleId: role.id, status: "ACTIVE", ...data } });
  made.push(row.id);
  return row.id;
}

/** The migration's statements as they ship: the test database ran them once already. */
async function runMigrationAgain() {
  const file = path.resolve(import.meta.dirname, "../../prisma/migrations/20270104100000_user_account_type/migration.sql");
  const sql = readFileSync(file, "utf8").replace(/^--.*$/gm, "");
  const update = sql.slice(sql.indexOf("UPDATE `User`")).trim().replace(/;$/, "");
  await db.$executeRawUnsafe(update);
}

beforeAll(async () => {
  await db.$connect();
  const before = await db.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceEnabled: true } });
  attendanceWasOn = before?.attendanceEnabled ?? false;
  await db.globalAttendanceSettings.upsert({ where: { id: "global" }, update: { attendanceEnabled: true }, create: { id: "global", attendanceEnabled: true } });
});
afterAll(async () => {
  await db.globalAttendanceSettings.update({ where: { id: "global" }, data: { attendanceEnabled: attendanceWasOn } });
  await db.hrExit.deleteMany({ where: { userId: { in: made } } });
  await db.timesheet.deleteMany({ where: { userId: { in: made } } });
  await db.project.deleteMany({ where: { code: { in: projects } } });
  await db.user.updateMany({ where: { id: { in: made } }, data: { managerId: null } });
  await db.user.deleteMany({ where: { id: { in: made } } });
  await db.$disconnect();
});

describe("the account tag on a real database", () => {
  it("the seed tags every service account System, and the admin stays an employee", async () => {
    const service = await db.user.findMany({ where: { email: { endsWith: "@system.local" } }, select: { accountType: true } });
    expect(service.length).toBeGreaterThanOrEqual(4);
    expect(new Set(service.map((u) => u.accountType))).toEqual(new Set(["SYSTEM"]));
    expect(await db.user.count({ where: { accountType: "EMPLOYEE", isAgent: false, role: { name: "SUPER_ADMIN" } } })).toBeGreaterThan(0);
  });

  it("the migration tags what an older workspace has, leaves people's own choices alone, and runs twice", async () => {
    const intake = await person("Old Intake", { email: mail("old", "system.local") });
    const bot = await person("Old Bot", { email: mail("bot"), isAgent: true });
    const auditor = await person("Rita Auditor", { email: mail("rita"), accountType: "EXTERNAL" });
    const employee = await person("Evan Employee", { email: mail("evan") });
    await runMigrationAgain();
    await runMigrationAgain();
    const tags = await db.user.findMany({ where: { id: { in: [intake, bot, auditor, employee] } }, select: { id: true, accountType: true } });
    expect(Object.fromEntries(tags.map((t) => [t.id, t.accountType]))).toEqual({ [intake]: "SYSTEM", [bot]: "SYSTEM", [auditor]: "EXTERNAL", [employee]: "EMPLOYEE" });
  });

  it("the directory, a payroll month and raw SQL hold employees only", async () => {
    const mine = { search: RUN };
    const hr = { id: made[0], role: "HR_ADMIN" as const, permissions: ["hr:manage", "hr:view"] };
    const names = async (q: Record<string, unknown>) => (await inTenant(() => listHrDirectory(hr as never, q as never))).items.map((i) => i.name).sort();
    expect(await names(mine)).toEqual(["Evan Employee"]);
    expect(await names({ ...mine, includeNonEmployees: "true" })).toEqual(["Evan Employee", "Old Intake", "Rita Auditor"]);

    const month = await inTenant(() => buildPayrollReport(new Date().toISOString().slice(0, 7), { now: new Date() }));
    const inMonth = month.rows.map((r) => r.name);
    expect(inMonth).toContain("Evan Employee");
    for (const other of ["Old Intake", "Old Bot", "Rita Auditor", "Chat Intake", "Email Intake"]) expect(inMonth).not.toContain(other);

    const [raw] = await db.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM User u WHERE u.deletedAt IS NULL AND u.status = 'ACTIVE' AND ${EMPLOYEE_SQL}`;
    expect(Number(raw.n)).toBe(await db.user.count({ where: { ...COUNTED_PEOPLE, status: "ACTIVE" } }));
  });

  it("an External manager keeps the roster of their team, and has no week of their own", async () => {
    await db.globalAttendanceSettings.update({ where: { id: "global" }, data: { rosterEnabled: true } });
    try {
      const boss = await person("Olga Outside", { email: mail("olga"), accountType: "EXTERNAL" });
      const lonely = await person("Leo Lonely", { email: mail("leo"), accountType: "EXTERNAL" });
      const report = await person("Tina Team", { email: mail("tina") });
      await db.user.update({ where: { id: report }, data: { managerId: boss } });
      const as = (id: string, role = "MANAGER", permissions: string[] = []) => ({ id, role, permissions }) as never;
      expect(await inTenant(() => getRosterStatus(as(boss)))).toMatchObject({ on: true, plans: true });
      expect((await inTenant(() => getRosterTeams(as(boss)))).items.map((t) => [t.name, t.people])).toEqual([["Olga Outside", 1]]);
      expect((await inTenant(() => getMyRoster(as(boss), undefined))).days).toEqual([]);
      expect(await inTenant(() => getRosterStatus(as(lonely, "EMPLOYEE")))).toMatchObject({ on: false, plans: false });
      expect(await inTenant(() => getRosterStatus(as(lonely, "HR_ADMIN", ["hr:manage"])))).toMatchObject({ on: true });
    } finally {
      await db.globalAttendanceSettings.update({ where: { id: "global" }, data: { rosterEnabled: false } });
    }
  });

  it("a missed day needs a reason from an employee only", async () => {
    await db.globalAttendanceSettings.update({ where: { id: "global" }, data: { missedDayReasonEnabled: true } });
    try {
      const inside = await person("Ivy Inside", { email: mail("ivy") });
      const outside = await person("Otto Outside", { email: mail("otto"), accountType: "EXTERNAL" });
      const state = (id: string) => inTenant(() => missedDayReasonState(id, "2026-12-22", "2026-12-26"));
      expect([(await state(inside)).required, (await state(outside)).required]).toEqual([true, false]);
    } finally {
      await db.globalAttendanceSettings.update({ where: { id: "global" }, data: { missedDayReasonEnabled: false } });
    }
  });

  it("the late-mark summary counts what the review list shows", async () => {
    const before = await db.globalAttendanceSettings.findUniqueOrThrow({ where: { id: "global" } });
    await db.globalAttendanceSettings.update({ where: { id: "global" }, data: { lateMarkEnabled: true } });
    try {
      const inside = await person("Lara Late", { email: mail("lara") });
      const outside = await person("Lou Left", { email: mail("lou"), accountType: "EXTERNAL" });
      const mark = (userId: string, sequence: number, over = {}) => db.attendanceLateMark.create({ data: { userId, month: "2026-08", sequence, lateDates: ["2026-08-04"], threshold: 3, proposedDays: 0.5, ...over } });
      await mark(inside, 1);
      await mark(inside, 2, { status: "CONFIRMED", needsReview: true });
      await mark(outside, 1);
      await mark(outside, 2, { status: "CONFIRMED", needsReview: true });
      const boss = await db.user.findFirstOrThrow({ where: { role: { name: "SUPER_ADMIN" }, status: "ACTIVE" } });
      const shown = await inTenant(() => listLateMarks({ id: boss.id, role: "SUPER_ADMIN" }, {}));
      expect(shown.items.filter((i) => [inside, outside].includes(i.user?.id ?? ""))).toHaveLength(2);
      sent.length = 0;
      await inTenant(() => runLateMarkEvaluation(new Date("2026-12-27T18:00:00Z")));
      const summary = sent.find((s) => s.userId === boss.id && s.title.includes("late-mark"));
      const waiting = shown.items.filter((i) => i.status === "PROPOSED").length;
      expect(summary?.title).toMatch(new RegExp(`^${waiting} late-mark`));
      expect(summary?.body).toContain("1 confirmed deduction needs another look.");
    } finally {
      await db.globalAttendanceSettings.update({ where: { id: "global" }, data: { lateMarkEnabled: before.lateMarkEnabled } });
    }
  });

  it("reports by person leave External people out and say so; the totals keep their hours", async () => {
    const manager = await person("Mona Manager", { email: mail("mona") });
    const inside = await person("Ned Inside", { email: mail("ned") });
    const outside = await person("Oda Outside", { email: mail("oda"), accountType: "EXTERNAL" });
    await db.user.updateMany({ where: { id: { in: [inside, outside] } }, data: { managerId: manager } });
    await hours(inside, "2031-03-04", 3);
    const projectId = await hours(outside, "2031-03-05", 2.5);

    const week = buildPeriods(new Date(2031, 2, 10), new Date(2031, 2, 3), new Date(2031, 2, 10), "Week of 3 March");
    const digest = await inTenant(() => buildDigestTables({ userId: manager, periods: week, scope: "WORKSPACE" }));
    const line = "Not in the table: 1 person who is not an employee, with 2.5h approved. Their hours count in the workspace and project totals.";
    expect(digest.split(line)).toHaveLength(3); // The team section and the workspace section.
    expect(digest).toContain("Ned Inside");
    expect(digest).not.toContain("Oda Outside");
    expect(digest).toContain("5.5h"); // The workspace total counts both.
    // Nothing of theirs: no line.
    const quiet = buildPeriods(new Date(2032, 2, 10), new Date(2032, 2, 3), new Date(2032, 2, 10), "Another week");
    expect(await inTenant(() => buildDigestTables({ userId: manager, periods: quiet, scope: "WORKSPACE" }))).not.toContain("not an employee");

    const window = { from: dayOf("2031-03-01"), to: dayOf("2031-03-31") };
    expect(await inTenant(() => countNotEmployeesWithWork(window))).toBe(1);
    expect(await inTenant(() => countNotEmployeesWithWork({ ...window, projectId }))).toBe(1);
    expect((await inTenant(() => loadWorkload(window))).rows.map((r) => r.person.name)).not.toContain("Oda Outside");
  });

  it("what a change touches: the months with attendance, leave or hours, and the leavers of the dashboard are employees", async () => {
    const id = await person("Pia Person", { email: mail("pia") });
    await hours(id, "2026-08-04", 4);
    await db.attendanceRecord.create({ data: { userId: id, workDate: dayOf("2026-10-06"), punchInAt: new Date("2026-10-06T09:00:00Z"), source: "WEB" } });
    const now = new Date("2026-12-26T06:00:00Z");
    const impact = await inTenant(() => accountTypeImpact(id, now));
    expect(impact.payrollMonths).toEqual(["2026-08", "2026-10", "2026-12"]);
    expect(impact.openExits).toBe(0);

    const hr = { id: made[0], role: "HR_ADMIN", permissions: ["hr:view", "hr:manage"] } as never;
    const leaving = async () => {
      const { leavers } = await inTenant(() => getHrInsightDashboard(hr, { period: "THIS_YEAR" }));
      return leavers && "data" in leavers ? (leavers.data as { stillToLeave: number }).stillToLeave : null;
    };
    const before = await leaving();
    const today = new Date().toISOString().slice(0, 10);
    await db.hrExit.create({ data: { userId: id, type: "RESIGNATION", status: "ACCEPTED", submittedOn: dayOf(today), submittedById: id, proposedLastDay: dayOf(`${today.slice(0, 4)}-12-31`), lastWorkingDate: dayOf(`${today.slice(0, 4)}-12-31`) } });
    expect(await leaving()).toBe((before ?? 0) + 1);
    await db.user.update({ where: { id }, data: { accountType: "EXTERNAL" } });
    expect(await leaving()).toBe(before);

    expect(await inTenant(() => payrollLeftOut("2026-10"))).toContainEqual({ userId: id, name: "Pia Person", wasLocked: false, external: true });
    expect((await inTenant(() => payrollLeftOut("2026-09"))).map((p) => p.userId)).not.toContain(id);
  });
});
