/**
 * Final settlements against REAL MySQL/MariaDB. Invented people, EXAMPLE rules, not legal advice. Worked by hand for ANA, who joined on
 * 1 January 2020 with 12,00,000 a year (Basic 50,000.00, House rent 25,000.00, Special 25,000.00 a month) and leaves on 17 April 2026:
 *
 *   Pay for 17 of 30 days                28,333.33 + 14,166.67 + 14,166.67 = 56,666.67
 *   Unused leave, 10 days of gross pay   1,00,000 / 30 x 10                = 33,333.00
 *   Gratuity, 6 years                    75,000 x 15 / 26 x 6              = 2,59,615.00 (wages: Basic and Special)
 *   Own provident fund 1,800.00, professional tax 200.00, no income tax.
 *   With the wages: 88,000 to the rupee; gratuity 2,59,615.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import type { HrSalaryRunView, HrSalarySettlementDecisions, HrSalarySettlementView } from "@timesheet/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { clearRules, COMPANY_ENTRIES, lockMonth, payRecord, personEntry, SALARY_TABLES, seedRules, type SeedRow } from "../helpers/hr-salary-world.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { snapshotHash } from "../../src/services/payroll-lock.service.js";
import { runInTenant } from "../helpers/tenant-context.js";

const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string; link: string }> }));
vi.mock("../../src/services/notify.service.js", async (original) => ({ ...(await original<object>()), dispatchNotification: async (n: (typeof sent.list)[number]) => void sent.list.push(n), dispatchInAppToMany: async ({ userIds, ...n }: Omit<(typeof sent.list)[number], "userId"> & { userIds: string[] }) => void sent.list.push(...userIds.map((userId) => ({ userId, ...n }))) }));
const off = vi.hoisted(() => ({ on: true, bank: true }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({
  ...(await original<object>()),
  isHrmsModuleOn: async () => off.on,
  getHrmsSettings: async () => ({ includeBankInPayrollExport: off.bank }),
  assertHrmsModuleEnabled: async () => { if (!off.on) throw new (await import("../../src/middleware/error.js")).AppError(403, "off", { code: "HRMS_MODULE_OFF" }); }
}));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [], isPlanningCapabilityAllowed: async () => true }));
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { controlPrisma } = await import("../../src/config/control-prisma.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
const { requireAuth } = await import("../../src/middleware/auth.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { signAccessToken } = await import("../../src/utils/security.js");
const { encryptHrField, getHrKeyRing, hrBlindIndex } = await import("../../src/utils/hr-crypto.js");
const { BANK_INDEX_PURPOSE, profileAad } = await import("../../src/services/hr-profile/profile-fields.js");
const { hrSalaryJournalGroups, permissions } = await import("@timesheet/shared");
const { hrSalaryRouter } = await import("../../src/controllers/hr-salary.controller.js");
const access = await import("../../src/services/hr-salary/access.js");
const setup = await import("../../src/services/hr-salary/setup.js");
const runs = await import("../../src/services/hr-salary/runs.js");
const views = await import("../../src/services/hr-salary/run-views.js");
const slips = await import("../../src/services/hr-salary/payslips.js");
const files = await import("../../src/services/hr-salary/files.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
const who = { root: "", root2: "", hal: "", man: "", setA: "", setB: "", prep: "", appr: "", view: "", file: "", appr2: "", ana: "", ben: "", cid: "" };
type Who = keyof typeof who;
const ROLES: Partial<Record<Who, string>> = { root: "SUPER_ADMIN", root2: "SUPER_ADMIN", hal: "HR_ADMIN", man: "MANAGER" };
const as = (key: Who, permissions: string[] = []) => ({ id: who[key], role: ROLES[key] ?? "EMPLOYEE", permissions, ip: "127.0.0.1" });
const NUMBERS = [permissions.HR_SENSITIVE_VIEW];
const run = async <T>(fn: () => Promise<T>) => {
  try {
    return await runInTenant(tenant, fn, ORG, "hr-salary-settlement");
  } finally {
    while (later.list.length > 0) await runInTenant(tenant, () => Promise.all(later.list.splice(0)), ORG, "hr-salary-settlement");
  }
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code ?? String(e));
const told = async (p: Promise<unknown>) => p.then(() => "allowed", (e: Error) => e.message);

const entries = async (list: unknown[]) => {
  await run(() => setup.proposeSalaryEntries(as("setA"), { entries: list }));
  const ids = (await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" }, select: { id: true } })).map((r) => r.id);
  await run(() => setup.decideSalaryEntries(as("setB"), { ids, decision: "APPROVE", note: "" }));
};
const ACCOUNTS = Object.fromEntries(Object.keys(hrSalaryJournalGroups).map((g, i) => [g, String(4000 + i)]));
const accounts = (over: object = {}) => ({ kind: "ACCOUNTS", fromMonth: "2026-04", values: { ...ACCOUNTS, ...over } });
const STAFF: Who[] = ["ana", "ben", "cid"];
const lock = (month: string, over: Partial<Record<Who, Partial<SeedRow>>> = {}) => lockMonth(tenant, month, STAFF.map((k) => ({ userId: who[k], ...over[k] })));
const sentRun = async (month: string): Promise<HrSalaryRunView> => {
  const { id } = await run(() => runs.startSalaryRun(as("prep"), { month }));
  await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
  const v = await run(() => views.getSalaryRun(as("prep"), id));
  return run(() => runs.sendSalaryRun(as("prep"), id, { seen: v.seen, fingerprint: v.fingerprint }));
};
const approve = (v: HrSalaryRunView) => run(() => runs.approveSalaryRun(as("appr"), v.id, { seen: v.seen, fingerprint: v.fingerprint }));
const approved = async (month: string) => approve(await sentRun(month));
const seeOwn = (on = true) => tenant.hrSalarySettings.updateMany({ data: { peopleSeeOwn: on } });
const audits = (action: string) => tenant.auditLog.findMany({ where: { action: `hr.salary_${action}` }, orderBy: { createdAt: "asc" } });
const make = (id: string, kind: string, over: object = {}, key: Who = "file", rights: string[] = []) => run(() => files.makeSalaryFile(as(key, rights), id, kind, { format: null, numbers: false, reason: "", ...over }));
const linesOf = (f: { bytes: Buffer }) => f.bytes.toString("utf8").split("\r\n").slice(0, -1);
const LEAVE = { kind: "POLICY", policy: "LEAVE_ENCASHMENT", fromMonth: "2026-04", values: { monthCountsAs: 30, rounding: { unit: "1", mode: "HALF_UP" }, basis: "GROSS" } };
const NOTICE = { kind: "PART", label: "Notice pay", fromMonth: "2026-04", values: { wageClass: "OUTSIDE", taxable: true, professionalTax: false } };
const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
/** An accepted exit whose last day has come: the account is closed. */
const exitOf = async (key: Who) => (await tenant.hrExit.findFirstOrThrow({ where: { userId: who[key] } })).id;
async function left(key: Who, lastDay: string, over: object = {}): Promise<void> {
  await tenant.hrExit.create({ data: { userId: who[key], type: "RESIGNATION", status: "COMPLETED", submittedOn: at("2026-04-01"), submittedById: who[key], proposedLastDay: at(lastDay), policyLastDay: at(lastDay), lastWorkingDate: at(lastDay), ...over } });
  await tenant.user.update({ where: { id: who[key] }, data: { status: "INACTIVE", lastWorkingDate: at(lastDay) } });
  await lock(lastDay.slice(0, 7), { [key]: { lastWorkingDate: lastDay } });
}
const items = await import("../../src/services/hr-salary/items.js");
const mine = await import("../../src/services/hr-salary/mine.js");
const record = await import("../../src/services/hr-salary/subject-record.js");
const { getAttendanceSettings } = await import("../../src/services/attendance-settings.service.js");
const settlements = await import("../../src/services/hr-salary/settlements.js");
const DECISIONS: HrSalarySettlementDecisions = {
  service: { reason: "RESIGNATION", fixedTerm: false, noBreaks: true, pieceRatedOrSeasonal: false, note: "Letter of resignation and the attendance register checked." },
  gratuityHeldBack: { kind: "NONE", amount: null, note: "" },
  notice: { kind: "NONE", days: 0, ground: null, note: "Notice was served in full." },
  leave: { halfDays: 20, note: "Leave balance on the last day." },
  taxFree: { averageSalary: "50000", gratuityUsedBefore: "0", leaveUsedBefore: "0", note: "The person has said that nothing was used before." }
};
const look = (id: string, key: Who = "prep") => run(() => settlements.getSalarySettlement(as(key), id));
const decide = async (id: string, over: Partial<HrSalarySettlementDecisions> = {}, key: Who = "prep") => run(async () => settlements.decideSalarySettlement(as(key), id, { seen: (await settlements.getSalarySettlement(as(key), id)).run.seen, decisions: { ...DECISIONS, ...over } }));
const calculated = async (id: string): Promise<HrSalarySettlementView> => {
  await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
  return look(id);
};
const prepared = async (key: Who = "ana", over: Partial<HrSalarySettlementDecisions> = {}): Promise<HrSalarySettlementView> => {
  const exitId = await exitOf(key);
  const { run: made } = await run(() => settlements.startSalarySettlement(as("prep"), { exitId }));
  await decide(made.id, over);
  return calculated(made.id);
};
const send = (v: HrSalaryRunView) => run(() => runs.sendSalaryRun(as("prep"), v.id, { seen: v.seen, fingerprint: v.fingerprint }));
const explain = (id: string, key: Who, code: string) => run(async () => runs.noteSalaryPerson(as("prep"), id, who[key], { seen: (await views.runView(as("prep"), id)).seen, code, note: "Checked with the person." }));
/** Ready to be sent: nobody was paid here before, so the account is new to the program. */
const ready = async (key: Who = "ana", over: Partial<HrSalarySettlementDecisions> = {}) => explain((await prepared(key, over)).run.id, key, "NEW_BANK");
const settled = async (key: Who = "ana", over: Partial<HrSalarySettlementDecisions> = {}) => approve(await send(await ready(key, over)));
const pay = (id: string, part: string, paidOn: string, over: object = {}, key: Who = "prep") => run(async () => settlements.markSalarySettlementPaid(as(key), id, { seen: (await views.runView(as(key), id)).seen, part, paidOn, reference: `REF ${part}`, ...over }));
const amounts = (v: HrSalarySettlementView) => v.payments.map((p) => [p.part, p.amount, p.dueOn]);

