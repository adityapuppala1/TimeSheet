/**
 * Many résumés at once: who may, what is kept, what the table says, and that nobody is a candidate before the save. In-memory
 * workspace, real encrypted files in a temporary folder, no AI and no email.
 */
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrResumeBatchView } from "@timesheet/shared";
import { AppError } from "../../src/middleware/error.js";
import { addRecruiters, as, code, ctx, gate, org, run, setUpHiringWorld } from "../helpers/hr-hiring-world.js";
import { appOf, jobRow, SETTINGS } from "../helpers/hr-hiring-jobs.js";
import { docxFile, pdfFile, zipFile } from "../helpers/hr-resume-files.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => (await import("../helpers/hr-hiring-world.js")).hrmsSettingsMock());
vi.mock("../../src/services/plan-limits.service.js", () => ({ getPlanningEntitlements: async () => ({ maxOpenJobs: 5 }) }));
const scan = vi.hoisted(() => ({ clean: vi.fn() }));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: scan.clean }));
const quota = vi.hoisted(() => ({ reserve: vi.fn() }));
vi.mock("../../src/services/hr-documents/document-quota.js", () => ({
  assertHrStorageRoom: async () => undefined,
  consumeHrStorageReservation: async () => undefined,
  holdWorkspaceStorageForHr: async () => ({ settle: async () => undefined, release: async () => undefined }),
  releaseHrStorageReservation: async () => undefined,
  reserveHrStorage: quota.reserve
}));
const ai = vi.hoisted(() => ({ on: false, fill: vi.fn() }));
vi.mock("../../src/services/hr-hiring/ai/index.js", () => ({ hrHiringAiOn: async () => ({ resumeFill: ai.on, evidence: false, update: false }), fillHrResumeLines: ai.fill }));
vi.mock("../../src/services/hr-hiring/company.js", () => ({ hrCompanyName: async () => "Acme" }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: vi.fn(), dispatchInAppToMany: vi.fn() }));

const bulk = await import("../../src/services/hr-hiring/bulk/batches.service.js");
const store = await import("../../src/services/hr-hiring/bulk/store.js");
const { findInHrResume, nameFromHrFile } = await import("../../src/services/hr-hiring/bulk/read.js");
const { eraseHrCandidate } = await import("../../src/services/hr-hiring/candidates.service.js");
const { addHrCandidate } = await import("../../src/services/hr-hiring/additions.js");
const { readHrApplicationResume } = await import("../../src/services/hr-hiring/files.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");

let dir = "";
const kept = async () => fsp.readdir(path.join(dir, org.id)).catch(() => [] as string[]);
const cv = (name: string, email: string, fileName = `${name}.pdf`) => ({ buffer: pdfFile([[name, `Email: ${email}`, "Phone: +91 98765 43210", "2016 - 2020 Engineer"]]), originalName: fileName });
const start = (jobId: string, who = "rhea") => run(() => bulk.createHrResumeBatch(as(who), { jobId, personInformed: true }));
const send = (batchId: string, file: { buffer: Buffer; originalName: string }, who = "rhea") => run(() => bulk.addHrResumeFile(as(who), batchId, file));
const look = (batchId: string, who = "rhea") => run(() => bulk.getHrResumeBatch(as(who), batchId));
const zip = (batchId: string, buffer: Buffer, done: () => void = () => undefined) => run(() => bulk.addHrResumeZip(as("rhea"), batchId, buffer, done));
async function settled(batchId: string): Promise<HrResumeBatchView> {
  let view = await look(batchId);
  await vi.waitFor(async () => {
    view = await look(batchId);
    expect(view.working).toBe(false);
  }, 20_000);
  return view;
}
const ids = (view: HrResumeBatchView) => view.items.filter((i) => i.state === "READY").map((i) => i.id);
const save = (view: HrResumeBatchView, itemIds = ids(view)) => run(() => bulk.saveHrResumeBatch(as("rhea"), view.id, { itemIds, sourceId: null }));

