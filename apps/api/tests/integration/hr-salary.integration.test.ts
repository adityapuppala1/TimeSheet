/**
 * Salary and tax against REAL MySQL/MariaDB: the throwaway `<db>_test` databases. Invented people, EXAMPLE rules. What only a real
 * database can prove: two people for everything, one approval of exactly the figures on the screen, an approved month that nothing changes,
 * corrections that add up, an expense paid once, a stop in the middle, and no amount anywhere outside the sealed columns.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import type { HrSalaryRunView } from "@timesheet/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { clearRules, COMPANY_ENTRIES, daysOf, FROM, lockMonth, payRecord, personEntry, SALARY_TABLES, seedRules, type SeedRow } from "../helpers/hr-salary-world.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string; link: string }> }));
vi.mock("../../src/services/notify.service.js", async (original) => ({ ...(await original<object>()), dispatchNotification: async (n: (typeof sent.list)[number]) => void sent.list.push(n) }));
const off = vi.hoisted(() => ({ on: true }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => {
  const real = await original<{ hrmsModuleDisabled?: () => Error }>();
  return { ...real, isHrmsModuleOn: async () => off.on, assertHrmsModuleEnabled: async () => { if (!off.on) throw new (await import("../../src/middleware/error.js")).AppError(403, "off", { code: "HRMS_MODULE_OFF" }); } };
});
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));
// A fault in the middle of a calculation, with an amount in its text.
const boom = vi.hoisted(() => ({ after: null as number | null }));
vi.mock("../../src/services/hr-salary/result.js", async (original) => {
  const real = await original<typeof import("../../src/services/hr-salary/result.js")>();
  return {
    ...real,
    workOut: (...a: Parameters<typeof real.workOut>) => {
      if (boom.after !== null && boom.after-- === 0) throw new Error("fault at 98000.00");
      return real.workOut(...a);
    }
  };
});

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { controlPrisma } = await import("../../src/config/control-prisma.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");
const { requireAuth } = await import("../../src/middleware/auth.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { signAccessToken } = await import("../../src/utils/security.js");
const { hrSalaryRouter } = await import("../../src/controllers/hr-salary.controller.js");
const { HR_CIPHER_COLUMNS, rekeyHrData } = await import("../../src/services/hr-rekey.service.js");
const { HR_DEFAULT_EXPENSE_SETTINGS, hrPayrollProfiles } = await import("@timesheet/shared");
const batches = await import("../../src/services/hr-expenses/batches.service.js");
const access = await import("../../src/services/hr-salary/access.js");
const setup = await import("../../src/services/hr-salary/setup.js");
const runs = await import("../../src/services/hr-salary/runs.js");
const views = await import("../../src/services/hr-salary/run-views.js");
const items = await import("../../src/services/hr-salary/items.js");
const fixes = await import("../../src/services/hr-salary/corrections.js");
const calc = await import("../../src/services/hr-salary/calculate.js");
const mine = await import("../../src/services/hr-salary/mine.js");
const { compareSalaryRun } = await import("../../src/services/hr-salary/compare.js");
const { sealResult } = await import("../../src/services/hr-salary/result.js");
const { setBenefitAmounts } = await import("../../src/services/hr-salary/benefit-amounts.js");
const pick = await import("../../src/services/hr-salary/pick.js");
const subject = await import("../../src/services/hr-salary/subject-record.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
const who = { root: "", root2: "", setA: "", setB: "", prep: "", prep2: "", appr: "", appr2: "", view: "", hal: "", ana: "", ben: "", cem: "", man: "", ext: "" };
type Who = keyof typeof who;
const ROLES: Record<Who, string> = { root: "SUPER_ADMIN", root2: "SUPER_ADMIN", setA: "EMPLOYEE", setB: "EMPLOYEE", prep: "EMPLOYEE", prep2: "EMPLOYEE", appr: "EMPLOYEE", appr2: "EMPLOYEE", view: "EMPLOYEE", hal: "HR_ADMIN", ana: "EMPLOYEE", ben: "EMPLOYEE", cem: "EMPLOYEE", man: "MANAGER", ext: "EMPLOYEE" };
const as = (key: Who, permissions: string[] = []) => ({ id: who[key], role: ROLES[key], permissions, ip: "127.0.0.1" });
const run = async <T>(fn: () => Promise<T>, org = ORG) => {
  const settle = async () => { while (later.list.length > 0) await runInTenant(tenant, () => Promise.all(later.list.splice(0)), org, "hr-salary-integration"); };
  try {
    return await runInTenant(tenant, fn, org, "hr-salary-integration");
  } finally {
    await settle();
  }
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code ?? String(e));
const told = async (p: Promise<unknown>) => p.then(() => "allowed", (e: Error) => e.message);

/* ---------- Short ways ---------- */

const ANA = { Basic: 600_000, "House rent": 300_000, Special: 300_000 };
const BEN = { Basic: 120_000, "House rent": 60_000, Special: 60_000 };
const PREP = { Basic: 900_000, "House rent": 0, Special: 100_000 };
const addPay = (key: Who, from: string, lines: Record<string, number>, approvedAt?: Date) => run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who[key], from, lines, approvedAt), select: { id: true } })));
const entries = async (list: unknown[], by: Who = "setA", other: Who = "setB") => {
  await run(() => setup.proposeSalaryEntries(as(by), { entries: list }));
  const ids = (await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" }, select: { id: true } })).map((r) => r.id);
  await run(() => setup.decideSalaryEntries(as(other), { ids, decision: "APPROVE", note: "" }));
};
const STAFF: Who[] = ["ana", "ben", "prep"];
const rowsOf = (over: Partial<Record<Who, Partial<SeedRow>>> = {}): SeedRow[] => STAFF.map((k) => ({ userId: who[k], ...over[k] }));
const lock = (month: string, over: Parameters<typeof rowsOf>[0] = {}) => lockMonth(tenant, month, rowsOf(over));

const get = (id: string, key: Who = "prep") => run(() => views.getSalaryRun(as(key), id));
const worked = async (id: string, key: Who = "prep"): Promise<HrSalaryRunView> => {
  await run(async () => runs.calculateSalaryRun(as(key), id, { seen: (await views.runView(as(key), id)).seen }));
  return get(id, key);
};
const started = async (month: string, key: Who = "prep") => worked((await run(() => runs.startSalaryRun(as(key), { month }))).id, key);
const send = (v: HrSalaryRunView, key: Who = "prep") => run(() => runs.sendSalaryRun(as(key), v.id, { seen: v.seen, fingerprint: v.fingerprint }));
const approve = (v: HrSalaryRunView, key: Who = "appr", permissions: string[] = []) => run(() => runs.approveSalaryRun(as(key, permissions), v.id, { seen: v.seen, fingerprint: v.fingerprint }));
const approved = async (month: string) => approve(await send(await started(month)));
const figures = async (id: string, key: Who, by: Who = "view") => (await run(() => views.getSalaryRunPerson(as(by), id, who[key]))).figures!;
const line = (list: Array<{ code: string; amount: string }>, code: string) => list.find((l) => l.code === code || l.code.startsWith(code))?.amount ?? null;
const stored = () => Promise.all(SALARY_TABLES.map((t) => (tenant[t] as unknown as { findMany: (a: object) => Promise<unknown[]> }).findMany({ orderBy: { id: "asc" } })));

/** "People can see their own results", as a super admin switches it on. */
const seeOwn = (on = true) => tenant.hrSalarySettings.updateMany({ data: { peopleSeeOwn: on } });

const RESULTS = SALARY_TABLES.indexOf("hrSalaryResult");

const clear = async () => {
  for (const model of [...SALARY_TABLES, "hrPayRecord", "payrollMonthLock", "payrollMonthSnapshot", "hrExpenseBatchClaim", "hrExpenseBatch", "hrExpenseClaim", "hrExpenseSettings"] as const) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
};
beforeAll(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.CONTROL_DATABASE_URL]) expect(new URL(url ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  for (const key of Object.keys(who) as Who[]) {
    who[key] = (await tenant.user.create({ data: { name: `Salary ${key} Test`, email: `hr-salary-${key}-${RUN}@integration.test`, employeeCode: `S-${key}-${RUN}`.slice(0, 20), passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get(ROLES[key])!, accountType: key === "ext" ? "EXTERNAL" : "EMPLOYEE", designation: key === "ana" ? "Designer" : null, joinDate: new Date("2020-01-01") }, select: { id: true } })).id;
    await tenant.employeeProfile.create({ data: { userId: who[key], panEnc: "sealed-for-the-test", bankAccountIdx: `bank-${key}` }, select: { userId: true } });
  }
});
beforeEach(async () => {
  await clear();
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr." } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { status: "ACTIVE", lastWorkingDate: null, deletedAt: null } });
  await seedRules();
  off.on = true;
  boom.after = null;
  setBenefitAmounts(null);
  const lists = { version: 0, prepareIds: [who.prep, who.prep2], approveIds: [who.appr, who.appr2], setupIds: [who.setA, who.setB], viewIds: [who.view], proofIds: [], fileIds: [], keepYears: null, peopleSeeOwn: false };
  await run(() => access.saveSalaryAccess(as("root"), lists));
  for (const [key, lines] of [["ana", ANA], ["ben", BEN], ["prep", PREP]] as const) await addPay(key, "2026-01-01", lines);
  await entries([...COMPANY_ENTRIES, ...STAFF.map((k) => personEntry(who[k]))]);
  await lock("2026-04");
  sent.list.length = 0;
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  const ids = Object.values(who);
  await clear();
  await clearRules();
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { action: { startsWith: "hr.salary_" } }] } });
  await tenant.employeeProfile.deleteMany({ where: { userId: { in: ids } } });
  await tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: ids } } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
  await putBack();
  await tenant.$disconnect();
});

