/**
 * The training register against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only. What only a real
 * database can prove: one open course for each person, the last seat, rules that reach newcomers, reminders, renewal, and who sees what.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import type { HrTrainingCourseInput } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string; link: string }> }));
/** `before`: what happens just before a message goes out; it may throw. */
const hook = vi.hoisted(() => ({ before: null as null | ((n: { userId: string; title: string }) => Promise<void>) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async (n: (typeof sent.list)[number]) => { await hook.before?.(n); sent.list.push(n); } }));
const off = vi.hoisted(() => ({ modules: [] as string[] }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({ isHrmsModuleOn: async (module: string) => !off.modules.includes(module), assertHrmsModuleEnabled: async () => undefined, getHrmsStatus: async () => ({ enabled: {}, entitled: {}, documentStorageMb: 50 }) }));
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => undefined }));
vi.mock("../../src/services/storage-quota.service.js", async (original) => ({ ...(await original<object>()), holdStorage: async () => ({ settle: async () => undefined, release: async () => undefined }) }));
/** What runs after an answer is collected, and waited for here. */
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => { later.list.push(p.catch(() => undefined)); } }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { clearModuleRules } = await import("../../src/services/module-access.service.js");
const register = await import("../../src/services/hr-training/register.js");
const mine = await import("../../src/services/hr-training/mine.js");
const files = await import("../../src/services/hr-training/certificates.js");
const records = await import("../../src/services/hr-training/records.js");
const { runHrTraining, sweepShreddedCertificates } = await import("../../src/services/hr-training/sending.js");
const { addDays, trainingToday } = await import("../../src/services/hr-training/core.js");
const subject = await import("../../src/services/hr-training/subject-record.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const DAY = 86_400_000;
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<</Type/Catalog>>\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
let dir = "";
const who = { hr: "", mia: "", ana: "", ben: "", auditor: "", admin: "" };
type Who = keyof typeof who;
const as = (key: Who) => ({ id: who[key], permissions: key === "hr" ? ["hr:view", "hr:manage"] : [], ip: "127.0.0.1" });
const run = async <T>(fn: () => Promise<T>) => {
  const answer = await runInTenant(tenant, fn, ORG, "hr-training-integration");
  await Promise.all(later.list.splice(0));
  return answer;
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code);
const dep = `dep-training-${RUN}`;
const today = trainingToday();

const course = (over: Partial<HrTrainingCourseInput> = {}) => run(() => register.createTrainingCourse(as("hr"), { title: "First aid", summary: "", provider: "", link: "", needsCertificate: false, validMonths: null, selfComplete: true, ...over }));
const give = (courseId: string, keys: Who[], dueOn: string | null = null) => run(() => register.assignTraining(as("hr"), courseId, { kind: "PERSON", ids: keys.map((k) => who[k]), dueOn }));
const own = async (key: Who) => (await run(() => mine.getMyTraining(as(key)))).items;
const session = async (courseId: string, seats: number | null) => {
  const view = await run(() => register.addTrainingSession(as("hr"), courseId, { startsAt: new Date(Date.now() + 5 * DAY).toISOString(), endsAt: new Date(Date.now() + 5 * DAY + 3_600_000).toISOString(), place: "Room 1", seats }));
  return view.sessions[0]!.id;
};
const list = (query: object = {}) => run(() => records.listTrainingRecords(as("hr"), query));

const clear = async () => {
  for (const model of ["hrTrainingCertificate", "hrTrainingRecord", "hrTrainingRule", "hrTrainingSession", "hrTrainingCourse", "hrModuleSettings"] as const) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
};
beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  dir = await mkdtemp(path.join(os.tmpdir(), "hr-training-"));
  setHrDocumentsDirForTests(dir);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  const person = async (key: Who, over: object = {}) => {
    who[key] = (await tenant.user.create({ data: { name: `Course ${key} Test`, email: `hr-training-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get("EMPLOYEE")!, ...over }, select: { id: true } })).id;
  };
  await person("hr", { roleId: roles.get("HR")! });
  await person("mia", { roleId: roles.get("MANAGER")! });
  await person("ana", { managerId: who.mia, department: `Lab ${RUN}` });
  await person("ben", { managerId: who.hr });
  await person("auditor", { accountType: "EXTERNAL", department: `Lab ${RUN}` });
  await person("admin", { roleId: roles.get("ADMIN")! });
  await tenant.hrDepartment.create({ data: { id: dep, name: `Lab ${RUN}`, code: `LB${RUN.slice(-5)}`.toUpperCase(), createdById: who.hr } });
  await tenant.hrOrgText.create({ data: { kind: "DEPARTMENT", text: `Lab ${RUN}`, textKey: `lab ${RUN}`, targetId: dep, isName: true, createdById: who.hr } });
});
beforeEach(async () => {
  hook.before = null;
  await clear();
  sent.list.length = 0;
});
afterAll(async () => {
  const ids = Object.values(who);
  await clear();
  await tenant.hrOrgText.deleteMany({ where: { createdById: who.hr } });
  await tenant.hrDepartment.deleteMany({ where: { createdById: who.hr } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: ids } } });
  await tenant.user.deleteMany({ where: { id: { in: ids } } });
  await putBack();
  await tenant.$disconnect();
  setHrDocumentsDirForTests(null);
  await rm(dir, { recursive: true, force: true });
});

describe("giving a course", () => {
  it("gives it once to each person, to employees only, and says so once", async () => {
    const { id } = await course();
    const both = await Promise.all([give(id, ["ana", "ben"]), give(id, ["ana"])]);
    expect(both.reduce((n, r) => n + r.added, 0)).toBe(2);
    expect(await tenant.hrTrainingRecord.count()).toBe(2);
    expect(sent.list.map((n) => n.userId).sort()).toEqual([who.ana, who.ben].sort());
    expect(await refusal(give(id, ["auditor"]))).toBe("HR_TRAINING_INVALID");
    expect(await refusal(run(() => register.assignTraining(as("mia"), id, { kind: "PERSON", ids: [who.ana], dueOn: null })))).toBe("HR_FORBIDDEN");
  });

  it("reaches newcomers and movers by the department, and keeps what HR took back", async () => {
    const { id } = await course();
    expect(await run(() => register.assignTraining(as("hr"), id, { kind: "DEPARTMENT", ids: [dep], dueDays: 14 }))).toEqual({ added: 1, skipped: 0 });
    expect((await own("ana"))[0]).toMatchObject({ dueOn: addDays(today, 14), state: "TO_DO" });
    expect(await refusal(run(() => register.assignTraining(as("hr"), id, { kind: "DEPARTMENT", ids: [dep], dueDays: 3 })))).toBe("HR_TRAINING_STATE");
    await tenant.user.update({ where: { id: who.ben }, data: { department: `Lab ${RUN}` } });
    await run(() => runHrTraining());
    const [bens] = await own("ben");
    expect(bens).toBeDefined();
    await run(() => register.takeBackTraining(as("hr"), bens!.id, { version: bens!.version }));
    await run(() => runHrTraining());
    expect(await own("ben")).toEqual([]);
    await tenant.user.update({ where: { id: who.ben }, data: { department: null } });
  });
});

describe("sessions", () => {
  it("gives the last seat once, and frees everybody when it is cancelled", async () => {
    const { id } = await course();
    await give(id, ["ana", "ben"]);
    const sessionId = await session(id, 1);
    const [anas, bens] = [(await own("ana"))[0]!, (await own("ben"))[0]!];
    const both = await Promise.all([refusal(run(() => mine.chooseMySession(as("ana"), anas.id, { version: anas.version, sessionId }))), refusal(run(() => mine.chooseMySession(as("ben"), bens.id, { version: bens.version, sessionId })))]);
    expect(both.sort()).toEqual(["HR_TRAINING_STATE", "allowed"]);
    expect(await refusal(run(() => mine.chooseMySession(as("mia"), anas.id, { version: anas.version, sessionId })))).toBe("HR_TRAINING_NOT_FOUND");
    sent.list.length = 0;
    await run(() => register.cancelTrainingSession(as("hr"), sessionId));
    expect(sent.list).toHaveLength(1);
    expect(await tenant.hrTrainingRecord.count({ where: { sessionId: { not: null } } })).toBe(0);
  });
});

describe("certificates", () => {
  it("goes to HR, may come back, is accepted by somebody else, and is opened by the person and HR only", async () => {
    const { id } = await course({ needsCertificate: true, validMonths: 12 });
    await give(id, ["ana"]);
    let [row] = await own("ana");
    expect(await refusal(run(() => mine.finishMyTraining(as("ana"), row!.id, { version: row!.version, completedOn: today })))).toBe("HR_TRAINING_STATE");
    const upload = () => run(() => files.uploadMyCertificate(as("ana"), row!.id, { version: row!.version, completedOn: today, expiresOn: null }, { buffer: Buffer.from(PDF), originalName: "aid.pdf" }));
    [row] = (await upload()).items;
    expect(row).toMatchObject({ state: "CHECK", certificate: { name: "aid.pdf" } });
    const raw = await tenant.$queryRawUnsafe<{ nameEnc: string }[]>("SELECT nameEnc FROM `HrTrainingCertificate`");
    expect(raw[0]!.nameEnc).not.toContain("aid.pdf");

    await run(() => files.checkTrainingCertificate(as("hr"), row!.id, { decision: "SEND_BACK", version: row!.version, note: "The name is cut off." }));
    [row] = await own("ana");
    expect(row).toMatchObject({ state: "TO_DO", returnNote: "The name is cut off.", certificate: null });
    [row] = (await upload()).items;
    await run(() => files.checkTrainingCertificate(as("hr"), row!.id, { decision: "ACCEPT", version: row!.version }));
    [row] = await own("ana");
    expect(row).toMatchObject({ state: "DONE", completedOn: today });
    expect(row!.expiresOn! > addDays(today, 360)).toBe(true);

    const fileId = row!.certificate!.id;
    for (const key of ["ana", "hr"] as const) expect((await run(() => files.openTrainingCertificate(as(key), fileId))).bytes.toString()).toContain("%PDF");
    for (const key of ["mia", "ben", "admin"] as const) expect(await refusal(run(() => files.openTrainingCertificate(as(key), fileId)))).toBe("HR_TRAINING_NOT_FOUND");
    // The one that was sent back is gone, bytes and row.
    await run(() => sweepShreddedCertificates());
    expect(await tenant.hrTrainingCertificate.count()).toBe(1);
  });
});

describe("reminders and renewal", () => {
  it("reminds once before the day and once after it, and tells the manager", async () => {
    const { id } = await course();
    await give(id, ["ana"], addDays(today, 5));
    const at = (days: number) => new Date(Date.now() + days * DAY);
    sent.list.length = 0;
    await run(() => runHrTraining(at(1)));
    expect(sent.list).toEqual([]);
    for (const days of [2.5, 3, 5]) await run(() => runHrTraining(at(days)));
    expect(sent.list.map((n) => n.userId)).toEqual([who.ana]);
    for (const days of [6.5, 7, 20]) await run(() => runHrTraining(at(days)));
    expect(sent.list.map((n) => n.userId)).toEqual([who.ana, who.ana, who.mia]);
    expect(sent.list[2]!.link).toBe("/app/team/training");
    // The course and the date: who it is stands on the page.
    expect(sent.list[2]!.body).toContain("First aid");
    expect(JSON.stringify(sent.list[2])).not.toContain("Course ana");
  });

  it("leaves out a manager whose role has lost Team training", async () => {
    const { id } = await course();
    await give(id, ["ana"], addDays(today, 1));
    sent.list.length = 0;
    await tenant.globalNotificationSettings.upsert({ where: { id: "global" }, create: { id: "global", roleModuleDenies: { "training.team": ["MANAGER"] } }, update: { roleModuleDenies: { "training.team": ["MANAGER"] } } });
    await run(async () => clearModuleRules());
    await run(() => runHrTraining(new Date(Date.now() + 3 * DAY)));
    expect(sent.list.map((n) => n.userId)).toEqual([who.ana]);
    await tenant.globalNotificationSettings.update({ where: { id: "global" }, data: { roleModuleDenies: {} } });
    await run(async () => clearModuleRules());
  });

  it("gives the claims back when nothing goes out, and sends each once in the next round", async () => {
    const { id } = await course({ validMonths: 12 });
    await tenant.hrTrainingRecord.deleteMany({});
    hook.before = async () => { throw new Error("away"); };
    await give(id, ["ana"], addDays(today, 5));
    expect((await tenant.hrTrainingRecord.findFirstOrThrow()).toldAt).toBeNull();
    hook.before = null;
    await run(() => runHrTraining());
    await run(() => runHrTraining());
    expect(sent.list.map((n) => n.title)).toEqual(["Training for you: First aid"]);
    const soon = new Date(Date.now() + 3 * DAY);
    hook.before = async () => { throw new Error("away"); };
    await run(() => runHrTraining(soon));
    hook.before = null;
    await run(() => runHrTraining(soon));
    await run(() => runHrTraining(soon));
    expect(sent.list.map((n) => n.title)).toEqual(["Training for you: First aid", "Training due soon: First aid"]);
    await tenant.hrTrainingRecord.updateMany({ data: { status: "DONE", openKey: null, completedOn: new Date("2026-01-10"), expiresOn: new Date(`${addDays(today, 10)}T00:00:00Z`) } });
    hook.before = async () => { throw new Error("away"); };
    await run(() => runHrTraining());
    hook.before = null;
    await run(() => runHrTraining());
    await run(() => runHrTraining());
    expect(sent.list.slice(2)).toEqual([expect.objectContaining({ title: "Your training ends: First aid", body: expect.stringContaining("The course is on your list again.") })]);
    expect(await tenant.hrTrainingRecord.count({ where: { status: "ASSIGNED" } })).toBe(1);
  });

  it("gives the course again when it ends, once", async () => {
    const { id } = await course({ validMonths: 12 });
    await give(id, ["ana"]);
    const [row] = await own("ana");
    await run(() => mine.finishMyTraining(as("ana"), row!.id, { version: row!.version, completedOn: today }));
    const { expiresOn } = (await own("ana"))[0]!;
    await run(() => runHrTraining());
    expect(await tenant.hrTrainingRecord.count()).toBe(1);
    const near = new Date(new Date(`${expiresOn}T12:00:00Z`).getTime() - 20 * DAY);
    await run(() => runHrTraining(near));
    await run(() => runHrTraining(near));
    const rows = await tenant.hrTrainingRecord.findMany({ where: { status: "ASSIGNED" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dueOn!.toISOString().slice(0, 10)).toBe(expiresOn);
  });
});

describe("your own course", () => {
  it("is not marked done by whoever set it up last", async () => {
    const { id, version } = await course();
    await give(id, ["hr", "ana"]);
    const [mineToo] = await own("hr");
    expect(mineToo!.can.finish).toBe(false);
    expect(await refusal(run(() => mine.finishMyTraining(as("hr"), mineToo!.id, { version: mineToo!.version, completedOn: today })))).toBe("HR_TRAINING_STATE");
    expect((await own("ana"))[0]!.can.finish).toBe(true);
    // Once somebody else has changed it, it is a course like any other.
    await tenant.hrTrainingCourse.update({ where: { id }, data: { updatedById: who.admin, version: version + 1 } });
    expect((await own("hr"))[0]!.can.finish).toBe(true);
  });
});

describe("goals next to a course", () => {
  it("follow the rules of Performance and not those of the register", async () => {
    const [cycle, entry] = [randomUUID(), randomUUID()];
    const goal = (title: string) => [{ id: "g1", title }];
    await tenant.hrPerfCycle.create({ data: { id: cycle, name: `Invented ${RUN}`, status: "OPEN", periodStart: "2026-01-01", periodEnd: "2026-12-31", publishOn: "2027-01-31", config: {}, createdById: who.hr } as never });
    await tenant.hrPerfEntry.create({ data: { id: entry, cycleId: cycle, userId: who.ana, reviewerId: who.ben, state: "ACTIVE" } });
    await tenant.hrPerfSheet.create({ data: { entryId: entry, status: "SUBMITTED", submittedAt: new Date(), goals: goal("My draft goal"), sentGoals: goal("My sent goal") } as never });
    try {
      const { id } = await course();
      await give(id, ["ana"]);
      await tenant.hrTrainingRecord.updateMany({ data: { perfEntryId: entry, goalId: "g1" } });
      const teamGoal = async () => (await run(() => mine.getTeamTraining(as("mia")))).items[0]!.goal;
      expect((await own("ana"))[0]!.goal).toMatchObject({ title: "My draft goal" });
      expect((await list()).items[0]!.goal).toMatchObject({ title: "My sent goal" });
      // Mia is Ana's manager, but Ben reviews this entry.
      expect(await teamGoal()).toBeNull();
      await tenant.hrPerfEntry.update({ where: { id: entry }, data: { reviewerId: who.mia } });
      expect(await teamGoal()).toMatchObject({ title: "My sent goal" });
      await tenant.hrPerfSheet.updateMany({ where: { entryId: entry }, data: { submittedAt: null } });
      expect(await teamGoal()).toBeNull();
      off.modules = ["performance"];
      expect((await own("ana"))[0]!.goal).toBeNull();
      expect((await list()).items[0]!.goal).toBeNull();
    } finally {
      off.modules = [];
      await tenant.hrPerfSheet.deleteMany({ where: { entryId: entry } });
      await tenant.hrPerfEntry.deleteMany({ where: { id: entry } });
      await tenant.hrPerfCycle.deleteMany({ where: { id: cycle } });
    }
  });
});

describe("who sees what", () => {
  it("shows a manager their people without files and notes, and the register to HR alone", async () => {
    const { id } = await course({ title: "Fire safety" });
    await give(id, ["ana", "ben"], addDays(today, 30));
    const team = await run(() => mine.getTeamTraining(as("mia")));
    expect(team.items.map((i) => i.person.id)).toEqual([who.ana]);
    expect(team.items[0]).toMatchObject({ certificate: null, can: { finish: false, upload: false, check: false, takeBack: false } });
    expect(team.counts).toEqual({ people: 1, open: 1, overdue: 0, expiring: 0 });
    for (const key of ["mia", "ana", "admin"] as const) {
      expect(await refusal(run(() => records.listTrainingRecords(as(key), {})))).toBe("HR_FORBIDDEN");
      expect(await refusal(run(() => records.exportTrainingRecords(as(key), {})))).toBe("HR_FORBIDDEN");
    }
    expect((await list()).total).toBe(2);
    expect((await list({ departmentId: dep })).items.map((i) => i.person.id)).toEqual([who.ana]);
    expect((await list({ state: "OVERDUE" })).total).toBe(0);
    const { text } = await run(() => records.exportTrainingRecords(as("hr"), { q: "ana" }));
    expect(text).toContain("Course ana Test");
    expect(text).not.toContain("Course ben Test");
    const [entry] = await tenant.auditLog.findMany({ where: { action: "hr.training_exported" } });
    expect(entry!.metadata).toEqual({ filters: ["q"], rows: 1 });
  });
});

it("stands in the person's own export, and goes with them, the certificate first", async () => {
  const { id } = await course({ needsCertificate: true });
  await give(id, ["ana", "ben"]);
  const [row] = await own("ana");
  await run(() => files.uploadMyCertificate(as("ana"), row!.id, { version: row!.version, completedOn: today, expiresOn: null }, { buffer: Buffer.from(PDF), originalName: "aid.pdf" }));
  expect(await run(() => subject.trainingForExport(who.ana))).toEqual([expect.objectContaining({ course: "First aid", certificate: "aid.pdf" })]);
  await run(async () => tenant.$transaction(async (tx) => subject.eraseTrainingTx(tx, await subject.trainingEraseItems(tx, who.ana), new Date())));
  expect(await tenant.hrTrainingRecord.count({ where: { userId: who.ana } })).toBe(0);
  expect(await tenant.hrTrainingRecord.count({ where: { userId: who.ben } })).toBe(1);
  expect((await tenant.hrTrainingCertificate.findFirst({ omit: { dataKeyEnc: false, nameEnc: false } }))).toMatchObject({ dataKeyEnc: null, nameEnc: null });
});