beforeAll(async () => {
  org.id = "3f0c2f3e-6f6b-4d0a-9a51-0c7f4a1f7a12";
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-bulk-"));
  setHrDocumentsDirForTests(dir);
});
afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.resetAllMocks();
  ai.on = false;
  await fsp.rm(path.join(dir, org.id), { recursive: true, force: true });
  setUpHiringWorld();
  addRecruiters();
  ctx.world.hrHiringSettings.push({ id: "default", ...SETTINGS, version: 1, updatedById: "hana" });
});

describe("who may", () => {
  it("only somebody who may add a candidate to the job, and only to their own upload", async () => {
    const job = jobRow();
    const { id } = await start(job);
    for (const who of ["ruth", "tara", "omar"]) expect((await code(() => bulk.createHrResumeBatch(as(who), { jobId: job, personInformed: true })))[0], who).toBeGreaterThanOrEqual(403);
    for (const who of ["ruth", "hana", "omar"]) {
      expect(await code(() => bulk.getHrResumeBatch(as(who), id)), who).toEqual([404, "HR_RESUME_BATCH_NOT_FOUND"]);
      expect(await code(() => bulk.addHrResumeFile(as(who), id, cv("Asha Rao", "asha@mail.test"))), who).toEqual([404, "HR_RESUME_BATCH_NOT_FOUND"]);
    }
    // The job went to somebody else meanwhile.
    ctx.world.hrJob[0]!.recruiterId = "ruth";
    expect(await code(() => bulk.getHrResumeBatch(as("rhea"), id))).toEqual([404, "HR_RESUME_BATCH_NOT_FOUND"]);
    expect((await run(() => bulk.listHrResumeBatches(as("rhea")))).items).toEqual([]);
  });

  it("needs the confirmation, an open job, and the module", async () => {
    const job = jobRow();
    await expect(run(() => bulk.createHrResumeBatch(as("rhea"), { jobId: job }))).rejects.toThrow();
    ctx.world.hrJob[0]!.status = "CLOSED";
    expect(await code(() => bulk.createHrResumeBatch(as("rhea"), { jobId: job, personInformed: true }))).toEqual([409, "HR_JOB_STATE"]);
    ctx.world.hrJob[0]!.status = "OPEN";
    gate.hiring = false;
    expect(await code(() => bulk.createHrResumeBatch(as("rhea"), { jobId: job, personInformed: true }))).toEqual([403, "HRMS_MODULE_OFF"]);
    gate.hiring = true;
  });

  it("five open uploads at a time", async () => {
    const job = jobRow();
    for (let i = 0; i < 5; i++) await start(job);
    expect(await code(() => bulk.createHrResumeBatch(as("rhea"), { jobId: job, personInformed: true }))).toEqual([409, "HR_RESUME_BATCH_LIMIT"]);
  });
});

