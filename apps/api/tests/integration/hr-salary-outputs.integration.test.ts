/**
 * What comes out of an approved month, against REAL MySQL/MariaDB: payslips, files and the journal. Invented people, EXAMPLE rules and made-up
 * formats, not legal advice. By hand, for one month:
 *
 *   ANA   12,00,000 a year: 1,00,000.00. Own provident fund 1,800.00, professional tax 200.00: net 98,000.00.
 *   BEN    2,40,000 a year:   20,000.00. Wages 15,000 (the ceiling of the example): 1,800.00 and no professional tax under 25,000: net 18,200.00.
 *   Together: gross 1,20,000.00, own provident fund 3,600.00, professional tax 200.00, net 1,16,200.00.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import express from "express";
import request from "supertest";
import type { HrSalaryRunView } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, runSql } from "../../src/utils/prisma-adapter.js";
import { clearRules, COMPANY_ENTRIES, lockMonth, payRecord, personEntry, SALARY_TABLES, seedRules, type SeedRow } from "../helpers/hr-salary-world.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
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
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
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
const { hrPayrollProfiles, hrSalaryFileKinds, hrSalaryJournalGroups, permissions } = await import("@timesheet/shared");
const { renderPayrollCsv } = await import("../../src/services/hr-payroll/payroll-render.js");
const { hrSalaryRouter } = await import("../../src/controllers/hr-salary.controller.js");
const { HR_CIPHER_COLUMNS, rekeyHrData } = await import("../../src/services/hr-rekey.service.js");
const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");
const { ENGINE_VERSION } = await import("../../src/services/salary-tax/engine/index.js");
const { sealHrText } = await import("../../src/services/hr-support/seal.js");
const { changedAccounts } = await import("../../src/services/hr-salary/bank-check.js");
const { openCorrection } = await import("../../src/services/hr-salary/corrections-shared.js");
const { pack } = await import("../../src/services/hr-salary/core.js");
const access = await import("../../src/services/hr-salary/access.js");
const setup = await import("../../src/services/hr-salary/setup.js");
const runs = await import("../../src/services/hr-salary/runs.js");
const views = await import("../../src/services/hr-salary/run-views.js");
const fixes = await import("../../src/services/hr-salary/corrections.js");
const slips = await import("../../src/services/hr-salary/payslips.js");
const files = await import("../../src/services/hr-salary/files.js");
const { getSalaryFundCharge } = await import("../../src/services/hr-salary/fund-charge.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
const who = { root: "", root2: "", hal: "", man: "", setA: "", setB: "", prep: "", appr: "", view: "", file: "", ana: "", ben: "", ext: "" };
type Who = keyof typeof who;
const ROLES: Partial<Record<Who, string>> = { root: "SUPER_ADMIN", root2: "SUPER_ADMIN", hal: "HR_ADMIN", man: "MANAGER" };
const as = (key: Who, permissions: string[] = []) => ({ id: who[key], role: ROLES[key] ?? "EMPLOYEE", permissions, ip: "127.0.0.1" });
const NUMBERS = [permissions.HR_SENSITIVE_VIEW];
const run = async <T>(fn: () => Promise<T>) => {
  try {
    return await runInTenant(tenant, fn, ORG, "hr-salary-outputs");
  } finally {
    while (later.list.length > 0) await runInTenant(tenant, () => Promise.all(later.list.splice(0)), ORG, "hr-salary-outputs");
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
const STAFF: Who[] = ["ana", "ben"];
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
const PROFESSIONAL = { professionalName: "Test Professional", professionalQualification: "None, a test", professionalOn: "2026-04-01" };
const column = (field: string | null, style: string | null = null, text = "") => ({ header: "", field, text, style, mayBeEmpty: false });
/** A made-up layout, as the platform's two people would have approved it. */
const format = async (scope: string, file: string, columns: object[], over: object = {}) => {
  const id = randomUUID();
  await controlPrisma.payrollRule.create({ data: { id, kind: "FILE_FORMAT", scope, fromDay: "2026-04-01", toDay: null, values: { name: `Made up ${scope}`, file, extension: "txt", separator: "#", headerRow: false, byteOrderMark: false, lineEnd: "LF", columns } as object, sourceTitle: "A made-up description", sourceReference: "Test", sourceIssuedOn: "2026-04-01", sourceAddress: "https://example.test/x", standing: "NOT_CONFIRMED", note: "", state: "APPROVED", enteredById: "p-1", enteredByLabel: "one", writerIds: ["p-1"], approvedById: "p-2", approvedByLabel: "two", approvedAt: new Date("2026-04-01"), ...PROFESSIONAL, ...over } });
  return id;
};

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
    // Ana's name would be a formula in a spreadsheet.
    const name = key === "ana" ? "=Ana,Example" : `Output ${key} Test`;
    who[key] = (await tenant.user.create({ data: { name, email: `hr-out-${key}-${RUN}@integration.test`, employeeCode: `O-${key}-${RUN}`.slice(0, 20), passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get(ROLES[key] ?? "EMPLOYEE")!, accountType: key === "ext" ? "EXTERNAL" : "EMPLOYEE", joinDate: new Date("2020-01-01"), dateOfBirth: new Date("1990-01-01") }, select: { id: true } })).id;
    await tenant.employeeProfile.create({ data: { userId: who[key], ...profileOf(who[key], i % 10) }, select: { userId: true } });
  }
});
beforeEach(async () => {
  await clear();
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr." } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { status: "ACTIVE", lastWorkingDate: null, deletedAt: null } });
  await seedRules();
  Object.assign(off, { on: true, bank: true });
  const lists = { version: 0, prepareIds: [who.prep], approveIds: [who.appr], setupIds: [who.setA, who.setB], viewIds: [who.view], proofIds: [], fileIds: [who.file], keepYears: null, peopleSeeOwn: false };
  await run(() => access.saveSalaryAccess(as("root"), lists));
  for (const [key, yearly] of [["ana", [600_000, 300_000, 300_000]], ["ben", [120_000, 60_000, 60_000]]] as const) await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who[key], "2026-01-01", { Basic: yearly[0], "House rent": yearly[1], Special: yearly[2] }), select: { id: true } })));
  await entries([...COMPANY_ENTRIES, ...STAFF.map((k) => personEntry(who[k]))]);
  await lock("2026-04");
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
});

