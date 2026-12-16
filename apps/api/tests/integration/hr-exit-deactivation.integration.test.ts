/**
 * The exit worker's deactivation (plan 6 D8, D14; gap fixes C1 and C6, 2026-12-16) against REAL MySQL/MariaDB: the throwaway
 * `<db>_test` tenant database that tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for every run,
 * never a dev tenant's data. Invented people only.
 *
 * What only a real database can prove here:
 *   - C6, the only-super-admin variant (until now unit-tested only): the last ACTIVE holder of SUPER_ADMIN, by primary role or
 *     by a UserRole row, is never deactivated. The exit stays ACCEPTED, deactivationBlockedAt is written once with one
 *     hr.exit_deactivation_blocked row; a second run changes nothing; once another person holds the role (a UserRole row), the
 *     next run completes the exit (INACTIVE, COMPLETED, hr.exit_completed + user.deactivated once).
 *   - C1 on real SQL: the zone comes from the locked User row's `timezone` column; a person at UTC-11 keeps their last day until
 *     their own midnight, a person at UTC+14 loses it at theirs, and a person with no zone follows the workspace zone.
 *
 * The other super admins of the seeded test database are switched INACTIVE for the variant and restored afterwards (the file
 * runs alone: fileParallelism is off). Mocked: every notice, the checklist hand-off and the seat sync (the dev box sends REAL
 * email; nothing here may reach a mailer).
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hr-offboarding/exit-notices.js", () => ({ noticeHrExit: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hr-offboarding/exit-checklist.js", () => ({
  ensureExitChecklist: vi.fn(async () => undefined),
  cancelExitChecklist: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/seats.service.js")>()),
  syncSeatsAfterChange: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchNotification: vi.fn(async () => undefined),
  dispatchInAppToMany: vi.fn(async () => undefined),
  dispatchTransactional: vi.fn(async () => ({ ok: true, status: "SENT", emailLogId: "integration-log" }))
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { runHrExitDeactivation } = await import("../../src/services/hr-offboarding/exit-deactivation.js");
const { hrExitOpenKey } = await import("../../src/services/hr-offboarding/exit-access.js");
const { serverTimezone } = await import("../../src/config/env.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");

/** The first instant (to the minute) at which `day` is over in the workspace zone, whatever TZ the run uses. */
function workspaceMidnightAfter(day: string): Date {
  let t = Date.parse(`${day}T00:00:00Z`) - 14 * 3_600_000;
  while (todayKeyFor(new Date(t), null, serverTimezone) <= day) t += 60_000;
  return new Date(t);
}
const { noticeHrExit } = await import("../../src/services/hr-offboarding/exit-notices.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
const DAY_MS = 86_400_000;

let tenant: PrismaClient;
let superAdminRoleId = "";
const people: string[] = [];
/** The other ACTIVE super admins switched INACTIVE for the variant, restored in afterAll. */
let demoted: string[] = [];

const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-exit-deactivation-integration");
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
const utcDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

async function addPerson(label: string, roleName: string, data: { timezone?: string | null } = {}) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: {
      name: `Deactivation ${label} Test`,
      email: `hr-exit-deactivation-${label}-${RUN}@integration.test`,
      passwordHash: "not-a-real-hash",
      status: "ACTIVE",
      roleId: role.id,
      ...data
    },
    select: { id: true }
  });
  people.push(user.id);
  return user.id;
}

async function addAcceptedExit(userId: string, day: string) {
  await tenant.user.update({ where: { id: userId }, data: { lastWorkingDate: atDay(day) } });
  const exit = await tenant.hrExit.create({
    data: {
      userId,
      type: "TERMINATION",
      status: "ACCEPTED",
      openKey: hrExitOpenKey(userId),
      submittedOn: atDay(utcDay(-30)),
      submittedById: userId,
      proposedLastDay: atDay(day),
      lastWorkingDate: atDay(day),
      acceptedAt: new Date(),
      acceptedById: userId
    },
    select: { id: true }
  });
  return exit.id;
}