describe("files", () => {
  it("without AI: the name from the file, email and phone from the text; nobody is a candidate, and nothing readable is stored", async () => {
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test", "Asha_Rao-CV (2).pdf"));
    const view = await settled(id);
    expect(view.items).toMatchObject([{ state: "READY", read: "TEXT", fileName: "Asha_Rao-CV (2).pdf", details: { name: "Asha Rao", email: "asha@mail.test", phone: "+91 98765 43210" }, alreadyApplied: false, sameAs: null }]);
    expect(ctx.world.hrCandidate).toEqual([]);
    expect(ctx.world.hrApplication).toEqual([]);
    const stored = JSON.stringify([ctx.world.hrResumeBatchItem, ctx.world.hrCandidateFile, ctx.world.auditLog]);
    for (const text of ["Asha", "asha@", "98765"]) expect(stored).not.toContain(text);
    expect(await kept()).toHaveLength(1);
  });

  it("a wrong type, an empty file, a virus and a full quota are listed with their reason, and nothing of them is kept", async () => {
    const { id } = await start(jobRow());
    await send(id, { buffer: Buffer.from("MZ this is a program"), originalName: "cv.pdf" });
    await send(id, { buffer: pdfFile([["x"]]), originalName: "cv.docx" });
    await send(id, { buffer: Buffer.alloc(0), originalName: "empty.pdf" });
    scan.clean.mockRejectedValueOnce(new AppError(422, "infected"));
    await send(id, cv("Virus", "v@mail.test"));
    quota.reserve.mockRejectedValueOnce(new AppError(409, "full", { code: "HR_STORAGE_FULL" }));
    await send(id, cv("Big", "b@mail.test"));
    expect((await settled(id)).items.map((i) => [i.state, i.reason])).toEqual([["REFUSED", "WRONG_TYPE"], ["REFUSED", "WRONG_TYPE"], ["REFUSED", "EMPTY"], ["REFUSED", "UNSAFE"], ["REFUSED", "NO_ROOM"]]);
    expect([await kept(), ctx.world.hrCandidateFile]).toEqual([[], []]);
  });

  it("a scanner that does not answer fails the request instead of blaming the file", async () => {
    const { id } = await start(jobRow());
    scan.clean.mockRejectedValueOnce(new AppError(503, "no scanner"));
    await expect(send(id, cv("Asha", "a@mail.test"))).rejects.toMatchObject({ statusCode: 503 });
    expect(ctx.world.hrResumeBatchItem).toEqual([]);
  });

  it("50 files and no more", async () => {
    const { id } = await start(jobRow());
    for (let i = 1; i <= 50; i++) ctx.world.hrResumeBatchItem.push({ id: `i${i}`, batchId: id, position: i, state: "REFUSED", reason: "EMPTY", detailsEnc: null, applicationId: null });
    expect(await code(() => bulk.addHrResumeFile(as("rhea"), id, cv("Asha", "a@mail.test")))).toEqual([409, "HR_RESUME_BATCH_FULL"]);
    expect(await kept()).toEqual([]);
  });

  it("with AI on, its answer is used, and a failure falls back to the text", async () => {
    ai.on = true;
    ai.fill.mockResolvedValueOnce({ name: "Asha R. Rao", email: "not an address", phone: "", currentCompany: "Brightpay", currentTitle: "Engineer", experienceYears: 4, location: "Pune" });
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await settled(id);
    ai.fill.mockRejectedValueOnce(new AppError(409, "stopped", { code: "HR_AI_PROVIDER" }));
    await send(id, cv("Ben Cruz", "ben@mail.test"));
    expect((await settled(id)).items).toMatchObject([
      { read: "AI", details: { name: "Asha R. Rao", email: "asha@mail.test", currentCompany: "Brightpay", experienceYears: 4 } },
      { read: "TEXT", details: { name: "Ben Cruz", email: "ben@mail.test", currentCompany: "" } }
    ]);
  });
});