describe("a payslip", () => {
  it("is there once the month is approved, for the person alone, with a message that names no amount", async () => {
    await seeOwn();
    const v = await sentRun("2026-04");
    sent.list.length = 0;
    expect((await run(() => slips.listMyPayslips(as("ana")))).items).toEqual([]);
    expect(await refusal(run(() => slips.openMyPayslip(as("ana"), "2026-04")))).toBe("HR_SALARY_NOT_FOUND");
    expect(await refusal(run(() => slips.openPayslipOf(as("view"), v.id, who.ana)))).toBe("HR_SALARY_STATE");
    await approve(v);
    const ready = sent.list.filter((n) => n.title.includes("payslip"));
    expect(ready.map((n) => n.userId).sort()).toEqual([who.ana, who.ben].sort());
    expect(ready[0]).toMatchObject({ title: "Your payslip for April 2026 is ready", body: "Open My salary to download it.", link: "/app/my-salary" });
    const { items } = await run(() => slips.listMyPayslips(as("ana")));
    // An approval that has ended since is said on it, and nothing else changes.
    await controlPrisma.payrollPlatform.updateMany({ data: { approvedEngineVersion: 1 } });
    expect((await run(() => slips.listMyPayslips(as("ana")))).items[0]).toMatchObject({ approvalEnded: expect.any(String), number: items[0]!.number });
    await controlPrisma.payrollPlatform.updateMany({ data: { approvedEngineVersion: ENGINE_VERSION } });
    expect(items).toMatchObject([{ month: "2026-04", paidOn: null, correctedIn: [], notChecked: null, approvalEnded: null, number: expect.stringMatching(/^2026-04-[0-9A-F]{10}$/) }]);
    const file = await run(() => slips.openMyPayslip(as("ana"), "2026-04"));
    expect([file.mime, file.name, file.bytes.subarray(0, 5).toString()]).toEqual(["application/pdf", `payslip-${items[0]!.number}.pdf`, "%PDF-"]);
    for (const key of ["man", "hal", "root", "prep"] as const) expect(await refusal(run(() => slips.openMyPayslip(as(key), "2026-04")))).toBe("HR_SALARY_NOT_FOUND");
    for (const month of ["2026-05", "2026-4", "x"]) expect(await refusal(run(() => slips.openMyPayslip(as("ana"), month)))).toBe("HR_SALARY_NOT_FOUND");
    expect(await audits("own_payslip_downloaded")).toMatchObject([{ actorId: who.ana }]);
  });

  it("nobody is told, and nobody opens their own, while people can't see their own results", async () => {
    const v = await approved("2026-04");
    expect(sent.list.filter((n) => n.title.includes("payslip"))).toEqual([]);
    expect(await refusal(run(() => slips.openMyPayslip(as("ana"), "2026-04")))).toBe("HR_SALARY_NOT_FOUND");
    // Somebody who left can't sign in: whoever may see results gets it for them, and that is on record.
    await tenant.user.update({ where: { id: who.ana }, data: { status: "INACTIVE", lastWorkingDate: new Date("2026-04-30") } });
    expect((await run(() => slips.openPayslipOf(as("view"), v.id, who.ana))).mime).toBe("application/pdf");
    expect(await audits("payslip_downloaded")).toMatchObject([{ actorId: who.view, metadata: expect.objectContaining({ subjectUserId: who.ana, month: "2026-04" }) }]);
    for (const key of ["root", "hal", "man", "setA", "file", "ben"] as const) expect(await refusal(run(() => slips.openPayslipOf(as(key, ["hr:manage", "hr:pay"]), v.id, who.ana))), key).toBe("HR_SALARY_NOT_FOUND");
    // One's own stays under "My salary", also with the right.
    await tenant.hrSalarySettings.updateMany({ data: { viewIds: [who.view, who.ben] } });
    expect(await refusal(run(() => slips.openPayslipOf(as("ben"), v.id, who.ben)))).toBe("HR_SALARY_NOT_FOUND");
    expect(await refusal(run(() => slips.openPayslipOf(as("view"), v.id, who.man)))).toBe("HR_SALARY_NOT_FOUND");
  });

  it("stays as approved when the month is corrected, and says where the difference is", async () => {
    await seeOwn();
    const april = await approved("2026-04");
    const before = await run(() => slips.listMyPayslips(as("ben")));
    // Ten of thirty days: 20,000 becomes 13,333.33.
    await lock("2026-04", { ben: { absent: Array.from({ length: 10 }, (_, i) => `2026-04-${String(i + 1).padStart(2, "0")}`) } });
    await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
    const [c] = (await run(() => fixes.listSalaryCorrections(as("view")))).items;
    await run(() => fixes.decideSalaryCorrection(as("prep"), c!.id, { version: c!.version, decision: "ACCEPT", note: "Seen" }));
    await lock("2026-05");
    const may = await approved("2026-05");
    const after = await run(() => slips.listMyPayslips(as("ben")));
    expect(after.items.map((i) => [i.month, i.correctedIn])).toEqual([["2026-05", []], ["2026-04", ["2026-05"]]]);
    expect(after.items[1]!.number).toBe(before.items[0]!.number);
    // The file of April is still the file of April; May's holds the correction and comes to the run's own sums.
    expect(linesOf(await make(april.id, "BANK")).at(-1)).toBe("Total,,,,,,116200.00");
    const pay = (await run(() => views.getSalaryRunPerson(as("view"), may.id, who.ben))).figures!;
    expect(linesOf(await make(may.id, "BANK")).find((l) => l.includes("Output ben"))).toContain(`,${pay.netPay}`);
  });

  it("there is none of a month in which somebody was not employed any more and nothing was paid", async () => {
    await seeOwn();
    const items = await import("../../src/services/hr-salary/items.js");
    await run(() => items.addSalaryItem(as("prep"), "LOAN", { userId: who.ben, month: "2026-04", label: "Advance", amount: "50000", agreement: "Signed on 1 March", instalment: "500", yearlyInterestPercent: "0" }));
    await lock("2026-04", { ben: { lastWorkingDate: "2026-04-30" } });
    await tenant.user.update({ where: { id: who.ben }, data: { status: "INACTIVE", lastWorkingDate: new Date("2026-04-30") } });
    const finish = async (month: string) => {
      const { id } = await run(() => runs.startSalaryRun(as("prep"), { month }));
      await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
      for (const u of (await run(() => views.runView(as("prep"), id))).unusual) await run(async () => runs.noteSalaryPerson(as("prep"), id, u.userId, { seen: (await views.runView(as("prep"), id)).seen, code: u.flag, note: "Checked." }));
      const v = await run(() => views.runView(as("prep"), id));
      return approve(await run(() => runs.sendSalaryRun(as("prep"), id, { seen: v.seen, fingerprint: v.fingerprint })));
    };
    const april = await finish("2026-04");
    await lockMonth(tenant, "2026-05", [{ userId: who.ana }]);
    sent.list.length = 0;
    const may = await finish("2026-05");
    // What is left of the loan is still owed, so there is a result, and nothing in it was paid.
    expect(await run(() => views.getSalaryRunPerson(as("view"), may.id, who.ben))).toMatchObject({ payslip: false, figures: { gross: "0.00", netPay: "0.00" } });
    expect(await run(() => views.getSalaryRunPerson(as("view"), april.id, who.ben))).toMatchObject({ payslip: true });
    expect(await refusal(run(() => slips.openPayslipOf(as("view"), may.id, who.ben)))).toBe("HR_SALARY_NOT_FOUND");
    expect((await run(() => slips.listMyPayslips(as("ben")))).items.map((i) => i.month)).toEqual(["2026-04"]);
    expect(await refusal(run(() => slips.openMyPayslip(as("ben"), "2026-05")))).toBe("HR_SALARY_NOT_FOUND");
    expect(sent.list.filter((n) => n.title.includes("payslip")).map((n) => n.userId)).toEqual([who.ana]);
  });

  it("there is none of a trial, and nobody can make a file of one", async () => {
    await clear();
    await seedRules({ trial: true });
    // A trial can't be approved at all: there is no payslip of one.
    const lists = { version: 0, prepareIds: [who.prep], approveIds: [who.appr], setupIds: [who.setA, who.setB], viewIds: [who.view], proofIds: [], fileIds: [who.file], keepYears: null, peopleSeeOwn: true };
    await run(() => access.saveSalaryAccess(as("root"), lists));
    await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who.ana, "2026-01-01", { Basic: 600_000, "House rent": 300_000, Special: 300_000 }), select: { id: true } })));
    await entries([...COMPANY_ENTRIES, personEntry(who.ana)]);
    await lockMonth(tenant, "2026-04", [{ userId: who.ana }]);
    const { id } = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-04" }));
    await run(() => runs.calculateSalaryRun(as("prep"), id, { seen: 1 })).catch(() => undefined);
    expect(await refusal(run(() => slips.openPayslipOf(as("view"), id, who.ana)))).toBe("HR_SALARY_STATE");
    expect(await refusal(make(id, "BANK"))).toBe("HR_SALARY_STATE");
    expect((await run(() => slips.listMyPayslips(as("ana")))).items).toEqual([]);
  });

  it("is refused when anything of the result is not what was approved", async () => {
    await seeOwn();
    const v = await approved("2026-04");
    const row = await tenant.hrSalaryResult.findFirstOrThrow({ where: { userId: who.ana } });
    await tenant.hrSalaryResult.update({ where: { id: row.id }, data: { mac: "0".repeat(64) } });
    expect(await told(run(() => slips.openMyPayslip(as("ana"), "2026-04")))).toContain("is not what was approved");
    for (const kind of ["PF", "BANK", "JOURNAL"]) expect(await told(make(v.id, kind)), kind).toContain("is not what was approved");
    expect(await tenant.hrSalaryFile.count()).toBe(0);
  });
});

