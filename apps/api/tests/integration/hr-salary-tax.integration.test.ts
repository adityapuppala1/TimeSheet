/**
 * Income tax through the year against REAL MySQL/MariaDB: choice of regime, declarations, proofs and their checking. Invented people and
 * EXAMPLE rules, not legal advice. Expected taxes are worked out by hand beside each test:
 *
 *   Ana has 12,00,000 a year, Karnataka's professional tax 2,500.
 *   NEW   11,25,000: the rebate takes the whole tax.
 *   OLD   12,00,000 - 50,000 - 2,500 = 11,47,500: 1,12,500 + 44,250 = 1,56,750, with 4% cess 1,63,020. A twelfth: 13,585.
 *   OLD with savings at the limit of 1,50,000: 9,97,500: 12,500 + 99,500 = 1,12,000, with cess 1,16,480. A twelfth: 9,707.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import type { HrSalaryMyTax, HrSalaryRunView } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { clearRules, COMPANY_ENTRIES, lockMonth, payRecord, personEntry, SALARY_TABLES, seedRules, type SeedRow } from "../helpers/hr-salary-world.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string; link: string }> }));
vi.mock("../../src/services/notify.service.js", async (original) => ({ ...(await original<object>()), dispatchNotification: async (n: (typeof sent.list)[number]) => void sent.list.push(n) }));
const off = vi.hoisted(() => ({ on: true }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), isHrmsModuleOn: async () => off.on, getHrmsStatus: async () => ({ enabled: {}, entitled: {}, documentStorageMb: 100 }), assertHrmsModuleEnabled: async () => { if (!off.on) throw new (await import("../../src/middleware/error.js")).AppError(403, "off", { code: "HRMS_MODULE_OFF" }); } }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
const scan = vi.hoisted(() => ({ dirty: false, seen: 0 }));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => { scan.seen += 1; if (scan.dirty) throw new Error("A virus was found"); } }));
vi.mock("../../src/services/storage-quota.service.js", async (original) => ({ ...(await original<object>()), holdStorage: async () => ({ settle: async () => undefined, release: async () => undefined }) }));
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));
const clock = vi.hoisted(() => ({ day: "2026-06-15" }));
vi.mock("../../src/services/hr-positions/position-shared.js", async (original) => ({ ...(await original<object>()), hrToday: () => new Date(`${clock.day}T00:00:00.000Z`) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { controlPrisma } = await import("../../src/config/control-prisma.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");
const { requireAuth } = await import("../../src/middleware/auth.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { signAccessToken } = await import("../../src/utils/security.js");
const { hrChecklistToday } = await import("../../src/services/hr-checklists/run-views.js");
const { hrSalaryRouter } = await import("../../src/controllers/hr-salary.controller.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { HR_CIPHER_COLUMNS, rekeyHrData } = await import("../../src/services/hr-rekey.service.js");
const access = await import("../../src/services/hr-salary/access.js");
const setup = await import("../../src/services/hr-salary/setup.js");
const runs = await import("../../src/services/hr-salary/runs.js");
const views = await import("../../src/services/hr-salary/run-views.js");
const tax = await import("../../src/services/hr-salary/my-tax.js");
const desk = await import("../../src/services/hr-salary/tax-desk.js");
const files = await import("../../src/services/hr-salary/tax-files.js");
const pick = await import("../../src/services/hr-salary/pick.js");
const { compareTaxRegimes } = await import("../../src/services/hr-salary/tax-compare.js");
const subject = await import("../../src/services/hr-salary/subject-record.js");
const yearData = await import("../../src/services/hr-salary/year-data.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const YEAR = "2026-04";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<</Type/Catalog>>\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
let tenant: PrismaClient;
let dir = "";
let putBack: () => Promise<void> = async () => undefined;
const who = { root: "", hal: "", man: "", setA: "", setB: "", prep: "", appr: "", appr2: "", view: "", chk: "", chk2: "", ana: "", ben: "", ext: "" };
type Who = keyof typeof who;
const ROLES: Partial<Record<Who, string>> = { root: "SUPER_ADMIN", hal: "HR_ADMIN", man: "MANAGER" };
const as = (key: Who, permissions: string[] = []) => ({ id: who[key], role: ROLES[key] ?? "EMPLOYEE", permissions, ip: "127.0.0.1" });
const run = async <T>(fn: () => Promise<T>, org = ORG) => {
  try {
    return await runInTenant(tenant, fn, org, "hr-salary-tax");
  } finally {
    while (later.list.length > 0) await runInTenant(tenant, () => Promise.all(later.list.splice(0)), org, "hr-salary-tax");
  }
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code ?? String(e));
const told = async (p: Promise<unknown>) => p.then(() => "allowed", (e: Error) => e.message);

const entries = async (list: unknown[]) => {
  await run(() => setup.proposeSalaryEntries(as("setA"), { entries: list }));
  const ids = (await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" }, select: { id: true } })).map((r) => r.id);
  await run(() => setup.decideSalaryEntries(as("setB"), { ids, decision: "APPROVE", note: "" }));
};
const STAFF: Who[] = ["ana", "ben", "chk"];
const lock = (month: string, over: Partial<Record<Who, Partial<SeedRow>>> = {}) => lockMonth(tenant, month, STAFF.map((k) => ({ userId: who[k], ...over[k] })));
const days = (provenFrom = "01", lastChangeDay = "01-15") => ({ kind: "POLICY", policy: "TAX_DECLARATIONS", fromMonth: YEAR, values: { lastChangeDay, provenFrom } });

/* The runs */
const get = (id: string) => run(() => views.getSalaryRun(as("prep"), id));
const worked = async (id: string) => {
  await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
  return get(id);
};
const started = async (month = YEAR) => worked((await run(() => runs.startSalaryRun(as("prep"), { month }))).id);
const send = (v: HrSalaryRunView) => run(() => runs.sendSalaryRun(as("prep"), v.id, { seen: v.seen, fingerprint: v.fingerprint }));
const approve = (v: HrSalaryRunView, key: Who = "appr", permissions: string[] = []) => run(() => runs.approveSalaryRun(as(key, permissions), v.id, { seen: v.seen, fingerprint: v.fingerprint }));
const resultOf = (id: string, key: Who = "ana") => run(() => views.getSalaryRunPerson(as("view"), id, who[key]));
const taxIn = async (id: string, key: Who = "ana") => (await resultOf(id, key)).figures!.deductions.find((l) => l.code === "INCOME_TAX")?.amount ?? "0.00";

/* The person */
const page = (key: Who = "ana", year?: string) => run(() => tax.getMyTax(as(key), year));
const seenOf = async (key: Who = "ana") => (await page(key)).seen;
const choose = async (regime: "NEW" | "OLD", key: Who = "ana") => run(async () => tax.chooseTaxRegime(as(key), { year: YEAR, seen: (await tax.getMyTax(as(key))).seen, regime }));
type Claim = { id: string | null; code: string; amount: string; note: string; landlord: { name: string; pan: string | null; address: string } | null };
const claim = (code: string, amount: string, over: Partial<Claim> = {}): Claim => ({ id: null, code, amount, note: "", landlord: null, ...over });
const job = (over: object = {}) => ({ id: null, employer: "Example Mills", from: "2026-04-01", to: "2026-04-10", taxable: "1200000", professionalTax: "0", taxDeducted: "50000", ...over });
const declare = async (claims: Claim[], previous: object[] = [], key: Who = "ana") => run(async () => tax.saveTaxDeclaration(as(key), { year: YEAR, seen: (await tax.getMyTax(as(key))).seen, claims, previous }));
const keep = (v: HrSalaryMyTax): Claim[] => v.claims.map((c) => ({ id: c.id, code: c.code, amount: c.declared, note: c.note, landlord: c.landlord }));
const prove = async (itemId: string, key: Who = "ana", name = "receipt.pdf") => run(async () => tax.addTaxProof(as(key), { year: YEAR, seen: (await tax.getMyTax(as(key))).seen, itemId }, { buffer: Buffer.from(PDF), originalName: name }));
/** Ana's old regime with savings, and a proof. */
const savings = async (amount = "200000", key: Who = "ana") => {
  await choose("OLD", key);
  const v = await declare([claim("SAVINGS", amount)], [], key);
  return prove(v.claims[0]!.id, key);
};
const declarationOf = async (key: Who = "ana") => (await tenant.hrSalaryDeclaration.findUniqueOrThrow({ where: { userId_taxYear: { userId: who[key], taxYear: YEAR } } })).id;
const decide = async (itemId: string, input: object, by: Who = "chk", about: Who = "ana") => {
  const id = await declarationOf(about);
  return run(async () => desk.decideTaxDeclaration(as(by), id, { seen: (await tenant.hrSalaryDeclaration.findUniqueOrThrow({ where: { id } })).version, itemId, ...input }));
};
const seeOwn = (on = true) => tenant.hrSalarySettings.updateMany({ data: { peopleSeeOwn: on } });
const audits = (action: string) => tenant.auditLog.findMany({ where: { action: `hr.salary_${action}` } });

const clear = async () => {
  for (const model of [...SALARY_TABLES, "hrPayRecord", "payrollMonthLock", "payrollMonthSnapshot"] as const) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
};
beforeAll(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.CONTROL_DATABASE_URL]) expect(new URL(url ?? "").pathname).toMatch(/_test$/);
  dir = await mkdtemp(path.join(os.tmpdir(), "hr-salary-tax-"));
  setHrDocumentsDirForTests(dir);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  for (const key of Object.keys(who) as Who[]) {
    who[key] = (await tenant.user.create({ data: { name: `Tax ${key} Test`, email: `hr-tax-${key}-${RUN}@integration.test`, employeeCode: `T-${key}-${RUN}`.slice(0, 20), passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get(ROLES[key] ?? "EMPLOYEE")!, accountType: key === "ext" ? "EXTERNAL" : "EMPLOYEE", joinDate: new Date("2020-01-01"), dateOfBirth: new Date("1990-01-01") }, select: { id: true } })).id;
    await tenant.employeeProfile.create({ data: { userId: who[key], panEnc: "sealed-for-the-test", bankAccountIdx: `bank-${key}` }, select: { userId: true } });
  }
});
beforeEach(async () => {
  await clear();
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr." } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { status: "ACTIVE", lastWorkingDate: null, deletedAt: null } });
  await seedRules();
  Object.assign(off, { on: true });
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir);
  Object.assign(scan, { dirty: false, seen: 0 });
  clock.day = "2026-06-15";
  const lists = { version: 0, prepareIds: [who.prep], approveIds: [who.appr, who.appr2], setupIds: [who.setA, who.setB], viewIds: [who.view], proofIds: [who.chk, who.chk2], fileIds: [], keepYears: null, peopleSeeOwn: false };
  await run(() => access.saveSalaryAccess(as("root"), lists));
  for (const key of STAFF) await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who[key], "2026-01-01", { Basic: 600_000, "House rent": 300_000, Special: 300_000 }), select: { id: true } })));
  await entries([...COMPANY_ENTRIES, days(), ...STAFF.map((k) => personEntry(who[k]))]);
  await lock(YEAR);
  sent.list.length = 0;
});
afterAll(async () => {
  const ids = Object.values(who);
  await clear();
  await clearRules();
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { action: { startsWith: "hr.salary_" } }] } });
  await tenant.employeeProfile.deleteMany({ where: { userId: { in: ids } } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
  await putBack();
  await tenant.$disconnect();
  setHrDocumentsDirForTests(null as never);
  await rm(dir, { recursive: true, force: true });
});

