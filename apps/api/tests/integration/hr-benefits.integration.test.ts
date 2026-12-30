/**
 * Benefits against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only. What only a real database can
 * prove: one choice whatever is sent at once, the frozen cost, the rules at both checks, who can open a family, a closed month that never
 * changes, and that nothing is left of somebody who is erased.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import type { HrBenefitChoiceInput, HrBenefitNomineeInput, HrBenefitPlanInput, HrMyBenefits } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string; link: string }> }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async (n: (typeof sent.list)[number]) => void sent.list.push(n) }));
const off = vi.hoisted(() => ({ modules: [] as string[] }));
vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), isHrmsModuleOn: async (module: string) => !off.modules.includes(module), assertHrmsModuleEnabled: async () => undefined, getHrmsStatus: async () => ({ enabled: {}, entitled: {}, documentStorageMb: 100 }) }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => undefined }));
vi.mock("../../src/services/storage-quota.service.js", async (original) => ({ ...(await original<object>()), holdStorage: async () => ({ settle: async () => undefined, release: async () => undefined }) }));
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { HR_CIPHER_COLUMNS, rekeyHrData } = await import("../../src/services/hr-rekey.service.js");
const plans = await import("../../src/services/hr-benefits/plans.js");
const choices = await import("../../src/services/hr-benefits/choices.js");
const familySvc = await import("../../src/services/hr-benefits/family.js");
const files = await import("../../src/services/hr-benefits/files.js");
const insurer = await import("../../src/services/hr-benefits/insurer.js");
const payroll = await import("../../src/services/hr-benefits/payroll.js");
const subject = await import("../../src/services/hr-benefits/subject-record.js");
const leaving = await import("../../src/services/hr-benefits/leaving.js");
const { getMyBenefits } = await import("../../src/services/hr-benefits/mine.js");
const { endCoverOfLeavers } = leaving;
const { runHrBenefits, sweepShreddedBenefitFiles } = await import("../../src/services/hr-benefits/sending.js");
const { addDays, addMonths, benefitToday, lastDayOf } = await import("../../src/services/hr-benefits/core.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<</Type/Catalog>>\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
let dir = "";
const who = { desk: "", desk2: "", mia: "", ana: "", ben: "", hal: "" };
type Who = keyof typeof who;
const KEYS: Partial<Record<Who, string[]>> = { desk: ["hr:view", "hr:benefits"], desk2: ["hr:benefits"], hal: ["hr:view", "hr:manage", "hr:approve", "hr:config", "hr:payroll", "hr:pay", "users:manage"] };
const as = (key: Who) => ({ id: who[key], permissions: KEYS[key] ?? [], ip: "127.0.0.1" });
const run = async <T>(fn: () => Promise<T>) => {
  const answer = await runInTenant(tenant, fn, ORG, "hr-benefits-integration");
  await Promise.all(later.list.splice(0));
  return answer;
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code);
const today = benefitToday();
const month = today.slice(0, 7);
const nextMonth = addMonths(`${month}-01`, 1).slice(0, 7);

const EVERYBODY = { departmentIds: [], siteIds: [], gradeIds: [], employmentTypes: [], minServiceMonths: 0 };
const makePlan = async (over: Partial<HrBenefitPlanInput> = {}, cost: { employee: string; employer: string; allowance?: string } = { employee: "250.50", employer: "1000" }) => {
  const input: HrBenefitPlanInput = { kind: "HEALTH", name: "Health basic", insurer: "Test insurer", policyNumber: "P-1", summary: "", claimHelp: "Call us.", claimLink: "", claimPhone: "", levels: ["SELF", "SELF_CHILDREN"], relations: ["CHILD"], maxCovered: 2, needsNominees: false, rules: EVERYBODY, ...over };
  const { id } = await run(() => plans.createBenefitPlan(as("desk"), input));
  let view = await run(() => plans.getBenefitPlan(as("desk"), id));
  for (const level of input.levels) view = await run(() => plans.addBenefitCost(as("desk"), id, { version: view.version, level, validFrom: addDays(today, -400), employee: cost.employee, employer: cost.employer, allowance: cost.allowance ?? "0" }));
  return view;
};
const mine = (key: Who) => run(() => getMyBenefits(as(key)));
type Offer = HrMyBenefits["occasions"][number];
const yes = (o: Offer, planId: string, over: Partial<Extract<HrBenefitChoiceInput, { choice: "ENROL" }>> = {}): HrBenefitChoiceInput => {
  const level = over.level ?? "SELF";
  return { choice: "ENROL", occasion: o.occasion, planId, level, costId: o.offers.find((x) => x.planId === planId)?.costs.find((c) => c.level === level)?.id ?? "none", memberIds: [], nominees: [], replaces: null, ...over };
};
const choose = (key: Who, body: unknown) => run(() => choices.chooseBenefit(as(key), body));
const approve = (id: string, version: number, by: Who = "desk") => run(() => choices.decideBenefitChoice(as(by), id, { decision: "APPROVE", version }));
/** Chosen as a new joiner and approved. */
const enrolled = async (key: Who, planId: string, over: Parameters<typeof yes>[2] = {}) => {
  const after = await choose(key, yes((await mine(key)).occasions.find((o) => o.occasion.kind === "NEW_JOINER")!, planId, over));
  return approve(after.choices[0]!.id, after.choices[0]!.version);
};
const child = (key: Who, name = "Mina Hidden") => run(() => familySvc.addFamilyMember(as(key), { name, relation: "CHILD", bornOn: addDays(today, -900) }));
const nominee = (over: Partial<HrBenefitNomineeInput> = {}): HrBenefitNomineeInput => ({ name: "Dev Hidden", relation: "SIBLING", bornOn: "1990-01-01", share: "100", guardian: "", ...over });

/** Our own people: the seeded super admin runs benefits too. */
const told = () => sent.list.filter((n) => Object.values(who).includes(n.userId));
/** A cover as it would be there from before: approved, written straight into the table. */
const cover = async (key: Who, planId: string, startsOn: string, over: { slot?: string; endsOn?: string; endReason?: string; leftOn?: string; status?: string; occasionKind?: string; occasionId?: string } = {}) => {
  const { endsOn, leftOn, ...rest } = over;
  const waits = over.status === "SUBMITTED" ? { openKey: `${who[key]}:HEALTH` } : { decidedAt: new Date() };
  const day = (d: string | undefined) => (d === undefined ? null : new Date(d));
  return (await tenant.hrBenefitEnrolment.create({ data: { userId: who[key], slot: "HEALTH", choice: "ENROL", planId, level: "SELF", costId: "old", currency: "INR", employeeAmount: "10", employerAmount: "20", allowanceAmount: "0", occasionKind: "NEW_JOINER", status: "APPROVED", ...waits, ...rest, startsOn: new Date(startsOn), endsOn: day(endsOn), leftOn: day(leftOn) }, select: { id: true } })).id;
};
const stored = async (id: string) => {
  const { status, endsOn, endReason, leftOn, leftFinal, version } = await tenant.hrBenefitEnrolment.findUniqueOrThrow({ where: { id } });
  const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
  return { status, endsOn: day(endsOn), endReason, leftOn: day(leftOn), leftFinal, version };
};
const account = (key: Who, lastWorkingDate: string | null, status: "ACTIVE" | "INACTIVE" = "ACTIVE") => tenant.user.update({ where: { id: who[key] }, data: { lastWorkingDate: lastWorkingDate === null ? null : new Date(lastWorkingDate), status } });