describe("a month", () => {
  it("is worked out from the locked month, sent by one person, approved by another, and paid", async () => {
    await lock("2026-04", { ben: { absent: ["2026-04-14", "2026-04-15", "2026-04-16"] } });
    const v = await started("2026-04");
    expect(v).toMatchObject({ state: "READY", trial: false, notChecked: null, counts: { OK: 3, REFUSED: 0, LEFT_OUT: 0 }, blockers: [], attendanceVersion: 2, payBy: [{ state: "IN-KA", day: "2026-05-07" }] });
    const ana = await figures(v.id, "ana");
    // 1,200,000 a year; provident fund up to the ceiling of the example, professional tax, and a tax the rebate takes away.
    expect([ana.gross, line(ana.deductions, "PF_EMPLOYEE"), line(ana.deductions, "PROFESSIONAL_TAX"), line(ana.deductions, "INCOME_TAX"), ana.netPay]).toEqual(["100000.00", "1800.00", "200.00", null, "98000.00"]);
    // Thirty calendar days, three of them unpaid.
    expect((await figures(v.id, "ben")).gross).toBe("18000.00");
    const waiting = await send(v);
    expect(waiting).toMatchObject({ state: "SENT", can: { approve: false, sendBack: true } });
    expect(sent.list.map((n) => n.userId).sort()).toEqual([who.appr, who.appr2].sort());
    const done = await approve(waiting);
    expect(done).toMatchObject({ state: "APPROVED", approvedBy: { id: who.appr }, can: { calculate: false, send: false, discard: false, markPaid: true } });
    const paid = await run(() => runs.markSalaryRunPaid(as("prep"), v.id, { seen: done.seen, paidOn: "2026-05-06", reference: "NEFT 1" }));
    expect(paid).toMatchObject({ state: "PAID", paidOn: "2026-05-06", reference: "NEFT 1" });
    await seeOwn();
    expect(await run(() => mine.getMySalary(as("ana")))).toEqual({ notChecked: null, approvalEnded: null, months: [{ month: "2026-04", netPay: "98000.00", paidOn: "2026-05-06", settlement: null }] });
    expect((await run(() => mine.getMySalaryMonth(as("ana"), "2026-04"))).figures!.taxBasis).toContain("without any claims");
  });

  it("stops with a clear reason while a company rule is missing or waits, and takes no suggested value by itself", async () => {
    await tenant.hrSalaryEntry.deleteMany({ where: { subject: { in: ["PAY_DAY", "NET_PAY"] } } });
    let v = await started("2026-04");
    expect(v).toMatchObject({ state: "NEW", totals: null });
    expect(v.stopped).toContain('"Rounding of net pay" is not set for this month.');
    expect(v.stopped).toContain('"Day of payment" is not set for this month.');
    expect((await run(() => setup.getSalarySetup(as("setA"), { month: "2026-04" }))).suggested.PAY_DAY).toEqual({ day: 7, states: [{ state: "IN-TG", day: 5 }] });
    await entries(COMPANY_ENTRIES.filter((e) => "policy" in e && ["PAY_DAY", "NET_PAY"].includes(e.policy as string)));
    v = await worked(v.id);
    expect(v.state).toBe("READY");
    // A draft beside an approved one blocks, in the company's rules as in the platform's.
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [{ kind: "POLICY", policy: "PAY_DAY", fromMonth: "2026-04", values: { day: 3, states: [] } }] }));
    v = await worked(v.id);
    expect(v).toMatchObject({ state: "READY", outOfDate: true, stopped: '"Day of payment" waits for approval by a second person.' });
    expect(await refusal(send(v))).toBe("HR_SALARY_STATE");
  });

  it("names the legal rules that are not approved, says who can approve them, and starts and works out nothing until then", async () => {
    const [pf] = await controlPrisma.payrollRule.findMany({ where: { kind: "PROVIDENT_FUND" }, orderBy: { fromDay: "asc" } });
    const same = { ...pf!, id: undefined, createdAt: undefined, updatedAt: undefined };
    // Started while everything was approved; the draft came later.
    const v = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }));
    expect(v).toMatchObject({ state: "NEW", legal: null, can: { calculate: true } });
    const draft = await controlPrisma.payrollRule.create({ data: { ...same, values: same.values as object, writerIds: ["p-1"], state: "DRAFT", approvedById: null, approvedAt: null, professionalName: null } });
    const said = "These legal rules are not approved for April 2026: Provident fund (all of India). The owner of the platform has to approve them; nobody in this workspace can.";
    expect(await get(v.id)).toMatchObject({ legal: said, can: { calculate: false, discard: true } });
    expect(await told(run(() => runs.calculateSalaryRun(as("prep"), v.id, { seen: v.seen })))).toBe(said);
    await run(() => runs.discardSalaryRun(as("prep"), v.id, { seen: v.seen }));
    expect(await told(run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" })))).toBe(said);
    const setUp = () => run(() => setup.getSalarySetup(as("setA"), { month: "2026-04" }));
    // Said from April on: February and March need it.
    const year = expect.stringContaining("February 2027 and March 2027 can't be worked out before it is answered.");
    expect(await setUp()).toMatchObject({ legal: said, legalStates: [year] });
    await controlPrisma.payrollRule.delete({ where: { id: draft.id } });
    await controlPrisma.payrollRule.deleteMany({ where: { kind: "PROFESSIONAL_TAX", scope: "IN-KA" } });
    expect(await setUp()).toMatchObject({ legal: null, legalStates: [expect.stringContaining("People in Karnataka can't be worked out for April 2026. Not approved: Professional tax (Karnataka)."), year] });
    const again = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }));
    // A rule of one state stops its people, not the month.
    expect(await worked(again.id)).toMatchObject({ state: "READY", counts: { OK: 0, REFUSED: 3, LEFT_OUT: 0 } });
  });

  it("names every legal rule when none is approved, as on a new installation", async () => {
    await clearRules();
    const { legal } = await run(() => setup.getSalarySetup(as("setA"), { month: "2026-04" }));
    for (const name of ["Definition of wages", "Provident fund", "Employees' State Insurance", "Limit for deductions", "Income tax (new regime)"]) expect(legal).toContain(name);
    expect(await told(run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" })))).toBe(legal);
    expect(await tenant.hrSalaryRun.count()).toBe(0);
  });

  it("asks for a month that two people locked, and one that says who works it out", async () => {
    await lockMonth(tenant, "2026-05", rowsOf(), { preparedById: "locker" });
    expect(await told(run(() => runs.startSalaryRun(as("prep"), { month: "2026-05" })))).toContain("locked by one person");
    expect(await told(run(() => runs.startSalaryRun(as("prep"), { month: "2026-06" })))).toContain("is not locked");
    await entries([{ kind: "POLICY", policy: "WORKED_OUT_BY", fromMonth: "2026-04", values: { by: "PROVIDER" } }]);
    expect(await refusal(run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" })))).toBe("HR_SALARY_STATE");
  });

  it("refuses the people it knows too little about, each with the reason, and goes on without them only on a written note", async () => {
    await tenant.employeeProfile.update({ where: { userId: who.ben }, data: { panEnc: null }, select: { userId: true } });
    let v = await started("2026-04");
    await tenant.employeeProfile.update({ where: { userId: who.ben }, data: { panEnc: "sealed-for-the-test" }, select: { userId: true } });
    expect(v.refused).toEqual([{ userId: who.ben, name: "Salary ben Test", code: "NO_PAN", reason: "There is no PAN. Tax without a PAN is not supported." }]);
    expect(v.blockers[0]).toContain("1 person could not be worked out: Salary ben Test.");
    v = await run(() => runs.noteSalaryPerson(as("prep2"), v.id, who.ben, { seen: v.seen, code: "LEAVE_OUT", note: "Paid by hand this month" }));
    // The step shows at once, before the next calculation.
    expect(v).toMatchObject({ outOfDate: true, refused: [], counts: { OK: 2, REFUSED: 0, LEFT_OUT: 1 }, leftOut: [{ userId: who.ben, reason: "Paid by hand this month", waits: "OUT" }], blockers: ["Something has changed since it was worked out. Work it out again."] });
    v = await worked(v.id);
    expect(v).toMatchObject({ counts: { OK: 2, REFUSED: 0, LEFT_OUT: 1 }, leftOut: [{ userId: who.ben, reason: "Paid by hand this month", waits: null }], blockers: [] });
    v = await run(() => runs.noteSalaryPerson(as("prep2"), v.id, who.ben, { seen: v.seen, code: "LEAVE_OUT", note: "" }));
    expect(v).toMatchObject({ outOfDate: true, leftOut: [{ userId: who.ben, waits: "BACK" }], counts: { LEFT_OUT: 0 } });
    expect(await worked(v.id)).toMatchObject({ leftOut: [], counts: { OK: 3, REFUSED: 0, LEFT_OUT: 0 } });
  });

  it("an approved month still counts whoever was left out when the note is gone, as after an erasure", async () => {
    let v = await started("2026-04");
    v = await run(() => runs.noteSalaryPerson(as("prep"), v.id, who.ben, { seen: v.seen, code: "LEAVE_OUT", note: "Paid by hand" }));
    v = await approve(await send(await worked(v.id)));
    await tenant.hrSalaryNote.deleteMany({ where: { userId: who.ben } });
    expect(await get(v.id)).toMatchObject({ state: "APPROVED", counts: { OK: 2, REFUSED: 0, LEFT_OUT: 1 }, leftOut: [{ userId: who.ben, waits: null }] });
  });

  it("leaves several people out with one reason, all or nobody, never the one who does it, each on record", async () => {
    let v = await started("2026-04");
    const out = (userIds: string[], over: object = {}, key: Who = "prep2") => run(() => runs.leaveOutSalaryPeople(as(key), v.id, { seen: v.seen, userIds, note: "Paid by the old provider", ...over }));
    expect(await refusal(out([who.ana, who.prep], {}, "prep"))).toBe("HR_SALARY_OWN");
    expect(await refusal(out([who.ana, who.cem]))).toBe("HR_SALARY_NOT_FOUND");
    expect(await refusal(out([who.ana], {}, "appr"))).toBe("HR_SALARY_NOT_FOUND");
    expect(await refusal(out([who.ana], { seen: v.seen + 1 }))).toBe("HR_SALARY_CHANGED");
    expect(await tenant.hrSalaryNote.count()).toBe(0);
    v = await out([who.ana, who.ben]);
    expect(v).toMatchObject({ outOfDate: true, counts: { OK: 1, REFUSED: 0, LEFT_OUT: 2 } });
    expect(v.leftOut.map((l) => [l.reason, l.waits])).toEqual([["Paid by the old provider", "OUT"], ["Paid by the old provider", "OUT"]]);
    const lines = await tenant.auditLog.findMany({ where: { action: "hr.salary_note_saved" }, select: { metadata: true } });
    expect(lines.map((l) => (l.metadata as { subjectUserId: string }).subjectUserId).sort()).toEqual([who.ana, who.ben].sort());
    v = await send(await worked(v.id));
    expect(await refusal(approve(v, "prep2", ["hr:salary:approve"]))).toBe("HR_SALARY_OWN");
  });

  it("uses a loan, a recovery, a payment made once and what Benefits says, and keeps the balances", async () => {
    await entries([{ kind: "PART", label: "Benefit allowance", fromMonth: FROM, values: { wageClass: "COUNTED", taxable: true, professionalTax: false } }]);
    const base = { userId: who.ana, month: "2026-04", agreement: "Letter of 1 April" };
    await run(() => items.addSalaryItem(as("prep"), "LOAN", { ...base, label: "Laptop", amount: "10000", instalment: "4000", yearlyInterestPercent: "12" }));
    await run(() => items.addSalaryItem(as("prep"), "RECOVERY", { ...base, label: "Advance", amount: "1500", ground: "ADVANCE" }));
    await run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { ...base, label: "Bonus", amount: "5000" }));
    expect(await told(run(() => items.addSalaryItem(as("prep"), "LOAN", { ...base, label: "Dear", amount: "10000", instalment: "4000", yearlyInterestPercent: "12.5" })))).toBe("Interest can be up to 12% a year.");
    setBenefitAmounts(async () => new Map([[who.ana, [{ id: "cover-1", label: "Health plan", currency: "INR", allowance: "250.00", employee: "300.00" }]]]));
    const v = await started("2026-04");
    const f = await figures(v.id, "ana");
    expect([line(f.earnings, "ONCE:"), line(f.earnings, "BENEFIT_ALLOWANCE:"), line(f.deductions, "RECOVERY:"), line(f.deductions, "BENEFIT_SHARE:"), line(f.deductions, "LOAN:")]).toEqual(["5000.00", "250.00", "1500.00", "300.00", "4000.00"]);
    await approve(await send(v));
    const loans = await run(() => items.listSalaryItems(as("view"), "LOAN", {}));
    expect(loans.items).toMatchObject([{ state: "ACTIVE", open: "6100.00", history: [{ month: "2026-04", taken: "4000.00", interest: "100.00", open: "6100.00" }] }]);
    expect((await run(() => items.listSalaryItems(as("view"), "ONE_OFF", { all: "1" }))).items).toMatchObject([{ state: "DONE", open: "0.00" }]);
    // Of a loan in use only the instalment still changes.
    const [loan] = loans.items;
    const change = (over: object) => run(() => items.changeSalaryItem(as("prep"), "LOAN", loan!.id, { version: loan!.version, item: { ...base, label: "Laptop", amount: "10000", instalment: "4000", yearlyInterestPercent: "12", ...over } }));
    expect(await refusal(change({ amount: "9000" }))).toBe("HR_SALARY_STATE");
    expect((await change({ instalment: "2000" })).instalment).toBe("2000");
  });

  it("takes the person's own share and an allowance from the approved benefits, and refuses one that is not in rupees", async () => {
    await entries([{ kind: "PART", label: "Benefit allowance", fromMonth: FROM, values: { wageClass: "COUNTED", taxable: true, professionalTax: false } }]);
    const plan = async (kind: string, name: string) => (await tenant.hrBenefitPlan.create({ data: { kind, name: `${name} ${RUN}`, summary: "", claimHelp: "", levels: ["SELF"], relations: [], rules: {}, createdById: who.root }, select: { id: true } })).id;
    const cover = async (slot: string, planId: string, over: object) =>
      void (await tenant.hrBenefitEnrolment.create({ data: { userId: who.ana, slot, choice: "ENROL", planId, level: "SELF", costId: "c", currency: "INR", employeeAmount: "0", employerAmount: "0", allowanceAmount: "0", occasionKind: "NEW_JOINER", status: "APPROVED", startsOn: new Date("2026-04-01"), ...over }, select: { id: true } }));
    try {
      await cover("HEALTH", await plan("HEALTH", "Health"), { employeeAmount: "300", employerAmount: "900" });
      await cover("ALLOWANCE", await plan("ALLOWANCE", "Meals"), { allowanceAmount: "250" });
      // Only the company pays for this one, and this one waits.
      await cover("LIFE", await plan("LIFE", "Life"), { employerAmount: "500", currency: "USD" });
      await cover("ACCIDENT", await plan("ACCIDENT", "Accident"), { employeeAmount: "70", status: "WAITING" });
      const v = await started("2026-04");
      const f = await figures(v.id, "ana");
      expect([line(f.earnings, "BENEFIT_ALLOWANCE:"), line(f.deductions, "BENEFIT_SHARE:"), f.deductions.filter((l) => l.code.startsWith("BENEFIT_SHARE:")).length, f.gross]).toEqual(["250.00", "300.00", 1, "100250.00"]);
      await tenant.hrBenefitEnrolment.updateMany({ where: { userId: who.ana, slot: "HEALTH" }, data: { currency: "USD" } });
      const again = await worked(v.id);
      expect(again.counts).toMatchObject({ OK: 2, REFUSED: 1 });
    } finally {
      await tenant.hrBenefitEnrolment.deleteMany({ where: { userId: who.ana } });
      await tenant.hrBenefitPlan.deleteMany({ where: { name: { endsWith: ` ${RUN}` } } });
    }
  });

  it("lists what is unusual with the reason from the records, and wants a note where there is none", async () => {
    await approved("2026-04");
    await lock("2026-05", { ben: { absent: daysOf("2026-05").slice(0, 12) } });
    await tenant.employeeProfile.update({ where: { userId: who.ana }, data: { bankAccountIdx: "bank-other" }, select: { userId: true } });
    let v = await started("2026-05");
    expect(v.unusual.map((u) => [u.name, u.flag, u.reasons])).toEqual(expect.arrayContaining([["Salary ben Test", "NET_DOWN", ["Unpaid days: 12, last month 0."]], ["Salary ana Test", "NEW_BANK", []]]));
    expect(v.blockers).toEqual(["1 unusual change has no reason: Salary ana Test. Write a note for each."]);
    expect(await refusal(send(v))).toBe("HR_SALARY_STATE");
    v = await run(() => runs.noteSalaryPerson(as("prep"), v.id, who.ana, { seen: v.seen, code: "NEW_BANK", note: "Letter from the bank seen" }));
    expect(v.blockers).toEqual([]);
    expect((await send(v)).state).toBe("SENT");
    await tenant.employeeProfile.update({ where: { userId: who.ana }, data: { bankAccountIdx: "bank-ana" }, select: { userId: true } });
  });

  it("is compared with the provider's file, person by person, and stores nothing of the file", async () => {
    const v = await started("2026-04");
    const before = await stored();
    const email = async (key: Who) => (await tenant.user.findUniqueOrThrow({ where: { id: who[key] } })).email;
    const rows = [{ person: (await email("ana")).toUpperCase(), values: { NET_PAY: "98000", PROFESSIONAL_TAX: "150" } }, { person: "nobody@integration.test", values: {} }, { person: await email("prep"), values: { NET_PAY: "1" } }];
    const seen = await run(() => compareSalaryRun(as("prep"), v.id, { rows }));
    expect(seen).toMatchObject({ people: 1, same: 0, unknownRows: [2], missing: [{ name: "Salary ben Test" }], differences: [{ userId: who.ana, field: "PROFESSIONAL_TAX", here: "200.00", provider: "150.00", note: null, explained: false }], settled: [], ownRow: 3, counts: { explained: 0, unexplained: 2, notCompared: 2 } });
    expect(await stored()).toEqual(before);
  });
  it("counts what has no explanation: one holds for one result and one amount of the provider", async () => {
    let v = await started("2026-04");
    const email = async (key: Who) => (await tenant.user.findUniqueOrThrow({ where: { id: who[key] } })).email;
    const against = async (provider: string, key: Who = "prep") => run(async () => compareSalaryRun(as(key), v.id, { rows: [{ person: await email("ana"), values: { PROFESSIONAL_TAX: provider } }] }));
    const say = async (key: Who, code: string, provider?: string) => { v = await run(() => runs.noteSalaryPerson(as("prep"), v.id, who[key], { seen: v.seen, code, note: "They use another table.", ...(provider ? { provider } : {}) })); };
    // Without the amount it is shown and explains nothing.
    await say("ana", "COMPARE_PROFESSIONAL_TAX");
    expect(await against("150")).toMatchObject({ differences: [{ note: "They use another table.", explained: false }], counts: { explained: 0, unexplained: 2 } });
    await say("ana", "COMPARE_PROFESSIONAL_TAX", "150");
    expect((await against("150.00")).counts).toEqual({ explained: 1, unexplained: 1, notCompared: 0 });
    expect((await against("50")).differences).toMatchObject([{ provider: "50.00", note: "They use another table.", explained: false }]);
    // Somebody who isn't in the file is a difference too.
    await say("ben", "COMPARE_NOT_IN_FILE");
    expect(await against("150")).toMatchObject({ missing: [{ userId: who.ben, note: "They use another table." }], counts: { explained: 2, unexplained: 0 } });
    // The amount of the provider is nowhere, only a mark over it.
    expect(await tenant.hrSalaryNote.findFirst({ where: { code: "COMPARE_PROFESSIONAL_TAX" }, omit: { noteEnc: true } })).toEqual({ id: expect.any(String), runId: v.id, userId: who.ana, code: "COMPARE_PROFESSIONAL_TAX", mac: expect.stringMatching(/^[0-9a-f]{64}$/), createdById: who.prep, createdAt: expect.any(Date), updatedAt: expect.any(Date) });
    expect((await tenant.auditLog.findFirstOrThrow({ where: { action: "hr.salary_compared" }, orderBy: { createdAt: "desc" } })).metadata).toMatchObject({ differences: 1, missing: 1, unexplained: 0 });
    // Another result needs another explanation.
    await lock("2026-04", { ana: { absent: ["2026-04-06"] }, ben: { absent: ["2026-04-06"] } });
    await run(() => runs.calculateSalaryRun(as("prep"), v.id, { seen: v.seen }));
    expect((await against("150")).counts).toMatchObject({ explained: 0, unexplained: 2 });
    // A row without a figure isn't "the same", and the reader's own is not compared.
    await tenant.hrSalarySettings.updateMany({ data: { viewIds: [who.view, who.ana] } });
    expect(await against("150", "ana")).toMatchObject({ people: 0, ownRow: 1, differences: [], counts: { unexplained: 2, notCompared: 1 } });
    const empty = await run(async () => compareSalaryRun(as("prep"), v.id, { rows: [{ person: await email("ana"), values: {} }] }));
    expect(empty).toMatchObject({ people: 0, same: 0, unknownRows: [1], counts: { unexplained: 2, notCompared: 1 } });
    expect(await refusal(run(() => runs.noteSalaryPerson(as("prep"), v.id, who.ana, { seen: v.seen, code: "NEW_BANK", note: "x", provider: "1" })))).not.toBe("allowed");
  });
});

describe("a trial", () => {
  it("is all there is until a professional has approved the whole, says so everywhere, and can't be sent or approved", async () => {
    await seedRules({ trial: true });
    const v = await started("2026-04");
    expect(v).toMatchObject({ state: "READY", trial: true, notChecked: "Not checked by a payroll professional.", can: { send: false } });
    expect(await run(() => views.getSalaryRunPerson(as("view"), v.id, who.ana))).toMatchObject({ trial: true, notChecked: "Not checked by a payroll professional.", figures: { netPay: "98000.00" } });
    expect(await told(send(v))).toContain("This is a trial.");
    await tenant.hrSalaryRun.update({ where: { id: v.id }, data: { state: "SENT", sentById: who.prep } });
    expect(await told(approve(v))).toContain("This is a trial.");
    await seeOwn();
    expect(await run(() => mine.getMySalary(as("ana")))).toEqual({ notChecked: "Not checked by a payroll professional.", approvalEnded: null, months: [] });
    expect(await refusal(run(() => mine.getMySalaryMonth(as("ana"), "2026-04")))).toBe("HR_SALARY_NOT_FOUND");
  });

  it("from before the approval says to work it out again, and stays a trial until then", async () => {
    await seedRules({ trial: true });
    const v = await started("2026-04");
    await seedRules();
    const now = await get(v.id);
    expect(now).toMatchObject({ trial: true, notChecked: "Not checked by a payroll professional.", can: { send: false } });
    expect(now.blockers[0]).toContain("This was worked out as a trial.");
    expect(await told(send(v))).toContain("This is a trial.");
    expect(await worked(v.id)).toMatchObject({ trial: false, notChecked: null, blockers: [] });
  });

  it("comes back when the approval is taken away, or was given for another version of the calculation", async () => {
    const v = await send(await started("2026-04"));
    await controlPrisma.payrollPlatform.updateMany({ data: { approvedEngineVersion: 1 } });
    expect(await told(approve(v))).toContain("This is a trial.");
    expect((await get(v.id)).notChecked).toBe("Not checked by a payroll professional.");
    expect((await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: v.id } })).approvedById).toBeNull();
    // Decided: what was approved while it held can still be marked as paid.
    await seedRules();
    const done = await approve(v);
    await seedRules({ trial: true });
    expect(await run(() => runs.markSalaryRunPaid(as("prep"), v.id, { seen: done.seen, paidOn: "2026-05-06", reference: "NEFT 1" }))).toMatchObject({ state: "PAID", trial: false, notChecked: null, approvalEnded: expect.stringContaining("The figures stay as they were approved.") });
    expect((await run(() => views.listSalaryRuns(as("view")))).items[0]).toMatchObject({ notChecked: null, approvalEnded: expect.any(String) });
    // The next month is a trial, and says so.
    await lock("2026-05");
    expect(await started("2026-05")).toMatchObject({ trial: true, notChecked: "Not checked by a payroll professional.", approvalEnded: null });
  });
});

describe("two people", () => {
  const ALL = ["hr:salary:prepare", "hr:salary:approve", "hr:salary:setup", "hr:salary:view"];
  it("whoever had a hand in a run can't approve it, whatever they hold later, in any session", async () => {
    let v = await started("2026-04", "prep");
    v = await worked(v.id, "prep2");
    v = await send(v, "prep2");
    // Named as approvers since, with every key, as another role.
    await tenant.hrSalarySettings.updateMany({ data: { approveIds: [who.prep, who.prep2, who.appr] } });
    for (const key of ["prep", "prep2"] as const) {
      const tries = [as(key, ALL), { ...as(key, ALL), role: "SUPER_ADMIN" }, { ...as(key, ALL), id: who[key].toUpperCase() }];
      for (const actor of tries) expect(await refusal(run(() => runs.approveSalaryRun(actor, v.id, { seen: v.seen, fingerprint: v.fingerprint })))).toBe("HR_SALARY_OWN");
    }
    // Sent back and sent again by somebody else: the first ones still had a hand in it.
    v = await run(() => runs.sendBackSalaryRun(as("appr"), v.id, { seen: v.seen, reason: "Look at Ben" }));
    v = await send(v, "prep2");
    expect(await refusal(approve(v, "prep", ALL))).toBe("HR_SALARY_OWN");
    expect((await approve(v, "appr")).state).toBe("APPROVED");
  });

  it("nor can whoever wrote a note, entered a loan or decided a correction that the run uses", async () => {
    await run(() => items.addSalaryItem(as("prep2"), "ONE_OFF", { userId: who.ana, month: "2026-04", label: "Bonus", amount: "5000", agreement: "Letter" }));
    let v = await started("2026-04");
    const enteredIt = await send(v);
    expect(await refusal(approve(enteredIt, "prep2", ALL))).toBe("HR_SALARY_OWN");
    v = await run(() => runs.sendBackSalaryRun(as("prep"), v.id, { seen: enteredIt.seen, reason: "A note" }));
    v = await run(() => runs.noteSalaryPerson(as("hal", ALL), v.id, who.ana, { seen: v.seen, code: "NET_UP", note: "Seen" }));
    expect(await refusal(approve(await send(v), "hal", ALL))).toBe("HR_SALARY_OWN");
  });

  it("an entry of the set-up is approved by another person, and nobody enters or decides their own facts", async () => {
    const entry = { kind: "POLICY", policy: "PAY_DAY", fromMonth: "2026-08", values: { day: 3, states: [] } };
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [entry] }));
    const [row] = await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" } });
    const decide = (actor: ReturnType<typeof as>) => refusal(run(() => setup.decideSalaryEntries(actor, { ids: [row!.id], decision: "APPROVE", note: "" })));
    expect(await decide(as("setA", ALL))).toBe("HR_SALARY_OWN");
    expect(await decide({ ...as("setA", ALL), id: who.setA.toUpperCase(), role: "SUPER_ADMIN" })).toBe("HR_SALARY_OWN");
    // Two at once: one decision.
    expect((await Promise.all([decide(as("setB")), decide(as("hal", ALL))])).sort()).toEqual(["HR_SALARY_STATE", "allowed"]);
    expect(await refusal(run(() => setup.proposeSalaryEntries(as("setA"), { entries: [personEntry(who.setA)] })))).toBe("HR_SALARY_OWN");
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [personEntry(who.setB)] }));
    const [own] = await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" } });
    expect(await refusal(run(() => setup.decideSalaryEntries(as("setB"), { ids: [own!.id], decision: "APPROVE", note: "" })))).toBe("HR_SALARY_OWN");
  });

  it("only a super admin gives access, and never to themselves", async () => {
    const lists = { version: 1, prepareIds: [who.prep], approveIds: [who.appr], setupIds: [], viewIds: [], proofIds: [], fileIds: [], keepYears: 8, peopleSeeOwn: false };
    expect(await refusal(run(() => access.saveSalaryAccess(as("root2"), { ...lists, approveIds: [who.root2] })))).toBe("HR_SALARY_OWN");
    expect(await refusal(run(() => access.saveSalaryAccess(as("hal", ALL), lists)))).toBe("HR_SALARY_NOT_FOUND");
    expect(await run(() => access.saveSalaryAccess(as("root2"), lists))).toMatchObject({ version: 2, keepYears: 8 });
    // The super admin sees no salary by being one.
    expect(await refusal(run(() => views.listSalaryRuns(as("root"))))).toBe("HR_SALARY_NOT_FOUND");
  });

  it("nobody enters a loan, a note or a correction about their own pay, or opens their own line in a run", async () => {
    expect(await refusal(run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { userId: who.prep, month: "2026-04", label: "Bonus", amount: "5000", agreement: "Me" })))).toBe("HR_SALARY_OWN");
    const v = await started("2026-04", "prep2");
    expect(await refusal(run(() => runs.noteSalaryPerson(as("prep"), v.id, who.prep, { seen: v.seen, code: "LEAVE_OUT", note: "x" })))).toBe("HR_SALARY_OWN");
    expect(await refusal(run(() => views.getSalaryRunPerson(as("prep"), v.id, who.prep)))).toBe("HR_SALARY_NOT_FOUND");
    const people = await run(() => views.listSalaryRunPeople(as("prep"), v.id, {}));
    expect(people.items.find((p) => p.userId === who.prep)).toMatchObject({ own: true, gross: null, deductions: null, netPay: null, flags: [] });
    expect(people.items.find((p) => p.userId === who.ana)).toMatchObject({ own: false, netPay: "98000.00" });
    expect(JSON.stringify((await get(v.id, "prep")).unusual)).not.toContain(who.prep);
  });
});