describe("the regime", () => {
  it("is the new one until the person chooses, with the day of the choice, and a run uses the choice", async () => {
    expect(await page()).toMatchObject({ year: YEAR, seen: 0, regime: "NEW", chosenOn: null, open: true, lastDay: "2027-01-15", provenFrom: "2027-01", claims: [], previous: [], regimes: ["NEW", "OLD"], notChecked: null });
    const v = await started();
    expect(await taxIn(v.id)).toBe("0.00");
    const chosen = await choose("OLD");
    expect(chosen).toMatchObject({ regime: "OLD", seen: 1, chosenOn: hrChecklistToday() });
    const again = await worked(v.id);
    expect([await taxIn(again.id), await taxIn(again.id, "ben")]).toEqual(["13585.00", "0.00"]);
    expect((await resultOf(again.id)).figures!.taxBasis).toBe("Old regime, without any claims.");
    // Every choice stays on record; one counts.
    await choose("NEW");
    expect((await tenant.hrSalaryTaxChoice.findMany({ orderBy: { chosenAt: "asc" } })).map((c) => [c.regime, c.liveKey !== null])).toEqual([["OLD", false], ["NEW", true]]);
  });

  it("can't be one whose rules are not approved, or that doesn't name a claim", async () => {
    await declare([claim("SAVINGS", "1000")]);
    const old = await controlPrisma.payrollRule.findFirstOrThrow({ where: { kind: "INCOME_TAX", scope: "IN/OLD" } });
    const values = old.values as { claims: Array<{ code: string }> };
    await controlPrisma.payrollRule.update({ where: { id: old.id }, data: { values: { ...values, claims: values.claims.filter((c) => c.code !== "SAVINGS") } as object } });
    expect(await told(choose("OLD"))).toContain("don't name: Savings");
    await controlPrisma.payrollRule.delete({ where: { id: old.id } });
    expect(await told(choose("OLD"))).toContain("not approved for this tax year");
    expect(await refusal(declare([claim("MADE_UP", "1000")]))).toBe("HR_SALARY_STATE");
    expect((await page()).regimes).toEqual(["NEW"]);
  });

  it("the old one needs a date of birth: without it the person is refused by name, never guessed", async () => {
    await choose("OLD");
    await tenant.user.update({ where: { id: who.ana }, data: { dateOfBirth: null } });
    expect((await started()).refused).toMatchObject([{ userId: who.ana, code: "NO_BIRTH_DATE" }]);
    // 60 by the end of the tax year: 11,47,500 is 10,000 + 1,00,000 + 44,250 = 1,54,250, with cess 1,60,420. A twelfth: 13,368.33.
    await tenant.user.update({ where: { id: who.ana }, data: { dateOfBirth: new Date("1967-03-31") } });
    const [r] = await tenant.hrSalaryRun.findMany();
    await worked(r!.id);
    expect(await taxIn(r!.id)).toBe("13368.00");
    // One day younger.
    await tenant.user.update({ where: { id: who.ana }, data: { dateOfBirth: new Date("1967-04-02") } });
    await worked(r!.id);
    expect(await taxIn(r!.id)).toBe("13585.00");
    await tenant.user.update({ where: { id: who.ana }, data: { dateOfBirth: new Date("1990-01-01") } });
  });

  it("a change counts from the next run, which catches up; the approved month stays", async () => {
    const april = await approve(await send(await started()));
    const before = JSON.stringify(await resultOf(april.id));
    await choose("OLD");
    expect(JSON.stringify(await resultOf(april.id))).toBe(before);
    expect(await get(april.id)).toMatchObject({ state: "APPROVED" });
    await lock("2026-05");
    // 1,63,020 over the eleven months left.
    expect(await taxIn((await started("2026-05")).id)).toBe("14820.00");
  });
});

