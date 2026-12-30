/**
 * The statutory bonus of a year against REAL MySQL/MariaDB. Invented people, EXAMPLE rules, not legal advice. Worked by hand for the year
 * April 2026 to March 2027 with 25/3 percent, wages up to 21,000, worked out on 7,000 or the minimum wage of 12,000:
 *
 *   Ben, 2,40,000 a year: Basic 10,000 and Special 5,000 count, so 15,000 a month; 12 x 12,000 = 1,44,000            12,000.00
 *   Cid, the same, with 3 days of April without pay: 12,000 x 27 / 30 = 10,800, so 1,42,800                         11,900.00
 *   Dan, the same, left on 15 May 2026 with a final settlement: 12,000 + 12,000 x 7,258.06 / 15,000 = 17,806.45      1,484.00
 *   Eve, the same, began on 1 March 2027: 22 days of work, fewer than 30                                                 0.00
 *   Ana, 12,00,000 a year: above the limit in every month                                                                0.00
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { HrSalaryBonusDecisions, HrSalaryBonusView, HrSalaryRunView } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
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
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [], isPlanningCapabilityAllowed: async () => true }));
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));

const { controlPrisma } = await import("../../src/config/control-prisma.js");
const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { encryptHrField, getHrKeyRing, hrBlindIndex } = await import("../../src/utils/hr-crypto.js");
const { BANK_INDEX_PURPOSE, profileAad } = await import("../../src/services/hr-profile/profile-fields.js");
const access = await import("../../src/services/hr-salary/access.js");
const setup = await import("../../src/services/hr-salary/setup.js");
const runs = await import("../../src/services/hr-salary/runs.js");
const views = await import("../../src/services/hr-salary/run-views.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
const who = { root: "", root2: "", hal: "", man: "", setA: "", setB: "", prep: "", appr: "", view: "", file: "", appr2: "", ana: "", ben: "", cid: "", dan: "", eve: "" };
type Who = keyof typeof who;
const ROLES: Partial<Record<Who, string>> = { root: "SUPER_ADMIN", root2: "SUPER_ADMIN", hal: "HR_ADMIN", man: "MANAGER" };
const as = (key: Who, permissions: string[] = []) => ({ id: who[key], role: ROLES[key] ?? "EMPLOYEE", permissions, ip: "127.0.0.1" });
const run = async <T>(fn: () => Promise<T>) => {
  try {
    return await runInTenant(tenant, fn, ORG, "hr-salary-bonus");
  } finally {
    while (later.list.length > 0) await runInTenant(tenant, () => Promise.all(later.list.splice(0)), ORG, "hr-salary-bonus");
  }
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code ?? String(e));
const told = async (p: Promise<unknown>) => p.then(() => "allowed", (e: Error) => e.message);

const entries = async (list: unknown[]) => {
  await run(() => setup.proposeSalaryEntries(as("setA"), { entries: list }));
  const ids = (await tenant.hrSalaryEntry.findMany({ where: { state: "WAITING" }, select: { id: true } })).map((r) => r.id);
  await run(() => setup.decideSalaryEntries(as("setB"), { ids, decision: "APPROVE", note: "" }));
};

const bonus = await import("../../src/services/hr-salary/bonus.js");
const items = await import("../../src/services/hr-salary/items.js");
const record = await import("../../src/services/hr-salary/subject-record.js");
const settlements = await import("../../src/services/hr-salary/settlements.js");
const STAFF: Who[] = ["ana", "ben", "cid", "dan", "eve", "appr2"];
const YEAR = Array.from({ length: 12 }, (_, i) => `${i < 9 ? 2026 : 2027}-${String(((i + 3) % 12) + 1).padStart(2, "0")}`);
const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
const over: Partial<Record<Who, Partial<SeedRow>>> = { dan: { lastWorkingDate: "2026-05-15" }, eve: { joinDate: "2027-03-01" } };
const lock = (month: string) => lockMonth(tenant, month, STAFF.filter((k) => (k !== "dan" || month <= "2026-05") && (k !== "eve" || month >= "2027-03")).map((k) => ({ userId: who[k], ...over[k], ...(k === "cid" && month === "2026-04" ? { absent: ["2026-04-06", "2026-04-07", "2026-04-08"] } : {}) })));
const seenOf = async (id: string) => (await run(() => views.runView(as("prep"), id))).seen;
/** With a reason for whatever is unusual. */
const paidRun = async (month: string): Promise<HrSalaryRunView> => {
  const { id } = await run(() => runs.startSalaryRun(as("prep"), { month }));
  await run(async () => runs.calculateSalaryRun(as("prep"), id, { seen: await seenOf(id) }));
  return finish(id);
};
const finish = async (id: string): Promise<HrSalaryRunView> => {
  for (const u of (await run(() => views.runView(as("prep"), id))).unusual.filter((x) => x.reasons.length === 0)) await run(async () => runs.noteSalaryPerson(as("prep"), id, u.userId, { seen: await seenOf(id), code: u.flag, note: "Checked." }));
  const v = await run(() => views.runView(as("prep"), id));
  const s = await run(() => runs.sendSalaryRun(as("prep"), id, { seen: v.seen, fingerprint: v.fingerprint }));
  return run(() => runs.approveSalaryRun(as("appr"), id, { seen: s.seen, fingerprint: s.fingerprint }));
};
const DECISIONS: HrSalaryBonusDecisions = {
  percent: null,
  percentNote: "The board decided on the least percent.",
  minimumWages: [{ state: "IN-KA", amount: "12000" }],
  minimumWagesNote: "Notification of the state, invented.",
  paidDuringYear: { takeOff: true, note: "Agreed with the staff." },
  people: [],
  payMonth: "2027-04"
};
const look = (id: string, key: Who = "prep") => run(() => bonus.getSalaryBonus(as(key), id));
const begin = async () => run(() => bonus.startSalaryBonus(as("prep"), { firstMonth: "2026-04" }));
const decide = async (id: string, change: Partial<HrSalaryBonusDecisions> = {}, key: Who = "prep") => run(async () => bonus.decideSalaryBonus(as(key), id, { seen: (await bonus.getSalaryBonus(as(key), id)).seen, decisions: { ...DECISIONS, ...change } }));
const worked = async (id: string) => run(async () => bonus.calculateSalaryBonus(as("prep"), id, { seen: (await bonus.getSalaryBonus(as("prep"), id)).seen }));
const ready = async (change: Partial<HrSalaryBonusDecisions> = {}): Promise<HrSalaryBonusView> => {
  const { id } = await begin();
  await decide(id, change);
  return worked(id);
};
const send = (v: HrSalaryBonusView) => run(() => bonus.sendSalaryBonus(as("prep"), v.id, { seen: v.seen }));
const approve = (v: HrSalaryBonusView, key: Who = "appr") => run(() => bonus.approveSalaryBonus(as(key), v.id, { seen: v.seen }));
const lines = async (id: string, key: Who = "prep") => Object.fromEntries((await run(() => bonus.listSalaryBonusPeople(as(key), id, {}))).items.map((l) => [(Object.keys(who) as Who[]).find((k) => who[k] === l.userId)!, l]));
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
const clean = async () => {
  const ids = Object.values(who);
  await clear();
  await clearRules();
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { action: { startsWith: "hr.salary_" } }] } });
  await tenant.hrExit.deleteMany({ where: { userId: { in: ids } } });
  await tenant.employeeProfile.deleteMany({ where: { userId: { in: ids } } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
};
beforeAll(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.CONTROL_DATABASE_URL]) expect(new URL(url ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  await clear();
  for (const [i, key] of (Object.keys(who) as Who[]).entries()) {
    const joinDate = key === "eve" ? "2027-03-01" : "2020-01-01";
    who[key] = (await tenant.user.create({ data: { name: `Bonus ${key} Test`, email: `hr-bonus-${key}-${RUN}@integration.test`, employeeCode: `B-${key}-${RUN}`.slice(0, 20), passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get(ROLES[key] ?? "EMPLOYEE")!, accountType: "EMPLOYEE", joinDate: new Date(joinDate), dateOfBirth: new Date("1990-01-01") }, select: { id: true } })).id;
    await tenant.employeeProfile.create({ data: { userId: who[key], ...profileOf(who[key], i % 10) }, select: { userId: true } });
  }
  await seedRules();
  const lists = { version: 0, prepareIds: [who.prep], approveIds: [who.appr, who.appr2], setupIds: [who.setA, who.setB], viewIds: [who.view], proofIds: [], fileIds: [who.file], keepYears: null, peopleSeeOwn: false };
  await run(() => access.saveSalaryAccess(as("root"), lists));
  for (const key of STAFF) await run(async () => void (await tenant.hrPayRecord.create({ data: payRecord(who[key], key === "eve" ? "2027-03-01" : "2026-01-01", key === "ana" ? { Basic: 600_000, "House rent": 300_000, Special: 300_000 } : { Basic: 120_000, "House rent": 60_000, Special: 60_000 }), select: { id: true } })));
  const company = COMPANY_ENTRIES.filter((e) => !("policy" in e && e.policy === "PAY_DAY"));
  await entries([...company, { kind: "POLICY", policy: "PAY_DAY", fromMonth: "2026-04", values: { day: 28, states: [], paidIn: "SAME_MONTH" } }, { kind: "PART", label: "Statutory bonus", fromMonth: "2027-04", values: { wageClass: "BONUS_BY_LAW", taxable: true, professionalTax: false } }, ...STAFF.map((k) => personEntry(who[k]))]);
  await tenant.user.update({ where: { id: who.dan }, data: { status: "INACTIVE", lastWorkingDate: at("2026-05-15") } });
  for (const month of [...YEAR, "2027-04"]) await lock(month);
  await paidRun("2026-04");
  const exit = await tenant.hrExit.create({ data: { userId: who.dan, type: "RESIGNATION", status: "COMPLETED", submittedOn: at("2026-05-01"), submittedById: who.dan, proposedLastDay: at("2026-05-15"), policyLastDay: at("2026-05-15"), lastWorkingDate: at("2026-05-15") }, select: { id: true } });
  const leaving = await run(() => settlements.startSalarySettlement(as("prep"), { exitId: exit.id }));
  await run(() => settlements.decideSalarySettlement(as("prep"), leaving.run.id, { seen: leaving.run.seen, decisions: { service: { reason: "RESIGNATION", fixedTerm: false, noBreaks: true, pieceRatedOrSeasonal: false, note: "Checked." }, gratuityHeldBack: { kind: "NONE", amount: null, note: "" }, notice: { kind: "NONE", days: 0, ground: null, note: "Served." }, leave: { halfDays: 0, note: "None left." }, taxFree: { averageSalary: "10000", gratuityUsedBefore: "0", leaveUsedBefore: "0", note: "Asked." } } }));
  await run(async () => runs.calculateSalaryRun(as("prep"), leaving.run.id, { seen: await seenOf(leaving.run.id) }));
  await finish(leaving.run.id);
  for (const month of YEAR.slice(1)) await paidRun(month);
}, 240_000);
beforeEach(async () => {
  await tenant.hrSalaryBonusLine.deleteMany({});
  await tenant.hrSalaryBonusYear.deleteMany({});
  await tenant.hrSalaryItem.deleteMany({});
  await tenant.hrSalaryCorrection.deleteMany({});
  await seedRules();
  sent.list.length = 0;
});
afterAll(async () => {
  await clean();
  await putBack();
  await tenant.$disconnect();
});