describe("an approval", () => {
  it("happens once, however many send it at once, and the same request again changes nothing", async () => {
    const v = await send(await started("2026-04"));
    const body = { seen: v.seen, fingerprint: v.fingerprint };
    const answers = await run(() => Promise.all((["appr", "appr2", "appr", "appr2", "appr"] as const).map((k) => refusal(runs.approveSalaryRun(as(k), v.id, body)))));
    expect(answers.filter((a) => a === "allowed").length).toBeGreaterThan(0);
    const row = await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: v.id } });
    expect(row).toMatchObject({ state: "APPROVED", version: v.seen + 1 });
    expect(await tenant.auditLog.count({ where: { action: "hr.salary_run_approved" } })).toBe(1);
    const winner = row.approvedById === who.appr ? "appr" : "appr2";
    expect((await approve(v, winner)).state).toBe("APPROVED");
    expect(await refusal(approve(v, winner === "appr" ? "appr2" : "appr"))).toBe("HR_SALARY_STATE");
    expect((await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: v.id } })).version).toBe(row.version);
  });

  it("is for the very figures on the screen: an old screen, a changed record and a changed figure are all refused", async () => {
    let v = await started("2026-04");
    const old = v;
    // Worked out again from the same records it is the same; from others it is not.
    expect((await worked(v.id)).fingerprint).toBe(old.fingerprint);
    await run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { userId: who.ana, month: "2026-04", label: "Bonus", amount: "5000", agreement: "Letter" }));
    v = await send(await worked(v.id));
    expect(v.fingerprint).not.toBe(old.fingerprint);
    expect(await refusal(approve({ ...v, fingerprint: old.fingerprint }))).toBe("HR_SALARY_CHANGED");
    expect(await refusal(approve({ ...v, fingerprint: "0".repeat(64) }))).toBe("HR_SALARY_CHANGED");
    expect(await refusal(approve({ ...v, seen: v.seen - 1 }))).toBe("HR_SALARY_CHANGED");
    // A record changed after sending.
    await addPay("ana", "2026-03-01", { ...ANA, Special: 360_000 });
    expect(await told(approve(v))).toContain("has changed. Work it out again.");
    expect(await get(v.id)).toMatchObject({ state: "READY", outOfDate: true });
    // Somebody writes other figures into the database, with the right key: the mark doesn't fit the approved whole.
    v = await send(await worked(v.id));
    const row = await tenant.hrSalaryResult.findFirstOrThrow({ where: { userId: who.ben } });
    await run(async () => {
      const w = { userId: who.ben, state: "OK" as const, code: null, reason: null, input: null, result: null, sums: null, uses: { items: [], corrections: [], batches: [] } };
      await tenant.hrSalaryResult.update({ where: { id: row.id }, data: sealResult(row.id, "guessed", w), select: { id: true } });
    });
    expect(await refusal(approve(v))).toBe("HR_SALARY_STATE");
    expect((await tenant.auditLog.findFirstOrThrow({ where: { action: "hr.salary_run_refused" }, orderBy: { createdAt: "desc" } })).metadata).toMatchObject({ reason: "MARK" });
    expect((await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: v.id } })).state).toBe("READY");
  });

  it("is refused when the attendance month was opened or locked again meanwhile", async () => {
    const v = await send(await started("2026-04"));
    await tenant.payrollMonthLock.update({ where: { month: "2026-04" }, data: { status: "UNLOCKED" } });
    expect(await refusal(approve(v))).toBe("HR_SALARY_STATE");
    await lock("2026-04");
    // The same figures in a new version are still another month than the one on the screen.
    const again = await get(v.id);
    expect(again).toMatchObject({ state: "READY", outOfDate: true });
    expect((await worked(v.id)).attendanceVersion).toBe(2);
  });

  it("closes the month: nothing changes it, not even a calculation that is still running", async () => {
    const run1 = (await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }))).id;
    // One calculation hangs; its server is gone. A second one is made, sent and approved.
    const stale = randomUUID();
    await tenant.hrSalaryRun.update({ where: { id: run1 }, data: { state: "CALCULATING", pendingCalcId: stale, heartbeatAt: new Date(Date.now() - 10 * 60_000) } });
    const v = await approve(await send(await worked(run1)));
    const before = await stored();
    const row = await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: run1 }, omit: { saltEnc: false } });
    // Now the first one wakes up.
    await run(() => calc.calculateRun(row, stale));
    expect(await stored()).toEqual(before);
    const seen = v.seen;
    const tries: Array<[string, () => Promise<unknown>]> = [
      ["calculate", () => runs.calculateSalaryRun(as("prep"), v.id, { seen })],
      ["send", () => runs.sendSalaryRun(as("prep"), v.id, { seen, fingerprint: v.fingerprint })],
      ["send back", () => runs.sendBackSalaryRun(as("appr"), v.id, { seen, reason: "x" })],
      ["discard", () => runs.discardSalaryRun(as("prep"), v.id, { seen })],
      ["note", () => runs.noteSalaryPerson(as("prep"), v.id, who.ana, { seen, code: "LEAVE_OUT", note: "x" })],
      ["start", () => runs.startSalaryRun(as("prep"), { month: "2026-04" })]
    ];
    for (const [name, attempt] of tries) expect(await refusal(run(attempt)), name).toBe("HR_SALARY_STATE");
    expect(await refusal(entries([{ kind: "POLICY", policy: "WORKED_OUT_BY", fromMonth: "2026-04", values: { by: "PROVIDER" } }]))).toBe("HR_SALARY_STATE");
    expect(await stored()).toEqual(before);
  });

  it("is not changed by a calculation that was overtaken just before it wrote its results", async () => {
    const { id } = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }));
    await tenant.hrSalaryRun.update({ where: { id }, data: { state: "CALCULATING", pendingCalcId: "slow", heartbeatAt: new Date() } });
    const row = await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id }, omit: { saltEnc: false } });
    let approvedThen: unknown = null;
    // Past its last sign of life the slow one stands still. Another one is made, sent and approved, then the slow one goes on.
    const slow = tenant.$extends({
      query: {
        hrSalaryResult: {
          async createMany({ args, query }) {
            if (approvedThen === null) {
              await tenant.hrSalaryRun.update({ where: { id }, data: { heartbeatAt: new Date(Date.now() - calc.CALCULATION_DEAD_MS - 1000) } });
              await approve(await send(await worked(id)));
              approvedThen = await stored();
            }
            return query(args);
          }
        }
      }
    }) as unknown as PrismaClient;
    await runInTenant(slow, () => calc.calculateRun(row, "slow"), ORG, "hr-salary-integration");
    expect(approvedThen).not.toBeNull();
    expect(await stored()).toEqual(approvedThen);
    expect((await get(id)).state).toBe("APPROVED");
  });

  it("needs the month before to be approved or thrown away, and the months of the tax year", async () => {
    await lock("2026-05");
    const april = await started("2026-04");
    let may = await started("2026-05");
    expect((await get(may.id, "prep2")).refused.map((r) => r.code)).toEqual(["EARLIER_MONTHS_MISSING", "EARLIER_MONTHS_MISSING", "EARLIER_MONTHS_MISSING"]);
    await approve(await send(april));
    may = await worked(may.id);
    expect(may.counts.OK).toBe(3);
    // What was paid before the program came in stands in the set-up instead.
    await lock("2026-07");
    await entries(STAFF.map((k) => personEntry(who[k], { opening: { upTo: "2026-06", taxable: "300000", professionalTax: "600", taxDeducted: "0", stateInsuranceInPeriod: false } }, "2026-07")));
    await run(() => runs.discardSalaryRun(as("prep"), may.id, { seen: may.seen }));
    const july = await started("2026-07");
    expect(july.counts.OK).toBe(3);
    expect(july.blockers).toEqual([]);
  });
});

describe("a calculation", () => {
  it("that stops in the middle leaves the last figures, no half ones, and no amount in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const good = await started("2026-04");
    const before = await tenant.hrSalaryResult.findMany({ orderBy: { id: "asc" } });
    boom.after = 1;
    const v = await worked(good.id);
    expect(v).toMatchObject({ state: "READY", outOfDate: true, fingerprint: good.fingerprint, stopped: "The calculation stopped because of a fault. Start it again." });
    expect(await tenant.hrSalaryResult.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    expect(JSON.stringify(log.mock.calls)).not.toContain("98000");
    expect(log).toHaveBeenCalled();
    boom.after = null;
    expect(await worked(good.id)).toMatchObject({ state: "READY", outOfDate: false, stopped: null });
  });

  it("that a stopped server left behind can be started again, and only one runs at a time", async () => {
    const { id } = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }));
    await tenant.hrSalaryRun.update({ where: { id }, data: { state: "CALCULATING", pendingCalcId: "gone", heartbeatAt: new Date() } });
    const { seen } = await get(id);
    // Alive: the request finds one running and starts none.
    expect(await run(() => runs.calculateSalaryRun(as("prep"), id, { seen }))).toMatchObject({ state: "CALCULATING" });
    expect((await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id } })).pendingCalcId).toBe("gone");
    await tenant.hrSalaryRun.update({ where: { id }, data: { heartbeatAt: new Date(Date.now() - calc.CALCULATION_DEAD_MS - 1000) } });
    expect((await get(id)).state).toBe("NEW");
    await run(() => Promise.all(Array.from({ length: 5 }, () => refusal(runs.calculateSalaryRun(as("prep"), id, { seen })))));
    expect(await get(id)).toMatchObject({ state: "READY", counts: { OK: 3 } });
    expect(await tenant.hrSalaryResult.count()).toBe(3);
  });

  it("starts once for a month, and the same request again finds the same run", async () => {
    const answers = await run(() => Promise.all(Array.from({ length: 5 }, () => runs.startSalaryRun(as("prep"), { month: "2026-04" }).then((v) => v.id, (e: { code: string }) => e.code))));
    expect(await tenant.hrSalaryRun.count()).toBe(1);
    const [{ id }] = (await tenant.hrSalaryRun.findMany()) as [{ id: string }];
    expect(new Set(answers.filter((a) => a !== "HR_SALARY_STATE" && a !== "HR_REQUEST_BUSY"))).toEqual(new Set([id]));
    expect((await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }))).id).toBe(id);
  });
});

describe("a correction", () => {
  const check = (month: string) => run(() => fixes.checkSalaryMonth(as("prep"), { month }));
  const list = () => run(() => fixes.listSalaryCorrections(as("view")));
  const accept = async (key: Who = "prep") => {
    const [c] = (await list()).items.filter((i) => i.state === "PROPOSED");
    return run(() => fixes.decideSalaryCorrection(as(key), c!.id, { version: c!.version, decision: "ACCEPT", note: "Seen" }));
  };
  it("comes from a month that was opened again, goes into the next run, and a second one is measured against the first", async () => {
    await approved("2026-04");
    const april = await stored();
    expect((await list()).toCheck).toEqual([]);
    // Ten days of absence that nobody had entered.
    const ten = daysOf("2026-04").slice(0, 10);
    await lock("2026-04", { ben: { absent: ten } });
    expect((await list()).toCheck).toEqual(["2026-04"]);
    // It reads many months, so it comes with the first page only.
    expect(await run(() => fixes.listSalaryCorrections(as("view"), { page: "2" }))).toEqual({ items: [], total: 0, page: 2 });
    expect(await check("2026-04")).toMatchObject({ checked: 2, proposed: 1, refused: [] });
    // Asked again: nothing new.
    expect(await check("2026-04")).toMatchObject({ proposed: 0 });
    const first = await accept();
    // Wages of 15,000 become 10,000: 600 of the own provident fund was too much. Listed, not paid back.
    expect(first).toMatchObject({ forMonth: "2026-04", state: "ACCEPTED", earnings: "-6666.67", net: "-6666.67", lines: [] });
    expect(line(first.tooHigh, "PF_EMPLOYEE")).toBe("600.00");
    expect(await check("2026-04")).toMatchObject({ proposed: 0, refused: [{ userId: who.ben }] });
    await lock("2026-05");
    const may = await approved("2026-05");
    const paidMay = await figures(may.id, "ben");
    expect(paidMay).toMatchObject({ gross: "20000.00" });
    expect([line(paidMay.deductions, "PF_EMPLOYEE"), line(paidMay.tooHigh, "PF_EMPLOYEE")]).toEqual(["1800.00", "600.00"]);
    expect(may.unusual.find((u) => u.flag === "TOO_HIGH")?.reasons[0]).toContain("For April 2026.");
    expect((await list()).items).toMatchObject([{ state: "PAID", paidIn: "2026-05" }]);
    // Five of the ten days were sick leave after all: half of it goes back.
    await lock("2026-04", { ben: { absent: ten.slice(0, 5) } });
    expect(await check("2026-04")).toMatchObject({ proposed: 1 });
    const second = await accept("prep2");
    expect(second.earnings).toBe("3333.34");
    await lock("2026-06");
    const june = await send(await started("2026-06"));
    expect(line((await figures(june.id, "ben")).earnings, "ARREARS_")).toBe("3333.34");
    // Who accepted it had a hand in the run.
    expect(await refusal(approve(june, "prep2", ["hr:salary:approve"]))).toBe("HR_SALARY_OWN");
    await approve(june);
    expect(await check("2026-04")).toMatchObject({ proposed: 0 });
    // The approved month itself is as it was.
    const results = (await stored())[RESULTS];
    const ids = (april[RESULTS] as Array<{ id: string }>).map((r) => r.id);
    expect((results as Array<{ id: string }>).filter((r) => ids.includes(r.id))).toEqual(april[RESULTS]);
  });

  it("takes back what was paid too much within the limit, and carries the rest", async () => {
    await approved("2026-04");
    await lock("2026-04", { ben: { absent: daysOf("2026-04") } });
    await check("2026-04");
    await accept();
    await lock("2026-05");
    const may = await approved("2026-05");
    const f = await figures(may.id, "ben");
    expect(Number(line(f.deductions, "OVERPAID_"))).toBeGreaterThan(0);
    expect(Number(f.netPay)).toBeGreaterThanOrEqual(10_000);
    const carried = (await run(() => items.listSalaryItems(as("view"), "RECOVERY", {}))).items;
    expect(carried).toMatchObject([{ state: "ACTIVE", person: { id: who.ben }, ground: "OVERPAYMENT" }]);
    expect(Number(carried[0]!.open)).toBeGreaterThan(0);
  });

  it("rejected, is not proposed again, and nobody decides about their own", async () => {
    await approved("2026-04");
    await lock("2026-04", { ben: { absent: ["2026-04-01"] }, prep: { absent: ["2026-04-01"] } });
    // The one who asks is not checked: another person asks for them.
    expect(await check("2026-04")).toMatchObject({ checked: 2, proposed: 1 });
    expect(await run(() => fixes.checkSalaryMonth(as("prep2"), { month: "2026-04" }))).toMatchObject({ checked: 3, proposed: 1 });
    const rows = await tenant.hrSalaryCorrection.findMany();
    const of = (key: Who) => rows.find((r) => r.userId === who[key])!;
    const decide = (key: Who, id: string, decision: string) => refusal(run(() => fixes.decideSalaryCorrection(as(key), id, { version: 1, decision, note: "x" })));
    expect(await decide("prep", of("prep").id, "ACCEPT")).toBe("HR_SALARY_OWN");
    expect(await decide("prep", of("ben").id, "REJECT")).toBe("allowed");
    expect(await check("2026-04")).toMatchObject({ proposed: 0 });
    // Two at once: one decision.
    expect((await Promise.all([decide("prep2", of("prep").id, "ACCEPT"), decide("prep2", of("prep").id, "REJECT")])).filter((a) => a === "allowed").length).toBeGreaterThan(0);
    expect((await tenant.hrSalaryCorrection.findUniqueOrThrow({ where: { id: of("prep").id } })).version).toBeLessThanOrEqual(3);
  });
});

describe("expenses", () => {
  const claimOf = async (key: Who, total: string) => (await tenant.hrExpenseClaim.create({ data: { code: `E${randomBytes(4).toString("hex")}`, personId: who[key], title: "Taxi", status: "APPROVED", currency: "INR", total, rates: [], approvedAt: new Date() }, select: { id: true } })).id;
  const batch = (claimIds: string[], salaryMonth?: string) => run(() => batches.createHrExpenseBatch(as("hal"), { claimIds, ...(salaryMonth ? { salaryMonth } : {}) }));
  beforeEach(async () => {
    await tenant.hrExpenseSettings.create({ data: { id: "default", ...HR_DEFAULT_EXPENSE_SETTINGS, receiptAbove: "500", version: 1, payerIds: [who.hal], updatedById: who.hal } });
  });
  it("are paid once: with the salary, or by hand", async () => {
    const [a, b] = [await claimOf("ana", "1234.50"), await claimOf("ben", "500")];
    const withPay = await batch([a], "2026-04");
    const byHand = await batch([b]);
    expect([withPay.salaryMonth, withPay.can.markPaid, byHand.salaryMonth, byHand.can.markPaid]).toEqual(["2026-04", false, null, true]);
    // The same claim twice, in any mix.
    expect(await refusal(batch([a]))).not.toBe("allowed");
    const pay = (id: string) => refusal(run(() => batches.payHrExpenseBatch(as("hal"), id, { paidOn: "2026-05-01", reference: "UTR 9" })));
    expect(await pay(withPay.id)).toBe("HR_EXPENSE_STATE");
    const v = await approved("2026-04");
    expect(await figures(v.id, "ana")).toMatchObject({ gross: "100000.00", expensesTotal: "1234.50", netPay: "99235.00", rounding: "0.50" });
    expect((await figures(v.id, "ben")).expensesTotal).toBe("0.00");
    expect(await refusal(run(() => batches.cancelHrExpenseBatch(as("hal"), withPay.id)))).toBe("HR_EXPENSE_STATE");
    expect(await pay(withPay.id)).toBe("HR_EXPENSE_STATE");
    await run(() => runs.markSalaryRunPaid(as("prep"), v.id, { seen: v.seen, paidOn: "2026-05-06", reference: "NEFT 1" }));
    expect(await tenant.hrExpenseClaim.findUniqueOrThrow({ where: { id: a } })).toMatchObject({ status: "PAID" });
    expect(await tenant.hrExpenseBatch.findUniqueOrThrow({ where: { id: withPay.id } })).toMatchObject({ status: "PAID", reference: "NEFT 1", salaryRunId: v.id });
    // The next month has nothing of it.
    await lock("2026-05");
    expect((await figures((await started("2026-05")).id, "ana")).expensesTotal).toBe("0.00");
  });

  it("can't slip in after sending: the batch is refused, or the approval sees it", async () => {
    const claim = await claimOf("ana", "700");
    let v = await send(await started("2026-04"));
    expect(await refusal(batch([claim], "2026-04"))).toBe("HR_EXPENSE_STATE");
    v = await run(() => runs.sendBackSalaryRun(as("appr"), v.id, { seen: v.seen, reason: "Expenses" }));
    // At the same moment: sending and a new batch.
    const [sentIt, made] = await run(() => Promise.all([refusal(runs.sendSalaryRun(as("prep"), v.id, { seen: v.seen, fingerprint: v.fingerprint })), refusal(batches.createHrExpenseBatch(as("hal"), { claimIds: [claim], salaryMonth: "2026-04" }))]));
    expect([sentIt, made].filter((a) => a === "allowed")).toHaveLength(1);
  });

  it("of somebody the run doesn't pay stop it, and a batch without the module or in another currency is refused", async () => {
    const claim = await claimOf("cem", "700");
    const b = await batch([claim], "2026-04");
    const v = await started("2026-04");
    // Not in the month, and no last working day: nobody passes them over.
    expect(v.refused).toMatchObject([{ userId: who.cem, code: "NOT_IN_MONTH" }]);
    expect(v.blockers).toEqual([expect.stringContaining("could not be worked out: Salary cem Test."), expect.stringContaining("1 person with expenses in a batch for this month is not paid by this run: Salary cem Test.")]);
    await run(() => batches.cancelHrExpenseBatch(as("hal"), b.id));
    expect((await worked(v.id)).blockers).toEqual([]);
    await tenant.hrExpenseClaim.update({ where: { id: claim }, data: { currency: "USD" } });
    expect(await refusal(batch([claim], "2026-04"))).toBe("HR_EXPENSE_STATE");
  });
});

describe("the provider's files", () => {
  it("are the same bytes whether the salary is worked out here or not", async () => {
    const { renderPayrollCsv } = await import("../../src/services/hr-payroll/payroll-render.js");
    await lock("2026-04", { ben: { absent: ["2026-04-14"] } });
    const files = () => run(async () => {
      const out: string[] = [];
      for (const profile of hrPayrollProfiles) for (const corrections of [false, true]) out.push((await renderPayrollCsv({ month: "2026-04", profile, withBank: false, corrections, version: null, actor: as("hal") as never })).body);
      return out;
    });
    const before = await files();
    expect(before.every((f) => f.length > 50)).toBe(true);
    const v = await approved("2026-04");
    expect(await files()).toEqual(before);
    await run(() => runs.markSalaryRunPaid(as("prep"), v.id, { seen: v.seen, paidOn: "2026-05-06", reference: "NEFT 1" }));
    expect(await files()).toEqual(before);
  });
});

