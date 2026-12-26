/**
 * Programme phase 4 (Interviews and offers) against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only.
 * What only a real database can prove (plan D28): the migration re-runs cleanly; one interview per round, one offer per application and
 * person, one answer, one pre-joiner, one last opening, one reminder and one filed letter, however many ask at once; and erasing or
 * merging never meets an answer half way.
 *
 * Each race holds the row the requests queue on, so they really overlap (hr-positions.integration.test.ts).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import { HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, HR_DEFAULT_OFFER_LETTER, type HrOfferStatus } from "@timesheet/shared";
import mariadb from "mariadb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { JOB } from "../helpers/hr-hiring-jobs.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ON = { core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: true, hiring: true };
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 10_000 });
  return { ...(await importOriginal<object>()), isHrmsModuleOn: async () => true, assertHrmsModuleEnabled: async () => status(), getHrmsStatus: async () => status(), getHrmsStatusCached: async () => status() };
});
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getPlanningEntitlements: async () => ({ maxOpenJobs: 1000 }) }));
vi.mock("../../src/services/storage-quota.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  holdWorkspaceStorage: async () => ({ settle: async () => undefined, release: async () => undefined }),
  recordWorkspaceStorage: async () => undefined
}));
vi.mock("../../src/services/hr-hiring/ai/index.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hrHiringAiOn: async () => ({ resumeFill: false, evidence: false, update: false, questions: false, notes: false, wording: false })
}));
/** The dev box sends REAL email: nothing here may reach a mailer. What would have left is kept. */
const out = vi.hoisted(() => ({ mails: [] as Array<{ to: string; templateKey: string; vars: Record<string, string> }>, notices: [] as Array<{ userId: string }>, ok: true }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchTransactional: async (m: { to: string; templateKey: string; vars: Record<string, string> }) => {
    out.mails.push(m);
    return { ok: out.ok, status: out.ok ? "SENT" : "FAILED" };
  },
  dispatchNotification: async (n: { userId: string }) => {
    out.notices.push(n);
  },
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), sendMail: async () => ({ ok: true, status: "SENT" }) }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Invented" }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const jobs = await import("../../src/services/hr-hiring/jobs.service.js");
const additions = await import("../../src/services/hr-hiring/additions.js");
const applications = await import("../../src/services/hr-hiring/applications.service.js");
const candidates = await import("../../src/services/hr-hiring/candidates.service.js");
const lists = await import("../../src/services/hr-hiring/lists.js");
const interviews = await import("../../src/services/hr-interviews/interviews.service.js");
const feedback = await import("../../src/services/hr-interviews/feedback.service.js");
const interviewSettings = await import("../../src/services/hr-interviews/settings.js");
const { sendHrFeedbackReminders } = await import("../../src/services/hr-interviews/reminders.js");
const offers = await import("../../src/services/hr-offers/offers.service.js");
const sending = await import("../../src/services/hr-offers/sending.js");
const answers = await import("../../src/services/hr-offers/answers.js");
const open = await import("../../src/services/hr-offers/public.js");
const views = await import("../../src/services/hr-offers/views.js");
const { expireHrOffers } = await import("../../src/services/hr-offers/expiry.js");
const { fileHrOfferLetter, fileWaitingHrLetters } = await import("../../src/services/hr-offers/filing.js");
const { fillHrOfferPositionTx } = await import("../../src/services/hr-offers/position.js");
const { getHrOfferPay } = await import("../../src/services/hr-offers/pay-reads.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20261228100000_hrms_interviews_offers/migration.sql", import.meta.url));
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const DEPARTMENT = `dep-offers-${RUN}`;
const DAY = 86_400_000;

let tenant: PrismaClient;
let dir = "";
const who = { rec: "", manager: "", ivy: "", ian: "" };
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-interviews-offers-integration");
const REC = () => ({ id: who.rec, permissions: ["hr:hiring", "hr:config", "hr:view"], ip: "127.0.0.1" });
const plainly = (id: string) => ({ id, permissions: [], ip: "127.0.0.1" });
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