const clear = async () => {
  for (const model of [...SALARY_TABLES, "hrPayRecord", "payrollMonthLock", "payrollMonthSnapshot"] as const) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
};
/** Made-up numbers of the right length, sealed as the profile seals them. */
const profileOf = (userId: string, n: number) => {
  const ring = getHrKeyRing();
  const seal = (field: Parameters<typeof profileAad>[2], value: string) => encryptHrField(value, profileAad(ORG, userId, field), ring);
  const [uan, esi, pan, bankAccount] = [`10000000000${n}`, `310000000${n}`, `AAAPA000${n}A`, `0001112220${n}`];
  return { uanEnc: seal("uan", uan), uanLast4: uan.slice(-4), esiEnc: seal("esi", esi), esiLast4: esi.slice(-4), panEnc: seal("pan", pan), panLast4: pan.slice(-4), bankAccountEnc: seal("bankAccount", bankAccount), bankAccountLast4: bankAccount.slice(-4), bankAccountIdx: hrBlindIndex(BANK_INDEX_PURPOSE, bankAccount, ORG, ring), bankIfsc: "TEST0000001", bankName: "Example Bank", accountHolderName: `Holder ${n}` };
};
beforeAll(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.CONTROL_DATABASE_URL]) expect(new URL(url ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  for (const [i, key] of (Object.keys(who) as Who[]).entries()) {
    who[key] = (await tenant.user.create({ data: { name: `Settled ${key} Test`, email: `hr-set-${key}-${RUN}@integration.test`, employeeCode: `S-${key}-${RUN}`.slice(0, 20), passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get(ROLES[key] ?? "EMPLOYEE")!, accountType: "EMPLOYEE", joinDate: new Date("2020-01-01"), dateOfBirth: new Date("1990-01-01") }, select: { id: true } })).id;
    await tenant.employeeProfile.create({ data: { userId: who[key], ...profileOf(who[key], i % 10) }, select: { userId: true } });
  }
});
beforeEach(async () => {
  await clear();
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr." } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { status: "ACTIVE", lastWorkingDate: null, deletedAt: null } });
  await seedRules();
  Object.assign(off, { on: true, bank: true });
  const lists = { version: 0, prepareIds: [who.prep], approveIds: [who.appr, who.appr2], setupIds: [who.setA, who.setB], viewIds: [who.view], proofIds: [], fileIds: [who.file], keepYears: null, peopleSeeOwn: false };
  await run(() => access.saveSalaryAccess(as("root"), lists));
  for (const [key, yearly] of [["ana", [600_000, 300_000, 300_000]], ["ben", [120_000, 60_000, 60_000]], ["cid", [120_000, 60_000, 60_000]]] as const) await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who[key], "2026-01-01", { Basic: yearly[0], "House rent": yearly[1], Special: yearly[2] }), select: { id: true } })));
  await entries([...COMPANY_ENTRIES.filter((e) => !("policy" in e && e.policy === "LEAVE_ENCASHMENT")), LEAVE, NOTICE, accounts(), ...STAFF.map((k) => personEntry(who[k]))]);
  await tenant.hrExit.deleteMany({ where: { userId: { in: Object.values(who) } } });
  await left("ana", "2026-04-17");
  sent.list.length = 0;
});
afterAll(async () => {
  vi.useRealTimers();
  const ids = Object.values(who);
  await clear();
  await clearRules();
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { action: { startsWith: "hr.salary_" } }] } });
  await tenant.hrExit.deleteMany({ where: { userId: { in: ids } } });
  await tenant.employeeProfile.deleteMany({ where: { userId: { in: ids } } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
  await putBack();
  await tenant.$disconnect();
});

describe("a final settlement", () => {
  it("is worked out from the exit and the decisions, approved by a second person, and paid in two parts", async () => {
    const list = await run(() => settlements.listSalarySettlements(as("prep")));
    expect(list).toMatchObject({ items: [], waiting: [{ person: { id: who.ana }, lastDay: "2026-04-17" }] });
    const v = await prepared();
    expect(v.run).toMatchObject({ kind: "SETTLEMENT", state: "READY", totals: { gross: "349614.67", deductions: "2000.00", netPay: "347615.00" } });
    // Two working days after a Friday, and thirty days.
    expect(amounts(v)).toEqual([["WAGES", "88000.00", "2026-04-21"], ["GRATUITY", "259615.00", "2026-05-17"]]);
    expect(v.suggested).toMatchObject({ reason: "RESIGNATION", noticeDaysShort: 0 });
    expect(v.run.rules.map((r) => r.id)).toEqual(expect.arrayContaining(["EXAMPLE-LEAVING", "EXAMPLE-GRATUITY", "EXAMPLE-EXIT"]));

    // Sealed, and no amount or reason in the log.
    const row = await tenant.hrSalarySettlement.findUniqueOrThrow({ where: { id: v.run.id }, omit: { decisionsEnc: false } });
    expect(row.decisionsEnc).toMatch(/^v1:/);
    const log = JSON.stringify(await tenant.auditLog.findMany({ where: { action: { startsWith: "hr.salary_" } } }));
    for (const secret of ["259615", "88000", "Letter of resignation", "50000"]) expect(log).not.toContain(secret);
    expect((await audits("settlement_decided"))[0]).toMatchObject({ entity: "HrSalarySettlement", metadata: { subjectUserId: who.ana } });

    const sentOne = await send(await explain(v.run.id, "ana", "NEW_BANK"));
    expect(sent.list.at(-1)).toMatchObject({ title: "A final settlement waits for your approval: April 2026", link: `/app/people/salary/settlements/${v.run.id}` });
    expect(await refusal(run(() => runs.approveSalaryRun(as("prep", ["hr:salary:approve"]), v.run.id, { seen: sentOne.seen, fingerprint: sentOne.fingerprint })))).toBe("HR_SALARY_OWN");
    const done = await approve(sentOne);
    expect(done).toMatchObject({ state: "APPROVED", can: { markPaid: false } });
    // The exit now has the day by law.
    expect(await tenant.hrExit.findFirst({ where: { userId: who.ana } })).toMatchObject({ fnfDueOn: at("2026-04-21"), fnfPaidOn: null });

    expect(await told(run(() => runs.markSalaryRunPaid(as("prep"), v.run.id, { seen: done.seen, paidOn: "2026-04-21", reference: "X" })))).toContain("two payments");
    expect(await told(pay(v.run.id, "WAGES", "2026-04-16"))).toContain("before the last working day");
    await pay(v.run.id, "WAGES", "2026-04-21");
    expect(await run(() => views.runView(as("view"), v.run.id))).toMatchObject({ state: "APPROVED", paidOn: null });
    expect(await tenant.hrExit.findFirst({ where: { userId: who.ana } })).toMatchObject({ fnfPaidOn: at("2026-04-21"), fnfPaidById: who.prep });
    // The same request again changes nothing; another day for it is refused.
    const seen = (await look(v.run.id)).run.seen;
    await pay(v.run.id, "WAGES", "2026-04-21");
    expect((await look(v.run.id)).run.seen).toBe(seen);
    expect(await refusal(pay(v.run.id, "WAGES", "2026-04-22"))).toBe("HR_SALARY_STATE");
    const paid = await pay(v.run.id, "GRATUITY", "2026-05-15");
    expect(paid.run).toMatchObject({ state: "PAID", paidOn: "2026-05-15" });
    expect(paid.can.pay).toBe(false);
  });

  it("holds gratuity back, takes notice within the limit, collects a loan as a whole and leaves the rest open", async () => {
    // Notice 1,00,000 / 30 x 10 = 33,333.33. The limit is half of 56,666.67 less 2,000 required by law: 26,333.33. The loan waits.
    const loan = { userId: who.ana, month: "2026-08", label: "Advance", amount: "5000", agreement: "Signed on 1 March", instalment: "500", yearlyInterestPercent: "0" };
    await run(() => items.addSalaryItem(as("prep"), "LOAN", loan));
    const v = await prepared("ana", { gratuityHeldBack: { kind: "PART", amount: "59615", note: "Order of 10 April on damage to the property." }, notice: { kind: "TAKE", days: 10, ground: "AUTHORISED_IN_WRITING", note: "Left ten days early." } });
    expect(v.payments[1]!.amount).toBe("200000.00");
    const { figures } = await run(() => views.getSalaryRunPerson(as("view"), v.run.id, who.ana));
    const taken = Object.fromEntries(figures!.deductions.map((d) => [d.label, d.amount]));
    expect(taken).toEqual({ "Notice not served": "26333.33", "Professional tax": "200.00", "Provident fund, own share": "1800.00" });
    expect(figures!.explanation.find((e) => e.code === "GRATUITY_WITHHELD")?.amount).toBe("59615.00");
    // 56,666.67 + 33,333.00 - 2,000.00 - 26,333.33 = 61,666.34.
    expect(v.payments[0]!.amount).toBe("61666.00");
    expect(v.run.unusual.map((u) => u.flag)).toContain("LEAVER_REST");
    await explain(v.run.id, "ana", "LEAVER_REST");
    await approve(await send(await explain(v.run.id, "ana", "NEW_BANK")));
    // What didn't fit is asked for later, and never forgotten: 38,333.33 less 26,333.33.
    const rest = (await run(() => items.loadItems(tenant, { userId: who.ana, state: "ACTIVE", erasedAt: null }))).reduce((t, i) => t + i.open, 0n);
    expect(rest).toBe(1_200_000n);
  });

  it("refuses to hold back more than there is, and stops for what only a professional can settle", async () => {
    const more = await prepared("ana", { gratuityHeldBack: { kind: "PART", amount: "300000", note: "Too much" } });
    expect(more.run.refused[0]?.reason).toContain("More is held back");
    expect(more.run.blockers).toContain("The settlement could not be worked out. Solve what is named, then work it out again.");
    await decide(more.run.id, { service: { ...DECISIONS.service, noBreaks: false } });
    expect((await calculated(more.run.id)).run.counts.REFUSED).toBe(1);
    await decide(more.run.id, { service: { ...DECISIONS.service, pieceRatedOrSeasonal: true } });
    expect((await calculated(more.run.id)).run.counts.REFUSED).toBe(1);
  });

  it("needs the approved rules, each by name, and the answer what a day of leave is worth", async () => {
    await controlPrisma.payrollRule.deleteMany({ where: { kind: "LEAVING_PAY_DAYS" } });
    const exitId = await exitOf("ana");
    expect(await told(run(() => settlements.startSalarySettlement(as("prep"), { exitId })))).toMatch(/not approved: .*[Dd]ays to pay on leaving/);
    await seedRules();
    const v = await run(() => settlements.startSalarySettlement(as("prep"), { exitId }));
    // Without decisions there is nothing to work out.
    expect((await calculated(v.run.id)).run).toMatchObject({ state: "NEW", stopped: expect.stringContaining("Enter the decisions") });
    await tenant.hrSalaryEntry.updateMany({ where: { subject: "LEAVE_ENCASHMENT" }, data: { values: { monthCountsAs: 30, rounding: { unit: "1", mode: "HALF_UP" } } } });
    await decide(v.run.id);
    expect((await calculated(v.run.id)).run.refused[0]?.code).toBe("LEAVE_WITHOUT_BASIS");
    await decide(v.run.id, { leave: { halfDays: 0, note: "None left." } });
    expect((await calculated(v.run.id)).run.counts.OK).toBe(1);
    await seedRules({ trial: true });
    const trial = await calculated(v.run.id);
    expect(trial.run).toMatchObject({ trial: true, notChecked: expect.any(String) });
    expect(await refusal(send(trial.run))).toBe("HR_SALARY_STATE");
  });
});

describe("who may do it", () => {
  it("is not there for anybody without a right, for the person themself, or for whoever only makes files", async () => {
    const v = await prepared();
    for (const key of ["hal", "man", "ben", "setA", "file", "root"] as const) {
      expect(await refusal(look(v.run.id, key))).toBe("HR_SALARY_NOT_FOUND");
      expect(await refusal(run(() => settlements.listSalarySettlements(as(key))))).toBe("HR_SALARY_NOT_FOUND");
      expect(await refusal(run(() => settlements.startSalarySettlement(as(key), { exitId: v.exitId })))).toBe("HR_SALARY_NOT_FOUND");
    }
    // Reading is not deciding, and approving is not preparing.
    for (const key of ["view", "appr"] as const) expect(await refusal(decide(v.run.id, {}, key))).toBe("HR_SALARY_NOT_FOUND");
    expect(await refusal(pay(v.run.id, "WAGES", "2026-04-21", {}, "view"))).toBe("HR_SALARY_NOT_FOUND");
    // Somebody who came back, with every right: their own settlement is not there.
    const all = ["hr:salary:prepare", "hr:salary:approve", "hr:salary:view"];
    const own = as("ana", all);
    for (const p of [() => settlements.getSalarySettlement(own, v.run.id), () => views.getSalaryRun(own, v.run.id), () => views.listSalaryRunPeople(own, v.run.id, {}), () => runs.discardSalaryRun(own, v.run.id, { seen: v.run.seen }), () => settlements.decideSalarySettlement(own, v.run.id, { seen: v.run.seen, decisions: DECISIONS })]) expect(await refusal(run(p))).toBe("HR_SALARY_NOT_FOUND");
    expect(await run(() => settlements.listSalarySettlements(own))).toMatchObject({ items: [], waiting: [] });
    await tenant.hrSalarySettlement.updateMany({ data: { liveKey: null } });
    expect(await refusal(run(() => settlements.startSalarySettlement(own, { exitId: v.exitId })))).toBe("HR_SALARY_OWN");
  });

  it("has every opening on record with the person's id, over the routes too", async () => {
    const v = await prepared();
    await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr." } } });
    const app = express().use(express.json());
    app.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "hr-salary-settlement", client: tenant }, next));
    app.use("/api/hr/salary", requireAuth, hrSalaryRouter);
    app.use(errorHandler);
    const token = async (key: Who) => `Bearer ${signAccessToken(who[key], (await tenant.session.create({ data: { userId: who[key], refreshHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000) }, select: { id: true } })).id, ORG)}`;
    const answer = await request(app).get(`/api/hr/salary/settlements/${v.run.id}`).set("Authorization", await token("view"));
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.headers["cache-control"]).toContain("no-store");
    expect((await audits("result_viewed"))[0]).toMatchObject({ actorId: who.view, metadata: { subjectUserId: who.ana, month: "2026-04" } });
    expect((await request(app).head(`/api/hr/salary/settlements/${v.run.id}`).set("Authorization", await token("view"))).status).toBe(405);
    expect((await request(app).get(`/api/hr/salary/settlements/${v.run.id}`).set("Authorization", await token("ben"))).status).toBe(404);
    const bad = await request(app).put(`/api/hr/salary/settlements/${v.run.id}/decisions`).set("Authorization", await token("prep")).send({ seen: v.run.seen, decisions: { ...DECISIONS, notice: { kind: "TAKE", days: 0, ground: null, note: "" } } });
    expect(bad.status).toBe(422);
    off.on = false;
    expect((await request(app).get(`/api/hr/salary/settlements/${v.run.id}`).set("Authorization", await token("view"))).status).toBe(403);
  });
});

