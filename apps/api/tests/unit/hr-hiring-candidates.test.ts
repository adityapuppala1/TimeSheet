/**
 * Programme phase 3 D5, D10, D12, D13: how candidates come in, and how they are merged, exported and erased. In-memory workspace,
 * real encrypted files in a temporary folder, no email.
 */
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addRecruiters, as, code, ctx, gate, leave, org, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";
import { applicationRow, appOf, DAY, daysAgo, eventsOf, jobRow, SETTINGS } from "../helpers/hr-hiring-jobs.js";
import { pdfFile } from "../helpers/hr-resume-files.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
vi.mock("../../src/services/plan-limits.service.js", () => ({ getPlanningEntitlements: async () => ({ maxOpenJobs: 5 }) }));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => undefined }));
vi.mock("../../src/services/hr-documents/document-quota.js", () => ({
  assertHrStorageRoom: async () => undefined,
  consumeHrStorageReservation: async () => undefined,
  holdWorkspaceStorageForHr: async () => ({ settle: async () => undefined, release: async () => undefined }),
  releaseHrStorageReservation: async () => undefined,
  reserveHrStorage: async () => undefined
}));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({ hrHiringAiOn: async () => ({ resumeFill: false, evidence: false, update: false }) }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
const mail = vi.hoisted(() => ({ transactional: vi.fn(), inApp: vi.fn() }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: mail.transactional, dispatchInAppToMany: mail.inApp }));

const additions = await import("../../src/services/hr-hiring/additions.js");
const candidates = await import("../../src/services/hr-hiring/candidates.service.js");
const { receiveHrApplication } = await import("../../src/services/hr-hiring/intake.js");
const { runHrHiringRetentionForOrg } = await import("../../src/workers/hr-hiring-retention.worker.js");
const { getHrApplication, rejectHrApplication } = await import("../../src/services/hr-hiring/applications.service.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");

let dir = "";
const RESUME = () => ({ buffer: pdfFile([["Priya Nair"]]), originalName: "cv.pdf" });
const files = async () => fsp.readdir(path.join(dir, org.id)).catch(() => [] as string[]);
const personOf = (applicationId: string) => ctx.world.hrCandidate.find((c) => c.id === appOf(applicationId).candidateId)!;

const NOTICE = "We use your details to consider you.";
type Received = Parameters<typeof receiveHrApplication>[0];
const APPLY: Omit<Received, "jobId" | "resume"> = {
  origin: "CAREERS",
  person: { name: "Priya Nair", email: "priya@mail.test", phone: "+91 98765 43210" },
  details: { currentCompany: "Brightpay", currentTitle: "Engineer", experienceYears: 4, noticeDays: 30, location: "Pune" },
  expectedPay: "18 lakh a year",
  answers: {},
  sourceId: null,
  keepForOtherJobs: false,
  notice: { hash: createHash("sha256").update(NOTICE).digest("hex"), text: NOTICE },
  ipHash: "ip"
};
const apply = (jobId: string, over: Partial<Received> = {}) => run(() => receiveHrApplication({ ...APPLY, jobId, resume: RESUME(), ...over }));
const ADD = { name: "Priya Nair", email: "priya@mail.test", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", expectedPay: "", sourceId: null, personInformed: true };
const add = (jobId: string, over: Record<string, unknown> = {}, who = "rhea") => run(() => additions.addHrCandidate(as(who), { jobId, ...ADD, ...over }, null));
const REFER = { name: "Priya N", email: "priya@mail.test", phone: "", relationship: "We worked together", note: "a private note", personAgreed: true };
const refer = (jobId: string, over: Record<string, unknown> = {}, who = "asha") => run(() => additions.referHrCandidate(as(who), { jobId, ...REFER, ...over }, RESUME()));
const ROW = { name: "Priya Nair", email: "priya@mail.test", phone: "", currentCompany: "", currentTitle: "", experienceYears: "", noticeDays: "", location: "" };
const importRows = (jobId: string, rows: object[], dryRun = false) => run(() => additions.importHrCandidates(as("rhea"), { jobId, dryRun, sourceId: null, personInformed: true, rows: rows.map((r) => ({ ...ROW, ...r })) }));
const store = (over: Record<string, unknown>) => ctx.world.hrHiringSettings.push({ id: "default", ...SETTINGS, version: 1, updatedById: "hana", ...over });

beforeAll(async () => {
  org.id = "3f0c2f3e-6f6b-4d0a-9a51-0c7f4a1f7a11";
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-hiring-"));
  setHrDocumentsDirForTests(dir);
});
afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.resetAllMocks();
  await fsp.rm(path.join(dir, org.id), { recursive: true, force: true });
  setUpHiringWorld();
  addRecruiters();
  store({ careers: { ...SETTINGS.careers, enabled: true } });
  mail.transactional.mockResolvedValue({ ok: true, status: "SENT" });
});

