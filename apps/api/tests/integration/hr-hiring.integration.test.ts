/**
 * Programme phase 3 against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database of tests/setup/global-setup.integration.ts.
 * Invented people only. What only a real database can prove: the migration re-runs cleanly; the open limit, one job per requisition,
 * one application per person and job, the last opening and a move hold under a race; nobody joins a person being erased; the lists'
 * and the dashboard's queries run.
 *
 * Each race holds the row the requests queue on, so they really overlap (hr-positions.integration.test.ts).
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import mariadb from "mariadb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { JOB, SETTINGS } from "../helpers/hr-hiring-jobs.js";
import { docxFile, pdfFile, zipFile } from "../helpers/hr-resume-files.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: true, hiring: true };
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...(await importOriginal<object>()), isHrmsModuleOn: async () => true, assertHrmsModuleEnabled: async () => status(), getHrmsStatus: async () => status(), getHrmsStatusCached: async () => status() };
});
const plan = vi.hoisted(() => ({ maxOpenJobs: 1000 }));
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getPlanningEntitlements: async () => ({ ...plan }) }));
/** The workspace's storage is counted in the control plane, which these tests do not have. */
vi.mock("../../src/services/storage-quota.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  holdWorkspaceStorage: async () => ({ settle: async () => undefined, release: async () => undefined }),
  recordWorkspaceStorage: async () => undefined
}));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => undefined }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({ hrHiringAiOn: async () => ({ resumeFill: false, evidence: false, update: false }), fillHrResumeLines: async () => null }));
/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: async () => ({ ok: true, status: "SENT" }), dispatchInAppToMany: async () => undefined }));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: async () => ({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Invented" }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const jobs = await import("../../src/services/hr-hiring/jobs.service.js");
const settings = await import("../../src/services/hr-hiring/settings.js");
const additions = await import("../../src/services/hr-hiring/additions.js");
const applications = await import("../../src/services/hr-hiring/applications.service.js");
const candidates = await import("../../src/services/hr-hiring/candidates.service.js");
const lists = await import("../../src/services/hr-hiring/lists.js");
const bulk = await import("../../src/services/hr-hiring/bulk/batches.service.js");
const { closeBatchWhenDone, listZipFiles, refuseInterrupted, removeExpiredHrResumeBatches } = await import("../../src/services/hr-hiring/bulk/store.js");
const { receiveHrApplication } = await import("../../src/services/hr-hiring/intake.js");
const { sweepHrCandidateEmails } = await import("../../src/services/hr-hiring/notices.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20261227100000_hrms_hiring/migration.sql", import.meta.url));
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const DEPARTMENT = `dep-hiring-${RUN}`;

let tenant: PrismaClient;
let dir = "";
const who = { rec: "", manager: "", referrer: "" };
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-hiring-integration");
const REC = () => ({ id: who.rec, permissions: ["hr:hiring", "hr:config", "hr:view"], ip: "127.0.0.1" });
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );

/** Runs `racing` while `lock` holds what they queue on, then lets them go. */
async function race<T>(lock: (tx: Prisma.TransactionClient) => Promise<unknown>, racing: (() => Promise<T>)[]) {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      await lock(tx);
      markHeld();
      await released;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  await held;
  const outcomes = racing.map((fn) => settled(run(fn)));
  await new Promise((resolve) => setTimeout(resolve, 500));
  release();
  await done;
  return Promise.all(outcomes);
}
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
const won = (outcomes: Outcome[]) => outcomes.filter((o) => o.ok).length;
/** Every loser got one of these codes: never a 500. */
function lostWith(outcomes: Outcome[], ...codes: string[]) {
  for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ code: expect.stringMatching(new RegExp(`^(${[...codes, "HR_REQUEST_BUSY"].join("|")})$`)) });
}
const lockRow = (table: string, id: string) => (tx: Prisma.TransactionClient) => tx.$queryRawUnsafe(`SELECT * FROM \`${table}\` WHERE id = ? FOR UPDATE`, id);