describe("two at once", () => {
  it("is approved once when two approvers press at the same moment", async () => {
    const v = await send(await ready());
    const both = await Promise.all((["appr", "appr2"] as const).map((key) => refusal(run(() => runs.approveSalaryRun(as(key), v.id, { seen: v.seen, fingerprint: v.fingerprint })))));
    expect(both.sort()).toEqual(["HR_SALARY_STATE", "allowed"]);
    expect(await audits("run_approved")).toHaveLength(1);
  });

  it("begins once for an exit, and again only after it was thrown away", async () => {
    const exitId = await exitOf("ana");
    const both = await Promise.all((["prep", "appr2"] as const).map((key) => refusal(run(() => settlements.startSalarySettlement(as(key, ["hr:salary:prepare"]), { exitId })))));
    expect(both.sort()).toEqual(["HR_SALARY_STATE", "allowed"]);
    const [first] = await tenant.hrSalaryRun.findMany({ where: { kind: "SETTLEMENT" } });
    await run(async () => runs.discardSalaryRun(as("prep"), first!.id, { seen: (await views.runView(as("prep"), first!.id)).seen }));
    expect(await tenant.hrSalarySettlement.findFirst({ omit: { decisionsEnc: false } })).toMatchObject({ liveKey: null, decisionsEnc: null });
    expect((await settled()).state).toBe("APPROVED");
  });

  it("never pays a person twice when the month and the settlement are approved at the same moment", async () => {
    const s = await send(await ready());
    // The month was sent before the settlement began: as if two people had worked at the same time.
    await tenant.hrSalarySettlement.updateMany({ data: { liveKey: null } });
    const month = await sentRun("2026-04");
    await tenant.hrSalarySettlement.updateMany({ data: { liveKey: await exitOf("ana") } });
    const both = await Promise.all([refusal(run(() => runs.approveSalaryRun(as("appr"), s.id, { seen: s.seen, fingerprint: s.fingerprint }))), refusal(run(() => runs.approveSalaryRun(as("appr2"), month.id, { seen: month.seen, fingerprint: month.fingerprint })))]);
    expect(both.filter((x) => x === "allowed")).toHaveLength(1);
    const approvedRuns = await tenant.hrSalaryRun.findMany({ where: { state: "APPROVED" }, select: { calcId: true } });
    expect(await tenant.hrSalaryResult.count({ where: { userId: who.ana, state: "OK", calcId: { in: approvedRuns.map((r) => r.calcId!) } } })).toBe(1);
  });
});

describe("beside the run of the month", () => {
  it("holds the month up while it is open, and is left out of it afterwards", async () => {
    const v = await ready();
    const { id } = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }));
    const again = () => run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
    await again();
    expect((await run(() => views.runView(as("prep"), id))).blockers).toContain("1 final settlement is not finished: Settled ana Test. Approve each or throw it away first, so that nobody is paid twice.");
    await approve(await send(v));
    // The figures with Ana in them are out of date, and say so.
    const old = await run(() => views.runView(as("prep"), id));
    expect(await told(run(() => runs.sendSalaryRun(as("prep"), id, { seen: old.seen, fingerprint: old.fingerprint })))).toContain("has changed");
    await again();
    const now = await run(() => views.runView(as("prep"), id));
    expect(now).toMatchObject({ kind: "MONTH", counts: { OK: 2, REFUSED: 0, LEFT_OUT: 0 }, settled: [{ userId: who.ana }], blockers: [], totals: { netPay: "36400.00" } });
    await approve(await run(() => runs.sendSalaryRun(as("prep"), id, { seen: now.seen, fingerprint: now.fingerprint })));
    // Months in one list, settlements in the other.
    expect((await run(() => views.listSalaryRuns(as("view")))).items.map((r) => r.id)).toEqual([id]);
    expect((await run(() => settlements.listSalarySettlements(as("view")))).items.map((r) => r.id)).toEqual([v.id]);
    // The next month is May, whatever settlement there is.
    expect(await run(() => setup.nextSalaryMonth())).toBe("2026-05");
  });

  it("is refused once an approved run has paid the month", async () => {
    const month = await calcMonth("2026-04");
    await approve(await send(await explain(month.id, "ana", "NOT_SETTLED")));
    const exitId = await exitOf("ana");
    expect(await told(run(() => settlements.startSalarySettlement(as("prep"), { exitId })))).toContain("has paid this person already");
  });

  it("is a month of the person's year: a later recovery is worked out on it, and nobody is missing", async () => {
    const v = await prepared("ana", { notice: { kind: "TAKE", days: 20, ground: "AUTHORISED_IN_WRITING", note: "Left early." } });
    await explain(v.run.id, "ana", "LEAVER_REST");
    await approve(await send(await explain(v.run.id, "ana", "NEW_BANK")));
    await approved("2026-04");
    await lock("2026-05", { ana: { lastWorkingDate: "2026-04-17" } });
    const { id } = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-05" }));
    await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
    expect(await run(() => views.runView(as("prep"), id))).toMatchObject({ counts: { OK: 3, REFUSED: 0 }, settled: [] });
  });

  it("is named beside the provider's file of the month, and not compared with it", async () => {
    await settled();
    const { id } = await approved("2026-04");
    const { compareSalaryRun } = await import("../../src/services/hr-salary/compare.js");
    const email = (await tenant.user.findUniqueOrThrow({ where: { id: who.ana } })).email;
    expect(await run(() => compareSalaryRun(as("view"), id, { rows: [{ person: email, values: { NET_PAY: "1" } }] }))).toMatchObject({ people: 0, settled: [{ row: 1, name: "Settled ana Test" }], unknownRows: [], counts: { unexplained: 2, notCompared: 1 } });
  });

  it("leaves the expense batches of the month alone", async () => {
    const batch = await tenant.hrExpenseBatch.create({ data: { code: `B-${RUN}`.slice(0, 16), status: "OPEN", currency: "INR", total: 100, createdById: who.hal, salaryMonth: "2026-04" }, select: { id: true } });
    const v = await settled();
    expect(await tenant.hrExpenseBatch.findUnique({ where: { id: batch.id }, select: { salaryRunId: true, status: true } })).toEqual({ salaryRunId: null, status: "OPEN" });
    await pay(v.id, "WAGES", "2026-04-21");
    await pay(v.id, "GRATUITY", "2026-05-01");
    expect(await tenant.hrExpenseBatch.findUnique({ where: { id: batch.id }, select: { status: true } })).toEqual({ status: "OPEN" });
    await tenant.hrExpenseBatch.delete({ where: { id: batch.id } });
  });
});

describe("the facts it rests on", () => {
  it("goes out of date with the attendance, a decision or the exit", async () => {
    const v = await ready();
    await lock("2026-04", { ana: { lastWorkingDate: "2026-04-17", absent: ["2026-04-15"] } });
    expect(await told(send(v))).toContain("has changed");
    const fresh = await calculated(v.id);
    expect(fresh.payments[0]!.amount).toBe("84666.00");
    await decide(v.id, { leave: { halfDays: 0, note: "None left." } });
    expect((await look(v.id)).run).toMatchObject({ outOfDate: true, can: { send: false } });
    await tenant.hrExit.updateMany({ where: { userId: who.ana }, data: { lastWorkingDate: at("2026-04-20") } });
    expect((await calculated(v.id)).run.stopped).toContain("Throw this settlement away");
  });

  it("uses today's attendance while the month isn't locked, and refuses while something waits or the account is open", async () => {
    await tenant.payrollMonthLock.deleteMany({});
    const v = await prepared();
    expect(v.run.stopped).toContain("isn't locked");
    const { attendanceEnabled, leaveEnabled } = await run(() => getAttendanceSettings());
    await tenant.globalAttendanceSettings.updateMany({ data: { attendanceEnabled: true } });
    try {
      const live = await calculated(v.run.id);
      expect(live.run).toMatchObject({ stopped: null, attendanceVersion: null, counts: { OK: 1 } });
      expect(live.payments[1]!.amount).toBe("259615.00");
      await tenant.globalAttendanceSettings.updateMany({ data: { leaveEnabled: true } });
      const leaveType = await tenant.leaveType.create({ data: { name: `Type ${RUN}`, code: `T${RUN}`.slice(0, 8) }, select: { id: true } });
      await tenant.leaveRequest.create({ data: { userId: who.ana, leaveTypeId: leaveType.id, startDate: at("2026-04-14"), endDate: at("2026-04-14"), status: "PENDING", days: 1, leaveYear: 2026 } });
      expect((await calculated(v.run.id)).run.stopped).toContain("still wait for a decision");
      await tenant.leaveRequest.deleteMany({ where: { userId: who.ana } });
      await tenant.leaveType.delete({ where: { id: leaveType.id } });
    } finally {
      await tenant.globalAttendanceSettings.updateMany({ data: { attendanceEnabled, leaveEnabled } });
    }
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE" } });
    expect((await calculated(v.run.id)).run.stopped).toContain("still open");
  });

  it("is not begun before the last working day or for an exit nobody has accepted", async () => {
    await tenant.hrExit.updateMany({ where: { userId: who.ana }, data: { status: "SUBMITTED" } });
    const exitId = await exitOf("ana");
    expect(await told(run(() => settlements.startSalarySettlement(as("prep"), { exitId })))).toContain("Only an accepted exit");
    await tenant.hrExit.updateMany({ where: { userId: who.ana }, data: { status: "ACCEPTED", lastWorkingDate: at("2099-01-31") } });
    expect(await told(run(() => settlements.startSalarySettlement(as("prep"), { exitId })))).toContain("begins on that day");
    expect(await refusal(run(() => settlements.startSalarySettlement(as("prep"), { exitId: "nobody" })))).toBe("HR_SALARY_NOT_FOUND");
  });
});

describe("the end of a tax year", () => {
  const OPENING = { opening: { upTo: "2027-02", taxable: "1100000", professionalTax: "2200", taxDeducted: "0", stateInsuranceInPeriod: false } };
  /** The clock of the program, not of the database. */
  const inMarch = async (lastDay: string) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-05-20T06:00:00.000Z") });
    await tenant.hrExit.deleteMany({ where: { userId: who.ana } });
    await left("ana", lastDay);
    await entries([personEntry(who.ana, OPENING, "2027-03")]);
  };
  afterEach(() => vi.useRealTimers());

  it("stops on 31 March, when the wages are due in a year the rules don't answer for", async () => {
    await inMarch("2027-03-31");
    const v = await prepared();
    expect(v.run.state).toBe("NEW");
    expect(v.run.stopped).toMatch(/tax year/i);
  });

  it("works out 10 March, and says that the gratuity falls due in the next tax year", async () => {
    await inMarch("2027-03-10");
    const v = await prepared();
    expect(amounts(v).map(([, , due]) => due)).toEqual(["2027-03-12", "2027-04-09"]);
    expect(v.run.unusual.find((u) => u.flag === "OTHER_TAX_YEAR")).toMatchObject({ reasons: [], note: null });
    await explain(v.run.id, "ana", "NEW_BANK");
    expect((await look(v.run.id)).run.can.send).toBe(false);
    const w = await approve(await send(await explain(v.run.id, "ana", "OTHER_TAX_YEAR")));
    // The wages in April would move their tax; the gratuity in April is what the approver has seen.
    expect(await told(pay(w.id, "WAGES", "2027-04-02"))).toContain("another tax year");
    await pay(w.id, "WAGES", "2027-03-12");
    expect((await pay(w.id, "GRATUITY", "2027-04-09")).run.state).toBe("PAID");
  });
});