describe("a declaration", () => {
  it("is closed until the days are set: everybody in the new regime, as before", async () => {
    await tenant.hrSalaryEntry.deleteMany({ where: { subject: "TAX_DECLARATIONS" } });
    expect(await page()).toMatchObject({ open: false, closedReason: "Your company has not opened tax declarations.", lastDay: null });
    expect(await refusal(choose("OLD"))).toBe("HR_SALARY_STATE");
    expect(await refusal(declare([claim("SAVINGS", "1000")]))).toBe("HR_SALARY_STATE");
    expect(await started()).toMatchObject({ state: "READY", blockers: [], counts: { OK: 3 } });
  });

  it("counts as declared up to the limit of the entry, and once decided as decided", async () => {
    const v = await savings();
    const r = await started();
    expect([await taxIn(r.id), (await resultOf(r.id)).figures!.taxBasis]).toEqual(["9707.00", "Old regime, with the claims in the sums below."]);
    // 1,00,000 accepted: 10,47,500: 1,12,500 + 14,250 = 1,26,750, with cess 1,31,820. A twelfth: 10,985.
    const after = await decide(v.claims[0]!.id, { decision: "PART", amount: "100000", reason: "One receipt is missing" });
    expect(after.claims[0]).toMatchObject({ state: "PARTLY", declared: "200000.00", accepted: "100000.00", reason: "One receipt is missing" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("10985.00");
    await decide(v.claims[0]!.id, { decision: "REFUSE", reason: "Another year" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("13585.00");
    await decide(v.claims[0]!.id, { decision: "ACCEPT" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("9707.00");
  });

  it("from the month that is set only an accepted claim counts, and the run says that one waits", async () => {
    await entries([days("04")]);
    const v = await savings();
    const r = await started();
    expect(await taxIn(r.id)).toBe("13585.00");
    expect((await run(() => views.listSalaryRunPeople(as("view"), r.id, {}))).items.find((p) => p.userId === who.ana)!.flags).toContain("CLAIMS_WAIT");
    await decide(v.claims[0]!.id, { decision: "ACCEPT" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("9707.00");
  });

  it("the last pay of somebody who leaves counts only what was accepted", async () => {
    await savings();
    await lock(YEAR, { ana: { lastWorkingDate: "2026-04-30" } });
    // Only April: 1,00,000 is below every slab, so the flag is what tells.
    const r = await started();
    expect((await run(() => views.listSalaryRunPeople(as("view"), r.id, {}))).items.find((p) => p.userId === who.ana)!.flags).toContain("CLAIMS_WAIT");
  });

  it("house rent counts only as an amount a professional has confirmed", async () => {
    const home = { name: "Made-up Landlord", pan: "ABCDE1234F", address: "1 Example Road" };
    await choose("OLD");
    expect(await refusal(declare([claim("HOUSE_RENT", "150000")]))).toBe("HR_SALARY_INVALID");
    expect(await refusal(declare([claim("SAVINGS", "1", { landlord: home })]))).toBe("HR_SALARY_INVALID");
    const v = await declare([claim("HOUSE_RENT", "200000", { landlord: home })]);
    expect(v.claims[0]).toMatchObject({ confirmedOnly: true, landlord: home });
    const id = v.claims[0]!.id;
    await prove(id);
    const r = await started();
    expect(await taxIn(r.id)).toBe("13585.00");
    expect(await refusal(decide(id, { decision: "ACCEPT" }))).toBe("HR_SALARY_STATE");
    expect(await refusal(decide(id, { decision: "PART", amount: "1", reason: "x" }))).toBe("HR_SALARY_STATE");
    expect(await refusal(decide(id, { decision: "CONFIRM", amount: "200001", confirmedBy: "Test Professional", reason: "" }))).toBe("HR_SALARY_INVALID");
    await decide(id, { decision: "CONFIRM", amount: "150000", confirmedBy: "Test Professional", reason: "" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("9707.00");
    expect((await page()).claims[0]).toMatchObject({ state: "ACCEPTED", accepted: "150000.00", confirmedBy: "Test Professional" });
  });

  it("an earlier employer: the salary always counts, the tax taken there until it is refused", async () => {
    // New: 24,00,000 - 75,000 = 23,25,000: 2,00,000 + 81,250 = 2,81,250, with cess 2,92,500. Less 50,000 a twelfth is 20,208.33; without it 24,375.
    const v = await declare([], [job()]);
    const r = await started();
    expect([await taxIn(r.id), (await resultOf(r.id)).figures!.taxBasis]).toEqual(["20208.00", "New regime, without any claims. An earlier employer of this tax year is part of it."]);
    const id = v.previous[0]!.id;
    expect(await refusal(decide(id, { decision: "ACCEPT" }))).toBe("HR_SALARY_STATE");
    expect(await refusal(decide(id, { decision: "PART", amount: "1", reason: "x" }))).toBe("HR_SALARY_INVALID");
    await decide(id, { decision: "REFUSE", reason: "No statement of the tax" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("24375.00");
    // A new proof doesn't undo the refusal. A decision does.
    await prove(id);
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("24375.00");
    await decide(id, { decision: "ACCEPT" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("20208.00");
    expect(await refusal(declare([], [job({ from: "2026-03-01" })]))).toBe("HR_SALARY_INVALID");
  });

  it("another amount is a new line that nobody has checked; an unchanged line and a new note keep the decision; a line that is left out is withdrawn", async () => {
    let v = await savings();
    await decide(v.claims[0]!.id, { decision: "PART", amount: "100000", reason: "Half" });
    v = await page();
    v = await declare([{ ...keep(v)[0]!, note: "See page 2" }]);
    expect(v.claims[0]).toMatchObject({ state: "PARTLY", accepted: "100000.00", note: "See page 2" });
    v = await declare([{ ...keep(v)[0]!, amount: "120000" }]);
    expect(v.claims[0]).toMatchObject({ state: "WAITING", accepted: null, reason: "", decidedAt: null });
    expect(v.claims[0]!.proofs).toEqual([]);
    await prove(v.claims[0]!.id);
    expect((await declare([])).claims).toEqual([]);
    const lines = await tenant.hrSalaryClaim.findMany({ orderBy: { createdAt: "asc" } });
    expect(lines.map((c) => [c.state, c.withdrawnAt !== null])).toEqual([["PARTLY", true], ["WAITING", true]]);
    // Nobody ever relied on the second one, so its proof goes. The one with a decision stays.
    expect((await tenant.hrSalaryProof.findMany({ where: { shreddedAt: null } })).map((p) => p.itemId)).toEqual([lines[0]!.id]);
    expect(await refusal(declare([{ ...claim("SAVINGS", "1"), id: v.claims[0]!.id }]))).toBe("HR_SALARY_INVALID");
  });

  it("can't be changed after the last day, unless a checker opens it for that person; never after the last run of the year", async () => {
    const v = await savings();
    clock.day = "2027-01-15";
    await choose("NEW");
    clock.day = "2027-01-16";
    expect(await page()).toMatchObject({ open: false, closedReason: expect.stringContaining("15 January 2027") });
    expect(await refusal(choose("OLD"))).toBe("HR_SALARY_STATE");
    expect(await refusal(prove(v.claims[0]!.id))).toBe("HR_SALARY_STATE");
    const open = (over: object = {}, by: Who = "chk") => run(() => desk.openTaxDeclaration(as(by), { userId: who.ana, year: YEAR, until: "2027-02-10", ...over }));
    expect(await refusal(open({ until: "2027-04-01" }))).toBe("HR_SALARY_INVALID");
    expect(await refusal(open({ userId: who.ext }))).toBe("HR_SALARY_INVALID");
    expect(await refusal(open({ userId: who.chk }))).toBe("HR_SALARY_OWN");
    expect(await open()).toMatchObject({ openUntil: "2027-02-10" });
    clock.day = "2027-02-10";
    await choose("OLD");
    expect(await refusal(choose("OLD", "ben"))).toBe("HR_SALARY_STATE");
    clock.day = "2027-02-11";
    expect(await refusal(choose("NEW"))).toBe("HR_SALARY_STATE");
    // Checking goes on until the last run of the year is approved.
    await decide(v.claims[0]!.id, { decision: "PART", amount: "5", reason: "x" });
    await tenant.hrSalaryRun.create({ data: { month: "2027-03", state: "APPROVED", startedById: who.prep, touchedIds: [], payBy: [], ruleIds: [] }, select: { id: true } });
    expect(await refusal(decide(v.claims[0]!.id, { decision: "ACCEPT" }))).toBe("HR_SALARY_STATE");
  });
});

describe("a run beside a declaration", () => {
  it("is out of date after every change, and the approval sees it", async () => {
    const steps: Array<() => Promise<unknown>> = [
      () => choose("OLD"),
      () => declare([claim("SAVINGS", "200000")]),
      async () => prove((await page()).claims[0]!.id),
      async () => decide((await page()).claims[0]!.id, { decision: "ACCEPT" }),
      async () => declare(keep(await page()), [job()])
    ];
    let v = await started();
    for (const [i, step] of steps.entries()) {
      const waiting = await send(v);
      expect(waiting, String(i)).toMatchObject({ state: "SENT", outOfDate: false });
      await step();
      expect(await refusal(approve(waiting, "appr2")), String(i)).not.toBe("allowed");
      expect(await get(v.id), String(i)).toMatchObject({ state: "READY", outOfDate: true });
      v = await worked(v.id);
    }
    expect(await approve(await send(v), "appr2")).toMatchObject({ state: "APPROVED" });
  });

  it("a change that comes while the run is being approved is waited for", async () => {
    await savings();
    const id = await declarationOf();
    const waiting = await send(await started());
    let approval: Promise<string> = Promise.resolve("");
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrSalaryDeclaration\` WHERE id = ${id} FOR UPDATE`;
      approval = refusal(approve(waiting));
      await new Promise((resolve) => setTimeout(resolve, 900));
      await tx.hrSalaryDeclaration.update({ where: { id }, data: { version: { increment: 1 } }, select: { id: true } });
    }, { timeout: 20_000 });
    expect(await approval).not.toBe("allowed");
    expect(await get(waiting.id)).toMatchObject({ state: "READY", outOfDate: true });
  });

  it("a change and an approval at the same moment: never an approved run on another declaration than its own", async () => {
    for (let round = 0; round < 4; round += 1) {
      await tenant.hrSalaryRun.deleteMany({});
      await choose("OLD");
      const waiting = await send(await started());
      const version = (await tenant.hrSalaryDeclaration.findFirstOrThrow({ where: { userId: who.ana } })).version;
      const [ok] = await Promise.all([refusal(approve(waiting)), refusal(run(() => tax.chooseTaxRegime(as("ana"), { year: YEAR, seen: version, regime: "NEW" })))]);
      const now = await get(waiting.id);
      if (ok === "allowed") expect([now.state, await taxIn(now.id)]).toEqual(["APPROVED", "13585.00"]);
      else expect(now).toMatchObject({ state: "READY", outOfDate: true });
      await tenant.hrSalaryMovement.deleteMany({});
    }
  });

  it("whoever accepted something that counts in it can't approve it", async () => {
    const v = await savings();
    const both = ["hr:salary:proofs"];
    const id = await declarationOf();
    await run(async () => desk.decideTaxDeclaration(as("appr", both), id, { seen: await tenant.hrSalaryDeclaration.findUniqueOrThrow({ where: { id } }).then((d) => d.version), itemId: v.claims[0]!.id, decision: "ACCEPT" }));
    const waiting = await send(await started());
    expect(await refusal(approve(waiting, "appr", both))).toBe("HR_SALARY_OWN");
    expect(await approve(waiting, "appr2")).toMatchObject({ state: "APPROVED" });
  });
});

describe("two at once", () => {
  it("the same declaration sent twice is one, and two different ones are not mixed", async () => {
    const body = { year: YEAR, seen: 0, claims: [claim("SAVINGS", "1000")], previous: [job()] };
    const twice = await Promise.all([1, 2, 3].map(() => refusal(run(() => tax.saveTaxDeclaration(as("ana"), body)))));
    expect(twice.filter((t) => t !== "allowed" && t !== "HR_REQUEST_BUSY")).toEqual([]);
    expect([await tenant.hrSalaryClaim.count(), await tenant.hrSalaryPreviousIncome.count(), await tenant.hrSalaryDeclaration.count()]).toEqual([1, 1, 1]);
    const seen = await seenOf();
    const other = (amount: string) => refusal(run(() => tax.saveTaxDeclaration(as("ana"), { year: YEAR, seen, claims: [claim("SAVINGS", amount)], previous: [] })));
    const results = await Promise.all([other("2000"), other("3000")]);
    expect(results.filter((t) => t === "allowed")).toHaveLength(1);
    expect((await page()).claims).toHaveLength(1);
  });

  it("two checkers: one decides, the other is told that it changed", async () => {
    const v = await savings();
    const id = await declarationOf();
    const seen = (await tenant.hrSalaryDeclaration.findUniqueOrThrow({ where: { id } })).version;
    const by = (key: Who, input: object) => refusal(run(() => desk.decideTaxDeclaration(as(key), id, { seen, itemId: v.claims[0]!.id, ...input })));
    const results = await Promise.all([by("chk", { decision: "ACCEPT" }), by("chk2", { decision: "REFUSE", reason: "No" })]);
    expect(results.filter((r) => r === "allowed")).toHaveLength(1);
    expect(["HR_SALARY_CHANGED", "HR_REQUEST_BUSY"]).toContain(results.find((r) => r !== "allowed"));
    expect(await audits("claim_decided")).toHaveLength(1);
    // The one who decided sends it again: nothing changes.
    const first = results[0] === "allowed" ? (["chk", { decision: "ACCEPT" }] as const) : (["chk2", { decision: "REFUSE", reason: "No" }] as const);
    expect(await by(...first)).toBe("allowed");
    expect(await audits("claim_decided")).toHaveLength(1);
  });

  it("the person changes a line while it is being decided: the decision isn't put on another amount", async () => {
    const v = await savings("100000");
    const id = await declarationOf();
    const seen = (await tenant.hrSalaryDeclaration.findUniqueOrThrow({ where: { id } })).version;
    await declare([{ ...keep(v)[0]!, amount: "150000" }]);
    expect(await refusal(run(() => desk.decideTaxDeclaration(as("chk"), id, { seen, itemId: v.claims[0]!.id, decision: "ACCEPT" })))).toBe("HR_SALARY_CHANGED");
    expect((await page()).claims[0]).toMatchObject({ state: "WAITING", accepted: null });
  });
});

describe("proofs", () => {
  it("are scanned and stored sealed, and nothing is accepted without one", async () => {
    await choose("OLD");
    const v = await declare([claim("SAVINGS", "1000")]);
    const id = v.claims[0]!.id;
    expect(await told(decide(id, { decision: "ACCEPT" }))).toContain("There is no proof");
    scan.dirty = true;
    expect(await refusal(prove(id))).not.toBe("allowed");
    expect(await tenant.hrSalaryProof.count()).toBe(0);
    scan.dirty = false;
    const text = await refusal(run(async () => tax.addTaxProof(as("ana"), { year: YEAR, seen: await tax.getMyTax(as("ana")).then((p) => p.seen), itemId: id }, { buffer: Buffer.from("<script>"), originalName: "a.html" })));
    expect(text).toBe("HR_SUPPORT_FILE_INVALID");
    const after = await prove(id, "ana", "tax receipt.pdf");
    expect(scan.seen).toBeGreaterThan(1);
    expect(after.claims[0]!.proofs).toMatchObject([{ name: "tax receipt.pdf", mime: "application/pdf", sizeBytes: PDF.length }]);
    const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(path.join(f.parentPath, f.name)));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.includes(Buffer.from("%PDF"))).toBe(false);
    expect(sent.list.map((n) => n.userId).sort()).toEqual([who.chk, who.chk2].sort());
  });

  it("are opened by the person and by whoever checks them, and by nobody else", async () => {
    const mine = (await savings()).claims[0]!.proofs[0]!.id;
    const bens = (await savings("1000", "ben")).claims[0]!.proofs[0]!.id;
    const id = await declarationOf();
    const open = (key: Who, declaration: string, proof: string, permissions: string[] = []) => refusal(run(() => files.openTaxProof(as(key, permissions), declaration, proof)));
    const own = (key: Who, proof: string) => refusal(run(() => files.openMyTaxProof(as(key), proof)));
    expect((await run(() => files.openMyTaxProof(as("ana"), mine))).bytes.equals(PDF)).toBe(true);
    expect((await run(() => files.openTaxProof(as("chk"), id, mine))).name).toBe("receipt.pdf");
    for (const key of ["root", "hal", "man", "setA", "prep", "appr", "view", "ben"] as const) expect([await open(key, id, mine), await own(key, mine)], key).toEqual(["HR_SALARY_NOT_FOUND", "HR_SALARY_NOT_FOUND"]);
    expect(await open("prep", id, mine, ["hr:salary:prepare", "hr:salary:approve", "hr:salary:view", "hr:salary:setup", "hr:pay"])).toBe("HR_SALARY_NOT_FOUND");
    // Under another declaration, and the checker's own way to somebody else's.
    expect([await open("chk", id, bens), await own("chk", mine)]).toEqual(["HR_SALARY_NOT_FOUND", "HR_SALARY_NOT_FOUND"]);
    expect(await own("ext", mine)).toBe("NOT_AN_EMPLOYEE");
    expect((await audits("proof_opened")).map((a) => a.metadata)).toEqual([{ subjectUserId: who.ana, year: YEAR, fileId: mine }]);
    expect(await audits("own_proof_opened")).toHaveLength(1);
  });

  it("can be taken away until somebody has decided, and the bytes go", async () => {
    const v = await savings();
    const id = v.claims[0]!.proofs[0]!.id;
    const remove = async (key: Who = "ana") => refusal(run(async () => tax.removeTaxProof(as(key), id, { seen: (await tax.getMyTax(as("ana"))).seen })));
    // Also when he has a declaration of his own.
    await declare([claim("SAVINGS", "1")], [], "ben");
    expect(await remove("ben")).toBe("HR_SALARY_NOT_FOUND");
    expect(await remove()).toBe("allowed");
    expect(await refusal(run(() => files.openMyTaxProof(as("ana"), id)))).toBe("HR_SALARY_NOT_FOUND");
    await run(() => files.sweepShreddedSalaryProofs());
    expect(await tenant.hrSalaryProof.count()).toBe(0);
    expect(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())).toEqual([]);
    const next = await prove(v.claims[0]!.id);
    await decide(v.claims[0]!.id, { decision: "REFUSE", reason: "No" });
    const kept = next.claims[0]!.proofs[0]!.id;
    expect(await refusal(run(async () => tax.removeTaxProof(as("ana"), kept, { seen: (await tax.getMyTax(as("ana"))).seen })))).toBe("HR_SALARY_STATE");
  });
});

describe("whoever checks", () => {
  it("never their own, and can't open it on the desk", async () => {
    const v = await savings("1000", "chk");
    const id = await declarationOf("chk");
    expect(await refusal(decide(v.claims[0]!.id, { decision: "ACCEPT" }, "chk", "chk"))).toBe("HR_SALARY_OWN");
    expect(await refusal(run(() => desk.getTaxDeclaration(as("chk"), id)))).toBe("HR_SALARY_NOT_FOUND");
    expect(await refusal(run(() => files.openTaxProof(as("chk"), id, v.claims[0]!.proofs[0]!.id)))).toBe("HR_SALARY_NOT_FOUND");
    expect((await run(() => desk.listTaxDeclarations(as("chk"), {}))).items).toEqual([]);
    expect((await run(() => desk.listTaxDeclarations(as("chk2"), {}))).items).toMatchObject([{ person: { id: who.chk }, waiting: 1, waitingWithProof: 1 }]);
    expect(await refusal(decide(v.claims[0]!.id, { decision: "ACCEPT" }, "chk2", "chk"))).toBe("allowed");
  });

  it("sees what was declared and no result, pay or tax; the right to prepare a run doesn't open the desk", async () => {
    await savings();
    const id = await declarationOf();
    const seen = await run(() => desk.getTaxDeclaration(as("chk"), id));
    expect(Object.keys(seen).sort()).toEqual(["can", "chosenOn", "claims", "closedReason", "id", "lastDay", "notChecked", "openUntil", "person", "previous", "previousLeaving", "provenFrom", "regime", "seen", "submittedAt", "year"]);
    // Names to choose from, to open a declaration beyond the last day.
    expect((await run(() => pick.findSalaryPeople(as("chk"), { q: "Tax ana" }))).items).toEqual([{ id: who.ana, name: "Tax ana Test", employeeCode: expect.any(String), jobTitle: null }]);
    const r = await started();
    for (const read of [() => views.listSalaryRuns(as("chk"), {}), () => views.getSalaryRun(as("chk"), r.id), () => views.getSalaryRunPerson(as("chk"), r.id, who.ana)]) expect(await refusal(run(read as () => Promise<unknown>))).toBe("HR_SALARY_NOT_FOUND");
    for (const key of ["prep", "appr", "view", "setA", "root", "hal", "man", "ana"] as const) {
      const all = ["hr:salary:prepare", "hr:salary:approve", "hr:salary:view", "hr:salary:setup", "hr:pay", "hr:manage"];
      expect(await refusal(run(() => desk.listTaxDeclarations(as(key, all), {}))), key).toBe("HR_SALARY_NOT_FOUND");
      expect(await refusal(run(() => desk.getTaxDeclaration(as(key, all), id))), key).toBe("HR_SALARY_NOT_FOUND");
    }
  });
});

describe("what the desk is told", () => {
  it("the years that have a declaration of somebody else, and always the present one", async () => {
    const years = (by: Who = "chk") => run(async () => (await desk.listTaxDeclarations(as(by), {})).years);
    expect(await years()).toEqual([YEAR]);
    for (const [key, taxYear] of [["ana", "2024-04"], ["ben", "2024-04"], ["ana", "2025-04"], ["chk", "2023-04"]] as Array<[Who, string]>) await tenant.hrSalaryDeclaration.create({ data: { id: randomUUID(), userId: who[key], taxYear }, select: { id: true } });
    expect(await years()).toEqual([YEAR, "2025-04", "2024-04"]);
    // The own one of the first checker is there for the second.
    expect(await years("chk2")).toEqual([YEAR, "2025-04", "2024-04", "2023-04"]);
  });
  it("in every answer with a declaration, whether a professional has checked the calculation", async () => {
    const itemId = (await savings()).claims[0]!.id;
    const id = await declarationOf();
    const said = async () => [
      await run(() => desk.getTaxDeclaration(as("chk"), id)),
      await run(() => desk.openTaxDeclaration(as("chk"), { userId: who.ana, year: YEAR, until: "2027-02-10" })),
      await decide(itemId, { decision: "ACCEPT" })
    ].map((v) => v.notChecked);
    expect(await said()).toEqual([null, null, null]);
    await seedRules({ trial: true });
    expect(await said()).toEqual(Array(3).fill("Not checked by a payroll professional."));
  });
});

describe('"My salary" and the tax page', () => {
  it("off: the declaration stays usable and no figure from a salary is shown", async () => {
    await approve(await send(await started()));
    expect(await savings()).toMatchObject({ figures: null, figuresHidden: expect.stringContaining("not opened salary results") });
    expect(await refusal(run(() => compareTaxRegimes(as("ana"))))).toBe("HR_SALARY_NOT_FOUND");
  });

  it("on: the tax so far, and both regimes with their sums and no advice; nothing is stored", async () => {
    await seeOwn();
    await declare([claim("SAVINGS", "200000")]);
    const c = await run(() => compareTaxRegimes(as("ana")));
    expect(c.sides.map((s) => [s.regime, s.problem, s.tax])).toEqual([["NEW", null, "0.00"], ["OLD", null, "116480.00"]]);
    expect(c.sides[1]!.steps.find((s) => s.code === "TAX_CLAIM_SAVINGS")).toMatchObject({ amount: "150000.00" });
    expect(c.noAdvice).toContain("recommends nothing");
    expect(JSON.stringify(c)).not.toMatch(/better|cheaper|lower|save |should/i);
    expect([await tenant.hrSalaryRun.count(), await tenant.hrSalaryResult.count()]).toEqual([0, 0]);
    await choose("OLD");
    await approve(await send(await started()));
    expect((await page()).figures).toEqual({ months: 1, upTo: YEAR, taxDeducted: "9707.00", yearTax: "116480.00" });
    // Nobody else's line is in it.
    expect((await page("ben")).figures).toEqual({ months: 1, upTo: YEAR, taxDeducted: "0.00", yearTax: "0.00" });
  });

  it("says that nothing is checked while no professional has approved it", async () => {
    await seedRules({ trial: true });
    await seeOwn();
    expect((await page()).notChecked).toBe("Not checked by a payroll professional.");
    expect((await run(() => compareTaxRegimes(as("ana")))).notChecked).toBe("Not checked by a payroll professional.");
  });
});

describe("what the person is told", () => {
  it("until when it is open for them beyond the last day, and not who opened it", async () => {
    clock.day = "2027-02-02";
    expect(await page()).toMatchObject({ open: false, openUntil: null });
    await run(() => desk.openTaxDeclaration(as("chk"), { userId: who.ana, year: YEAR, until: "2027-02-20" }));
    const opened = await page();
    expect(opened).toMatchObject({ open: true, lastDay: "2027-01-15", openUntil: "2027-02-20" });
    expect(JSON.stringify(opened)).not.toContain(who.chk);
    clock.day = "2027-02-21";
    expect(await page()).toMatchObject({ open: false, openUntil: null });
  });

  it("that unconfirmed house rent is not in the comparison, and that an earlier employer's pay is in it", async () => {
    await seeOwn();
    const basis = async () => (await run(() => compareTaxRegimes(as("ana")))).basis.join("\n");
    expect(await basis()).not.toMatch(/Not in it: House rent|earlier employer/);
    await declare([claim("HOUSE_RENT", "200000", { landlord: { name: "Made-up Landlord", pan: null, address: "1 Example Road" } })], [job()]);
    const said = await basis();
    expect(said).toContain("Not in it: House rent, because HR hasn't entered a confirmed amount yet.");
    expect(said).toContain(`"So far" in the salary includes what your earlier employer paid you.`);
  });

  it("that a claim doesn't count in a regime only where its rules say so, and otherwise that it isn't known", async () => {
    await seeOwn();
    await declare([claim("SAVINGS", "1000")]);
    const side = async () => (await run(() => compareTaxRegimes(as("ana")))).sides[0]!;
    expect((await side()).steps.find((s) => s.code === "TAX_CLAIM_SAVINGS")?.how).toContain("This regime does not allow it.");
    const rule = await controlPrisma.payrollRule.findFirstOrThrow({ where: { kind: "INCOME_TAX", scope: "IN/NEW" } });
    const values = rule.values as { claims: Array<{ code: string }> };
    await controlPrisma.payrollRule.update({ where: { id: rule.id }, data: { values: { ...values, claims: values.claims.filter((c) => c.code !== "SAVINGS") } as object } });
    expect((await side()).problem).toBe("It isn't known whether this counts in the new regime, because its approved rules don't name it: Savings.");
  });

  it("in plain words that HR doesn't have their date of birth", async () => {
    await seeOwn();
    await tenant.user.update({ where: { id: who.ana }, data: { dateOfBirth: null } });
    const sides = (await run(() => compareTaxRegimes(as("ana")))).sides;
    await tenant.user.update({ where: { id: who.ana }, data: { dateOfBirth: new Date("1990-01-01") } });
    expect(sides[1]!.problem).toBe("The tax depends on your age, and HR doesn't have your date of birth.");
  });
});

describe("what never leaves the sealed columns", () => {
  // The set-up has a pay line of the class HOUSE_RENT, so only what is new is searched for that code.
  const TAX_TABLES = ["hrSalaryProof", "hrSalaryClaim", "hrSalaryPreviousIncome", "hrSalaryTaxChoice", "hrSalaryDeclaration", "auditLog"] as const;
  const all = async (tables: ReadonlyArray<(typeof SALARY_TABLES)[number] | "auditLog"> = [...SALARY_TABLES, "auditLog"]) => JSON.stringify(await Promise.all(tables.map((t) => (tenant[t] as unknown as { findMany: (a: object) => Promise<unknown[]> }).findMany({}))));
  it("amounts, employer, landlord and what a claim is for are in no open column, audit line or notice", async () => {
    const home = { name: "Made-up Landlord", pan: "ABCDE1234F", address: "1 Example Road" };
    await choose("OLD");
    let v = await declare([claim("SAVINGS", "123456", { note: "Policy of Mina" }), claim("HOUSE_RENT", "98765", { landlord: home })], [job({ taxable: "765432", taxDeducted: "43210" })]);
    for (const c of v.claims) v = await prove(c.id, "ana", "Hospital bill.pdf");
    await decide(v.claims[0]!.id, { decision: "PART", amount: "111222", reason: "Page two is missing" });
    await decide(v.claims[1]!.id, { decision: "CONFIRM", amount: "87654", confirmedBy: "Test Professional", reason: "" });
    const open = await all();
    const quiet = JSON.stringify(sent.list);
    expect(sent.list.length).toBeGreaterThan(1);
    for (const hidden of ["123456", "98765", "765432", "43210", "111222", "87654", "Policy of Mina", "Made-up", "ABCDE1234F", "Example Road", "Example Mills", "Hospital", "Page two", "SAVINGS"]) {
      expect(open, hidden).not.toContain(hidden);
      expect(quiet, hidden).not.toContain(hidden);
    }
    // Her own mail greets her. Nobody else's names her.
    expect(JSON.stringify(sent.list.filter((n) => n.userId !== who.ana))).not.toContain("Tax ana Test");
    await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr.salary_entr" } } });
    expect(await all(TAX_TABLES)).not.toContain("HOUSE_RENT");
    for (const a of await tenant.auditLog.findMany({ where: { entity: "HrSalaryDeclaration" } })) expect((a.metadata as { subjectUserId: string }).subjectUserId).toBe(who.ana);
  });

  it("moves all of them to a new key, and reads on with the new one alone", async () => {
    const v = await savings();
    await decide(v.claims[0]!.id, { decision: "PART", amount: "5", reason: "Little" });
    const w = await declare(keep(await page()), [job()]);
    await decide(w.previous[0]!.id, { decision: "REFUSE", reason: "No statement" });
    await declare(keep(await page()), []);
    await decide(w.previous[0]!.id, { decision: "REFUSE", reason: "It stays" });
    const NEW = `v9:${randomBytes(32).toString("hex")}`;
    const tables = ["HrSalaryClaim", "HrSalaryPreviousIncome", "HrSalaryProof"];
    const columns = HR_CIPHER_COLUMNS.filter((c) => tables.includes(c.table));
    const rekey = async (raw: string) => (await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 2, columns, ring: parseHrKeyRing(raw)! }))).columns;
    await rekey(`${process.env.HR_DATA_KEYS},${NEW}`);
    const moved = await rekey(NEW);
    expect(moved.map((x) => `${x.table}.${x.column}`).sort()).toEqual(["HrSalaryClaim.detailsEnc", "HrSalaryClaim.reasonEnc", "HrSalaryPreviousIncome.changeReasonEnc", "HrSalaryPreviousIncome.detailsEnc", "HrSalaryPreviousIncome.reasonEnc", "HrSalaryProof.dataKeyEnc", "HrSalaryProof.nameEnc"]);
    for (const x of moved) expect([x.table, x.column, x.byVersion, x.unknown]).toEqual([x.table, x.column, { v9: 1 }, 0]);
  });

  it("an erasure leaves the year without what was in it, and a change that comes later finds nothing", async () => {
    const v = await savings();
    await decide(v.claims[0]!.id, { decision: "ACCEPT" });
    const left = (await declare(keep(await page()), [job()])).previous[0]!.id;
    await decide(left, { decision: "REFUSE", reason: "No" });
    await declare(keep(await page()), []);
    await decide(left, { decision: "REFUSE", reason: "It stays" });
    await savings("1000", "ben");
    const due = (await run(() => subject.salaryEraseItems(tenant as never, who.ana))).map((d) => d.rowId).filter((r) => r.startsWith("declaration:"));
    expect(due).toEqual([`declaration:${await declarationOf()}`]);
    await run(() => tenant.$transaction((tx) => subject.eraseSalaryTx(tx as never, due, new Date())));
    const rows = await tenant.hrSalaryClaim.findMany({ omit: { detailsEnc: false, reasonEnc: false }, where: { declarationId: await declarationOf() } });
    const jobs = await tenant.hrSalaryPreviousIncome.findMany({ omit: { detailsEnc: false, reasonEnc: false, changeReasonEnc: false } });
    expect(jobs.map((j) => j.changeReasonEnc)).toEqual([null]);
    for (const r of [...rows, ...jobs]) expect([r.detailsEnc, r.reasonEnc]).toEqual([null, null]);
    const [proof] = await tenant.hrSalaryProof.findMany({ where: { declarationId: await declarationOf() }, omit: { nameEnc: false, dataKeyEnc: false, sha256: false } });
    expect(proof).toMatchObject({ nameEnc: null, dataKeyEnc: null, sha256: null, shreddedAt: expect.any(Date) });
    expect(await tenant.hrSalaryTaxChoice.count({ where: { declarationId: await declarationOf() } })).toBe(0);
    expect((await page("ben")).claims).toHaveLength(1);
    expect(await refusal(run(async () => desk.getTaxDeclaration(as("chk"), await declarationOf())))).toBe("HR_SALARY_NOT_FOUND");
  });

  it("the person's file holds it; HR's file only for whoever may check proofs", async () => {
    await savings();
    const rows = (e: "self" | "hr", key: Who, permissions: string[] = []) => run(async () => (await subject.salaryForExport(e, as(key, permissions), who.ana)).sections);
    expect((await rows("self", "ana")).salaryClaims).toMatchObject([{ name: "Savings", amount: "200000.00", status: "Not checked yet" }]);
    expect((await rows("self", "ana")).salaryProofs).toMatchObject([{ file: "receipt.pdf" }]);
    expect((await rows("hr", "view")).salaryClaims).toEqual([]);
    expect((await rows("hr", "chk")).salaryClaims).toHaveLength(1);
  });
});

describe("the salary of March, which is paid in April", () => {
  const NEXT = "2027-04";
  /** A made-up entry beside the example rules. `like`: the entry whose other columns are taken. */
  const entry = async (id: string, over: { kind: string; scope: string; fromDay: string; toDay: string | null; values?: object }, like = "EXAMPLE-TAX-NEW") => {
    const row = await controlPrisma.payrollRule.findUniqueOrThrow({ where: { id: like } });
    await controlPrisma.payrollRule.create({ data: { ...row, createdAt: undefined, updatedAt: undefined, draftKey: null, writerIds: row.writerIds as object, values: row.values as object, id, ...over } });
  };
  const answer = (follows: "SALARY_MONTH" | "PAYMENT_DAY", fromDay = "2027-03-01") => entry("YEAR", { kind: "TAX_YEAR_OF_PAY", scope: "IN", fromDay, toDay: null, values: { follows } });
  const nextYear = async () => {
    for (const [id, scope] of [["TAX-NEW", "IN/NEW"], ["TAX-OLD", "IN/OLD"]] as const) await entry(`${id}-27`, { kind: "INCOME_TAX", scope, fromDay: "2027-04-01", toDay: "2028-03-31" }, `EXAMPLE-${id}`);
  };
  /** Eleven months were paid elsewhere, and too little tax was taken there. */
  const upToFebruary = () => entries(STAFF.map((k) => personEntry(who[k], { opening: { upTo: "2027-02", taxable: "1100000", professionalTax: "2300", taxDeducted: "140000", stateInsuranceInPeriod: false } }, "2027-03")));

  it("stops, with the reason and who can solve it, until an approved entry says which year it belongs to", async () => {
    await upToFebruary();
    await lock("2027-03");
    const text = await told(started("2027-03"));
    expect(text).toContain("March 2027");
    expect(text).toContain("paid in April 2027");
    expect(text).toContain("The owner of the platform has to approve");
    // A draft is no answer.
    await answer("SALARY_MONTH");
    await controlPrisma.payrollRule.update({ where: { id: "YEAR" }, data: { state: "DRAFT" } });
    expect(await told(started("2027-03"))).toContain("paid in April 2027");
    await controlPrisma.payrollRule.update({ where: { id: "YEAR" }, data: { state: "APPROVED" } });
    const v = await started("2027-03");
    expect(v).toMatchObject({ state: "READY", legal: null, counts: { OK: 3 } });
    // The answer is taken back while the run is being made.
    await controlPrisma.payrollRule.delete({ where: { id: "YEAR" } });
    expect(await refusal(send(v))).not.toBe("allowed");
    expect((await get(v.id)).legal).toContain("paid in April 2027");
  });

  it("in the year of the salary month, March settles the old year", async () => {
    await choose("OLD");
    await answer("SALARY_MONTH");
    await upToFebruary();
    await lock("2027-03");
    // 1,63,020 less 1,40,000.
    const v = await started("2027-03");
    expect(await taxIn(v.id)).toBe("23020.00");
    expect(v.rules.map((r) => r.id)).toContain("YEAR");
    await approve(await send(v));
    await tenant.hrSalarySettings.updateMany({ data: { keepYears: 8 } });
    const until = async () => (await run(() => subject.salaryEraseItems(tenant as never, who.ana))).find((i) => i.rowId.startsWith("result:"))?.until;
    expect(await until()).toBe("2035-03-31");
    // Kept with the tax year it belongs to.
    await controlPrisma.payrollRule.update({ where: { id: "YEAR" }, data: { values: { follows: "PAYMENT_DAY" } } });
    expect(await until()).toBe("2036-03-31");
  });

  it("the figures for the year's certificate say what is due, what was taken, and every difference", async () => {
    const list = (query: object = {}, key: Who = "view") => run(() => yearData.listSalaryYear(as(key), { year: YEAR, ...query }));
    const one = (key: Who, by: Who = "view") => run(() => yearData.getSalaryYearOf(as(by), who[key], { year: YEAR }));
    const byKey = async (by: Who = "view") => Object.fromEntries((await list({}, by)).items.map((i) => [STAFF.find((k) => who[k] === i.userId)!, i]));
    await choose("OLD");
    await answer("SALARY_MONTH");
    await upToFebruary();
    await lock("2027-03");
    const v = await started("2027-03");
    // Nothing of a run that nobody has approved.
    expect((await list()).items).toEqual([]);
    expect(await refusal(one("ana"))).toBe("HR_SALARY_NOT_FOUND");
    await approve(await send(v));
    const page1 = await list();
    expect(page1).toMatchObject({ year: YEAR, text: expect.stringContaining("not the certificate"), notChecked: null, total: 3, counts: { EVEN: 1, LESS_TAKEN: 0, MORE_TAKEN: 2, NOT_KNOWN: 0, open: 0 } });
    // Ana, old rules: 1,63,020 due, 1,40,000 + 23,020 taken. Ben, new rules: 12,00,000 - 75,000 is within the rebate, and 1,40,000 were taken.
    expect(await byKey()).toMatchObject({
      ana: { state: "EVEN", regime: "OLD", salary: "1200000.00", taxTaken: "163020.00", taxDue: "163020.00", difference: "0.00", open: [], own: false },
      ben: { state: "MORE_TAKEN", regime: "NEW", taxTaken: "140000.00", taxDue: "0.00", difference: "140000.00" }
    });
    expect((await list({ state: "EVEN" })).items.map((i) => i.userId)).toEqual([who.ana]);
    const ana = await one("ana");
    expect(ana).toMatchObject({ difference: "0.00", problem: null, professionalTax: "2500.00", before: { salary: "1100000.00", professionalTax: "2300.00", taxTaken: "140000.00" }, months: [{ month: "2027-03", settlement: false, salary: "100000.00", professionalTax: "200.00", taxTaken: "23020.00" }] });
    expect(ana.steps.at(-1)).toMatchObject({ code: "TAX_FOR_YEAR", amount: "163020.00" });
    expect((await audits("year_data_viewed")).map((a) => a.metadata)).toEqual([{ subjectUserId: who.ana, year: YEAR }]);
    // A cess of 5% that was approved after March: 1,56,750 x 1.05 = 1,64,587.50, to the next ten 1,64,590.
    const old = await controlPrisma.payrollRule.findUniqueOrThrow({ where: { id: "EXAMPLE-TAX-OLD" } });
    await controlPrisma.payrollRule.update({ where: { id: old.id }, data: { values: { ...(old.values as object), cessPercent: "5" } } });
    expect((await byKey()).ana).toMatchObject({ state: "LESS_TAKEN", taxDue: "164590.00", difference: "-1570.00" });
    await controlPrisma.payrollRule.update({ where: { id: old.id }, data: { state: "WITHDRAWN" } });
    expect((await byKey()).ana).toMatchObject({ state: "NOT_KNOWN", taxTaken: "163020.00", taxDue: null, difference: null });
    expect((await one("ana")).problem).toContain("not approved for this tax year");
    // Their own line shows nothing, isn't counted and can't be opened.
    await tenant.hrSalarySettings.updateMany({ data: { viewIds: [who.view, who.ben] } });
    expect((await byKey("ben")).ben).toMatchObject({ own: true, state: null, salary: null, difference: null });
    expect((await list({}, "ben")).counts).toMatchObject({ MORE_TAKEN: 1, NOT_KNOWN: 1 });
    expect(await refusal(one("ben", "ben"))).toBe("HR_SALARY_NOT_FOUND");
    for (const key of ["root", "hal", "man", "setA", "chk", "ana"] as const) expect([await refusal(list({}, key)), await refusal(one("ben", key))], key).toEqual(["HR_SALARY_NOT_FOUND", "HR_SALARY_NOT_FOUND"]);
  });

  it("the figures of a year that goes on, or whose declaration changed since, say so", async () => {
    const one = async () => run(() => yearData.getSalaryYearOf(as("view"), who.ana, { year: YEAR }));
    await approve(await send(await started()));
    expect((await one()).open).toEqual(["Nothing is approved for May 2026 to March 2027 yet."]);
    await choose("OLD");
    expect((await one()).open[1]).toContain("tax declaration");
  });

  it("in the year of the payment, March is the first month of the new year, with that year's rules, declaration and months", async () => {
    await choose("OLD");
    await answer("PAYMENT_DAY");
    await upToFebruary();
    await lock("2027-03");
    // The rules of the new year are needed too.
    expect(await told(started("2027-03"))).toContain("not approved for April 2027");
    await nextYear();
    clock.day = "2027-04-02";
    await run(() => tax.chooseTaxRegime(as("ana"), { year: NEXT, seen: 0, regime: "OLD" }));
    const v = await started("2027-03");
    // March to February are twelve months again: 1,63,020 / 12. Nothing of the old year is in it. Ben chose nothing.
    expect([await taxIn(v.id), await taxIn(v.id, "ben")]).toEqual(["13585.00", "0.00"]);
    await approve(await send(v));
    expect((await page("ana", NEXT)).figures).toBeNull();
    await seeOwn();
    expect((await page("ana", NEXT)).figures).toEqual({ months: 1, upTo: "2027-03", taxDeducted: "13585.00", yearTax: "163020.00" });
    expect((await page("ana", YEAR)).figures).toMatchObject({ months: 0 });
    // April builds on March: (1,63,020 - 13,585) / 11.
    await lock("2027-04");
    const april = await started("2027-04");
    expect(await taxIn(april.id)).toBe("13585.00");
    expect((await resultOf(april.id)).figures!.explanation.find((l) => l.code === "TAX_SALARY")!.how).toContain("10 months");
  });

  it("the old year is closed after February then, and February takes the rest", async () => {
    await choose("OLD");
    await answer("PAYMENT_DAY");
    await entries(STAFF.map((k) => personEntry(who[k], { opening: { upTo: "2027-01", taxable: "1000000", professionalTax: "2000", taxDeducted: "100000", stateInsuranceInPeriod: false } }, "2027-02")));
    await lock("2027-02");
    clock.day = "2027-02-27";
    const v = await started("2027-02");
    // Eleven months: 11,00,000 - 50,000 - 2,300 = 10,47,700: 1,12,500 + 14,310 = 1,26,810, with cess 1,31,882.40, to the next ten 1,31,880. Less 1,00,000.
    expect(await taxIn(v.id)).toBe("31880.00");
    expect((await page()).open).toBe(false);
    await approve(await send(v));
    expect(await page()).toMatchObject({ open: false });
    expect(await refusal(run(() => desk.openTaxDeclaration(as("chk"), { userId: who.ana, year: YEAR, until: "2027-03-20" })))).toBe("HR_SALARY_STATE");
  });

  it("February stops without the answer too: it may be the last salary of its year; the set-up says so from April on", async () => {
    const legal = async (month: string) => run(() => setup.getSalarySetup(as("setA"), { month }));
    expect((await legal(YEAR)).legalStates.join()).toMatch(/March 2027 is paid in April 2027.*February 2027 and March 2027 can't be worked out/);
    await lock("2027-02");
    const text = await told(started("2027-02"));
    expect(text).toContain("February 2027 can't be worked out");
    expect(text).toContain("The owner of the platform has to approve");
    await answer("SALARY_MONTH");
    expect(await started("2027-02")).toMatchObject({ state: "READY", legal: null });
    expect(await legal(YEAR)).toMatchObject({ legal: null, legalStates: [] });
  });

  it("a payment in the other tax year than the one the run was worked out for is not recorded", async () => {
    await choose("OLD");
    await answer("PAYMENT_DAY");
    await nextYear();
    await upToFebruary();
    await lock("2027-03");
    clock.day = "2027-04-06";
    const v = await approve(await send(await started("2027-03")));
    const pay = (paidOn: string, id = v.id, seen = v.seen) => run(() => runs.markSalaryRunPaid(as("prep"), id, { seen, paidOn, reference: "NEFT 1" }));
    expect(await refusal(pay("2027-03-31"))).toBe("HR_SALARY_STATE");
    expect(await told(pay("2027-03-31"))).toMatch(/worked out for a payment in April 2027, and 31 March 2027 lies in another tax year.*payroll professional/);
    expect(await told(pay("2027-03-31"))).toBe("This salary was worked out for a payment in April 2027, and 31 March 2027 lies in another tax year. Check the day. If the money really went out then, don't record it here: a payroll professional has to say how the tax of the two years is put right.");
    expect(await get(v.id)).toMatchObject({ state: "APPROVED" });
    expect(await pay("2027-04-05")).toMatchObject({ state: "PAID" });
  });

  it("in the year of the salary month the day of payment changes nothing", async () => {
    await answer("SALARY_MONTH");
    await upToFebruary();
    await lock("2027-03");
    clock.day = "2027-04-06";
    const v = await approve(await send(await started("2027-03")));
    expect(await run(() => runs.markSalaryRunPaid(as("prep"), v.id, { seen: v.seen, paidOn: "2027-03-31", reference: "NEFT 1" }))).toMatchObject({ state: "PAID" });
  });

  it("a set-up that pays in the same month settles the old year in March, needs no answer, and refuses a payment in April", async () => {
    await choose("OLD");
    await entries([{ kind: "POLICY", policy: "PAY_DAY", fromMonth: "2027-02", values: { day: 28, paidIn: "SAME_MONTH", states: [] } }]);
    await upToFebruary();
    await lock("2027-02");
    await lock("2027-03");
    clock.day = "2027-04-06";
    const v = await started("2027-03");
    expect(v.payBy).toMatchObject([{ day: "2027-03-28" }]);
    // 1,63,020 less 1,40,000.
    expect(await taxIn(v.id)).toBe("23020.00");
    const done = await approve(await send(v));
    const pay = (paidOn: string) => run(() => runs.markSalaryRunPaid(as("prep"), v.id, { seen: done.seen, paidOn, reference: "NEFT 1" }));
    // Nothing approved says to which year a payment in April would belong.
    expect(await told(pay("2027-04-02"))).toContain("No approved legal rule says");
    // Nor in the year of the payment. In the year of the salary month it stays.
    await answer("PAYMENT_DAY");
    expect(await refusal(pay("2027-04-02"))).toBe("HR_SALARY_STATE");
    await controlPrisma.payrollRule.update({ where: { id: "YEAR" }, data: { values: { follows: "SALARY_MONTH" } } });
    expect(await pay("2027-04-02")).toMatchObject({ state: "PAID" });
  });

  it("whoever leaves in March is named: paid at once, the tax belongs to the year before", async () => {
    await answer("PAYMENT_DAY");
    await nextYear();
    await upToFebruary();
    await lock("2027-03", { ana: { lastWorkingDate: "2027-03-20" } });
    const reasons = (await get((await started("2027-03")).id)).unusual.filter((u) => u.userId === who.ana && u.flag === "LAST_PAY").flatMap((u) => u.reasons);
    expect(reasons.join(" ")).toContain("If this person is paid before that month, the tax belongs to the tax year before");
  });

  it("in the year of the payment, March of an earlier employer belongs to the new year", async () => {
    await nextYear();
    clock.day = "2027-04-02";
    const march = (from = "2027-03-01") => run(async () => tax.saveTaxDeclaration(as("ana"), { year: NEXT, seen: 0, claims: [], previous: [job({ from, to: "2027-03-31" })] }));
    await answer("SALARY_MONTH");
    expect(await refusal(march())).toBe("HR_SALARY_INVALID");
    await controlPrisma.payrollRule.update({ where: { id: "YEAR" }, data: { values: { follows: "PAYMENT_DAY" } } });
    expect(await refusal(march("2027-02-28"))).toBe("HR_SALARY_INVALID");
    expect((await march()).previous).toHaveLength(1);
  });

  it("February as the last month counts only what was accepted, although the set-up says March", async () => {
    await answer("PAYMENT_DAY");
    await entries([days("03"), ...STAFF.map((k) => personEntry(who[k], { opening: { upTo: "2027-01", taxable: "1000000", professionalTax: "2000", taxDeducted: "100000", stateInsuranceInPeriod: false } }, "2027-02"))]);
    await savings();
    await lock("2027-02");
    const r = await started("2027-02");
    // 1,31,880 less 1,00,000, as without any claim.
    expect(await taxIn(r.id)).toBe("31880.00");
    expect((await run(() => views.listSalaryRunPeople(as("view"), r.id, {}))).items.find((p) => p.userId === who.ana)!.flags).toContain("CLAIMS_WAIT");
  });

  it("another answer after March was approved: March stays in the year it was worked out for", async () => {
    await choose("OLD");
    await answer("PAYMENT_DAY");
    await nextYear();
    await upToFebruary();
    await lock("2027-03");
    clock.day = "2027-04-02";
    await run(() => tax.chooseTaxRegime(as("ana"), { year: NEXT, seen: 0, regime: "OLD" }));
    await approve(await send(await started("2027-03")));
    await controlPrisma.payrollRule.update({ where: { id: "YEAR" }, data: { values: { follows: "SALARY_MONTH" } } });
    await lock("2027-04");
    // March 2027 and twelve months more: 13,00,000 - 50,000 - 2,700 = 12,47,300: 1,12,500 + 74,190 = 1,86,690, with cess 1,94,157.60, to the next ten 1,94,160.
    // Less the 13,585 of March, over twelve months: 15,047.92.
    expect(await taxIn((await started("2027-04")).id)).toBe("15048.00");
  });

  it("the other way round: nothing of March is counted a second time", async () => {
    await choose("OLD");
    await answer("SALARY_MONTH");
    await nextYear();
    await upToFebruary();
    await lock("2027-03");
    clock.day = "2027-04-02";
    await run(() => tax.chooseTaxRegime(as("ana"), { year: NEXT, seen: 0, regime: "OLD" }));
    await approve(await send(await started("2027-03")));
    await controlPrisma.payrollRule.update({ where: { id: "YEAR" }, data: { values: { follows: "PAYMENT_DAY" } } });
    await lock("2027-04");
    // April to February, eleven months: 1,31,880 / 11.
    expect(await taxIn((await started("2027-04")).id)).toBe("11989.00");
  });
});

describe("a decision stays, whatever the person changes", () => {
  const rows = async () => (await tenant.hrSalaryClaim.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], omit: { detailsEnc: false, reasonEnc: false } })) as Array<{ id: string; state: string; decidedById: string | null; reasonEnc: string | null; withdrawnAt?: Date | null }>;

  it("one paisa more is a new line; the accepted one is withdrawn with its decision and its proof", async () => {
    let v = await savings("100000");
    const old = v.claims[0]!;
    await decide(old.id, { decision: "ACCEPT" });
    await approve(await send(await started()));
    v = await declare([{ ...keep(await page())[0]!, amount: "100000.01" }]);
    expect(v.claims).toHaveLength(1);
    expect(v.claims[0]).toMatchObject({ state: "WAITING", declared: "100000.01", accepted: null, proofs: [] });
    expect(v.claims[0]!.id).not.toBe(old.id);
    const [kept] = await rows();
    expect(kept).toMatchObject({ id: old.id, state: "ACCEPTED", decidedById: who.chk, reasonEnc: expect.any(String), withdrawnAt: expect.any(Date) });
    // Neither the person nor a later sweep can take the proof away.
    expect(await refusal(run(async () => tax.removeTaxProof(as("ana"), old.proofs[0]!.id, { seen: await tax.getMyTax(as("ana")).then((p) => p.seen) })))).toBe("HR_SALARY_STATE");
    await declare([]);
    await run(() => files.sweepShreddedSalaryProofs());
    expect((await run(() => files.openMyTaxProof(as("ana"), old.proofs[0]!.id))).bytes.equals(PDF)).toBe(true);
    // The file with the person's data has it, and says both.
    const mine = await run(async () => (await subject.salaryForExport("self", as("ana"), who.ana)).sections.salaryClaims);
    expect(mine.map((c) => [c.amount, c.status])).toContainEqual(["100000.00", "Accepted, withdrawn later"]);
  });

  it("the same for an earlier employer", async () => {
    let v = await declare([], [job()]);
    await prove(v.previous[0]!.id);
    await decide(v.previous[0]!.id, { decision: "ACCEPT" });
    v = await declare([], [job({ id: v.previous[0]!.id, taxDeducted: "50001" })]);
    expect(v.previous).toMatchObject([{ state: "WAITING", taxDeducted: "50001.00", proofs: [] }]);
    expect(v.previousLeaving).toMatchObject([{ state: "ACCEPTED", taxDeducted: "50000.00", proofs: [{ name: "receipt.pdf" }] }]);
    expect((await tenant.hrSalaryPreviousIncome.findMany({ orderBy: { createdAt: "asc" } })).map((p) => [p.state, p.decidedById])).toEqual([["ACCEPTED", who.chk], ["WAITING", null]]);
    expect(await tenant.hrSalaryProof.count({ where: { shreddedAt: null } })).toBe(1);
  });

  it("an undecided line is still changed in place", async () => {
    const v = await savings("100000");
    const w = await declare([{ ...keep(v)[0]!, amount: "90000" }]);
    expect(w.claims[0]).toMatchObject({ id: v.claims[0]!.id, declared: "90000.00", proofs: [{ name: "receipt.pdf" }] });
  });
});

describe("what was refused doesn't count again by itself", () => {
  // Without the claim 13,585 a month; with it 9,707.
  it("a refused claim that comes back, changed by a rupee or taken out and entered anew, waits for a decision", async () => {
    let v = await savings();
    const r = await started();
    await decide(v.claims[0]!.id, { decision: "REFUSE", reason: "Not yours" });
    v = await declare([{ ...keep(await page())[0]!, amount: "199999" }]);
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("13585.00");
    expect(v.claims[0]).toMatchObject({ state: "WAITING", waits: expect.stringContaining("once HR has accepted") });
    await declare([]);
    v = await declare([claim("SAVINGS", "150000", { note: "Another name for it" })]);
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("13585.00");
    // A second line beside it doesn't help either.
    v = await declare([...keep(v), claim("SAVINGS", "120000")]);
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("13585.00");
    expect((await run(() => views.listSalaryRunPeople(as("view"), r.id, {}))).items.find((p) => p.userId === who.ana)!.flags).toContain("CLAIMS_WAIT");
    await prove(v.claims[0]!.id);
    await decide(v.claims[0]!.id, { decision: "ACCEPT" });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("9707.00");
  });

  it("the same after a part was accepted, and for the tax of an earlier employer under another name", async () => {
    let v = await savings();
    await decide(v.claims[0]!.id, { decision: "PART", amount: "100000", reason: "One receipt" });
    await declare([{ ...keep(await page())[0]!, amount: "190000" }]);
    const r = await started();
    expect(await taxIn(r.id)).toBe("13585.00");
    await choose("NEW");
    v = await declare([], [job()]);
    await decide(v.previous[0]!.id, { decision: "REFUSE", reason: "No statement" });
    v = await declare([], [job({ employer: "Example Mills Ltd", taxDeducted: "49000" })]);
    await worked(r.id);
    // 2,92,500 / 12, as if nothing had been taken there.
    expect(await taxIn(r.id)).toBe("24375.00");
    // It is about the same days, so it is to replace the refused one, whose salary counts until then, once.
    expect(v.previous[0]!.waits).toContain("until HR has decided");
    expect(v.previousLeaving).toMatchObject([{ state: "REFUSED", replacedBy: v.previous[0]!.id }]);
  });

  it("tax above the salary there is refused, and a tax above the highest rate of the approved entry waits", async () => {
    expect(await told(declare([], [job({ taxable: "100000", taxDeducted: "100001" })]))).toContain("can't be more than the salary");
    expect(await refusal(declare([], [job({ taxable: "100000", professionalTax: "60000", taxDeducted: "60000" })]))).toBe("HR_SALARY_INVALID");
    // The highest rate of the example entry is 30: up to 3,60,000 of 12,00,000.
    let v = await declare([], [job({ taxDeducted: "360000.01" })]);
    expect(v.previous[0]!.waits).toContain("unusually high");
    const r = await started();
    expect(await taxIn(r.id)).toBe("24375.00");
    v = await declare([], [job({ id: v.previous[0]!.id, taxDeducted: "360000" })]);
    expect(v.previous[0]!.waits).toBeNull();
    await worked(r.id);
    // 2,92,500 is less than was taken there.
    expect(await taxIn(r.id)).toBe("0.00");
  });

  it("HR's list and the run name what counts and was not checked", async () => {
    const v = await savings();
    const r = await started();
    const flags = async () => (await get(r.id)).unusual.filter((u) => u.userId === who.ana).map((u) => u.flag);
    const row = async () => (await run(() => desk.listTaxDeclarations(as("chk"), { all: "1" }))).items[0]!;
    expect(await flags()).toContain("CLAIMS_UNCHECKED");
    expect(await row()).toMatchObject({ waiting: 1, countsUnchecked: true });
    // It has its reason, so nobody has to write a note.
    expect((await get(r.id)).blockers).toEqual([]);
    await decide(v.claims[0]!.id, { decision: "ACCEPT" });
    await worked(r.id);
    expect(await flags()).not.toContain("CLAIMS_UNCHECKED");
    expect(await row()).toMatchObject({ waiting: 0, countsUnchecked: false });
    // From the month in which only accepted claims count, nothing unchecked counts.
    await entries([days("04")]);
    await declare([...keep(await page()), claim("HOUSE_LOSS", "1000")]);
    expect(await row()).toMatchObject({ waiting: 1, countsUnchecked: false });
  });
});

describe("who sees and approves what", () => {
  it("opening a declaration for somebody shows it, so every time is on record; a decision that is sent again too", async () => {
    const v = await savings();
    const open = () => run(() => desk.openTaxDeclaration(as("chk"), { userId: who.ana, year: YEAR, until: "2027-02-10" }));
    for (const times of [1, 2, 3]) {
      expect((await open()).claims).toHaveLength(1);
      expect((await audits("declaration_viewed")).map((a) => a.metadata)).toEqual(Array.from({ length: times }, () => ({ subjectUserId: who.ana, year: YEAR })));
    }
    expect(await audits("declaration_opened")).toHaveLength(1);
    await decide(v.claims[0]!.id, { decision: "ACCEPT" });
    await decide(v.claims[0]!.id, { decision: "ACCEPT" });
    expect(await audits("declaration_viewed")).toHaveLength(5);
    expect(await audits("claim_decided")).toHaveLength(1);
  });

  it("nobody approves a run in which their own claims count without having been checked", async () => {
    const may = ["hr:salary:approve"];
    const v = await savings("200000", "ben");
    let waiting = await send(await started());
    expect((await run(() => views.getSalaryRun(as("ben", may), waiting.id))).approveBarred).toContain("tax claims");
    expect(await refusal(approve(waiting, "ben", may))).toBe("HR_SALARY_OWN");
    await decide(v.claims[0]!.id, { decision: "ACCEPT" }, "chk", "ben");
    // The decision has made it out of date, and an attempt to approve it sends it back.
    expect(await refusal(approve(waiting, "appr"))).toBe("HR_SALARY_STATE");
    waiting = await send(await worked(waiting.id));
    expect(await approve(waiting, "ben", may)).toMatchObject({ state: "APPROVED" });
  });

  it("a rise is not in the comparison before its first day", async () => {
    await seeOwn();
    clock.day = "2026-04-10";
    await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who.ana, "2026-04-20", { Basic: 1_200_000, "House rent": 600_000, Special: 600_000 }), select: { id: true } })));
    const old = async () => (await run(() => compareTaxRegimes(as("ana")))).sides[1]!.tax;
    expect(await old()).toBe("163020.00");
    // The run is about the month and has it.
    const sums = (await resultOf((await started()).id)).figures!;
    expect(Number(sums.gross)).toBeGreaterThan(100_000);
    clock.day = "2026-04-20";
    expect(await old()).not.toBe("163020.00");
  });

  it("the comparison opens the results of the person who asks and of nobody else", async () => {
    await seeOwn();
    const april = await approve(await send(await started()));
    await tenant.hrSalaryResult.updateMany({ where: { runId: april.id, userId: { not: who.ana } }, data: { sumsEnc: "v1:not-readable" } });
    expect((await run(() => compareTaxRegimes(as("ana")))).sides[1]!.tax).toBe("163020.00");
  });

  it("the day of the choice is the day here, not the one in Greenwich", async () => {
    await choose("OLD");
    for (const at of ["2026-06-15T00:30:00.000Z", "2026-06-15T12:00:00.000Z", "2026-06-15T23:30:00.000Z"]) {
      await tenant.hrSalaryTaxChoice.updateMany({ data: { chosenAt: new Date(at) } });
      const here = hrChecklistToday(new Date(at));
      expect((await page()).chosenOn).toBe(here);
      expect((await run(async () => (await subject.salaryForExport("self", as("ana"), who.ana)).sections.salaryTax))[0]!.chosenOn).toBe(here);
    }
  });
});

