/**
 * Programme phase 3 D3, D6 to D8: who sees what of an application, and what the hiring team does with it. In-memory workspace, real
 * encrypted files in a temporary folder, no email. Races on real rows are in tests/integration/hr-hiring.integration.test.ts.
 */
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addRecruiters, as, code, ctx, gate, org, refused, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";
import { applicationRow, appOf, daysAgo, eventsOf, jobRow } from "../helpers/hr-hiring-jobs.js";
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
const ai = vi.hoisted(() => ({ on: true, evidence: vi.fn(), update: vi.fn() }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({
  hrHiringAiOn: async () => ({ resumeFill: ai.on, evidence: ai.on, update: ai.on }),
  readHrResumeEvidence: ai.evidence,
  draftHrCandidateUpdate: ai.update
}));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
const mail = vi.hoisted(() => ({ transactional: vi.fn(), inApp: vi.fn() }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: mail.transactional, dispatchInAppToMany: mail.inApp }));

const svc = await import("../../src/services/hr-hiring/applications.service.js");
const lists = await import("../../src/services/hr-hiring/lists.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { encryptHrField } = await import("../../src/utils/hr-crypto.js");

let dir = "";
const PDF = () => ({ buffer: pdfFile([["Priya Nair", "TypeScript since 2019"]]), originalName: "Priya private.pdf" });
const get = (id: string, who = "rhea") => run(() => svc.getHrApplication(as(who), id));
const move = (id: string, fromStageId: string, toStageId: string, who = "rhea") => run(() => svc.moveHrApplication(as(who), id, { fromStageId, toStageId }));
const reject = (id: string, over: Record<string, unknown> = {}, who = "rhea") => run(() => svc.rejectHrApplication(as(who), id, { fromStageId: "applied", reasonId: "skills", note: "", emailCandidate: false, ...over }));
const status = (fn: () => Promise<unknown>) => run(fn).then(() => 200, (e) => e.statusCode as number);
const EVIDENCE = { readAt: "2026-12-25T06:00:00.000Z", rows: [{ skill: "TypeScript", quote: "TypeScript since 2019", page: 1, line: 2 }] };

beforeAll(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-hiring-"));
  setHrDocumentsDirForTests(dir);
  org.id = "3f0c2f3e-6f6b-4d0a-9a51-0c7f4a1f7a10";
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
  ai.on = true;
  mail.transactional.mockResolvedValue({ ok: true, status: "SENT" });
});

/** Priya, who applied to rhea's job, with her address and phone in every text somebody could have typed them into. */
function priya() {
  const job = jobRow();
  const made = applicationRow(
    job,
    "Priya Nair",
    {
      currentCompany: "Brightpay priya@mail.test",
      currentTitle: "Engineer",
      location: "Pune, call +91 98765 43210",
      answers: [{ question: "Why?", answer: "Write to priya@mail.test" }],
      referredById: "asha",
      referralRelationship: "Friend 98765 43210",
      referralNote: "Her mail is priya@mail.test"
    },
    { email: "priya@mail.test", phone: "+91 98765 43210", phoneKey: "9876543210" }
  );
  const row = appOf(made.id);
  row.expectedPayEnc = encryptHrField("18 lakh a year", { orgId: org.id, entity: "HrApplication", id: made.id, field: "expectedPay" });
  const say = (kind: string, text: string) => ctx.world.hrApplicationEvent.push({ id: `${kind}-${made.id}`, applicationId: made.id, kind, at: new Date(), byId: "rhea", fromStageId: null, toStageId: null, text });
  say("APPLIED_AGAIN", "This application gave the phone 98765 43210.");
  say("EMAILED", "Hello\nWrite to priya@mail.test");
  say("MERGED", "This application came from P, priya@mail.test.");
  say("NOTE", "Good talk. Reach her at +91 98765-43210 or priya@mail.test after six.");
  return { job, ...made };
}