describe("what comes out of it", () => {
  it("has a payslip for somebody who can't sign in any more, given out by whoever may see results", async () => {
    const v = await settled();
    const slip = await run(() => slips.openPayslipOf(as("view"), v.id, who.ana));
    expect(slip.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(await refusal(run(() => slips.openPayslipOf(as("file"), v.id, who.ana)))).toBe("HR_SALARY_NOT_FOUND");
    // Nobody is told about a page they can't open. Should they come back, it is among their own.
    expect(sent.list.filter((n) => n.userId === who.ana)).toEqual([]);
    await seeOwn();
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE" } });
    expect((await run(() => slips.listMyPayslips(as("ana")))).items).toEqual([expect.objectContaining({ month: "2026-04", settlement: true })]);
    expect((await run(() => slips.openMyPayslip(as("ana"), "2026-04"))).bytes.length).toBeGreaterThan(1000);
    expect((await run(() => mine.getMySalaryMonth(as("ana"), "2026-04"))).figures!.netPay).toBe("347615.00");
  });

  it("tells the person the last day and the two payments of their own settlement, and nothing before it is approved", async () => {
    await seeOwn();
    const waits = await send(await ready());
    const own = () => run(() => mine.getMySalary(as("ana")));
    expect((await own()).months).toEqual([]);
    expect(await refusal(run(() => mine.getMySalaryMonth(as("ana"), "2026-04")))).toBe("HR_SALARY_NOT_FOUND");
    const { id } = await approve(waits);
    await pay(id, "WAGES", "2026-04-20");
    const settlement = { lastDay: "2026-04-17", payments: [{ part: "WAGES", amount: "88000.00", dueOn: "2026-04-21", paidOn: "2026-04-20" }, { part: "GRATUITY", amount: "259615.00", dueOn: "2026-05-17", paidOn: null }] };
    expect((await own()).months).toEqual([{ month: "2026-04", netPay: "347615.00", paidOn: null, settlement }]);
    expect((await run(() => mine.getMySalaryMonth(as("ana"), "2026-04"))).settlement).toEqual(settlement);
    // The exit finds it by its id, and a usual month is none.
    expect((await run(() => settlements.listSalarySettlements(as("prep")))).items).toEqual([expect.objectContaining({ id, exitId: await exitOf("ana") })]);
    await approved("2026-04");
    expect((await run(() => mine.getMySalary(as("ben")))).months).toEqual([expect.objectContaining({ month: "2026-04", settlement: null })]);
    expect((await run(() => mine.getMySalaryMonth(as("ben"), "2026-04"))).settlement).toBeNull();
  });

  it("has a bank list for each payment, files for the authorities and a journal that balances", async () => {
    const { id } = await settled("ana", { notice: { kind: "PAY", days: 3, ground: null, note: "Asked to stop three days early." } });
    expect((await run(() => files.listSalaryFileMonths(as("file")))).items).toEqual([expect.objectContaining({ runId: id, person: "Settled ana Test" })]);
    // Pay instead of notice: 1,00,000 / 30 x 3 = 10,000 more with the wages.
    expect((await run(() => files.getSalaryFiles(as("file"), id))).payments).toEqual([{ part: "WAGES", amount: "98000.00", dueOn: "2026-04-21", paidOn: null, paidWarning: null }, { part: "GRATUITY", amount: "259615.00", dueOn: "2026-05-17", paidOn: null, paidWarning: null }]);
    expect(await told(make(id, "BANK"))).toContain("Choose which payment");
    expect(await refusal(make(id, "PF", { part: "WAGES" }))).toBe("HR_SALARY_INVALID");
    const wages = await make(id, "BANK", { part: "WAGES" });
    expect(wages.name).toMatch(/settlement-.*bank-wages-2026-04/);
    expect(linesOf(wages).at(-1)).toContain("98000.00");
    expect(linesOf(await make(id, "BANK", { part: "GRATUITY" })).at(-1)).toContain("259615.00");
    await pay(id, "WAGES", "2026-04-21");
    // Paid is asked about part by part.
    expect(await refusal(make(id, "BANK", { part: "WAGES" }))).toBe("HR_SALARY_PAID_ALREADY");
    await make(id, "BANK", { part: "GRATUITY" });
    await make(id, "BANK", { part: "WAGES", afterPayment: true });
    const made = (await run(() => files.getSalaryFiles(as("file"), id))).made;
    expect(made.map((m) => [m.part, m.afterPayment])).toEqual([["WAGES", true], ["GRATUITY", false], ["GRATUITY", false], ["WAGES", false]]);
    expect(linesOf(await make(id, "PF")).at(-1)).toContain("1800.00");
    const journal = linesOf(await make(id, "JOURNAL")).join("\n");
    for (const text of ["Gratuity", "Payment for unused leave", "Pay instead of notice"]) expect(journal).toContain(text);
    // A changed account is asked about as in a month.
    await tenant.employeeProfile.update({ where: { userId: who.ana }, data: { bankIfsc: "TEST0000009" } });
    expect(await refusal(make(id, "BANK", { part: "GRATUITY" }))).toBe("HR_SALARY_ACCOUNTS_CHANGED");
    await tenant.employeeProfile.update({ where: { userId: who.ana }, data: { bankIfsc: "TEST0000001" } });
  });

  it("ends the person's tax year: the figures for the certificate are final, with the settlement as their month", async () => {
    await settled();
    const { getSalaryYearOf } = await import("../../src/services/hr-salary/year-data.js");
    const { getSalaryFundCharge } = await import("../../src/services/hr-salary/fund-charge.js");
    const year = await run(() => getSalaryYearOf(as("view"), who.ana, { year: "2026-04" }));
    // 1,00,000 x 17/30 = 56,666.67. Leave of 10 days is 33,333, and 50,000 / 30 x 10 = 16,666.67 of it is free of tax. The gratuity is free.
    expect(year).toMatchObject({ open: [], state: "EVEN", before: null, salary: "73333.00", months: [{ month: "2026-04", settlement: true, salary: "73333.00" }] });
    // The least charge of the month waits for the month itself, and then holds both.
    expect(await told(run(() => getSalaryFundCharge(as("view"), { month: "2026-04" })))).toContain("is not approved yet");
    await approved("2026-04");
    expect(await run(() => getSalaryFundCharge(as("view"), { month: "2026-04" }))).toMatchObject({ members: 3, charges: "225.00", shortfall: "275.00" });
  });

  it("goes with the person's record: the reasons are erased with the figures they explain", async () => {
    const v = await settled();
    const list = await run(() => record.salaryEraseItems(tenant, who.ana));
    expect(list.find((i) => i.rowId === `settlement:${v.id}`)).toMatchObject({ until: "9999-12-31" });
    await run(() => tenant.$transaction((tx) => record.eraseSalaryTx(tx, list.map((i) => i.rowId), new Date())));
    expect(await tenant.hrSalarySettlement.findUnique({ where: { id: v.id }, omit: { decisionsEnc: false } })).toMatchObject({ decisionsEnc: null, userId: who.ana });
    expect((await look(v.id, "view")).decisions).toBeNull();
    expect(await refusal(make(v.id, "JOURNAL"))).toBe("HR_SALARY_STATE");
  });
});

/* ---------- Nobody is paid twice for the same time, and no day is lost ---------- */

const REFUSED = "HR_SALARY_STATE";
const NO_LEAVE = { halfDays: 0, note: "None." };
const calcMonth = async (month: string): Promise<HrSalaryRunView> => {
  const { id } = await run(() => runs.startSalaryRun(as("prep"), { month }));
  await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
  return run(() => views.runView(as("prep"), id));
};
/** Free of tax in Ana's first settlement: 50,000 / 30 x 10 of the leave, and all of the gratuity. */
const USED = { taxFree: { averageSalary: "50000", gratuityUsedBefore: "259615", leaveUsedBefore: "16666.67", note: "As the settlement of April paid it." } };
/** Another exit of Ana, whose account is closed again with its last day. */
async function leftAgain(lastDay: string, joinDate = "2020-01-01", over: object = {}): Promise<string> {
  const { id } = await tenant.hrExit.create({ data: { userId: who.ana, type: "RESIGNATION", status: "COMPLETED", submittedOn: at("2026-04-01"), submittedById: who.ana, proposedLastDay: at(lastDay), policyLastDay: at(lastDay), lastWorkingDate: at(lastDay), ...over }, select: { id: true } });
  await tenant.user.update({ where: { id: who.ana }, data: { status: "INACTIVE", joinDate: at(joinDate), lastWorkingDate: at(lastDay) } });
  await lock(lastDay.slice(0, 7), { ana: { joinDate, lastWorkingDate: lastDay } });
  return id;
}
const begin = (exitId: string) => run(() => settlements.startSalarySettlement(as("prep"), { exitId }));
const sentFor = async (exitId: string, over: Partial<HrSalarySettlementDecisions> = {}): Promise<HrSalaryRunView> => {
  const { run: made } = await begin(exitId);
  await decide(made.id, over);
  for (const u of (await calculated(made.id)).run.unusual.filter((x) => x.reasons.length === 0)) await explain(made.id, "ana", u.flag);
  return send(await run(() => views.runView(as("prep"), made.id)));
};

describe("nobody is paid twice for the same time", () => {
  afterEach(async () => {
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: at("2020-01-01") } });
  });

  it("refuses a second settlement while the joining day lies before the end of the first, in the same month and in a later one", async () => {
    await settled();
    await approved("2026-04");
    for (const last of ["2026-04-25", "2026-05-20"]) {
      const exitId = await leftAgain(last);
      const why = await told(begin(exitId));
      expect(why, last).toContain("Their final settlement up to 17 April 2026 is approved");
      expect(why, last).toContain("paid twice");
    }
    expect(await tenant.hrSalaryRun.count({ where: { kind: "SETTLEMENT" } })).toBe(1);
  });

  it("settles a real second employment, which has a joining day of its own", async () => {
    await settled();
    await approved("2026-04");
    const v = await sentFor(await leftAgain("2026-05-20", "2026-05-04"), USED);
    const done = await approve(v);
    expect(done.state).toBe("APPROVED");
    // 17 of 31 days of 1,00,000, and no gratuity for 17 days.
    const view = await look(v.id);
    expect(view.payments[1]!.amount).toBe("0.00");
    expect((await run(() => views.getSalaryRunPerson(as("view"), v.id, who.ana))).figures!.earnings.filter((e) => e.code.startsWith("PAY:")).map((e) => e.amount)).toEqual(["27419.35", "13709.68", "13709.68"]);
    // The leave the first one paid is in plain sight, and not suggested again.
    expect(view.earlier).toEqual([{ id: expect.any(String), lastDay: "2026-04-17", leaveDays: 10, taxFreeUsed: { gratuity: "259615.00", leave: "16666.67" } }]);
  });

  it("refuses two employments in one month, and a joining day that was put back after the settlement was sent", async () => {
    await settled();
    const same = await leftAgain("2026-04-28", "2026-04-20");
    expect(await told(begin(same))).toContain("Two employments in one month are not supported");
    await tenant.hrExit.delete({ where: { id: same } });
    const exitId = await leftAgain("2026-05-20", "2026-05-04");
    const v = await sentFor(exitId, USED);
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: at("2020-01-01") } });
    expect(await refusal(approve(v))).toBe(REFUSED);
    expect((await calculated(v.id)).run.stopped).toContain("paid twice");
  });

  it("begins one at a time for a person, and approves only one of two that were sent, also at the same moment", async () => {
    const first = await sentFor(await exitOf("ana"));
    const other = await leftAgain("2026-04-17");
    expect(await told(begin(other))).toContain("another settlement of this person");
    // As if both had been begun before this rule.
    await tenant.hrSalaryRun.update({ where: { id: first.id }, data: { state: "DISCARDED" } });
    const second = await sentFor(other);
    await tenant.hrSalaryRun.update({ where: { id: first.id }, data: { state: "SENT" } });
    const both = await Promise.all([refusal(run(() => runs.approveSalaryRun(as("appr"), first.id, { seen: first.seen, fingerprint: first.fingerprint }))), refusal(run(() => runs.approveSalaryRun(as("appr2"), second.id, { seen: second.seen, fingerprint: second.fingerprint })))]);
    expect(both.sort()).toEqual([REFUSED, "allowed"]);
    const [left_] = await tenant.hrSalaryRun.findMany({ where: { kind: "SETTLEMENT", state: "READY" } });
    expect((await calculated(left_!.id)).run.stopped).toContain("paid twice");
  });

  it("refuses an exit whose settlement was paid by hand, also when that is recorded after it was sent, and service such an exit has paid", async () => {
    const exitId = await exitOf("ana");
    const v = await sentFor(exitId);
    await tenant.hrExit.update({ where: { id: exitId }, data: { fnfPaidOn: at("2026-04-20") } });
    expect(await refusal(approve(v))).toBe(REFUSED);
    expect((await calculated(v.id)).run.stopped).toContain("was paid on 20 April 2026");
    await run(async () => runs.discardSalaryRun(as("prep"), v.id, { seen: (await views.runView(as("prep"), v.id)).seen }));
    expect(await told(begin(exitId))).toContain("was paid on 20 April 2026");
    expect(await told(begin(await leftAgain("2026-05-20")))).toContain("paid twice");
  });
});