describe("an earlier employer HR has decided about counts until HR decides again", () => {
  // 12,00,000 of her own and 12,00,000 there, new regime: 2,92,500 a year. Less the 50,000 taken there, a twelfth is 20,208. Without the earlier employer: 0.
  const accepted = async () => {
    const id = (await declare([], [job()])).previous[0]!.id;
    await prove(id);
    await decide(id, { decision: "ACCEPT" });
    return id;
  };
  const amount = async (id: string) => {
    await worked(id);
    return taxIn(id);
  };
  const row = async () => (await run(() => desk.listTaxDeclarations(as("chk"), { all: "1" }))).items[0]!;
  const flags = async (id: string) => (await get(id)).unusual.filter((u) => u.userId === who.ana).map((u) => u.flag);

  it("taken out by the person it goes on counting, the desk and the run show the wish, and HR can let it go", async () => {
    const id = await accepted();
    const r = await started();
    expect(await flags(r.id)).not.toContain("CLAIMS_WAIT");
    const v = await declare([], []);
    expect(v).toMatchObject({ previous: [], previousLeaving: [{ id, state: "ACCEPTED", replacedBy: null, waits: expect.stringContaining("counts until HR has decided") }] });
    expect(await amount(r.id)).toBe("20208.00");
    expect(await flags(r.id)).toContain("CLAIMS_WAIT");
    expect(await row()).toMatchObject({ waiting: 1, waitingWithProof: 0, changeWaits: true });
    // Sent again as it is on the screen: the wish stays, once.
    const seen = await seenOf();
    await declare([], []);
    expect(await seenOf()).toBe(seen);
    await decide(id, { decision: "ACCEPT" });
    expect(await amount(r.id)).toBe("0.00");
    expect(await page()).toMatchObject({ previous: [], previousLeaving: [] });
    expect(await row()).toMatchObject({ waiting: 0, changeWaits: false });
    expect((await audits("claim_decided")).map((a) => (a.metadata as { wish?: string }).wish)).toEqual([undefined, "TAKE_OUT"]);
    // What went is still in the person's own file.
    const mine = await run(async () => (await subject.salaryForExport("self", as("ana"), who.ana)).sections.salaryPrevious);
    expect(mine.map((p) => p.status)).toEqual(["Accepted, withdrawn later"]);
  });

  it("the same decision sent again changes nothing", async () => {
    const id = await accepted();
    await declare([], []);
    const declaration = await declarationOf();
    const seen = (await tenant.hrSalaryDeclaration.findUniqueOrThrow({ where: { id: declaration } })).version;
    const send1 = (key: Who, decision: object) => refusal(run(() => desk.decideTaxDeclaration(as(key), declaration, { seen, itemId: id, ...decision })));
    expect([await send1("chk", { decision: "ACCEPT" }), await send1("chk", { decision: "ACCEPT" })]).toEqual(["allowed", "allowed"]);
    expect(await audits("claim_decided")).toHaveLength(2);
    expect(await send1("chk2", { decision: "REFUSE", reason: "No" })).not.toBe("allowed");
  });

  it("with other figures the checked ones count until HR accepts the new ones", async () => {
    const id = await accepted();
    const r = await started();
    const v = await declare([], [job({ id, taxable: "800000", taxDeducted: "0" })]);
    const next = v.previous[0]!;
    expect(v.previous).toMatchObject([{ state: "WAITING", taxable: "800000.00", waits: expect.stringContaining("Those count until HR") }]);
    expect(v.previousLeaving).toMatchObject([{ id, replacedBy: next.id }]);
    expect(await amount(r.id)).toBe("20208.00");
    expect(await flags(r.id)).toContain("CLAIMS_WAIT");
    expect(await row()).toMatchObject({ waiting: 1, changeWaits: true });
    // The new figures are what there is to decide about.
    expect(await told(decide(id, { decision: "ACCEPT" }))).toContain("Decide about those");
    await prove(next.id);
    await decide(next.id, { decision: "ACCEPT" });
    // 20,00,000 - 75,000 = 19,25,000: 1,20,000 + 65,000 = 1,85,000, with cess 1,92,400. A twelfth: 16,033.33.
    expect(await amount(r.id)).toBe("16033.00");
    expect(await page()).toMatchObject({ previous: [{ id: next.id, state: "ACCEPTED" }], previousLeaving: [] });
  });

  it("taken out first and entered anew later, its salary counts once; another employer's beside it", async () => {
    const id = await accepted();
    const r = await started();
    await declare([], []);
    const v = await declare([], [job({ employer: "Mills of Example", taxable: "800000", taxDeducted: "0" })]);
    expect(v.previousLeaving).toMatchObject([{ id, replacedBy: v.previous[0]!.id }]);
    expect(await amount(r.id)).toBe("20208.00");
    // 11 to 20 April at another place: 8,00,000 more. 32,00,000 - 75,000 = 31,25,000: 3,00,000 + 2,17,500 = 5,17,500 with 30% above 24,00,000,
    // with cess 5,38,200. Less 50,000, a twelfth: 40,683.33.
    await declare([], [job({ id: v.previous[0]!.id, employer: "Mills of Example", taxable: "800000", taxDeducted: "0" }), job({ from: "2026-04-11", to: "2026-04-20", taxable: "800000", taxDeducted: "0" })]);
    expect(await amount(r.id)).toBe("40683.00");
  });

  it("refused: the checked figures stay, with HR's reason, and the new ones are gone", async () => {
    const id = await accepted();
    const r = await started();
    await declare([], []);
    await decide(id, { decision: "REFUSE", reason: "You worked there" });
    expect(await page()).toMatchObject({ previous: [{ id, state: "ACCEPTED", changeRefused: "You worked there" }], previousLeaving: [] });
    const v = await declare([], [job({ id, taxable: "1000" , taxDeducted: "0" })]);
    await decide(v.previous[0]!.id, { decision: "REFUSE", reason: "The statement says 12 lakh" });
    expect(await page()).toMatchObject({ previous: [{ id, state: "ACCEPTED", taxable: "1200000.00", changeRefused: "The statement says 12 lakh" }], previousLeaving: [] });
    expect(await amount(r.id)).toBe("20208.00");
    expect(await flags(r.id)).not.toContain("CLAIMS_WAIT");
  });

  it("the person can take the wish back, also after sending other figures", async () => {
    const id = await accepted();
    await declare([], []);
    expect(await refusal(declare([], [job({ id, taxable: "5" , taxDeducted: "0" })]))).toBe("HR_SALARY_INVALID");
    expect(await declare([], [job({ id })])).toMatchObject({ previous: [{ id, state: "ACCEPTED" }], previousLeaving: [] });
    const changed = await declare([], [job({ id, taxable: "800000" })]);
    const back = await declare([], [job({ id })]);
    expect(back).toMatchObject({ previous: [{ id }], previousLeaving: [] });
    expect(back.previous).toHaveLength(1);
    expect(changed.previous[0]!.id).not.toBe(id);
    // The new figures taken out: the wish to take the employer out is still there.
    await declare([], [job({ id, taxable: "800000" })]);
    expect(await declare([], [])).toMatchObject({ previous: [], previousLeaving: [{ id, replacedBy: null }] });
  });

  it("whoever let it go can't approve the run", async () => {
    const id = await accepted();
    await declare([], []);
    const both = ["hr:salary:proofs"];
    const declaration = await declarationOf();
    await run(async () => desk.decideTaxDeclaration(as("appr", both), declaration, { seen: (await tenant.hrSalaryDeclaration.findUniqueOrThrow({ where: { id: declaration } })).version, itemId: id, decision: "ACCEPT" }));
    const waiting = await send(await started());
    expect(await refusal(approve(waiting, "appr", both))).toBe("HR_SALARY_OWN");
    expect(await approve(waiting, "appr2")).toMatchObject({ state: "APPROVED" });
  });
});