describe("who sees what (D3)", () => {
  it("contact for the recruiter, hr:config and hr:view; the expected pay for those who work on it only", async () => {
    const { id } = priya();
    const seen = async (who: string) => {
      const view = await get(id, who);
      return [view.contact?.email ?? null, view.expectedPay];
    };
    expect(await seen("rhea")).toEqual(["priya@mail.test", "18 lakh a year"]);
    expect(await seen("hana")).toEqual(["priya@mail.test", "18 lakh a year"]);
    expect(await seen("hal")).toEqual(["priya@mail.test", null]);
    for (const who of ["ruth", "omar", "asha"]) expect(await code(() => svc.getHrApplication(as(who), id)), who).toEqual([404, "HR_APPLICATION_NOT_FOUND"]);
    expect(await code(() => svc.getHrApplication(as("rhea"), "nothing"))).toEqual([404, "HR_APPLICATION_NOT_FOUND"]);
  });

  it("a hiring manager gets no contact detail and no pay in any answer", async () => {
    const { id, job } = priya();
    applicationRow(job, "Priyanka Nair", {}, { phone: "+91 98765 43210", phoneKey: "9876543210" });
    // The recruiter sees the duplicate.
    expect(await get(id)).toMatchObject({ possibleDuplicate: true, possibleDuplicates: [{ name: "Priyanka Nair" }] });
    const hers = jobRow({ recruiterId: "ruth", hiringManagerId: "devi" });
    applicationRow(hers, "", { candidateId: appOf(id).candidateId });
    const view = await get(id, "tara");
    const answers = [view, await run(() => lists.getHrBoard(as("tara"), job, {})), await run(() => lists.listHrApplications(as("tara"), {}))];
    const text = JSON.stringify(answers);
    for (const secret of ["priya@", "98765", "43210", "18 lakh"]) expect(text, secret).not.toContain(secret);
    expect(view).toMatchObject({ contact: null, expectedPay: null, possibleDuplicate: false, possibleDuplicates: [], otherApplications: [], privacy: { eraseOn: null }, name: "Priya Nair" });
    expect(view.timeline.find((e) => e.kind === "NOTE")?.text).toContain("Good talk. Reach her at");
    expect(view.can).toMatchObject({ move: true, note: true, readEvidence: false, reject: false, withdraw: false, email: false, edit: false, addFile: false, draftUpdate: false, merge: false, erase: false, exportData: false });
    // Of the other job, which is not hers, the recruiter sees nothing.
    expect((await get(id)).otherApplications).toEqual([]);
    expect((await get(id, "hana")).otherApplications).toHaveLength(1);
  });

  it("a hiring manager cannot find a person by their address or phone", async () => {
    const { id } = priya();
    const find = async (who: string, q: string) => (await run(() => lists.listHrApplications(as(who), { q }))).items.map((i) => i.id);
    for (const q of ["priya@mail", "98765 43210"]) {
      expect(await find("rhea", q), q).toEqual([id]);
      expect(await find("hal", q), q).toEqual([id]);
      expect(await find("tara", q), q).toEqual([]);
    }
    expect(await find("tara", "priya")).toEqual([id]);
    expect(await find("ruth", "priya")).toEqual([]);
  });

  it("who may do what: 403 for somebody who only reads, 404 for a stranger", async () => {
    const { id } = priya();
    const calls: Array<[string, (who: string) => Promise<unknown>, number, number]> = [
      ["move", (w) => svc.moveHrApplication(as(w), id, { fromStageId: "applied", toStageId: "applied" }), 200, 403],
      ["note", (w) => svc.noteHrApplication(as(w), id, { text: "x" }), 200, 403],
      ["reject", (w) => svc.rejectHrApplication(as(w), id, { fromStageId: "applied", reasonId: "skills", note: "", emailCandidate: false }), 403, 403],
      ["withdraw", (w) => svc.withdrawHrApplication(as(w), id, { fromStageId: "applied" }), 403, 403],
      ["reopen", (w) => svc.reopenHrApplication(as(w), id), 403, 403],
      ["details", (w) => svc.updateHrCandidateDetails(as(w), id, DETAILS), 403, 403],
      ["email", (w) => svc.emailHrApplicant(as(w), id, { subject: "s", body: "b" }), 403, 403],
      ["draft", (w) => svc.draftHrApplicantUpdate(as(w), id), 403, 403],
      ["resume", (w) => svc.replaceHrResume(as(w), id, PDF()), 403, 403]
    ];
    for (const [name, call, manager, reader] of calls) {
      expect([await status(() => call("tara")), await status(() => call("hal")), await status(() => call("ruth")), await status(() => call("omar"))], name).toEqual([manager, reader, 404, 404]);
    }
  });
});

const DETAILS = { name: "Priya Nair", email: "priya@mail.test", phone: "+91 98765 43210", currentCompany: "Brightpay", currentTitle: "Engineer", experienceYears: 4.5, noticeDays: 30, location: "Pune" };