describe("what never leaves the sealed columns", () => {
  it("amounts are not in the log, the audit lines, the notices, the refusals or any open column", async () => {
    const calls = (["log", "info", "warn", "error"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const words: string[] = [];
    await run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { userId: who.ana, month: "2026-04", label: "Bonus", amount: "54321", agreement: "Letter 77" }));
    const v = await started("2026-04");
    await figures(v.id, "ana");
    words.push(await told(approve(v)), await told(send({ ...v, seen: 99 })));
    const done = await approve(await send(v));
    await run(() => runs.markSalaryRunPaid(as("prep"), v.id, { seen: done.seen, paidOn: "2026-05-06", reference: "NEFT 1" }));
    await lock("2026-04", { ben: { absent: ["2026-04-01"] } });
    await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    const net = await figures(v.id, "ana");
    const amounts = [...net.earnings, ...net.deductions, ...net.employerCosts].map((l) => l.amount).concat(net.netPay, net.gross).filter((a) => Number(a) > 1000).flatMap((a) => [a, a.replace(".00", ""), a.replace(".", "")]);
    expect(amounts.length).toBeGreaterThan(10);
    const audit = await tenant.auditLog.findMany({ where: { action: { startsWith: "hr.salary" } } });
    expect(audit.length).toBeGreaterThan(20);
    const columns = await stored();
    const open = JSON.stringify([words, sent.list, audit.map((a) => [a.action, a.entityId, a.metadata]), columns.slice(0, 6), calls.map((c) => c.mock.calls)]);
    for (const hidden of [...amounts, "54321", "Letter 77"]) expect(open.split(`"${hidden}`).length + open.split(` ${hidden}`).length, hidden).toBe(2);
    // Every line says whom it is about, or that it is about nobody.
    for (const a of audit) expect(a.metadata, a.action).toHaveProperty("subjectUserId");
  });

  it("another workspace can't open a figure of this one, even in the same tables", async () => {
    const v = await started("2026-04");
    const other = randomUUID();
    await expect(run(() => views.getSalaryRunPerson(as("view"), v.id, who.ana), other)).rejects.toThrow();
    expect(await tenant.auditLog.count({ where: { action: "hr.salary_result_viewed" } })).toBe(0);
  });

  it("moves all twenty-one sealed columns to a new key, and reads on with the new one alone", async () => {
    await run(() => items.addSalaryItem(as("prep"), "LOAN", { userId: who.ana, month: "2026-04", label: "Laptop", amount: "10000", instalment: "4000", yearlyInterestPercent: null, agreement: "Letter" }));
    let v = await started("2026-04");
    v = await run(() => runs.noteSalaryPerson(as("prep"), v.id, who.ana, { seen: v.seen, code: "NET_UP", note: "A note" }));
    await approve(await send(v));
    await lock("2026-04", { ben: { absent: ["2026-04-01"] } });
    await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    const [c] = (await run(() => fixes.listSalaryCorrections(as("view")))).items;
    await run(() => fixes.decideSalaryCorrection(as("prep"), c!.id, { version: c!.version, decision: "REJECT", note: "No" }));
    await lock("2026-05");
    let may = await send(await started("2026-05"));
    may = await run(() => runs.sendBackSalaryRun(as("appr"), may.id, { seen: may.seen, reason: "Look at Ben's 1,234" }));
    expect(may.sentBackReason).toBe("Look at Ben's 1,234");
    // May isn't approved, so nobody can be worked out in June: a sealed reason for each.
    await lock("2026-06");
    expect((await started("2026-06")).refused).toHaveLength(3);
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [personEntry(who.ana, {}, "2026-06")] }));
    const [waits] = await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" } });
    await run(() => setup.decideSalaryEntries(as("setB"), { ids: [waits!.id], decision: "REJECT", note: "Not at 1,234" }));
    expect((await run(() => setup.getSalarySetup(as("setA"), { month: "2026-06", userId: who.ana }))).entries.find((e) => e.id === waits!.id)?.note).toBe("Not at 1,234");
    // What people wrote is in no open column.
    expect(JSON.stringify(await stored())).not.toContain("1,234");
    const NEW = `v9:${randomBytes(32).toString("hex")}`;
    // Other test files leave rows of other workspaces behind, which this one can't open.
    const columns = HR_CIPHER_COLUMNS.filter((c) => c.table.startsWith("HrSalary"));
    const rekey = async (raw: string) => (await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 2, columns, ring: parseHrKeyRing(raw)! }))).columns;
    const moved = await rekey(`${process.env.HR_DATA_KEYS},${NEW}`);
    expect(moved.map((x) => `${x.table}.${x.column}`).sort()).toEqual(["HrSalaryBonusLine.dataEnc", "HrSalaryBonusYear.decisionsEnc", "HrSalaryBonusYear.replacedEnc", "HrSalaryBonusYear.sentBackReasonEnc", "HrSalaryClaim.detailsEnc", "HrSalaryClaim.reasonEnc", "HrSalaryCorrection.detailsEnc", "HrSalaryCorrection.noteEnc", "HrSalaryEntry.detailsEnc", "HrSalaryEntry.noteEnc", "HrSalaryFile.reasonEnc", "HrSalaryItem.detailsEnc", "HrSalaryMovement.amountsEnc", "HrSalaryNote.noteEnc", "HrSalaryPreviousIncome.changeReasonEnc", "HrSalaryPreviousIncome.detailsEnc", "HrSalaryPreviousIncome.reasonEnc", "HrSalaryProof.dataKeyEnc", "HrSalaryProof.nameEnc", "HrSalaryResult.inputEnc", "HrSalaryResult.refusalEnc", "HrSalaryResult.resultEnc", "HrSalaryResult.sumsEnc", "HrSalaryRun.saltEnc", "HrSalaryRun.sentBackReasonEnc", "HrSalaryRun.totalsEnc", "HrSalarySettlement.decisionsEnc"]);
    // Nobody has declared anything or made a file here: hr-salary-tax and hr-salary-outputs.integration.test.ts move those.
    const declared = (table: string) => ["HrSalaryClaim", "HrSalaryPreviousIncome", "HrSalaryProof", "HrSalaryFile", "HrSalarySettlement", "HrSalaryBonusYear", "HrSalaryBonusLine"].includes(table);
    for (const x of await rekey(NEW)) expect([x.table, x.column, x.byVersion, x.unknown]).toEqual([x.table, x.column, declared(x.table) ? {} : { v9: expect.any(Number) }, 0]);
  });
});

describe("somebody who has left", () => {
  it("keeps approved results for the time that is set, then loses every amount while the run keeps its totals", async () => {
    await run(() => items.addSalaryItem(as("prep"), "LOAN", { userId: who.ben, month: "2026-04", label: "Laptop", amount: "10000", instalment: "1000", yearlyInterestPercent: null, agreement: "Letter" }));
    const v = await approved("2026-04");
    await lock("2026-05");
    const trial = await started("2026-05");
    const untils = () => run(async () => new Map((await subject.salaryEraseItems(tenant as never, who.ben)).map((i) => [i.rowId, i.until])));
    const april = (await tenant.hrSalaryResult.findFirstOrThrow({ where: { userId: who.ben, runId: v.id } })).id;
    const may = (await tenant.hrSalaryResult.findFirstOrThrow({ where: { userId: who.ben, runId: trial.id } })).id;
    // No time is set: nothing approved is ever due. What was never approved is no wage record.
    expect([(await untils()).get(`result:${april}`), (await untils()).get(`result:${may}`)]).toEqual([subject.SALARY_NO_TIME_SET, null]);
    await run(() => access.saveSalaryAccess(as("root"), { version: 1, prepareIds: [who.prep], approveIds: [who.appr], setupIds: [who.setA], viewIds: [who.view], proofIds: [], fileIds: [], keepYears: 8, peopleSeeOwn: false }));
    const due = await untils();
    expect(due.get(`result:${april}`)).toBe("2035-03-31");
    expect([...due.keys()].map((k) => k.split(":")[0]).sort()).toEqual(["entry", "item", "result", "result"]);
    // The planner of the erase: not before both clocks, and never under a legal hold.
    const { planHrErase } = await import("../../src/services/hr-retention/anonymiser.js");
    await tenant.user.update({ where: { id: who.ben }, data: { status: "INACTIVE", lastWorkingDate: new Date("2026-06-30") } });
    const plan = (day: string, status = "OPEN") => run(() => planHrErase(tenant as never, { kind: "USER", userId: who.ben }, day, { caseRow: { status, holdUntil: null } }));
    const dueOn = async (day: string) => (await plan(day))!.plan.due.filter((d) => d.category === "salary").map((d) => d.rowId);
    expect(await dueOn("2034-12-31")).toEqual([`result:${may}`]);
    expect(await dueOn("2035-03-31")).toHaveLength(4);
    expect((await plan("2036-01-01", "HELD"))!.blockers).toContain("HELD");
    await run(() => tenant.$transaction((tx) => subject.eraseSalaryTx(tx as never, [...due.keys()], new Date())));
    const row = await tenant.hrSalaryResult.findUniqueOrThrow({ where: { id: april }, omit: { inputEnc: false, resultEnc: false, sumsEnc: false } });
    expect(row).toMatchObject({ inputEnc: null, resultEnc: null, sumsEnc: null, erasedAt: expect.any(Date), state: "OK" });
    expect(await untils()).toEqual(new Map());
    const after = await get(v.id);
    expect(after).toMatchObject({ counts: { OK: 3 }, totals: { netPay: v.totals!.netPay } });
    expect((await run(() => views.getSalaryRunPerson(as("view"), v.id, who.ben))).figures).toBeNull();
    expect((await run(() => views.listSalaryRunPeople(as("view"), v.id, {}))).items.find((p) => p.userId === who.ben)).toMatchObject({ netPay: null });
    expect((await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }))).checked).toBe(1);
  });
});

/* ---------- What the two reviews found ---------- */

describe("somebody who left in an earlier month", () => {
  const leave = (key: Who, day: string) => tenant.user.update({ where: { id: who[key] }, data: { status: "INACTIVE", lastWorkingDate: new Date(day) } });
  const without = (month: string) => lockMonth(tenant, month, rowsOf().filter((r) => r.userId !== who.ben));
  it("is still paid a correction and an expense, by a result of their own", async () => {
    await approved("2026-04");
    await lock("2026-05", { ben: { lastWorkingDate: "2026-05-31" } });
    await leave("ben", "2026-05-31");
    // There is no exit of theirs, so no settlement either: somebody has to say why.
    const may = await started("2026-05");
    expect(may.blockers).toEqual([expect.stringContaining("no accepted exit")]);
    await approve(await send(await run(() => runs.noteSalaryPerson(as("prep"), may.id, who.ben, { seen: may.seen, code: "NOT_SETTLED", note: "Nothing else is due." }))));
    // A rise from April that was approved late: 36,000 a year more, 3,000 a month, for two months. The wages are 18,000, still above the
    // ceiling of the provident fund, so there is no contribution; the tax of so small a pay is nothing.
    await addPay("ben", "2026-04-01", { ...BEN, Special: 96_000 }, new Date());
    for (const month of ["2026-04", "2026-05"]) expect(await run(() => fixes.checkSalaryMonth(as("prep"), { month }))).toMatchObject({ proposed: 1 });
    for (const c of (await run(() => fixes.listSalaryCorrections(as("view")))).items) {
      expect(c).toMatchObject({ earnings: "3000.00", net: "3000.00", lines: [], tooHigh: [] });
      await run(() => fixes.decideSalaryCorrection(as("prep"), c.id, { version: c.version, decision: "ACCEPT", note: "Late rise" }));
    }
    await without("2026-06");
    let v = await started("2026-06");
    expect(v).toMatchObject({ counts: { OK: 3, REFUSED: 0 }, blockers: [] });
    expect(await figures(v.id, "ben")).toMatchObject({ gross: "6000.00", deductions: [], employerCosts: [], netPay: "6000.00", owed: "0.00" });
    expect(v.unusual.filter((u) => u.userId === who.ben).map((u) => u.flag)).toEqual(["LAST_PAY"]);
    // Another account than the last one the program knows: somebody has to look.
    await tenant.employeeProfile.update({ where: { userId: who.ben }, data: { bankAccountIdx: "bank-new" }, select: { userId: true } });
    v = await worked(v.id);
    expect(v.blockers).toEqual(["1 unusual change has no reason: Salary ben Test. Write a note for each."]);
    await tenant.employeeProfile.update({ where: { userId: who.ben }, data: { bankAccountIdx: "bank-ben" }, select: { userId: true } });
    v = await approve(await send(await worked(v.id)));
    expect((await tenant.hrSalaryCorrection.findMany()).map((c) => [c.state, c.inRunId])).toEqual([["PAID", v.id], ["PAID", v.id]]);
    // Settled: the next month doesn't know them any more, and the month after leaving is nothing to work out again.
    await without("2026-07");
    expect((await started("2026-07")).counts).toEqual({ OK: 2, REFUSED: 0, LEFT_OUT: 0 });
    expect(await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-06" }))).toMatchObject({ checked: 1, refused: [] });
  });

  it("with a loan that nothing can settle stops the run by name, until it is closed: and who closed it can't approve", async () => {
    await run(() => items.addSalaryItem(as("prep"), "LOAN", { userId: who.ben, month: "2026-04", label: "Laptop", amount: "90000", instalment: "1000", yearlyInterestPercent: null, agreement: "Letter" }));
    await approved("2026-04");
    await leave("ben", "2026-04-30");
    await without("2026-05");
    let v = await started("2026-05");
    // 90,000 - 1,000 taken in April.
    expect((await run(() => items.listSalaryItems(as("view"), "LOAN", {}))).items).toMatchObject([{ open: "89000.00" }]);
    expect(v.unusual.filter((u) => u.userId === who.ben).map((u) => u.flag).sort()).toEqual(["LAST_PAY", "LEAVER_REST", "ZERO_PAY"]);
    expect(v.blockers).toEqual(["Something stays open of 1 person who has left: Salary ben Test. Settle it or close it, or write a note for each."]);
    expect(await refusal(send(v))).toBe("HR_SALARY_STATE");
    const [loan] = (await run(() => items.listSalaryItems(as("view"), "LOAN", {}))).items;
    await run(() => items.closeSalaryItem(as("prep2"), "LOAN", loan!.id, { version: loan!.version, reason: "Given up" }));
    expect(await refusal(send(v))).toBe("HR_SALARY_STATE");
    v = await worked(v.id);
    expect(v).toMatchObject({ counts: { OK: 2, REFUSED: 0 }, blockers: [], closed: [{ userId: who.ben, name: "Salary ben Test", kind: "LOAN", how: "CLOSED", label: "Laptop", by: "Salary prep2 Test" }] });
    v = await send(v);
    expect(await refusal(approve(v, "prep2", ["hr:salary:approve"]))).toBe("HR_SALARY_OWN");
    expect(await run(() => views.getSalaryRun(as("prep2", ["hr:salary:approve"]), v.id))).toMatchObject({ can: { approve: false }, approveBarred: expect.stringContaining("You had a hand in this run") });
    v = await approve(v);
    expect(v.closed).toHaveLength(1);
    // Listed once.
    await without("2026-06");
    expect((await started("2026-06")).closed).toEqual([]);
  });
});

describe("what an approver has to know", () => {
  it("nobody approves a run with something special about their own pay, and is told who can", async () => {
    await addPay("appr", "2026-01-01", ANA);
    await entries([personEntry(who.appr)]);
    await lockMonth(tenant, "2026-04", [...rowsOf(), { userId: who.appr }]);
    let v = await started("2026-04");
    // Their usual pay alone is no reason.
    expect(await get((await send(v)).id, "appr")).toMatchObject({ can: { approve: true }, approveBarred: null });
    v = await run(async () => runs.sendBackSalaryRun(as("appr"), v.id, { seen: (await get(v.id)).seen, reason: "x" }));
    await run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { userId: who.appr, month: "2026-04", label: "Bonus", amount: "5000", agreement: "Letter" }));
    v = await send(await worked(v.id));
    expect(await get(v.id, "appr")).toMatchObject({ can: { approve: false }, approveBarred: expect.stringContaining("Another approver is needed.") });
    expect(await refusal(approve(v))).toBe("HR_SALARY_OWN");
    expect((await approve(v, "appr2")).state).toBe("APPROVED");
    // A change without a reason counts too: another bank account.
    await lockMonth(tenant, "2026-05", [...rowsOf(), { userId: who.appr }]);
    await tenant.employeeProfile.update({ where: { userId: who.appr }, data: { bankAccountIdx: "bank-else" }, select: { userId: true } });
    let may = await started("2026-05");
    may = await run(() => runs.noteSalaryPerson(as("prep"), may.id, who.appr, { seen: may.seen, code: "NEW_BANK", note: "Seen" }));
    may = await send(may);
    await tenant.employeeProfile.update({ where: { userId: who.appr }, data: { bankAccountIdx: "bank-appr" }, select: { userId: true } });
    expect(await refusal(approve(may))).toBe("HR_SALARY_OWN");
  });

  it("the list names nobody to themselves, and says nothing about the reader's own refusal", async () => {
    await tenant.employeeProfile.update({ where: { userId: who.prep }, data: { panEnc: null }, select: { userId: true } });
    const v = await started("2026-04", "prep2");
    const mineSeen = await get(v.id, "prep");
    await tenant.employeeProfile.update({ where: { userId: who.prep }, data: { panEnc: "sealed-for-the-test" }, select: { userId: true } });
    expect(mineSeen.refused).toMatchObject([{ userId: who.prep, code: "OWN", reason: "This is about you. Ask another person who prepares salary." }]);
    expect(mineSeen.blockers[0]).toBe("1 person could not be worked out. Solve each, or leave them out with a reason.");
    expect(v.refused).toMatchObject([{ userId: who.prep, code: "NO_PAN" }]);
  });

  it("a rejected overpayment is on the next run, and who rejected it can't approve", async () => {
    await approved("2026-04");
    await lock("2026-04", { ben: { absent: ["2026-04-01"] } });
    await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    const [c] = (await run(() => fixes.listSalaryCorrections(as("view")))).items;
    await run(() => fixes.decideSalaryCorrection(as("prep2"), c!.id, { version: c!.version, decision: "REJECT", note: "Let it be" }));
    await lock("2026-05");
    const v = await send(await started("2026-05"));
    expect(v.closed).toMatchObject([{ userId: who.ben, kind: "OVERPAYMENT", how: "REJECTED", label: "2026-04", by: "Salary prep2 Test" }]);
    expect(await refusal(approve(v, "prep2", ["hr:salary:approve"]))).toBe("HR_SALARY_OWN");
    await approve(v);
    expect(await tenant.hrSalaryGiveUp.findMany()).toMatchObject([{ how: "REJECTED", byId: who.prep2, inRunId: v.id }]);
  });

  it("another approved month before this one makes the run out of date", async () => {
    const april = await approved("2026-04");
    await lock("2026-05");
    const v = await started("2026-05");
    const { fingerprint } = await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: april.id } });
    await tenant.hrSalaryRun.update({ where: { id: april.id }, data: { fingerprint: "0".repeat(64) } });
    expect(await told(send(v))).toContain("has changed. Work it out again.");
    await tenant.hrSalaryRun.update({ where: { id: april.id }, data: { fingerprint } });
  });
});