describe("a claim that is lowered to what was accepted or below", () => {
  it("needs no new decision: the lower amount counts, with the decision that was made", async () => {
    let v = await savings();
    await decide(v.claims[0]!.id, { decision: "PART", amount: "100000", reason: "One receipt" });
    const r = await started();
    // 12,00,000 - 52,500 - 90,000 = 10,57,500: 1,12,500 + 17,250 = 1,29,750, with cess 1,34,940. A twelfth: 11,245.
    v = await declare([{ ...keep(await page())[0]!, amount: "90000" }]);
    expect(v.claims[0]).toMatchObject({ state: "ACCEPTED", declared: "90000.00", accepted: "90000.00", reason: "One receipt", waits: null });
    await worked(r.id);
    expect(await taxIn(r.id)).toBe("11245.00");
    expect((await run(() => desk.listTaxDeclarations(as("chk"), { all: "1" }))).items[0]).toMatchObject({ waiting: 0, countsUnchecked: false });
    // Up again, one paisa above what is accepted now: that nobody has checked.
    v = await declare([{ ...keep(v)[0]!, amount: "90000.01" }]);
    expect(v.claims[0]).toMatchObject({ state: "WAITING", accepted: null });
  });
  it("exactly to it: the same as was accepted; for house rent a professional's amount belongs to the rent that was declared", async () => {
    let v = await savings();
    await decide(v.claims[0]!.id, { decision: "PART", amount: "100000", reason: "One receipt" });
    await declare([{ ...keep(await page())[0]!, amount: "100000" }]);
    expect(await taxIn((await started()).id)).toBe("10985.00");
    const home = { name: "Made-up Landlord", pan: "ABCDE1234F", address: "1 Example Road" };
    v = await declare([claim("HOUSE_RENT", "200000", { landlord: home })]);
    await prove(v.claims[0]!.id);
    await decide(v.claims[0]!.id, { decision: "CONFIRM", amount: "150000", confirmedBy: "Test Professional", reason: "" });
    v = await declare([{ ...keep(await page())[0]!, amount: "140000" }]);
    expect(v.claims[0]).toMatchObject({ state: "WAITING", accepted: null });
  });
});