describe("somebody who also applied to a job the caller does not work on (D5)", () => {
  const STORED = { email: "priya@mail.test", phone: "+91 98765 43210", phoneKey: "9876543210" };
  /** Priya is ruth's. rhea has added the same address with a name and a phone of her own. */
  function shared() {
    const [mine, hers] = [jobRow(), jobRow({ recruiterId: "ruth", hiringManagerId: "devi" })];
    const theirs = applicationRow(hers, "Priya Nair", { sentName: "Priya Nair" }, STORED);
    const added = applicationRow(mine, "", { candidateId: theirs.candidateId, source: "ADDED", addedById: "rhea", sentName: "Guess Work", sentPhone: "+91 11111 22222", stageAt: daysAgo(9) });
    eventsOf(added.id)[0].text = "This application gave the name Guess Work and the phone +91 11111 22222.";
    return { mine, theirs, id: added.id, candidateId: theirs.candidateId };
  }
  const SHOWN = { ...DETAILS, name: "Guess Work", phone: "+91 11111 22222", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "" };
  const found = async (who: string, q: string) => (await run(() => lists.listHrApplications(as(who), { q }))).items.map((i) => i.id);

  it("they see what was sent with their own application, in every answer", async () => {
    const { id, mine } = shared();
    // A second person with the stored phone: a hint about a duplicate would confirm it.
    const probe = applicationRow(mine, "Probe Person", {}, { phone: STORED.phone, phoneKey: STORED.phoneKey });
    await run(() => svc.replaceHrResume(as("rhea"), id, PDF()));
    ai.update.mockResolvedValue({ subject: "s", body: "b" });
    await run(() => svc.draftHrApplicantUpdate(as("rhea"), id));
    await run(() => svc.emailHrApplicant(as("rhea"), id, { subject: "Hello", body: "See you" }));
    const view = await get(id);
    expect(view).toMatchObject({ name: "Guess Work", contact: { email: "priya@mail.test", phone: "+91 11111 22222" }, resume: { fileName: "Résumé Guess Work.pdf" }, possibleDuplicate: false, can: { edit: true } });
    expect(view.timeline.find((e) => e.kind === "APPLIED")?.text).toBeNull();
    expect((await get(probe.id)).possibleDuplicates).toEqual([]);
    const board = await run(() => lists.getHrBoard(as("rhea"), mine, {}));
    const list = await run(() => lists.listHrApplications(as("rhea"), {}));
    const dashboard = await run(() => lists.getHrHiringDashboard(as("rhea")));
    const file = await run(() => svc.downloadHrResume(as("rhea"), id));
    expect(board.columns[0].items.map((c) => c.name)).toEqual(["Guess Work", "Probe Person"]);
    expect(dashboard.waitingList.map((w) => w.name)).toEqual(["Guess Work"]);
    expect(file.fileName).toBe("Résumé Guess Work.pdf");
    expect(ai.update.mock.calls[0][0].firstName).toBe("Guess");
    expect(mail.transactional.mock.calls[0][0].vars.name).toBe("Guess Work");
    expect(JSON.stringify([view, board, list, dashboard])).not.toContain("Nair");
    expect(JSON.stringify([view, board, list.items.filter((i) => i.id === id), dashboard])).not.toContain("43210");
    // Whoever may see every application sees the person's own row.
    for (const who of ["hana", "hal"]) expect(await get(id, who), who).toMatchObject({ name: "Priya Nair", contact: { phone: STORED.phone } });
  });

  it("the search finds them by what is shown, and never by what is not", async () => {
    const { id, theirs } = shared();
    for (const q of ["Nair", "98765 43210", "43210"]) expect(await found("rhea", q), q).toEqual([]);
    for (const q of ["guess", "11111 22222", "priya@mail"]) expect(await found("rhea", q), q).toEqual([id]);
    expect(await found("tara", "Nair")).toEqual([]);
    expect(await found("tara", "guess")).toEqual([id]);
    expect(await found("ruth", "Nair")).toEqual([theirs.id]);
    expect((await found("hal", "Nair")).sort()).toEqual([theirs.id, id].sort());
  });

  it("they change the work details, not the person; the refusal is the same for a right and a wrong guess", async () => {
    const { id, candidateId } = shared();
    const person = () => ctx.world.hrCandidate.find((c) => c.id === candidateId)!;
    const update = (over: Record<string, unknown>, who = "rhea") => svc.updateHrCandidateDetails(as(who), id, { ...SHOWN, ...over });
    const refusals = [];
    for (const over of [{ name: "Priya Nair" }, { name: "Someone" }, { phone: STORED.phone }, { phone: "+91 33333 44444" }, { email: "other@mail.test" }]) refusals.push(await refused(() => update({ ...over, currentTitle: "Lead" })));
    expect(new Set(refusals.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(refusals[0]).toEqual([403, "HR_CANDIDATE_SHARED", expect.stringMatching(/HR configuration permission/)]);
    expect(appOf(id).currentTitle).toBeNull();
    expect(await run(() => update({ currentTitle: "Lead" }))).toMatchObject({ name: "Guess Work", currentTitle: "Lead" });
    expect(person()).toMatchObject({ name: "Priya Nair", ...STORED });
    expect(ctx.world.auditLog.at(-1)?.metadata).toMatchObject({ changed: ["currentTitle"] });
    await run(() => update({ name: "Priya R Nair", phone: STORED.phone }, "hana"));
    expect(person()).toMatchObject({ name: "Priya R Nair", ...STORED });
  });

  it("a hiring manager sees the corrected name while there is nothing else", async () => {
    const { id } = applicationRow(jobRow(), "Prya Nair");
    await run(() => svc.updateHrCandidateDetails(as("rhea"), id, { ...DETAILS, email: "prya@mail.test" }));
    expect((await get(id, "tara")).name).toBe("Priya Nair");
    expect(await found("tara", "Priya")).toEqual([id]);
  });
});

describe("moving (D6)", () => {
  it("needs the stage the caller saw, a stage of this job, and an application in progress", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    expect(await move(id, "applied", "interview", "tara")).toMatchObject({ stageId: "interview", status: "ACTIVE", stageDays: 0 });
    expect(await code(() => svc.moveHrApplication(as("rhea"), id, { fromStageId: "applied", toStageId: "offer" }))).toEqual([409, "HR_APPLICATION_CHANGED"]);
    expect(await code(() => svc.moveHrApplication(as("rhea"), id, { fromStageId: "interview", toStageId: "nowhere" }))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    await move(id, "interview", "screening");
    // The furthest stage is kept for the numbers.
    expect(appOf(id).reachedKind).toBe("INTERVIEW");
    await reject(id, { fromStageId: "screening" });
    expect(await code(() => svc.moveHrApplication(as("rhea"), id, { fromStageId: "screening", toStageId: "offer" }))).toEqual([409, "HR_APPLICATION_STATE"]);
    expect(eventsOf(id).map((e) => [e.kind, e.fromStageId, e.toStageId])).toEqual([["APPLIED", null, "applied"], ["MOVED", "applied", "interview"], ["MOVED", "interview", "screening"], ["REJECTED", null, null]]);
  });

  it("into Hired and out of it is for those who work on the job, and only while an opening is left", async () => {
    const job = jobRow();
    const [a, b] = [applicationRow(job, "Priya Nair"), applicationRow(job, "Ravi Kumar")];
    expect((await refused(() => svc.moveHrApplication(as("tara"), a.id, { fromStageId: "applied", toStageId: "hired" })))[0]).toBe(403);
    const hired = await move(a.id, "applied", "hired");
    expect(hired).toMatchObject({ status: "HIRED", can: { move: true, reject: false, withdraw: false } });
    expect((await get(a.id, "tara")).can.move).toBe(false);
    expect(await code(() => svc.moveHrApplication(as("rhea"), b.id, { fromStageId: "applied", toStageId: "hired" }))).toEqual([409, "HR_JOB_FULL"]);
    expect(await code(() => svc.rejectHrApplication(as("rhea"), a.id, { fromStageId: "hired", reasonId: "skills", note: "", emailCandidate: false }))).toEqual([409, "HR_APPLICATION_STATE"]);
    expect((await refused(() => svc.moveHrApplication(as("tara"), a.id, { fromStageId: "hired", toStageId: "offer" })))[0]).toBe(403);
    await move(a.id, "hired", "offer");
    expect(appOf(a.id)).toMatchObject({ status: "ACTIVE", hiredAt: null, reachedKind: "OFFER" });
    await move(b.id, "applied", "hired");
    ctx.world.hrJob[0].status = "CLOSED";
    ctx.world.hrJob[0].openings = 5;
    expect(await code(() => svc.moveHrApplication(as("rhea"), a.id, { fromStageId: "offer", toStageId: "hired" }))).toEqual([409, "HR_APPLICATION_STATE"]);
  });
});

describe("a closed job", () => {
  it("keeps its hires: leaving Hired there could not be undone", async () => {
    const { id } = applicationRow(jobRow({ status: "CLOSED", closedAt: daysAgo(1) }), "Priya Nair", { status: "HIRED" });
    expect((await get(id)).can.move).toBe(false);
    expect(await code(() => svc.moveHrApplication(as("rhea"), id, { fromStageId: "hired", toStageId: "offer" }))).toEqual([409, "HR_APPLICATION_STATE"]);
    expect(appOf(id)).toMatchObject({ status: "HIRED", stageId: "hired" });
  });
});

describe("ending and reopening (D6)", () => {
  it("a rejection needs a listed reason, stays inside, and emails only when asked, without the reason", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    expect(await code(() => svc.rejectHrApplication(as("rhea"), id, { fromStageId: "applied", reasonId: "gone", note: "", emailCandidate: true }))).toEqual([422, "HR_CANDIDATE_INVALID"]);
    const quiet = await reject(id, { note: "a private note" });
    expect(quiet).toMatchObject({ status: "REJECTED", rejection: { reason: "Must-have skills missing", by: { id: "rhea" } }, can: { reopen: true, reject: false } });
    await new Promise((r) => setTimeout(r, 5));
    expect(mail.transactional).not.toHaveBeenCalled();
    await run(() => svc.reopenHrApplication(as("rhea"), id));
    expect(appOf(id)).toMatchObject({ status: "ACTIVE", stageId: "applied", rejectionReasonId: null, rejectedAt: null, activeKey: expect.any(String) });
    await reject(id, { note: "a private note", emailCandidate: true });
    await vi.waitFor(() => expect(eventsOf(id).filter((e) => e.kind === "EMAILED")).toHaveLength(1));
    const sent = mail.transactional.mock.calls[0][0];
    expect(sent).toMatchObject({ to: "priya@mail.test", templateKey: "hr.candidate_rejected", skipBcc: true });
    expect(JSON.stringify(sent)).not.toMatch(/private note|skills missing/i);
  });

  it("the rejection stands when its email fails, and the timeline says so", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    mail.transactional.mockResolvedValue({ ok: false, status: "FAILED" });
    await reject(id, { emailCandidate: true });
    await vi.waitFor(() => expect(eventsOf(id).map((e) => e.kind)).toEqual(["APPLIED", "REJECTED", "EMAIL_FAILED"]));
    expect(appOf(id).status).toBe("REJECTED");
  });

  it("two at once: the second is told. Reopening is refused on a closed job and beside another application in progress", async () => {
    const job = jobRow();
    const { id, candidateId } = applicationRow(job, "Priya Nair");
    await run(() => svc.withdrawHrApplication(as("rhea"), id, { fromStageId: "applied" }));
    expect(await code(() => svc.rejectHrApplication(as("rhea"), id, { fromStageId: "applied", reasonId: "skills", note: "", emailCandidate: false }))).toEqual([409, "HR_APPLICATION_CHANGED"]);
    const again = applicationRow(job, "", { candidateId });
    expect(await code(() => svc.reopenHrApplication(as("rhea"), id))).toEqual([409, "HR_APPLICATION_EXISTS"]);
    await reject(again.id);
    ctx.world.hrJob[0].status = "CLOSED";
    expect(await code(() => svc.reopenHrApplication(as("rhea"), id))).toEqual([409, "HR_APPLICATION_STATE"]);
  });

  it("while the module is off an application can be read, rejected and withdrawn, nothing else", async () => {
    const job = jobRow();
    const [a, b] = [applicationRow(job, "Priya Nair"), applicationRow(job, "Ravi Kumar")];
    gate.hiring = false;
    expect((await get(a.id)).can).toMatchObject({ move: false, reject: true, withdraw: true, note: false, email: false, edit: false, addFile: false, readEvidence: false });
    for (const call of [
      () => svc.moveHrApplication(as("rhea"), a.id, { fromStageId: "applied", toStageId: "offer" }),
      () => svc.noteHrApplication(as("rhea"), a.id, { text: "x" }),
      () => svc.emailHrApplicant(as("rhea"), a.id, { subject: "s", body: "b" }),
      () => svc.updateHrCandidateDetails(as("rhea"), a.id, DETAILS)
    ])
      expect(await code(call)).toEqual([403, "HRMS_MODULE_OFF"]);
    expect((await reject(a.id)).status).toBe("REJECTED");
    expect((await run(() => svc.withdrawHrApplication(as("rhea"), b.id, { fromStageId: "applied" }))).status).toBe("WITHDRAWN");
    expect(await code(() => svc.reopenHrApplication(as("rhea"), a.id))).toEqual([403, "HRMS_MODULE_OFF"]);
  });
});