describe("money that waits", () => {
  it("what a person owes becomes a recovery that the next run shows and takes", async () => {
    const opening = { upTo: "2026-11", taxable: "160000", professionalTax: "0", taxDeducted: "0", stateInsuranceInPeriod: false };
    await entries(STAFF.map((k) => personEntry(who[k], { opening }, "2026-12")));
    await lock("2026-12", { ben: { absent: daysOf("2026-12") } });
    let v = await started("2026-12");
    // Nothing is left to take 50 from, so the limit for deductions is passed: somebody has to look.
    v = await run(() => runs.noteSalaryPerson(as("prep"), v.id, who.ben, { seen: v.seen, code: "ABOVE_LIMIT", note: "No pay in December" }));
    v = await approve(await send(v));
    // No pay in December, and 50 for the welfare fund of the example.
    expect(await figures(v.id, "ben")).toMatchObject({ gross: "0.00", netPay: "0.00", owed: "50.00" });
    expect(v.unusual.find((u) => u.userId === who.ben && u.flag === "OWED")?.reasons[0]).toContain("as a recovery");
    expect((await run(() => items.listSalaryItems(as("view"), "RECOVERY", {}))).items).toMatchObject([{ person: { id: who.ben }, label: "Owed from the salary of December 2026", ground: "ADVANCE", open: "50.00" }]);
    const [rest] = (await run(() => items.listSalaryItems(as("view"), "RECOVERY", {}))).items;
    const change = (over: object) => run(() => items.changeSalaryItem(as("prep"), "RECOVERY", rest!.id, { version: rest!.version, item: { userId: who.ben, month: rest!.month, label: rest!.label, amount: rest!.amount, ground: "ADVANCE", agreement: "Said to Ben", ...over } }));
    expect(await told(change({ amount: "51" }))).toContain("its amount can't be changed");
    await change({});
    await lock("2027-01");
    const january = await approved("2027-01");
    // 20,000 - 1,800 provident fund - 50. Its own kind of line, so that the journal books it against what was owed.
    expect(await figures(january.id, "ben")).toMatchObject({ gross: "20000.00", netPay: "18150.00", deductions: expect.arrayContaining([expect.objectContaining({ code: `OWED_BACK:${rest!.id}`, amount: "50.00" })]) });
    expect((await run(() => items.listSalaryItems(as("view"), "RECOVERY", { all: "1" }))).items).toMatchObject([{ state: "DONE", open: "0.00" }]);
  });

  it("a rejected difference isn't proposed by itself again, but a person can open it while it is still true", async () => {
    await approved("2026-04");
    const check = () => run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    const reject = async () => {
      const c = (await run(() => fixes.listSalaryCorrections(as("view")))).items.find((i) => i.state === "PROPOSED")!;
      return run(() => fixes.decideSalaryCorrection(as("prep"), c.id, { version: c.version, decision: "REJECT", note: "No" }));
    };
    const [one, two] = [{ ben: { absent: ["2026-04-01"] } }, { ben: { absent: ["2026-04-01", "2026-04-02"] } }];
    await lock("2026-04", one);
    await check();
    const first = await reject();
    expect(first.canReopen).toBe(true);
    await lock("2026-04", two);
    expect(await check()).toMatchObject({ proposed: 1 });
    await reject();
    // Back to the first one, which was rejected before the other: still not by itself.
    await lock("2026-04", one);
    expect(await check()).toMatchObject({ proposed: 0 });
    const second = (await tenant.hrSalaryCorrection.findMany({ orderBy: { createdAt: "asc" } }))[1]!;
    const open = (id: string, version: number, key: Who = "prep") => run(() => fixes.reopenSalaryCorrection(as(key), id, { version }));
    // What isn't true any more stays closed.
    expect(await told(open(second.id, second.version))).toContain("gives another result now");
    expect(await refusal(open(first.id, first.version - 1))).toBe("HR_SALARY_CHANGED");
    expect(await refusal(open(first.id, first.version, "view"))).toBe("HR_SALARY_NOT_FOUND");
    const again = await open(first.id, first.version);
    expect(again).toMatchObject({ state: "PROPOSED", decidedBy: null, canReopen: false });
    await run(() => fixes.decideSalaryCorrection(as("prep"), again.id, { version: again.version, decision: "ACCEPT", note: "Right after all" }));
    await lock("2026-05");
    // A day of thirty of 20,000.
    expect(line((await figures((await approved("2026-05")).id, "ben")).deductions, "OVERPAID_")).toBe("666.67");
  });

  it("no file for the bank for a batch that the salary pays", async () => {
    await tenant.hrExpenseSettings.create({ data: { id: "default", ...HR_DEFAULT_EXPENSE_SETTINGS, receiptAbove: "500", version: 1, payerIds: [who.hal], updatedById: who.hal } });
    const claim = (await tenant.hrExpenseClaim.create({ data: { code: `E${randomBytes(4).toString("hex")}`, personId: who.ana, title: "Taxi", status: "APPROVED", currency: "INR", total: "700", rates: [], approvedAt: new Date() }, select: { id: true } })).id;
    const b = await run(() => batches.createHrExpenseBatch(as("hal"), { claimIds: [claim], salaryMonth: "2026-04" }));
    expect(b.can.download).toBe(false);
    expect(await refusal(run(() => batches.hrExpenseBatchCsv(as("hal"), b.id)))).toBe("HR_EXPENSE_STATE");
  });

  it("pay in kind is refused in the set-up, and stops a person whose pay has it already", async () => {
    const kind = (label: string, wageClass: string) => ({ kind: "PART", label, fromMonth: FROM, values: { wageClass, taxable: true, professionalTax: false } });
    expect(await told(run(() => setup.proposeSalaryEntries(as("setA"), { entries: [kind("Meals", "IN_KIND")] })))).toContain("Pay in kind can't be used yet");
    // From before the rule: waiting, and approved.
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [kind("Meals", "COUNTED")] }));
    const [row] = await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" } });
    await tenant.hrSalaryEntry.update({ where: { id: row!.id }, data: { values: { wageClass: "IN_KIND", taxable: true, professionalTax: false } } });
    const decide = (decision: string) => told(run(() => setup.decideSalaryEntries(as("setB"), { ids: [row!.id], decision, note: "x" })));
    expect(await decide("APPROVE")).toContain("Pay in kind can't be used yet");
    await tenant.hrSalaryEntry.updateMany({ where: { kind: "PART", subject: { contains: "special" } }, data: { values: { wageClass: "IN_KIND", taxable: true, professionalTax: true } } });
    expect(await decide("REJECT")).toBe("allowed");
    expect((await started("2026-04")).refused.find((r) => r.userId === who.ana)).toMatchObject({ code: "NEEDS_DECISION", reason: expect.stringContaining("Pay in kind is not supported") });
  });
});

/* ---------- What the second review found ---------- */

describe("money that was given up", () => {
  const agreement = "Letter";
  const add = (kind: "LOAN" | "RECOVERY", over: object = {}, key: Who = "ana") => run(() => items.addSalaryItem(as("prep"), kind, { userId: who[key], month: "2026-04", label: kind === "LOAN" ? "Laptop" : "Advance", amount: "6000", agreement, ...(kind === "LOAN" ? { instalment: "1000", yearlyInterestPercent: null } : { ground: "ADVANCE" }), ...over }));
  const change = (i: { id: string; kind: string; version: number }, over: object, by: Who = "prep2", key: Who = "ana") => run(() => items.changeSalaryItem(as(by), i.kind as "LOAN", i.id, { version: i.version, item: { userId: who[key], month: "2026-04", label: i.kind === "LOAN" ? "Laptop" : "Advance", amount: "6000", agreement, ...(i.kind === "LOAN" ? { instalment: "1000", yearlyInterestPercent: null } : { ground: "ADVANCE" }), ...over } }));
  const APPROVE = ["hr:salary:approve"];

  it("by putting it off or making it lower is listed like a closing, once, and bars who did it", async () => {
    const loan = await add("LOAN");
    const recovery = await add("RECOVERY");
    // First out of sight, then closed there by somebody else: both stay on the list.
    const away = await change(loan, { month: "2999-12" });
    await run(() => items.closeSalaryItem(as("setA", ["hr:salary:prepare"]), "LOAN", away.id, { version: away.version, reason: "Old" }));
    await run(() => items.changeSalaryItem(as("hal", ["hr:salary:prepare"]), "RECOVERY", recovery.id, { version: recovery.version, item: { userId: who.ana, month: "2026-04", label: "Advance", amount: "1", ground: "ADVANCE", agreement } }));
    const v = await send(await started("2026-04"));
    expect(v.closed.map((c) => [c.kind, c.how, c.label, c.by])).toEqual([["LOAN", "LATER", "Laptop", "Salary prep2 Test"], ["LOAN", "CLOSED", "Laptop", "Salary setA Test"], ["RECOVERY", "LOWER", "Advance", "Salary hal Test"]]);
    for (const key of ["prep2", "setA", "hal"] as const) expect(await refusal(approve(v, key, APPROVE)), key).toBe("HR_SALARY_OWN");
    expect((await approve(v)).closed).toHaveLength(3);
    await lock("2026-05");
    expect((await started("2026-05")).closed).toEqual([]);
    expect((await get(v.id)).closed).toHaveLength(3);
  });

  it("by a lower instalment or a lower interest is listed too, also when the loan is in use; a higher one is not", async () => {
    const terms = (instalment: string, yearlyInterestPercent: string) => ({ instalment, yearlyInterestPercent });
    const loan = await add("LOAN", terms("1000", "10"));
    const higher = await change(loan, terms("1100", "10.5"), "prep");
    const cheaper = await change(higher, terms("1100", "9"));
    const v = await send(await started("2026-04"));
    expect(v.closed.map((c) => [c.how, c.label, c.by])).toEqual([["LOWER", "Laptop", "Salary prep2 Test"]]);
    expect(await refusal(approve(v, "prep2", APPROVE))).toBe("HR_SALARY_OWN");
    await approve(v);
    const used = await tenant.hrSalaryItem.findUniqueOrThrow({ where: { id: cheaper.id } });
    await change({ ...cheaper, version: used.version }, terms("100", "9"));
    await lock("2026-05");
    expect((await started("2026-05")).closed.map((c) => c.how)).toEqual(["LOWER"]);
  });

  it("stays on the run that listed it when a newer difference takes the place of the correction", async () => {
    const check = () => run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    await approved("2026-04");
    await lock("2026-04", { ben: { absent: ["2026-04-01"] } });
    await check();
    const [c] = (await run(() => fixes.listSalaryCorrections(as("view")))).items;
    const no = await run(() => fixes.decideSalaryCorrection(as("prep2"), c!.id, { version: c!.version, decision: "REJECT", note: "No" }));
    await lock("2026-05");
    const may = await approved("2026-05");
    await run(() => fixes.reopenSalaryCorrection(as("prep"), no.id, { version: no.version }));
    await lock("2026-04", { ben: { absent: ["2026-04-01", "2026-04-02"] } });
    expect(await check()).toMatchObject({ proposed: 1 });
    expect((await get(may.id)).closed.map((x) => [x.kind, x.how])).toEqual([["OVERPAYMENT", "REJECTED"]]);
    expect(await tenant.hrSalaryCorrection.findUniqueOrThrow({ where: { id: no.id } })).toMatchObject({ state: "REJECTED", openKey: null, decidedById: null });
    // Nobody rejected it the second time: when it is right again it is proposed.
    await lock("2026-04", { ben: { absent: ["2026-04-01"] } });
    expect(await check()).toMatchObject({ proposed: 1 });
  });

  it("a higher amount, an earlier month and another name are no such thing", async () => {
    const loan = await add("LOAN", { month: "2026-05" });
    const now = await change(loan, { amount: "7000" });
    await change(now, { amount: "7000", label: "Laptop, new" });
    expect((await started("2026-04")).closed).toEqual([]);
  });

  it("of an approver's own loan needs another approver, though the loan isn't in the run any more", async () => {
    const loan = await add("LOAN", {}, "appr");
    await change(loan, { month: "2999-12" }, "prep2", "appr");
    const v = await send(await started("2026-04"));
    expect(await get(v.id, "appr")).toMatchObject({ closed: [], can: { approve: false }, approveBarred: expect.stringContaining("Another approver is needed.") });
    expect(await refusal(approve(v))).toBe("HR_SALARY_OWN");
    expect((await approve(v, "appr2")).state).toBe("APPROVED");
  });

  it("what an approved run carried forward can't be put off or made lower, only closed", async () => {
    await approved("2026-04");
    await lock("2026-04", { ben: { absent: daysOf("2026-04") } });
    await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    const [c] = (await run(() => fixes.listSalaryCorrections(as("view")))).items;
    await run(() => fixes.decideSalaryCorrection(as("prep"), c!.id, { version: c!.version, decision: "ACCEPT", note: "x" }));
    await lock("2026-05");
    await approved("2026-05");
    const [rest] = (await run(() => items.listSalaryItems(as("view"), "RECOVERY", {}))).items;
    const to = (over: object) => run(() => items.changeSalaryItem(as("prep"), "RECOVERY", rest!.id, { version: rest!.version, item: { userId: who.ben, month: rest!.month, label: rest!.label, amount: rest!.amount, ground: "OVERPAYMENT", agreement, ...over } }));
    expect(await told(to({ month: "2999-12" }))).toContain("can't be put off or made lower");
    expect(await told(to({ amount: "1" }))).toContain("can't be put off or made lower");
    expect((await to({})).amount).toBe(rest!.amount);
  });

  it("by rejecting missed contributions is listed too, and stays on that run when the correction is opened again", async () => {
    // Nobody had entered that Ben is in the provident fund.
    const outside = personEntry(who.ben) as { values: { providentFund: object } };
    await tenant.hrSalaryEntry.deleteMany({ where: { userId: who.ben } });
    await entries([{ ...outside, values: { ...outside.values, providentFund: { ...outside.values.providentFund, memberFrom: null, pensionFrom: null, notMemberReason: "Said so" } } }]);
    await approved("2026-04");
    await tenant.hrSalaryEntry.deleteMany({ where: { userId: who.ben } });
    await entries([personEntry(who.ben)]);
    const check = () => run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    expect(await check()).toMatchObject({ proposed: 1 });
    await lock("2026-05");
    let v = await started("2026-05");
    // Undecided: on the run, and in nobody's pay.
    expect([v.undecided, v.closed]).toEqual([[{ userId: who.ben, name: "Salary ben Test", kind: "CONTRIBUTIONS", forMonth: "2026-04" }], []]);
    const [c] = (await run(() => fixes.listSalaryCorrections(as("view")))).items;
    expect([c!.earnings, line(c!.lines, "PF_EMPLOYEE")]).toEqual(["0.00", "1800.00"]);
    const no = await run(() => fixes.decideSalaryCorrection(as("prep2"), c!.id, { version: c!.version, decision: "REJECT", note: "No" }));
    v = await send(await worked(v.id));
    expect([v.undecided, v.closed.map((x) => [x.kind, x.how, x.label])]).toEqual([[], [["CONTRIBUTIONS", "REJECTED", "2026-04"]]]);
    expect(await refusal(approve(v, "prep2", APPROVE))).toBe("HR_SALARY_OWN");
    await approve(v);
    const again = await run(() => fixes.reopenSalaryCorrection(as("prep"), no.id, { version: no.version }));
    await lock("2026-06");
    expect((await get(v.id)).closed).toHaveLength(1);
    const june = await started("2026-06");
    expect([june.undecided.length, june.closed]).toEqual([1, []]);
    // Rejected a second time: listed a second time.
    await run(() => fixes.decideSalaryCorrection(as("prep2"), again.id, { version: again.version, decision: "REJECT", note: "No" }));
    expect((await worked(june.id)).closed).toHaveLength(1);
  });

  it("an approver whose own overpayment nobody has decided can't approve, and isn't shown it", async () => {
    await addPay("appr", "2026-01-01", ANA);
    await entries([personEntry(who.appr)]);
    await lockMonth(tenant, "2026-04", [...rowsOf(), { userId: who.appr }]);
    await approve(await send(await started("2026-04")), "appr2");
    await lockMonth(tenant, "2026-04", [...rowsOf(), { userId: who.appr, absent: ["2026-04-01"] }]);
    await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    await lockMonth(tenant, "2026-05", [...rowsOf(), { userId: who.appr }]);
    const v = await send(await started("2026-05"));
    expect(v.undecided).toMatchObject([{ userId: who.appr, kind: "OVERPAYMENT" }]);
    expect(await get(v.id, "appr")).toMatchObject({ undecided: [], can: { approve: false }, approveBarred: expect.stringContaining("Another approver is needed.") });
    expect(await refusal(approve(v))).toBe("HR_SALARY_OWN");
  });

  it("an approver with a new agreed pay, or who owes something, can't approve: other reasons the records give are no bar", async () => {
    await addPay("appr", "2026-01-01", ANA);
    await entries([personEntry(who.appr)]);
    const month = (m: string, over: object = {}) => lockMonth(tenant, m, [...rowsOf(), { userId: who.appr, ...over }]);
    await month("2026-04");
    await approve(await send(await started("2026-04")), "appr2");
    // Less pay because of absence: a flag with its reason, and still their usual pay.
    await month("2026-05", { absent: daysOf("2026-05").slice(0, 12) });
    const may = await send(await started("2026-05"));
    const flags = async (id: string) => (await run(() => views.getSalaryRun(as("prep"), id))).unusual.filter((u) => u.userId === who.appr).map((u) => u.flag);
    expect(await flags(may.id)).toEqual(["NET_DOWN"]);
    await approve(may);
    await addPay("appr", "2026-06-01", { ...ANA, Special: 312_000 });
    await month("2026-06");
    const june = await send(await started("2026-06"));
    expect(await flags(june.id)).toContain("PAY_CHANGED");
    const seen = await get(june.id, "appr");
    expect(seen).toMatchObject({ can: { approve: false }, approveBarred: expect.stringContaining("Another approver is needed.") });
    expect(seen.approveBarred).not.toMatch(/\d/);
    expect(await refusal(approve(june))).toBe("HR_SALARY_OWN");
  });
});

describe("contributions that were too high", () => {
  const ALL_APRIL = { ana: { absent: daysOf("2026-04") } };
  const check = (key: Who = "prep") => run(() => fixes.checkSalaryMonth(as(key), { month: "2026-04" }));
  const list = async () => (await run(() => fixes.listSalaryCorrections(as("view")))).items;
  const accept = async () => {
    const c = (await list()).find((i) => i.state === "PROPOSED")!;
    return run(() => fixes.decideSalaryCorrection(as("prep"), c.id, { version: c.version, decision: "ACCEPT", note: "Seen" }));
  };
  const monthGone = async () => {
    await approved("2026-04");
    await lock("2026-04", ALL_APRIL);
    await check();
    await accept();
    await lock("2026-05");
    await approved("2026-05");
    return (await list())[0]!;
  };

  it("are used up first when the month is put back: the person and the company pay them once", async () => {
    const paid = await monthGone();
    expect(paid).toMatchObject({ state: "PAID", canRecordReturn: true, usedUp: [], returned: [] });
    expect([line(paid.stillTooHigh, "PF_EMPLOYEE"), line(paid.stillTooHigh, "PROFESSIONAL_TAX"), line(paid.stillTooHigh, "PF_PENSION")]).toEqual(["1800.00", "200.00", "1250.00"]);
    expect(await check()).toMatchObject({ proposed: 0 });
    await lock("2026-04");
    expect(await check()).toMatchObject({ proposed: 1 });
    const back = await accept();
    expect(back).toMatchObject({ earnings: "100000.00", net: "100000.00", lines: [], tooHigh: [] });
    expect(line(back.usedUp, "PF_EMPLOYEE")).toBe("1800.00");
    await lock("2026-06");
    const june = await figures((await approved("2026-06")).id, "ana");
    expect([line(june.deductions, "PF_EMPLOYEE_"), line(june.deductions, "PROFESSIONAL_TAX_"), line(june.employerCosts, "PF_PENSION_"), line(june.earnings, "ARREARS_")]).toEqual([null, null, null, "100000.00"]);
    expect((await list()).map((c) => [c.stillTooHigh, c.canRecordReturn])).toEqual([[[], false], [[], false]]);
    expect(await check()).toMatchObject({ proposed: 0 });
  });

  it("are taken again only after somebody recorded that the authority gave them back, and that is a hand in the run", async () => {
    const paid = await monthGone();
    const lines = paid.stillTooHigh.map(({ code, amount }) => ({ code, amount }));
    const give = (over: object = {}, key: Who = "prep2", id = paid.id) => run(() => fixes.recordSalaryReturn(as(key), id, { version: paid.version, lines, note: "Refund 77", ...over }));
    expect(await refusal(give({ lines: [{ code: "PF_EMPLOYEE", amount: "1800.01" }] }))).toBe("HR_SALARY_INVALID");
    expect(await refusal(give({ lines: [{ code: "ESI_EMPLOYEE", amount: "1" }] }))).toBe("HR_SALARY_INVALID");
    // Each line has its own limit: the person's 1800 don't fit on the company's pension, and a code nobody knows takes nothing.
    expect(paid.stillTooHigh.map((l) => [l.label, l.share])).toEqual(expect.arrayContaining([["Provident fund, own share", "OWN"], ["Provident fund, employer's share", "EMPLOYER"], ["Pension scheme, employer's share", "EMPLOYER"]]));
    for (const code of ["PF_PENSION", "PF_EMPLOYER_FUND", "INCOME_TAX", "PF_EMPLOYEE_2026-04", "pf_employee", "X"]) expect(await refusal(give({ lines: [{ code, amount: "1800" }] })), code).toBe("HR_SALARY_INVALID");
    expect(await refusal(give({ lines: [{ code: "PF_EMPLOYEE", amount: "1000" }, { code: "PF_EMPLOYEE", amount: "1000" }] }))).not.toBe("allowed");
    expect(await refusal(give({ version: 1 }))).toBe("HR_SALARY_CHANGED");
    expect(await refusal(give({}, "view"))).toBe("HR_SALARY_NOT_FOUND");
    // While another one is open it would be measured against the old amount.
    await lock("2026-04");
    await check();
    expect(await told(give())).toContain("Reject it first");
    const open = (await list()).find((c) => c.state === "PROPOSED")!;
    expect((await list()).find((c) => c.id === paid.id)!.canRecordReturn).toBe(false);
    await run(() => fixes.decideSalaryCorrection(as("prep"), open.id, { version: open.version, decision: "REJECT", note: "First the refund" }));
    const done = await give();
    expect(done).toMatchObject({ stillTooHigh: [], canRecordReturn: false, returned: [{ note: "Refund 77", by: "Salary prep2 Test" }] });
    expect(await refusal(give())).toBe("HR_SALARY_CHANGED");
    expect(await check()).toMatchObject({ proposed: 1 });
    const back = await accept();
    expect([line(back.lines, "PF_EMPLOYEE"), line(back.lines, "PROFESSIONAL_TAX"), back.usedUp]).toEqual(["1800.00", "200.00", []]);
    await lock("2026-06");
    const june = await send(await started("2026-06"));
    expect(line((await figures(june.id, "ana")).deductions, "PF_EMPLOYEE_")).toBe("1800.00");
    expect(await refusal(approve(june, "prep2", ["hr:salary:approve"]))).toBe("HR_SALARY_OWN");
    const audit = await tenant.auditLog.findMany({ where: { action: "hr.salary_correction_returned" }, select: { metadata: true } });
    expect(audit).toEqual([{ metadata: { subjectUserId: who.ana, forMonth: "2026-04" } }]);
  });
});