describe("a zip", () => {
  it("is unpacked in the background; bad files are listed, the zip is wiped, and its turn is given back", async () => {
    const { id } = await start(jobRow());
    const buffer = zipFile([
      { name: "cvs/Asha Rao.pdf", data: cv("Asha Rao", "asha@mail.test").buffer },
      { name: "cvs/Ben Cruz.docx", data: docxFile(["Ben Cruz", "ben@mail.test"]) },
      { name: "cvs/inner.zip", data: zipFile([{ name: "a.pdf", data: Buffer.from("x") }]) },
      { name: "cvs/lie.pdf", data: Buffer.alloc(9000, 1), declared: 10 }
    ]);
    const done = vi.fn();
    await zip(id, buffer, done);
    const view = await settled(id);
    expect(view.items.map((i) => [i.fileName, i.state, i.reason])).toEqual([["Asha Rao.pdf", "READY", null], ["Ben Cruz.docx", "READY", null], ["inner.zip", "REFUSED", "WRONG_TYPE"], ["lie.pdf", "REFUSED", "DAMAGED"]]);
    expect(done).toHaveBeenCalledOnce();
    expect(buffer.every((b) => b === 0)).toBe(true);
    expect(await kept()).toHaveLength(2);
  });

  it("a hostile one is refused whole, with nothing listed", async () => {
    const { id } = await start(jobRow());
    const done = vi.fn();
    expect(await code(() => bulk.addHrResumeZip(as("rhea"), id, zipFile([{ name: "../a.pdf", data: Buffer.from("x") }]), done))).toEqual([422, "HR_RESUME_ZIP_INVALID"]);
    expect([ctx.world.hrResumeBatchItem, done.mock.calls]).toEqual([[], []]);
  });

  it("a server that stopped half way: files not kept are named as interrupted, kept ones are read", async () => {
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await settled(id);
    Object.assign(ctx.world.hrResumeBatchItem[0]!, { state: "STORED" });
    ctx.world.hrResumeBatchItem.push({ id: "lost", batchId: id, position: 2, state: "WAITING", reason: null, detailsEnc: null, applicationId: null });
    // Still leased: another process is at it.
    ctx.world.hrResumeBatch[0]!.busyUntil = new Date(Date.now() + 60_000);
    expect((await look(id)).items.map((i) => i.state)).toEqual(["STORED", "WAITING"]);
    ctx.world.hrResumeBatch[0]!.busyUntil = new Date(Date.now() - 1000);
    expect((await settled(id)).items).toMatchObject([{ state: "READY" }, { state: "REFUSED", reason: "INTERRUPTED" }]);
  });
});

