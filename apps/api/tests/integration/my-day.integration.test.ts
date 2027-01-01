/**
 * The person's own day on the phone Home against REAL MySQL/MariaDB, over the real route: two people of one day get two designs,
 * neither hears of the other, nothing holds a year of birth, and wishes are counted. Invented people only.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { MyDay } from "@timesheet/shared";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), isPlanningCapabilityAllowed: async () => true, getSubModuleDenies: async () => [] }));
vi.mock("../../src/services/org-status.service.js", async (original) => ({ ...(await original<object>()), getOrgStatus: async () => "ACTIVE" }));
vi.mock("../../src/services/maintenance.service.js", async (original) => ({ ...(await original<object>()), isMaintenanceActive: async () => false }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { attendanceRouter } = await import("../../src/controllers/attendance.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { signAccessToken } = await import("../../src/utils/security.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const DAY = 86_400_000;
// The route takes the server's own day, so the people's days are today's.
const now = new Date();
const monthDay = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
const born = new Date(`1992-${monthDay}T00:00:00Z`);
const joined = new Date(`${now.getFullYear() - 5}-${monthDay}T00:00:00Z`);
const today = `${now.getFullYear()}-${monthDay}`;

let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
const undo: Array<() => Promise<unknown>> = [];
const ids: Record<string, string> = {};
const sessions: Record<string, string> = {};

const web = express();
web.use((_req, res, next) => void runInTenant(tenant, () => new Promise<void>((done) => { res.once("close", done); next(); }), ORG, "my-day-integration"));
web.use("/api/attendance", attendanceRouter);
web.use(errorHandler);
const myDay = async (who: string): Promise<MyDay> => (await request(web).get("/api/attendance/celebrations/my-day").set("Authorization", `Bearer ${signAccessToken(ids[who], sessions[who], ORG)}`).expect(200)).body;

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  putBack = await setAsideAccounts(tenant);
  const s = await tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, update: {}, create: { id: "global" } });
  const { attendanceEnabled, celebrationsEnabled, ownDayWelcomeEnabled, holidayWelcomeEnabled } = s;
  undo.push(() => tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { attendanceEnabled, celebrationsEnabled, ownDayWelcomeEnabled, holidayWelcomeEnabled } }));
  await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { attendanceEnabled: true, celebrationsEnabled: true, ownDayWelcomeEnabled: true, holidayWelcomeEnabled: false } });
  const role = (await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } })).id;
  const people = { asha: { dateOfBirth: born }, bala: { dateOfBirth: born, joinDate: joined }, chen: {} };
  for (const [key, extra] of Object.entries(people)) {
    ids[key] = (await tenant.user.create({ data: { name: `Myday ${key} Test`, email: `myday-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role, ...extra }, select: { id: true } })).id;
    sessions[key] = (await tenant.session.create({ data: { userId: ids[key], refreshHash: "not-a-real-hash", expiresAt: new Date(Date.now() + DAY) }, select: { id: true } })).id;
  }
  await tenant.celebrationWish.create({ data: { celebrantId: ids.asha, kind: "BIRTHDAY", date: new Date(`${today}T00:00:00Z`), authorId: ids.chen, body: "Have a good one" } });
});
afterAll(async () => {
  const mine = { in: Object.values(ids) };
  await tenant.celebrationWish.deleteMany({ where: { celebrantId: mine } });
  await tenant.user.deleteMany({ where: { id: mine } });
  for (const step of undo.reverse()) await step();
  await putBack();
  await tenant.$disconnect();
});

describe("GET /attendance/celebrations/my-day", () => {
  it("answers each person with their own day only, in designs nobody else of that day has", async () => {
    const [asha, bala, chen] = [await myDay("asha"), await myDay("bala"), await myDay("chen")];
    expect(chen).toEqual({ date: today, own: [], holiday: null });
    expect(asha.own.map((o) => [o.kind, o.wishCount])).toEqual([["BIRTHDAY", 1]]);
    expect(bala.own.map((o) => [o.kind, o.years, o.wishCount])).toEqual([["BIRTHDAY", undefined, 0], ["ANNIVERSARY", 5, 0]]);
    const designs = [asha.own[0], ...bala.own].map((o) => o.design);
    expect(designs[1]).not.toBe(designs[0]);
    expect(designs[2]).not.toBe(designs[1]);
    const text = JSON.stringify([asha, bala]);
    expect(text).not.toContain("1992");
    expect(JSON.stringify(asha)).not.toContain("bala");
    expect(await myDay("asha")).toEqual(asha);
  });

  it("says nothing to somebody who opted out, or while celebrations are off", async () => {
    await tenant.user.update({ where: { id: ids.asha }, data: { celebrationsOptOut: true } });
    expect((await myDay("asha")).own).toEqual([]);
    await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { celebrationsEnabled: false } });
    expect((await myDay("bala")).own).toEqual([]);
  });
});