describe("a correction opened again, and a return", () => {
  const absent = (n: number) => ({ ben: { absent: daysOf("2026-04").slice(0, n) } });
  const check = () => run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
  const list = async () => (await run(() => fixes.listSalaryCorrections(as("view")))).items;
  const row = async (id: string) => (await list()).find((c) => c.id === id)!;
  const decide = async (decision: "ACCEPT" | "REJECT") => {
    const c = (await list()).find((i) => i.state === "PROPOSED")!;
    return run(() => fixes.decideSalaryCorrection(as("prep"), c.id, { version: c.version, decision, note: "x" }));
  };
  /** April is `n` days of absence now. */
  const april = async (n: number, decision: "ACCEPT" | "REJECT") => {
    await lock("2026-04", absent(n));
    expect(await check()).toMatchObject({ proposed: 1 });
    return decide(decision);
  };
  const pay = async (month: string) => {
    await lock(month);
    return approved(month);
  };
  const reopen = async (id: string) => {
    const { version } = await row(id);
    return run(() => fixes.reopenSalaryCorrection(as("prep"), id, { version }));
  };
  const giveBack = async (id: string, key: Who = "prep2") => {
    const { version, stillTooHigh } = await row(id);
    return run(() => fixes.recordSalaryReturn(as(key), id, { version, lines: stillTooHigh.map(({ code, amount }) => ({ code, amount })), note: "Refund 77" }));
  };
  /** Holds the row in another transaction until `other` waits for it. It is changed at the end, or `first`. */
  const overtaken = async (id: string, other: () => Promise<unknown>, change: (tx: Parameters<Parameters<typeof tenant.$transaction>[0]>[0]) => Promise<unknown>, first = false) => {
    let answer: Promise<string> | undefined;
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM HrSalaryCorrection WHERE id = ${id} FOR UPDATE`;
      if (first) await change(tx as never);
      answer = told(other());
      await new Promise((r) => setTimeout(r, 2000));
      if (!first) await change(tx as never);
    }, { timeout: 20_000 });
    return answer!;
  };
  /** As the approval of a run writes it. */
  const paidNow = (id: string) => async (tx: Parameters<Parameters<typeof tenant.$transaction>[0]>[0]) => {
    const runId = randomUUID();
    await tx.hrSalaryRun.create({ data: { id: runId, month: "2026-06", state: "APPROVED", trial: false, saltEnc: "x", touchedIds: [], payBy: [], ruleIds: [], startedById: who.prep, approvedAt: new Date() }, select: { id: true } });
    await tx.hrSalaryCorrection.update({ where: { id }, data: { state: "PAID", openKey: null, inRunId: runId, version: { increment: 1 } }, select: { id: true } });
  };

  it("knows what an authority gave back since it was rejected, and whoever recorded that stays a hand", async () => {
    await approved("2026-04");
    // Wages of 15,000, 10,000 and 9,500: 12% is 1,800, 1,200 and 1,140.
    const first = await april(10, "ACCEPT");
    await pay("2026-05");
    const second = await april(11, "REJECT");
    await giveBack(first.id);
    await reopen(second.id);
    await decide("ACCEPT");
    await pay("2026-06");
    expect(line((await row(second.id)).stillTooHigh, "PF_EMPLOYEE")).toBe("60.00");
    // The whole month after all. 600 came back and is taken again; 60 is still there.
    const third = await april(0, "ACCEPT");
    expect([line(third.lines, "PF_EMPLOYEE"), line(third.usedUp, "PF_EMPLOYEE")]).toEqual(["600.00", "60.00"]);
    expect(Number(line(third.lines, "PF_PENSION"))).toBeGreaterThan(0);
    await lock("2026-07");
    const july = await send(await started("2026-07"));
    expect(await refusal(approve(july, "prep2", ["hr:salary:approve"]))).toBe("HR_SALARY_OWN");
    await approve(july);
  });

  it("a rejection from before the return doesn't keep the same difference off the list", async () => {
    await approved("2026-04");
    const first = await april(10, "ACCEPT");
    await pay("2026-05");
    const second = await april(11, "REJECT");
    expect(await check()).toMatchObject({ proposed: 0 });
    await giveBack(first.id);
    expect(await check()).toMatchObject({ proposed: 1 });
    const same = (await list()).find((c) => c.state === "PROPOSED")!;
    expect([same.earnings, same.tooHigh]).toEqual([second.earnings, second.tooHigh]);
  });

  it("knows what others have contributed since it was rejected", async () => {
    await lock("2026-04", absent(10));
    await approved("2026-04");
    const gone = await april(30, "REJECT");
    // 12,500 and back to 10,000: 1,500 is contributed now, not 1,200.
    await april(5, "ACCEPT");
    await pay("2026-05");
    await april(10, "ACCEPT");
    await pay("2026-06");
    await lock("2026-04", absent(30));
    await reopen(gone.id);
    await decide("ACCEPT");
    await pay("2026-07");
    expect(line((await row(gone.id)).stillTooHigh, "PF_EMPLOYEE")).toBe("1500.00");
    const up = await april(5, "ACCEPT");
    expect([up.lines, line(up.usedUp, "PF_EMPLOYEE")]).toEqual([[], "1500.00"]);
  });

  it("is refused when the last paid one changes, or another is paid, at that moment", async () => {
    await approved("2026-04");
    const first = await april(10, "ACCEPT");
    await pay("2026-05");
    const second = await april(11, "REJECT");
    const { version } = second;
    const again = () => run(() => fixes.reopenSalaryCorrection(as("prep"), second.id, { version }));
    expect(await overtaken(first.id, again, (tx) => tx.hrSalaryCorrection.update({ where: { id: first.id }, data: { version: { increment: 1 } }, select: { id: true } }))).toContain("This has changed");
    const third = await april(12, "ACCEPT");
    await lock("2026-04", absent(11));
    expect(await overtaken(third.id, again, paidNow(third.id), true)).toContain("This has changed");
    expect(await row(second.id)).toMatchObject({ state: "REJECTED" });
  });

  it("a return is refused on a correction that isn't the last any more when a run pays another at that moment", async () => {
    await approved("2026-04");
    const first = await april(10, "ACCEPT");
    await pay("2026-05");
    const { version, stillTooHigh } = await row(first.id);
    const second = await april(11, "ACCEPT");
    const give = () => run(() => fixes.recordSalaryReturn(as("prep2"), first.id, { version, lines: stillTooHigh.map(({ code, amount }) => ({ code, amount })), note: "Refund" }));
    expect(await overtaken(second.id, give, paidNow(second.id))).toContain("the last paid correction");
    expect(await tenant.hrSalaryItem.count({ where: { kind: "RETURN" } })).toBe(0);
  });

  it("the person's part is paid by the next approved run, once, as neither pay nor taxed; a run thrown away leaves it open", async () => {
    await approved("2026-04");
    const first = await april(10, "ACCEPT");
    await pay("2026-05");
    const plain = await figures((await tenant.hrSalaryRun.findFirstOrThrow({ where: { month: "2026-05" } })).id, "ana");
    await giveBack(first.id);
    await lock("2026-06");
    let june = await started("2026-06");
    const seen = async (id: string) => {
      const f = await figures(id, "ben");
      expect(f.returned).toEqual([{ code: expect.stringMatching(/^RETURN:/), label: "Contribution returned by the authority, April 2026", amount: "600.00" }]);
      // 20,000 less 1,800; nothing of the 600 is in the pay or a base.
      expect(f).toMatchObject({ gross: "20000.00", returnedTotal: "600.00", deductionsTotal: "1800.00", netPay: "18800.00" });
    };
    await seen(june.id);
    expect(june.totals).toMatchObject({ returned: "600.00", byCode: expect.arrayContaining([{ code: "RETURNED", label: "Contributions returned by the authority", amount: "600.00" }]) });
    expect((await figures(june.id, "ana")).netPay).toBe(plain.netPay);
    await run(() => runs.discardSalaryRun(as("prep"), june.id, { seen: june.seen }));
    june = await send(await started("2026-06"));
    await seen(june.id);
    expect(await refusal(approve(june, "prep2", ["hr:salary:approve"]))).toBe("HR_SALARY_OWN");
    await approve(june);
    expect(await tenant.hrSalaryItem.findMany({ where: { kind: "RETURN" }, select: { state: true } })).toEqual([{ state: "DONE" }]);
    await lock("2026-07");
    expect(await figures((await started("2026-07")).id, "ben")).toMatchObject({ returned: [], netPay: "18200.00" });
  });

  it("is paid to somebody who has left, whole, whatever they still owe", async () => {
    await approved("2026-04");
    const first = await april(30, "ACCEPT");
    await pay("2026-05");
    await giveBack(first.id);
    await tenant.user.update({ where: { id: who.ben }, data: { status: "INACTIVE", lastWorkingDate: new Date("2026-05-31") } });
    await lockMonth(tenant, "2026-06", rowsOf().filter((r) => r.userId !== who.ben));
    const f = await figures((await started("2026-06")).id, "ben");
    expect(f).toMatchObject({ gross: "0.00", deductions: [], employerCosts: [], returnedTotal: "1800.00", netPay: "1800.00" });
  });
});

describe("who sees and learns what", () => {
  it("opening the set-up is on record, with the person when it is asked for one", async () => {
    const see = (key: Who, userId?: string) => run(() => setup.getSalarySetup(as(key, ["hr:salary:setup"]), { month: "2026-04", ...(userId ? { userId } : {}) }));
    // Once an hour for each reader and list, so a reader who hasn't opened it yet.
    await see("cem");
    await see("cem", who.ben);
    await see("cem", who.ben);
    // Nothing is shown of an unknown person, and nothing of one's own facts.
    await see("cem", randomUUID());
    await see("prep", who.prep);
    const seen = await tenant.auditLog.findMany({ where: { action: "hr.salary_list_viewed" }, orderBy: { createdAt: "asc" }, select: { actorId: true, metadata: true } });
    expect(seen).toEqual([
      { actorId: who.cem, metadata: { subjectUserId: null, list: "SETUP", month: null } },
      { actorId: who.cem, metadata: { subjectUserId: who.ben, list: "SETUP", month: null } }
    ]);
  });

  it("why a run was sent back goes with the figures it was about: worked out again, or thrown away", async () => {
    const reason = async (id: string) => (await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id }, omit: { sentBackReasonEnc: false } })).sentBackReasonEnc;
    let v = await send(await started("2026-04"));
    v = await run(() => runs.sendBackSalaryRun(as("appr"), v.id, { seen: v.seen, reason: "Look at Ben" }));
    expect(v.sentBackReason).toBe("Look at Ben");
    v = await worked(v.id);
    expect([v.sentBackReason, await reason(v.id)]).toEqual(["", null]);
    v = await send(v);
    v = await run(() => runs.sendBackSalaryRun(as("appr"), v.id, { seen: v.seen, reason: "Ben again" }));
    expect(await reason(v.id)).not.toBeNull();
    await run(() => runs.discardSalaryRun(as("prep"), v.id, { seen: v.seen }));
    expect(await reason(v.id)).toBeNull();
  });

  it("every list that shows pay is on record, and holds nothing of the reader's own", async () => {
    for (const [by, about] of [["prep", "ana"], ["prep2", "prep"]] as const) {
      const base = { userId: who[about], month: "2026-04", agreement: "Letter" };
      await run(() => items.addSalaryItem(as(by), "LOAN", { ...base, label: "Laptop", amount: "10000", instalment: "4000", yearlyInterestPercent: null }));
      await run(() => items.addSalaryItem(as(by), "RECOVERY", { ...base, label: "Advance", amount: "1500", ground: "ADVANCE" }));
      await run(() => items.addSalaryItem(as(by), "ONE_OFF", { ...base, label: "Bonus", amount: "5000" }));
    }
    const v = await approved("2026-04");
    await lock("2026-04", { ana: { absent: ["2026-04-01"] }, prep: { absent: ["2026-04-01"] } });
    await run(() => fixes.checkSalaryMonth(as("prep2"), { month: "2026-04" }));
    await tenant.auditLog.deleteMany({ where: { action: "hr.salary_list_viewed" } });
    for (const kind of ["LOAN", "RECOVERY", "ONE_OFF"] as const) {
      expect((await run(() => items.listSalaryItems(as("prep"), kind, { all: "1" }))).items.map((i) => i.person?.id)).toEqual([who.ana]);
      expect((await run(() => items.listSalaryItems(as("prep"), kind, { all: "1", userId: who.prep }))).items).toEqual([]);
      expect((await run(() => items.listSalaryItems(as("prep2"), kind, { all: "1" }))).items).toHaveLength(2);
    }
    expect((await run(() => fixes.listSalaryCorrections(as("prep")))).items.map((i) => i.person?.id)).toEqual([who.ana]);
    expect((await run(() => fixes.listSalaryCorrections(as("prep2")))).items).toHaveLength(2);
    // Once an hour for each reader and list, so a reader who hasn't opened this one yet.
    await run(() => views.listSalaryRunPeople(as("appr2"), v.id, {}));
    const seen = async (key: Who) => (await tenant.auditLog.findMany({ where: { action: "hr.salary_list_viewed", actorId: who[key] } })).map((a) => (a.metadata as { list: string }).list);
    expect(new Set(await seen("prep"))).toEqual(new Set(["LOAN", "RECOVERY", "ONE_OFF", "CORRECTIONS"]));
    expect(await tenant.auditLog.findMany({ where: { action: "hr.salary_list_viewed", actorId: who.appr2 }, select: { metadata: true } })).toEqual([{ metadata: { subjectUserId: null, list: "RUN_PEOPLE", month: "2026-04" } }]);
    expect(new Set(await seen("prep2"))).toEqual(new Set(["LOAN", "RECOVERY", "ONE_OFF", "CORRECTIONS"]));
  });

  it("the other super admins and the person learn that access was given or taken, without an amount", async () => {
    await tenant.notification.deleteMany({ where: { userId: { in: Object.values(who) } } });
    await run(() => access.saveSalaryAccess(as("root"), { version: 1, prepareIds: [who.prep, who.prep2, who.ana], approveIds: [who.appr, who.appr2], setupIds: [who.setA, who.setB], viewIds: [], proofIds: [], fileIds: [], keepYears: null, peopleSeeOwn: false }));
    expect(sent.list.map((n) => [n.userId, n.body, n.link]).sort()).toEqual([
      [who.ana, "Given: Prepare salary. If you didn't expect this, tell a super admin.", "/app/people/salary"],
      [who.view, "Taken away: See salary results. If you didn't expect this, tell a super admin.", "/app/people"]
    ].sort());
    const bell = await tenant.notification.findMany({ where: { userId: { in: Object.values(who) } }, select: { userId: true, title: true, body: true } });
    expect(bell).toEqual([{ userId: who.root2, title: "Salary root Test changed who may work with salary", body: expect.stringContaining("Salary ana Test. Given: Prepare salary.") }]);
    expect(bell[0]!.body).toContain("Salary view Test. Taken away: See salary results.");
    // The same lists again: nothing to tell.
    sent.list.length = 0;
    await run(() => access.saveSalaryAccess(as("root"), { version: 2, prepareIds: [who.prep, who.prep2, who.ana], approveIds: [who.appr, who.appr2], setupIds: [who.setA, who.setB], viewIds: [], proofIds: [], fileIds: [], keepYears: 7, peopleSeeOwn: false }));
    expect(sent.list).toEqual([]);
  });

  it("a super admin finds everybody a right can be given to, an External account marked, and never themselves", async () => {
    const find = (key: Who, q: string) => run(() => pick.findSalaryRightHolders(as(key), { q }));
    expect((await find("root", "Salary ext")).items).toEqual([{ id: who.ext, name: "Salary ext Test", employeeCode: `S-ext-${RUN}`.slice(0, 20), jobTitle: null, external: true }]);
    expect((await find("root", "Salary ana")).items).toMatchObject([{ id: who.ana, external: false }]);
    expect((await find("root", "Salary root")).items.map((p) => p.id)).toEqual([who.root2]);
    await tenant.user.update({ where: { id: who.ben }, data: { status: "INACTIVE" } });
    expect((await find("root", "Salary ben")).items).toEqual([]);
    for (const key of ["hal", "setA", "man", "ext"] as const) expect(await refusal(find(key, "Salary ana")), key).toBe("HR_SALARY_NOT_FOUND");
  });

  it("an External account can be named, as an outside payroll accountant, and is shown as one; it never opens results of its own", async () => {
    const view = await run(() => access.saveSalaryAccess(as("root"), { version: 1, prepareIds: [who.prep, who.ext], approveIds: [who.appr], setupIds: [who.setA, who.setB], viewIds: [], proofIds: [], fileIds: [], keepYears: null, peopleSeeOwn: true }));
    expect(view.people.filter((p) => p.external).map((p) => p.id)).toEqual([who.ext]);
    expect(await run(() => access.getMySalaryAccess(as("ext")))).toMatchObject({ prepare: true, own: false });
    const v = await started("2026-04", "ext");
    expect((await run(() => views.getSalaryRunPerson(as("ext"), v.id, who.ana))).state).toBe("OK");
    expect(await refusal(run(() => mine.getMySalary(as("ext"))))).toBe("NOT_AN_EMPLOYEE");
  });

  it("only the person who entered a set-up entry withdraws it, and the second person sees the whole registration number", async () => {
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [{ kind: "REGISTRATION", registration: "PF", state: null, fromMonth: FROM, values: { company: "Example Ltd", number: "ZZEXA0099999000" } }] }));
    const seen = async (key: Who) => (await run(() => setup.getSalarySetup(as(key), { month: FROM }))).entries.find((e) => e.kind === "REGISTRATION" && e.state === "WAITING")!;
    const [mineSeen, theirs] = [await seen("setA"), await seen("setB")];
    expect([(mineSeen.values as { number: string }).number, mineSeen.can]).toEqual([expect.not.stringContaining("ZZEXA"), { decide: false, withdraw: true }]);
    expect([(theirs.values as { number: string }).number, theirs.can]).toEqual(["ZZEXA0099999000", { decide: true, withdraw: false }]);
    expect(await refusal(run(() => setup.withdrawSalaryEntry(as("setB"), theirs.id)))).toBe("HR_SALARY_OWN");
    expect(await refusal(run(() => setup.withdrawSalaryEntry(as("setA"), theirs.id)))).toBe("allowed");
  });
});

describe("choosing somebody", () => {
  const names = async (key: Who, query: object, permissions?: string[]) => (await run(() => pick.findSalaryPeople(as(key, permissions), query))).items.map((p) => p.id);
  it("finds employees by name or employee ID for every salary right, with nothing but what tells two people apart", async () => {
    const found = await run(() => pick.findSalaryPeople(as("setA"), { q: "ana" }));
    expect(found).toEqual({ items: [{ id: who.ana, name: "Salary ana Test", employeeCode: `S-ana-${RUN}`.slice(0, 20), jobTitle: "Designer" }], total: 1, page: 1 });
    for (const key of ["prep", "appr", "view", "setB"] as const) expect(await names(key, { q: `S-ben-${RUN}`.slice(0, 20) }), key).toEqual([who.ben]);
    expect(await names("cem", { q: "ana" }, ["hr:salary:view"])).toEqual([who.ana]);
    for (const key of ["root", "hal", "man", "ana", "ext"] as const) expect(await refusal(run(() => pick.findSalaryPeople(as(key), { q: "ana" }))), key).toBe("HR_SALARY_NOT_FOUND");
    // Nobody is told apart by the length of the refusal either: the right is asked first.
    expect(await refusal(run(() => pick.findSalaryPeople(as("man"), {})))).toBe("HR_SALARY_NOT_FOUND");
  });

  it("offers never the reader, an external account, a deleted one or somebody whose HR data was erased, but a leaver", async () => {
    expect(await names("prep", { q: "Salary prep" })).toEqual([who.prep2]);
    expect(await names("prep", { q: "Salary ext" })).toEqual([]);
    await tenant.user.update({ where: { id: who.ben }, data: { status: "INACTIVE" } });
    expect(await names("prep", { q: "Salary ben" })).toEqual([who.ben]);
    const gone = await tenant.hrRetentionCase.create({ data: { subjectUserId: who.ben, subjectKind: "USER", exitDay: new Date("2020-01-01"), nextDueOn: new Date("2021-01-01"), lastErasedAt: new Date() }, select: { id: true } });
    try {
      expect(await names("prep", { q: "Salary ben" })).toEqual([]);
    } finally {
      await tenant.hrRetentionCase.delete({ where: { id: gone.id } });
    }
    await tenant.user.update({ where: { id: who.cem }, data: { deletedAt: new Date() } });
    expect(await names("prep", { q: "Salary cem" })).toEqual([]);
  });

  it("gives a page at a time, wants two letters, and takes a wildcard as the letter that was typed", async () => {
    const extra = Array.from({ length: 23 }, (_, i) => ({ id: randomUUID(), name: `Pagetest ${String(i).padStart(2, "0")}`, email: `hr-salary-page-${i}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE" as const }));
    const roleId = (await tenant.user.findUniqueOrThrow({ where: { id: who.ana }, select: { roleId: true } })).roleId;
    await tenant.user.createMany({ data: extra.map((e) => ({ ...e, roleId })) });
    try {
      const marked = [["EMP_012", 0], ["EMPX012", 1], ["50%A", 2], ["50XA", 3], ["B\\C1", 4]] as const;
      for (const [employeeCode, i] of marked) await tenant.user.update({ where: { id: extra[i]!.id }, data: { employeeCode }, select: { id: true } });
      for (const [code, i] of marked) expect(await names("prep", { q: code }), code).toEqual([extra[i]!.id]);
      expect(await names("prep", { q: "P_" })).toEqual([extra[0]!.id]);
      const pages = await Promise.all(["1", "2", "3"].map((page) => run(() => pick.findSalaryPeople(as("prep"), { q: "pagetest", page }))));
      expect(pages.map((p) => [p.items.length, p.total, p.page])).toEqual([[20, 23, 1], [3, 23, 2], [0, 23, 3]]);
      expect(pages.flatMap((p) => p.items.map((i) => i.name))).toEqual(extra.map((e) => e.name));
      for (const q of ["", "a", "%%", "__", " _ "]) expect(await run(() => pick.findSalaryPeople(as("prep"), { q }).then((p) => p.total, () => "refused")), q).toBe(q === "%%" || q === "__" ? 0 : "refused"); // " _ " is one letter
    } finally {
      await tenant.user.deleteMany({ where: { id: { in: extra.map((e) => e.id) } } });
    }
  });
});