describe("notes, details and messages", () => {
  it("details change the person and this application; another person's address is refused; the old address leaves the email log", async () => {
    const job = jobRow();
    const { id } = applicationRow(job, "Priya Nair");
    applicationRow(job, "Ravi Kumar");
    ctx.world.emailLog.push({ id: "m1", to: "priya@mail.test", template: "hr.candidate_received" }, { id: "m2", to: "priya@mail.test", template: "other" });
    const update = (over: Record<string, unknown>) => svc.updateHrCandidateDetails(as("rhea"), id, { ...DETAILS, ...over });
    expect(await code(() => update({ email: "ravi@mail.test" }))).toEqual([409, "HR_APPLICATION_EXISTS"]);
    const view = await run(() => update({ email: " New@Mail.Test ", phone: "" }));
    expect(view).toMatchObject({ contact: { email: "new@mail.test", phone: "" }, headline: "Engineer at Brightpay", experienceYears: 4.5 });
    expect(ctx.world.emailLog.map((m) => m.id)).toEqual(["m2"]);
    expect(ctx.world.auditLog.at(-1)?.metadata).toMatchObject({ changed: ["email", "phone", "currentCompany", "currentTitle", "experienceYears", "noticeDays", "location"] });
  });

  it("a message is sent through the candidate template and kept in the timeline; one that fails says so and is not", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    mail.transactional.mockResolvedValueOnce({ ok: false, status: "FAILED" });
    const send = () => svc.emailHrApplicant(as("rhea"), id, { subject: "Your\ninterview", body: "Hello,\nsee you." });
    expect(await code(send)).toEqual([502, "HR_CANDIDATE_EMAIL_FAILED"]);
    expect(eventsOf(id)).toHaveLength(1);
    const view = await run(send);
    expect(view.timeline[0]).toMatchObject({ kind: "EMAILED", text: "Your interview\nHello,\nsee you.", by: { id: "rhea" } });
    expect(mail.transactional.mock.calls[1][0].vars).toMatchObject({ subject: "Your interview", companyName: "Acme", name: "Priya Nair" });
  });

  it("once a message has left, the answer is never a failure to try again", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    const transaction = ctx.client.$transaction;
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = (times: number) => {
      let left = times;
      ctx.client.$transaction = async (...args: unknown[]) => {
        if (left-- > 0) throw Object.assign(new Error("deadlock on Priya Nair"), { code: "P2034" });
        return transaction(...args);
      };
    };
    const send = () => run(() => svc.emailHrApplicant(as("rhea"), id, { subject: "Hello", body: "See you" }));
    failing(2);
    expect((await send()).timeline[0]).toMatchObject({ kind: "EMAILED", text: "Hello\nSee you" });
    failing(1000);
    await send();
    ctx.client.$transaction = transaction;
    expect(mail.transactional).toHaveBeenCalledTimes(2);
    expect(ctx.world.auditLog.filter((a) => a.action === "hr.candidate_emailed")).toHaveLength(1);
    expect(JSON.stringify(logged.mock.calls)).toContain("HR_REQUEST_BUSY");
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/Priya|mail\.test|See you/);
    logged.mockRestore();
  });

  it("the update draft gets a first name, the job, the stage and the days, and nothing else", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair", { stageAt: daysAgo(4) });
    ai.update.mockResolvedValue({ subject: "s", body: "b" });
    await run(() => svc.draftHrApplicantUpdate(as("rhea"), id));
    expect(ai.update).toHaveBeenCalledWith({ firstName: "Priya", jobTitle: "Backend engineer", stageName: "Applied", waitingDays: 4 }, "rhea");
  });
});