describe("no day is lost without a word", () => {
  const ofAna = (v: HrSalaryRunView) => v.refused.find((r) => r.userId === who.ana);
  it("refuses the month of somebody who is settled and back, or whose last day moved, until they are left out with a reason", async () => {
    await settled();
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE", lastWorkingDate: null } });
    await lock("2026-04");
    const v = await calcMonth("2026-04");
    expect(v.counts).toMatchObject({ OK: 2, REFUSED: 1 });
    expect(ofAna(v)).toMatchObject({ code: "SETTLED_IN_MONTH", reason: expect.stringContaining("up to 17 April 2026") });
    expect(v.can.send).toBe(false);
    const again = () => run(async () => runs.calculateSalaryRun(as("prep"), v.id, { seen: (await views.runView(as("prep"), v.id)).seen }));
    for (const day of ["2026-04-28", "2026-04-10"]) {
      await lock("2026-04", { ana: { lastWorkingDate: day } });
      await again();
      expect(ofAna(await run(() => views.runView(as("prep"), v.id)))?.code, day).toBe("SETTLED_IN_MONTH");
    }
    await run(async () => runs.leaveOutSalaryPeople(as("prep"), v.id, { seen: (await views.runView(as("prep"), v.id)).seen, userIds: [who.ana], note: "Two days are worked out by the professional." }));
    await again();
    expect(await run(() => views.runView(as("prep"), v.id))).toMatchObject({ counts: { OK: 2, REFUSED: 0, LEFT_OUT: 1 }, blockers: [] });
  });

  it("names whoever leaves without a settlement before a month is approved, and goes on only with a note", async () => {
    const v = await calcMonth("2026-04");
    expect(v.unusual).toContainEqual(expect.objectContaining({ userId: who.ana, flag: "NOT_SETTLED", reasons: [], note: null, exitId: await exitOf("ana") }));
    const [blocker] = v.blockers;
    expect(blocker).toContain("Settled ana Test");
    expect(blocker).toMatch(/no final settlement.*gratuity/);
    expect(await told(send(v))).toBe(blocker);
    await explain(v.id, "ana", "NOT_SETTLED");
    const noted = await run(() => views.runView(as("prep"), v.id));
    expect(noted.blockers).toEqual([]);
    await approve(await send(noted));
    // It is as it said, and later months don't ask again.
    expect(await told(begin(await exitOf("ana")))).toContain("has paid this person already");
    await run(() => items.addSalaryItem(as("prep"), "RECOVERY", { userId: who.ana, month: "2026-05", label: "Laptop", amount: "10", agreement: "Signed", ground: "AUTHORISED_IN_WRITING" }));
    await lock("2026-05", { ana: { lastWorkingDate: "2026-04-17" } });
    expect((await calcMonth("2026-05")).unusual.map((u) => u.flag)).not.toContain("NOT_SETTLED");
  });

  it("goes out of date when an exit is accepted after the month was worked out", async () => {
    await tenant.hrExit.updateMany({ where: { userId: who.ana }, data: { status: "SUBMITTED" } });
    const v = await calcMonth("2026-04");
    // An exit nobody has accepted is none yet.
    expect(v.unusual).toContainEqual(expect.objectContaining({ userId: who.ana, flag: "NOT_SETTLED", detail: expect.stringContaining("no accepted exit") }));
    await tenant.hrExit.updateMany({ where: { userId: who.ana }, data: { status: "ACCEPTED" } });
    expect(await told(send(v))).toContain("has changed");
  });
});

describe("attendance that is locked or changed after the approval", () => {
  it("is named on the month and on the settlement, both ways, with the days", async () => {
    await lock("2026-04", { ana: { lastWorkingDate: "2026-04-17", absent: ["2026-04-13"] } });
    const { id } = await settled();
    expect((await look(id)).attendance).toBeNull();
    await lock("2026-04", { ana: { lastWorkingDate: "2026-04-17", absent: ["2026-04-14", "2026-04-15"] } });
    const days = [{ day: "2026-04-13", settled: "NONE", locked: "FULL" }, { day: "2026-04-14", settled: "FULL", locked: "NONE" }, { day: "2026-04-15", settled: "FULL", locked: "NONE" }];
    const { attendance } = await look(id);
    expect(attendance).toMatchObject({ days });
    expect(attendance!.text).toContain("Paid by the settlement, and unpaid in the locked month: 14 April 2026, 15 April 2026. Not paid by the settlement, and paid in the locked month: 13 April 2026.");
    const month = await calcMonth("2026-04");
    expect(month.settled).toEqual([expect.objectContaining({ userId: who.ana, attendance: expect.objectContaining({ days }) })]);
    // It is for people to act on: nothing is put right by itself, and the month can go on.
    expect(month.blockers).toEqual([]);
    expect(await tenant.hrSalaryItem.count()).toBe(0);
    const done = await approve(await send(month));
    // An approved month goes on saying what its own attendance said.
    await lock("2026-04", { ana: { lastWorkingDate: "2026-04-17", absent: ["2026-04-13"] } });
    expect((await run(() => views.runView(as("view"), done.id))).settled[0]).toMatchObject({ attendance: { days } });
    expect((await look(id)).attendance).toBeNull();
  });

  it("is also named when the settled person is missing from the locked month, or the settlement used attendance that wasn't locked yet", async () => {
    await tenant.payrollMonthLock.deleteMany({});
    const { attendanceEnabled, leaveEnabled } = await run(() => getAttendanceSettings());
    await tenant.globalAttendanceSettings.updateMany({ data: { attendanceEnabled: true, leaveEnabled: false } });
    let id = "";
    try {
      ({ id } = await settled());
    } finally {
      await tenant.globalAttendanceSettings.updateMany({ data: { attendanceEnabled, leaveEnabled } });
    }
    expect(await look(id)).toMatchObject({ run: { attendanceVersion: null }, attendance: null });
    await lockMonth(tenant, "2026-04", [{ userId: who.ben }, { userId: who.cid }]);
    expect((await look(id)).attendance).toMatchObject({ days: [], text: expect.stringContaining("not part of") });
    expect((await calcMonth("2026-04")).settled[0]).toMatchObject({ attendance: { days: [] } });
  });
});

describe("somebody who prepares salary and what others decided about them", () => {
  const PREPARE = ["hr:salary:prepare"];
  const asBen = () => as("ben", PREPARE);
  it("can't throw away the month they are left out of, nor begin it again, and the approver sees what was decided before", async () => {
    await settled();
    const v = await calcMonth("2026-04");
    await run(async () => runs.leaveOutSalaryPeople(as("prep"), v.id, { seen: v.seen, userIds: [who.ben], note: "Under investigation." }));
    const seen = async () => (await run(() => views.runView(as("prep"), v.id))).seen;
    expect((await run(() => views.runView(asBen(), v.id))).can.discard).toBe(false);
    expect(await refusal(run(async () => runs.discardSalaryRun(asBen(), v.id, { seen: await seen() })))).toBe("HR_SALARY_OWN");
    await run(async () => runs.discardSalaryRun(as("prep"), v.id, { seen: await seen() }));
    expect(await refusal(run(() => runs.startSalaryRun(asBen(), { month: "2026-04" })))).toBe("HR_SALARY_OWN");
    const next = await calcMonth("2026-04");
    const shown = await run(() => views.runView(as("appr"), next.id));
    expect(shown.earlier).toEqual([{ id: v.id, discardedBy: "Settled prep Test", discardedAt: expect.any(String), leftOut: [{ userId: who.ben, name: "Settled ben Test", reason: "Under investigation.", by: "Settled prep Test" }] }]);
    // They don't read about themselves, and can't approve it.
    expect((await run(() => views.runView(asBen(), next.id))).earlier).toEqual([]);
    const waits = await send(next);
    expect((await run(() => views.runView(as("ben", ["hr:salary:approve"]), next.id))).approveBarred).toContain("earlier run");
    expect(await refusal(run(() => runs.approveSalaryRun(as("ben", ["hr:salary:approve"]), next.id, { seen: waits.seen, fingerprint: waits.fingerprint })))).toBe("HR_SALARY_OWN");
    expect((await approve(waits)).state).toBe("APPROVED");
  });
});

describe("a decision to leave somebody out that was changed or taken back", () => {
  it("stays in sight of the approver, bars the person from approving, and goes with their record", async () => {
    await settled();
    const v = await calcMonth("2026-04");
    const seen = async () => (await run(() => views.runView(as("prep"), v.id))).seen;
    const out = async (note: string) => run(async () => runs.leaveOutSalaryPeople(as("prep"), v.id, { seen: await seen(), userIds: [who.ben], note }));
    await out("Under investigation.");
    // The same again is no change.
    await out("Under investigation.");
    await out("Paid by the parent company.");
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep, who.setA] } });
    await run(async () => runs.noteSalaryPerson(as("setA"), v.id, who.ben, { seen: await seen(), code: "LEAVE_OUT", note: "" }));
    const now = await again(v);
    expect(now).toMatchObject({ counts: { OK: 2, LEFT_OUT: 0 }, leftOut: [] });
    const taken = (reason: string, replacedBy: string) => ({ id: expect.any(String), discardedBy: null, discardedAt: null, replacedBy, replacedAt: expect.any(String), leftOut: [{ userId: who.ben, name: "Settled ben Test", reason, by: "Settled prep Test" }] });
    const both = [taken("Under investigation.", "Settled prep Test"), taken("Paid by the parent company.", "Settled setA Test")];
    expect((await run(() => views.runView(as("appr"), v.id))).earlier).toEqual(both);
    expect(new Set((await run(() => views.runView(as("appr"), v.id))).earlier!.map((e) => e.id)).size).toBe(2);
    expect((await run(() => views.runView(as("ben", ["hr:salary:prepare"]), v.id))).earlier).toEqual([]);
    expect(await refusal(run(async () => runs.discardSalaryRun(as("ben", ["hr:salary:prepare"]), v.id, { seen: await seen() })))).toBe("HR_SALARY_OWN");
    const waits = await send(now);
    expect(await refusal(run(() => runs.approveSalaryRun(as("ben", ["hr:salary:approve"]), v.id, { seen: waits.seen, fingerprint: waits.fingerprint })))).toBe("HR_SALARY_OWN");
    // Also when the run is thrown away.
    await run(async () => runs.sendBackSalaryRun(as("appr"), v.id, { seen: waits.seen, reason: "Again." }));
    await run(async () => runs.discardSalaryRun(as("prep"), v.id, { seen: await seen() }));
    const next = await calcMonth("2026-04");
    expect(next.earlier).toEqual(both);
    const rows = (await run(() => record.salaryEraseItems(tenant, who.ben))).map((i) => i.rowId).filter((r) => r.startsWith("note:"));
    expect(rows).toHaveLength(2);
    await run(() => tenant.$transaction((tx) => record.eraseSalaryTx(tx, rows, new Date())));
    expect((await run(() => views.runView(as("appr"), next.id))).earlier).toEqual([]);
  });
});

