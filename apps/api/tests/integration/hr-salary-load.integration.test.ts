/**
 * A month of 2,000 people on a real database: time and memory of the calculation, the sending, the approval and the first page.
 * Only with HR_SALARY_LOAD=<people>, because it takes minutes. Invented people and EXAMPLE rules.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { clearRules, COMPANY_ENTRIES, lockMonth, payRecord, personEntry, SALARY_TABLES, seedRules } from "../helpers/hr-salary-world.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/notify.service.js", async (original) => ({ ...(await original<object>()), dispatchNotification: async () => undefined }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [], isPlanningCapabilityAllowed: async () => true }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), isHrmsModuleOn: async () => true, assertHrmsModuleEnabled: async () => undefined }));
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));
const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const access = await import("../../src/services/hr-salary/access.js");
const setup = await import("../../src/services/hr-salary/setup.js");
const runs = await import("../../src/services/hr-salary/runs.js");
const views = await import("../../src/services/hr-salary/run-views.js");

const PEOPLE = Number(process.env.HR_SALARY_LOAD ?? 0);
const MONTHS = ["2026-04", "2026-05"];
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const staff = Array.from({ length: PEOPLE }, () => randomUUID());
const [root, setA, setB, prep, appr] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-salary-load");
const actor = (id: string, role = "EMPLOYEE") => ({ id, role, permissions: [], ip: "127.0.0.1" });
const parts = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

describe.skipIf(PEOPLE === 0)("a month of many people", () => {
  beforeAll(async () => {
    expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
    tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
    const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
    putBack = await setAsideAccounts(tenant);
    await seedRules();
    const user = (id: string, role = "EMPLOYEE") => ({ id, name: `Load ${id.slice(0, 8)}`, email: `${id}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE" as const, roleId: roles.get(role)!, joinDate: new Date("2020-01-01") });
    await tenant.user.createMany({ data: [user(root, "SUPER_ADMIN"), ...[setA, setB, prep, appr].map((id) => user(id))] });
    for (const group of parts(staff, 500)) {
      await tenant.user.createMany({ data: group.map((id) => user(id)) });
      await tenant.employeeProfile.createMany({ data: group.map((userId) => ({ userId, panEnc: "sealed-for-the-test", bankAccountIdx: `bank-${userId}` })) });
      await run(() => tenant.hrPayRecord.createMany({ data: group.map((id, i) => payRecord(id, "2026-01-01", { Basic: 240_000 + (i % 200) * 6_000, "House rent": 120_000, Special: 96_000 })) }));
    }
    await run(() => access.saveSalaryAccess(actor(root, "SUPER_ADMIN"), { version: 0, prepareIds: [prep], approveIds: [appr], setupIds: [setA, setB], viewIds: [], proofIds: [], fileIds: [], keepYears: 8, peopleSeeOwn: false }));
    const said: string[] = [];
    // Meanwhile both sign in again and again: how long does the longest of those writes to their own row wait?
    const measured = async (name: string, who: string, work: () => Promise<unknown>) => {
      let [busy, longest] = [true, 0];
      const signIns = (async () => {
        while (busy) {
          const at = performance.now();
          await tenant.user.update({ where: { id: who }, data: { lastLoginAt: new Date() }, select: { id: true } });
          longest = Math.max(longest, performance.now() - at);
          await new Promise((r) => setTimeout(r, 5));
        }
      })();
      const at = performance.now();
      await run(work);
      const took = performance.now() - at;
      busy = false;
      await signIns;
      said.push(`${name}: ${took.toFixed(0)} ms, longest sign-in of the same person ${longest.toFixed(0)} ms`);
    };
    for (const group of [COMPANY_ENTRIES as object[], ...parts(staff.map((id) => personEntry(id)), 500)]) {
      await measured(`${group.length} entries entered`, setA, () => setup.proposeSalaryEntries(actor(setA), { entries: group }));
      const ids = (await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" }, select: { id: true } })).map((r) => r.id);
      await measured(`${group.length} entries approved`, setB, () => setup.decideSalaryEntries(actor(setB), { ids, decision: "APPROVE", note: "" }));
    }
    process.stdout.write(`\n[load] set-up\n${said.join("\n")}\n`);
    for (const month of MONTHS) await lockMonth(tenant, month, staff.map((userId, i) => ({ userId, absent: i % 10 === 0 ? [`${month}-05`] : [] })));
  }, 900_000);
  afterAll(async () => {
    if (!tenant) return;
    for (const model of [...SALARY_TABLES, "hrPayRecord", "payrollMonthLock", "payrollMonthSnapshot"] as const) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
    await clearRules();
    const ids = [root, setA, setB, prep, appr, ...staff];
    await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr.salary" } } });
    for (const group of parts(ids, 500)) {
      await tenant.employeeProfile.deleteMany({ where: { userId: { in: group } } });
      await tenant.user.deleteMany({ where: { id: { in: group } } });
    }
    await putBack();
    await tenant.$disconnect();
  }, 300_000);

  it("is worked out, sent, approved and shown in reasonable time and memory", async () => {
    const said: string[] = [];
    let peak = 0;
    const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 50);
    let lag = 0;
    let last = performance.now();
    const beat = setInterval(() => { const now = performance.now(); lag = Math.max(lag, now - last - 20); last = now; }, 20);
    const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      global.gc?.();
      const base = process.memoryUsage().rss;
      [peak, lag, last] = [base, 0, performance.now()];
      const at = performance.now();
      const out = await fn();
      said.push(`${name}: ${((performance.now() - at) / 1000).toFixed(1)} s, memory +${Math.round((peak - base) / 1048576)} MB (at most ${Math.round(peak / 1048576)} MB), longest block ${Math.round(lag)} ms`);
      return out;
    };
    for (const month of MONTHS) {
      const { id } = await run(() => runs.startSalaryRun(actor(prep), { month }));
      let v = await timed(`${month} calculation`, async () => {
        await run(async () => runs.calculateSalaryRun(actor(prep), id, { seen: (await views.runView(actor(prep), id)).seen }));
        while (later.list.length > 0) await run(() => Promise.all(later.list.splice(0)));
        return run(() => views.getSalaryRun(actor(prep), id));
      });
      expect(v).toMatchObject({ state: "READY", counts: { OK: PEOPLE, REFUSED: 0 }, blockers: [] });
      await timed(`${month} first page`, () => run(() => views.listSalaryRunPeople(actor(prep), id, {})));
      v = await timed(`${month} sending`, () => run(() => runs.sendSalaryRun(actor(prep), id, { seen: v.seen, fingerprint: v.fingerprint })));
      v = await timed(`${month} approval`, () => run(() => runs.approveSalaryRun(actor(appr), id, { seen: v.seen, fingerprint: v.fingerprint })));
      expect(v.state).toBe("APPROVED");
      while (later.list.length > 0) await run(() => Promise.all(later.list.splice(0)));
    }
    clearInterval(watch);
    clearInterval(beat);
    process.stdout.write(`\n[load] ${PEOPLE} people\n${said.join("\n")}\n`);
  }, 900_000);
});