describe("files", () => {
  it("without an approved format there is only the list for checking, which says so; every sum is the run's", async () => {
    const v = await approved("2026-04");
    const page = await run(() => files.getSalaryFiles(as("file"), v.id));
    expect(page.offers.map((o) => [o.kind, o.total, o.formats, o.noFormat === null])).toEqual([["PF", expect.any(String), [], false], ["ESI", "0.00", [], false], ["PROFESSIONAL_TAX", "200.00", [], false], ["INCOME_TAX", "0.00", [], false], ["BANK", "116200.00", [], false], ["JOURNAL", "116200.00", [], false]]);
    const bank = await make(v.id, "BANK");
    expect(bank.name).toBe("FOR-CHECKING-not-official-bank-2026-04.csv");
    const [first, , ana, ben, total] = linesOf(bank);
    expect(first).toContain("This is not an official format: don't upload it.");
    // The formula in the name is text, and the account is masked.
    expect(ana).toBe(`O-ana-${RUN},"'=Ana,Example",,****2220,,,98000.00`.replace("****2220", ana!.match(/\*{4}\d{4}/)![0]));
    expect(ben).toContain(",18200.00");
    expect(total).toBe("Total,,,,,,116200.00");
    expect(bank.bytes.toString()).not.toMatch(/0001112220|TEST0000001|Holder/);
    const pf = linesOf(await make(v.id, "PF"));
    expect(pf.at(-1)!.split(",")[11]).toBe("3600.00");
    expect(pf[3]!.split(",").slice(7, 12)).toEqual(["15000.00", "15000.00", "15000.00", "15000.00", "1800.00"]);
    expect(linesOf(await make(v.id, "PROFESSIONAL_TAX")).filter((l) => l.includes("IN-KA"))).toEqual([expect.stringContaining(",200.00")]);
    expect(await refusal(make(v.id, "ESI"))).toBe("HR_SALARY_STATE");
    // Kind, run, fingerprint, hash, who and when; no content and no amount.
    const [row] = await tenant.hrSalaryFile.findMany({ where: { kind: "BANK" }, omit: { reasonEnc: false } });
    expect(row).toMatchObject({ runId: v.id, month: "2026-04", formatId: null, numbers: false, reasonEnc: null, rowCount: 2, fingerprint: v.fingerprint, sha256: createHash("sha256").update(bank.bytes).digest("hex"), madeById: who.file });
    expect(JSON.stringify(await audits("file_made"))).not.toMatch(/98000|116200|Ana/);
    // The same month gives the same bytes; two at once are two lines and no more.
    const twice = await Promise.all([make(v.id, "BANK"), make(v.id, "BANK")]);
    expect(twice.map((t) => t.bytes.equals(bank.bytes))).toEqual([true, true]);
    expect(await tenant.hrSalaryFile.count({ where: { kind: "BANK" } })).toBe(3);
  });

  it("names who has no bank account before the list is made, and marks them in it", async () => {
    let v: HrSalaryRunView;
    const bank = async () => (await run(() => files.getSalaryFiles(as("file"), v.id))).offers.find((o) => o.kind === "BANK")!;
    const was = await tenant.employeeProfile.findUniqueOrThrow({ where: { userId: who.ben }, select: { bankAccountEnc: true, bankAccountLast4: true, bankAccountIdx: true } });
    await tenant.employeeProfile.update({ where: { userId: who.ben }, data: { bankAccountEnc: null, bankAccountLast4: null, bankAccountIdx: null }, select: { userId: true } });
    try {
      v = await approved("2026-04");
      expect((await bank()).noAccount).toEqual({ people: [{ userId: who.ben, name: "Output ben Test" }], total: "18200.00" });
      const list = linesOf(await make(v.id, "BANK"));
      expect(list[0]).toContain(`No bank account is recorded for 1 person: Output ben Test O-ben-${RUN}`.slice(0, 70));
      expect(list[0]).toContain("This list can't pay them 18200.00 in all.");
      expect(list.find((l) => l.startsWith("O-ben"))).toContain("NO ACCOUNT RECORDED");
    } finally {
      await tenant.employeeProfile.update({ where: { userId: who.ben }, data: was, select: { userId: true } });
    }
    expect((await bank()).noAccount).toBeNull();
  });

  it("whole numbers need the right, the workspace's setting and a reason, and other super admins hear of it", async () => {
    const v = await approved("2026-04");
    sent.list.length = 0;
    const ask = { numbers: true, reason: "Payment of April" };
    expect(await refusal(make(v.id, "BANK", ask))).toBe("HR_SALARY_NUMBERS");
    off.bank = false;
    expect(await refusal(make(v.id, "BANK", ask, "file", NUMBERS))).toBe("HR_SALARY_NUMBERS");
    off.bank = true;
    expect(await told(make(v.id, "BANK", { numbers: true, reason: "  " }, "file", NUMBERS))).toContain("Say why the whole numbers are needed.");
    expect(await tenant.hrSalaryFile.count()).toBe(0);
    const text = (await make(v.id, "BANK", ask, "file", NUMBERS)).bytes.toString();
    expect(text).toMatch(/,Holder \d,0001112220\d,TEST0000001,Example Bank,98000\.00/);
    expect(await audits("file_numbers")).toMatchObject([{ actorId: who.file }]);
    expect(sent.list.map((n) => n.userId)).toEqual(expect.arrayContaining([who.root, who.root2]));
    expect(sent.list.filter((n) => !n.title.includes("whole bank or identity numbers") || ([who.file, who.ana, who.ben, who.prep] as string[]).includes(n.userId))).toEqual([]);
    expect(JSON.stringify(sent.list)).not.toMatch(/98000|0001112220/);
    const made = (await run(() => files.getSalaryFiles(as("file", NUMBERS), v.id))).made;
    expect(made).toMatchObject([{ kind: "BANK", numbers: true, reason: "Payment of April", rows: 2 }]);
    // The reason is sealed at rest.
    const [raw] = await tenant.$queryRaw<Array<{ reasonEnc: string }>>`SELECT reasonEnc FROM HrSalaryFile`;
    expect(raw!.reasonEnc).not.toContain("Payment");
    // One number that can't be read refuses the file.
    const { bankAccountEnc } = await tenant.employeeProfile.findUniqueOrThrow({ where: { userId: who.ben }, select: { bankAccountEnc: true } });
    await tenant.employeeProfile.update({ where: { userId: who.ben }, data: { bankAccountEnc: "sealed-for-the-test" }, select: { userId: true } });
    expect(await refusal(make(v.id, "BANK", ask, "file", NUMBERS))).toBe("HR_SALARY_NUMBERS_UNREADABLE");
    // The other files don't need it.
    expect(await refusal(make(v.id, "PF", ask, "file", NUMBERS))).toBe("allowed");
    await tenant.employeeProfile.update({ where: { userId: who.ben }, data: { bankAccountEnc }, select: { userId: true } });
  });

  it("an approved format is used as it stands; a draft beside it, another day or an ended approval takes it away", async () => {
    const v = await approved("2026-04");
    const id = await format("IN/BANK-TEST", "BANK", [column(null, null, "N"), column("BANK_ACCOUNT"), column("NET_PAY", "0.00")]);
    const [offer] = (await run(() => files.getSalaryFiles(as("file"), v.id))).offers.filter((o) => o.kind === "BANK");
    expect(offer).toMatchObject({ noFormat: null, formats: [{ id, name: "Made up IN/BANK-TEST", state: null, source: { title: "A made-up description" } }] });
    expect(await refusal(make(v.id, "BANK", { format: id }))).toBe("HR_SALARY_NUMBERS");
    const whole = { format: id, numbers: true, reason: "Upload" };
    const file = await make(v.id, "BANK", whole, "file", NUMBERS);
    expect(file.name).toBe("bank-2026-04.txt");
    expect(file.bytes.toString()).toMatch(/^N#0001112220\d#98000\.00\nN#0001112220\d#18200\.00\n$/);
    // Of another file, or made up.
    expect(await refusal(make(v.id, "PF", whole, "file", NUMBERS))).toBe("HR_SALARY_STATE");
    expect(await refusal(make(v.id, "BANK", { ...whole, format: "nothing" }, "file", NUMBERS))).toBe("HR_SALARY_STATE");
    const draft = await format("IN/BANK-TEST", "BANK", [column("NET_PAY", "0")], { state: "DRAFT", approvedById: null, approvedAt: null, professionalName: null });
    expect((await run(() => files.getSalaryFiles(as("file"), v.id))).offers.find((o) => o.kind === "BANK")).toMatchObject({ formats: [], noFormat: expect.stringContaining("waits for approval") });
    expect(await refusal(make(v.id, "BANK", whole, "file", NUMBERS))).toBe("HR_SALARY_STATE");
    await controlPrisma.payrollRule.delete({ where: { id: draft } });
    for (const over of [{ toDay: "2026-04-02" }, { toDay: null, fromDay: "2099-01-01" }, { fromDay: "2026-04-01", state: "WITHDRAWN" }]) {
      await controlPrisma.payrollRule.update({ where: { id }, data: over });
      expect(await refusal(make(v.id, "BANK", whole, "file", NUMBERS)), JSON.stringify(over)).toBe("HR_SALARY_STATE");
    }
    // A format never stops a run.
    await format("IN/PF", "PF", [column("PF_OWN", "0")], { state: "DRAFT", approvedById: null, approvedAt: null });
    await lock("2026-05");
    expect((await approved("2026-05")).state).toBe("APPROVED");
  });

  /** What a profile change writes. */
  const account = (key: Who, number: string, ifsc = "TEST0000001") => tenant.employeeProfile.update({ where: { userId: who[key] }, data: { bankAccountEnc: encryptHrField(number, profileAad(ORG, who[key], "bankAccount"), getHrKeyRing()), bankAccountLast4: number.slice(-4), bankAccountIdx: hrBlindIndex(BANK_INDEX_PURPOSE, number, ORG, getHrKeyRing()), bankIfsc: ifsc }, select: { userId: true } });
  const refused = async (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message: string; details?: { seen: string; people: Array<{ userId: string; name: string }> } }) => e);

  it("an account the approver did not see is paid only after somebody else has confirmed it with a reason", async () => {
    const v = await approved("2026-04");

    try {
      await account("ben", "99988877766");
      const first = (await refused(make(v.id, "BANK")))!;
      expect(first).toMatchObject({ code: "HR_SALARY_ACCOUNTS_CHANGED", details: { people: [{ userId: who.ben, name: "Output ben Test" }] } });
      expect(JSON.stringify([first.message, first.details])).not.toMatch(/7766/);
      expect(await refusal(make(v.id, "BANK", { numbers: true, reason: "Pay" }, "file", NUMBERS))).toBe("HR_SALARY_ACCOUNTS_CHANGED");
      expect(await tenant.hrSalaryFile.count()).toBe(0);
      // No other file pays anybody.
      expect(await refusal(make(v.id, "PF"))).toBe("allowed");
      const confirm = { seen: first.details!.seen, reason: "Asked Ben on the phone" };
      expect(await told(make(v.id, "BANK", { accounts: { ...confirm, reason: " " } }))).toContain("Say how these accounts were checked.");
      // Changed once more after the names were shown: also only the branch.
      await account("ben", "99988877766", "TEST0000002");
      expect(await refusal(make(v.id, "BANK", { accounts: confirm }))).toBe("HR_SALARY_CHANGED");
      const again = { ...confirm, seen: (await refused(make(v.id, "BANK")))!.details!.seen };
      expect(await refusal(make(v.id, "BANK", { accounts: again }))).toBe("allowed");
      const lines = await audits("file_account_confirmed");
      expect(lines).toMatchObject([{ actorId: who.file, metadata: expect.objectContaining({ subjectUserId: who.ben, month: "2026-04" }) }]);
      expect(JSON.stringify(lines)).not.toMatch(/7766|TEST000|phone/);
      expect((await run(() => files.getSalaryFiles(as("file"), v.id))).made[0]).toMatchObject({ kind: "BANK", accountsReason: "Asked Ben on the phone", reason: "" });
      // The right doesn't help the person themself.
      await tenant.hrSalarySettings.updateMany({ data: { fileIds: [who.file, who.ben] } });
      expect(await refusal(make(v.id, "BANK", { accounts: again }, "ben"))).toBe("HR_SALARY_OWN");
      // The next month is approved with the new account, so nobody is asked.
      await lock("2026-05");
      const { id } = await run(() => runs.startSalaryRun(as("prep"), { month: "2026-05" }));
      await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: (await views.runView(as("prep"), id)).seen }));
      let may = await run(async () => runs.noteSalaryPerson(as("prep"), id, who.ben, { seen: (await views.runView(as("prep"), id)).seen, code: "NEW_BANK", note: "Asked Ben" }));
      may = await approve(await run(() => runs.sendSalaryRun(as("prep"), id, { seen: may.seen, fingerprint: may.fingerprint })));
      expect(may.unusual.filter((u) => u.flag === "NEW_BANK").map((u) => u.userId)).toEqual([who.ben]);
      expect(await refusal(make(may.id, "BANK"))).toBe("allowed");
      // Only another branch.
      await account("ben", "99988877766", "TEST0000003");
      expect(await refusal(make(may.id, "BANK"))).toBe("HR_SALARY_ACCOUNTS_CHANGED");
    } finally {
      await tenant.employeeProfile.update({ where: { userId: who.ben }, data: profileOf(who.ben, Object.keys(who).indexOf("ben") % 10), select: { userId: true } });
    }
  });

  it("another key alone is no other account, but a result without the IFSC, or with a key that is gone, has to be confirmed", async () => {
    const both = parseHrKeyRing(`${process.env.HR_DATA_KEYS},v9:${randomBytes(32).toString("hex")}`)!;
    const seal = (number: string) => ({ bankAccountEnc: encryptHrField(number, profileAad(ORG, who.ana, "bankAccount"), both), bankIfsc: "TEST0000001" });
    const ask = (paidTo: object, number = "000 111-222", netPay = 1n) => refusal(run(async () => changedAccounts(as("file") as never, "salt", [{ userId: who.ana, result: { netPay }, paidTo } as never], new Map([[who.ana, seal(number)]]), () => "Ana", null, both)));
    const bank = hrBlindIndex(BANK_INDEX_PURPOSE, "000111222", ORG, getHrKeyRing());
    expect(await ask({ bank, ifsc: "TEST0000001" })).toBe("allowed");
    expect(await ask({ bank })).toBe("HR_SALARY_ACCOUNTS_CHANGED");
    expect(await ask({ bank: bank.replace(/^v\d+/, "v7"), ifsc: "TEST0000001" })).toBe("HR_SALARY_ACCOUNTS_CHANGED");
    expect(await ask({ bank: null, ifsc: "TEST0000001" })).toBe("HR_SALARY_ACCOUNTS_CHANGED");
    // Nobody pays them anything.
    expect(await ask({ bank }, "5", 0n)).toBe("allowed");
  });

  it("a bank list of a month that is paid says so and is made only when that is confirmed, also when the payment is recorded meanwhile", async () => {
    const v = await approved("2026-04");
    expect(await run(() => files.getSalaryFiles(as("file"), v.id))).toMatchObject({ state: "APPROVED", paidOn: null, paidWarning: null });
    const pay = () => run(() => runs.markSalaryRunPaid(as("appr"), v.id, { seen: v.seen, paidOn: "2026-05-05", reference: "Test" }));
    // The payment holds the run while the file is being written: the file waits, sees it and is refused.
    const blocker = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? "") }) as unknown as PrismaClient;
    try {
      let waiting: Promise<string> | undefined;
      await blocker.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE HrSalaryRun SET state = 'PAID', paidOn = '2026-05-05' WHERE id = ${v.id}`;
        waiting = refusal(make(v.id, "BANK"));
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }, { timeout: 20_000 });
      expect(await waiting).toBe("HR_SALARY_PAID_ALREADY");
    } finally {
      await blocker.$disconnect();
    }
    await tenant.hrSalaryRun.update({ where: { id: v.id }, data: { state: "APPROVED", paidOn: null }, select: { id: true } });
    await pay();
    expect(await run(() => files.getSalaryFiles(as("file"), v.id))).toMatchObject({ state: "PAID", paidOn: "2026-05-05", paidWarning: expect.stringContaining("recorded as paid on 5 May 2026") });
    expect(await refusal(make(v.id, "BANK"))).toBe("HR_SALARY_PAID_ALREADY");
    expect(await tenant.hrSalaryFile.count()).toBe(0);
    expect(await refusal(make(v.id, "PF"))).toBe("allowed");
    expect(await refusal(make(v.id, "BANK", { afterPayment: true }))).toBe("allowed");
    expect((await run(() => files.getSalaryFiles(as("file"), v.id))).made.find((m) => m.kind === "BANK")).toMatchObject({ afterPayment: true });
    expect((await audits("file_made")).map((a) => (a.metadata as { afterPayment: boolean }).afterPayment)).toEqual([true, true]);
  });

  it("the format of a state holds the people of that state only", async () => {
    const v = await approved("2026-04");
    const mine = await format("IN-KA", "PROFESSIONAL_TAX", [column("STATE"), column("PROFESSIONAL_TAX", "0")]);
    const other = await format("IN-TN", "PROFESSIONAL_TAX", [column("STATE"), column("PROFESSIONAL_TAX", "0")]);
    const file = await make(v.id, "PROFESSIONAL_TAX", { format: mine });
    expect([file.name, file.bytes.toString().split("\n").includes("IN-KA#200")]).toEqual(["professional-tax-2026-04-IN-KA.txt", true]);
    expect(await told(make(v.id, "PROFESSIONAL_TAX", { format: other }))).toBe("There is nothing to put into this file.");
  });

  it("corrected professional tax goes to the state it was worked out for; across two states there is no file", async () => {
    await approved("2026-04");
    const fix = async (key: Who) => {
      await run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }));
      const c = (await run(() => fixes.listSalaryCorrections(as("view")))).items.find((x) => x.state === "PROPOSED" && x.person!.id === who[key])!;
      await run(() => fixes.decideSalaryCorrection(as("prep"), c.id, { version: c.version, decision: "ACCEPT", note: "Seen" }));
      return c;
    };
    // Paid in Karnataka without the tax. It was Telangana all along: 150 above 15,000.
    await entries([personEntry(who.ben, { state: "IN-TG" })]);
    expect((await fix("ben")).lines).toMatchObject([{ code: "PROFESSIONAL_TAX", amount: "150.00" }]);
    await lock("2026-05");
    const may = await approved("2026-05");
    for (const f of [null, await format("IN-KA", "PROFESSIONAL_TAX", [column("STATE"), column("PROFESSIONAL_TAX", "0")])]) expect(await told(make(may.id, "PROFESSIONAL_TAX", { format: f }))).toContain("their state changed from Karnataka to Telangana");
    expect(await told(make(may.id, "BANK"))).toBe("allowed");
    // A late rise to 24,000: 200 instead of 150, both times in Telangana. The approved month itself still says Karnataka.
    await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who.ben, "2026-04-01", { Basic: 144_000, "House rent": 72_000, Special: 72_000 }), select: { id: true } })));
    expect((await fix("ben")).lines).toMatchObject([{ code: "PROFESSIONAL_TAX", amount: "50.00" }]);
    await lock("2026-06");
    const june = await approved("2026-06");
    expect(linesOf(await make(june.id, "PROFESSIONAL_TAX")).filter((l) => l.includes("2026-04"))).toEqual([expect.stringMatching(/IN-TG,2026-04,,50\.00$/)]);
    // From before the state was kept.
    const [row] = await tenant.hrSalaryCorrection.findMany({ where: { inRunId: june.id }, omit: { detailsEnc: false } });
    await run(async () => {
      const older = { ...openCorrection(row!)! };
      delete older.states;
      await tenant.hrSalaryCorrection.update({ where: { id: row!.id }, data: { detailsEnc: sealHrText("HrSalaryCorrection", row!.id, "details", pack(older)) }, select: { id: true } });
    });
    expect(await told(make(june.id, "PROFESSIONAL_TAX"))).toContain("isn't recorded for which state");
  });

  it("a correction and a new lock while a file is made change nothing in it", async () => {
    const v = await approved("2026-04");
    const before = await make(v.id, "PF");
    await lock("2026-04", { ben: { absent: ["2026-04-01"] } });
    const [during] = await Promise.all([make(v.id, "PF"), run(() => fixes.checkSalaryMonth(as("prep"), { month: "2026-04" }))]);
    expect(during.bytes.equals(before.bytes)).toBe(true);
    expect((await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: v.id } })).fingerprint).toBe(v.fingerprint);
  });

  it("is refused when a mark or the confirmed fingerprint is another one, though every sum is right", async () => {
    const v = await approved("2026-04");
    expect((await run(() => files.listSalaryFileMonths(as("file")))).items).toEqual([{ runId: v.id, month: "2026-04", state: "APPROVED", paidOn: null, person: null }]);
    const mine = { calcId: (await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: v.id } })).calcId!, userId: who.ben };
    const { mac } = await tenant.hrSalaryResult.findFirstOrThrow({ where: mine });
    await tenant.hrSalaryResult.updateMany({ where: mine, data: { mac: "0".repeat(mac.length) } });
    expect(await told(make(v.id, "BANK"))).toContain("not what was approved");
    await tenant.hrSalaryResult.updateMany({ where: mine, data: { mac } });
    expect(await told(make(v.id, "BANK"))).toBe("allowed");
    await tenant.hrSalaryRun.update({ where: { id: v.id }, data: { fingerprint: "0".repeat(v.fingerprint!.length) }, select: { id: true } });
    expect(await told(make(v.id, "BANK"))).toContain("not what was approved");
    expect(await tenant.hrSalaryFile.count()).toBe(1);
  });

  it("no file can be made once the amounts of somebody were destroyed", async () => {
    const v = await approved("2026-04");
    await tenant.hrSalaryResult.updateMany({ where: { userId: who.ben }, data: { inputEnc: null, resultEnc: null, sumsEnc: null, erasedAt: new Date() } });
    expect(await told(make(v.id, "BANK"))).toContain("were destroyed");
  });
});

describe("the provider's files of the payroll page", () => {
  it("are the same bytes before and after a run is approved, corrected and made into payslips and files", async () => {
    await entries([accounts()]);
    // Locked twice, so that there is a list of corrections too.
    await lock("2026-04", { ben: { absent: ["2026-04-14"] } });
    const provider = () => run(async () => {
      const out: string[] = [];
      for (const profile of hrPayrollProfiles) for (const corrections of [false, true]) out.push((await renderPayrollCsv({ month: "2026-04", profile, withBank: !corrections, corrections, version: null, actor: as("hal", NUMBERS) as never })).body);
      return out;
    });
    const before = await provider();
    expect([before.length > 2, before.every((f) => f.length > 50)]).toEqual([true, true]);
    const v = await approved("2026-04");
    // Nobody of this month is under State Insurance.
    for (const kind of hrSalaryFileKinds.filter((k) => k !== "ESI")) await make(v.id, kind);
    await run(() => slips.openPayslipOf(as("view"), v.id, who.ben));
    expect(await provider()).toEqual(before);
  });
});

describe("the least charge of the provident fund", () => {
  const charge = (month: string, key: Who = "file") => run(() => getSalaryFundCharge(as(key), { month }));
  it("is shown for the whole company beside the approved month, and is in no result and no file", async () => {
    await entries([accounts()]);
    await sentRun("2026-04");
    expect(await told(charge("2026-04"))).toContain("is not approved yet");
    const v = await tenant.hrSalaryRun.findFirstOrThrow({ select: { id: true } });
    const approvedRun = await approve(await run(() => views.getSalaryRun(as("appr"), v.id)));
    // 0.5% of 15,000 is 75 for each of two; the example's least is 500.
    expect(await charge("2026-04")).toMatchObject({ month: "2026-04", members: 2, charges: "150.00", shortfall: "350.00", rule: { title: expect.any(String) }, text: expect.stringContaining("nobody's result") });
    expect(approvedRun.totals!.byCode.find((l) => l.code === "PF_ADMIN")!.amount).toBe("150.00");
    for (const kind of ["PF", "JOURNAL"]) expect((await make(v.id, kind)).bytes.toString(), kind).not.toContain("350.00");
    for (const key of ["prep", "appr", "view"] as const) expect((await charge("2026-04", key)).shortfall, key).toBe("350.00");
    for (const key of ["root", "hal", "setA", "ana"] as const) expect(await refusal(charge("2026-04", key)), key).toBe("HR_SALARY_NOT_FOUND");
  });
  it("works nothing out without a member or without an approved rule", async () => {
    await approved("2026-04");
    await controlPrisma.payrollRule.updateMany({ where: { kind: "PROVIDENT_FUND" }, data: { state: "WITHDRAWN" } });
    expect(await refusal(charge("2026-04"))).toBe("HR_SALARY_STATE");
  });
});

describe("the journal", () => {
  it("needs accounts that two people approved, and debits equal credits", async () => {
    const v = await approved("2026-04");
    expect(await told(make(v.id, "JOURNAL"))).toContain("are not approved in the set-up");
    await entries([accounts()]);
    // Accounts make no month out of date.
    expect(await run(() => views.getSalaryRun(as("prep"), v.id))).toMatchObject({ state: "APPROVED" });
    const file = linesOf(await make(v.id, "JOURNAL"));
    const cells = file.slice(2, -1).map((l) => l.split(","));
    const of = (text: string) => cells.filter((c) => c.join().includes(text)).map((c) => c.slice(-2));
    // 1,20,000 of pay; 3,600 own and the employer's share to the fund; 200 of professional tax; 1,16,200 to the people.
    expect(of("Agreed pay")).toEqual([["120000.00", "0.00"]]);
    expect(of("Net pay to pay")).toEqual([["0.00", "116200.00"]]);
    expect(of("Professional tax to pay")).toEqual([["0.00", "200.00"]]);
    const paise = (t: string) => BigInt(t.replace(".", ""));
    const [employer] = of("employer's share");
    expect(paise(of("Provident fund to pay")[0]![1]!)).toBe(360_000n + paise(employer![0]!));
    const [debit, credit] = file.at(-1)!.split(",").slice(-2);
    expect(debit).toBe(credit);
    expect(cells.reduce((t, c) => t + paise(c.at(-2)!), 0n)).toBe(paise(debit!));
    await run(() => setup.proposeSalaryEntries(as("setA"), { entries: [accounts({ PAY: "1" })] }));
    expect(await told(make(v.id, "JOURNAL"))).toContain("wait for approval");
  });
  it("names an account that is missing", async () => {
    const v = await approved("2026-04");
    await entries([accounts({ PROFESSIONAL_TAX_PAYABLE: "" })]);
    expect(await told(make(v.id, "JOURNAL"))).toBe("The set-up has no account for: Professional tax to pay.");
  });
});

it("the reasons move to a new key", async () => {
  const v = await approved("2026-04");
  await make(v.id, "BANK", { numbers: true, reason: "Payment" }, "file", NUMBERS);
  const NEW = `v9:${randomBytes(32).toString("hex")}`;
  const columns = HR_CIPHER_COLUMNS.filter((c) => c.table === "HrSalaryFile");
  const rekey = async (raw: string) => (await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 2, columns, ring: parseHrKeyRing(raw)! }))).columns;
  await rekey(`${process.env.HR_DATA_KEYS},${NEW}`);
  expect((await rekey(NEW)).map((x) => [x.column, x.byVersion, x.unknown])).toEqual([["reasonEnc", { v9: 1 }, 0]]);
});

describe("over HTTP", () => {
  const app = () => {
    const a = express();
    a.use(express.json());
    a.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "hr-salary-outputs", client: tenant }, next));
    a.use("/api/hr/salary", requireAuth, hrSalaryRouter);
    a.use(errorHandler);
    return a;
  };
  const token = async (key: Who) => signAccessToken(who[key], (await tenant.session.create({ data: { userId: who[key], refreshHash: randomUUID(), expiresAt: new Date(Date.now() + 60_000) }, select: { id: true } })).id, ORG);
  const call = (method: "get" | "post" | "head", url: string, t: string | null, body?: object) => {
    const r = request(app())[method](`/api/hr/salary${url}`);
    return (t === null ? r : r.set("Authorization", `Bearer ${t}`)).send(body);
  };
  const MAKE = { format: null, numbers: false, reason: "" };

  it("each door opens for its own people, External accounts have no payslip, and all is shut while the module is off", async () => {
    await seeOwn();
    await tenant.hrSalarySettings.updateMany({ data: { viewIds: [who.view, who.ext], fileIds: [who.file, who.ext] } });
    const v = await approved("2026-04");
    const staff: Array<["get" | "post", string, Who, object?]> = [["get", `/runs/${v.id}/people/${who.ana}/payslip`, "view"], ["get", "/files", "file"], ["get", `/runs/${v.id}/files`, "file"], ["post", `/runs/${v.id}/files/BANK`, "file", MAKE]];
    for (const [method, url, allowed, body] of staff) {
      expect((await call(method, url, null, body)).status, url).toBe(401);
      for (const key of ["root", "hal", "man", "setA", "prep", "appr", "ana", ...(["view", "file"] as const).filter((k) => k !== allowed)] as Who[]) {
        const { status, body: answer } = await call(method, url, await token(key), body);
        expect([status, answer.code], `${key} ${url}`).toEqual([404, "HR_SALARY_NOT_FOUND"]);
      }
      const ok = await call(method, url, await token(allowed), body);
      expect([ok.status, ok.headers["cache-control"]], url).toEqual([200, expect.stringContaining("no-store")]);
      // An outside payroll office may be named for the work itself.
      expect((await call(method, url, await token("ext"), body)).status, `ext ${url}`).toBe(200);
    }
    const t = await token("ana");
    const slip = await call("get", "/me/payslips/2026-04", t);
    expect([slip.status, slip.headers["content-type"], slip.headers["x-content-type-options"], slip.headers["content-disposition"]]).toEqual([200, "application/pdf", "nosniff", expect.stringContaining("payslip-2026-04-")]);
    expect((await call("get", "/me/payslips", t)).body.items).toHaveLength(1);
    expect((await call("get", `/me/payslips/2026-04?userId=${who.ben}`, t)).status).toBe(422);
    const x = await token("ext");
    for (const url of ["/me/payslips", "/me/payslips/2026-04"]) expect((await call("get", url, x)).body.code, url).toBe("NOT_AN_EMPLOYEE");
    const before = await tenant.auditLog.count({ where: { action: { contains: "payslip" } } });
    for (const [url, key] of [["/me/payslips/2026-04", "ana"], ["/me/payslips", "ana"], [`/runs/${v.id}/people/${who.ana}/payslip`, "view"]] as const) expect((await call("head", url, await token(key))).status, url).toBe(405);
    expect(await tenant.auditLog.count({ where: { action: { contains: "payslip" } } })).toBe(before);
    // Only what the form asks for.
    expect((await call("post", `/runs/${v.id}/files/BANK`, await token("file"), { ...MAKE, x: 1 })).status).toBe(422);
    expect((await call("post", `/runs/${v.id}/files/OTHER`, await token("file"), MAKE)).status).toBe(404);
    off.on = false;
    for (const [method, url, key, body] of [...staff, ["get", "/me/payslips", "ana"], ["get", "/me/payslips/2026-04", "ana"]] as typeof staff) expect((await call(method, url, await token(key), body)).status, url).toBe(403);
  });
});

it("the migration adds what its first version didn't have, and can run again", async () => {
  const sql = readFileSync(new URL("../../prisma/migrations/20270315100000_hr_salary_outputs/migration.sql", import.meta.url), "utf8");
  const statements = sql.replaceAll(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
  const added = ["HrSalaryBonusYear.decidedById", "HrSalaryBonusYear.discardedAt", "HrSalaryBonusYear.discardedById", "HrSalaryBonusYear.replacedEnc", "HrSalaryFile.afterPayment", "HrSalaryFile.part"];
  // Some servers store table names in lower case, so the names are compared without it.
  const there = async () => {
    const rows = await tenant.$queryRawUnsafe<Array<{ name: string }>>("SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()");
    const names = new Set(rows.map((c) => c.name.toLowerCase()));
    return added.filter((name) => names.has(name.toLowerCase()));
  };
  expect(await there()).toEqual(added);
  await runSql(process.env.DATABASE_URL ?? "", (await there()).map((c) => `ALTER TABLE \`${c.replace(".", "` DROP COLUMN `")}\``));
  expect(await there()).toEqual([]);
  for (let i = 0; i < 2; i += 1) {
    await runSql(process.env.DATABASE_URL ?? "", statements);
    expect(await there()).toEqual(added);
  }
});

it("the migration can run again over what is there and changes nothing", async () => {
  const v = await approved("2026-04");
  await make(v.id, "BANK");
  const sql = readFileSync(new URL("../../prisma/migrations/20270315100000_hr_salary_outputs/migration.sql", import.meta.url), "utf8");
  const statements = sql.replaceAll(/^--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < 2; i += 1) await runSql(process.env.DATABASE_URL ?? "", statements);
  expect(await tenant.hrSalaryFile.count()).toBe(1);
  expect(await tenant.permission.count({ where: { key: "hr:salary:files" } })).toBe(1);
  // Given to nobody, not even the super admin.
  expect(await tenant.rolePermission.count({ where: { permission: { key: "hr:salary:files" } } })).toBe(0);
});