describe("what the set-up screens need", () => {
  it("a refused entry about a person for the one who wrote it, with the reason, until something newer is entered", async () => {
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [personEntry(who.cem)] }));
    const ids = (await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" }, select: { id: true } })).map((r) => r.id);
    await run(() => setup.decideSalaryEntries(as("setB"), { ids, decision: "REJECT", note: "The state is wrong" }));
    const refused = async (key: Who) => (await run(() => setup.getSalarySetup(as(key), { month: "2026-04" }))).entries.filter((e) => e.kind === "PERSON").map((e) => [e.userId, e.state, e.note]);
    expect([await refused("setA"), await refused("setB")]).toEqual([[[who.cem, "REJECTED", "The state is wrong"]], []]);
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [personEntry(who.cem)] }));
    expect((await refused("setA")).map((e) => e[1])).toEqual(["WAITING"]);
  });

  it("the month that is paid next, and a word when too few people set up", async () => {
    const at = async () => run(() => setup.getSalarySetup(as("setA"), {}));
    expect(await at()).toMatchObject({ month: FROM, setupHint: expect.stringContaining("a third is needed") });
    await approved("2026-04");
    expect((await at()).month).toBe("2026-05");
    await tenant.hrSalarySettings.updateMany({ data: { setupIds: [who.setA] } });
    expect((await at()).setupHint).toContain("Only one person");
    await tenant.hrSalarySettings.updateMany({ data: { setupIds: [who.setA, who.setB, who.prep] } });
    expect((await at()).setupHint).toBeNull();
  });

  it("no person without a day of membership or a reason for none", async () => {
    const pf = { ...(personEntry(who.cem) as { values: { providentFund: object } }).values.providentFund, memberFrom: null, pensionFrom: null, notMemberReason: " " };
    await expect(run(() => setup.proposeSalaryEntries(as("setA"), { entries: [personEntry(who.cem, { providentFund: pf })] }))).rejects.toThrow(/say why the person is not a member/);
  });

  it("the sites for whoever sets up: id, name and the approved state, and nothing else", async () => {
    const site = await tenant.attendanceSite.create({ data: { name: `Salary site ${RUN}`, latitude: 12.9, longitude: 77.5, radiusM: 100 }, select: { id: true } });
    const mineOf = async (query: object = { month: FROM }) => (await run(() => setup.listSalarySites(as("setA"), query))).items.find((s) => s.id === site.id);
    try {
      expect(await mineOf()).toEqual({ id: site.id, name: `Salary site ${RUN}`, state: null });
      await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [{ kind: "SITE", siteId: site.id, fromMonth: FROM, values: { state: "IN-KA", stateInsuranceCovered: false } }] }));
      expect((await mineOf())!.state).toBeNull();
      const ids = (await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" }, select: { id: true } })).map((r) => r.id);
      await run(() => setup.decideSalaryEntries(as("setB"), { ids, decision: "APPROVE", note: "" }));
      expect((await mineOf())!.state).toBe("IN-KA");
      expect((await mineOf({ month: "2026-03" }))!.state).toBeNull();
      for (const key of ["prep", "appr", "view", "root", "hal", "man", "ana"] as const) expect(await refusal(run(() => setup.listSalarySites(as(key), {}))), key).toBe("HR_SALARY_NOT_FOUND");
    } finally {
      await tenant.attendanceSite.delete({ where: { id: site.id } });
    }
  });

  it("the pay lines with their class, also those without one, for whoever sets up or prepares", async () => {
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [{ kind: "PART", label: "Shift pay", fromMonth: FROM, values: { wageClass: "OVERTIME", taxable: true, professionalTax: true } }] }));
    const had = await tenant.hrPaySettings.findFirst({ select: { id: true, components: true } });
    const components = [{ label: "basic ", basic: true }, { label: "Travel", basic: false }];
    if (had) await tenant.hrPaySettings.update({ where: { id: had.id }, data: { components } });
    else await tenant.hrPaySettings.create({ data: { id: "default", version: 1, currency: "INR", components, staffIds: [], updatedById: who.root } });
    try {
      const { month, items: found } = await run(() => setup.listSalaryPayLines(as("setA"), { month: FROM }));
      const of = (name: string) => found.find((l) => l.name === name);
      expect(month).toBe(FROM);
      // Two spellings of one line are one.
      expect(found.filter((l) => l.name.trim().toLowerCase() === "basic")).toHaveLength(1);
      expect([of("Basic"), of("Travel"), of("Shift pay"), of("House rent"), of("Benefit allowance")]).toEqual([
        { name: "Basic", wageClass: "BASIC", waits: false },
        { name: "Travel", wageClass: null, waits: false },
        { name: "Shift pay", wageClass: null, waits: true },
        { name: "House rent", wageClass: "HOUSE_RENT", waits: false },
        { name: "Benefit allowance", wageClass: null, waits: false }
      ]);
      expect((await run(() => setup.listSalaryPayLines(as("prep"), { month: FROM }))).items).toEqual(found);
      for (const key of ["appr", "view", "root", "hal", "man", "ana"] as const) expect(await refusal(run(() => setup.listSalaryPayLines(as(key), {}))), key).toBe("HR_SALARY_NOT_FOUND");
    } finally {
      if (had) await tenant.hrPaySettings.update({ where: { id: had.id }, data: { components: had.components as object } });
      else await tenant.hrPaySettings.deleteMany({});
    }
  });

  it("the class stands beside every line of pay in a result, and beside a payment made once", async () => {
    await run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { userId: who.ana, month: "2026-04", label: "Bonus", amount: "5000", agreement: "Letter" }));
    const v = await started("2026-04");
    const f = await figures(v.id, "ana");
    expect(f.earnings.map((l) => [l.label, l.wageClass])).toEqual([["Basic", "BASIC"], ["House rent", "HOUSE_RENT"], ["Special", "COUNTED"], ["Bonus", "BONUS_BY_LAW"]]);
    expect(f.deductions.every((l) => l.wageClass === undefined)).toBe(true);
    expect((await run(() => items.listSalaryItems(as("view"), "ONE_OFF"))).items[0]).toMatchObject({ label: "Bonus", wageClass: "BONUS_BY_LAW" });
  });

  it("everybody's entries without naming one, a page at a time, on record, the reader's own without its values", async () => {
    await run(() => setup.proposeSalaryEntries(as("setB"), { entries: [personEntry(who.setA), personEntry(who.cem)] }));
    const all = await run(() => setup.listSalaryPersonEntries(as("setA"), {}));
    expect([all.total, all.page]).toEqual([STAFF.length + 2, 1]);
    expect(all.items.map((e) => e.name)).toEqual(["ana", "ben", "cem", "prep", "setA"].map((k) => `Salary ${k} Test`));
    const own = all.items.find((e) => e.userId === who.setA)!;
    expect([own.values, own.can]).toEqual([null, { decide: false, withdraw: false }]);
    expect(all.items.filter((e) => e.userId !== who.setA).every((e) => e.values !== null)).toBe(true);
    expect((await run(() => setup.listSalaryPersonEntries(as("setA"), { page: "2" }))).items).toEqual([]);
    // What a second person wrote about the reader's own entry, and who they are, stays with those who work with it.
    await tenant.hrSalaryEntry.updateMany({ where: { id: own.id }, data: { proposedById: who.prep } });
    await run(() => setup.decideSalaryEntries(as("setB"), { ids: [own.id], decision: "REJECT", note: "Not before the talk" }));
    const neutral = { note: "", proposedBy: null, decidedBy: null, values: null, state: "REJECTED" };
    for (const mineOf of [(await run(() => setup.listSalaryPersonEntries(as("setA"), { all: "1" }))).items, (await run(() => setup.getSalarySetup(as("setA"), { userId: who.setA }))).entries]) expect(mineOf.find((e) => e.id === own.id)).toMatchObject(neutral);
    expect((await run(() => setup.getSalarySetup(as("setB"), { userId: who.setA }))).entries[0]).toMatchObject({ note: "Not before the talk", decidedBy: { id: who.setB } });
    await tenant.hrSalaryEntry.updateMany({ where: { id: own.id }, data: { state: "WAITING" } });
    await tenant.auditLog.deleteMany({ where: { action: "hr.salary_list_viewed", metadata: { path: "$.list", equals: "SETUP" } } });
    // Replaced and rejected ones only when asked for.
    await run(() => setup.decideSalaryEntries(as("setA"), { ids: [all.items.find((e) => e.userId === who.cem)!.id], decision: "REJECT", note: "Wrong state" }));
    expect((await run(() => setup.listSalaryPersonEntries(as("setA"), {}))).total).toBe(STAFF.length + 1);
    expect((await run(() => setup.listSalaryPersonEntries(as("setA"), { all: "1" }))).total).toBe(STAFF.length + 2);
    const seen = await tenant.auditLog.findMany({ where: { action: "hr.salary_list_viewed", actorId: who.setA }, select: { metadata: true } });
    expect(seen).toEqual([{ metadata: { subjectUserId: null, list: "SETUP_PEOPLE", month: null } }]);
    for (const key of ["prep", "appr", "view", "root", "hal", "man", "ana"] as const) expect(await refusal(run(() => setup.listSalaryPersonEntries(as(key), {}))), key).toBe("HR_SALARY_NOT_FOUND");
  });

  it("why an item was closed stays apart from the agreement, also of one closed before, and is not in the person's file", async () => {
    const add = async (label: string, agreement: string) => run(() => items.addSalaryItem(as("prep"), "RECOVERY", { userId: who.ana, month: "2026-04", label, amount: "100", ground: "ADVANCE", agreement }));
    const word = "Letter\nClosed: the old shop";
    const now = await add("Now", word);
    const before = await add("Before", word);
    const open = await add("Open", word);
    expect(await run(() => items.closeSalaryItem(as("prep"), "RECOVERY", now.id, { version: now.version, reason: "She complained" }))).toMatchObject({ agreement: word, closedReason: "She complained" });
    // As it was stored until now: the reason under the agreement.
    const { label, amount, ground } = before;
    await run(() => tenant.hrSalaryItem.update({ where: { id: before.id }, data: { state: "CLOSED", detailsEnc: items.sealItem(before.id, { label, amount, ground, agreement: `${word}\nClosed: She complained`, instalment: null, yearlyInterestPercent: null }) }, select: { id: true } }));
    const back = await tenant.hrSalaryItem.create({ data: { kind: "RETURN", userId: who.ana, month: "2026-04", state: "ACTIVE", detailsEnc: null, createdById: who.prep, updatedById: who.prep, writerIds: [who.prep] }, select: { id: true } });
    await run(() => tenant.hrSalaryItem.update({ where: { id: back.id }, data: { detailsEnc: items.sealItem(back.id, { label: "Returned", amount: "5.00", agreement: "Phoned the office twice", instalment: null, yearlyInterestPercent: null, ground: null }) }, select: { id: true } }));
    const listed = (await run(() => items.listSalaryItems(as("prep"), "RECOVERY", { all: "1" }))).items;
    expect(new Map(listed.map((i) => [i.label, [i.agreement, i.closedReason]]))).toEqual(new Map([["Now", [word, "She complained"]], ["Before", [word, "She complained"]], ["Open", [word, null]]]));
    expect(open.closedReason).toBeNull();
    const file = await run(() => subject.salaryForExport("self", as("ana"), who.ana));
    expect(Object.fromEntries(file.sections.salaryItems.map((i) => [i.name, i.agreement]))).toEqual({ Now: word, Before: word, Open: word, Returned: null });
    expect(JSON.stringify(file)).not.toMatch(/complained|Phoned/);
    expect(JSON.stringify(await run(() => subject.salaryForExport("hr", as("view"), who.ana)))).toContain("Phoned");
  });

  it("loans, recoveries and payments of everybody a page at a time, never the reader's own", async () => {
    const add = (by: Who, about: Who, n: number) => run(() => items.addSalaryItem(as(by), "RECOVERY", { userId: who[about], month: "2026-04", label: `Advance ${n}`, amount: "100", ground: "ADVANCE", agreement: "Letter" }));
    for (let n = 1; n <= 52; n += 1) await add("prep", "ana", n);
    await add("prep2", "prep", 99);
    const page = (key: Who, query: object) => run(() => items.listSalaryItems(as(key), "RECOVERY", query));
    const [one, two, three] = [await page("prep", {}), await page("prep", { page: "2" }), await page("prep", { page: "3" })];
    expect([one, two, three].map((p) => [p.items.length, p.total, p.page])).toEqual([[50, 52, 1], [2, 52, 2], [0, 52, 3]]);
    expect(new Set([...one.items, ...two.items].map((i) => i.id)).size).toBe(52);
    expect([...one.items, ...two.items].every((i) => i.person?.id === who.ana)).toBe(true);
    expect((await page("prep2", {})).total).toBe(53);
    expect((await page("prep2", { userId: who.prep })).items.map((i) => i.label)).toEqual(["Advance 99"]);
  });
});