/** Every ACTIVE, not deleted holder of SUPER_ADMIN (primary role or a UserRole row) but `except`. */
async function otherActiveSuperAdmins(except: string[]): Promise<string[]> {
  const rows = await tenant.user.findMany({
    where: {
      status: "ACTIVE",
      deletedAt: null,
      id: { notIn: except },
      OR: [{ roleId: superAdminRoleId }, { userRoles: { some: { roleId: superAdminRoleId } } }]
    },
    select: { id: true }
  });
  return rows.map((r) => r.id);
}

const exitRow = (id: string) =>
  tenant.hrExit.findUniqueOrThrow({ where: { id }, select: { status: true, deactivationBlockedAt: true, completedAt: true, openKey: true } });
const statusOf = async (userId: string) => (await tenant.user.findUniqueOrThrow({ where: { id: userId }, select: { status: true } })).status;
const auditCount = (action: string, entity: string, entityId: string) => tenant.auditLog.count({ where: { action, entity, entityId } });

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  superAdminRoleId = (await tenant.role.findUniqueOrThrow({ where: { name: "SUPER_ADMIN" as never }, select: { id: true } })).id;
});

afterAll(async () => {
  if (!tenant) return;
  if (demoted.length > 0) await tenant.user.updateMany({ where: { id: { in: demoted } }, data: { status: "ACTIVE" } });
  const exits = await tenant.hrExit.findMany({ where: { userId: { in: people } }, select: { id: true } });
  await tenant.auditLog.deleteMany({ where: { entityId: { in: [...people, ...exits.map((e) => e.id)] } } });
  await tenant.hrExit.deleteMany({ where: { id: { in: exits.map((e) => e.id) } } });
  await tenant.userRole.deleteMany({ where: { userId: { in: people } } });
  await tenant.user.deleteMany({ where: { id: { in: people } } });
  await tenant.$disconnect();
});

describe("C6: the only active super admin is never deactivated (real MySQL)", () => {
  it("blocked once (primary role), quiet on the next run, completed once someone else holds the role through a UserRole row", async () => {
    const founder = await addPerson("founder", "SUPER_ADMIN");
    const exitId = await addAcceptedExit(founder, utcDay(-3));
    demoted = await otherActiveSuperAdmins([founder]);
    if (demoted.length > 0) await tenant.user.updateMany({ where: { id: { in: demoted } }, data: { status: "INACTIVE" } });
    expect(await otherActiveSuperAdmins([founder])).toEqual([]);
    vi.mocked(noticeHrExit).mockClear();

    const first = await run(() => runHrExitDeactivation(new Date(), { reconcile: false }));
    expect(first).toMatchObject({ completed: 0, blocked: 1 });
    expect(await statusOf(founder)).toBe("ACTIVE");
    const blocked = await exitRow(exitId);
    expect(blocked).toMatchObject({ status: "ACCEPTED", completedAt: null, openKey: hrExitOpenKey(founder) });
    expect(blocked.deactivationBlockedAt).toBeInstanceOf(Date);
    expect(await auditCount("hr.exit_deactivation_blocked", "HrExit", exitId)).toBe(1);
    expect(vi.mocked(noticeHrExit).mock.calls).toEqual([["deactivation_blocked", exitId, null]]);

    // The next run: still blocked, nothing new written, the first time kept.
    const second = await run(() => runHrExitDeactivation(new Date(), { reconcile: false }));
    expect(second).toMatchObject({ completed: 0, blocked: 0 });
    expect((await exitRow(exitId)).deactivationBlockedAt?.getTime()).toBe(blocked.deactivationBlockedAt?.getTime());
    expect(await auditCount("hr.exit_deactivation_blocked", "HrExit", exitId)).toBe(1);
    expect(vi.mocked(noticeHrExit)).toHaveBeenCalledTimes(1);

    // Someone else now holds SUPER_ADMIN through a UserRole row (their primary role is EMPLOYEE): the founder is completed.
    const deputy = await addPerson("deputy", "EMPLOYEE");
    await tenant.userRole.create({ data: { userId: deputy, roleId: superAdminRoleId } });
    const third = await run(() => runHrExitDeactivation(new Date(), { reconcile: false }));
    expect(third).toMatchObject({ completed: 1, blocked: 0 });
    expect(await statusOf(founder)).toBe("INACTIVE");
    expect(await exitRow(exitId)).toMatchObject({ status: "COMPLETED", openKey: null });
    expect(await auditCount("hr.exit_completed", "HrExit", exitId)).toBe(1);
    expect(await auditCount("user.deactivated", "User", founder)).toBe(1);

    // And never twice.
    expect((await run(() => runHrExitDeactivation(new Date(), { reconcile: false }))).completed).toBe(0);
    expect(await auditCount("user.deactivated", "User", founder)).toBe(1);
  });

  it("the only super admin by a UserRole row (primary role EMPLOYEE) is blocked too", async () => {
    const holder = await addPerson("held", "EMPLOYEE");
    await tenant.userRole.create({ data: { userId: holder, roleId: superAdminRoleId } });
    const exitId = await addAcceptedExit(holder, utcDay(-3));
    const others = await otherActiveSuperAdmins([holder]);
    if (others.length > 0) {
      demoted = [...new Set([...demoted, ...others])];
      await tenant.user.updateMany({ where: { id: { in: others } }, data: { status: "INACTIVE" } });
    }
    const counts = await run(() => runHrExitDeactivation(new Date(), { reconcile: false }));
    expect(counts.blocked).toBe(1);
    expect(await statusOf(holder)).toBe("ACTIVE");
    expect((await exitRow(exitId)).status).toBe("ACCEPTED");
  });
});