describe("figures of the year that are still open", () => {
  it("counts corrections nobody has paid, and says when the tax rules are others than the months used", async () => {
    await settled();
    await approved("2026-04");
    const { getSalaryYearOf, listSalaryYear } = await import("../../src/services/hr-salary/year-data.js");
    const year = () => run(() => getSalaryYearOf(as("view"), who.ana, { year: "2026-04" }));
    expect(await year()).toMatchObject({ open: [], rulesChanged: false });
    await tenant.hrSalaryCorrection.create({ data: { userId: who.ana, forMonth: "2026-04", state: "PROPOSED", openKey: `2026-04:${who.ana}`, mac: "x" } });
    expect((await year()).open).toEqual(["A correction is not decided yet: April 2026."]);
    await tenant.hrSalaryCorrection.updateMany({ data: { state: "ACCEPTED" } });
    expect((await year()).open).toEqual(["A correction is accepted and not paid yet: April 2026."]);
    expect((await run(() => listSalaryYear(as("view"), { year: "2026-04" }))).counts.open).toBeGreaterThan(0);
    await tenant.hrSalaryCorrection.updateMany({ data: { state: "PAID", openKey: null } });
    expect((await year()).open).toEqual([]);
    // Put right later: the old one is withdrawn, another one is approved.
    const [rule] = await controlPrisma.payrollRule.findMany({ where: { kind: "INCOME_TAX", scope: "IN/NEW" } });
    await controlPrisma.payrollRule.update({ where: { id: rule!.id }, data: { state: "WITHDRAWN" } });
    await controlPrisma.payrollRule.create({ data: { ...rule!, id: "EXAMPLE-TAX-NEW-2", state: "APPROVED", values: rule!.values as object, writerIds: ["p-1"] } });
    expect(await year()).toMatchObject({ rulesChanged: true });
    expect((await run(() => listSalaryYear(as("view"), { year: "2026-04" }))).items.every((p) => p.rulesChanged === true)).toBe(true);
  });
});

/* ---------- Active again, with the old days still on the account ---------- */

describe("somebody whose account was opened again after their settlement", () => {
  const ofAna = (v: HrSalaryRunView) => v.unusual.filter((u) => u.userId === who.ana);
  /** "Activate" on the Users page changes only the state: the old last working day stays, and the register has them at work after it. */
  const activated = async () => {
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE" } });
    await lock("2026-04");
    const { snapshotId } = await tenant.payrollMonthLock.findUniqueOrThrow({ where: { month: "2026-04" } });
    const snap = await tenant.payrollMonthSnapshot.findUniqueOrThrow({ where: { id: snapshotId! } });
    const both = JSON.parse(snap.report) as { report: { rows: Array<{ userId: string; hr: { lastWorkingDate: string | null } }> } };
    both.report.rows.find((r) => r.userId === who.ana)!.hr.lastWorkingDate = "2026-04-17";
    const report = JSON.stringify(both);
    await tenant.payrollMonthSnapshot.update({ where: { id: snap.id }, data: { report, contentHash: snapshotHash(report, "", "") } });
  };

  it("is refused in the month while the register has a day of work after the settlement, also with the old last working day", async () => {
    await settled();
    await activated();
    const v = await calcMonth("2026-04");
    expect(v.counts).toMatchObject({ OK: 2, REFUSED: 1 });
    expect(v.refused).toContainEqual(expect.objectContaining({ userId: who.ana, code: "SETTLED_IN_MONTH", reason: expect.stringMatching(/up to 17 April 2026.*still has that last working day/) }));
    expect(v.can.send).toBe(false);
  });

  it("is named in the first month after it, with the days nobody has paid, until there is a note", async () => {
    await settled();
    await approved("2026-04");
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE" } });
    await lock("2026-05");
    const v = await calcMonth("2026-05");
    expect(ofAna(v)).toContainEqual(expect.objectContaining({ flag: "PAID_AFTER_SETTLEMENT", reasons: [], note: null, detail: "Settled up to 17 April 2026. No run or settlement has paid the days from 18 April 2026 to 30 April 2026" }));
    expect(v.blockers[0]).toContain("Settled ana Test (settled up to 17 April 2026. No run or settlement has paid the days from 18 April 2026 to 30 April 2026)");
    expect(v.blockers[0]).toContain("joining day");
    for (const u of ofAna(v).filter((x) => x.reasons.length === 0)) await explain(v.id, "ana", u.flag);
    await approve(await send(await run(() => views.runView(as("prep"), v.id))));
    // It was answered once.
    await lock("2026-06");
    expect(ofAna(await calcMonth("2026-06")).map((u) => u.flag)).not.toContain("PAID_AFTER_SETTLEMENT");
  });

  it("gets no warning about the days of the settlement once they have a new joining day after it", async () => {
    const s = await settled();
    await approved("2026-04");
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE", joinDate: at("2026-05-04"), lastWorkingDate: null } });
    try {
      // The month is opened and locked once more: before the new joining day nobody was employed.
      await lock("2026-04", { ana: { joinDate: "2026-05-04" } });
      expect((await look(s.id)).attendance).toBeNull();
      await tenant.payrollMonthLock.deleteMany({ where: { month: "2026-04" } });
      await lockMonth(tenant, "2026-04", [{ userId: who.ben }, { userId: who.cid }]);
      expect((await look(s.id)).attendance).toBeNull();
    } finally {
      await tenant.user.update({ where: { id: who.ana }, data: { joinDate: at("2020-01-01") } });
    }
  });
});

describe("somebody whose account was closed without an accepted exit", () => {
  it("is named like anybody who leaves without a settlement, and it says that no exit is there", async () => {
    await tenant.hrExit.deleteMany({ where: { userId: who.ana } });
    const v = await calcMonth("2026-04");
    expect(v.unusual).toContainEqual(expect.objectContaining({ userId: who.ana, flag: "NOT_SETTLED", reasons: [], note: null, exitId: null, detail: "There is no accepted exit with the last working day 17 April 2026" }));
    const [blocker] = v.blockers;
    expect(blocker).toMatch(/Settled ana Test.*Record the exit/);
    expect(await told(send(v))).toBe(blocker);
    await explain(v.id, "ana", "NOT_SETTLED");
    await approve(await send(await run(() => views.runView(as("prep"), v.id))));
  });
});

describe("unused leave that an earlier settlement has paid", () => {
  it("is entered again only with a reason, and the approver reads both", async () => {
    await settled();
    await approved("2026-04");
    const { run: made } = await begin(await leftAgain("2026-05-20", "2026-05-04"));
    try {
      await decide(made.id, { ...USED, leave: { halfDays: 5, note: "Balance." } });
      const v = (await calculated(made.id)).run;
      expect(v.unusual).toContainEqual(expect.objectContaining({ flag: "LEAVE_PAID_BEFORE", reasons: [], detail: "The settlement up to 17 April 2026 paid 10 days. This one pays 2.5 days" }));
      for (const u of v.unusual.filter((x) => x.reasons.length === 0 && x.flag !== "LEAVE_PAID_BEFORE")) await explain(made.id, "ana", u.flag);
      expect(await told(send(await run(() => views.runView(as("prep"), made.id))))).toContain("no reason");
      const waits = await send(await explain(made.id, "ana", "LEAVE_PAID_BEFORE"));
      expect((await look(waits.id, "appr")).run.unusual).toContainEqual(expect.objectContaining({ flag: "LEAVE_PAID_BEFORE", note: "Checked with the person." }));
      await run(async () => runs.sendBackSalaryRun(as("appr"), made.id, { seen: waits.seen, reason: "Leave." }));
      await decide(made.id, { ...USED, leave: NO_LEAVE });
      expect((await calculated(made.id)).run.unusual.map((u) => u.flag)).not.toContain("LEAVE_PAID_BEFORE");
    } finally {
      await tenant.user.update({ where: { id: who.ana }, data: { joinDate: at("2020-01-01") } });
    }
  });
});

/* ---------- A settlement paid by hand ---------- */

const again = async (v: { id: string }): Promise<HrSalaryRunView> => {
  await run(async () => runs.calculateSalaryRun(as("prep"), v.id, { seen: (await views.runView(as("prep"), v.id)).seen }));
  return run(() => views.runView(as("prep"), v.id));
};
describe("a settlement recorded as paid by hand on the page of the exit", () => {
  const byHand = async (day: string | null) => tenant.hrExit.update({ where: { id: await exitOf("ana") }, data: { fnfPaidOn: day === null ? null : at(day) } });
  const ofAna = (v: HrSalaryRunView) => v.unusual.filter((u) => u.userId === who.ana);
  it("is named with its day on the month that pays the last days as well, and goes on only with a note or without the person", async () => {
    await byHand("2026-04-20");
    const v = await calcMonth("2026-04");
    expect(ofAna(v)).toContainEqual(expect.objectContaining({ flag: "SETTLED_BY_HAND", reasons: [], note: null, detail: "Recorded as paid on 20 April 2026, for work up to 17 April 2026" }));
    expect(ofAna(v).map((u) => u.flag)).not.toContain("NOT_SETTLED");
    const [blocker] = v.blockers;
    expect(blocker).toContain("Settled ana Test (recorded as paid on 20 April 2026, for work up to 17 April 2026)");
    expect(blocker).toContain("a second time");
    expect(await told(send(v))).toBe(blocker);
    await explain(v.id, "ana", "SETTLED_BY_HAND");
    expect((await run(() => views.runView(as("prep"), v.id))).blockers).toEqual([]);
    // Another day is something new: the old note was not written for it.
    await byHand("2026-04-21");
    expect((await again(v)).blockers[0]).toContain("21 April 2026");
    await run(async () => runs.leaveOutSalaryPeople(as("prep"), v.id, { seen: (await views.runView(as("prep"), v.id)).seen, userIds: [who.ana], note: "The settlement was paid by hand." }));
    const without = await again(v);
    expect(without).toMatchObject({ counts: { OK: 2, REFUSED: 0, LEFT_OUT: 1 }, blockers: [] });
    await approve(await send(without));
    // What is still open is paid in a later month, and that pays no day again.
    await run(() => items.addSalaryItem(as("prep"), "RECOVERY", { userId: who.ana, month: "2026-05", label: "Laptop", amount: "10", agreement: "Signed", ground: "AUTHORISED_IN_WRITING" }));
    await lock("2026-05", { ana: { lastWorkingDate: "2026-04-17" } });
    expect(ofAna(await calcMonth("2026-05")).map((u) => u.flag)).not.toContain("SETTLED_BY_HAND");
  });

  it("makes a run out of date that was worked out before it was recorded, also when it was sent", async () => {
    const v = await calcMonth("2026-04");
    await explain(v.id, "ana", "NOT_SETTLED");
    const noted = await run(() => views.runView(as("prep"), v.id));
    await byHand("2026-04-20");
    expect(await told(send(noted))).toContain("has changed");
    await byHand(null);
    await again(v);
    const sent_ = await send(await explain(v.id, "ana", "NOT_SETTLED"));
    await byHand("2026-04-20");
    expect(await refusal(approve(sent_))).toBe(REFUSED);
    expect((await again(v)).blockers[0]).toContain("20 April 2026");
  });

  it("is not said of a settlement of this program, whose day of payment comes from here", async () => {
    const s = await settled();
    await pay(s.id, "WAGES", "2026-04-21");
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE", lastWorkingDate: null } });
    await lock("2026-05");
    await approved("2026-04");
    expect(ofAna(await calcMonth("2026-05")).map((u) => u.flag)).not.toContain("SETTLED_BY_HAND");
  });
});

/* ---------- Taken on again in the same tax year ---------- */