describe("from the careers page (D5)", () => {
  it("one person, one application, their file, the notice they accepted; the recruiter is told without a name, the candidate by email", async () => {
    const job = jobRow({ questions: [{ id: "q1", label: "Shifts?", type: "YES_NO", required: true, options: [] }] });
    expect(await code(() => receiveHrApplication({ ...APPLY, jobId: job, resume: RESUME() }))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    expect([ctx.world.hrCandidate.length, await files()]).toEqual([0, []]);
    await apply(job, { answers: { q1: "YES", gone: "x" } });
    const [application] = ctx.world.hrApplication;
    expect(application).toMatchObject({ status: "ACTIVE", stageId: "applied", source: "CAREERS", answers: [{ question: "Shifts?", answer: "Yes" }], noticeHash: APPLY.notice.hash, noticeAcceptedAt: expect.any(Date) });
    expect(application.expectedPayEnc).not.toContain("18 lakh");
    expect([ctx.world.hrCandidateNotice, (await files()).length]).toEqual([[expect.objectContaining({ text: NOTICE })], 1]);
    await vi.waitFor(() => expect(mail.transactional).toHaveBeenCalledOnce());
    expect(mail.transactional.mock.calls[0][0]).toMatchObject({ templateKey: "hr.candidate_received", to: "priya@mail.test", skipBcc: true });
    expect(mail.inApp.mock.calls[0][0]).toMatchObject({ userIds: ["rhea"], category: "hr.application_new" });
    expect(JSON.stringify(mail.inApp.mock.calls)).not.toContain("Priya");
  });

  it("a repeat changes nothing on the person: it is noted once a day, its file goes, and nobody is emailed", async () => {
    const job = jobRow();
    await apply(job);
    await vi.waitFor(() => expect(mail.transactional).toHaveBeenCalledOnce());
    for (let i = 0; i < 3; i++) await apply(job, { person: { name: "Somebody Else", email: "priya@mail.test", phone: "+91 11111 22222" } });
    const [application] = ctx.world.hrApplication;
    expect([ctx.world.hrApplication.length, ctx.world.hrCandidate.length, (await files()).length, mail.transactional.mock.calls.length]).toEqual([1, 1, 1, 1]);
    expect(personOf(application.id)).toMatchObject({ name: "Priya Nair", phone: "+91 98765 43210" });
    expect(eventsOf(application.id).filter((e) => e.kind === "APPLIED_AGAIN").map((e) => e.text)).toEqual(["This application gave the name Somebody Else and the phone +91 11111 22222."]);
  });

  it("the same person may apply for another job at once, and for the same one after the waiting time", async () => {
    const job = jobRow();
    await apply(job);
    await apply(jobRow());
    expect([ctx.world.hrCandidate.length, ctx.world.hrApplication.length]).toEqual([1, 2]);
    Object.assign(ctx.world.hrApplication[0], { status: "REJECTED", activeKey: null, appliedAt: daysAgo(89) });
    await apply(job);
    expect(ctx.world.hrApplication).toHaveLength(2);
    ctx.world.hrApplication[0].appliedAt = daysAgo(91);
    await apply(job);
    expect(ctx.world.hrApplication).toHaveLength(3);
  });

  it("is the same 404 for a job that is not open to strangers, the page being off, and the module being off", async () => {
    const closed: Array<Record<string, unknown>> = [{ status: "DRAFT" }, { status: "ON_HOLD" }, { status: "CLOSED" }, { visibility: "INTERNAL" }, { closesOn: new Date("2026-12-24T00:00:00Z") }];
    const refusal = (id: string) => code(() => receiveHrApplication({ ...APPLY, jobId: id, resume: RESUME() }));
    for (const over of closed) expect(await refusal(jobRow(over)), JSON.stringify(over)).toEqual([404, "HR_CAREERS_NOT_FOUND"]);
    const open = jobRow({ closesOn: new Date("2026-12-25T00:00:00Z") });
    ctx.world.hrHiringSettings[0].careers = SETTINGS.careers;
    expect(await refusal(open)).toEqual([404, "HR_CAREERS_NOT_FOUND"]);
    gate.hiring = false;
    expect(await refusal(open)).toEqual([404, "HR_CAREERS_NOT_FOUND"]);
    expect([ctx.world.hrApplication.length, await files()]).toEqual([0, []]);
  });
});

describe("added and imported (D5)", () => {
  it("nobody is emailed, a repeat is 409, and only those who work on the job may add", async () => {
    const job = jobRow();
    expect(await add(job, { expectedPay: "20 lakh" })).toMatchObject({ source: { name: "Added by hand" }, expectedPay: "20 lakh", privacy: { noticeAcceptedAt: null }, resume: null });
    expect(await code(() => additions.addHrCandidate(as("rhea"), { jobId: job, ...ADD }, RESUME()))).toEqual([409, "HR_APPLICATION_EXISTS"]);
    expect(await files()).toEqual([]);
    for (const [who, answer] of [["tara", 403], ["hal", 403], ["ruth", 404], ["omar", 404]] as const) expect((await code(() => additions.addHrCandidate(as(who), { jobId: job, ...ADD }, null)))[0], who).toBe(answer);
    expect(await code(() => additions.addHrCandidate(as("rhea"), { jobId: jobRow({ status: "CLOSED" }), ...ADD }, null))).toEqual([409, "HR_JOB_STATE"]);
    await expect(add(job, { email: "x@mail.test", personInformed: false })).rejects.toThrow();
    expect(mail.transactional).not.toHaveBeenCalled();
  });

  it("a recruiter who adds somebody another recruiter knows sees what they typed, and no hint of a difference", async () => {
    applicationRow(jobRow({ recruiterId: "ruth" }), "Priya Nair", {}, { email: "priya@mail.test", phone: "+91 98765 43210", phoneKey: "9876543210" });
    const seen = [];
    for (const phone of ["+91 98765 43210", "+91 11111 22222", ""]) {
      const view = await add(jobRow(), { name: "Guess Work", phone });
      expect([view.name, view.contact?.phone]).toEqual(["Guess Work", phone]);
      seen.push(view.timeline.map((e) => e.text));
    }
    expect(seen).toEqual([[null], [null], [null]]);
  });

  it("an import checks every row first, tells by row number without the file's words, and can be sent again", async () => {
    const job = jobRow();
    const bad = await importRows(job, [{}, { email: "PRIYA@mail.test" }, { email: "nope", name: "Secret Name" }, { email: "b@mail.test", experienceYears: "many" }, { email: "c@mail.test", noticeDays: "2.5" }]);
    expect([bad.added, bad.errors.map((e) => e.row)]).toEqual([0, [2, 3, 4, 5]]);
    expect(JSON.stringify(bad)).not.toMatch(/nope|Secret|many|PRIYA/);
    expect(ctx.world.hrApplication).toHaveLength(0);
    const rows = [{ experienceYears: "3,5" }, { email: "b@mail.test" }];
    expect(await importRows(job, rows, true)).toEqual({ added: 2, skipped: 0, errors: [] });
    expect(ctx.world.hrApplication).toHaveLength(0);
    expect(await importRows(job, rows)).toEqual({ added: 2, skipped: 0, errors: [] });
    expect(await importRows(job, rows, true)).toEqual({ added: 0, skipped: 2, errors: [] });
    expect(await importRows(job, [...rows, { email: "c@mail.test" }])).toEqual({ added: 1, skipped: 2, errors: [] });
    expect(ctx.world.hrApplication.map((a) => a.source)).toEqual(["IMPORT", "IMPORT", "IMPORT"]);
    expect(ctx.world.hrApplication[0].experienceYears).toBe(3.5);
    expect(ctx.world.auditLog.at(-1)).toMatchObject({ action: "hr.candidates_imported", metadata: { counts: { added: 1, skipped: 2 } } });
  });
});

describe("referrals (D10)", () => {
  it("the candidate's email names the workspace's contact address when there is one", async () => {
    ctx.world.hrHiringSettings[0].careers = { ...SETTINGS.careers, contactEmail: "jobs@example.com" };
    await refer(jobRow());
    await vi.waitFor(() => expect(mail.transactional).toHaveBeenCalledOnce());
    expect(mail.transactional.mock.calls[0][0]).toMatchObject({ vars: { hiringContact: "jobs@example.com" } });
  });

  it("anyone active refers to an open job; the candidate gets the notice; the referrer sees only a coarse state", async () => {
    const job = jobRow();
    const { mine, jobs } = await refer(job);
    expect(mine).toEqual([{ id: ctx.world.hrApplication[0].id, name: "Priya N", job: "Backend engineer", state: "RECEIVED", referredAt: expect.any(String) }]);
    expect(jobs.map((j) => j.id)).toEqual([job]);
    await vi.waitFor(() => expect(mail.transactional).toHaveBeenCalledOnce());
    expect(mail.transactional.mock.calls[0][0]).toMatchObject({ templateKey: "hr.candidate_referred", vars: { privacyNotice: SETTINGS.careers.privacyNotice, hiringContact: expect.stringMatching(/^the hiring team at /) } });
    const state = async (over: Record<string, unknown>) => {
      Object.assign(ctx.world.hrApplication[0], over);
      return (await run(() => additions.getHrReferrals(as("asha")))).mine[0].state;
    };
    expect(await state({ reachedKind: "SCREENING", stageId: "screening" })).toBe("IN_PROGRESS");
    expect(await state({ reachedKind: "OFFER", stageId: "offer" })).toBe("IN_PROGRESS");
    expect(await state({ status: "REJECTED", rejectionReasonId: "skills" })).toBe("CLOSED");
    expect(await state({ status: "HIRED" })).toBe("HIRED");
    expect((await run(() => additions.getHrReferrals(as("omar")))).mine).toEqual([]);
  });

  it("the referrer cannot tell that the person had applied already", async () => {
    const [job, other] = [jobRow(), jobRow({ title: "Data engineer" })];
    applicationRow(job, "Priya Nair", { stageId: "offer", reachedKind: "OFFER" }, { email: "priya@mail.test" });
    const { mine } = await refer(job);
    await refer(other, { email: "new@mail.test" });
    expect(mine).toEqual([{ id: expect.any(String), name: "Priya N", job: "Backend engineer", state: "RECEIVED", referredAt: expect.any(String) }]);
    expect(mine[0].id).not.toBe(ctx.world.hrApplication[0].id);
    expect(ctx.world.hrApplication).toHaveLength(2);
    // It is on the earlier application, for the hiring team.
    expect((await run(() => getHrApplication(as("rhea"), ctx.world.hrApplication[0].id))).timeline[0]).toMatchObject({ kind: "APPLIED_AGAIN", by: { id: "asha" }, text: "Priya N" });
  });

  it("not oneself, not without a résumé, not to a job nobody may refer to, and not by someone who left", async () => {
    const job = jobRow();
    const attempt = (jobId: string, over: Record<string, unknown> = {}, who = "asha", resume: ReturnType<typeof RESUME> | null = RESUME()) => code(() => additions.referHrCandidate(as(who), { jobId, ...REFER, ...over }, resume));
    expect(await attempt(job, { email: "ASHA@example.test" })).toEqual([422, "HR_REFERRAL_SELF"]);
    expect(await attempt(job, {}, "asha", null)).toEqual([422, "HR_RESUME_INVALID"]);
    for (const over of [{ visibility: "LINK" }, { status: "ON_HOLD" }, { status: "DRAFT" }, { closesOn: daysAgo(1) }]) expect(await attempt(jobRow(over)), JSON.stringify(over)).toEqual([404, "HR_JOB_NOT_FOUND"]);
    expect((await run(() => additions.getHrReferrals(as("asha")))).jobs.map((j) => j.id)).toEqual([job]);
    expect((await attempt(job, {}, "bot"))[0]).toBe(403);
    leave("asha");
    expect((await attempt(job))[0]).toBe(403);
    gate.hiring = false;
    expect(await attempt(job, {}, "omar")).toEqual([403, "HRMS_MODULE_OFF"]);
    expect(await files()).toEqual([]);
  });
});

describe("merging (D5)", () => {
  const PHONE = { phone: "+91 98765 43210", phoneKey: "9876543210" };

  it("only the same phone; the applications move, the other record is emptied, and the talent pool answer is their latest", async () => {
    const [a, b] = [jobRow(), jobRow()];
    const kept = applicationRow(a, "Priya Nair", { noticeHash: "h", noticeAcceptedAt: daysAgo(9), appliedAt: daysAgo(9) }, PHONE);
    const other = applicationRow(b, "Priya N", { noticeHash: "h", noticeAcceptedAt: daysAgo(2), appliedAt: daysAgo(2), keepForOtherJobs: true, sentName: "Priya as typed" }, { ...PHONE, email: "old@mail.test", talentPool: true });
    const stranger = applicationRow(b, "Omar Ali");
    ctx.world.emailLog.push({ id: "m1", to: "old@mail.test", template: "hr.candidate_message" });
    const merge = (id: string, duplicateId: string) => candidates.mergeHrCandidates(as("hana"), id, { duplicateId });
    expect(await code(() => merge(kept.candidateId, stranger.candidateId))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    expect(await code(() => merge(kept.candidateId, kept.candidateId))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    expect(await code(() => merge(kept.candidateId, "nothing"))).toEqual([404, "HR_CANDIDATE_NOT_FOUND"]);
    await run(() => merge(kept.candidateId, other.candidateId));
    expect(appOf(other.id)).toMatchObject({ candidateId: kept.candidateId, activeKey: `${b}:${kept.candidateId}` });
    expect(ctx.world.hrCandidate.find((c) => c.id === other.candidateId)).toMatchObject({ name: "Merged", email: null, phone: null, phoneKey: null, erasedAt: expect.any(Date) });
    expect([personOf(kept.id).talentPool, ctx.world.emailLog]).toEqual([true, []]);
    expect(eventsOf(other.id).at(-1)).toMatchObject({ kind: "MERGED", text: "This application came from Priya as typed, old@mail.test." });
    expect(JSON.stringify(ctx.world.auditLog)).not.toMatch(/Priya|mail\.test/);
    expect(await code(() => merge(kept.candidateId, other.candidateId))).toEqual([404, "HR_CANDIDATE_NOT_FOUND"]);
  });

  it("consent taken back in a repeat shows on every application, and a merge does not bring it back", async () => {
    const [a, b] = [jobRow(), jobRow()];
    const other = applicationRow(b, "Priya N", { noticeHash: "h", noticeAcceptedAt: daysAgo(3), appliedAt: daysAgo(3), keepForOtherJobs: true }, { ...PHONE, email: "old@mail.test", talentPool: true });
    vi.setSystemTime(Date.now() - 9 * DAY);
    await apply(a, { keepForOtherJobs: true });
    vi.setSystemTime(Date.now() + 9 * DAY);
    const [, first] = ctx.world.hrApplication;
    const pool = async () => (await run(() => getHrApplication(as("rhea"), first.id))).privacy.keepForOtherJobs;
    expect(await pool()).toBe(true);
    // Twice in one day: the timeline takes one entry, the latest word counts.
    await apply(a, { keepForOtherJobs: true });
    await apply(a, { keepForOtherJobs: false });
    expect(eventsOf(first.id).filter((e) => e.kind === "APPLIED_AGAIN")).toHaveLength(1);
    expect(await pool()).toBe(false);
    await run(() => candidates.mergeHrCandidates(as("hana"), first.candidateId, { duplicateId: other.candidateId }));
    expect(personOf(first.id).talentPool).toBe(false);
    expect((await run(() => getHrApplication(as("rhea"), other.id))).privacy.keepForOtherJobs).toBe(false);
  });

  it("not while both have an application in progress for one job", async () => {
    const job = jobRow();
    const [kept, other] = [applicationRow(job, "Priya Nair", {}, PHONE), applicationRow(job, "Priya N", {}, { ...PHONE, email: "old@mail.test" })];
    expect(await code(() => candidates.mergeHrCandidates(as("hana"), kept.candidateId, { duplicateId: other.candidateId }))).toEqual([409, "HR_APPLICATION_EXISTS"]);
  });
});

describe("erasing and exporting (D13)", () => {
  it("empties the person, every text and the file, keeps the numbers, and works with the module off", async () => {
    const job = jobRow();
    await apply(job);
    const [application] = ctx.world.hrApplication;
    Object.assign(application, { evidence: { rows: [] }, referralNote: "Priya is good", stageId: "interview", reachedKind: "INTERVIEW" });
    ctx.world.hrApplicationEvent.push({ id: "n1", applicationId: application.id, kind: "NOTE", at: new Date(), byId: "rhea", fromStageId: null, toStageId: null, text: "Priya was great" });
    ctx.world.emailLog.push({ id: "m1", to: "priya@mail.test", template: "hr.candidate_received" });
    gate.hiring = false;
    await run(() => candidates.eraseHrCandidate(as("hana"), application.candidateId));
    const left = JSON.stringify([ctx.world.hrCandidate, ctx.world.hrApplication, ctx.world.hrApplicationEvent, ctx.world.hrCandidateFile, ctx.world.emailLog, ctx.world.auditLog]);
    for (const secret of ["Priya", "priya@", "98765", "Brightpay", "Pune", "great"]) expect(left, secret).not.toContain(secret);
    expect(application).toMatchObject({ jobId: job, status: "WITHDRAWN", activeKey: null, stageId: "interview", reachedKind: "INTERVIEW", source: "CAREERS", expectedPayEnc: null, answers: null, evidence: null, ipHash: null, erasedAt: expect.any(Date) });
    expect(ctx.world.hrCandidateFile[0]).toMatchObject({ currentKey: null, dataKeyEnc: null, sha256: null, storageKey: null });
    expect(await files()).toEqual([]);
    expect(ctx.world.auditLog.at(-1)).toMatchObject({ action: "hr.candidate_erased", metadata: { cause: "REQUEST", counts: { applications: 1, files: 1 } } });
    expect(await code(() => getHrApplication(as("hana"), application.id))).toEqual([404, "HR_APPLICATION_NOT_FOUND"]);
    expect(await code(() => candidates.eraseHrCandidate(as("hana"), application.candidateId))).toEqual([404, "HR_CANDIDATE_NOT_FOUND"]);
    // The same person may come back as a new one.
    gate.hiring = true;
    await apply(job);
    expect(ctx.world.hrCandidate).toHaveLength(2);
  });

  it("an email on its way while the person is erased leaves no address behind", async () => {
    const { id, candidateId } = applicationRow(jobRow(), "Priya Nair");
    let sent = false;
    mail.transactional.mockImplementation(async ({ to, templateKey }) => {
      await candidates.eraseHrCandidate(as("hana"), candidateId);
      ctx.world.emailLog.push({ id: "late", to, template: templateKey, createdAt: new Date() });
      sent = true;
      return { ok: true, status: "SENT" };
    });
    await run(() => rejectHrApplication(as("rhea"), id, { fromStageId: "applied", reasonId: "skills", note: "", emailCandidate: true })).catch(() => undefined);
    await vi.waitFor(() => expect(sent).toBe(true));
    await vi.waitFor(() => expect([appOf(id).erasedAt === null, ctx.world.emailLog]).toEqual([false, []]));
  });

  it("the daily run removes emails to addresses that are nobody's now, and no other", async () => {
    applicationRow(jobRow(), "Priya Nair");
    const row = (rowId: string, to: string, template: string) => ctx.world.emailLog.push({ id: rowId, to, template, createdAt: daysAgo(1) });
    row("live", "Priya@mail.test", "hr.candidate_received");
    row("left", "gone@mail.test", "hr.candidate_received");
    row("left2", "gone@mail.test", "hr.candidate_message");
    row("staff", "gone@mail.test", "hr.other");
    await run(() => runHrHiringRetentionForOrg());
    expect(ctx.world.emailLog.map((m) => m.id)).toEqual(["live", "staff"]);
  });

  it("the daily run erases whom the settings say, once every job they applied for has been closed that long", async () => {
    Object.assign(ctx.world.hrHiringSettings[0], { candidateRetentionDays: 30, talentPoolDays: 60 });
    const closed = (days: number) => jobRow({ status: "CLOSED", closedAt: daysAgo(days) });
    const [old, recent, open] = [closed(31), closed(29), jobRow()];
    const due = applicationRow(old, "Due Person", { status: "REJECTED" });
    const pool = applicationRow(old, "Pool Person", { status: "REJECTED" }, { talentPool: true });
    const alsoOpen = applicationRow(old, "Open Person", { status: "REJECTED" });
    applicationRow(open, "", { candidateId: alsoOpen.candidateId });
    const alsoRecent = applicationRow(old, "Recent Person", { status: "HIRED" });
    applicationRow(recent, "", { candidateId: alsoRecent.candidateId, status: "REJECTED" });
    ctx.world.hrCandidate.push({ id: "z-alone", name: "Alone Person", email: "alone@mail.test", phone: null, phoneKey: null, talentPool: false, erasedAt: null, createdAt: daysAgo(31), updatedAt: new Date() });
    const names = () => ctx.world.hrCandidate.filter((c) => c.erasedAt === null).map((c) => c.name);
    expect(await run(() => candidates.runHrCandidateRetention(new Date()))).toEqual({ erased: 2, failed: 0 });
    expect(names()).toEqual(["Pool Person", "Open Person", "Recent Person"]);
    expect(appOf(due.id).status).toBe("REJECTED");
    expect(ctx.world.auditLog[0]).toMatchObject({ actorId: undefined, action: "hr.candidate_erased", metadata: { cause: "RETENTION" } });
    expect(await run(() => candidates.runHrCandidateRetention(new Date()))).toEqual({ erased: 0, failed: 0 });
    expect(await run(() => candidates.runHrCandidateRetention(new Date(Date.now() + 30 * DAY)))).toEqual({ erased: 2, failed: 0 });
    expect([appOf(pool.id).erasedAt !== null, names()]).toEqual([true, ["Open Person"]]);
  });

  it("the page tells when somebody will be erased, and nothing while a job is open", async () => {
    const job = jobRow({ status: "CLOSED", closedAt: daysAgo(10) });
    const { id, candidateId } = applicationRow(job, "Priya Nair", { status: "REJECTED" });
    const on = async () => (await run(() => getHrApplication(as("rhea"), id))).privacy.eraseOn;
    expect(await on()).toBe(new Date(Date.now() + 170 * DAY).toISOString());
    applicationRow(jobRow(), "", { candidateId });
    expect(await on()).toBeNull();
  });

  it("the export holds everything about the person and names no colleague", async () => {
    await apply(jobRow());
    const [application] = ctx.world.hrApplication;
    ctx.world.hrApplicationEvent.push({ id: "n1", applicationId: application.id, kind: "NOTE", at: new Date(), byId: "rhea", fromStageId: null, toStageId: null, text: "A good talk" });
    const text = JSON.stringify(await run(() => candidates.exportHrCandidate(as("hana"), application.candidateId)));
    for (const part of ["Priya Nair", "priya@mail.test", "98765", "18 lakh a year", "Brightpay", "A good talk", NOTICE, "Careers page"]) expect(text, part).toContain(part);
    for (const part of ["rhea", "Person ", "dataKeyEnc", "storageKey", '"ip"']) expect(text, part).not.toContain(part);
    expect(ctx.world.auditLog.at(-1)).toMatchObject({ action: "hr.candidate_exported", metadata: { counts: { applications: 1 } } });
    expect(await code(() => candidates.exportHrCandidate(as("hana"), "nothing"))).toEqual([404, "HR_CANDIDATE_NOT_FOUND"]);
  });
});