describe("over HTTP", () => {
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "hr-salary-tax", client: tenant }, next));
    a.use("/api/hr/salary", requireAuth, hrSalaryRouter);
    a.use(errorHandler);
    return a;
  };
  const token = async (key: Who) => signAccessToken(who[key], (await tenant.session.create({ data: { userId: who[key], refreshHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000) }, select: { id: true } })).id, ORG);
  const call = (method: "get" | "put" | "post" | "head", url: string, t: string | null, body?: object) => {
    const r = request(app())[method](`/api/hr/salary${url}`);
    return (t === null ? r : r.set("Authorization", `Bearer ${t}`)).send(body);
  };

  it("under /me everybody works on their own, whatever they send; an External account has none, also one that may check", async () => {
    await seeOwn();
    const t = await token("ana");
    const body = { year: YEAR, seen: 0, regime: "OLD" };
    expect((await call("put", "/me/tax/choice", t, { ...body, userId: who.ben })).status).toBe(422);
    expect((await call("put", "/me/tax/choice", t, body)).body).toMatchObject({ regime: "OLD", seen: 1 });
    expect((await call("get", `/me/tax?userId=${who.ben}`, t)).status).toBe(422);
    const saved = await call("put", "/me/tax/declaration", t, { year: YEAR, seen: 1, claims: [claim("SAVINGS", "1000")], previous: [] });
    const itemId = saved.body.claims[0].id as string;
    const added = await request(app()).post("/api/hr/salary/me/tax/proofs").set("Authorization", `Bearer ${t}`).field("data", JSON.stringify({ year: YEAR, seen: 2, itemId })).attach("file", PDF, "receipt.pdf");
    expect([added.status, added.body.claims?.[0]?.proofs?.length]).toEqual([200, 1]);
    const proof = added.body.claims[0].proofs[0].id as string;
    // Ben sends Ana's line and Ana's file.
    const b = await token("ben");
    const theirs = await request(app()).post("/api/hr/salary/me/tax/proofs").set("Authorization", `Bearer ${b}`).field("data", JSON.stringify({ year: YEAR, seen: 1, itemId })).attach("file", PDF, "receipt.pdf");
    expect([theirs.status, theirs.body.code]).toEqual([404, "HR_SALARY_NOT_FOUND"]);
    expect((await call("get", `/me/tax/proofs/${proof}`, b)).status).toBe(404);
    expect((await call("post", `/me/tax/proofs/${proof}/remove`, b, { seen: 3 })).status).toBe(404);
    const file = await call("get", `/me/tax/proofs/${proof}`, t);
    expect([file.status, file.headers["cache-control"], file.headers["content-disposition"], file.headers["x-content-type-options"]]).toEqual([200, expect.stringContaining("no-store"), expect.stringContaining("receipt.pdf"), "nosniff"]);
    await tenant.hrSalarySettings.updateMany({ data: { proofIds: [who.ext] } });
    const x = await token("ext");
    for (const [method, url, sent1] of [["get", "/me/tax"], ["get", "/me/tax/compare"], ["put", "/me/tax/choice", body], ["put", "/me/tax/declaration", { year: YEAR, seen: 0, claims: [], previous: [] }], ["get", `/me/tax/proofs/${proof}`], ["post", `/me/tax/proofs/${proof}/remove`, { seen: 3 }]] as Array<["get" | "put" | "post", string, object?]>) {
      const { status, body: answer } = await call(method, url, x, sent1);
      expect([status, answer.code], `${method} ${url}`).toEqual([409, "NOT_AN_EMPLOYEE"]);
    }
    const attached = await request(app()).post("/api/hr/salary/me/tax/proofs").set("Authorization", `Bearer ${x}`).field("data", JSON.stringify({ year: YEAR, seen: 3, itemId })).attach("file", PDF, "receipt.pdf");
    expect(attached.body.code).toBe("NOT_AN_EMPLOYEE");
    // Named as a checker, as an outside payroll office: the desk, and only the desk.
    expect((await call("get", "/declarations", x)).status).toBe(200);
    expect((await call("get", "/runs", x)).status).toBe(404);
  });

  it("the desk is a 404 for every role without the right, a HEAD opens nothing, and all is gone while the module is off", async () => {
    const proof = (await savings()).claims[0]!.proofs[0]!.id;
    const id = await declarationOf();
    const urls: Array<["get" | "post", string, object?]> = [["get", "/declarations"], ["get", `/declarations/${id}`], ["get", `/declarations/${id}/proofs/${proof}`], ["post", `/declarations/${id}/decide`, { decision: "ACCEPT", seen: 3, itemId: randomUUID() }], ["post", "/declarations/open", { userId: who.ana, year: YEAR, until: "2026-07-01" }]];
    for (const [method, url, body] of urls) {
      expect((await call(method, url, null, body)).status, url).toBe(401);
      for (const key of ["root", "hal", "man", "setA", "prep", "appr", "view", "ana", "ext"] as const) {
        const { status, body: answer } = await call(method, url, await token(key), body);
        expect([status, answer.code], `${key} ${method} ${url}`).toEqual([404, "HR_SALARY_NOT_FOUND"]);
      }
    }
    const c = await token("chk");
    const before = await tenant.auditLog.count({ where: { action: { in: ["hr.salary_proof_opened", "hr.salary_declaration_viewed", "hr.salary_list_viewed"] } } });
    for (const [method, url] of urls.filter(([m]) => m === "get")) expect((await call(method === "get" ? "head" : method, url, c)).status, url).toBe(405);
    expect(await tenant.auditLog.count({ where: { action: { in: ["hr.salary_proof_opened", "hr.salary_declaration_viewed", "hr.salary_list_viewed"] } } })).toBe(before);
    expect((await call("get", `/declarations/${id}/proofs/${proof}`, c)).status).toBe(200);
    expect((await call("get", "/access", c)).body).toMatchObject({ proofs: true, prepare: false, view: false, tax: true });
    expect((await call("get", "/access", await token("ext"))).body).toMatchObject({ proofs: false, tax: false, own: false });
    off.on = false;
    for (const [method, url, body] of [...urls, ["get", "/me/tax"] as ["get", string]]) expect((await call(method, url, c, body)).status, url).toBe(403);
  });
});