describe("a person's own results", () => {
  const list = (key: Who) => run(() => mine.getMySalary(as(key)));
  const month = (key: Who, m = "2026-04") => run(() => mine.getMySalaryMonth(as(key), m));
  const may = (key: Who) => run(() => access.getMySalaryAccess(as(key)));

  it("are closed until a super admin switches them on, whoever asks", async () => {
    await approved("2026-04");
    for (const key of ["ana", "prep", "root", "hal", "man", "ext"] as const) expect([await refusal(list(key)), await refusal(month(key)), (await may(key)).own], key).toEqual(["HR_SALARY_NOT_FOUND", "HR_SALARY_NOT_FOUND", false]);
    const lists = { prepareIds: [who.prep], approveIds: [who.appr], setupIds: [who.setA], viewIds: [], proofIds: [], fileIds: [], keepYears: null };
    expect(await refusal(run(() => access.saveSalaryAccess(as("hal"), { version: 1, ...lists, peopleSeeOwn: true })))).toBe("HR_SALARY_NOT_FOUND");
    // The names first, so that only the switch is left to tell.
    await run(() => access.saveSalaryAccess(as("root"), { version: 1, ...lists, peopleSeeOwn: false }));
    const saved = async () => (await tenant.auditLog.findMany({ where: { action: "hr.salary_access_saved" }, select: { metadata: true } })).map((a) => (a.metadata as { peopleSeeOwn: boolean }).peopleSeeOwn).filter(Boolean).length;
    const bell = async () => {
      const rows = await tenant.notification.findMany({ where: { userId: { in: Object.values(who) } }, select: { userId: true, title: true, body: true } });
      await tenant.notification.deleteMany({ where: { userId: { in: Object.values(who) } } });
      return rows;
    };
    await bell();
    expect(await saved()).toBe(0);
    expect(await run(() => access.saveSalaryAccess(as("root"), { version: 2, ...lists, peopleSeeOwn: true }))).toMatchObject({ version: 3, peopleSeeOwn: true });
    // On record, and the other super admins learn it as they learn of a change of names.
    expect(await saved()).toBe(1);
    expect(await bell()).toEqual([{ userId: who.root2, title: 'Salary root Test switched "People can see their own results" on', body: "On: every employee can open their own approved months under My salary." }]);
    await run(() => access.saveSalaryAccess(as("root"), { version: 3, ...lists, keepYears: 8, peopleSeeOwn: true }));
    expect(await bell()).toEqual([]);
    expect((await list("ana")).months).toHaveLength(1);
    expect((await may("ana")).own).toBe(true);
    await run(() => access.saveSalaryAccess(as("root"), { version: 4, ...lists, peopleSeeOwn: false }));
    expect((await bell()).map((n) => [n.userId, n.body])).toEqual([[who.root2, "Off: nobody opens their own salary results any more."]]);
    expect([await refusal(list("ana")), await refusal(month("ana"))]).toEqual(["HR_SALARY_NOT_FOUND", "HR_SALARY_NOT_FOUND"]);
  });

  it("show the approved months of the one who asks, and nobody else's", async () => {
    await seeOwn();
    await approved("2026-04");
    await lock("2026-05");
    const v = await started("2026-05");
    const both = async () => [(await list("ana")).months.map((m) => m.month), await refusal(month("ana", "2026-05"))];
    expect(await both()).toEqual([["2026-04"], "HR_SALARY_NOT_FOUND"]);
    const waiting = await send(v);
    expect(await both()).toEqual([["2026-04"], "HR_SALARY_NOT_FOUND"]);
    await approve(waiting);
    expect(await both()).toEqual([["2026-05", "2026-04"], "allowed"]);
    // Who prepared it opens their own here, and finds no line of anybody else.
    expect((await month("ana")).figures!.netPay).toBe("98000.00");
    expect((await month("ben")).figures!.netPay).not.toBe("98000.00");
    expect((await month("prep")).person!.id).toBe(who.prep);
    for (const key of ["cem", "man", "root", "hal", "view"] as const) expect([(await list(key)).months, await refusal(month(key))], key).toEqual([[], "HR_SALARY_NOT_FOUND"]);
    for (const bad of ["2026-13", "x", "../2026-04"]) expect(await refusal(month("ana", bad))).toBe("HR_SALARY_NOT_FOUND");
  });

  it("hold no note, flag or name of whoever worked on the run", async () => {
    await seeOwn();
    await tenant.employeeProfile.update({ where: { userId: who.ana }, data: { bankAccountIdx: "bank-other" }, select: { userId: true } });
    let v = await started("2026-04");
    v = await run(() => runs.noteSalaryPerson(as("prep"), v.id, who.ana, { seen: v.seen, code: "NEW_BANK", note: "Asked twice about the bank" }));
    await approve(await send(v));
    await tenant.employeeProfile.update({ where: { userId: who.ana }, data: { bankAccountIdx: "bank-ana" }, select: { userId: true } });
    const seen = await month("ana");
    expect(Object.keys(seen).sort()).toEqual(["approvalEnded", "engineVersion", "figures", "month", "notChecked", "person", "refusal", "rules", "settlement", "state", "trial"]);
    const text = JSON.stringify([seen, await list("ana")]);
    for (const hidden of ["Asked twice", "NEW_BANK", who.prep, who.appr, "Salary prep Test", "Salary appr Test", "flags", "unusual", "closed", "undecided"]) expect(text, hidden).not.toContain(hidden);
  });

  it("hold nothing that was typed about the person in the set-up, and neither does their file", async () => {
    await seeOwn();
    const typed = { providentFund: { memberFrom: null, pensionFrom: null, notMemberReason: "Typed one", notInPensionReason: "Typed two", employeeOnFullWages: false, employerOnFullWages: false, higherPension: false }, professionalTaxExemptReason: "Typed three", welfareFundExemptReason: "Typed four" };
    await entries([personEntry(who.ana, typed)]);
    const v = await approved("2026-04");
    expect(JSON.stringify(await figures(v.id, "ana"))).toMatch(/Typed one.*Typed three|Typed three.*Typed one/);
    const file = (edition: "self" | "hr", by: Who) => run(() => subject.salaryForExport(edition, as(by), who.ana));
    const seen = JSON.stringify([await month("ana"), await list("ana"), await file("self", "ana"), await file("hr", "ana").catch(() => null)]);
    expect(seen).not.toContain("Typed");
    expect(seen).toContain("As the company's set-up says. Ask HR");
    expect((await file("self", "ana")).sections.salaryFacts.map((f) => f.providentFund)).toEqual(["Not a member."]);
    expect((await file("hr", "view")).sections.salaryFacts.map((f) => f.providentFund)).toEqual(["Not a member. Typed one"]);
  });

  it("say so while nothing is checked, and are on record", async () => {
    await seeOwn();
    await approved("2026-04");
    expect([(await list("ana")).notChecked, (await month("ana")).notChecked, (await may("ana")).notChecked]).toEqual([null, null, null]);
    await seedRules({ trial: true });
    const words = "Not checked by a payroll professional.";
    // The month was approved while a professional's approval stood: it is no trial now, and says in plain words what has ended.
    const ended = "A payroll professional had approved the rules when this was approved. That approval has ended since. The figures stay as they were approved.";
    for (const seen of [await list("ana"), await month("ana")]) expect(seen).toMatchObject({ notChecked: null, approvalEnded: ended });
    expect([(await may("ana")).notChecked, (await may("prep")).notChecked]).toEqual([words, words]);
    // Their file says the same, and says it no more once it is approved.
    const file = async (key: Who = "ana") => (await run(() => subject.salaryForExport("self", as(key), who[key]))).note;
    expect(await file()).toBe(`${ended} ${subject.SALARY_EXPORT_NOTE}`);
    expect(await file("cem")).toBe(`${words} ${subject.SALARY_EXPORT_NOTE}`);
    // A real trial keeps its label, whatever is approved today.
    await tenant.hrSalaryRun.updateMany({ data: { trial: true } });
    await seedRules();
    expect([(await list("ana")).notChecked, (await month("ana")).notChecked, await file()]).toEqual([words, words, `${words} ${subject.SALARY_EXPORT_NOTE}`]);
    await tenant.hrSalaryRun.updateMany({ data: { trial: false } });
    await seedRules({ trial: true });
    await seedRules();
    expect(await file()).toBe(subject.SALARY_EXPORT_NOTE);
    const rows = await tenant.auditLog.findMany({ where: { actorId: who.ana, action: { startsWith: "hr.salary_own" } }, select: { action: true, metadata: true } });
    expect(rows).toHaveLength(6);
    expect(rows).toEqual(expect.arrayContaining([{ action: "hr.salary_own_results_viewed", metadata: { subjectUserId: who.ana } }, { action: "hr.salary_own_result_viewed", metadata: { subjectUserId: who.ana, month: "2026-04" } }]));
  });

  it("are not for an External account, even one with results from before", async () => {
    await seeOwn();
    await approved("2026-04");
    expect(await refusal(list("ext"))).toBe("NOT_AN_EMPLOYEE");
    await tenant.user.update({ where: { id: who.ana }, data: { accountType: "EXTERNAL" } });
    try {
      expect([await refusal(list("ana")), await refusal(month("ana")), (await may("ana")).own]).toEqual(["NOT_AN_EMPLOYEE", "NOT_AN_EMPLOYEE", false]);
    } finally {
      await tenant.user.update({ where: { id: who.ana }, data: { accountType: "EMPLOYEE" } });
    }
  });
});

describe("an erasure", () => {
  it("empties balances, corrections, notes and why a run was sent back", async () => {
    await run(() => items.addSalaryItem(as("prep"), "LOAN", { userId: who.ben, month: "2026-04", label: "Laptop", amount: "10000", instalment: "1000", yearlyInterestPercent: null, agreement: "Letter" }));
    await approved("2026-04");
    await lock("2026-04", { ben: { absent: ["2026-04-01"] } });
    await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    const [c] = (await run(() => fixes.listSalaryCorrections(as("view")))).items;
    await run(() => fixes.decideSalaryCorrection(as("prep"), c!.id, { version: c!.version, decision: "REJECT", note: "About Ben" }));
    await lock("2026-05");
    let may = await send(await started("2026-05"));
    may = await run(() => runs.sendBackSalaryRun(as("appr"), may.id, { seen: may.seen, reason: "Ben again" }));
    await run(() => runs.noteSalaryPerson(as("prep"), may.id, who.ben, { seen: may.seen, code: "LEAVE_OUT", note: "Ben waits" }));
    const texts = async () => {
      const [move] = await tenant.hrSalaryMovement.findMany({ omit: { amountsEnc: false } });
      const [fix] = await tenant.hrSalaryCorrection.findMany({ omit: { detailsEnc: false, noteEnc: false } });
      const back = await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: may.id }, omit: { sentBackReasonEnc: false } });
      return [move!.amountsEnc, fix!.detailsEnc, fix!.noteEnc, back.sentBackReasonEnc];
    };
    expect((await texts()).every((t) => typeof t === "string" && t.length > 20)).toBe(true);
    const due = await run(() => subject.salaryEraseItems(tenant as never, who.ben));
    await run(() => tenant.$transaction((tx) => subject.eraseSalaryTx(tx as never, due.map((d) => d.rowId), new Date())));
    expect(await texts()).toEqual([null, null, null, null]);
    expect(await tenant.hrSalaryNote.count({ where: { userId: who.ben } })).toBe(0);
    // And the rest still opens.
    expect((await get(may.id)).sentBackReason).toBe("");
    expect((await run(() => fixes.listSalaryCorrections(as("view")))).items).toEqual([]);
  });
});

describe("an erasure beside a calculation", () => {
  it("waits for the run before it holds any result, so that neither blocks the other", async () => {
    const v = await started("2026-04");
    const rows = (await run(() => subject.salaryEraseItems(tenant as never, who.ben))).map((d) => d.rowId).filter((r) => r.startsWith("result:"));
    expect(rows).toHaveLength(1);
    let erase: Promise<unknown> = Promise.resolve();
    // As the end of a calculation does: the run, then its results.
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrSalaryRun\` WHERE id = ${v.id} FOR UPDATE`;
      erase = run(() => tenant.$transaction((t) => subject.eraseSalaryTx(t as never, rows, new Date()), { timeout: 20_000 })).then(() => "erased", (e: unknown) => e);
      await new Promise((resolve) => setTimeout(resolve, 700));
      await tx.hrSalaryResult.updateMany({ where: { runId: v.id }, data: { ruleIds: [] } });
    }, { timeout: 20_000 });
    expect(await erase).toBe("erased");
  });
});

describe("every route", () => {
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "hr-salary-integration", client: tenant }, next));
    a.use("/api/hr/salary", requireAuth, hrSalaryRouter);
    a.use(errorHandler);
    return a;
  };
  type Layer = { route?: { path: string; methods: Record<string, boolean> } };
  const routes = (hrSalaryRouter as unknown as { stack: Layer[] }).stack.flatMap((l) => (l.route ? Object.keys(l.route.methods).filter((m) => m !== "head").map((m) => [m, l.route!.path] as const) : []));
  const call = (method: string, path: string, token: string | null) => {
    const made = (request(app()) as unknown as Record<string, (p: string) => request.Test>)[method]!(`/api/hr/salary${path}`);
    return (token === null ? made : made.set("Authorization", `Bearer ${token}`)).send(method === "get" ? undefined : {});
  };
  let v: HrSalaryRunView;
  const real = (path: string) => path.replace(":id", path.startsWith("/runs") ? v.id : randomUUID()).replace(":proofId", randomUUID()).replace(":userId", who.ana).replace(":month", "2026-04").replace(":kind", "BANK");
  const token = async (key: Who, org = ORG) => signAccessToken(who[key], (await tenant.session.create({ data: { userId: who[key], refreshHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000) }, select: { id: true } })).id, org);

  it("answers nobody without a sign-in, nobody of another workspace, and nobody without the right, whatever their role", async () => {
    expect(routes.length).toBe(82);
    v = await started("2026-04");
    const before = await stored();
    // By role alone nobody has it: neither HR nor the super admin.
    const OPEN: Record<string, Who[]> = { "get /access": [...Object.keys(who)] as Who[], "get /setup/access": ["root"], "get /setup/access/people": ["root"], "put /setup/access": ["root"] };
    // An employee's own tax page, whatever their role: hr-salary-tax.integration.test.ts opens it.
    const own = (path: string) => path.startsWith("/me/tax");
    const outsider = await token("prep", randomUUID());
    const tokens = new Map<Who, string>();
    for (const key of ["root", "hal", "ana", "man", "ext"] as const) tokens.set(key, await token(key));
    // An agent or system account is stopped at the router, whatever the lists say.
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.cem], approveIds: [who.cem], setupIds: [who.cem], viewIds: [who.cem] } });
    const agent = await token("cem");
    await tenant.user.update({ where: { id: who.cem }, data: { isAgent: true } });
    for (const [method, path] of routes) expect((await call(method, real(path), agent)).status, `agent ${method} ${path}`).toBeGreaterThan(400);
    await tenant.user.update({ where: { id: who.cem }, data: { isAgent: false } });
    for (const p of ["/access", "/runs"]) expect((await call("get", p, await token("cem"))).status).toBe(200);
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep, who.prep2], approveIds: [who.appr, who.appr2], setupIds: [who.setA, who.setB], viewIds: [who.view] } });
    const later1 = await stored();
    before.splice(0, before.length, ...later1);
    const allowed: string[] = [];
    for (const [method, path] of routes) {
      expect((await call(method, real(path), null)).status, `${method} ${path}`).toBe(401);
      expect((await call(method, real(path), outsider)).status, `${method} ${path}`).toBe(401);
      for (const [key, t] of tokens) {
        const { status, body } = await call(method, real(path), t);
        const open = (OPEN[`${method} ${path}`] ?? []).includes(key);
        // The comparison follows "People can see their own results", which is off here.
        if (path === "/me/tax/compare") expect([status, body.code], `${key} ${path}`).toEqual([404, "HR_SALARY_NOT_FOUND"]);
        else if (own(path)) expect(key === "ext" ? [409, 422] : [200, 404, 422], `${key} ${method} ${path}`).toContain(status);
        else if (open) expect([200, 422], `${key} ${method} ${path}`).toContain(status);
        else expect([status, body.code], `${key} ${method} ${path}`).toEqual([404, "HR_SALARY_NOT_FOUND"]);
        if (status === 200) allowed.push(`${key} ${method} ${path}`);
      }
    }
    expect(allowed.length).toBeGreaterThan(5);
    expect(await stored()).toEqual(before);
  });

  it("gives a signed-in employee their own results and no way to ask for another's", async () => {
    v = await approved("2026-04");
    const closed = await call("get", "/me", await token("ana"));
    expect([closed.status, closed.body.code]).toEqual([404, "HR_SALARY_NOT_FOUND"]);
    await seeOwn();
    const t = await token("ana");
    const list = await call("get", "/me", t);
    expect([list.status, list.body.months.length, list.headers["cache-control"]]).toEqual([200, 1, expect.stringContaining("no-store")]);
    expect((await call("get", "/me/2026-04", t)).body.person.id).toBe(who.ana);
    for (const path of [`/me?userId=${who.ben}`, `/me/2026-04?userId=${who.ben}`]) expect((await call("get", path, t)).status, path).toBe(422);
    // The run itself stays shut, whoever's line it is.
    for (const key of ["ana", "ben"] as const) expect((await call("get", `/runs/${v.id}/people/${who[key]}`, t)).status).toBe(404);
    for (const key of ["man", "hal", "root", "cem"] as const) expect([(await call("get", "/me", await token(key))).body.months, (await call("get", "/me/2026-04", await token(key))).status], key).toEqual([[], 404]);
    const outside = await token("ext");
    for (const path of ["/me", "/me/2026-04"]) expect((await call("get", path, outside)).body.code, path).toBe("NOT_AN_EMPLOYEE");
    for (const path of ["/me", "/me/2026-04"]) expect((await call("get", path, null)).status, path).toBe(401);
    off.on = false;
    for (const path of ["/me", "/me/2026-04"]) expect((await call("get", path, t)).body.code, path).toBe("HRMS_MODULE_OFF");
  });

  it("gives each right its own part and no other", async () => {
    v = await started("2026-04");
    const READ = ["/runs", "/runs/:id", "/runs/:id/people", "/runs/:id/people/:userId", "/loans", "/recoveries", "/one-offs", "/corrections", "/settlements", "/bonus", "/pf-charge", "/year-data"].map((p) => `get ${p}`);
    const ITEM = ["/loans", "/recoveries", "/one-offs"].flatMap((p) => [`post ${p}`, `put ${p}/:id`, `post ${p}/:id/close`]);
    // Without a name /people stops at the form, past the door. /me is closed: the setting is off.
    const TAX = routes.filter(([, p]) => p.startsWith("/me/tax") && !/compare|proofs\/:proofId/.test(p)).map(([m, p]) => `${m} ${p}`);
    const both = ["get /access", "get /people", "get /rules", ...TAX];
    const MAY: Array<[Who, string[]]> = [
      ["view", [...both, ...READ, "get /runs/:id/people/:userId/payslip", "post /runs/:id/compare"]],
      ["setA", [...both, "get /pay-lines", "get /setup", "get /setup/people", "get /setup/sites", "post /setup/entries", "post /setup/entries/decide", "post /setup/entries/:id/withdraw"]],
      ["appr", [...both, ...READ, "post /runs/:id/compare", "post /runs/:id/approve", "post /runs/:id/send-back", "post /runs/:id/mark-paid", "post /settlements/:id/paid", "post /bonus/:id/send-back", "post /bonus/:id/approve"]],
      ["prep", [...both, "get /pay-lines", ...READ, ...ITEM, "post /corrections/check", "post /corrections/:id/decide", "post /corrections/:id/reopen", "post /corrections/:id/returned", "post /runs", "post /settlements", "put /settlements/:id/decisions", "post /settlements/:id/paid", "post /bonus", "put /bonus/:id/decisions", ...["calculate", "send", "send-back", "discard"].map((s) => `post /bonus/:id/${s}`), ...["calculate", "send", "send-back", "mark-paid", "discard", "compare"].map((s) => `post /runs/:id/${s}`), "post /runs/:id/leave-out", "post /runs/:id/people/:userId/note"]]
    ];
    for (const [key, list] of MAY) {
      const t = await token(key);
      const got: string[] = [];
      for (const [method, path] of routes) {
        const { status, body } = await call(method, real(path), t);
        expect(status, `${key} ${method} ${path}`).toBeLessThan(500);
        // An empty body stops at the form: past the door. A made-up id of an entry stops behind it too, but reads as the door.
        if (status !== 404) got.push(`${method} ${path}`);
        else expect(body.code).toBe("HR_SALARY_NOT_FOUND");
      }
      expect(got.sort(), key).toEqual(list.filter((r) => r !== "post /setup/entries/:id/withdraw").sort());
    }
    await Promise.all(later.list.splice(0));
  });

  it("keeps every answer out of caches, refuses a HEAD that would open a result, and is gone while the module is off", async () => {
    v = await started("2026-04");
    const t = await token("view");
    const opened = await call("get", `/runs/${v.id}/people/${who.ana}`, t);
    expect([opened.status, opened.headers["cache-control"]]).toEqual([200, expect.stringContaining("no-store")]);
    expect(await tenant.auditLog.count({ where: { action: "hr.salary_result_viewed", metadata: { path: "$.subjectUserId", equals: who.ana } } })).toBe(1);
    const head = await request(app()).head(`/api/hr/salary/runs/${v.id}/people/${who.ana}`).set("Authorization", `Bearer ${t}`);
    expect(head.status).not.toBe(200);
    expect(await tenant.auditLog.count({ where: { action: "hr.salary_result_viewed" } })).toBe(1);
    for (const path of [`/runs/${v.id}/people`, "/loans", "/recoveries", "/one-offs", "/corrections", "/year-data", `/year-data/${who.ana}`]) expect((await request(app()).head(`/api/hr/salary${path}`).set("Authorization", `Bearer ${t}`)).status, path).not.toBe(200);
    expect(await tenant.auditLog.count({ where: { action: "hr.salary_list_viewed" } })).toBe(0);
    for (const path of ["/setup/people", "/me"]) expect((await request(app()).head(`/api/hr/salary${path}`).set("Authorization", `Bearer ${await token("setA")}`)).status, path).toBe(405);
    expect((await request(app()).head("/api/hr/salary/setup").set("Authorization", `Bearer ${await token("setA")}`)).status).toBe(405);
    expect((await call("get", `/runs/${v.id}?x=1`, t)).status).toBe(422);
    off.on = false;
    expect((await call("get", "/access", t)).body).toEqual({ prepare: false, approve: false, setup: false, view: false, proofs: false, files: false, tax: false, own: false, notChecked: "Not checked by a payroll professional." });
    for (const [method, path] of routes.filter(([, p]) => p !== "/access")) expect((await call(method, real(path), t)).status, `${method} ${path}`).toBe(403);
  });
});