describe("the résumé and its evidence (D7 to D9)", () => {
  it("is stored encrypted, served under the person's name with an audit, and a new one shreds the old and its evidence", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    expect(await code(() => svc.downloadHrResume(as("rhea"), id))).toEqual([404, "HR_APPLICATION_NOT_FOUND"]);
    expect(await code(() => svc.replaceHrResume(as("rhea"), id, { buffer: Buffer.from("not a pdf"), originalName: "a.pdf" }))).toEqual([422, "HR_RESUME_INVALID"]);
    const first = await run(() => svc.replaceHrResume(as("rhea"), id, PDF()));
    expect(first.resume).toMatchObject({ fileName: "Résumé Priya Nair.pdf", mime: "application/pdf" });
    const file = await run(() => svc.downloadHrResume(as("tara"), id));
    expect([file.bytes.equals(PDF().buffer), file.fileName]).toEqual([true, "Résumé Priya Nair.pdf"]);
    expect(ctx.world.auditLog.at(-1)).toMatchObject({ actorId: "tara", action: "hr.resume_opened" });
    const names = () => fsp.readdir(path.join(dir, org.id));
    expect((await fsp.readFile(path.join(dir, org.id, (await names())[0]))).includes("%PDF")).toBe(false);

    ai.evidence.mockResolvedValue(EVIDENCE);
    expect((await run(() => svc.readHrApplicantEvidence(as("tara"), id))).evidence).toEqual(EVIDENCE);
    const second = await run(() => svc.replaceHrResume(as("rhea"), id, PDF()));
    expect([second.evidence, second.resume?.id === first.resume?.id]).toEqual([null, false]);
    expect(ctx.world.hrCandidateFile.find((f) => f.id === first.resume?.id)).toMatchObject({ currentKey: null, dataKeyEnc: null, storageKey: null, shreddedAt: expect.any(Date) });
    expect(await names()).toHaveLength(1);
  });

  it("a résumé replaced between its row and its bytes: the new one is served", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    await run(() => svc.replaceHrResume(as("rhea"), id, PDF()));
    const newer = { buffer: pdfFile([["The newer file"]]), originalName: "new.pdf" };
    const { findUnique } = ctx.client.hrCandidateFile;
    let once = true;
    ctx.client.hrCandidateFile.findUnique = async (args: { select?: object }) => {
      const row = await findUnique(args);
      if (once && args.select && "storageKey" in args.select) {
        once = false;
        await svc.replaceHrResume(as("rhea"), id, newer);
      }
      return row;
    };
    const file = await run(() => svc.downloadHrResume(as("rhea"), id));
    expect(file.bytes.equals(pdfFile([["The newer file"]]))).toBe(true);
    // A file that is really gone still fails.
    for (const name of await fsp.readdir(path.join(dir, org.id))) await fsp.rm(path.join(dir, org.id, name));
    await expect(run(() => svc.downloadHrResume(as("rhea"), id))).rejects.toThrow();
  });

  it("evidence of a file replaced while it was read is not kept", async () => {
    const { id } = applicationRow(jobRow(), "Priya Nair");
    expect(await code(() => svc.readHrApplicantEvidence(as("rhea"), id))).toEqual([404, "HR_APPLICATION_NOT_FOUND"]);
    await run(() => svc.replaceHrResume(as("rhea"), id, PDF()));
    ai.evidence.mockImplementation(async () => {
      await svc.replaceHrResume(as("rhea"), id, PDF());
      return EVIDENCE;
    });
    expect(await code(() => svc.readHrApplicantEvidence(as("rhea"), id))).toEqual([409, "HR_APPLICATION_CHANGED"]);
    expect(appOf(id).evidence).toBeNull();
  });
});