it("the comparison has a limit a minute, for each person", async () => {
  await seeOwn();
  const a = express();
  a.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "hr-salary-tax", client: tenant }, next));
  a.use("/api/hr/salary", requireAuth, hrSalaryRouter);
  a.use(errorHandler);
  const { HR_TAX_COMPARES_PER_MINUTE } = await import("../../src/middleware/hr-document-rate-limit.js");
  const token = async (key: Who) => signAccessToken(who[key], (await tenant.session.create({ data: { userId: who[key], refreshHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000) }, select: { id: true } })).id, ORG);
  const [ana, ben] = [await token("ana"), await token("ben")];
  const ask = async (t: string) => (await request(a).get("/api/hr/salary/me/tax/compare").set("Authorization", `Bearer ${t}`)).status;
  const seen: number[] = [];
  for (let i = 0; i <= HR_TAX_COMPARES_PER_MINUTE; i += 1) seen.push(await ask(ana));
  expect([new Set(seen.slice(0, HR_TAX_COMPARES_PER_MINUTE)), seen.at(-1)]).toEqual([new Set([200]), 429]);
  expect(await ask(ben)).toBe(200);
});

it("the migration can run again on a database that has it, and changes nothing", async () => {
  const sql = readFileSync(new URL("../../prisma/migrations/20270305100000_hr_salary_tax/migration.sql", import.meta.url), "utf8");
  await savings();
  const shape = async () => JSON.stringify(await tenant.$queryRawUnsafe("SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'HrSalary%' ORDER BY 1, 2"));
  const [before, rights] = [await shape(), await tenant.permission.count()];
  const { runSql } = await import("../../src/utils/prisma-adapter.js");
  const statements = sql.replace(/^--.*$/gm, "").split(/;\s*$/m).map((s) => s.trim()).filter(Boolean);
  expect(statements.length).toBeGreaterThan(4);
  await runSql(process.env.DATABASE_URL ?? "", statements);
  expect([await shape(), await tenant.permission.count(), (await page()).claims.length]).toEqual([before, rights, 1]);
});