const inMonth = (month: string) => STAFF.filter((k) => (k !== "dan" || month <= "2026-05") && (k !== "eve" || month >= "2027-03"));
const seed = (k: Who, counts: SeedRow["counts"]): SeedRow => ({ userId: who[k], ...over[k], counts });
/** `recorded` and `withoutRecord`: what attendance said when it was decided. */
const day = (key: Who, workedDays: number, recorded: number, withoutRecord: number, more: { workedOnDayOff?: number } = {}) => ({ userId: who[key], leftOut: false, minimumWage: null, days: { worked: workedDays, recorded, withoutRecord, ...more }, note: "Project sheets." });
const NEVER = { present: 0, absent: 0, untracked: 22 };
const forEverybody = (mark: string) => ({ countUntracked: true as const, mark, note: "Attendance was not used. The team leads confirm that everybody worked." });
/** Other attendance for one test, and then as it was. */
const withDays = async (countsOf: (key: Who, month: string) => SeedRow["counts"] | null, absentIsUnpaid: boolean, test: () => Promise<void>) => {
  const lockAll = async () => { for (const m of YEAR) await lockMonth(tenant, m, inMonth(m).flatMap((k) => { const counts = countsOf(k, m); return counts === null ? [] : [seed(k, counts)]; }), { absentIsUnpaid }); };
  await lockAll();
  try {
    await test();
  } finally {
    for (const m of YEAR) await lock(m);
  }
};