const TABLES = ["hrBenefitInsurerLine", "hrBenefitInsurerFile", "hrBenefitFile", "hrBenefitNominee", "hrBenefitCovered", "hrBenefitEnrolment", "hrBenefitFamilyMember", "hrBenefitEvent", "hrBenefitWindow", "hrBenefitCost", "hrBenefitPlan", "hrModuleSettings"] as const;
const clear = async () => {
  for (const model of TABLES) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
};
beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  dir = await mkdtemp(path.join(os.tmpdir(), "hr-benefits-"));
  setHrDocumentsDirForTests(dir);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  const person = async (key: Who, over: object = {}) => {
    who[key] = (await tenant.user.create({ data: { name: `Benefit ${key} Test`, email: `hr-benefits-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get("EMPLOYEE")!, employmentType: "FULL_TIME", joinDate: new Date(today), ...over }, select: { id: true } })).id;
  };
  await person("desk", { roleId: roles.get("HR_ADMIN")! });
  await person("desk2", { roleId: roles.get("HR_ADMIN")! });
  await person("hal", { roleId: roles.get("HR")! });
  await person("mia", { roleId: roles.get("MANAGER")!, joinDate: new Date(addDays(today, -800)) });
  await person("ana", { managerId: who.mia });
  await person("ben", { managerId: who.mia });
});
beforeEach(async () => {
  await clear();
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "hr.benefits_" } } });
  await tenant.user.updateMany({ where: { id: { in: [who.ana, who.ben] } }, data: { joinDate: new Date(today), lastWorkingDate: null, deletedAt: null, status: "ACTIVE", employmentType: "FULL_TIME" } });
  await tenant.payrollMonthLock.deleteMany({ where: { lockedById: "hr-benefits-test" } });
  sent.list.length = 0;
  off.modules = [];
});
afterAll(async () => {
  const ids = Object.values(who);
  await clear();
  await tenant.payrollMonthLock.deleteMany({ where: { lockedById: "hr-benefits-test" } });
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { action: { startsWith: "hr.benefits_" } }] } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
  await putBack();
  await tenant.$disconnect();
  setHrDocumentsDirForTests(null);
  await rm(dir, { recursive: true, force: true });
});

describe("choosing", () => {
  it("is there once, however often and however close together it is sent", async () => {
    const plan = await makePlan();
    const [o] = (await mine("ana")).occasions;
    const body = yes(o!, plan.id);
    const answers = await Promise.all(Array.from({ length: 20 }, () => refusal(choose("ana", body))));
    expect(answers.filter((a) => a !== "allowed")).toEqual([]);
    expect(await tenant.hrBenefitEnrolment.count()).toBe(1);
    // Two different ones at once: one stands, the other hears that something waits.
    const other = await makePlan({ name: "Health plus" });
    const [oben] = (await mine("ben")).occasions;
    const two = await Promise.all([plan.id, other.id].map((id) => refusal(choose("ben", yes(oben!, id)))));
    expect(two.sort()).toEqual(["HR_BENEFIT_WAITING", "allowed"]);
    expect(await tenant.hrBenefitEnrolment.count({ where: { userId: who.ben, status: "SUBMITTED" } })).toBe(1);
  });

  it("freezes the cost that was shown, and refuses one that has changed", async () => {
    const plan = await makePlan();
    const [o] = (await mine("ana")).occasions;
    const body = yes(o!, plan.id);
    const dearer = { version: plan.version, level: "SELF", validFrom: today, employee: "300.10", employer: "1000", allowance: "0" };
    const after = await run(() => plans.addBenefitCost(as("desk"), plan.id, dearer));
    expect(await refusal(choose("ana", body))).toBe("HR_BENEFIT_COST_CHANGED");
    const now = await choose("ana", yes((await mine("ana")).occasions[0]!, plan.id));
    expect(now.choices[0]!.amounts).toEqual({ currency: "INR", employee: "300.10", employer: "1000.00", allowance: "0.00" });
    await approve(now.choices[0]!.id, now.choices[0]!.version);
    await run(() => plans.addBenefitCost(as("desk"), plan.id, { ...dearer, version: after.version, validFrom: addDays(today, 1), employee: "999" }));
    expect((await mine("ana")).choices[0]!.amounts!.employee).toBe("300.10");
    expect(await refusal(run(() => plans.removeBenefitCost(as("desk"), plan.id, { version: after.version + 1, costId: after.costs.find((c) => c.employee === "300.10")!.id })))).toBe("HR_BENEFIT_STATE");
  });

  it("checks the rules when it is sent and again when it is approved", async () => {
    const plan = await makePlan({ rules: { ...EVERYBODY, employmentTypes: ["FULL_TIME"] } });
    const [o] = (await mine("ana")).occasions;
    const body = yes(o!, plan.id);
    await tenant.user.update({ where: { id: who.ana }, data: { employmentType: "INTERN" } });
    expect(await refusal(choose("ana", body))).toBe("HR_BENEFIT_NOT_ELIGIBLE");
    expect((await mine("ana")).occasions[0]!.offers).toEqual([]);
    await tenant.user.update({ where: { id: who.ana }, data: { employmentType: "FULL_TIME" } });
    const [c] = (await choose("ana", body)).choices;
    await tenant.user.update({ where: { id: who.ana }, data: { employmentType: "INTERN" } });
    expect(await refusal(approve(c!.id, c!.version))).toBe("HR_BENEFIT_NOT_ELIGIBLE");
    expect((await tenant.hrBenefitEnrolment.findFirstOrThrow()).status).toBe("SUBMITTED");
    await tenant.user.update({ where: { id: who.ana }, data: { employmentType: "FULL_TIME" } });
    const twice = await Promise.all([refusal(approve(c!.id, c!.version)), refusal(approve(c!.id, c!.version, "desk2"))]);
    expect(twice.sort()).toEqual(["HR_BENEFIT_CHANGED", "allowed"]);
    expect(sent.list.map((n) => n.userId)).toEqual([who.ana]);
    expect(JSON.stringify(sent.list)).not.toContain("Health basic");
  });

  it("covers a person's own family only, and only while they are on the list", async () => {
    const plan = await makePlan();
    const { family } = await child("ben");
    const [o] = (await mine("ana")).occasions;
    expect(await refusal(choose("ana", yes(o!, plan.id, { level: "SELF_CHILDREN", memberIds: [family[0]!.id] })))).toBe("HR_BENEFIT_INVALID");
    expect(await refusal(choose("ana", yes(o!, plan.id, { level: "SELF_CHILDREN" })))).toBe("HR_BENEFIT_INVALID");
    const own = (await child("ana")).family[0]!;
    await choose("ana", yes(o!, plan.id, { level: "SELF_CHILDREN", memberIds: [own.id] }));
    expect(await refusal(run(() => familySvc.removeFamilyMember(as("ana"), own.id, { version: own.version })))).toBe("HR_BENEFIT_STATE");
    expect(await refusal(run(() => familySvc.saveFamilyMember(as("ana"), family[0]!.id, { version: 1, member: { name: "X", relation: "CHILD", bornOn: "2020-01-01" } })))).toBe("HR_BENEFIT_NOT_FOUND");
  });

  it("needs nominees who share 100%, and a guardian for a child", async () => {
    const plan = await makePlan({ kind: "LIFE", needsNominees: true });
    const [o] = (await mine("ana")).occasions;
    expect(await refusal(choose("ana", yes(o!, plan.id)))).toBe("HR_BENEFIT_INVALID");
    const minor = nominee({ bornOn: addDays(today, -900) });
    expect(await refusal(choose("ana", yes(o!, plan.id, { nominees: [minor] })))).toBe("HR_BENEFIT_INVALID");
    await expect(choose("ana", yes(o!, plan.id, { nominees: [nominee({ share: "60" }), nominee({ share: "39.99" })] }))).rejects.toThrow(/100%/);
    const [c] = (await choose("ana", yes(o!, plan.id, { nominees: [{ ...minor, guardian: "Gia Hidden" }] }))).choices;
    const saved = await run(() => choices.saveMyNominees(as("ana"), c!.id, { version: c!.version, nominees: [nominee({ share: "33.34" }), nominee({ name: "Eli Hidden", share: "66.66" })] }));
    expect(saved.choices[0]!.nominees.map((n) => n.share)).toEqual(["33.34", "66.66"]);
  });
});

describe("when", () => {
  it("lets nobody choose outside a window, whose cover starts on its own day", async () => {
    const plan = await makePlan();
    expect((await mine("mia")).occasions).toEqual([]);
    const [opens, closes] = [today, addDays(today, 5)];
    const { windows } = await run(() => plans.createBenefitWindow(as("desk"), { name: "Next year", opensOn: opens, closesOn: closes, coverFrom: addDays(today, 40) }));
    expect(await refusal(run(() => plans.createBenefitWindow(as("desk"), { name: "Second", opensOn: closes, closesOn: addDays(today, 9), coverFrom: addDays(today, 41) })))).toBe("HR_BENEFIT_STATE");
    const [o] = (await mine("mia")).occasions;
    const body = yes(o!, plan.id);
    expect(o!.offers[0]!.startsOn).toBe(addDays(today, 40));
    await tenant.hrBenefitWindow.update({ where: { id: windows[0]!.id }, data: { opensOn: new Date(addDays(today, -9)), closesOn: new Date(addDays(today, -1)) } });
    expect(await refusal(choose("mia", body))).toBe("HR_BENEFIT_CLOSED");
    await tenant.hrBenefitWindow.update({ where: { id: windows[0]!.id }, data: { closesOn: new Date(today) } });
    expect(await refusal(choose("mia", body))).toBe("allowed");
  });

  it("tells everybody it is open to about a window once", async () => {
    await makePlan({ rules: { ...EVERYBODY, employmentTypes: ["INTERN"] } });
    await tenant.user.update({ where: { id: who.ben }, data: { employmentType: "INTERN" } });
    await run(() => plans.createBenefitWindow(as("desk"), { name: "Next year", opensOn: today, closesOn: addDays(today, 5), coverFrom: addDays(today, 40) }));
    await run(() => runHrBenefits());
    await run(() => runHrBenefits());
    expect(sent.list.map((n) => n.userId)).toEqual([who.ben]);
  });

  it("opens the days after a life event, once, and a no ends what runs with this month", async () => {
    const plan = await makePlan();
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: new Date(addDays(today, -500)) } });
    await tenant.hrBenefitEnrolment.create({ data: { userId: who.ana, slot: "HEALTH", choice: "ENROL", planId: plan.id, level: "SELF", costId: "old", currency: "INR", employeeAmount: "1", employerAmount: "1", allowanceAmount: "0", occasionKind: "NEW_JOINER", status: "APPROVED", startsOn: new Date(addDays(today, -400)) } });
    expect(await refusal(run(() => familySvc.reportLifeEvent(as("ana"), { kind: "BIRTH", happenedOn: addDays(today, -31) })))).toBe("HR_BENEFIT_CLOSED");
    expect(await refusal(run(() => familySvc.reportLifeEvent(as("ana"), { kind: "BIRTH", happenedOn: addDays(today, 1) })))).toBe("HR_BENEFIT_INVALID");
    const event = { kind: "BIRTH", happenedOn: addDays(today, -30) };
    await Promise.all([1, 2, 3].map(() => run(() => familySvc.reportLifeEvent(as("ana"), event))));
    expect(await tenant.hrBenefitEvent.count()).toBe(1);
    const [o] = (await mine("ana")).occasions;
    expect(o).toMatchObject({ occasion: { kind: "LIFE_EVENT" }, closesOn: today, declineFrom: `${nextMonth}-01` });
    const after = await choose("ana", { choice: "DECLINE", occasion: o!.occasion, slot: "HEALTH", replaces: null });
    expect(after.choices.map((c) => [c.choice, c.status, c.endsOn])).toEqual([["DECLINE", "APPROVED", null], ["ENROL", "APPROVED", lastDayOf(month)]]);
  });
});

describe("who sees what", () => {
  it("shows family and nominees to the person and the desk only, and writes every opening down first", async () => {
    const plan = await makePlan({ kind: "LIFE", needsNominees: true });
    const member = (await child("ana")).family[0]!;
    const { id, version } = await enrolled("ana", plan.id, { level: "SELF_CHILDREN", memberIds: [member.id], nominees: [nominee()] });
    // A manager, and HR with every other key.
    for (const key of ["mia", "hal", "ben"] as const) {
      for (const read of [() => choices.getBenefitChoice(as(key), id), () => choices.listBenefitChoices(as(key), {}), () => plans.getBenefitPlans(as(key)), () => insurer.previewInsurerFile(as(key), plan.id, { month }), () => insurer.closeInsurerMonth(as(key), plan.id, { month })]) expect(await refusal(run(read)), key).toBe("HR_FORBIDDEN");
      expect(JSON.stringify(await mine(key))).not.toContain("Hidden");
    }
    expect(JSON.stringify(await run(() => choices.listBenefitChoices(as("desk"), {})))).not.toContain("Hidden");
    await tenant.auditLog.deleteMany({ where: { action: "hr.benefits_viewed" } });
    const seen = await run(() => choices.getBenefitChoice(as("desk2"), id));
    expect([seen.covered[0]!.name, seen.nominees[0]!.name]).toEqual(["Mina Hidden", "Dev Hidden"]);
    const log = await tenant.auditLog.findMany({ where: { action: "hr.benefits_viewed" } });
    expect(log).toEqual([expect.objectContaining({ actorId: who.desk2, entityId: id, metadata: { subjectUserId: who.ana } })]);

    await run(() => files.uploadCard(as("desk"), id, { version }, { buffer: Buffer.from(PDF), originalName: "card.pdf" }));
    const card = (await mine("ana")).choices[0]!.card!;
    for (const key of ["ana", "desk"] as const) expect((await run(() => files.openBenefitFile(as(key), card.id))).bytes.toString()).toContain("%PDF");
    for (const key of ["mia", "hal", "ben"] as const) expect(await refusal(run(() => files.openBenefitFile(as(key), card.id)))).toBe("HR_BENEFIT_NOT_FOUND");
    expect(await tenant.auditLog.count({ where: { action: "hr.benefits_card_opened" } })).toBe(1);

    // At rest and in the log: no name, no relation, no kind of event, no amount.
    const rows = JSON.stringify([await tenant.$queryRaw`SELECT * FROM HrBenefitFamilyMember`, await tenant.$queryRaw`SELECT * FROM HrBenefitNominee`, await tenant.$queryRaw`SELECT * FROM HrBenefitFile`, await tenant.auditLog.findMany({ where: { action: { startsWith: "hr.benefits_" } } })]);
    for (const hidden of ["Hidden", "CHILD\"", "card.pdf", "250.5"]) expect(rows).not.toContain(hidden);
  });

  it("lets nobody decide, end or fill in their own", async () => {
    const plan = await makePlan();
    const [c] = (await choose("desk", yes((await mine("desk")).occasions[0]!, plan.id))).choices;
    for (const [by, own] of [["desk", true], ["desk2", false]] as const) {
      expect(await run(() => choices.getBenefitChoice(as(by), c!.id))).toMatchObject({ own, today, can: { decide: !own } });
      expect((await run(() => choices.listBenefitChoices(as(by), {}))).rows.map((r) => r.own)).toEqual([own]);
    }
    expect(await refusal(approve(c!.id, c!.version, "desk"))).toBe("HR_BENEFIT_OWN");
    const done = await approve(c!.id, c!.version, "desk2");
    expect(await refusal(run(() => choices.endBenefitCover(as("desk"), c!.id, { version: done.version, endsOn: today })))).toBe("HR_BENEFIT_OWN");
    expect(await refusal(run(() => choices.saveBenefitCard(as("desk"), c!.id, { version: done.version, memberNumber: "1" })))).toBe("HR_BENEFIT_OWN");
  });
});

describe("what has run stays as it was", () => {
  /** A life event 20 days ago, chosen then, and still waiting. */
  const late = (planId: string) => cover("ana", planId, addDays(today, -20), { status: "SUBMITTED", occasionKind: "LIFE_EVENT" });
  it("refuses an approval after another cover has started, and changes nothing", async () => {
    const plan = await makePlan();
    const ran = await cover("ana", plan.id, addDays(today, -10));
    const id = await late(plan.id);
    expect((await run(() => choices.getBenefitChoice(as("desk"), id))).problem).toContain("has started since");
    expect(await refusal(approve(id, 1))).toBe("HR_BENEFIT_OVERTAKEN");
    expect([await stored(ran), await stored(id)]).toMatchObject([{ status: "APPROVED", endsOn: null, version: 1 }, { status: "SUBMITTED", version: 1 }]);
    await run(() => choices.decideBenefitChoice(as("desk"), id, { decision: "REJECT", version: 1, reason: "OVERTAKEN" }));
    expect((await stored(ran)).status).toBe("APPROVED");
  });
  it("refuses an approval for the day another cover began, once that day is over", async () => {
    const plan = await makePlan();
    const start = addDays(today, -14);
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: new Date(addDays(today, -500)) } });
    const [ran, id] = [await cover("ana", plan.id, start), await cover("ana", plan.id, start, { status: "SUBMITTED", occasionKind: "YEARLY" })];
    expect((await run(() => choices.getBenefitChoice(as("desk"), id))).problem).toContain("has started since");
    expect(await refusal(approve(id, 1))).toBe("HR_BENEFIT_OVERTAKEN");
    expect([await stored(ran), await stored(id)]).toMatchObject([{ status: "APPROVED", endsOn: null, version: 1 }, { status: "SUBMITTED", version: 1 }]);
    // A correction on the first day, or before it, still counts.
    for (const [key, day] of [["ben", today], ["mia", addDays(today, 10)]] as const) {
      const [first, second] = [await cover(key, plan.id, day), await cover(key, plan.id, day, { status: "SUBMITTED", occasionKind: "YEARLY" })];
      await approve(second, 1);
      expect([(await stored(first)).status, (await stored(second)).status]).toEqual(["REPLACED", "APPROVED"]);
    }
  });
  it("still cancels one that has not started, and says so before the choice is sent", async () => {
    const plan = await makePlan();
    const next = await cover("ana", plan.id, addDays(today, 10), { occasionKind: "YEARLY" });
    const [o] = (await mine("ana")).occasions;
    expect(o!.later).toEqual([{ id: next, slot: "HEALTH", choice: "ENROL", plan: "Health basic", startsOn: addDays(today, 10) }]);
    const [c] = (await choose("ana", yes(o!, plan.id))).choices;
    await approve(c!.id, c!.version);
    expect((await stored(next)).status).toBe("REPLACED");
  });
  it("never moves a last day HR has set: a new cover starts after it", async () => {
    const plan = await makePlan();
    const old = await cover("ana", plan.id, addDays(today, -60), { endsOn: addDays(today, 15), endReason: "ENDED" });
    const [o] = (await mine("ana")).occasions;
    expect(o!.offers[0]!.startsOn).toBe(addDays(today, 16));
    const id = await late(plan.id);
    expect(await refusal(approve(id, 1))).toBe("HR_BENEFIT_OVERTAKEN");
    await run(() => choices.withdrawMyChoice(as("ana"), id, { version: 1 }));
    await choose("ana", { choice: "DECLINE", occasion: o!.occasion, slot: "HEALTH", replaces: null });
    expect(await stored(old)).toMatchObject({ endsOn: addDays(today, 15), endReason: "ENDED", version: 1 });
    const [c] = (await choose("ana", yes(o!, plan.id))).choices;
    await approve(c!.id, c!.version);
    expect([await stored(old), (await mine("ana")).choices[0]!.startsOn]).toMatchObject([{ endsOn: addDays(today, 15), version: 1 }, addDays(today, 16)]);
  });
  it("names the payroll months that were locked before a late approval", async () => {
    const plan = await makePlan();
    const start = `${addMonths(`${month}-01`, -2).slice(0, 7)}-01`;
    const locked = addMonths(`${month}-01`, -1).slice(0, 7);
    const id = await cover("ana", plan.id, start, { status: "SUBMITTED", occasionKind: "LIFE_EVENT" });
    await tenant.user.update({ where: { id: who.ana }, data: { joinDate: new Date(addDays(today, -500)) } });
    await tenant.payrollMonthLock.create({ data: { month: locked, status: "LOCKED", version: 1, lockedById: "hr-benefits-test", lockedAt: new Date(Date.now() - 60_000) } });
    expect((await run(() => choices.getBenefitChoice(as("desk"), id))).lockedMonths).toEqual([locked]);
    expect((await approve(id, 1)).lockedMonths).toEqual([locked]);
    // Locked again since: that lock had the approval in it.
    await tenant.payrollMonthLock.update({ where: { month: locked }, data: { lockedAt: new Date(Date.now() + 60_000) } });
    expect((await run(() => choices.getBenefitChoice(as("desk"), id))).lockedMonths).toEqual([]);
  });
  it("says when the window of a choice was cancelled", async () => {
    const plan = await makePlan();
    const { windows } = await run(() => plans.createBenefitWindow(as("desk"), { name: "Next year", opensOn: today, closesOn: addDays(today, 5), coverFrom: addDays(today, 40) }));
    const [c] = (await choose("mia", yes((await mine("mia")).occasions[0]!, plan.id))).choices;
    expect(c!.windowCancelled).toBe(false);
    await run(() => plans.cancelBenefitWindow(as("desk"), windows[0]!.id, { version: windows[0]!.version }));
    expect((await run(() => choices.listBenefitChoices(as("desk"), {}))).rows[0]!.windowCancelled).toBe(true);
  });
});

describe("a covered member who changes", () => {
  it("makes HR look again at a choice that waits, and asks HR when it is somebody else", async () => {
    const plan = await makePlan();
    let member = (await child("ana")).family[0]!;
    const save = async (over: object) => {
      const { name, relation, bornOn } = member;
      const after = await run(() => familySvc.saveFamilyMember(as("ana"), member.id, { version: member.version, member: { name, relation, bornOn, ...over } }));
      [member] = after.family as [typeof member];
      return after;
    };
    const [waiting] = (await choose("ana", yes((await mine("ana")).occasions[0]!, plan.id, { level: "SELF_CHILDREN", memberIds: [member.id] }))).choices;
    await save({ name: "Mira Hidden", bornOn: addDays(today, -800) });
    expect(member).toMatchObject({ name: "Mira Hidden", waiting: null });
    expect(await refusal(approve(waiting!.id, waiting!.version))).toBe("HR_BENEFIT_CHANGED");
    await approve(waiting!.id, waiting!.version + 1);

    // One of the two is a correction. The other one after it makes another person of her.
    await save({ name: "Mira H Hidden" });
    expect(member).toMatchObject({ name: "Mira H Hidden", waiting: null });
    await save({ bornOn: addDays(today, -700) });
    expect(member).toMatchObject({ bornOn: addDays(today, -800), waiting: { name: "Mira H Hidden", bornOn: addDays(today, -700) } });
    expect(JSON.stringify(await tenant.$queryRaw`SELECT * FROM HrBenefitFamilyMember`)).not.toContain("Hidden");
    const list = await run(() => leaving.getBenefitAttention(as("desk")));
    expect(list.rows.map((r) => [r.person.id, r.reason])).toEqual([[who.ana, "FAMILY_CHANGE"]]);
    const decide = (by: Who, decision: string, memberVersion = member.version) => run(() => choices.decideMemberChange(as(by), waiting!.id, { memberId: member.id, memberVersion, decision }));
    expect([await refusal(decide("hal", "APPROVE")), await refusal(decide("desk", "APPROVE", member.version - 1))]).toEqual(["HR_FORBIDDEN", "HR_BENEFIT_CHANGED"]);
    await decide("desk", "REJECT");
    [member] = (await mine("ana")).family as [typeof member];
    expect(member).toMatchObject({ bornOn: addDays(today, -800), waiting: null });
    await save({ bornOn: addDays(today, -700) });
    expect((await decide("desk2", "APPROVE")).covered).toEqual([expect.objectContaining({ bornOn: addDays(today, -700), waiting: null })]);
    [member] = (await mine("ana")).family as [typeof member];
    await save({ name: "Mira Hidden" });
    expect(member.waiting).toBeNull();
  });
});

describe("the desk's search", () => {
  it("counts everybody the name fits, page by page, and takes no letter for a wildcard", async () => {
    const plan = await makePlan();
    for (let i = 0; i < 52; i += 1) await cover("ana", plan.id, addDays(today, -100 + i), { status: "REJECTED" });
    await cover("ben", plan.id, today);
    const find = async (query: object) => run(() => choices.listBenefitChoices(as("desk"), query));
    const [one, two] = [await find({ q: "ana test" }), await find({ q: "ana test", page: "2" })];
    expect([one.total, one.rows.length, two.rows.length, new Set([...one.rows, ...two.rows].map((r) => r.id)).size]).toEqual([52, 50, 2, 52]);
    expect([(await find({ q: "Benefit", status: "APPROVED", planId: plan.id })).total, (await find({ q: "%" })).total, (await find({ q: "Benefit_a" })).total]).toEqual([1, 0, 0]);
  });
});

describe("the insurer file", () => {
  it("tells again when the last working day moves after the month was closed, and forgets no cover before the first file", async () => {
    const plan = await makePlan();
    const start = addMonths(`${month}-01`, -3);
    const m = (n: number) => addMonths(start, n).slice(0, 7);
    // Changed on the 15th, before any file.
    await cover("ben", plan.id, start, { endsOn: `${m(0)}-14`, endReason: "CHANGED" });
    await cover("ben", plan.id, `${m(0)}-15`);
    await cover("ana", plan.id, start);
    const close = async (of: string) => {
      const { files: all } = await run(() => insurer.closeInsurerMonth(as("desk"), plan.id, { month: of }));
      const { text } = await run(() => insurer.downloadInsurerFile(as("desk"), all.find((f) => f.month === of)!.id));
      return text.trim().split("\r\n").slice(1).map((l) => l.split(",")).map((c) => [c[0], c[1]!.split(" ")[1], c[7], c[8]]);
    };
    expect(await close(m(0))).toEqual([["Added", "ana", start, ""], ["Added", "ben", start, ""], ["Removed", "ben", start, `${m(0)}-14`], ["Added", "ben", `${m(0)}-15`, ""]]);
    await account("ana", `${m(1)}-20`);
    expect(await close(m(1))).toEqual([["Removed", "ana", start, `${m(1)}-20`]]);
    await account("ana", `${m(2)}-10`);
    expect(await close(m(2))).toEqual([["Removed", "ana", start, `${m(2)}-10`]]);
    await account("ana", `${m(1)}-15`);
    expect(await close(m(3))).toEqual([["Removed", "ana", start, `${m(1)}-15`]]);
  });

  it("tells of a cover that turns out never to have begun, once, and warns before an erasure until then", async () => {
    const plan = await makePlan();
    const before = addMonths(`${month}-01`, -1).slice(0, 7);
    const untold = (key: Who = "ana") => run(() => insurer.isInsurerUntold(tenant, who[key], today));
    const lines = async () => (await run(() => insurer.previewInsurerFile(as("desk"), plan.id, { month }))).lines.map((l) => [l[0], l[7], l[8]]);
    await cover("ana", plan.id, `${before}-10`);
    await account("ana", `${before}-20`);
    await run(() => insurer.closeInsurerMonth(as("desk"), plan.id, { month: before }));
    expect([await untold(), await lines()]).toEqual([false, []]);
    await account("ana", `${before}-08`);
    expect([await untold(), await lines()]).toEqual([true, [["Removed", `${before}-10`, `${before}-10`]]]);
    // A cover on the last day of this month is told with its end when the month is closed: nothing is missing.
    await cover("ben", plan.id, lastDayOf(month), { endsOn: lastDayOf(month), endReason: "ENDED" });
    await run(() => insurer.closeInsurerMonth(as("desk"), plan.id, { month }));
    expect(await untold()).toBe(false);
    expect((await tenant.hrBenefitInsurerLine.findMany({ where: { userId: who.ana } })).map((l) => l.change).sort()).toEqual(["ADDED", "REMOVED", "REMOVED"]);
  });

  it("never changes a closed month, and puts a correction in the next one", async () => {
    const plan = await makePlan();
    const member = (await child("ana", "=1+1")).family[0]!;
    await enrolled("ana", plan.id, { level: "SELF_CHILDREN", memberIds: [member.id] });
    const closed = await Promise.all([1, 2, 3].map(() => refusal(run(() => insurer.closeInsurerMonth(as("desk"), plan.id, { month })))));
    expect(closed.sort()).toEqual(["HR_BENEFIT_MONTH_CLOSED", "HR_BENEFIT_MONTH_CLOSED", "allowed"]);
    const { files: [file] } = await run(() => insurer.getInsurerFiles(as("desk"), plan.id));
    expect(file).toMatchObject({ month, added: 2, changed: 0, removed: 0 });
    const first = await run(() => insurer.downloadInsurerFile(as("desk"), file!.id));
    expect(first.text).toContain("'=1+1");
    expect(first.text).not.toMatch(/(?:^|,)=1\+1/m);

    // A corrected name of a child, a new name, a member number and a late choice.
    await run(() => familySvc.saveFamilyMember(as("ana"), member.id, { version: member.version, member: { name: "Mina", relation: "CHILD", bornOn: member.bornOn } }));
    await tenant.user.update({ where: { id: who.ana }, data: { name: "Renamed" } });
    await enrolled("ben", plan.id);
    expect((await run(() => insurer.downloadInsurerFile(as("desk"), file!.id))).text).toBe(first.text);
    expect(await refusal(run(() => insurer.previewInsurerFile(as("desk"), plan.id, { month })))).toBe("HR_BENEFIT_MONTH_CLOSED");
    // Next month is not open yet, so the clock moves instead: the file of the month before.
    await tenant.hrBenefitInsurerFile.update({ where: { id: file!.id }, data: { month: addMonths(`${month}-01`, -1).slice(0, 7) } });
    const next = await run(() => insurer.previewInsurerFile(as("desk"), plan.id, { month }));
    expect(next.lines.map((l) => [l[0], l[1], l[2]])).toEqual([["Added", "Benefit ben Test", "Benefit ben Test"], ["Changed", "Renamed", "Renamed"], ["Changed", "Renamed", "Mina"]]);
    expect(await refusal(run(() => insurer.previewInsurerFile(as("desk"), plan.id, { month: nextMonth })))).toBe("HR_BENEFIT_STATE");
    expect(await tenant.auditLog.count({ where: { action: "hr.benefits_insurer_downloaded" } })).toBe(2);
    await tenant.user.update({ where: { id: who.ana }, data: { name: "Benefit ana Test" } });

    // Changed behind the service's back: it is not handed out.
    const [line] = await tenant.hrBenefitInsurerLine.findMany({ where: { fileId: file!.id, position: 0 } });
    await tenant.hrBenefitInsurerLine.delete({ where: { id: line!.id } });
    expect(await refusal(run(() => insurer.downloadInsurerFile(as("desk"), file!.id)))).toBe("HR_BENEFIT_FILE_UNREADABLE");
  });
});

describe("payroll", () => {
  it("gets approved amounts only, apart, and nothing after somebody left or while the module is off", async () => {
    const health = await makePlan();
    const meals = await makePlan({ kind: "ALLOWANCE", name: "Meals", levels: ["SELF"], relations: [], maxCovered: 0 }, { employee: "0", employer: "0", allowance: "75.25" });
    const amounts = (m = month) => run(() => payroll.approvedBenefitAmounts(who.ana, m));
    const waiting = await choose("ana", yes((await mine("ana")).occasions[0]!, health.id));
    expect(await amounts()).toEqual([]);
    await approve(waiting.choices[0]!.id, waiting.choices[0]!.version);
    await enrolled("ana", meals.id);
    expect((await amounts()).map((l) => [l.plan, l.employee, l.employer, l.allowance])).toEqual([["Health basic", "250.50", "1000.00", "0.00"], ["Meals", "0.00", "0.00", "75.25"]]);
    expect(await amounts(addMonths(`${month}-01`, -1).slice(0, 7))).toEqual([]);
    expect(await amounts(nextMonth)).toHaveLength(2);
    await tenant.user.update({ where: { id: who.ana }, data: { lastWorkingDate: new Date(today) } });
    expect([(await amounts()).length, (await amounts(nextMonth)).length]).toEqual([2, 0]);
    off.modules = ["benefits"];
    expect(await amounts()).toEqual([]);
    expect(await refusal(run(() => payroll.assertBenefitExportAllowed(as("desk"))))).toBe("HR_PAYROLL_BENEFITS_FORBIDDEN");
    off.modules = [];
    expect(await refusal(run(() => payroll.assertBenefitExportAllowed(as("hal"))))).toBe("HR_PAYROLL_BENEFITS_FORBIDDEN");
  });
});

describe("two covers of one kind in one month", () => {
  it("are deducted once, for the later one", async () => {
    const plan = await makePlan();
    const before = addMonths(`${month}-01`, -1).slice(0, 7);
    // Ended with a last working day that was taken off the account again; the new one began in the same month.
    await cover("ana", plan.id, addMonths(`${before}-01`, -2), { leftOn: `${before}-05` });
    const next = await cover("ana", plan.id, `${before}-20`);
    const other = await cover("ana", plan.id, `${before}-20`, { slot: "LIFE" });
    expect((await run(() => payroll.approvedBenefitAmounts(who.ana, before))).map((l) => l.enrolmentId)).toEqual([next, other]);
  });
});

describe("leaving, a new key and erasure", () => {
  it("keeps a waiting choice when the last working day is long past, until HR confirms, and tells the person", async () => {
    const plan = await makePlan({ kind: "LIFE", needsNominees: true });
    const member = (await child("ana")).family[0]!;
    const send = async () => (await choose("ana", yes((await mine("ana")).occasions[0]!, plan.id, { level: "SELF_CHILDREN", memberIds: [member.id], nominees: [nominee()] }))).choices[0]!.id;
    const kept = async (id: string) => [(await stored(id)).status, await tenant.hrBenefitCovered.count({ where: { enrolmentId: id } }), await tenant.hrBenefitNominee.count({ where: { enrolmentId: id } })];
    const heard = () => sent.list.filter((n) => n.userId === who.ana && n.title === "Benefits choice taken back").length;
    const id = await send();
    const last = addDays(today, -400);
    await account("ana", last);
    await run(() => runHrBenefits());
    expect([await kept(id), heard()]).toEqual([["SUBMITTED", 1, 1], 0]);
    expect((await run(() => leaving.getBenefitAttention(as("desk")))).rows).toMatchObject([{ person: { id: who.ana }, reason: "LEFT_EARLIER", lastWorkingDay: last, covers: [{ id, status: "SUBMITTED" }] }]);
    expect(told().map((n) => n.userId).sort()).toEqual([who.desk, who.desk2].sort());
    // A slip: with the right day nothing has happened.
    await account("ana", null);
    await run(() => runHrBenefits());
    expect([await kept(id), (await run(() => leaving.getBenefitAttention(as("desk")))).total]).toEqual([["SUBMITTED", 1, 1], 0]);
    await account("ana", last);
    expect((await run(() => leaving.confirmLeaver(as("desk"), who.ana, { lastWorkingDay: last }))).total).toBe(0);
    expect([await kept(id), heard()]).toEqual([["WITHDRAWN", 0, 0], 1]);
    // A day that has just passed needs nobody.
    await account("ana", null);
    const second = await send();
    await account("ana", addDays(today, -1));
    await run(() => runHrBenefits());
    expect([await kept(second), heard()]).toEqual([["WITHDRAWN", 0, 0], 2]);
  });

  it("ends cover with the last working day and takes back what waits", async () => {
    const [health, life] = [await makePlan(), await makePlan({ kind: "ACCIDENT", name: "Accident" })];
    const { id } = await enrolled("ana", health.id);
    await choose("ana", yes((await mine("ana")).occasions[0]!, life.id));
    expect(await run(() => endCoverOfLeavers())).toBe(0);
    const last = addDays(today, 3);
    await account("ana", last, "INACTIVE");
    const after = new Date(Date.now() + 5 * 86_400_000);
    expect(await run(() => endCoverOfLeavers(after))).toBe(1);
    expect(await run(() => endCoverOfLeavers(after))).toBe(0);
    expect(await stored(id)).toMatchObject({ endsOn: null, leftOn: last, leftFinal: false });
    expect(await tenant.hrBenefitEnrolment.count({ where: { status: "WITHDRAWN", openKey: null } })).toBe(1);
    // The day moves later: cover runs again, at once and for good.
    await account("ana", addDays(today, 30));
    expect((await mine("ana")).choices.find((c) => c.id === id)).toMatchObject({ endsOn: addDays(today, 30), endReason: "LEFT" });
    expect(await run(() => endCoverOfLeavers(after))).toBe(1);
    expect(await stored(id)).toMatchObject({ endsOn: null, leftOn: null });
    expect(await tenant.auditLog.count({ where: { action: "hr.benefits_cover_extended", entityId: who.ana } })).toBe(1);
  });

  it("never ends cover by itself without a last working day, and puts the person on the list of HR once", async () => {
    const plan = await makePlan();
    const id = await cover("ana", plan.id, addDays(today, -60));
    await account("ana", null, "INACTIVE");
    const month2 = new Date(Date.now() + 60 * 86_400_000);
    for (const now of [new Date(), month2]) await run(() => runHrBenefits(now));
    expect(await stored(id)).toMatchObject({ endsOn: null, leftOn: null, status: "APPROVED" });
    expect((await run(() => payroll.approvedBenefitAmounts(who.ana, month))).length).toBe(1);
    // Everybody who runs benefits, once, without a name.
    expect(told().map((n) => n.userId).sort()).toEqual([who.desk, who.desk2].sort());
    expect(JSON.stringify(sent.list)).not.toContain("Benefit ana Test");
    const list = await run(() => leaving.getBenefitAttention(as("desk")));
    expect(list).toMatchObject({ total: 1, rows: [{ person: { id: who.ana }, reason: "NO_LAST_DAY", lastWorkingDay: null, covers: [{ id }] }] });
    for (const key of ["mia", "hal", "ana"] as const) expect(await refusal(run(() => leaving.getBenefitAttention(as(key))))).toBe("HR_FORBIDDEN");
    // Back at work: off the list, and told of anew the next time.
    await account("ana", null);
    await run(() => runHrBenefits());
    expect((await run(() => leaving.getBenefitAttention(as("desk")))).total).toBe(0);
    await tenant.user.update({ where: { id: who.ana }, data: { deletedAt: new Date() } });
    await run(() => runHrBenefits());
    expect(told()).toHaveLength(4);
    await tenant.user.update({ where: { id: who.ana }, data: { deletedAt: null } });
  });

  it("does not write old ends all at once when the module comes back: HR looks at each", async () => {
    const plan = await makePlan();
    const last = addDays(today, -40);
    const ids = [await cover("ana", plan.id, addDays(today, -90)), await cover("ben", plan.id, addDays(today, -90))];
    for (const key of ["ana", "ben"] as const) await account(key, last, "INACTIVE");
    await run(() => runHrBenefits());
    for (const id of ids) expect(await stored(id)).toMatchObject({ leftOn: null, version: 1 });
    // One notice each, whatever the number of people.
    expect(told()).toHaveLength(2);
    expect(sent.list[0]!.body).toContain("2 people");
    expect(await refusal(run(() => leaving.confirmLeaver(as("desk"), who.ana, { lastWorkingDay: addDays(today, -39) })))).toBe("HR_BENEFIT_CHANGED");
    expect(await refusal(run(() => leaving.confirmLeaver(as("hal"), who.ana, { lastWorkingDay: last })))).toBe("HR_FORBIDDEN");
    const list = await run(() => leaving.confirmLeaver(as("desk"), who.ana, { lastWorkingDay: last }));
    expect(list.rows.map((r) => [r.person.id, r.reason])).toEqual([[who.ben, "LEFT_EARLIER"]]);
    expect(await stored(ids[0]!)).toMatchObject({ leftOn: last });
    expect(await stored(ids[1]!)).toMatchObject({ leftOn: null });
  });

  it("lets HR take back an end that came with leaving, in the log, and keeps it when somebody comes back", async () => {
    const plan = await makePlan();
    const id = await cover("ana", plan.id, addDays(today, -60));
    await account("ana", addDays(today, -2), "INACTIVE");
    await run(() => endCoverOfLeavers());
    const seen = () => run(() => choices.getBenefitChoice(as("desk"), id));
    expect(await seen()).toMatchObject({ endsOn: addDays(today, -2), endReason: "LEFT", can: { undoEnd: false } });
    const undo = async (by: Who = "desk") => run(async () => choices.undoBenefitEnd(as(by), id, { version: (await stored(id)).version }));
    expect(await refusal(undo())).toBe("HR_BENEFIT_STATE");
    // The day is taken away and they work here again: the end stays until HR says otherwise, also with a new last day far ahead.
    await account("ana", null);
    await run(() => endCoverOfLeavers());
    await account("ana", addDays(today, 90));
    await run(() => endCoverOfLeavers());
    expect(await seen()).toMatchObject({ endsOn: addDays(today, -2), can: { undoEnd: true } });
    expect(await refusal(undo("hal"))).toBe("HR_FORBIDDEN");
    expect(await undo()).toMatchObject({ endsOn: addDays(today, 90), can: { undoEnd: false } });
    expect(await tenant.auditLog.count({ where: { action: "hr.benefits_cover_end_undone", actorId: who.desk, entityId: id } })).toBe(1);
  });

  it("warns before an erasure while an insurer takes the person for covered", async () => {
    const plan = await makePlan();
    const id = await cover("ana", plan.id, addDays(today, -60));
    const untold = () => run(() => insurer.isInsurerUntold(tenant, who.ana, today));
    expect(await untold()).toBe(false);
    await run(() => insurer.closeInsurerMonth(as("desk"), plan.id, { month: addMonths(`${month}-01`, -1).slice(0, 7) }));
    expect(await untold()).toBe(true);
    await account("ana", addDays(today, -1), "INACTIVE");
    expect(await untold()).toBe(true);
    await run(() => insurer.closeInsurerMonth(as("desk"), plan.id, { month }));
    expect(await untold()).toBe(false);
    expect(await stored(id)).toMatchObject({ leftOn: null });
  });

  it("leaves nothing of a person who is erased, and moves every sealed value to a new key", async () => {
    const plan = await makePlan({ kind: "LIFE", needsNominees: true });
    for (const key of ["ana", "ben"] as const) {
      await run(() => familySvc.reportLifeEvent(as(key), { kind: "BIRTH", happenedOn: today }));
      const member = (await child(key)).family[0]!;
      const done = await enrolled(key, plan.id, { level: "SELF_CHILDREN", memberIds: [member.id], nominees: [nominee()] });
      const card = await run(() => choices.saveBenefitCard(as("desk"), done.id, { version: done.version, memberNumber: `N-${key}` }));
      await run(() => files.uploadCard(as("desk"), done.id, { version: card.version }, { buffer: Buffer.from(PDF), originalName: "card.pdf" }));
    }
    await run(() => insurer.closeInsurerMonth(as("desk"), plan.id, { month }));
    // Somebody else: held for HR, so that both other sealed values of a member are there.
    const [benChild] = (await mine("ben")).family;
    await run(() => familySvc.saveFamilyMember(as("ben"), benChild!.id, { version: benChild!.version, member: { name: "Noor Hidden", relation: "CHILD", bornOn: addDays(today, -100) } }));

    expect((await run(() => subject.benefitsForExport("self", as("ana"), who.ana))).sections.benefits).toEqual([expect.objectContaining({ covered: "Mina Hidden", memberNumber: "N-ana", card: "card.pdf" })]);
    expect((await run(() => subject.benefitsForExport("hr", as("hal"), who.ana)))).toMatchObject({ sections: { benefits: [], benefitFamily: [], benefitInsurer: [] }, note: expect.any(String) });
    await run(async () => tenant.$transaction(async (tx) => subject.eraseBenefitsTx(tx, await subject.benefitEraseItems(tx, who.ana), new Date())));
    for (const model of ["hrBenefitEnrolment", "hrBenefitFamilyMember", "hrBenefitEvent", "hrBenefitCovered", "hrBenefitNominee"] as const) {
      const count = (userId: string) => (tenant[model] as unknown as { count: (a: object) => Promise<number> }).count({ where: { userId } });
      expect([await count(who.ana), await count(who.ben)], model).toEqual([0, 1]);
    }
    expect(await tenant.hrBenefitInsurerLine.count({ where: { userId: who.ana, detailsEnc: { not: null } } })).toBe(0);
    const { files: [file] } = await run(() => insurer.getInsurerFiles(as("desk"), plan.id));
    expect(file).toMatchObject({ added: 4, erased: 2 });
    const { text } = await run(() => insurer.downloadInsurerFile(as("desk"), file!.id));
    expect(text.match(/Erased,Erased/g)).toHaveLength(2);
    expect(text).not.toContain("Benefit ana Test");
    await run(() => sweepShreddedBenefitFiles());
    expect(await tenant.hrBenefitFile.count({ where: { userId: who.ana } })).toBe(0);

    // The other person stays.
    const NEW = `v9:${randomBytes(32).toString("hex")}`;
    const both = `${process.env.HR_DATA_KEYS},${NEW}`;
    // Only these tables: other test files leave rows of other workspaces here, and one of those refuses the whole run.
    const columns = HR_CIPHER_COLUMNS.filter((c) => c.table.startsWith("HrBenefit"));
    const rekey = async (raw: string) => {
      const report = await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 2, ring: parseHrKeyRing(raw)!, columns }));
      expect(report.refused).toBeNull();
      expect(report.columns.map((c) => [c.table, c.column, c.failed, c.raced, c.verifyFailed])).toEqual(columns.map((c) => [c.table, c.column, 0, 0, 0]));
      return report.columns;
    };
    const moved = await rekey(both);
    expect(moved.map((c) => `${c.table}.${c.column}`).sort()).toEqual(["HrBenefitEnrolment.memberNumberEnc", "HrBenefitEvent.detailsEnc", "HrBenefitFamilyMember.agreedEnc", "HrBenefitFamilyMember.detailsEnc", "HrBenefitFamilyMember.pendingEnc", "HrBenefitFile.dataKeyEnc", "HrBenefitFile.nameEnc", "HrBenefitInsurerLine.detailsEnc", "HrBenefitNominee.detailsEnc"]);
    // Every row needs the new key only.
    for (const c of await rekey(NEW)) expect([c.table, c.column, c.byVersion, c.unknown]).toEqual([c.table, c.column, { v9: expect.any(Number) }, 0]);
  });
});