describe("the table", () => {
  it("marks the same person and the same file, those who applied already, and those this person may already see", async () => {
    const [job, other, hidden] = [jobRow(), jobRow(), jobRow({ recruiterId: "ruth" })];
    const add = (jobId: string, email: string, who: string) => run(() => addHrCandidate(as(who), { jobId, name: "Known", email, phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", expectedPay: "", sourceId: null, personInformed: true }, null));
    await add(job, "applied@mail.test", "rhea");
    await add(other, "seen@mail.test", "rhea");
    await add(hidden, "hidden@mail.test", "ruth");
    const { id } = await start(job);
    const first = cv("Asha Rao", "asha@mail.test");
    for (const file of [first, { ...first, originalName: "copy.pdf" }, cv("Asha R", "asha@mail.test"), cv("P", "applied@mail.test"), cv("S", "seen@mail.test"), cv("H", "hidden@mail.test")]) await send(id, file);
    const rows = (await settled(id)).items.sort((a, b) => a.position - b.position);
    expect(rows.map((r) => [r.sameAs, r.alreadyApplied, r.known])).toEqual([[null, false, false], [1, false, false], [1, false, false], [null, true, true], [null, false, true], [null, false, false]]);
  });

  it("a row can be corrected and removed, by its owner only; its file goes with it", async () => {
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    const [item] = (await settled(id)).items;
    const details = { ...item!.details!, name: "Asha Rao-Iyer", noticeDays: 30 };
    expect(await code(() => bulk.correctHrResumeItem(as("ruth"), id, item!.id, details))).toEqual([404, "HR_RESUME_BATCH_NOT_FOUND"]);
    await expect(run(() => bulk.correctHrResumeItem(as("rhea"), id, item!.id, { ...details, email: "no" }))).rejects.toThrow();
    expect((await run(() => bulk.correctHrResumeItem(as("rhea"), id, item!.id, details))).items[0]).toMatchObject({ read: "EDITED", details, fileName: "Asha Rao.pdf" });
    expect((await run(() => bulk.removeHrResumeItem(as("rhea"), id, item!.id))).items).toEqual([]);
    expect(await kept()).toEqual([]);
    expect(ctx.world.hrCandidateFile[0]).toMatchObject({ dataKeyEnc: null, storageKey: null });
  });
});

describe("saving", () => {
  it("adds the chosen people with their file; a repeat and a row without an email stay", async () => {
    const job = jobRow();
    const { id } = await start(job);
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await send(id, cv("Asha Twin", "asha@mail.test"));
    await send(id, { buffer: pdfFile([["No address here at all, sorry"]]), originalName: "Ben Cruz.pdf" });
    const view = await settled(id);
    const saved = await save(view);
    expect(saved).toMatchObject({ added: 1, skipped: 1, failed: [{ itemId: view.items[2]!.id, message: "Enter a valid email address." }] });
    const [application] = ctx.world.hrApplication;
    expect(application).toMatchObject({ jobId: job, source: "IMPORT", addedById: "rhea", noticeHash: null });
    expect(saved.batch.items[0]).toMatchObject({ state: "SAVED", applicationId: application!.id });
    const file = await run(() => readHrApplicationResume(String(application!.id)));
    expect(file?.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(appOf(String(application!.id))).toBeTruthy();
    const audits = ctx.world.auditLog.filter((a) => String(a.action).startsWith("hr.resumes"));
    expect(audits.map((a) => a.action)).toEqual(["hr.resumes_upload_started", "hr.resumes_added"]);
    expect(JSON.stringify(audits)).not.toMatch(/asha|Rao/i);
    // The same row again: it is no candidate twice.
    expect(await code(() => bulk.saveHrResumeBatch(as("rhea"), id, { itemIds: [view.items[0]!.id], sourceId: null }))).toEqual([409, "HR_RESUME_BATCH_CHANGED"]);
    expect(ctx.world.hrApplication).toHaveLength(1);
  });

  it("is over when nothing is left: the names go, and the upload is no longer found", async () => {
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await send(id, { buffer: Buffer.alloc(0), originalName: "Empty Person.pdf" });
    const saved = await save(await settled(id));
    expect(saved.batch.items.map((i) => i.fileName)).toEqual(["", "Empty Person.pdf"]);
    expect(ctx.world.hrResumeBatchItem).toMatchObject([{ state: "SAVED", detailsEnc: null }]);
    expect(await code(() => bulk.getHrResumeBatch(as("rhea"), id))).toEqual([404, "HR_RESUME_BATCH_NOT_FOUND"]);
    expect(await kept()).toHaveLength(1);
  });

  it("a job that closed meanwhile takes nobody", async () => {
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    const view = await settled(id);
    ctx.world.hrJob[0]!.status = "CLOSED";
    expect(await code(() => bulk.saveHrResumeBatch(as("rhea"), id, { itemIds: ids(view), sourceId: null }))).toEqual([409, "HR_JOB_STATE"]);
    expect([ctx.world.hrCandidate, ctx.world.hrApplication]).toEqual([[], []]);
  });

  it.each([{ itemIds: [], sourceId: null }, { itemIds: ["a", "a"], sourceId: null }, { itemIds: ["a"] }, null])("refuses the body %j", async (body) => {
    await expect(run(() => bulk.saveHrResumeBatch(as("rhea"), "b1", body))).rejects.toThrow();
  });
});

describe("clean-up", () => {
  it("a discarded upload loses its files at once", async () => {
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await settled(id);
    await run(() => bulk.discardHrResumeBatch(as("rhea"), id, {}));
    expect([await kept(), await code(() => bulk.getHrResumeBatch(as("rhea"), id))]).toEqual([[], [404, "HR_RESUME_BATCH_NOT_FOUND"]]);
  });

  it("one left alone is removed after 7 days with everything in it; a saved candidate's file stays", async () => {
    const { id, expiresAt } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await send(id, cv("Ben Cruz", "ben@mail.test"));
    const view = await settled(id);
    await save(view, [view.items[0]!.id]);
    expect(await run(() => store.removeExpiredHrResumeBatches(new Date(new Date(expiresAt).getTime() - 1000)))).toBe(0);
    expect(await run(() => store.removeExpiredHrResumeBatches(new Date(expiresAt)))).toBe(1);
    expect([ctx.world.hrResumeBatch, ctx.world.hrResumeBatchItem]).toEqual([[], []]);
    expect(await kept()).toHaveLength(1);
    expect(await run(() => readHrApplicationResume(String(ctx.world.hrApplication[0]!.id)))).not.toBeNull();
  });
});

describe("nothing of a person is left behind", () => {
  it("one of two rows saved, then that candidate erased: no row, text or file of theirs remains; the other row does", async () => {
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await send(id, { buffer: pdfFile([["Ben Cruz", "ben@mail.test", "+44 20 7946 0000"]]), originalName: "Ben Cruz.pdf" });
    const view = await settled(id);
    await save(view, [view.items[0]!.id]);
    expect(ctx.world.hrResumeBatchItem[0]).toMatchObject({ state: "SAVED", detailsEnc: null });
    // As a row saved before the text went with the save.
    ctx.world.hrResumeBatchItem[0]!.detailsEnc = "old";
    await run(() => eraseHrCandidate(as("hana"), String(ctx.world.hrCandidate[0]!.id)));
    expect(ctx.world.hrResumeBatchItem[0]).toMatchObject({ state: "SAVED", detailsEnc: null });
    expect((await look(id)).items.map((i) => [i.state, i.details?.email ?? null])).toEqual([["SAVED", null], ["READY", "ben@mail.test"]]);
    expect(await kept()).toHaveLength(1);
  });

  it("erasing also takes the person's rows out of open uploads, of anybody, by email or phone", async () => {
    const [job, other] = [jobRow(), jobRow({ recruiterId: "ruth" })];
    await run(() => addHrCandidate(as("rhea"), { jobId: job, name: "Asha Rao", email: "asha@mail.test", phone: "+91 98765 43210", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", expectedPay: "", sourceId: null, personInformed: true }, null));
    const [mine, theirs] = [await start(job), await start(other, "ruth")];
    await send(mine.id, { buffer: pdfFile([["Asha Rao", "ASHA@mail.test"]]), originalName: "a.pdf" });
    await send(mine.id, { buffer: pdfFile([["Ben Cruz", "ben@mail.test"]]), originalName: "b.pdf" });
    await send(theirs.id, { buffer: pdfFile([["A. Rao", "Phone: +91 98765 43210"]]), originalName: "c.pdf" }, "ruth");
    await settled(mine.id);
    await vi.waitFor(async () => expect((await look(theirs.id, "ruth")).working).toBe(false), 20_000);
    await run(() => eraseHrCandidate(as("hana"), String(ctx.world.hrCandidate[0]!.id)));
    expect((await look(mine.id)).items.map((i) => i.details?.email)).toEqual(["ben@mail.test"]);
    expect((await look(theirs.id, "ruth")).items).toEqual([]);
    expect(await kept()).toHaveLength(1);
  });

  it("a damaged row in somebody's upload does not stop an erasure", async () => {
    const job = jobRow();
    await run(() => addHrCandidate(as("rhea"), { jobId: job, name: "Asha Rao", email: "asha@mail.test", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", expectedPay: "", sourceId: null, personInformed: true }, null));
    const { id } = await start(job);
    await send(id, { buffer: pdfFile([["Ben Cruz", "ben@mail.test"]]), originalName: "b.pdf" });
    await send(id, { buffer: pdfFile([["Asha Rao", "asha@mail.test"]]), originalName: "a.pdf" });
    await settled(id);
    const [damaged] = ctx.world.hrResumeBatchItem;
    damaged!.detailsEnc = "not readable";
    await run(() => eraseHrCandidate(as("hana"), String(ctx.world.hrCandidate[0]!.id)));
    expect(ctx.world.hrResumeBatchItem.map((row) => row.id)).toEqual([damaged!.id]);
  });

  it("an upload removed while a file is read: the read writes nothing back", async () => {
    ai.on = true;
    let answer = (_found: object) => {};
    ai.fill.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { id } = await start(jobRow());
    await send(id, cv("Asha Rao", "asha@mail.test"));
    await vi.waitFor(() => expect(ai.fill).toHaveBeenCalled(), 20_000);
    await run(() => bulk.discardHrResumeBatch(as("rhea"), id, {}));
    expect([ctx.world.hrResumeBatchItem, await kept()]).toEqual([[], []]);
    answer({ name: "Asha Rao", email: "asha@mail.test", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, location: "" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([ctx.world.hrResumeBatchItem, ctx.world.hrResumeBatch[0]]).toMatchObject([[], { state: "CLOSED" }]);
  });
});

describe("two things at once", () => {
  const row = (batchId: string, state: string) => ctx.world.hrResumeBatchItem.push({ id: `x-${state}`, batchId, position: 9, state, reason: null, detailsEnc: null, applicationId: null });

  it("a zip listed a moment ago is not called interrupted, whatever the look before it saw", async () => {
    const { id } = await start(jobRow());
    row(id, "WAITING");
    ctx.world.hrResumeBatch[0]!.busyUntil = new Date(Date.now() + 60_000);
    await run(() => store.refuseInterrupted(id));
    expect(ctx.world.hrResumeBatchItem[0]).toMatchObject({ state: "WAITING" });
    ctx.world.hrResumeBatch[0]!.busyUntil = null;
    await run(() => store.refuseInterrupted(id));
    expect(ctx.world.hrResumeBatchItem[0]).toMatchObject({ state: "REFUSED", reason: "INTERRUPTED" });
  });

  it.each(["WAITING", "STORED", "READY"])("a file that came in during the last save (%s) keeps the upload open", async (state) => {
    const { id } = await start(jobRow());
    row(id, state);
    expect(await run(() => store.closeBatchWhenDone(id))).toBe(false);
    expect([ctx.world.hrResumeBatch[0]!.state, ctx.world.hrResumeBatchItem.length]).toEqual(["OPEN", 1]);
    ctx.world.hrResumeBatchItem[0]!.state = "SAVED";
    expect(await run(() => store.closeBatchWhenDone(id))).toBe(true);
    expect(ctx.world.hrResumeBatch[0]!.state).toBe("CLOSED");
  });

  it("the daily run: one upload that fails is logged by code, and the others are still removed", async () => {
    const job = jobRow();
    const [bad] = [await start(job), await start(job)];
    const remove = ctx.client.hrResumeBatch.deleteMany;
    ctx.client.hrResumeBatch.deleteMany = async (args: { where: { id: string } }) => {
      if (args.where.id === bad.id) throw Object.assign(new Error("row of Asha Rao"), { code: "P2034" });
      return remove(args);
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await run(() => store.removeExpiredHrResumeBatches(new Date(bad.expiresAt)))).toBe(1);
    expect(ctx.world.hrResumeBatch.map((b) => b.id)).toEqual([bad.id]);
    expect(log.mock.calls).toEqual([[expect.stringMatching(/P2034$/)]]);
    log.mockRestore();
  });
});

describe("reading without AI", () => {
  it.each([["Asha_Rao-CV (2).pdf", "Asha Rao"], ["AshaRao_Resume_final.docx", "Asha Rao"], ["PRIYA NAIR updated 2026.pdf", "Priya Nair"], ["résumé.pdf", ""], ["12345.pdf", ""], ["anita d'souza.pdf", "Anita D'souza"]])("%s is %j", (file, name) => {
    expect(nameFromHrFile(file)).toBe(name);
  });
  it("does not take a pair of years for a phone, nor hang on a long line", () => {
    const lines = ["2016 - 2020", "a@".repeat(500), "+".repeat(1000)].map((text, i) => ({ page: 1, line: i + 1, text }));
    const started = performance.now();
    expect(findInHrResume(lines, "Asha.pdf")).toMatchObject({ details: { name: "Asha", email: "", phone: "" } });
    expect(performance.now() - started).toBeLessThan(200);
  });
});