/**
 * By hand, from the text of the EXAMPLE rules. Ana has 60,00,000 a year here: 5,00,000 a month (2,50,000 + 1,25,000 + 1,25,000). The
 * gratuity free of tax was used up before, so all of it is taxed.
 *
 *   To 17 April: pay 17/30 = 2,83,333.33; leave 10 days = 1,66,667, of which 2,50,000 / 30 x 10 = 83,333.33 is free; gratuity
 *   3,75,000 x 15 / 26 x 6 = 12,98,077. Taxable 16,64,744.00. Less 75,000 and rounded: 15,89,740.
 *   Tax 20,000 + 40,000 + 15% of 3,89,740 = 1,18,461, with 4% cess 1,23,200.
 *   Back on 4 May, to 20 May: pay 17/31 = 2,74,193.55. The year: 19,38,937.55, less 75,000: 18,63,940.
 *   Tax 1,20,000 + 20% of 2,63,940 = 1,72,788, with cess 1,79,700. Still to take: 56,500.
 *   Back on 4 May and staying: May 28/31 = 4,51,612.91, ten more months of 5,00,000. The year: 71,16,356.91, less 75,000: 70,41,360.
 *   Tax 3,00,000 + 30% of 46,41,360 = 16,92,408, with 10% surcharge and cess 19,36,110. Less 1,23,200, over 11 months: 1,64,810.
 */
describe("somebody who is taken on again in the same tax year", () => {
  const RICH = { Basic: 3_000_000, "House rent": 1_500_000, Special: 1_500_000 };
  const FREE = (gratuityUsedBefore: string, leaveUsedBefore: string) => ({ taxFree: { averageSalary: "250000", gratuityUsedBefore, leaveUsedBefore, note: "Asked, and read from the settlement before." } });
  const FIRST = FREE("2000000", "0");
  const SECOND = FREE("2000000", "83333.33");
  const opening = (upTo: string, taxable: string, taxDeducted: string) => ({ opening: { upTo, taxable, professionalTax: "200", taxDeducted, stateInsuranceInPeriod: false } });
  const tax = async (id: string) => (await run(() => views.getSalaryRunPerson(as("view"), id, who.ana))).figures!.deductions.find((d) => d.code === "INCOME_TAX")?.amount ?? "0.00";
  const year = async () => run(async () => (await import("../../src/services/hr-salary/year-data.js")).getSalaryYearOf(as("view"), who.ana, { year: "2026-04" }));
  const refusedOf = (v: HrSalaryRunView) => v.refused.find((r) => r.userId === who.ana);
  const back = async (joinDate: string) => {
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE", joinDate: at(joinDate), lastWorkingDate: null } });
    await lock(joinDate.slice(0, 7), { ana: { joinDate } });
  };
  beforeEach(async () => {
    await tenant.hrPayRecord.deleteMany({ where: { userId: who.ana } });
    await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who.ana, "2026-01-01", RICH), select: { id: true } })));
  });
  afterEach(async () => {
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: at("2020-01-01") } });
  });
  const claimDays = () => entries([{ kind: "POLICY", policy: "TAX_DECLARATIONS", fromMonth: "2026-04", values: { lastChangeDay: "01-31", provenFrom: "01" } }]);
  /** Another employer of these days, accepted by HR. */
  const declare = async (from: string, to: string) => {
    const { sealLine } = await import("../../src/services/hr-salary/tax-record.js");
    await tenant.hrSalaryPreviousIncome.deleteMany({});
    await tenant.hrSalaryDeclaration.deleteMany({});
    const { id: declarationId } = await tenant.hrSalaryDeclaration.create({ data: { userId: who.ana, taxYear: "2026-04" }, select: { id: true } });
    const id = randomUUID();
    await run(async () => void (await tenant.hrSalaryPreviousIncome.create({ data: { id, declarationId, state: "ACCEPTED", decidedById: who.hal, decidedAt: new Date(), detailsEnc: sealLine("HrSalaryPreviousIncome", id, { employer: "Example Works", from, to, taxable: "100000", professionalTax: "0", taxDeducted: "0" }) }, select: { id: true } })));
  };
  const noted = async (id: string) => {
    for (const u of (await run(() => views.runView(as("prep"), id))).unusual.filter((x) => x.userId === who.ana && x.reasons.length === 0 && x.note === null)) await explain(id, "ana", u.flag);
    return run(() => views.runView(as("prep"), id));
  };
  const withoutAna = async (v: HrSalaryRunView) => {
    await run(async () => runs.leaveOutSalaryPeople(as("prep"), v.id, { seen: v.seen, userIds: [who.ana], note: "By hand." }));
    return approve(await send(await again(v)));
  };

  /*
   * Back on 22 April, after the settlement up to 17 April. By hand: nine days, 1,50,000, with 30,000 of tax. The year: 16,64,744 + 1,50,000 +
   * 11 x 5,00,000 = 73,14,744, less 75,000: 72,39,740. Tax 3,00,000 + 30% of 48,39,740 = 17,51,922, with surcharge and cess 20,04,200. Less
   * 1,53,200, over 11 months: 1,68,273.
   */
  it("in the month of the settlement: the next month asks for the pay of the first days, and the settlement stays in the year", async () => {
    await settled("ana", FIRST);
    await back("2026-04-22");
    expect((await year()).open).toEqual(["They joined again on 22 April 2026. Nothing is approved for April 2026 to March 2027 yet."]);
    const april = await calcMonth("2026-04");
    expect(refusedOf(april)).toMatchObject({ code: "SETTLED_IN_MONTH", reason: expect.stringMatching(/by hand.*next month then asks for the figures of both/) });
    await withoutAna(april);
    await lock("2026-05", { ana: { joinDate: "2026-04-22" } });
    const v = await calcMonth("2026-05");
    expect(refusedOf(v)).toMatchObject({ code: "EARLIER_BY_HAND", reason: expect.stringMatching(/22 April 2026.*up to 17 April 2026.*from 22 April 2026 to 30 April 2026.*up to and including April 2026/) });
    await entries([personEntry(who.ana, opening("2026-04", "1000000", "153200"), "2026-05")]);
    expect(refusedOf(await again(v))).toMatchObject({ code: "EARLIER_MONTHS_DIFFER" });
    await entries([personEntry(who.ana, opening("2026-04", "1814744", "153200"), "2026-05")]);
    expect(refusedOf(await again(v))).toBeUndefined();
    expect(await tax(v.id)).toBe("168273.00");
  });

  it("in the month of the settlement, entered only after that month was approved: the days nobody has paid are named", async () => {
    await settled("ana", FIRST);
    await approved("2026-04");
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE", joinDate: at("2026-04-22"), lastWorkingDate: null } });
    await lock("2026-05", { ana: { joinDate: "2026-04-22" } });
    expect(refusedOf(await calcMonth("2026-05"))).toMatchObject({ code: "EARLIER_BY_HAND", reason: expect.stringContaining("from 22 April 2026 to 30 April 2026") });
  });

  it("in the month a usual run has paid to their last day: that run is of the employment before as well", async () => {
    const april = await calcMonth("2026-04");
    await approve(await send(await noted(april.id)));
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE", joinDate: at("2026-04-22"), lastWorkingDate: null } });
    await lock("2026-05", { ana: { joinDate: "2026-04-22" } });
    expect(refusedOf(await calcMonth("2026-05"))).toMatchObject({ code: "EARLIER_BY_HAND", reason: expect.stringContaining("up to 17 April 2026") });
  });

  it("after an exit nobody has settled or paid: that is named until there is a note, and its figures are asked for once it is paid", async () => {
    const exitId = await exitOf("ana");
    await withoutAna(await calcMonth("2026-04"));
    await back("2026-05-04");
    const v = await calcMonth("2026-05");
    expect(v.unusual).toContainEqual(expect.objectContaining({ userId: who.ana, flag: "EARLIER_NOT_SETTLED", reasons: [], note: null, exitId, detail: "Neither settled here nor recorded as paid: the employment up to 17 April 2026" }));
    const blocker = v.blockers.find((b) => b.includes("not settled"));
    for (const words of ["Settled ana Test (neither settled here nor recorded as paid: the employment up to 17 April 2026)", "enter the day of payment", "set-up of this person"]) expect(blocker).toContain(words);
    expect(await told(send(v))).toBe(v.blockers[0]);
    await tenant.hrExit.update({ where: { id: exitId }, data: { fnfPaidOn: at("2026-04-20") } });
    expect(refusedOf(await again(v))?.code).toBe("EARLIER_BY_HAND");
    await entries([personEntry(who.ana, opening("2026-04", "1664744", "123200"), "2026-05")]);
    const good = await again(v);
    expect(good.unusual.map((u) => u.flag)).not.toContain("EARLIER_NOT_SETTLED");
    expect(await tax(v.id)).toBe("164810.00");
    // Figures that hold that time are an answer too, and so is a note.
    await tenant.hrExit.update({ where: { id: exitId }, data: { fnfPaidOn: null } });
    expect((await again(v)).unusual.map((u) => u.flag)).not.toContain("EARLIER_NOT_SETTLED");
    await entries([personEntry(who.ana, { opening: null }, "2026-05")]);
    await again(v);
    await approve(await send(await noted(v.id)));
    await lock("2026-06", { ana: { joinDate: "2026-05-04" } });
    expect((await calcMonth("2026-06")).unusual.map((u) => u.flag)).not.toContain("EARLIER_NOT_SETTLED");
  });

  it("with another employer between, whatever was paid here after the last day: only the same days count twice", async () => {
    await settled("ana", FIRST);
    await approved("2026-04");
    await run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { userId: who.ana, month: "2026-05", label: "Notice pay", amount: "50000", agreement: "Letter" }));
    await lock("2026-05", { ana: { lastWorkingDate: "2026-04-17" } });
    await approve(await send(await noted((await calcMonth("2026-05")).id)));
    await claimDays();
    await back("2026-06-08");
    const { id, unusual } = await calcMonth("2026-06");
    // The month before paid something of the employment before: this is their first pay all the same.
    expect(unusual.filter((u) => u.userId === who.ana).map((u) => u.flag)).toEqual(["FIRST_PAY", "NO_EARLIER_PAY"]);
    for (const [from, to, code] of [["2026-04-18", "2026-06-07", undefined], ["2026-05-01", "2026-05-31", undefined], ["2026-04-20", "2026-04-30", undefined], ["2026-04-17", "2026-05-31", "EARLIER_TWICE"], ["2026-04-01", "2026-04-10", "EARLIER_TWICE"]] as const) {
      await declare(from, to);
      expect(refusedOf(await again({ id }))?.code, `${from} to ${to}`).toBe(code);
    }
  });

  it("figures of the set-up that reach into the present employment can't be less than its approved months, also of somebody who never left", async () => {
    await tenant.hrExit.deleteMany({ where: { userId: who.ana } });
    for (const m of ["2026-04", "2026-05"]) {
      await lock(m);
      await approve(await send(await noted((await calcMonth(m)).id)));
    }
    await lock("2026-06");
    const v = await calcMonth("2026-06");
    const before = await tax(v.id);
    const taken = Number(await tax((await tenant.hrSalaryRun.findFirstOrThrow({ where: { month: "2026-05", state: "APPROVED" } })).id)) * 2;
    await entries([personEntry(who.ana, opening("2026-05", "500000", "100000"), "2026-06")]);
    expect(refusedOf(await again(v))).toMatchObject({ code: "EARLIER_MONTHS_DIFFER", reason: expect.stringContaining("up to and including May 2026") });
    await entries([personEntry(who.ana, { opening: { upTo: "2026-05", taxable: "1000000", professionalTax: "400", taxDeducted: String(taken), stateInsuranceInPeriod: false } }, "2026-06")]);
    expect(refusedOf(await again(v))).toBeUndefined();
    expect(Math.abs(Number(await tax(v.id)) - Number(before))).toBeLessThanOrEqual(1);
  });

  it("is taxed on both employments by the second settlement, and the figures of the year hold both, once", async () => {
    const first = await settled("ana", FIRST);
    expect(await tax(first.id)).toBe("123200.00");
    await approved("2026-04");
    const v = await sentFor(await leftAgain("2026-05-20", "2026-05-04"), { ...SECOND, leave: NO_LEAVE });
    expect(await tax(v.id)).toBe("56500.00");
    await approve(v);
    expect(await year()).toMatchObject({ salary: "1938937.55", taxTaken: "179700.00", professionalTax: "400.00", taxDue: "179700.00", difference: "0.00", state: "EVEN", before: null, open: [], months: [{ month: "2026-04", salary: "1664744.00" }, { month: "2026-05", salary: "274193.55" }] });
  });

  it("is taxed on both by the months after they came back, and the year isn't called finished before", async () => {
    await settled("ana", FIRST);
    await approved("2026-04");
    await back("2026-05-04");
    expect((await year()).open).toEqual(["They joined again on 4 May 2026. Nothing is approved for May 2026 to March 2027 yet."]);
    const v = await calcMonth("2026-05");
    expect(refusedOf(v)).toBeUndefined();
    expect(await tax(v.id)).toBe("164810.00");
  });

  it("counts figures from before the program once, and refuses new ones that don't fit what was approved here", async () => {
    await tenant.hrExit.deleteMany({ where: { userId: who.ana } });
    await left("ana", "2026-05-20");
    await entries([personEntry(who.ana, opening("2026-04", "500000", "100000"), "2026-05")]);
    // 5,00,000 + 3,22,580.64 for 20 of 31 days + 12,98,077 = 21,20,657.64; less 75,000: 20,45,660. Tax 2,19,870, less 1,00,000.
    const NONE = { leave: NO_LEAVE };
    const first = await settled("ana", { ...FIRST, ...NONE });
    expect(await tax(first.id)).toBe("119870.00");
    // And 2,16,666.67 for 13 of 30 days: 23,37,324.31; less 75,000: 22,62,320. Tax 2,76,200.
    const exitId = await leftAgain("2026-06-20", "2026-06-08");
    const { run: v } = await begin(exitId);
    await decide(v.id, { ...FIRST, ...NONE });
    await calculated(v.id);
    expect(await tax(v.id)).toBe("56330.00");
    // Less than what was approved here up to May: it can't be all of it.
    await entries([personEntry(who.ana, opening("2026-05", "500000", "100000"), "2026-06")]);
    expect(refusedOf((await again(v)))).toMatchObject({ code: "EARLIER_MONTHS_DIFFER", reason: expect.stringContaining("up to and including May 2026") });
    // Another start of the same year than the first settlement was worked out with.
    await entries([personEntry(who.ana, opening("2026-04", "600000", "100000"), "2026-06")]);
    expect(refusedOf((await again(v)))?.code).toBe("EARLIER_MONTHS_DIFFER");
    // Everything up to May, in the set-up instead of from here.
    await entries([personEntry(who.ana, { opening: { upTo: "2026-05", taxable: "2120657.64", professionalTax: "400", taxDeducted: "219870", stateInsuranceInPeriod: false } }, "2026-06")]);
    expect(await tax((await again(v)).id)).toBe("56330.00");
    await entries([personEntry(who.ana, opening("2026-04", "500000", "100000"), "2026-06")]);
    expect(await tax((await again(v)).id)).toBe("56330.00");
    for (const u of (await run(() => views.runView(as("prep"), v.id))).unusual.filter((x) => x.reasons.length === 0)) await explain(v.id, "ana", u.flag);
    await approve(await send(await run(() => views.runView(as("prep"), v.id))));
    expect(await year()).toMatchObject({ salary: "2337324.31", taxTaken: "276200.00", difference: "0.00", before: { salary: "500000.00", professionalTax: "200.00", taxTaken: "100000.00" } });
  });

  it("needs the figures of a settlement that was paid by hand, and takes an earlier employer beside them", async () => {
    await tenant.hrExit.updateMany({ where: { userId: who.ana }, data: { fnfPaidOn: at("2026-04-20") } });
    await back("2026-05-04");
    const v = await run(async () => (await runs.startSalaryRun(as("prep"), { month: "2026-05" })).id);
    const first = refusedOf(await again({ id: v }));
    expect(first).toMatchObject({ code: "EARLIER_BY_HAND", reason: expect.stringMatching(/17 April 2026.*20 April 2026.*up to and including April 2026/) });
    // The same figures as the settlement would have had here.
    await entries([personEntry(who.ana, opening("2026-04", "1664744", "123200"), "2026-05")]);
    expect(refusedOf(await again({ id: v }))).toBeUndefined();
    expect(await tax(v)).toBe("164810.00");
    await claimDays();
    const declared = async (from: string, to: string) => {
      await declare(from, to);
      return again({ id: v });
    };
    expect(refusedOf(await declared("2026-04-20", "2026-05-02"))).toBeUndefined();
    expect(refusedOf(await declared("2026-04-01", "2026-04-17"))).toMatchObject({ code: "EARLIER_TWICE", reason: expect.stringContaining("take that line out") });
  });

  it("refuses to use a tax-free amount a second time, and shows what was used", async () => {
    await settled("ana", FREE("1500000", "0"));
    const { run: made } = await begin(await leftAgain("2026-05-20", "2026-05-04"));
    // 5,00,000 of the gratuity was still free.
    expect((await look(made.id)).earlier).toEqual([expect.objectContaining({ lastDay: "2026-04-17", taxFreeUsed: { gratuity: "2000000.00", leave: "83333.33" } })]);
    for (const [over, what] of [[FREE("1500000", "83333.33"), "gratuity"], [FREE("2000000", "0"), "unused leave"]] as const) {
      await decide(made.id, over);
      const why = refusedOf((await calculated(made.id)).run);
      expect(why, what).toMatchObject({ code: "TAX_FREE_USED", reason: expect.stringContaining(what) });
      expect(why!.reason).not.toMatch(/\d{4,}\.\d\d/);
    }
    await decide(made.id, SECOND);
    expect((await calculated(made.id)).run.counts.OK).toBe(1);
  });

  it("says what to do about an exit nobody settled before they came back", async () => {
    const exitId = await exitOf("ana");
    const { run: made } = await begin(exitId);
    await decide(made.id);
    await back("2026-05-04");
    const why = (await calculated(made.id)).run.stopped;
    for (const words of ["They joined again on 4 May 2026", "by hand", "page of the exit"]) expect(why).toContain(words);
    await run(async () => runs.discardSalaryRun(as("prep"), made.id, { seen: (await views.runView(as("prep"), made.id)).seen }));
    expect(await told(begin(exitId))).toBe(why);
  });
});