describe("the board, the list and the numbers (D6, D7, D14)", () => {
  const list = async (query: object, who = "rhea") => (await run(() => lists.listHrApplications(as(who), query))).items.map((i) => i.name);

  it("order is time alone: neither evidence nor experience nor answers change it, and no score is in any answer", async () => {
    const job = jobRow();
    applicationRow(job, "Third", { appliedAt: daysAgo(1), experienceYears: 20, evidence: EVIDENCE, answers: [{ question: "q", answer: "best" }] });
    applicationRow(job, "First", { appliedAt: daysAgo(3) });
    applicationRow(job, "Second", { appliedAt: daysAgo(2), experienceYears: 9 });
    const board = await run(() => lists.getHrBoard(as("rhea"), job, {}));
    expect(board.columns.map((c) => c.stage.id)).toEqual(["applied", "screening", "interview", "offer", "hired"]);
    expect([board.columns[0].total, board.columns[0].items.map((c) => c.name)]).toEqual([3, ["First", "Second", "Third"]]);
    expect(await list({})).toEqual(["First", "Second", "Third"]);
    expect(JSON.stringify(board)).not.toMatch(/score|rank|match|fit/i);
    await expect(run(() => lists.listHrApplications(as("rhea"), { sort: "experience" }))).rejects.toThrow();
  });

  it("the states, waiting by the stage's own days, and the talent pool", async () => {
    const [job, other] = [jobRow(), jobRow({ recruiterId: "ruth" })];
    applicationRow(job, "Waits", { stageAt: daysAgo(5), appliedAt: daysAgo(9) });
    applicationRow(job, "Fresh", { stageAt: daysAgo(4), appliedAt: daysAgo(8) });
    applicationRow(job, "Interviewing", { stageId: "interview", stageAt: daysAgo(6), appliedAt: daysAgo(7) });
    applicationRow(job, "Kept", { status: "REJECTED", appliedAt: daysAgo(6) }, { talentPool: true });
    const busy = applicationRow(job, "Busy", { status: "REJECTED", appliedAt: daysAgo(5) }, { talentPool: true });
    applicationRow(other, "", { candidateId: busy.candidateId });
    applicationRow(job, "Gone", { status: "WITHDRAWN", erasedAt: new Date(), appliedAt: daysAgo(4) });
    expect(await list({ state: "WAITING" })).toEqual(["Waits"]);
    expect(await list({ state: "ACTIVE" })).toEqual(["Waits", "Fresh", "Interviewing"]);
    expect(await list({ state: "REJECTED" })).toEqual(["Kept", "Busy"]);
    expect(await list({ state: "TALENT_POOL" })).toEqual(["Kept"]);
    expect(await list({ state: "TALENT_POOL" }, "tara")).toEqual([]);
    expect(await list({ state: "WITHDRAWN" })).toEqual([]);
    expect(await list({ stageId: "interview", jobId: job })).toEqual(["Interviewing"]);
    expect(await list({ jobId: other })).toEqual([]);
  });

  it("the dashboard counts one's own jobs, whole days, and lists who waits longest", async () => {
    const [job, hers] = [jobRow({ openedAt: daysAgo(30) }), jobRow({ recruiterId: "ruth" })];
    applicationRow(job, "Waits", { stageAt: daysAgo(6), appliedAt: daysAgo(20) });
    applicationRow(job, "Longer", { stageAt: daysAgo(9), appliedAt: daysAgo(10), stageId: "screening", reachedKind: "SCREENING", source: "REFERRAL" });
    applicationRow(job, "Hired", { status: "HIRED", appliedAt: daysAgo(15), hiredAt: daysAgo(5) });
    applicationRow(hers, "Other", { stageAt: daysAgo(30) });
    const mine = await run(() => lists.getHrHiringDashboard(as("rhea")));
    expect(mine).toMatchObject({ openJobs: 2, maxOpenJobs: 5, activeCandidates: 2, waiting: 2, hires: 1, averageDaysToHire: 10, averageDaysToFill: 25 });
    expect(mine.waitingList.map((w) => [w.name, w.stageName, w.stageDays])).toEqual([["Longer", "Screening", 9], ["Waits", "Applied", 6]]);
    expect(mine.funnel.map((f) => f.count)).toEqual([3, 2, 1, 1, 1]);
    expect(mine.sources).toEqual([{ source: { id: "CAREERS", name: "Careers page" }, applications: 2, hired: 1 }, { source: { id: "REFERRAL", name: "Referral" }, applications: 1, hired: 0 }]);
    expect((await run(() => lists.getHrHiringDashboard(as("hal")))).waiting).toBe(3);
    for (const who of ["tara", "omar"]) expect((await code(() => lists.getHrHiringDashboard(as(who))))[0]).toBe(403);
  });
});

describe("audits", () => {
  it("hold ids and codes: no name, address, note, message or reason", async () => {
    const { id } = priya();
    await run(() => svc.noteHrApplication(as("rhea"), id, { text: "a private note" }));
    await run(() => svc.emailHrApplicant(as("rhea"), id, { subject: "Hello there", body: "see you" }));
    await run(() => svc.updateHrCandidateDetails(as("rhea"), id, DETAILS));
    await move(id, "applied", "interview");
    await reject(id, { fromStageId: "interview", note: "a private note" });
    expect(ctx.world.auditLog.map((a) => a.action)).toEqual(["hr.application_noted", "hr.candidate_emailed", "hr.candidate_updated", "hr.application_moved", "hr.application_rejected"]);
    const text = JSON.stringify(ctx.world.auditLog);
    for (const secret of ["Priya", "Nair", "priya@", "43210", "private note", "Hello there", "see you", "Brightpay", "skills"]) expect(text, secret).not.toContain(secret);
  });
});