describe("C1: the last day ends at the person's own midnight (real MySQL)", () => {
  it("UTC-11 keeps the day until their midnight, UTC+14 loses it at theirs, no zone follows the workspace zone", async () => {
    // Keep the super-admin guard out of the way: these people are employees, and another super admin stays active.
    await addPerson("keeper", "SUPER_ADMIN");
    const day = "2031-03-10";
    const west = await addPerson("west", "EMPLOYEE", { timezone: "Pacific/Pago_Pago" });
    const east = await addPerson("east", "EMPLOYEE", { timezone: "Pacific/Kiritimati" });
    // The person with no zone leaves on a later day, so the fixed instants below never touch them, whatever the workspace zone.
    const plain = await addPerson("plain", "EMPLOYEE", { timezone: null });
    const westExit = await addAcceptedExit(west, day);
    const eastExit = await addAcceptedExit(east, day);
    const plainDay = "2031-04-10";
    const plainExit = await addAcceptedExit(plain, plainDay);

    // 10:00 UTC on the 10th: 00:00 on the 11th in Kiritimati (UTC+14), 23:00 on the 9th in Pago Pago.
    await run(() => runHrExitDeactivation(new Date(`${day}T10:00:00Z`), { reconcile: false }));
    expect((await exitRow(eastExit)).status).toBe("COMPLETED");
    expect((await exitRow(westExit)).status).toBe("ACCEPTED");

    // 10:59 UTC on the 11th is still the 10th in Pago Pago (UTC-11); 11:00 UTC is their midnight.
    await run(() => runHrExitDeactivation(new Date("2031-03-11T10:59:00Z"), { reconcile: false }));
    expect(await statusOf(west)).toBe("ACTIVE");
    await run(() => runHrExitDeactivation(new Date("2031-03-11T11:00:00Z"), { reconcile: false }));
    expect(await statusOf(west)).toBe("INACTIVE");
    expect(await auditCount("hr.exit_completed", "HrExit", westExit)).toBe(1);

    // No zone of their own: the workspace zone's midnight (computed, so the test holds under any TZ).
    const midnight = workspaceMidnightAfter(plainDay);
    await run(() => runHrExitDeactivation(new Date(midnight.getTime() - 60_000), { reconcile: false }));
    expect((await exitRow(plainExit)).status).toBe("ACCEPTED");
    await run(() => runHrExitDeactivation(midnight, { reconcile: false }));
    expect((await exitRow(plainExit)).status).toBe("COMPLETED");
  });
});