/* ---------- Twelve settlements, worked out apart ---------- */

/**
 * The expected amounts come from a calculation written apart from the program, from the text of the EXAMPLE rules only, with exact fractions.
 * `sums`: gross, deductions, net, wages paid out, gratuity, income tax, own provident fund.
 */
interface Sum { join: string; last: string; pay: [basic: number, rent: number, special: number]; sums: [string, string, string, string, string, string, string]; absent?: string[]; over?: Partial<HrSalarySettlementDecisions>; loan?: object; march?: true }
const LAKH_12: Sum["pay"] = [600_000, 300_000, 300_000];
const SUMS: Record<string, Sum> = {
  "five years to the day": { join: "2021-04-18", last: "2026-04-17", pay: LAKH_12, sums: ["306345.67", "2000.00", "304346.00", "88000.00", "216346.00", "0.00", "1800.00"] },
  "a day less than five years": { join: "2021-04-19", last: "2026-04-17", pay: LAKH_12, sums: ["89999.67", "2000.00", "88000.00", "88000.00", "0.00", "0.00", "1800.00"] },
  "five years and six months to the day": { join: "2020-10-18", last: "2026-04-17", pay: LAKH_12, sums: ["306345.67", "2000.00", "304346.00", "88000.00", "216346.00", "0.00", "1800.00"] },
  "a day more than five years and six months": { join: "2020-10-17", last: "2026-04-17", pay: LAKH_12, sums: ["349614.67", "2000.00", "347615.00", "88000.00", "259615.00", "0.00", "1800.00"] },
  "gratuity at its highest": { join: "2004-01-01", last: "2026-04-30", pay: [7_200_000, 1_200_000, 1_200_000], over: { leave: NO_LEAVE }, sums: ["2800000.00", "2000.00", "2798000.00", "798000.00", "2000000.00", "0.00", "1800.00"] },
  "notice taken and a loan with interest": { join: "2020-01-01", last: "2026-04-22", pay: [480_000, 240_000, 120_000], over: { notice: { kind: "TAKE", days: 5, ground: "AUTHORISED_IN_WRITING", note: "Left early." } }, loan: { month: "2026-04", label: "Advance", amount: "9000", agreement: "Signed", instalment: "500", yearlyInterestPercent: "12" }, sums: ["247743.33", "22756.67", "224987.00", "51910.00", "173077.00", "0.00", "1800.00"] },
  "unpaid days, notice paid and half a day of leave": { join: "2020-01-01", last: "2026-04-20", absent: ["2026-04-06", "2026-04-07"], pay: [270_000, 135_001, 61_003], over: { notice: { kind: "PAY", days: 7, ground: null, note: "Asked." }, leave: { halfDays: 25, note: "Balance." }, taxFree: { averageSalary: "22500", gratuityUsedBefore: "0", leaveUsedBefore: "0", note: "Asked." } }, sums: ["144024.39", "1800.00", "142224.00", "46742.00", "95482.00", "0.00", "1800.00"] },
  "gratuity and leave that are taxed": { join: "2010-06-01", last: "2026-04-28", pay: [3_000_000, 1_500_000, 1_500_000], over: { leave: { halfDays: 241, note: "Balance." }, taxFree: { averageSalary: "250000", gratuityUsedBefore: "1500000", leaveUsedBefore: "2000000", note: "Asked." } }, sums: ["4474999.67", "626000.00", "3849000.00", "1849000.00", "2000000.00", "624000.00", "1800.00"] },
  "a fixed term of less than five years": { join: "2023-09-10", last: "2026-04-12", pay: [360_000, 240_000, 120_000], over: { service: { ...DECISIONS.service, reason: "FIXED_TERM_ENDED", fixedTerm: true } }, sums: ["113231.00", "1800.00", "111431.00", "42200.00", "69231.00", "0.00", "1800.00"] },
  "death, by completed months": { join: "2022-12-05", last: "2026-04-09", pay: [480_000, 480_000, 240_000], over: { service: { ...DECISIONS.service, reason: "DEATH" } }, sums: ["178718.00", "2000.00", "176718.00", "61333.00", "115385.00", "0.00", "1800.00"] },
  "gratuity held back": { join: "2015-02-14", last: "2026-04-15", pay: [900_000, 450_000, 450_000], over: { gratuityHeldBack: { kind: "ALL", amount: null, note: "Order." } }, sums: ["125000.00", "2000.00", "123000.00", "123000.00", "0.00", "0.00", "1800.00"] },
  "March, with the tax of the year": { join: "2020-01-01", last: "2027-03-10", pay: [1_200_000, 600_000, 600_000], march: true, sums: ["736952.12", "123480.00", "613472.00", "7703.00", "605769.00", "120280.00", "3000.00"] }
};
describe("twelve settlements that were worked out apart from the program", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: at("2020-01-01") } });
  });
  it.each(Object.entries(SUMS))("%s", async (_name, c) => {
    if (c.march) vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-05-20T06:00:00.000Z") });
    await tenant.hrExit.deleteMany({ where: { userId: who.ana } });
    await tenant.hrPayRecord.deleteMany({ where: { userId: who.ana } });
    await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who.ana, "2026-01-01", { Basic: c.pay[0], "House rent": c.pay[1], Special: c.pay[2] }), select: { id: true } })));
    await left("ana", c.last);
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: at(c.join) } });
    await lock(c.last.slice(0, 7), { ana: { joinDate: c.join, lastWorkingDate: c.last, absent: c.absent ?? [] } });
    if (c.march) await entries([personEntry(who.ana, { opening: { upTo: "2027-02", taxable: "2200000", professionalTax: "2200", taxDeducted: "150000", stateInsuranceInPeriod: false } }, "2027-03")]);
    if (c.loan) await run(() => items.addSalaryItem(as("prep"), "LOAN", { userId: who.ana, ...c.loan }));
    const v = await prepared("ana", c.over);
    const { figures } = await run(() => views.getSalaryRunPerson(as("view"), v.run.id, who.ana));
    const taken = (code: string) => figures!.deductions.find((d) => d.code === code)?.amount ?? "0.00";
    const { gross, deductions, netPay } = v.run.totals!;
    expect([gross, deductions, netPay, v.payments[0]!.amount, v.payments[1]!.amount, taken("INCOME_TAX"), taken("PF_EMPLOYEE")]).toEqual(c.sums);
  });
});