const parties = (jobId: string) => lockRow("HrJob", jobId);
const { hrChecklistToday } = await import("../../src/services/hr-checklists/run-views.js");
/** From the day the app works with (its own time zone), not the UTC day: they differ for hours around midnight. */
const day = (ahead: number) => new Date(Date.parse(hrChecklistToday()) + ahead * DAY).toISOString().slice(0, 10);

async function openJob(over: object = {}) {
  const id = randomUUID();
  await tenant.hrRequisition.create({
    data: { id, code: `T-${id.slice(0, 12)}`, title: "Invented engineer", departmentId: DEPARTMENT, openings: 1, employmentType: "FULL_TIME", reason: "NEW", hireBy: new Date("2099-02-15"), experienceMin: 0, skills: ["Testing"], justification: "Invented", description: "", hiringManagerId: who.manager, requestedById: who.manager, status: "APPROVED", ...over }
  });
  const job = await run(() => jobs.createHrJob(REC(), { requisitionId: id, job: { ...JOB, recruiterId: who.rec } }));
  return run(() => jobs.openHrJob(REC(), job.id));
}
let people = 0;
const newEmail = () => `offer-${++people}-${RUN}@integration.test`;
const PERSON = { name: "Invented Person", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", expectedPay: "", sourceId: null, personInformed: true };
const add = (jobId: string, email = newEmail()) => run(() => additions.addHrCandidate(REC(), { jobId, ...PERSON, email }, null));

/* ---------- Offers ---------- */

const TERMS = () => ({
  letterName: "Invented Person",
  designation: "Backend engineer",
  gradeId: null,
  joiningDate: day(30),
  siteId: null,
  managerId: who.manager,
  employmentType: "FULL_TIME",
  contractEndsOn: null,
  expiresOn: day(7),
  pay: { currency: "INR", lines: [{ label: "Basic", amount: 1_200_000, basic: true }, { label: "Allowances", amount: 1_200_000, basic: false }] },
  letter: HR_DEFAULT_OFFER_LETTER
});
const ACCEPT = { name: "invented  person", agree: true };
const row = (id: string) => tenant.hrOffer.findUniqueOrThrow({ where: { id } });
const seenOf = async (id: string) => ({ seen: (await row(id)).seen });
/** The link that would have been emailed to this person last. */
const tokenOf = (email: string) => out.mails.filter((m) => m.to === email && m.templateKey === "hr.candidate_offer").at(-1)!.vars.offerLink.split("#")[1];
async function approved(applicationId: string) {
  const { id } = await run(() => offers.createHrOffer(REC(), applicationId, TERMS()));
  const { status } = await run(async () => offers.submitHrOffer(REC(), id, await seenOf(id)));
  expect(status).toBe("APPROVED");
  return id;
}
async function sent(over: object = {}) {
  const job = await openJob(over);
  const email = newEmail();
  const { id: applicationId, candidateId } = await add(job.id, email);
  const offerId = await approved(applicationId);
  await run(async () => sending.sendHrOffer(REC(), offerId, await seenOf(offerId)));
  return { job, email, applicationId, candidateId, offerId, token: tokenOf(email) };
}
const accept = (token: string) => () => open.acceptHrPublicOffer(token, ACCEPT, "ip");
const decline = (token: string) => () => open.declineHrPublicOffer(token, { reason: "PAY", note: "" }, "ip");
/** Background work of an answer (letter, notices) finished, so nothing of one test runs into the next. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 400));

/* ---------- Interviews ---------- */

const clock = (at: Date) => at.toISOString().slice(0, 16);
const MEETING = (over: object = {}) => ({ interviewerIds: [who.ivy], startsAt: clock(new Date(Date.now() + 2 * DAY)), timeZone: "UTC", minutes: 45, mode: "PHONE", link: "", place: "", note: "", tellCandidate: false, allowClash: true, ...over });
const HELD = () => ({ startsAt: clock(new Date(Date.now() - DAY)) });
const arrange = (applicationId: string, over: object = {}) => interviews.createHrInterview(REC(), applicationId, { roundId: "team", ...MEETING(over) });
const CARD = { skills: [{ skill: "Communication", notCovered: false, rating: 4, evidence: "Explained a hard problem simply." }, { skill: "Working with others", notCovered: true, rating: null, evidence: "" }], strengths: "", concerns: "", recommendation: "YES" };

const TABLES = ["hrOfferEvent", "hrOfferVersion", "hrOffer", "hrScorecard", "hrInterviewer", "hrInterview", "hrInterviewOfferSettings", "hrApplicationEvent", "hrCandidateFile", "hrApplication", "hrCandidate", "hrCandidateNotice", "hrJob", "hrHiringSettings", "hrRequisition", "hrPosition"] as const;
async function clear() {
  for (const table of TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  const mine = { personalEmail: { endsWith: "@integration.test" } };
  await tenant.hrDocument.deleteMany({ where: { preJoinerId: { in: (await tenant.hrPreJoiner.findMany({ where: mine, select: { id: true } })).map((j) => j.id) } } });
  await tenant.hrPreJoiner.deleteMany({ where: mine });
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-offers-it-"));
  setHrDocumentsDirForTests(dir);
  await clear();
  for (const [key, name] of [["rec", "RECRUITER"], ["manager", "EMPLOYEE"], ["ivy", "EMPLOYEE"], ["ian", "EMPLOYEE"]] as const) {
    const role = await tenant.role.findUniqueOrThrow({ where: { name }, select: { id: true } });
    who[key] = (await tenant.user.create({ data: { name: `Offers ${key} Test`, email: `hr-offer-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id }, select: { id: true } })).id;
  }
  await tenant.hrDepartment.create({ data: { id: DEPARTMENT, name: `Offers dept ${RUN}`, code: `O${RUN}`.slice(0, 20).toUpperCase(), createdById: who.rec } });
  await run(() => interviewSettings.saveHrInterviewOfferSettings({ ...REC(), role: "SUPER_ADMIN" }, { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, offerApproval: false }));
});
afterAll(async () => {
  await quiet();
  setHrDocumentsDirForTests(null);
  if (dir) await fsp.rm(dir, { recursive: true, force: true });
  if (!tenant) return;
  await clear();
  await tenant.hrDepartment.deleteMany({ where: { id: DEPARTMENT } });
  await tenant.auditLog.deleteMany({ where: { OR: [{ actorId: { in: Object.values(who) } }, { action: { startsWith: "hr." } }] } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await tenant.$disconnect();
});
beforeEach(() => {
  out.mails.length = 0;
  out.notices.length = 0;
  out.ok = true;
});

describe("the migration", () => {
  it("runs again, whole, over its own output: no change and no grant twice", async () => {
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      const shape = async () => {
        const columns = await conn.query(
          `SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
           AND LOWER(TABLE_NAME) IN ('hrinterview','hrinterviewer','hrscorecard','hroffer','hrofferversion','hrofferevent','hrinterviewoffersettings','hrjob','hrrequisition') ORDER BY 1, ORDINAL_POSITION`
        );
        const keys = await conn.query(
          `SELECT LOWER(TABLE_NAME) AS t, INDEX_NAME, COLUMN_NAME, CAST(NON_UNIQUE AS CHAR) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
           AND LOWER(TABLE_NAME) IN ('hrinterview','hrinterviewer','hrscorecard','hroffer','hrofferversion','hrofferevent') ORDER BY 1, 2, SEQ_IN_INDEX`
        );
        return JSON.stringify([columns, keys, await tenant.rolePermission.count(), await tenant.permission.count(), await tenant.hrDocumentType.count()]);
      };
      const before = await shape();
      for (const part of ["openKey", "tokenHash", "payEnc", "letterEnc", "budgetEnc", "interviewPlan"]) expect(before).toContain(part);
      expect(await tenant.hrDocumentType.count({ where: { code: "ACCEPTED_OFFER" } })).toBe(1);
      await conn.query(fs.readFileSync(MIGRATION, "utf8"));
      expect(await shape()).toBe(before);
    } finally {
      await conn.end();
    }
  });
});

describe("interviews", () => {
  it("a round of one person is arranged once, however many ask at once", async () => {
    const job = await openJob();
    const { id } = await add(job.id);
    const outcomes = await race(parties(job.id), [1, 2, 3].map(() => () => arrange(id)));
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_INTERVIEW_EXISTS");
    expect(await tenant.hrInterview.count({ where: { applicationId: id } })).toBe(1);
  });

  it("feedback against a cancellation: the first wins, and nothing is left between", async () => {
    const job = await openJob();
    for (let round = 0; round < 3; round++) {
      const { id } = await add(job.id);
      const interview = await run(() => arrange(id, HELD()));
      const outcomes = await race<unknown>(lockRow("HrInterview", interview.id), [
        () => feedback.submitHrScorecard(plainly(who.ivy), interview.id, CARD),
        () => interviews.cancelHrInterview(REC(), interview.id, { seen: interview.seen, tellCandidate: false, note: "" })
      ]);
      expect(won(outcomes)).toBe(1);
      lostWith(outcomes, "HR_INTERVIEW_STATE", "HR_INTERVIEW_CHANGED");
      const [{ status }, cards] = [await tenant.hrInterview.findUniqueOrThrow({ where: { id: interview.id } }), await tenant.hrScorecard.count({ where: { interviewId: interview.id } })];
      expect([status, cards]).toEqual(outcomes[0].ok ? ["SCHEDULED", 1] : ["CANCELLED", 0]);
    }
  });

  it("sent twice at once: one version; opened again twice at once: one new version, and what was sent stays", async () => {
    const job = await openJob();
    const { id } = await add(job.id);
    const interview = await run(() => arrange(id, HELD()));
    const twice = await race(lockRow("HrInterview", interview.id), [1, 2].map(() => () => feedback.submitHrScorecard(plainly(who.ivy), interview.id, CARD)));
    expect(won(twice)).toBe(1);
    lostWith(twice, "HR_SCORECARD_LOCKED");
    const reopened = await race(lockRow("HrInterview", interview.id), [1, 2].map(() => () => feedback.reopenHrScorecard(REC(), interview.id, { interviewerId: who.ivy, reason: "Wrong person" })));
    expect(won(reopened)).toBe(1);
    lostWith(reopened, "HR_INTERVIEW_STATE");
    const cards = await tenant.hrScorecard.findMany({ where: { interviewId: interview.id }, orderBy: { version: "asc" } });
    expect(cards.map((c) => [c.version, c.submittedAt !== null])).toEqual([[1, true], [2, false]]);
  });

  it("another interviewer's feedback is hidden until one's own is sent, on the pack and on the person's page", async () => {
    const job = await openJob();
    const { id } = await add(job.id);
    const interview = await run(() => arrange(id, { ...HELD(), interviewerIds: [who.ivy, who.ian, who.rec] }));
    await run(() => feedback.submitHrScorecard(plainly(who.ivy), interview.id, CARD));
    expect((await run(() => feedback.getHrInterviewPack(plainly(who.ian), interview.id))).others).toBeNull();
    // The recruiter interviewed too and has not sent theirs: the person's page hides it as well.
    expect((await run(() => feedback.getHrApplicationInterviews(REC(), id))).feedback).toBeNull();
    expect((await run(() => feedback.getHrApplicationInterviews(plainly(who.manager), id))).feedback).toHaveLength(1);
    const pack = await run(() => feedback.submitHrScorecard(plainly(who.ian), interview.id, CARD));
    expect(pack.others).toHaveLength(1);
    const stranger = await settled(run(() => feedback.getHrInterviewPack(plainly(who.manager), interview.id)));
    expect(stranger).toMatchObject({ ok: false, error: { statusCode: 404 } });
  });

  it("two replicas remind once", async () => {
    const job = await openJob();
    const { id } = await add(job.id);
    await run(() => arrange(id, { startsAt: clock(new Date(Date.now() - 3 * DAY)), interviewerIds: [who.ian] }));
    const reminders = () => out.notices.filter((n) => n.userId === who.ian).length;
    await run(() => sendHrFeedbackReminders());
    const once = reminders();
    await tenant.hrInterviewer.updateMany({ where: { userId: who.ian }, data: { remindedAt: null, reminders: 0 } });
    out.notices.length = 0;
    await Promise.all([1, 2].map(() => run(() => sendHrFeedbackReminders())));
    expect([once > 0, reminders()]).toEqual([true, once]);
  });
});

describe("offers", () => {
  it("one live offer per application, and one sent offer per person across jobs", async () => {
    const [a, b] = [await openJob(), await openJob()];
    const email = newEmail();
    const [first, second] = [await add(a.id, email), await add(b.id, email)];
    const twice = await race(parties(a.id), [1, 2].map(() => () => offers.createHrOffer(REC(), first.id, TERMS())));
    expect(won(twice)).toBe(1);
    lostWith(twice, "HR_OFFER_EXISTS");
    const one = (await tenant.hrOffer.findFirstOrThrow({ where: { applicationId: first.id } })).id;
    await run(async () => offers.submitHrOffer(REC(), one, await seenOf(one)));
    const two = await approved(second.id);
    const [s1, s2] = [await seenOf(one), await seenOf(two)];
    const outcomes = await race(lockRow("HrCandidate", first.candidateId), [() => sending.sendHrOffer(REC(), one, s1), () => sending.sendHrOffer(REC(), two, s2)]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_OFFER_EXISTS");
    expect(await tenant.hrOffer.count({ where: { candidateId: first.candidateId, status: "SENT" } })).toBe(1);
  });

  it("the last opening is offered once, and never both offered and filled", async () => {
    const job = await openJob();
    const [a, b, c] = [await add(job.id), await add(job.id), await add(job.id)];
    const [x, y] = [await approved(a.id), await approved(b.id)];
    const [sx, sy] = [await seenOf(x), await seenOf(y)];
    const outcomes = await race<unknown>(parties(job.id), [() => sending.sendHrOffer(REC(), x, sx), () => sending.sendHrOffer(REC(), y, sy), () => applications.moveHrApplication(REC(), c.id, { fromStageId: "applied", toStageId: "hired" })]);
    expect(won(outcomes)).toBe(1);
    lostWith(outcomes, "HR_JOB_FULL");
    const taken = (await tenant.hrOffer.count({ where: { jobId: job.id, status: "SENT" } })) + (await tenant.hrApplication.count({ where: { jobId: job.id, status: "HIRED" } }));
    expect(taken).toBe(1);
  });

  it("sending against closing the job: no closed job has an open offer", async () => {
    for (let round = 0; round < 3; round++) {
      const job = await openJob();
      const { id } = await add(job.id);
      const offer = await approved(id);
      const seen = await seenOf(offer);
      const outcomes = await race<unknown>(parties(job.id), [() => sending.sendHrOffer(REC(), offer, seen), () => jobs.closeHrJob(REC(), job.id, { reason: "CANCELLED" })]);
      lostWith(outcomes, "HR_JOB_HAS_OFFER", "HR_OFFER_STATE", "HR_OFFER_CHANGED");
      const { status } = await tenant.hrJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(status === "CLOSED" && ["PENDING", "APPROVED", "SENT"].includes((await row(offer)).status)).toBe(false);
    }
  });

  it("accepted twice at once: both hear yes, and there is one pre-joiner, one hire and one letter", async () => {
    const { token, offerId, applicationId, email } = await sent();
    const outcomes = await race(lockRow("HrOffer", offerId), [accept(token), accept(token)]);
    for (const o of outcomes) if (!o.ok) throw o.error;
    expect(outcomes.map((o) => o.ok && o.value.state)).toEqual(["ACCEPTED", "ACCEPTED"]);
    expect(await tenant.hrPreJoiner.count({ where: { personalEmail: email } })).toBe(1);
    expect(await tenant.hrOfferEvent.count({ where: { offerId, kind: "ACCEPTED" } })).toBe(1);
    expect((await tenant.hrApplication.findUniqueOrThrow({ where: { id: applicationId } })).status).toBe("HIRED");
    await quiet();
    await Promise.all([1, 2].map(() => run(() => fileHrOfferLetter(offerId))));
    const { preJoinerId, letterDocumentId } = await row(offerId);
    expect(await tenant.hrDocument.findMany({ where: { preJoinerId }, select: { id: true } })).toEqual([{ id: letterDocumentId }]);
  });

  it("a letter that cannot be filed goes behind the others, and two runs at once tell HR once", async () => {
    const [broken, whole] = [await sent(), await sent()];
    for (const { token } of [broken, whole]) await run(accept(token));
    await quiet();
    // As if both had failed at first: the file of the one was not written, and nobody can open the other.
    const { letterDocumentId } = await row(whole.offerId);
    if (letterDocumentId !== null) await tenant.hrDocument.delete({ where: { id: letterDocumentId } });
    await tenant.hrOfferVersion.updateMany({ where: { offerId: broken.offerId }, data: { letterEnc: "unreadable" } });
    const answeredAt = new Date(Date.now() - 2 * DAY);
    await tenant.hrOffer.updateMany({ where: { id: { in: [broken.offerId, whole.offerId] } }, data: { letterFiledAt: null, letterDocumentId: null, answeredAt, updatedAt: answeredAt } });
    const at = new Date(Date.now() - DAY / 2);
    await Promise.all([1, 2].map(() => run(() => fileWaitingHrLetters(at))));
    expect((await row(whole.offerId)).letterFiledAt).not.toBeNull();
    expect((await row(broken.offerId)).updatedAt).toEqual(at);
    expect(await tenant.hrOfferEvent.findMany({ where: { offerId: { in: [broken.offerId, whole.offerId] }, kind: "LETTER_NOT_FILED" }, select: { offerId: true } })).toEqual([{ offerId: broken.offerId }]);
  });

  it("yes against no: the first wins, the other hears that it was answered", async () => {
    for (let round = 0; round < 3; round++) {
      const { token, offerId, email } = await sent();
      const outcomes = await race(lockRow("HrOffer", offerId), [accept(token), decline(token)]);
      expect(won(outcomes)).toBe(1);
      lostWith(outcomes, "HR_OFFER_ANSWERED");
      expect((await row(offerId)).status).toBe(outcomes[0].ok ? "ACCEPTED" : "DECLINED");
      expect(await tenant.hrPreJoiner.count({ where: { personalEmail: email } })).toBe(outcomes[0].ok ? 1 : 0);
    }
    await quiet();
  });

  const staff: Array<[string, (id: string, seen: number) => Promise<unknown>, HrOfferStatus]> = [
    ["a withdrawal", (id, seen) => sending.withdrawHrOffer(REC(), id, { seen, note: "", emailCandidate: false }), "WITHDRAWN"],
    ["a revision", (id, seen) => offers.reviseHrOffer(REC(), id, { seen }), "DRAFT"],
    ["an extension", (id, seen) => sending.extendHrOffer(REC(), id, { seen, expiresOn: day(9) }), "SENT"],
    ["a new link", (id, seen) => sending.resendHrOffer(REC(), id, { seen }), "SENT"],
    ["an answer on paper", (id, seen) => answers.recordHrOfferAnswer(REC(), id, { seen, answer: "DECLINED", declineReason: null, how: "By phone" }), "DECLINED"]
  ];
  it.each(staff)("a yes against %s: whoever comes first; a late yes meets a dead link or an answer, late staff a changed offer", async (_what, act, after) => {
    for (const yesFirst of [true, false]) {
      const { job, token, offerId, email } = await sent();
      const { seen } = await seenOf(offerId);
      const [yes, no] = [accept(token), () => act(offerId, seen)];
      const outcomes = await race<unknown>(parties(job.id), yesFirst ? [yes, no] : [no, yes]);
      expect(won(outcomes)).toBe(1);
      lostWith(outcomes, "HR_OFFER_LINK", "HR_OFFER_ANSWERED", "HR_OFFER_CHANGED", "HR_OFFER_STATE");
      const accepted = outcomes[yesFirst ? 0 : 1].ok;
      expect((await row(offerId)).status).toBe(accepted ? "ACCEPTED" : after);
      expect(await tenant.hrPreJoiner.count({ where: { personalEmail: email } })).toBe(accepted ? 1 : 0);
    }
    await quiet();
  });

  it("the last day passes: the link is dead before the worker has run, the worker writes it down once, and an extension gives a new link", async () => {
    const { token, offerId, email } = await sent();
    await tenant.hrOffer.update({ where: { id: offerId }, data: { expiresOn: new Date(`${day(-2)}T00:00:00.000Z`) } });
    expect(await settled(run(accept(token)))).toMatchObject({ ok: false, error: { statusCode: 404, code: "HR_OFFER_LINK" } });
    await Promise.all([1, 2].map(() => run(() => expireHrOffers())));
    expect((await row(offerId)).status).toBe("EXPIRED");
    expect(await tenant.hrOfferEvent.count({ where: { offerId, kind: "EXPIRED" } })).toBe(1);
    await run(async () => sending.extendHrOffer(REC(), offerId, { ...(await seenOf(offerId)), expiresOn: day(9) }));
    expect(tokenOf(email)).not.toBe(token);
    expect(await settled(run(() => open.readHrPublicOffer(token)))).toMatchObject({ ok: false, error: { code: "HR_OFFER_LINK" } });
    expect(await run(() => open.readHrPublicOffer(tokenOf(email)))).toMatchObject({ state: "OPEN", extended: true });
  });

  it("an email that does not leave sends nothing: the offer is as it was, and the old link still works", async () => {
    const { token, offerId } = await sent();
    const fresh = await approved((await add((await openJob()).id)).id);
    out.ok = false;
    const again = await settled(run(async () => sending.resendHrOffer(REC(), offerId, await seenOf(offerId))));
    expect(again).toMatchObject({ ok: false, error: { statusCode: 502, code: "HR_CANDIDATE_EMAIL_FAILED" } });
    expect((await run(() => open.readHrPublicOffer(token))).state).toBe("OPEN");
    const first = await settled(run(async () => sending.sendHrOffer(REC(), fresh, await seenOf(fresh))));
    expect(first).toMatchObject({ ok: false, error: { statusCode: 502 } });
    expect(await row(fresh)).toMatchObject({ status: "APPROVED", sentAt: null });
  });

  it("erasing the person against their yes: nobody is hired and erased, and no pay or letter of an erased person is left", async () => {
    for (const eraseFirst of [true, false, true]) {
      const { token, offerId, candidateId, job } = await sent();
      const erase = () => candidates.eraseHrCandidate(REC(), candidateId);
      const outcomes = await race<unknown>(parties(job.id), eraseFirst ? [erase, accept(token)] : [accept(token), erase]);
      expect(won(outcomes)).toBeGreaterThan(0);
      for (const o of outcomes) if (!o.ok) expect((o.error as { statusCode?: number }).statusCode).toBeLessThan(500);
      const { erasedAt } = await tenant.hrCandidate.findUniqueOrThrow({ where: { id: candidateId } });
      expect((await row(offerId)).erasedAt !== null).toBe(erasedAt !== null);
      if (erasedAt === null) continue;
      expect(await tenant.hrOfferVersion.findFirstOrThrow({ where: { offerId }, omit: { payEnc: false, letterEnc: false } })).toMatchObject({ payEnc: null, letterEnc: null });
      expect(await settled(run(() => open.readHrPublicOffer(token)))).toMatchObject({ ok: false, error: { code: "HR_OFFER_LINK" } });
    }
    await quiet();
  });

  it("the new person takes the offer's position when it is vacant, and joining goes on when it is not", async () => {
    const position = async () => {
      const id = randomUUID();
      await tenant.hrPosition.create({ data: { id, code: `P-${id.slice(0, 10)}`, title: "Invented", departmentId: DEPARTMENT, designationId: "none", employmentType: "FULL_TIME", status: "OPEN", reason: "Invented", vacantSince: new Date(), createdById: who.rec } });
      return id;
    };
    for (const [holder, joiner] of [[null, who.ivy], [who.manager, who.ian]] as const) {
      const { token, offerId } = await sent({ positionId: await position() });
      await run(accept(token));
      const { positionId, preJoinerId } = await row(offerId);
      if (positionId === null || preJoinerId === null) throw new Error("The offer has no position or no joiner.");
      if (holder !== null) await tenant.hrPosition.update({ where: { id: positionId }, data: { holderId: holder } });
      const missed = await run(() => tenant.$transaction((tx) => fillHrOfferPositionTx(tx, preJoinerId, joiner, who.rec, undefined)));
      expect(missed === null).toBe(holder === null);
      expect((await tenant.hrPosition.findUniqueOrThrow({ where: { id: positionId } })).holderId).toBe(holder ?? joiner);
      expect((await row(offerId)).positionFilled).toBe(holder === null);
    }
    await quiet();
  });
});

describe("reading", () => {
  it("lists, board cards, numbers, pay and the export run on a real database, and pay is only where it belongs", async () => {
    const { job, applicationId, offerId, candidateId, token } = await sent({ openings: 2 });
    const other = await add(job.id);
    await run(() => arrange(other.id));
    await run(() => open.readHrPublicOffer(token));
    const list = await run(() => views.listHrOffers(REC(), { state: "SENT" }));
    expect(list.items.find((o) => o.id === offerId)).toMatchObject({ openedAt: expect.any(String), candidateName: "Invented Person" });
    const board = await run(() => lists.getHrBoard(REC(), job.id, {}));
    const cards = board.columns.flatMap((c) => c.items);
    expect(cards.find((c) => c.id === applicationId)?.nextStep).toMatchObject({ kind: "OFFER_SENT", at: day(7) });
    expect(cards.find((c) => c.id === other.id)?.nextStep).toMatchObject({ kind: "INTERVIEW", round: "Team and values" });
    expect(JSON.stringify(await run(() => lists.getHrHiringDashboard(REC())))).toMatch(/"offersWaiting":[1-9]/);
    for (const state of ["UPCOMING", "FEEDBACK", "PAST", "ALL"]) await run(() => interviews.listHrInterviews(REC(), { state }));
    expect((await run(() => interviews.listMyHrInterviews(plainly(who.ivy)))).upcoming.length).toBeGreaterThan(0);
    expect(JSON.stringify(await run(() => views.getHrOffer(REC(), offerId)))).not.toMatch(/1200000|12,00,000|24,00,000/);
    expect((await run(() => getHrOfferPay(REC(), offerId, {}))).total).toBe(2_400_000);
    expect(await settled(run(() => views.getHrOffer(plainly(who.ian), offerId)))).toMatchObject({ ok: false, error: { statusCode: 404 } });
    expect(JSON.stringify(await run(() => candidates.exportHrCandidate(REC(), candidateId)))).toContain("Backend engineer");
    const trail = await tenant.auditLog.findMany({ where: { action: { startsWith: "hr.offer_" } } });
    expect(trail.length).toBeGreaterThan(0);
    expect(JSON.stringify(trail)).not.toMatch(/1200000|2400000|Invented Person|offer-\d+-/);
  });
});