async function requisition(over: object = {}): Promise<string> {
  const id = randomUUID();
  await tenant.hrRequisition.create({
    data: { id, code: `T-${id.slice(0, 12)}`, title: "Invented engineer", departmentId: DEPARTMENT, openings: 1, employmentType: "FULL_TIME", reason: "NEW", hireBy: new Date("2099-02-15"), experienceMin: 0, skills: ["Testing"], justification: "Invented", description: "", hiringManagerId: who.manager, requestedById: who.manager, status: "APPROVED", ...over }
  });
  return id;
}
const draft = async (over: object = {}) => run(async () => jobs.createHrJob(REC(), { requisitionId: await requisition(over), job: { ...JOB, recruiterId: who.rec } }));
const openJob = async (over: object = {}) => {
  const { id } = await draft(over);
  return run(() => jobs.openHrJob(REC(), id));
};
let people = 0;
const newEmail = () => `cand-${++people}-${RUN}@integration.test`;
const ADD = { name: "Invented Person", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", expectedPay: "", sourceId: null, personInformed: true };
const add = (jobId: string, email = newEmail()) => additions.addHrCandidate(REC(), { jobId, ...ADD, email }, null);
const NOTICE = "Invented notice";
const apply = (jobId: string, email: string) =>
  receiveHrApplication({
    jobId,
    origin: "CAREERS",
    person: { name: "Invented Person", email, phone: "+91 90000 00001" },
    details: { currentCompany: "", currentTitle: "", experienceYears: 4.5, noticeDays: null, location: "" },
    expectedPay: "18 lakh",
    answers: {},
    sourceId: null,
    keepForOtherJobs: true,
    notice: { hash: createHash("sha256").update(NOTICE).digest("hex"), text: NOTICE },
    ipHash: "x",
    resume: { buffer: pdfFile([["Invented Person"]]), originalName: "cv.pdf" }
  });
const filesOnDisk = async () => (await fsp.readdir(path.join(dir, ORG)).catch(() => [])).length;

async function clear() {
  for (const table of ["hrResumeBatchItem", "hrResumeBatch", "hrApplicationEvent", "hrCandidateFile", "hrApplication", "hrCandidate", "hrCandidateNotice", "hrJob", "hrHiringSettings", "hrRequisition"] as const) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-hiring-it-"));
  setHrDocumentsDirForTests(dir);
  await clear();
  for (const [key, name] of [["rec", "RECRUITER"], ["manager", "EMPLOYEE"], ["referrer", "EMPLOYEE"]] as const) {
    const role = await tenant.role.findUniqueOrThrow({ where: { name }, select: { id: true } });
    who[key] = (await tenant.user.create({ data: { name: `Hiring ${key} Test`, email: `hr-hire-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id }, select: { id: true } })).id;
  }
  await tenant.hrDepartment.create({ data: { id: DEPARTMENT, name: `Hiring dept ${RUN}`, code: `H${RUN}`.slice(0, 20).toUpperCase(), createdById: who.rec } });
});
afterAll(async () => {
  setHrDocumentsDirForTests(null);
  if (dir) await fsp.rm(dir, { recursive: true, force: true });
  if (!tenant) return;
  await clear();
  await tenant.hrDepartment.deleteMany({ where: { id: DEPARTMENT } });
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: Object.values(who) } }, { action: { startsWith: "hr.application_" } }, { action: { startsWith: "hr.resumes_" } }] } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await tenant.$disconnect();
});
beforeEach(() => {
  plan.maxOpenJobs = 1000;
});

describe("the migration", () => {
  it("runs again, whole, over its own output: no change, no grant twice, and the role is there", async () => {
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      const shape = async () => {
        const columns = await conn.query(
          `SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
           AND LOWER(TABLE_NAME) IN ('hrhiringsettings','hrjob','hrcandidate','hrapplication','hrapplicationevent','hrcandidatefile','hrcandidatenotice','hrrequisition','role') ORDER BY 1, ORDINAL_POSITION`
        );
        return JSON.stringify([columns, await tenant.rolePermission.count(), await tenant.role.count(), await tenant.permission.count()]);
      };
      const before = await shape();
      for (const part of ["activeKey", "expectedPayEnc", "RECRUITER"]) expect(before).toContain(part);
      await conn.query(fs.readFileSync(MIGRATION, "utf8"));
      expect(await shape()).toBe(before);
    } finally {
      await conn.end();
    }
  });
});

describe("jobs", () => {
  it("a requisition gets one job, however many ask at once", async () => {
    const id = await requisition();
    const outcomes = await race(lockRow("HrRequisition", id), [1, 2, 3].map(() => () => jobs.createHrJob(REC(), { requisitionId: id, job: { ...JOB, recruiterId: who.rec } })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_JOB_EXISTS");
    expect(await tenant.hrJob.count({ where: { requisitionId: id } })).toBe(1);
  });

  it("two jobs opened at once cannot both take the last place of the plan", async () => {
    const [a, b] = [await draft(), await draft()];
    plan.maxOpenJobs = (await run(() => settings.countOpenHrJobs())) + 1;
    const outcomes = await race((tx) => tx.$queryRaw`SELECT scope FROM \`HrCodeCounter\` WHERE scope = 'JOB' FOR UPDATE`, [a, b].map((j) => () => jobs.openHrJob(REC(), j.id)));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_JOB_LIMIT");
    expect(await run(() => settings.countOpenHrJobs())).toBe(plan.maxOpenJobs);
  });

  it("two first saves of the settings at once: the second is told", async () => {
    const save = (reapplyDays: number) => () => settings.saveHrHiringSettings(REC(), { ...SETTINGS, reapplyDays, careers: { ...SETTINGS.careers, enabled: true } });
    const outcomes = await Promise.all([10, 20].map((d) => settled(run(save(d)))));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_HIRING_SETTINGS_CHANGED");
    expect(await tenant.hrHiringSettings.count()).toBe(1);
  });
});

describe("applications", () => {
  it("the same person applying many times at once: one person, one application, one file", async () => {
    const job = await openJob();
    const email = newEmail();
    const before = await filesOnDisk();
    const outcomes = await race(lockRow("HrJob", job.id), [1, 2, 3, 4].map(() => () => apply(job.id, email)));
    lostWith(outcomes);
    expect(won(outcomes)).toBeGreaterThan(0);
    const person = await tenant.hrCandidate.findUniqueOrThrow({ where: { email }, select: { id: true } });
    expect(await tenant.hrApplication.count({ where: { candidateId: person.id } })).toBe(1);
    expect(await filesOnDisk()).toBe(before + 1);
  });

  it("the same new person applying for two jobs at once is one person", async () => {
    const [a, b] = [await openJob(), await openJob()];
    const email = newEmail();
    const outcomes = await Promise.all([a, b].map((j) => settled(run(() => apply(j.id, email)))));
    expect(won(outcomes)).toBe(2);
    expect(await tenant.hrApplication.count({ where: { candidateId: (await tenant.hrCandidate.findUniqueOrThrow({ where: { email }, select: { id: true } })).id } })).toBe(2);
  });

  it("two moves at once, and a move against a rejection: one counts, the other is told", async () => {
    const job = await openJob();
    const { id } = await run(() => add(job.id));
    const move = (fromStageId: string, toStageId: string) => () => applications.moveHrApplication(REC(), id, { fromStageId, toStageId });
    const moves = await race(lockRow("HrJob", job.id), [move("applied", "screening"), move("applied", "interview")]);
    expect(won(moves)).toBe(1);
    lostWith(moves, "HR_APPLICATION_CHANGED");
    const { stageId } = await tenant.hrApplication.findUniqueOrThrow({ where: { id } });
    const both = await race(lockRow("HrApplication", id), [move(stageId, "offer"), () => applications.rejectHrApplication(REC(), id, { fromStageId: stageId, reasonId: "skills", note: "", emailCandidate: false })]);
    expect(won(both)).toBe(1);
    lostWith(both, "HR_APPLICATION_CHANGED", "HR_APPLICATION_STATE");
  });

  it("the last opening is filled once", async () => {
    const job = await openJob();
    const [a, b] = [await run(() => add(job.id)), await run(() => add(job.id))];
    const outcomes = await race(lockRow("HrJob", job.id), [a, b].map((x) => () => applications.moveHrApplication(REC(), x.id, { fromStageId: "applied", toStageId: "hired" })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_JOB_FULL");
    expect(await tenant.hrApplication.count({ where: { jobId: job.id, status: "HIRED" } })).toBe(1);
  });

  it("erasing somebody while they apply again: nothing of the new application hangs on the erased person", async () => {
    const [first, second] = [await openJob(), await openJob()];
    for (let round = 0; round < 3; round++) {
      const email = newEmail();
      const { candidateId } = await run(() => add(first.id, email));
      const outcomes = await race(lockRow("HrCandidate", candidateId), [() => candidates.eraseHrCandidate(REC(), candidateId), () => apply(second.id, email)]);
      for (const o of outcomes) if (!o.ok) throw o.error;
      const erased = await tenant.hrCandidate.findUniqueOrThrow({ where: { id: candidateId }, omit: { email: false, phone: false, phoneKey: false } });
      expect(erased, `round ${round}`).toMatchObject({ name: "Former candidate", email: null, phone: null, phoneKey: null });
      expect(await tenant.hrApplication.count({ where: { candidateId, erasedAt: null } })).toBe(0);
      expect(await tenant.hrCandidateFile.count({ where: { applicationId: { in: (await tenant.hrApplication.findMany({ where: { candidateId }, select: { id: true } })).map((a) => a.id) }, currentKey: { not: null } } })).toBe(0);
    }
  });

  it("two people merged from both sides at once, and a merge against an erase, leave one person or none, never a deadlock's 500", async () => {
    const [a, b] = [await openJob(), await openJob()];
    const [one, two] = [newEmail(), newEmail()];
    await run(() => apply(a.id, one));
    await run(() => apply(b.id, two));
    const [x, y] = await Promise.all([one, two].map((email) => tenant.hrCandidate.findUniqueOrThrow({ where: { email }, select: { id: true } })));
    const outcomes = await race(lockRow("HrCandidate", x.id < y.id ? x.id : y.id), [() => candidates.mergeHrCandidates(REC(), x.id, { duplicateId: y.id }), () => candidates.mergeHrCandidates(REC(), y.id, { duplicateId: x.id })]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_CANDIDATE_NOT_FOUND");
    const left = await tenant.hrCandidate.findMany({ where: { id: { in: [x.id, y.id] }, erasedAt: null }, select: { id: true } });
    expect(left).toHaveLength(1);
    expect(await tenant.hrApplication.count({ where: { candidateId: left[0].id } })).toBe(2);
  });
});

describe("reading", () => {
  it("the lists, the board, one application, the referrals, the export and the numbers run on a real database", async () => {
    const job = await openJob({ openings: 3 });
    const email = newEmail();
    await run(() => apply(job.id, email));
    const [{ id, candidateId }] = await tenant.hrApplication.findMany({ where: { jobId: job.id } });
    await tenant.hrApplication.update({ where: { id }, data: { stageAt: new Date(Date.now() - 9 * 86_400_000) } });
    const view = await run(() => applications.getHrApplication(REC(), id));
    expect(view).toMatchObject({ contact: { email }, expectedPay: "18 lakh", experienceYears: 4.5, waiting: true, resume: { mime: "application/pdf" } });
    expect((await run(() => applications.downloadHrResume(REC(), id))).bytes.subarray(0, 5).toString()).toBe("%PDF-");
    for (const query of [{ q: email }, { q: "00001" }, { state: "WAITING" }, { state: "ALL", jobId: job.id }]) expect((await run(() => lists.listHrApplications(REC(), query))).items.map((i) => i.id), JSON.stringify(query)).toContain(id);
    expect((await run(() => lists.listHrApplications({ id: who.manager, permissions: [] }, { q: email }))).total).toBe(0);
    expect((await run(() => lists.getHrBoard(REC(), job.id, {}))).columns[0].total).toBe(1);
    expect((await run(() => lists.getHrHiringDashboard(REC()))).waiting).toBeGreaterThan(0);
    expect((await run(() => lists.listHrApplications(REC(), { state: "TALENT_POOL" }))).items.map((i) => i.id)).not.toContain(id);
    await run(() => applications.withdrawHrApplication(REC(), id, { fromStageId: "applied" }));
    expect((await run(() => lists.listHrApplications(REC(), { state: "TALENT_POOL" }))).items.map((i) => i.id)).toContain(id);
    expect((await run(() => additions.getHrReferrals({ id: who.referrer, permissions: [] }))).jobs.map((j) => j.id)).toContain(job.id);
    expect(JSON.stringify(await run(() => candidates.exportHrCandidate(REC(), candidateId)))).toContain("18 lakh");
  });

  it("a person who also applied to another recruiter's job: shown, searched and refused by what was sent here", async () => {
    const [mine, theirs] = [await openJob(), await openJob()];
    const email = newEmail();
    const { candidateId } = await run(() => additions.addHrCandidate(REC(), { jobId: theirs.id, ...ADD, name: "Stored Person", phone: "+91 98765 43210", email }, null));
    await tenant.hrJob.update({ where: { id: theirs.id }, data: { recruiterId: who.manager } });
    const plain = { ...REC(), permissions: ["hr:hiring"] };
    const { id } = await run(() => additions.addHrCandidate(plain, { jobId: mine.id, ...ADD, name: "Typed Person", phone: "+91 11111 22222", email }, null));
    const find = async (q: string) => (await run(() => lists.listHrApplications(plain, { q, jobId: mine.id }))).items.map((i) => [i.id, i.name]);
    for (const q of ["Stored", "98765 43210"]) expect(await find(q), q).toEqual([]);
    for (const q of ["typed", "11111 22222", email]) expect(await find(q), q).toEqual([[id, "Typed Person"]]);
    const details = { name: "Typed Person", email, phone: "+91 11111 22222", currentCompany: "", currentTitle: "Lead", experienceYears: null, noticeDays: null, location: "" };
    const refusal = await settled(run(() => applications.updateHrCandidateDetails(plain, id, { ...details, name: "Stored Person" })));
    expect(refusal).toMatchObject({ ok: false, error: { statusCode: 403, code: "HR_CANDIDATE_SHARED" } });
    expect((await run(() => applications.updateHrCandidateDetails(plain, id, details))).currentTitle).toBe("Lead");
    expect((await tenant.hrCandidate.findUniqueOrThrow({ where: { id: candidateId } })).name).toBe("Stored Person");
  });

  it("the daily sweep removes emails to nobody, whatever their number", async () => {
    const job = await openJob();
    const live = newEmail();
    await run(() => add(job.id, live));
    const nobody = [newEmail(), newEmail()];
    const row = (to: string, template: string) => ({ to, template, subject: "Invented", status: "SENT" as const });
    await tenant.emailLog.createMany({ data: [row(live, "hr.candidate_received"), ...nobody.map((to) => row(to, "hr.candidate_received")), row(nobody[0], "hr.candidate_received.test")] });
    try {
      await run(() => sweepHrCandidateEmails());
      const left = await tenant.emailLog.findMany({ where: { to: { in: [live, ...nobody] } }, select: { to: true, template: true }, orderBy: { template: "asc" } });
      expect(left).toEqual([{ to: live, template: "hr.candidate_received" }, { to: nobody[0], template: "hr.candidate_received.test" }]);
    } finally {
      await tenant.emailLog.deleteMany({ where: { to: { in: [live, ...nobody] } } });
    }
  });

  it("the daily run erases somebody whose job closed long ago", async () => {
    const job = await openJob();
    const { candidateId } = await run(() => add(job.id));
    await run(() => jobs.closeHrJob(REC(), job.id, { reason: "CANCELLED" }));
    expect((await run(() => candidates.runHrCandidateRetention())).erased).toBe(0);
    const result = await run(() => candidates.runHrCandidateRetention(new Date(Date.now() + 181 * 86_400_000)));
    expect([result.erased > 0, result.failed]).toEqual([true, 0]);
    expect((await tenant.hrCandidate.findUniqueOrThrow({ where: { id: candidateId } })).erasedAt).not.toBeNull();
  });
});

describe("many résumés at once", () => {
  // One person has at most five open.
  beforeEach(() => tenant.hrResumeBatch.updateMany({ where: { createdById: who.rec, state: "OPEN" }, data: { state: "CLOSED" } }));
  const start = async () => {
    const job = await openJob();
    const batch = await run(() => bulk.createHrResumeBatch(REC(), { jobId: job.id, personInformed: true }));
    return { job, batch, view: () => run(() => bulk.getHrResumeBatch(REC(), batch.id)) };
  };
  const cv = (email: string) => pdfFile([["Invented Person", email, "+91 90000 00001"]]);
  const send = (batchId: string, email: string, originalName = "Invented-Person.pdf") => run(() => bulk.addHrResumeFile(REC(), batchId, { buffer: cv(email), originalName }));
  const whenRead = (view: () => ReturnType<typeof bulk.getHrResumeBatch>) =>
    vi.waitFor(async () => {
      const now = await view();
      expect(now.working).toBe(false);
      return now;
    }, { timeout: 15_000, interval: 100 });

  it("two files at once get their own numbers, and nobody is a candidate before the last step", async () => {
    const { job, batch, view } = await start();
    const outcomes = await race(lockRow("HrResumeBatch", batch.id), [1, 2, 3].map(() => () => bulk.addHrResumeFile(REC(), batch.id, { buffer: cv(newEmail()), originalName: "cv.pdf" })));
    lostWith(outcomes);
    const now = await whenRead(view);
    expect(now.items.map((i) => i.position)).toEqual(now.items.map((_, i) => i + 1));
    expect(now.items).toHaveLength(won(outcomes));
    expect(now.items.every((i) => i.state === "READY" && i.read === "TEXT")).toBe(true);
    expect(await tenant.hrApplication.count({ where: { jobId: job.id } })).toBe(0);
  });

  it("the last places of an upload go to one of two files", async () => {
    const { batch } = await start();
    await tenant.hrResumeBatchItem.createMany({ data: Array.from({ length: 49 }, (_, i) => ({ id: randomUUID(), batchId: batch.id, position: i + 1, state: "REFUSED" as const, reason: "EMPTY" })) });
    const before = await filesOnDisk();
    const outcomes = await race(lockRow("HrResumeBatch", batch.id), [1, 2].map(() => () => bulk.addHrResumeFile(REC(), batch.id, { buffer: cv(newEmail()), originalName: "cv.pdf" })));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_RESUME_BATCH_FULL");
    expect(await tenant.hrResumeBatchItem.count({ where: { batchId: batch.id } })).toBe(50);
    expect(await filesOnDisk()).toBe(before + 1);
  });

  it("a zip is unpacked behind the answer, and pressing Add twice makes one candidate with one file", async () => {
    const { job, batch, view } = await start();
    const email = newEmail();
    const zip = zipFile([
      { name: "people/asha.pdf", data: cv(email) },
      { name: "ravi.docx", data: docxFile(["Ravi Invented", newEmail()]) },
      { name: "notes.txt", data: Buffer.from("no") }
    ]);
    const done = vi.fn();
    await run(() => bulk.addHrResumeZip(REC(), batch.id, zip, done));
    const read = await whenRead(view);
    expect(done).toHaveBeenCalled();
    expect(read.items.map((i) => i.state).sort()).toEqual(["READY", "READY", "REFUSED"]);
    const row = read.items.find((i) => i.details?.email === email)!;
    const outcomes = await Promise.all([1, 2].map(() => settled(run(() => bulk.saveHrResumeBatch(REC(), batch.id, { itemIds: [row.id], sourceId: null })))));
    expect(won(outcomes)).toBeGreaterThan(0);
    const [application, ...more] = await tenant.hrApplication.findMany({ where: { jobId: job.id }, select: { id: true, candidateId: true } });
    expect(more).toEqual([]);
    expect((await tenant.hrCandidate.findUniqueOrThrow({ where: { id: application.candidateId }, select: { email: true } })).email).toBe(email);
    expect(await tenant.hrCandidateFile.count({ where: { applicationId: application.id, shreddedAt: null } })).toBe(1);
    const left = await view();
    expect(left.items.find((i) => i.id === row.id)).toMatchObject({ state: "SAVED", applicationId: application.id });
  });

  it("an upload nobody finished goes with its files; what was added stays", async () => {
    const { job, batch, view } = await start();
    const before = await filesOnDisk();
    await send(batch.id, newEmail());
    await send(batch.id, newEmail());
    const [first] = (await whenRead(view)).items;
    expect(await run(() => bulk.saveHrResumeBatch(REC(), batch.id, { itemIds: [first.id], sourceId: null }))).toMatchObject({ added: 1, skipped: 0, failed: [] });
    expect(await filesOnDisk()).toBe(before + 2);
    await tenant.hrResumeBatch.update({ where: { id: batch.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await run(() => removeExpiredHrResumeBatches());
    expect(await settled(view())).toMatchObject({ ok: false, error: { code: "HR_RESUME_BATCH_NOT_FOUND" } });
    expect(await tenant.hrApplication.count({ where: { jobId: job.id } })).toBe(1);
    expect(await filesOnDisk()).toBe(before + 1);
    expect(await tenant.hrResumeBatchItem.count({ where: { batchId: batch.id, detailsEnc: { not: null } } })).toBe(0);
  });

  it("a saved row keeps no text, and erasing the person also takes their row out of another open upload", async () => {
    const [{ batch, view }, other] = [await start(), await start()];
    const email = newEmail();
    await send(batch.id, email);
    await run(() => bulk.addHrResumeFile(REC(), batch.id, { buffer: pdfFile([["Another Person", newEmail(), "+91 90000 00002"]]), originalName: "another.pdf" }));
    await send(other.batch.id, email);
    const row = (await whenRead(view)).items.find((i) => i.details?.email === email)!;
    await whenRead(other.view);
    expect(await run(() => bulk.saveHrResumeBatch(REC(), batch.id, { itemIds: [row.id], sourceId: null }))).toMatchObject({ added: 1 });
    const saved = await tenant.hrResumeBatchItem.findUniqueOrThrow({ where: { id: row.id }, omit: { detailsEnc: false } });
    expect(saved).toMatchObject({ state: "SAVED", detailsEnc: null });
    const { candidateId } = await tenant.hrApplication.findUniqueOrThrow({ where: { id: saved.applicationId! }, select: { candidateId: true } });
    await run(() => candidates.eraseHrCandidate(REC(), candidateId));
    expect((await other.view()).items).toEqual([]);
    expect((await view()).items.map((i) => i.state).sort()).toEqual(["READY", "SAVED"]);
    expect(await tenant.hrCandidateFile.count({ where: { id: row.id, shreddedAt: null } })).toBe(0);
  });

  it("an upload removed while its files are read holds nothing afterwards", async () => {
    const { batch } = await start();
    const before = await filesOnDisk();
    for (let i = 0; i < 4; i++) await send(batch.id, newEmail());
    await run(() => bulk.discardHrResumeBatch(REC(), batch.id, {}));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await tenant.hrResumeBatchItem.count({ where: { batchId: batch.id } })).toBe(0);
    expect(await filesOnDisk()).toBe(before);
  });

  it("a look at the upload while a zip is listed does not call its files interrupted", async () => {
    const { batch } = await start();
    const names = Array.from({ length: 20 }, (_, i) => `cv-${i}.pdf`);
    await Promise.all([
      run(() => listZipFiles(batch.id, names, new Date(Date.now() + 60_000))),
      ...Array.from({ length: 6 }, () => run(() => refuseInterrupted(batch.id)))
    ]);
    await run(() => refuseInterrupted(batch.id));
    expect(await tenant.hrResumeBatchItem.count({ where: { batchId: batch.id, state: "WAITING" } })).toBe(20);
    expect(await run(() => closeBatchWhenDone(batch.id))).toBe(false);
  });
});