describe("the bonus of a year", () => {
  it("is worked out from twelve approved months, approved by a second person, and paid by the next salary run", async () => {
    const v = await ready();
    expect(v).toMatchObject({ state: "READY", lastMonth: "2027-03", counts: { DUE: 4, NONE: 2, LEFT_OUT: 0, DAYS_UNKNOWN: 0, REFUSED: 0 }, days: [], blockers: [], totals: { bonus: "37384.00", paidDuringYear: "0.00", toPay: "37384.00" } });
    expect(v.rules.map((r) => r.id)).toEqual(["EXAMPLE-BONUS"]);
    const all = await lines(v.id);
    expect(Object.fromEntries(Object.entries(all).map(([k, l]) => [k, l.toPay]))).toEqual({ ana: "0.00", appr2: "12000.00", ben: "12000.00", cid: "11900.00", dan: "1484.00", eve: "0.00" });
    expect(all.dan!.months).toEqual([{ month: "2026-04", wages: "15000.00", earned: "15000.00" }, { month: "2026-05", wages: "15000.00", earned: "7258.06" }]);
    expect(all.eve!.steps[0]!.how).toContain("fewer than 30");
    expect(all.ana!.steps[0]!.how).toContain("above 21,000.00");
    // The reason stands in the list, not only in the steps.
    expect([all.ana!.reason, all.eve!.reason]).toEqual([all.ana!.steps[0]!.how, all.eve!.steps[0]!.how]);

    // Sealed, and no amount or reason in the log.
    const row = await tenant.hrSalaryBonusLine.findFirstOrThrow({ where: { bonusId: v.id, userId: who.ben }, omit: { dataEnc: false } });
    expect(row.dataEnc).toMatch(/^v1:/);
    const log = JSON.stringify(await tenant.auditLog.findMany({ where: { action: { startsWith: "hr.salary_bonus" } } }));
    for (const secret of ["37384", "12000", "The board decided"]) expect(log).not.toContain(secret);

    const waits = await send(v);
    expect(waits).toMatchObject({ state: "SENT", can: { approve: false, sendBack: true, decide: false } });
    expect(sent.list.at(-1)).toMatchObject({ title: "The statutory bonus waits for your approval: April 2026 to March 2027", link: `/app/people/salary/bonus/${v.id}` });
    expect(await refusal(run(() => bonus.approveSalaryBonus(as("prep", ["hr:salary:approve"]), v.id, { seen: waits.seen })))).toBe("HR_SALARY_OWN");
    // They would get it themselves.
    expect((await look(v.id, "appr2")).approveBarred).toContain("You get this bonus yourself");
    expect(await refusal(approve(waits, "appr2"))).toBe("HR_SALARY_OWN");
    const done = await approve(waits);
    expect(done).toMatchObject({ state: "APPROVED", approvedBy: { id: who.appr } });
    // The same request again pays nothing twice.
    await approve(waits);
    const made = await tenant.hrSalaryItem.findMany({ where: { kind: "ONE_OFF" }, select: { id: true, userId: true, month: true, version: true, writerIds: true } });
    expect(made.map((m) => m.userId).sort()).toEqual([who.ben, who.cid, who.dan, who.appr2].sort());
    expect(made.every((m) => m.month === "2027-04" && JSON.stringify(m.writerIds) === "[]")).toBe(true);
    // The list says of each which bonus it pays, and of any other payment that it pays none.
    await run(() => items.addSalaryItem(as("prep"), "ONE_OFF", { userId: who.ben, month: "2027-04", label: "Statutory bonus", amount: "1.00", agreement: "Letter" }));
    const once = (await run(() => items.listSalaryItems(as("view"), "ONE_OFF"))).items;
    expect(once.map((i) => [i.agreement === "Letter", i.bonusYearId]).sort()).toEqual([...made.map(() => [false, v.id]), [true, null]].sort());
    const other = once.find((i) => i.agreement === "Letter")!;
    await run(() => items.closeSalaryItem(as("prep"), "ONE_OFF", other.id, { version: other.version, reason: "Only an example." }));
    // The amount two people approved can't be changed by one.
    const mine = made.find((m) => m.userId === who.ben)!;
    const item = { userId: who.ben, month: "2027-04", label: "Statutory bonus", amount: "13000.00", agreement: "More." };
    expect(await told(run(() => items.changeSalaryItem(as("prep"), "ONE_OFF", mine.id, { version: mine.version, item })))).toContain("Only its month can change");

    // The examples end with the tax year. Here they go on.
    await controlPrisma.payrollRule.updateMany({ where: { kind: "INCOME_TAX" }, data: { toDay: null } });
    // More than half of what somebody who has left gets is excluded pay, so a part counts as wages: that needs a professional, and is never paid by itself.
    const april = await run(() => runs.startSalaryRun(as("prep"), { month: "2027-04" }));
    await run(async () => runs.calculateSalaryRun(as("prep"), april.id, { seen: await seenOf(april.id) }));
    expect((await run(() => views.runView(as("prep"), april.id))).refused).toMatchObject([{ userId: who.dan, reason: expect.stringContaining("A payroll professional must decide which contributions it needs") }]);
    await run(async () => runs.leaveOutSalaryPeople(as("prep"), april.id, { seen: await seenOf(april.id), userIds: [who.dan], note: "Waits for the professional." }));
    await run(async () => runs.calculateSalaryRun(as("prep"), april.id, { seen: await seenOf(april.id) }));
    await finish(april.id);
    const ben = await run(() => views.getSalaryRunPerson(as("view"), april.id, who.ben));
    expect(ben.figures!.earnings.find((e) => e.code === `ONCE:${mine.id}`)).toMatchObject({ amount: "12000.00", wageClass: "BONUS_BY_LAW" });
    // Excluded pay 17,000 of 32,000: 1,000 above the half is added back to the 15,000. Whether a yearly bonus is measured by the month is a question for the professional.
    expect(ben.figures!.deductions.find((d) => d.code === "PF_EMPLOYEE")!.amount).toBe("1920.00");
    await tenant.hrSalaryResult.deleteMany({ where: { runId: april.id } });
    await tenant.hrSalaryRun.delete({ where: { id: april.id } });
    await tenant.hrSalaryMovement.deleteMany({});
  });

  it("follows the percent, the minimum wage and who is left out, and refuses what lies outside the rule", async () => {
    const people = [{ userId: who.cid, leftOut: true, minimumWage: null, note: "Dismissed for theft, decision of the board." }, { userId: who.ben, leftOut: false, minimumWage: "13000", note: "Skilled work." }];
    const v = await ready({ percent: "10", people });
    const all = await lines(v.id);
    // 13,000 x 12 x 10%.
    expect([all.ben!.toPay, all.cid!.state, all.cid!.reason]).toEqual(["15600.00", "LEFT_OUT", "Dismissed for theft, decision of the board."]);
    // Refused at once, and the decisions stay as they were.
    for (const percent of ["8.33", "21"]) expect(await told(decide(v.id, { percent, people }))).toContain("The bonus must be between 8.33% and 20%.");
    expect((await look(v.id)).decisions!.percent).toBe("10");
    await decide(v.id, { minimumWages: [] });
    const missing = await worked(v.id);
    expect(missing).toMatchObject({ counts: { REFUSED: 4, NONE: 2 }, can: { send: false } });
    expect((await lines(v.id)).ben!.reason).toContain("Enter the minimum wage for Karnataka");
    expect(await told(send(missing))).toContain("could not be worked out");
    await decide(v.id, { payMonth: "2027-03" });
    expect(await told(worked(v.id))).toContain("after the end of its year");
  });

  it("never takes days without a record for days not worked: a person decides them, and until then nobody can send or approve", async () => {
    // Nobody records attendance, and "absent is unpaid" is off: everybody was paid, and there is no day of anybody.
    const open = { present: 0, absent: 22 };
    const people = (month: string) => STAFF.filter((k) => (k !== "dan" || month <= "2026-05") && (k !== "eve" || month >= "2027-03"));
    for (const month of YEAR) await lockMonth(tenant, month, people(month).map((k) => ({ userId: who[k], ...over[k], counts: k === "cid" ? { present: 2, absent: 0, untracked: 20 } : open })), { absentIsUnpaid: false });
    try {
      const v = await ready();
      // Ana earns above the limit and Eve was there for 22 days only: more days would change nothing for them.
      expect(v).toMatchObject({ counts: { DUE: 0, NONE: 2, LEFT_OUT: 0, DAYS_UNKNOWN: 4, REFUSED: 0 }, can: { send: false } });
      expect(v.blockers.join(" ")).toContain("The days worked of 4 people are not known");
      expect(v.days).toEqual([
        { userId: who.appr2, name: "Bonus appr2 Test", recorded: 0, withoutRecord: 264, decided: null },
        { userId: who.ben, name: "Bonus ben Test", recorded: 0, withoutRecord: 264, decided: null },
        { userId: who.cid, name: "Bonus cid Test", recorded: 24, withoutRecord: 240, decided: null },
        { userId: who.dan, name: "Bonus dan Test", recorded: 0, withoutRecord: 44, decided: null }
      ]);
      const all = await lines(v.id);
      expect(all.ben).toMatchObject({ state: "DAYS_UNKNOWN", toPay: "0.00", reason: expect.stringContaining("264 days that were paid without any record") });
      expect([all.ana!.state, all.eve!.state]).toEqual(["NONE", "NONE"]);
      // The reader's own is counted and not named.
      expect((await look(v.id, "appr2")).days!.map((d) => d.userId)).not.toContain(who.appr2);
      expect((await run(() => bonus.listSalaryBonusPeople(as("prep"), v.id, { state: "DAYS_UNKNOWN" }))).total).toBe(4);
      expect(await told(send(v))).toContain("The days worked of 4 people are not known");
      await tenant.hrSalaryBonusYear.update({ where: { id: v.id }, data: { state: "SENT", sentById: who.prep } });
      expect(await told(approve(await look(v.id)))).toContain("The days worked of 4 people are not known");
      await tenant.hrSalaryBonusYear.update({ where: { id: v.id }, data: { state: "READY", sentById: null } });

      const said = [day("ben", 260, 0, 264), day("cid", 24, 24, 240), day("dan", 30, 0, 44)];
      await decide(v.id, { people: said });
      const some = await worked(v.id);
      expect(some).toMatchObject({ counts: { DUE: 2, NONE: 3, DAYS_UNKNOWN: 1 }, can: { send: false } });
      await decide(v.id, { people: [...said, day("appr2", 200, 0, 264)] });
      const done = await worked(v.id);
      expect(done).toMatchObject({ counts: { DUE: 3, NONE: 3, DAYS_UNKNOWN: 0 }, blockers: [], can: { send: true }, totals: { toPay: "25484.00" } });
      expect(done.days!.map((d) => d.decided)).toEqual([200, 260, 24, 30]);
      const now = await lines(v.id);
      expect(now.cid).toMatchObject({ state: "NONE", daysWorked: "24", days: { recorded: 24, withoutRecord: 240, decided: 24 }, reason: expect.stringContaining("fewer than 30") });
      expect(now.ben).toMatchObject({ toPay: "12000.00", daysWorked: "260" });
      const waits = await send(done);
      // Attendance says something else now, so what a person decided is asked for again.
      await lockMonth(tenant, "2026-06", people("2026-06").map((k) => ({ userId: who[k], ...over[k], counts: { ben: { present: 3, absent: 19 }, cid: { present: 2, absent: 0, untracked: 20 } }[k as string] ?? open })), { absentIsUnpaid: false });
      expect(await told(approve(waits))).toContain("has changed");
      await worked(v.id);
      expect((await lines(v.id)).ben).toMatchObject({ state: "DAYS_UNKNOWN", reason: expect.stringContaining("A person has to decide them again") });
    } finally {
      for (const month of YEAR) await lock(month);
    }
  });

  it("asks for the days of somebody who was paid for a month that has no attendance of them", async () => {
    // Paid for twelve months, and in the locked attendance of April only: 22 days, and nobody knows about the other eleven months.
    await withDays((k, m) => (k === "ben" && m !== "2026-04" ? null : { present: 22 }), false, async () => {
      const v = await ready();
      expect(v).toMatchObject({ counts: { DAYS_UNKNOWN: 1 }, can: { send: false } });
      const { ben } = await lines(v.id);
      expect(ben).toMatchObject({ state: "DAYS_UNKNOWN", days: { recorded: 22, withoutRecord: 0, decided: null, missingMonths: YEAR.slice(1) } });
      expect(ben!.reason).toContain("paid for May 2026, June 2026");
      // All the days of those months can have been worked, and not one more: 22 + 335.
      expect(await told(decide(v.id, { people: [day("ben", 357.5, 22, 0)] }))).toContain("it is 357 at most");
      await decide(v.id, { people: [day("ben", 260, 22, 0)] });
      expect((await lines((await worked(v.id)).id)).ben).toMatchObject({ state: "DUE", toPay: "12000.00", daysWorked: "260" });
    });
    // Enough days in the other months settle it.
    await tenant.hrSalaryBonusLine.deleteMany({});
    await tenant.hrSalaryBonusYear.deleteMany({});
    await withDays((k, m) => (k === "ben" && m === "2026-08" ? null : { present: 22 }), false, async () => {
      expect((await lines((await ready()).id)).ben).toMatchObject({ state: "DUE", days: null });
    });
  });

  it("asks when recorded work on weekly offs and holidays could make up for the missing days", async () => {
    await withDays((k) => (k === "eve" ? { present: 22, workedOnDayOff: 8 } : { present: 22 }), true, async () => {
      const v = await ready();
      expect((await lines(v.id)).eve).toMatchObject({ state: "DAYS_UNKNOWN", days: { recorded: 22, withoutRecord: 0, workedOnDayOff: 8, decided: null }, reason: expect.stringContaining("8 days of work on weekly offs or holidays") });
      expect(await told(decide(v.id, { people: [day("eve", 30.5, 22, 0, { workedOnDayOff: 8 })] }))).toContain("it is 30 at most");
      await decide(v.id, { people: [day("eve", 30, 22, 0, { workedOnDayOff: 8 })] });
      expect((await lines((await worked(v.id)).id)).eve).toMatchObject({ state: "DUE", daysWorked: "30" });
    });
    await tenant.hrSalaryBonusLine.deleteMany({});
    await tenant.hrSalaryBonusYear.deleteMany({});
    // Seven are not enough whatever they count as.
    await withDays((k) => (k === "eve" ? { present: 22, workedOnDayOff: 7 } : { present: 22 }), true, async () => {
      expect((await lines((await ready()).id)).eve).toMatchObject({ state: "NONE", days: null });
    });
  });

  it("refuses days where attendance settles them, more than there can be, and without what they rest on", async () => {
    const v = await ready();
    for (const [key, d] of [["ben", 0], ["ben", 366], ["eve", 366]] as const) expect(await told(decide(v.id, { people: [day(key, d, key === "ben" ? 264 : 22, 0)] }))).toContain(`Attendance settles the days worked of Bonus ${key} Test`);
    expect(await told(decide(v.id, { people: [day("ana", 10, 264, 0)] }))).toContain("above the limit for the bonus in every month");
    expect(await told(decide(v.id, { people: [day("prep", 10, 0, 0)] }))).toContain("Nobody decides about their own bonus");
    expect(await told(decide(v.id, { people: [day("view", 10, 0, 0)] }))).toContain("has no wages in this year");
    // The figures are still there: nothing was saved.
    expect((await look(v.id)).state).toBe("READY");
    await withDays(() => ({ present: 0, absent: 22 }), false, async () => {
      const open = await worked(v.id);
      expect(await told(decide(open.id, { people: [day("ben", 264.5, 0, 264)] }))).toContain("Bonus ben Test can't have worked 264.5 days");
      expect(await told(decide(open.id, { people: [day("ben", 200, 0, 242)] }))).toContain("Attendance says something else about Bonus ben Test");
      const bare: Omit<ReturnType<typeof day>["days"], "withoutRecord"> & { withoutRecord?: number } = { ...day("ben", 200, 0, 264).days };
      delete bare.withoutRecord;
      expect(await told(decide(open.id, { people: [{ ...day("ben", 200, 0, 264), days: bare }] }))).toContain("Work the year out again");
      await decide(open.id, { people: [day("ben", 264, 0, 264)] });
    });
    // Attendance settles it since: the decision stays in sight and is not used.
    expect((await lines((await worked(v.id)).id)).ben).toMatchObject({ state: "DUE", daysWorked: "264", days: { recorded: 264, decided: 264, notUsed: true } });
  });

  it("asks again when only the days without a record have changed, and still opens a decision that never kept them", async () => {
    const all = [day("ben", 260, 0, 264), day("cid", 260, 0, 264), day("dan", 40, 0, 44), day("appr2", 260, 0, 264)];
    await withDays(() => ({ present: 0, absent: 22 }), false, async () => {
      const { id } = await ready();
      await decide(id, { people: all });
      const waits = await send(await worked(id));
      await lockMonth(tenant, "2026-06", inMonth("2026-06").map((k) => seed(k, { present: 0, absent: 12 })), { absentIsUnpaid: false });
      expect(await told(approve(waits))).toContain("has changed");
      const again = await worked(id);
      expect(again.counts).toMatchObject({ DAYS_UNKNOWN: 3 });
      expect((await lines(id)).ben!.reason).toContain("Attendance recorded 0 days, 264 without a record and 0 worked on days off when the days worked were decided, and records 0 days, 254 without a record");
      // As it was stored before 29 December 2026.
      const { sealBonusDecisions } = await import("../../src/services/hr-salary/bonus-facts.js");
      const old = all.map((p) => ({ ...p, days: { worked: p.days.worked, recorded: p.days.recorded } }));
      await run(async () => void (await tenant.hrSalaryBonusYear.update({ where: { id }, data: { decisionsEnc: sealBonusDecisions(id, { ...DECISIONS, people: old }) }, select: { id: true } })));
      expect((await look(id)).decisions!.people[0]!.days).toEqual({ worked: 260, recorded: 0 });
      // 260 is more than the 254 there can be now.
      expect((await worked(id)).counts).toMatchObject({ DAYS_UNKNOWN: 3, DUE: 1 });
      expect((await lines(id)).ben!.reason).toContain("no more than 254 can have been worked");
      // And it doesn't stop a change of something else.
      await decide(id, { people: old, percent: "9" });
    });
  });

  it("counts the days from when attendance was switched off by one decision for everybody, which the approver sees", async () => {
    // Cid was absent on 22 paid days of April while attendance was on, and has too few other days: that needs a decision about them.
    await withDays((k, m) => {
      if (k !== "cid") return NEVER;
      return m === "2026-04" ? { present: 0, absent: 22 } : { present: 0, absent: 20, untracked: 2 };
    }, false, async () => {
      const v = await ready();
      expect(v).toMatchObject({ counts: { DAYS_UNKNOWN: 4 }, everybody: { waiting: 3, covers: 0, you: false, mark: expect.stringMatching(/^[0-9a-f]{64}$/) } });
      const { mark } = v.everybody!;
      expect(await told(decide(v.id, { everybody: forEverybody("0".repeat(64)) }))).toContain("has changed since this was opened");
      await decide(v.id, { everybody: forEverybody(mark) });
      const some = await worked(v.id);
      expect(some).toMatchObject({ counts: { DUE: 3, DAYS_UNKNOWN: 1 }, everybody: { mark, waiting: 0, covers: 3 }, can: { send: false } });
      const now = await lines(v.id);
      expect(now.ben).toMatchObject({ state: "DUE", toPay: "12000.00", daysWorked: "264", days: { recorded: 0, withoutRecord: 264, decided: null, counted: 264 } });
      expect(now.dan).toMatchObject({ state: "DUE", toPay: "1484.00", daysWorked: "44" });
      expect(now.cid).toMatchObject({ state: "DAYS_UNKNOWN", days: { recorded: 0, withoutRecord: 264, decided: null } });
      // What is decided about one person wins, and the decision for everybody still rests on the same facts.
      await decide(v.id, { everybody: forEverybody(mark), people: [day("cid", 200, 0, 264), day("dan", 10, 0, 44)] });
      const done = await worked(v.id);
      expect(done).toMatchObject({ counts: { DUE: 3, NONE: 3, DAYS_UNKNOWN: 0 }, everybody: { mark, waiting: 0, covers: 2 }, can: { send: true } });
      expect((await lines(v.id)).dan).toMatchObject({ state: "NONE", daysWorked: "10" });
      const waits = await send(done);
      expect(await look(v.id, "appr")).toMatchObject({ decisions: { everybody: forEverybody(mark) }, everybody: { covers: 2 } });
      const log = await tenant.auditLog.findMany({ where: { action: "hr.salary_bonus_decided", entityId: v.id }, orderBy: { createdAt: "asc" } });
      expect(JSON.stringify(log.at(-1))).toContain("countUntracked");
      expect(JSON.stringify(log)).not.toContain("team leads");
      // Whoever made it has a hand in the year.
      expect(await refusal(run(() => bonus.approveSalaryBonus(as("prep", ["hr:salary:approve"]), v.id, { seen: waits.seen })))).toBe("HR_SALARY_OWN");
      // One month says something else: it is asked for again.
      await lockMonth(tenant, "2026-06", inMonth("2026-06").map((k) => seed(k, k === "ben" ? { present: 1, absent: 0, untracked: 21 } : k === "cid" ? { present: 0, absent: 20, untracked: 2 } : NEVER)), { absentIsUnpaid: false });
      expect(await told(approve(waits))).toContain("has changed");
      const changed = await worked(v.id);
      expect(changed).toMatchObject({ counts: { DAYS_UNKNOWN: 2 }, everybody: { waiting: 2, covers: 0 } });
      expect((await lines(v.id)).ben!.reason).toContain("decision for everybody rests on has changed");
      expect(changed.everybody!.mark).not.toBe(mark);
      await decide(v.id, { everybody: forEverybody(changed.everybody!.mark), people: [day("cid", 200, 0, 264), day("dan", 10, 0, 44)] });
      const last = await send(await worked(v.id));
      expect((await approve(last)).state).toBe("APPROVED");
    });
  });

  it("has nothing to count for everybody where attendance was on", async () => {
    await withDays(() => ({ present: 0, absent: 22 }), false, async () => {
      const v = await ready();
      expect(v).toMatchObject({ counts: { DAYS_UNKNOWN: 4 }, everybody: null });
      expect(await told(decide(v.id, { everybody: forEverybody("0".repeat(64)) }))).toContain("nothing to decide for everybody");
    });
  });

  it("says that a third person is needed when both who prepare wait, unless the decision for everybody settles it", async () => {
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.ben, who.cid] } });
    const workedBy = async (id: string, key: Who) => run(async () => bonus.calculateSalaryBonus(as(key), id, { seen: (await bonus.getSalaryBonus(as(key), id)).seen }));
    const begun = async () => {
      const { id } = await run(() => bonus.startSalaryBonus(as("ben"), { firstMonth: "2026-04" }));
      await decide(id, {}, "ben");
      return workedBy(id, "ben");
    };
    try {
      await withDays(() => ({ present: 0, absent: 22 }), false, async () => {
        const v = await begun();
        expect(v.thirdNeeded).toContain("A third person who prepares salary is needed");
        await decide(v.id, { people: [day("cid", 260, 0, 264), day("dan", 40, 0, 44), day("appr2", 260, 0, 264)] }, "ben");
        expect(await refusal(decide(v.id, { people: [day("ben", 260, 0, 264)] }, "cid"))).toBe("HR_SALARY_OWN");
        expect((await workedBy(v.id, "ben")).thirdNeeded).toContain("A third person");
        expect(await look(v.id, "cid")).toMatchObject({ thirdNeeded: expect.stringContaining("A third person"), can: { decide: false } });
        // With a third one named it is no longer said, and they can do it.
        await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.ben, who.cid, who.prep] } });
        expect((await look(v.id)).thirdNeeded).toBeNull();
        await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.ben, who.cid] } });
      });
      await tenant.hrSalaryBonusLine.deleteMany({});
      await tenant.hrSalaryBonusYear.deleteMany({});
      await withDays(() => NEVER, false, async () => {
        const v = await begun();
        expect(v).toMatchObject({ thirdNeeded: null, everybody: { waiting: 4, you: true } });
        // They are one of those it covers, and may make it all the same: it names nobody, and another person approves it.
        await decide(v.id, { everybody: forEverybody(v.everybody!.mark) }, "ben");
        const done = await workedBy(v.id, "ben");
        expect(done).toMatchObject({ counts: { DUE: 4, DAYS_UNKNOWN: 0 }, everybody: { covers: 4, you: true }, can: { send: true, decide: true } });
        expect((await look(v.id, "cid")).can.decide).toBe(true);
        const waits = await run(() => bonus.sendSalaryBonus(as("ben"), v.id, { seen: done.seen }));
        expect(await refusal(run(() => bonus.approveSalaryBonus(as("ben", ["hr:salary:approve"]), v.id, { seen: waits.seen })))).toBe("HR_SALARY_OWN");
        expect((await approve(waits)).state).toBe("APPROVED");
      });
    } finally {
      await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep] } });
    }
  });

  it("says of an approved one that the professional's approval has ended since", async () => {
    const done = await approve(await send(await ready()));
    expect(done).toMatchObject({ notChecked: null, approvalEnded: null });
    await controlPrisma.payrollPlatform.updateMany({ data: { approvedEngineVersion: 1 } });
    expect(await look(done.id)).toMatchObject({ state: "APPROVED", notChecked: null, approvalEnded: expect.any(String) });
  });

  it("stops without the approved rule, a month, or the pay part", async () => {
    const { id } = await begin();
    expect(await told(worked(id))).toContain("Enter the decisions");
    await decide(id);
    await controlPrisma.payrollRule.updateMany({ where: { kind: "BONUS" }, data: { state: "DRAFT" } });
    expect(await told(worked(id))).toContain("is not approved");
    await controlPrisma.payrollRule.deleteMany({ where: { kind: "BONUS" } });
    expect(await told(worked(id))).toContain("there is no rule");
    await seedRules();
    const july = await tenant.hrSalaryRun.findFirstOrThrow({ where: { month: "2026-07" }, select: { id: true } });
    await tenant.hrSalaryRun.update({ where: { id: july.id }, data: { state: "SENT" } });
    expect(await told(worked(id))).toContain("no approved salary run here for July 2026");
    await tenant.hrSalaryRun.update({ where: { id: july.id }, data: { state: "APPROVED" } });
    await tenant.hrSalaryEntry.updateMany({ where: { kind: "PART", subject: "statutory bonus" }, data: { state: "WITHDRAWN" } });
    expect(await told(worked(id))).toContain('needs an approved pay part "Statutory bonus"');
    await tenant.hrSalaryEntry.updateMany({ where: { kind: "PART", subject: "statutory bonus" }, data: { state: "APPROVED" } });
    expect((await worked(id)).state).toBe("READY");
  });

  it("is sent back to be worked out again when a correction or the rule has changed meanwhile", async () => {
    const waits = await send(await ready());
    await tenant.hrSalaryCorrection.create({ data: { userId: who.ben, forMonth: "2026-08", state: "ACCEPTED", openKey: `2026-08:${who.ben}`, mac: "x" } });
    expect(await told(approve(waits))).toContain("has changed");
    const again = await look(waits.id);
    expect(again).toMatchObject({ state: "NEW", totals: null });
    expect(again.stopped).toContain("has changed");
    expect(await tenant.hrSalaryItem.count()).toBe(0);
    await worked(waits.id);
    expect((await lines(waits.id)).ben!.reason).toContain("A correction of August 2026 is not decided or not paid yet");
  });

  it("is approved once when two approvers do it at the same moment, and one year is begun once", async () => {
    const begun = await Promise.all([begin(), run(() => bonus.startSalaryBonus(as("prep"), { firstMonth: "2026-10" })).catch((e: Error) => e.message)]).catch((e: Error) => [e.message]);
    expect(await tenant.hrSalaryBonusYear.count()).toBe(1);
    expect(begun.length).toBeGreaterThan(0);
    await tenant.hrSalaryBonusYear.deleteMany({});
    const people = [{ userId: who.appr2, leftOut: true, minimumWage: null, note: "Asked for none." }];
    const waits = await send(await ready({ people }));
    const both = await Promise.all([refusal(approve(waits, "appr")), refusal(approve(waits, "appr2"))]);
    expect(both.sort()).toEqual(["HR_SALARY_STATE", "allowed"]);
    expect(await tenant.hrSalaryItem.count()).toBe(3);
  });

  it("is for those who work with runs, hides one's own line, and nobody decides about themselves", async () => {
    const v = await ready();
    for (const key of ["root", "hal", "man", "ben", "setA", "file"] as const) {
      for (const open of [() => bonus.listSalaryBonuses(as(key)), () => bonus.getSalaryBonus(as(key), v.id), () => bonus.listSalaryBonusPeople(as(key), v.id, {}), () => bonus.startSalaryBonus(as(key), { firstMonth: "2025-04" })]) expect(await refusal(run(open)), key).toBe("HR_SALARY_NOT_FOUND");
    }
    for (const key of ["view", "appr"] as const) expect(await refusal(run(() => bonus.sendSalaryBonus(as(key), v.id, { seen: v.seen })))).toBe("HR_SALARY_NOT_FOUND");
    const own = (await lines(v.id, "appr2")).appr2!;
    expect(own).toMatchObject({ own: true, toPay: null, months: [], steps: [], reason: null });
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep, who.appr2] } });
    expect(await refusal(decide(v.id, { people: [{ userId: who.appr2, leftOut: false, minimumWage: "20000", note: "Me." }] }, "appr2"))).toBe("HR_SALARY_OWN");
    await decide(v.id, { percent: "9" }, "appr2");
    // Once another person has decided about them, the decisions are no longer theirs to change, and they don't see that line.
    await decide(v.id, { people: [{ userId: who.appr2, leftOut: true, minimumWage: null, note: "Asked for none." }] });
    expect(await look(v.id, "appr2")).toMatchObject({ decisions: { people: [] }, can: { decide: false, discard: false }, decideBarred: expect.stringContaining("about you") });
    expect(await refusal(decide(v.id, { percent: "9" }, "appr2"))).toBe("HR_SALARY_OWN");
    expect(await look(v.id)).toMatchObject({ decideBarred: null, decisions: { percent: null, people: [{ userId: who.appr2, leftOut: true }] } });
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep] } });
    expect(await tenant.auditLog.count({ where: { action: "hr.salary_list_viewed", actorId: who.appr2 } })).toBeGreaterThan(0);
  });

  it("loses a person's figures and the reason about them when their record is erased, and nobody else's", async () => {
    const v = await ready({ people: [{ userId: who.cid, leftOut: true, minimumWage: null, note: "Dismissed." }] });
    const rowIds = (await run(() => record.salaryEraseItems(tenant, who.cid))).map((i) => i.rowId).filter((r) => r.startsWith("bonus:"));
    expect(rowIds).toHaveLength(1);
    await run(() => tenant.$transaction((tx) => record.eraseSalaryTx(tx, rowIds, new Date())));
    expect((await look(v.id)).decisions!.people).toEqual([]);
    expect(await tenant.hrSalaryBonusLine.count({ where: { bonusId: v.id, dataEnc: null } })).toBe(1);
    expect((await lines(v.id)).ben!.toPay).toBe("12000.00");
  });

  it("can be thrown away before it is sent, and never after the approval", async () => {
    const v = await ready();
    const gone = await run(() => bonus.discardSalaryBonus(as("prep"), v.id, { seen: v.seen }));
    expect(gone).toMatchObject({ state: "DISCARDED", decisions: { percent: null }, totals: null });
    const next = await approve(await send(await ready()));
    expect(await refusal(run(() => bonus.discardSalaryBonus(as("prep"), next.id, { seen: next.seen })))).toBe("HR_SALARY_STATE");
    expect(await refusal(begin())).toBe("HR_SALARY_STATE");
    expect((await run(() => bonus.listSalaryBonuses(as("view")))).items).toHaveLength(1);
  });

  it("can't be thrown away or begun again by somebody it was decided about, and the approver sees the earlier decisions", async () => {
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep, who.appr2] } });
    try {
      const theft = { userId: who.appr2, leftOut: true, minimumWage: null, note: "Dismissed for theft." };
      const v = await ready({ people: [theft] });
      expect(await refusal(run(() => bonus.discardSalaryBonus(as("appr2"), v.id, { seen: v.seen })))).toBe("HR_SALARY_OWN");
      await run(() => bonus.discardSalaryBonus(as("prep"), v.id, { seen: v.seen }));
      for (const firstMonth of ["2026-04", "2026-10"]) expect(await refusal(run(() => bonus.startSalaryBonus(as("appr2"), { firstMonth })))).toBe("HR_SALARY_OWN");
      // Another person begins it again without that decision.
      const n = await ready();
      expect(await refusal(decide(n.id, {}, "appr2"))).toBe("HR_SALARY_OWN");
      const waits = await send(n);
      const seen = await look(n.id, "appr");
      expect(seen.decisions!.people).toEqual([]);
      expect(seen.earlier).toEqual([{ id: v.id, discardedBy: expect.objectContaining({ id: who.prep }), discardedAt: expect.any(String), decidedBy: expect.objectContaining({ id: who.prep }), decisions: expect.objectContaining({ people: [theft] }) }]);
      // Who it was about has a name, also when nothing is worked out, and never for the person themselves.
      expect(seen).toMatchObject({ named: [{ userId: who.appr2, name: "Bonus appr2 Test" }], decidedBy: { id: who.prep } });
      expect((await look(n.id, "appr2")).named).toEqual([]);
      expect(await look(n.id, "appr2")).toMatchObject({ earlier: [], approveBarred: expect.stringContaining("earlier decision") });
      expect((await approve(waits)).state).toBe("APPROVED");
      // Erasing the person takes what was decided about them, also from the bonus that was thrown away.
      const rows = (await run(() => record.salaryEraseItems(tenant, who.appr2))).map((i) => i.rowId);
      await run(() => tenant.$transaction((tx) => record.eraseSalaryTx(tx, rows.filter((r) => /^(bonus|named):/.test(r)), new Date())));
      expect((await look(n.id, "appr")).earlier![0]!.decisions.people).toEqual([]);
    } finally {
      await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep] } });
    }
  });

  it("keeps what was decided about somebody by name when a colleague changes it, and shows it to the approver", async () => {
    await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep, who.setA, who.appr2] } });
    try {
      const theft = { userId: who.appr2, leftOut: true, minimumWage: null, note: "Dismissed for theft." };
      const v = await ready({ people: [theft] });
      await decide(v.id, { people: [theft], percent: "9" });
      await decide(v.id, {}, "setA");
      // Without a name in them the decisions are only the last ones.
      await decide(v.id, { percent: "9" }, "setA");
      expect((await look(v.id, "appr2")).can).toMatchObject({ decide: false, discard: false });
      expect(await refusal(decide(v.id, { percent: "10" }, "appr2"))).toBe("HR_SALARY_OWN");
      const waits = await send(await worked(v.id));
      const seen = await look(v.id, "appr");
      expect(seen.decisions!.people).toEqual([]);
      const kept = (replacedBy: string) => ({ id: expect.any(String), discardedBy: null, discardedAt: null, replacedBy: expect.objectContaining({ id: replacedBy }), replacedAt: expect.any(String), decidedBy: expect.objectContaining({ id: who.prep }), decisions: expect.objectContaining({ people: [theft] }) });
      expect(seen.earlier).toEqual([kept(who.prep), kept(who.setA)]);
      expect(new Set(seen.earlier!.map((e) => e.id)).size).toBe(2);
      expect(seen.named).toEqual([{ userId: who.appr2, name: "Bonus appr2 Test" }]);
      expect(await look(v.id, "appr2")).toMatchObject({ earlier: [], named: [], approveBarred: expect.stringContaining("earlier decision") });
      const rows = (await run(() => record.salaryEraseItems(tenant, who.appr2))).map((i) => i.rowId).filter((r) => /^(bonus|named):/.test(r));
      await run(() => tenant.$transaction((tx) => record.eraseSalaryTx(tx, rows, new Date())));
      expect((await look(v.id, "appr")).earlier).toEqual([]);
      // Erasing changed the row, not what was worked out.
      expect((await look(v.id, "appr")).state).toBe(waits.state);
    } finally {
      await tenant.hrSalarySettings.updateMany({ data: { prepareIds: [who.prep] } });
    }
  });

  it("keeps a hundred replaced decisions and no more, and can still be thrown away", async () => {
    const left = { userId: who.ben, leftOut: true, minimumWage: null, note: "Dismissed for theft." };
    const v = await ready({ people: [left] });
    const { sealReplaced, openReplaced } = await import("../../src/services/hr-salary/bonus-facts.js");
    const one = { decisions: (await look(v.id)).decisions!, decidedById: who.prep, replacedById: who.prep, replacedAt: "2027-04-10T00:00:00.000Z" };
    await run(async () => void (await tenant.hrSalaryBonusYear.update({ where: { id: v.id }, data: { replacedEnc: sealReplaced(v.id, Array(99).fill(one)) }, select: { id: true } })));
    await decide(v.id, { people: [left], percent: "9" });
    const why = await told(decide(v.id, {}));
    for (const words of ["changed so often", "Throw this bonus away", "still sees them all"]) expect(why).toContain(words);
    const row = await tenant.hrSalaryBonusYear.findUniqueOrThrow({ where: { id: v.id }, select: { id: true, replacedEnc: true, version: true } });
    expect(await run(async () => openReplaced(row).length)).toBe(100);
    await run(() => bonus.discardSalaryBonus(as("prep"), v.id, { seen: row.version }));
    expect((await tenant.hrSalaryBonusYear.findUniqueOrThrow({ where: { id: v.id } })).state).toBe("DISCARDED");
  });

  it("is given up in plain sight when one person closes or puts off a payment two have approved", async () => {
    await approve(await send(await ready()));
    const itemOf = (key: Who) => tenant.hrSalaryItem.findFirstOrThrow({ where: { userId: who[key], kind: "ONE_OFF" } });
    const own = await itemOf("ben");
    const close = (key: Who, permissions: string[], id: string, version: number) => run(() => items.closeSalaryItem(as(key, permissions), "ONE_OFF", id, { version, reason: "Paid by the parent company." }));
    expect(await refusal(close("ben", ["hr:salary:prepare"], own.id, own.version))).toBe("HR_SALARY_NOT_FOUND");
    await close("prep", [], own.id, own.version);
    const cid = await itemOf("cid");
    await run(() => items.changeSalaryItem(as("prep"), "ONE_OFF", cid.id, { version: cid.version, item: { userId: who.cid, month: "2027-05", label: "Statutory bonus", amount: "11900.00", agreement: "Statutory bonus for April 2026 to March 2027." } }));
    expect(await tenant.hrSalaryGiveUp.findMany({ orderBy: { createdAt: "asc" }, select: { itemId: true, how: true, byId: true } })).toEqual([{ itemId: own.id, how: "CLOSED", byId: who.prep }, { itemId: cid.id, how: "LATER", byId: who.prep }]);
    await controlPrisma.payrollRule.updateMany({ where: { kind: "INCOME_TAX" }, data: { toDay: null } });
    const april = await run(() => runs.startSalaryRun(as("prep"), { month: "2027-04" }));
    await run(async () => runs.calculateSalaryRun(as("prep"), april.id, { seen: await seenOf(april.id) }));
    const seen = await run(() => views.runView(as("appr"), april.id));
    expect(seen.closedBonuses).toEqual([
      { userId: who.ben, name: "Bonus ben Test", how: "CLOSED", label: "Statutory bonus", reason: "Paid by the parent company.", by: "Bonus prep Test", at: expect.any(String) },
      { userId: who.cid, name: "Bonus cid Test", how: "LATER", label: "Statutory bonus", reason: "", by: "Bonus prep Test", at: expect.any(String) }
    ]);
    // The list the page of today knows holds none of a kind it has no name for.
    expect(seen.closed).toEqual([]);
    // Whoever gave it up has a hand in that run, whatever they are named later.
    expect(((await tenant.hrSalaryRun.findUniqueOrThrow({ where: { id: april.id } })).touchedIds as string[])).toContain(who.prep);
    await tenant.hrSalaryResult.deleteMany({ where: { runId: april.id } });
    await tenant.hrSalaryRun.delete({ where: { id: april.id } });
    await tenant.hrSalaryGiveUp.deleteMany({});
  });
});
