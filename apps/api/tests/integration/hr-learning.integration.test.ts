/**
 * Learning courses against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database. Invented people only. What only a real database
 * can prove: parallel attempts, versions, the sealed columns, files in blocks, and that nothing right leaves before an attempt is over.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import type { HrLearningCourseEdit, HrLearningLessonInput, HrLearningOpenAttempt, HrLearningQuiz, HrTrainingCourseInput } from "@timesheet/shared";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { manifestOf, zipOf } from "../helpers/scorm-package.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

const sent = vi.hoisted(() => ({ list: [] as { userId: string; title: string; body: string; link: string }[] }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async (n: (typeof sent.list)[number]) => void sent.list.push(n) }));
const off = vi.hoisted(() => ({ modules: [] as string[] }));
vi.mock("../../src/services/hrms-settings.service.js", () => {
  const status = async () => ({ enabled: { core: true, training: true, learning: !off.modules.includes("learning") }, entitled: {}, documentStorageMb: 50 });
  return { isHrmsModuleOn: async (module: string) => !off.modules.includes(module), assertHrmsModuleEnabled: async () => undefined, getHrmsStatus: status, getHrmsStatusCached: status };
});
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
const plan = vi.hoisted(() => ({ org: "ACTIVE", maintenance: false }));
vi.mock("../../src/services/org-status.service.js", async (original) => ({ ...(await original<object>()), getOrgStatus: async () => plan.org }));
vi.mock("../../src/services/maintenance.service.js", async (original) => ({ ...(await original<object>()), isMaintenanceActive: async () => plan.maintenance }));
const scanner = vi.hoisted(() => ({ on: true }));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => ({ scanned: scanner.on, clean: true }) }));
vi.mock("../../src/services/storage-quota.service.js", async (original) => {
  const hold = async () => ({ settle: async () => undefined, release: async () => undefined });
  return { ...(await original<object>()), holdStorage: hold, holdWorkspaceStorage: hold };
});
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => void later.list.push(p.catch(() => undefined)) }));
const ai = vi.hoisted(() => ({ on: true, answer: null as unknown }));
vi.mock("../../src/services/ai.service.js", async (original) => ({ ...(await original<object>()), draftHrCourse: async () => ai.answer }));
vi.mock("../../src/services/hr-organisation/ai-features.js", async (original) => ({ ...(await original<object>()), hrCourseDraftOn: async () => ai.on }));
/** The workspace of a ticket: the one of this test. */
const place = vi.hoisted(() => ({ run: null as null | ((fn: () => Promise<unknown>) => Promise<unknown>) }));
vi.mock("../../src/config/with-org-tenant.js", async (original) => ({ ...(await original<object>()), withOrgTenant: async (_slug: string, fn: () => Promise<unknown>) => place.run!(fn) }));

const { env } = await import("../../src/config/env.js");
const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { clearModuleRules } = await import("../../src/services/module-access.service.js");
const register = await import("../../src/services/hr-training/register.js");
const training = await import("../../src/services/hr-training/mine.js");
const { addDays, trainingToday } = await import("../../src/services/hr-training/core.js");
const content = await import("../../src/services/hr-learning/content.js");
const bank = await import("../../src/services/hr-learning/questions.js");
const learn = await import("../../src/services/hr-learning/learn.js");
const quiz = await import("../../src/services/hr-learning/quiz.js");
const paths = await import("../../src/services/hr-learning/paths.js");
const team = await import("../../src/services/hr-learning/team.js");
const reports = await import("../../src/services/hr-learning/reports.js");
const certificates = await import("../../src/services/hr-learning/certificates.js");
const files = await import("../../src/services/hr-learning/learning-files.js");
const scorm = await import("../../src/services/hr-learning/scorm.js");
const drafts = await import("../../src/services/hr-learning/drafts.js");
const subject = await import("../../src/services/hr-learning/subject-record.js");
const { advancePaths } = await import("../../src/services/hr-learning/path-steps.js");
const { runHrLearning } = await import("../../src/services/hr-learning/sending.js");
const { readLearningTicket } = await import("../../src/services/hr-learning/tickets.js");
const { scormHost } = await import("../../src/services/hr-learning/scorm-host.js");
const { learningMediaRouter } = await import("../../src/controllers/hr-learning.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<</Type/Catalog>>\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
let tenant: PrismaClient;
const queries = { count: 0 };
let putBack: () => Promise<void> = async () => undefined;
let dir = "";
const who = { hr: "", hr2: "", mia: "", ana: "", ben: "", admin: "", ext: "" };
type Who = keyof typeof who;
const as = (key: Who) => ({ id: who[key], permissions: key.startsWith("hr") ? ["hr:view", "hr:manage"] : [], ip: "127.0.0.1" });
const inTenant = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-learning-integration");
const run = async <T>(fn: () => Promise<T>) => {
  const answer = await inTenant(fn);
  while (later.list.length > 0) await Promise.all(later.list.splice(0));
  return answer;
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string; name?: string }) => e.code ?? e.name);
const today = trainingToday();
const dep = `dep-learning-${RUN}`;

const MODELS = ["hrLearningAuthor", "hrLearningAttempt", "hrLearningProgress", "hrLearningCertificate", "hrLearningSuggestion", "hrLearningPathEnrolment", "hrLearningPathRule", "hrLearningPathCourse", "hrLearningPath", "hrLearningQuizQuestion", "hrLearningQuestion", "hrLearningLesson", "hrLearningSection", "hrLearningCourse", "hrLearningPackage", "hrLearningFilePart", "hrLearningFile", "hrLearningDraft", "hrTrainingRecord", "hrTrainingRule", "hrTrainingCourse", "hrModuleSettings"] as const;
const clear = async () => {
  for (const model of MODELS) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
};

/* ---------- Short ways to a course ---------- */

const text = (title: string, over: object = {}): HrLearningLessonInput => ({ kind: "TEXT", title, minutes: 5, required: true, preview: false, body: `The text of ${title}.`, ...over }) as HrLearningLessonInput;
const quizLesson = (questionIds: string[], over: Partial<HrLearningQuiz> = {}): HrLearningLessonInput => ({ kind: "QUIZ", title: "Quiz", minutes: null, required: true, quiz: { passPercent: 100, attempts: 2, timeLimitMinutes: null, shuffle: true, draw: null, questionIds, ...over } });
const question = (words: string, explanation = `WHY-${words}`) =>
  run(() => bank.createLearningQuestion(as("hr"), { topic: "Safety", kind: "SINGLE", text: words, options: [{ text: `right ${words}`, correct: true }, { text: `wrong ${words}`, correct: false }], explanation }));

interface Made {
  id: string;
  edit: HrLearningCourseEdit;
  lessons: string[];
}
async function course(lessons: HrLearningLessonInput[], over: Partial<HrTrainingCourseInput> = {}, set: object = {}, publish = true): Promise<Made> {
  const { id } = await run(() => register.createTrainingCourse(as("hr"), { title: "Fire safety", summary: "What to do", provider: "", link: "", needsCertificate: false, validMonths: null, selfComplete: true, ...over }));
  let edit = await run(() => content.saveLearningContent(as("hr"), id, { version: 0, category: "Safety", catalogue: true, ordered: false, certificate: true, ...set }, undefined));
  edit = await run(() => content.addLearningSection(as("hr"), id, { version: edit.version, title: "Part 1" }, undefined));
  for (const lesson of lessons) edit = await run(() => content.addLearningLesson(as("hr"), edit.sections[0]!.id, { version: edit.version, lesson }, undefined));
  if (publish) edit = await run(() => content.publishLearningContent(as("hr"), id, { version: edit.version, published: true }, undefined));
  return { id, edit, lessons: edit.sections[0]!.lessons.map((l) => l.id) };
}
const give = (courseId: string, keys: Who[], dueOn: string | null = null) => run(() => register.assignTraining(as("hr"), courseId, { kind: "PERSON", ids: keys.map((k) => who[k]), dueOn }));
const open = (key: Who, lessonId: string) => run(() => learn.openLearningLesson(as(key), lessonId));
const finish = (key: Who, lessonId: string) => run(() => learn.finishLearningLesson(as(key), lessonId));
const read = async (key: Who, lessonId: string) => (await open(key, lessonId), finish(key, lessonId));
const start = (key: Who, lessonId: string, now?: Date) => run(() => quiz.startQuiz(as(key), lessonId, now));
/** `right`: what the options say, which only this test knows. */
const answersFor = (a: HrLearningOpenAttempt, right: boolean) => ({ answers: a.questions.map((q) => ({ questionId: q.id, optionIds: [q.options.find((o) => o.text.startsWith(right ? "right" : "wrong"))!.id] })) });
const hand = async (key: Who, a: HrLearningOpenAttempt, right: boolean, now?: Date) => (await run(() => quiz.finishAttempt(as(key), a.id, answersFor(a, right), now))).result!;
const recordOf = (key: Who, courseId: string) => tenant.hrTrainingRecord.findFirstOrThrow({ where: { userId: who[key], courseId }, orderBy: { createdAt: "desc" } });

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  dir = await mkdtemp(path.join(os.tmpdir(), "hr-learning-"));
  setHrDocumentsDirForTests(dir);
  const client = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT, log: [{ emit: "event", level: "query" }] });
  client.$on("query", () => {
    queries.count += 1;
  });
  tenant = client as unknown as PrismaClient;
  place.run = inTenant;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  const person = async (key: Who, over: object = {}) => {
    who[key] = (await tenant.user.create({ data: { name: `Learner ${key} Test`, email: `hr-learning-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get("EMPLOYEE")!, ...over }, select: { id: true } })).id;
  };
  await person("hr", { roleId: roles.get("HR")! });
  await person("hr2", { roleId: roles.get("HR")! });
  await person("mia", { roleId: roles.get("MANAGER")! });
  await person("ana", { managerId: who.mia, department: `Lab ${RUN}` });
  await person("ben", { managerId: who.hr });
  await person("admin", { roleId: roles.get("ADMIN")! });
  await person("ext", { accountType: "EXTERNAL" });
  await tenant.hrDepartment.create({ data: { id: dep, name: `Lab ${RUN}`, code: `LL${RUN.slice(-5)}`.toUpperCase(), createdById: who.hr } });
  await tenant.hrOrgText.create({ data: { kind: "DEPARTMENT", text: `Lab ${RUN}`, textKey: `lab ${RUN}`, targetId: dep, isName: true, createdById: who.hr } });
});
beforeEach(async () => {
  await clear();
  sent.list.length = 0;
  off.modules = [];
  scanner.on = true;
  ai.on = true;
  Object.assign(plan, { org: "ACTIVE", maintenance: false });
  env.LEARNING_SCORM_ORIGIN = "";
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

/* ---------- Tests ---------- */

describe("writing a course", () => {
  it("counts every change, refuses an old version, and lets nobody but HR in", async () => {
    const { id, edit } = await course([text("One"), text("Two")], {}, {}, false);
    const [section] = edit.sections;
    const add = (title: string) => refusal(run(() => content.addLearningSection(as("hr"), id, { version: edit.version, title }, undefined)));
    expect((await Promise.all([add("A"), add("B")])).sort()).toEqual(["HR_LEARNING_CHANGED", "allowed"]);
    for (const key of ["mia", "ana", "admin"] as const) {
      expect(await refusal(run(() => content.getLearningContent(as(key), id, undefined))), key).toBe("HR_FORBIDDEN");
      expect(await refusal(run(() => content.addLearningSection(as(key), id, { version: edit.version + 1, title: "C" }, undefined))), key).toBe("HR_FORBIDDEN");
    }
    let now = await run(() => content.getLearningContent(as("hr"), id, undefined));
    const [one, two] = section!.lessons;
    now = await run(() => content.orderLearningContent(as("hr"), id, { version: now.version, sections: now.sections.map((s, i) => ({ id: s.id, lessons: i === 0 ? [two!.id] : [one!.id] })) }, undefined));
    expect(now.sections.map((s) => s.lessons.map((l) => l.title))).toEqual([["Two"], ["One"]]);
    expect(await refusal(run(() => content.orderLearningContent(as("hr"), id, { version: now.version, sections: [{ id: now.sections[0]!.id, lessons: [two!.id] }] }, undefined)))).toBe("HR_LEARNING_CHANGED");
    expect(await refusal(run(() => content.removeLearningSection(as("hr"), section!.id, { version: now.version }, undefined)))).toBe("HR_LEARNING_STATE");
  });

  it("is published only when it can be finished, and stays so", async () => {
    const { id, edit } = await course([quizLesson([])], {}, {}, false);
    expect(edit.missing).toHaveLength(1);
    const publish = (version: number) => refusal(run(() => content.publishLearningContent(as("hr"), id, { version, published: true }, undefined)));
    expect(await publish(edit.version)).toBe("HR_LEARNING_STATE");
    const { id: q } = await question("exit");
    const fixed = await run(() => content.saveLearningLesson(as("hr"), edit.sections[0]!.lessons[0]!.id, { version: edit.version, lesson: quizLesson([q]) }, undefined));
    expect(await publish(fixed.version)).toBe("allowed");
    expect(await refusal(run(() => content.removeLearningLesson(as("hr"), fixed.sections[0]!.lessons[0]!.id, { version: fixed.version + 1 }, undefined)))).toBe("HR_LEARNING_STATE");
  });

  it("is not there for people while it is a draft, and only HR marks it done in the register", async () => {
    const { id, lessons } = await course([text("One")], {}, {}, false);
    await give(id, ["ana"]);
    expect(await refusal(open("ana", lessons[0]!))).toBe("HR_LEARNING_NOT_FOUND");
    expect(await refusal(run(() => learn.getLearningCoursePage(as("ana"), id)))).toBe("HR_LEARNING_NOT_FOUND");
    const record = await recordOf("ana", id);
    const alone = () => refusal(run(() => training.finishMyTraining(as("ana"), record.id, { version: record.version, completedOn: today })));
    const offered = async () => (await run(() => training.getMyTraining(as("ana")))).items.map((i) => i.can.finish);
    expect([await alone(), await offered()]).toEqual(["HR_TRAINING_STATE", [false]]);
    off.modules = ["learning"];
    expect([await alone(), await offered()]).toEqual(["HR_TRAINING_STATE", [false]]);
    expect(await refusal(run(() => register.finishTraining(as("hr"), record.id, { version: record.version, completedOn: today })))).toBe("allowed");
  });
});

describe("taking a course", () => {
  it("goes lesson by lesson, remembers where, and ends with a certificate that is right", async () => {
    const { id, lessons } = await course([text("One"), text("Two"), text("Extra", { required: false })], { validMonths: 12 }, { ordered: true });
    await give(id, ["ana"], addDays(today, 5));
    const [one, two] = lessons as [string, string];
    expect(await refusal(open("ana", two))).toBe("HR_LEARNING_STATE");
    expect(await refusal(finish("ana", one))).toBe("HR_LEARNING_STATE");
    // Not theirs, and not given to ben.
    expect(await refusal(open("ben", one))).toBe("HR_LEARNING_NOT_FOUND");
    let page = await read("ana", one);
    expect(page).toMatchObject({ share: { done: 1, of: 2 }, next: two, certificateId: null });
    // The register can't be used to skip the lessons.
    const record = await recordOf("ana", id);
    expect(await refusal(run(() => training.finishMyTraining(as("ana"), record.id, { version: record.version, completedOn: today })))).not.toBe("allowed");
    page = await read("ana", two);
    expect(page).toMatchObject({ record: { state: "DONE", completedOn: today }, can: { start: false } });
    const mine = await run(() => learn.getMyLearning(as("ana")));
    expect(mine.certificates).toEqual([expect.objectContaining({ id: page.certificateId, courseTitle: "Fire safety", issuedOn: today, expiresOn: page.record!.expiresOn })]);
    const pdf = await run(() => certificates.openMyLearningCertificate(as("ana"), page.certificateId!));
    expect(pdf.bytes.subarray(0, 4).toString()).toBe("%PDF");
    expect(await refusal(run(() => certificates.openMyLearningCertificate(as("ben"), page.certificateId!)))).toBe("HR_LEARNING_NOT_FOUND");
    expect(await refusal(run(() => certificates.openLearningCertificate(as("mia"), page.certificateId!)))).toBe("HR_FORBIDDEN");
    expect(await refusal(run(() => certificates.openLearningCertificate(as("hr"), page.certificateId!)))).toBe("allowed");
    // Finished: to read again, without writing.
    expect((await open("ana", one)).state).toBe("DONE");
  });

  it("is started from the catalogue once, and only previews are open before", async () => {
    const { id, lessons } = await course([text("Open", { preview: true }), text("Closed")]);
    const found = await run(() => learn.getLearningCatalogue(as("ben"), { q: "fire SAFETY" }));
    expect(found).toMatchObject({ total: 1, categories: ["Safety"], items: [{ courseId: id, mine: "NONE", lessons: 2, minutes: 10 }] });
    expect((await run(() => learn.getLearningCatalogue(as("ben"), { q: "100%" }))).total).toBe(0);
    expect((await run(() => learn.previewLearningLesson(as("ben"), lessons[0]!, "PREVIEW"))).body).toContain("Open");
    expect(await refusal(run(() => learn.previewLearningLesson(as("ben"), lessons[1]!, "PREVIEW")))).toBe("HR_LEARNING_NOT_FOUND");
    expect(await refusal(run(() => learn.previewLearningLesson(as("ben"), lessons[1]!, "HR")))).toBe("HR_LEARNING_NOT_FOUND");
    await Promise.all([run(() => learn.startLearningCourse(as("ben"), id)), run(() => learn.startLearningCourse(as("ben"), id))]);
    expect(await tenant.hrTrainingRecord.count({ where: { userId: who.ben } })).toBe(1);
    expect((await run(() => learn.getMyLearning(as("ben")))).courses).toEqual([expect.objectContaining({ courseId: id, optional: true, share: { done: 0, of: 2 } })]);
    expect(sent.list).toEqual([]);
  });

  it("is not there for a client or a contractor, not even as a preview or a file", async () => {
    const file = await run(() => files.storeLearningFile(who.hr, "DOCUMENT", { buffer: Buffer.from(PDF), originalName: "a.pdf" }));
    const { id, lessons } = await course([{ kind: "DOCUMENT", title: "Read", minutes: 1, required: true, preview: true, fileId: file.id }, text("Open", { preview: true })]);
    expect(await run(() => learn.getLearningCatalogue(as("ext"), {}))).toMatchObject({ items: [], categories: [], total: 0 });
    for (const door of [() => learn.getLearningCoursePage(as("ext"), id), () => learn.startLearningCourse(as("ext"), id), () => learn.previewLearningLesson(as("ext"), lessons[1]!, "PREVIEW")]) expect(await refusal(run(door))).toBe("HR_LEARNING_NOT_FOUND");
    // Somebody whose account became an external one keeps neither the course nor the address of a file.
    await tenant.hrTrainingRecord.create({ data: { courseId: id, userId: who.ext, status: "ASSIGNED", openKey: `${id}:${who.ext}` } });
    expect(await refusal(open("ext", lessons[1]!))).toBe("HR_LEARNING_NOT_FOUND");
    expect(await refusal(run(() => learn.saveLearningPosition(as("ext"), lessons[1]!, { seconds: 5 })))).toBe("HR_LEARNING_NOT_FOUND");
    const { id: own } = await tenant.hrLearningCertificate.create({ data: { number: `C-${RUN}`, recordId: randomUUID(), courseId: id, userId: who.ext, personName: "Ext", courseTitle: "Fire safety", issuedOn: new Date(`${today}T00:00:00Z`) } });
    expect(await refusal(run(() => certificates.openMyLearningCertificate(as("ext"), own)))).toBe("HR_LEARNING_NOT_FOUND");
    const { url } = (await run(() => learn.previewLearningLesson(as("ben"), lessons[0]!, "PREVIEW"))).file!;
    expect((await request(web).get(url)).status).toBe(200);
    await tenant.user.update({ where: { id: who.ben }, data: { accountType: "EXTERNAL" } });
    try {
      expect((await request(web).get(url)).status).toBe(404);
    } finally {
      await tenant.user.update({ where: { id: who.ben }, data: { accountType: "EMPLOYEE" } });
    }
  });

  /** hr2 takes a course and finishes its lessons. True: it waits for somebody else. */
  const waits = async (id: string, lessons: string[], pass?: string) => {
    await run(() => register.assignTraining(as("hr"), id, { kind: "PERSON", ids: [who.hr2], dueOn: null }));
    for (const l of lessons) if (l !== pass) await read("hr2", l);
    if (pass) await hand("hr2", await start("hr2", pass), true);
    const page = await run(() => learn.getLearningCoursePage(as("hr2"), id));
    expect((await recordOf("hr2", id)).status === "DONE").toBe(!page.waitsForHr);
    return page.waitsForHr;
  };
  it("waits for somebody else also when the person wrote only a part, long before the last change", async () => {
    const free = await course([text("One")]);
    expect(await waits(free.id, free.lessons)).toBe(false);
    // The content: hr2 adds a section, hr changes the course after them.
    const part = await course([text("One")], {}, {}, false);
    let edit = await run(() => content.addLearningSection(as("hr2"), part.id, { version: part.edit.version, title: "By hr2" }, undefined));
    edit = await run(() => content.publishLearningContent(as("hr"), part.id, { version: edit.version, published: true }, undefined));
    await run(() => content.saveLearningContent(as("hr"), part.id, { version: edit.version, category: "Safety", catalogue: true, ordered: false, certificate: true }, undefined));
    expect(await waits(part.id, part.lessons)).toBe(true);
    // The register: hr2 changes the course there, and hr after them.
    const kept = await course([text("One")]);
    const row = await run(() => register.getTrainingCourse(as("hr"), kept.id));
    const input = { title: "Fire safety", summary: "By hr2", provider: "", link: "", needsCertificate: false, validMonths: null, selfComplete: true };
    const next = await run(() => register.saveTrainingCourse(as("hr2"), kept.id, { version: row.version, course: input }));
    await run(() => register.saveTrainingCourse(as("hr"), kept.id, { version: next.version, course: { ...input, summary: "By hr" } }));
    expect(await waits(kept.id, kept.lessons)).toBe(true);
  });
  it("waits for somebody else when the person only wrote a question of its quiz, or a draft that a colleague used", async () => {
    const q = await question("exit");
    const words = { topic: "Safety", kind: "SINGLE", explanation: "" };
    const saved = (text: string) => ({ ...words, text, options: [{ text: "right one", correct: true }, { text: "wrong one", correct: false }] });
    await run(() => bank.saveLearningQuestion(as("hr2"), q.id, { version: 1, question: saved("By hr2") }));
    await run(() => bank.saveLearningQuestion(as("hr"), q.id, { version: 2, question: saved("By hr") }));
    const asked = await course([quizLesson([q.id])]);
    expect(await waits(asked.id, asked.lessons, asked.lessons[0])).toBe(true);
    ai.answer = { questions: [{ ...words, text: "Which?", options: [{ text: "right a", correct: true }, { text: "wrong b", correct: false }] }] };
    const draft = await run(() => drafts.createLearningDraft(as("hr2"), { kind: "QUESTIONS", title: "Fire" }, { buffer: Buffer.from("In case of fire leave the building by the nearest exit. ".repeat(10)), originalName: "fire.txt" }));
    const { questionIds } = await run(() => drafts.applyLearningDraft(as("hr"), draft.id, { kind: "QUESTIONS", version: draft.version, questions: draft.questions }));
    const drafted = await course([quizLesson(questionIds)]);
    expect(await waits(drafted.id, drafted.lessons, drafted.lessons[0])).toBe(true);
  });

  it("is not closed in the register by an earlier editor of a course without content, archiving included, with the module on or off", async () => {
    const make = async () => (await run(() => register.createTrainingCourse(as("hr"), { title: "First aid", summary: "", provider: "", link: "", needsCertificate: false, validMonths: null, selfComplete: true }))).id;
    const tryIt = async (id: string) => {
      await give(id, ["hr2"]);
      const [item] = (await run(() => training.getMyTraining(as("hr2")))).items.filter((i) => i.course.id === id);
      return [item!.can.finish, await refusal(run(() => training.finishMyTraining(as("hr2"), item!.id, { version: item!.version, completedOn: today })))];
    };
    expect(await tryIt(await make())).toEqual([true, "allowed"]);
    const input = { title: "First aid", summary: "By hr2", provider: "", link: "", needsCertificate: false, validMonths: null, selfComplete: true };
    const edited = await make();
    const next = await run(() => register.saveTrainingCourse(as("hr2"), edited, { version: 1, course: input }));
    await run(() => register.saveTrainingCourse(as("hr"), edited, { version: next.version, course: { ...input, summary: "By hr" } }));
    const archived = await make();
    const away = await run(() => register.archiveTrainingCourse(as("hr2"), archived, { version: 1, archived: true }));
    await run(() => register.archiveTrainingCourse(as("hr"), archived, { version: away.version, archived: false }));
    for (const modules of [[], ["learning"]]) {
      off.modules = modules;
      for (const id of [edited, archived]) {
        await tenant.hrTrainingRecord.deleteMany({ where: { courseId: id } });
        expect(await tryIt(id)).toEqual([false, "HR_TRAINING_STATE"]);
      }
    }
  });
  it("still waits for whoever wrote a question the quiz asked before, or uploaded a file of the course", async () => {
    const byHr2 = async (words: string) => (await run(() => bank.createLearningQuestion(as("hr2"), { topic: "Safety", kind: "SINGLE", text: words, options: [{ text: "right", correct: true }, { text: "wrong", correct: false }], explanation: "" }))).id;
    const [old, colleague] = [await byHr2("old"), (await question("new")).id];
    const authorsOf = async (id: string) => (await tenant.hrLearningAuthor.findMany({ where: { kind: "COURSE", subjectId: id } })).map((a) => a.userId).sort();
    const both = [who.hr, who.hr2].sort();
    // Replaced after hr2 did the text and started: `check` does not close it.
    const swapped = await course([text("One"), quizLesson([old])]);
    await give(swapped.id, ["hr2"]);
    await read("hr2", swapped.lessons[0]!);
    expect(await authorsOf(swapped.id)).toEqual([who.hr]);
    const changed = await run(() => content.saveLearningLesson(as("hr"), swapped.lessons[1]!, { version: swapped.edit.version, lesson: quizLesson([colleague], { attempts: 5 }) }, undefined));
    expect(await authorsOf(swapped.id)).toEqual(both);
    await run(() => content.removeLearningLesson(as("hr"), swapped.lessons[1]!, { version: changed.version }, undefined));
    expect(await run(() => learn.checkLearningCourse(as("hr2"), swapped.id))).toMatchObject({ waitsForHr: true, share: { done: 1, of: 1 } });
    // Removed at once: unused, and one that somebody has started.
    const unused = await course([text("One"), quizLesson([old])]);
    await run(() => content.removeLearningLesson(as("hr"), unused.lessons[1]!, { version: unused.edit.version }, undefined));
    expect(await authorsOf(unused.id)).toEqual(both);
    const used = await course([text("One"), quizLesson([old])]);
    await give(used.id, ["ana"]);
    await start("ana", used.lessons[1]!);
    await run(() => content.removeLearningLesson(as("hr"), used.lessons[1]!, { version: used.edit.version }, undefined));
    expect(await authorsOf(used.id)).toEqual(both);
    const file = await run(() => files.storeLearningFile(who.hr2, "DOCUMENT", { buffer: Buffer.from(PDF), originalName: "a.pdf" }));
    const read1 = await course([{ kind: "DOCUMENT", title: "Read", minutes: 1, required: true, preview: false, fileId: file.id }]);
    expect(await waits(read1.id, read1.lessons)).toBe(true);
  });

  it("is not finished while HR has taken the course back to a draft", async () => {
    const q = await question("exit");
    const { id, edit, lessons } = await course([quizLesson([q.id])]);
    await give(id, ["ana"]);
    const a = await start("ana", lessons[0]!);
    const back = await run(() => content.publishLearningContent(as("hr"), id, { version: edit.version, published: false }, undefined));
    expect(await hand("ana", a, true)).toMatchObject({ passed: true, courseDone: false });
    expect((await recordOf("ana", id)).status).toBe("ASSIGNED");
    await run(() => content.publishLearningContent(as("hr"), id, { version: back.version, published: true }, undefined));
    expect(await run(() => learn.checkLearningCourse(as("ana"), id))).toMatchObject({ record: { state: "DONE" } });
  });

  it("waits for somebody else in HR when the person wrote the course, and then has its certificate", async () => {
    const { id, lessons } = await course([text("One")]);
    // Given by a colleague: nobody gives a course to themselves.
    await run(() => register.assignTraining(as("hr2"), id, { kind: "PERSON", ids: [who.hr], dueOn: null }));
    expect(await read("hr", lessons[0]!)).toMatchObject({ waitsForHr: true, certificateId: null });
    const record = await recordOf("hr", id);
    expect(record.status).not.toBe("DONE");
    expect(await refusal(run(() => register.finishTraining(as("hr"), record.id, { version: record.version, completedOn: today })))).not.toBe("allowed");
    await run(() => register.finishTraining(as("hr2"), record.id, { version: record.version, completedOn: today }));
    expect(await tenant.hrLearningCertificate.count({ where: { recordId: record.id } })).toBe(1);
  });

  it("keeps no certificate when HR marks somebody done who has not done the lessons", async () => {
    const { id } = await course([text("One")]);
    await give(id, ["ana"]);
    const record = await recordOf("ana", id);
    await run(() => register.finishTraining(as("hr"), record.id, { version: record.version, completedOn: today }));
    expect(await tenant.hrLearningCertificate.count()).toBe(0);
  });
});

describe("a quiz", () => {
  const made = async (over: Partial<HrLearningQuiz> = {}, count = 2) => {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) ids.push((await question(`q${i}`)).id);
    const c = await course([quizLesson(ids, over)]);
    await give(c.id, ["ana"]);
    return { ...c, lesson: c.lessons[0]!, questionIds: ids };
  };

  it("sends nothing about what is right before it is passed, and only which were wrong after the last attempt", async () => {
    const { lesson } = await made();
    const attempt = await start("ana", lesson);
    const correct = (await tenant.hrLearningQuestion.findMany({ omit: { correct: false } })).flatMap((q) => q.correct as string[]);
    expect(correct).toHaveLength(2);
    const seen = [attempt, (await run(() => quiz.saveAnswers(as("ana"), attempt.id, answersFor(attempt, false)))).open, (await run(() => quiz.getMyAttempt(as("ana"), attempt.id))).open, await open("ana", lesson)];
    for (const answer of seen) {
      const raw = JSON.stringify(answer);
      expect(raw).not.toMatch(/correct|explanation|WHY-/);
      for (const q of (answer as { questions?: object[] }).questions ?? []) expect(Object.keys(q).sort()).toEqual(["id", "kind", "options", "text"]);
    }
    // Failed with one left: the score, and no word about which was wrong.
    const first = await hand("ana", attempt, false);
    expect(first).toMatchObject({ scorePercent: 0, passed: false, attemptsLeft: 1, review: null });
    const last = await hand("ana", await start("ana", lesson), false);
    expect(last).toMatchObject({ attemptsLeft: 0 });
    expect(last.review!.map((r) => [r.right, r.correct, r.explanation])).toEqual([[false, null, null], [false, null, null]]);
    expect(JSON.stringify(last)).not.toContain("WHY-");
    // Only of the last one: several lists of what was wrong would add up to the answers.
    expect((await run(() => quiz.getMyAttempt(as("ana"), attempt.id))).result!.review).toBeNull();
    expect(await refusal(start("ana", lesson))).toBe("HR_LEARNING_STATE");
    // Sealed at rest.
    const [row] = await tenant.$queryRawUnsafe<{ sheetEnc: string; answersEnc: string }[]>("SELECT sheetEnc, answersEnc FROM `HrLearningAttempt` LIMIT 1");
    expect(`${row!.sheetEnc}${row!.answersEnc}`).not.toMatch(/right q|WHY-|optionIds/);
  });

  it("keeps the answers back while any attempt at the lesson is open, also through an earlier one and an earlier record", async () => {
    const { lesson, id } = await made({ attempts: 3 });
    const failed = [await start("ana", lesson)];
    await hand("ana", failed[0]!, false);
    failed.push(await start("ana", lesson));
    await hand("ana", failed[1]!, false);
    const last = await start("ana", lesson);
    // The third is open, so none is left: the two before it say nothing.
    for (const a of failed) expect((await run(() => quiz.getMyAttempt(as("ana"), a.id))).result).toMatchObject({ attemptsLeft: 0, review: null });
    const passed = await hand("ana", last, true);
    expect(passed.review!.every((r) => r.right && r.correct!.length === 1 && r.explanation!.startsWith("WHY-"))).toBe(true);
    for (const a of failed) expect((await run(() => quiz.getMyAttempt(as("ana"), a.id))).result!.review).toBeNull();
    // The course is given again: while its quiz runs, the attempt that was passed is closed too, and open again afterwards.
    await give(id, ["ana"]);
    const again = await start("ana", lesson);
    expect((await run(() => quiz.getMyAttempt(as("ana"), last.id))).result).toMatchObject({ passed: true, review: null });
    await hand("ana", again, true);
    expect((await run(() => quiz.getMyAttempt(as("ana"), last.id))).result!.review).toHaveLength(2);
  });

  it("gives one attempt to many requests at once, and one result", async () => {
    const { lesson } = await made({ attempts: 1 });
    const started = await Promise.all(Array.from({ length: 6 }, () => start("ana", lesson)));
    expect(new Set(started.map((s) => s.id)).size).toBe(1);
    expect(await tenant.hrLearningAttempt.count()).toBe(1);
    // A wrong hand-in and right ones together: whichever is first counts, and every answer is the same result.
    const [a] = started as [HrLearningOpenAttempt];
    const results = await Promise.all([hand("ana", a, false), hand("ana", a, true), hand("ana", a, true), hand("ana", a, false)]);
    expect(new Set(results.map((r) => r.scorePercent)).size).toBe(1);
    const row = await tenant.hrLearningAttempt.findFirstOrThrow();
    expect([row.scorePercent, row.openKey]).toEqual([results[0]!.scorePercent, null]);
    // Handed in, it can't be improved.
    expect((await hand("ana", a, true)).scorePercent).toBe(results[0]!.scorePercent);
    if (!results[0]!.passed) expect(await refusal(start("ana", lesson))).toBe("HR_LEARNING_STATE");
  });

  it("does not give a further attempt to a start and a hand-in at the same time", async () => {
    const { lesson } = await made({ attempts: 2 });
    for (let round = 0; round < 3; round += 1) {
      const [open] = await tenant.hrLearningAttempt.findMany({ where: { finishedAt: null } });
      const a = open ? (await run(() => quiz.getMyAttempt(as("ana"), open.id))).open! : await start("ana", lesson).catch(() => null);
      if (!a) break;
      await Promise.allSettled([hand("ana", a, false), start("ana", lesson), start("ana", lesson), hand("ana", a, false)]);
    }
    expect(await tenant.hrLearningAttempt.count()).toBe(2);
  });

  it("takes answers to its own questions only, from its own person only", async () => {
    const { lesson } = await made();
    const a = await start("ana", lesson);
    const [q, r] = a.questions as [HrLearningOpenAttempt["questions"][number], HrLearningOpenAttempt["questions"][number]];
    const save = (key: Who, answers: object[]) => refusal(run(() => quiz.saveAnswers(as(key), a.id, { answers })));
    expect(await save("ana", [{ questionId: q.id, optionIds: [r.options[0]!.id] }])).toBe("HR_LEARNING_INVALID");
    expect(await save("ana", [{ questionId: q.id, optionIds: q.options.map((o) => o.id) }])).toBe("HR_LEARNING_INVALID");
    expect(await save("ana", [{ questionId: "other", optionIds: [] }])).toBe("HR_LEARNING_INVALID");
    for (const key of ["ben", "mia", "hr"] as const) expect(await save(key, []), key).toBe("HR_LEARNING_NOT_FOUND");
    // Extra fields, such as a score of their own, are refused.
    expect(await refusal(run(() => quiz.finishAttempt(as("ana"), a.id, { answers: [], scorePercent: 100, passed: true })))).toBe("ZodError");
  });

  it("ends when the time is over: what was saved in time counts, and nothing after it", async () => {
    const { lesson, id } = await made({ timeLimitMinutes: 10, attempts: 2 });
    const t0 = new Date();
    const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
    const a = await start("ana", lesson, t0);
    expect(a.endsAt).toBe(at(10).toISOString());
    await run(() => quiz.saveAnswers(as("ana"), a.id, answersFor(a, false), at(5)));
    expect(await hand("ana", a, true, at(11))).toMatchObject({ late: true, scorePercent: 0, attemptsLeft: 1 });
    // The next one is left alone: the hourly round settles it with the right answers that were saved.
    const b = await start("ana", lesson, at(12));
    await run(() => quiz.saveAnswers(as("ana"), b.id, answersFor(b, true), at(13)));
    expect(await run(() => runHrLearning(at(60)))).toBe(1);
    expect(await recordOf("ana", id)).toMatchObject({ status: "DONE" });
  });

  it("keeps a question that a quiz people have to pass can't do without, and names the quiz", async () => {
    const { questionIds } = await made({}, 2);
    const archive = (at: number) => run(() => bank.archiveLearningQuestion(as("hr"), questionIds[at]!, { version: 1, archived: true })).then(() => "allowed", (e: Error) => e.message);
    // Both at once: one goes, the other is the last one.
    const answers = (await Promise.all([archive(0), archive(1)])).sort((a, b) => a.length - b.length);
    expect(answers[0]).toBe("allowed");
    expect(answers[1]).toContain('the quiz "Quiz" of the course "Fire safety"');
    expect(await tenant.hrLearningQuestion.count({ where: { archivedAt: null } })).toBe(1);
  });

  it("is not HR's own business: nobody opens their own attempt as HR, or gives themselves another", async () => {
    const q = await question("exit");
    const { id, lessons } = await course([quizLesson([q.id], { attempts: 1 })]);
    await run(() => register.assignTraining(as("hr"), id, { kind: "PERSON", ids: [who.hr2], dueOn: null }));
    const a = await start("hr2", lessons[0]!);
    await hand("hr2", a, false);
    const { id: recordId } = await recordOf("hr2", id);
    const more = (key: Who) => refusal(run(() => reports.giveLearningAttempt(as(key), { recordId, lessonId: lessons[0]!, reason: "The network broke off." })));
    expect(await refusal(run(() => reports.openLearningAttempt(as("hr2"), a.id)))).toBe("HR_LEARNING_STATE");
    expect(await more("hr2")).toBe("HR_LEARNING_STATE");
    expect(await tenant.hrLearningProgress.findFirstOrThrow({ where: { recordId } })).toMatchObject({ extraAttempts: 0 });
    expect((await run(() => reports.openLearningAttempt(as("hr"), a.id))).review).toHaveLength(1);
    expect(await more("hr")).toBe("allowed");
  });

  it("draws some of the questions, and leaves archived ones out", async () => {
    const { lesson, questionIds } = await made({ draw: 2, attempts: null }, 4);
    const [first] = questionIds as [string];
    await run(() => bank.archiveLearningQuestion(as("hr"), first, { version: 1, archived: true }));
    for (let i = 0; i < 4; i += 1) {
      const a = await start("ana", lesson);
      expect(a.questions).toHaveLength(2);
      expect(a.questions.map((q) => q.id)).not.toContain(first);
      await hand("ana", a, false);
    }
  });

  it("keeps an attempt as it was asked when HR changes the question, and HR gives one more only when none is left", async () => {
    const { lesson, id, questionIds } = await made({ attempts: 1 }, 1);
    const a = await start("ana", lesson);
    await run(() => bank.saveLearningQuestion(as("hr"), questionIds[0]!, { version: 1, question: { topic: "Safety", kind: "SINGLE", text: "New", options: [{ text: "wrong now", correct: false }, { text: "other", correct: true }], explanation: "" } }));
    const more = (key: Who) => run(() => reports.giveLearningAttempt(as(key), { recordId: record.id, lessonId: lesson, reason: "The network broke off." }));
    const record = await recordOf("ana", id);
    expect(await refusal(more("hr"))).toBe("HR_LEARNING_STATE");
    expect(await hand("ana", a, false)).toMatchObject({ passed: false, attemptsLeft: 0 });
    for (const key of ["mia", "ana", "admin"] as const) expect(await refusal(more(key)), key).toBe("HR_FORBIDDEN");
    expect((await Promise.all([refusal(more("hr")), refusal(more("hr"))])).sort()).toEqual(["HR_LEARNING_STATE", "allowed"]);
    expect((await run(() => learn.openLearningLesson(as("ana"), lesson))).quiz).toMatchObject({ attemptsLeft: 1 });
    const log = await tenant.auditLog.findFirstOrThrow({ where: { action: "hr.learning_attempt_given" } });
    expect(JSON.stringify(log)).toContain("The network broke off.");
  });

  it("shows HR what was answered and puts that on record, and shows a manager nothing of it", async () => {
    const { lesson, id } = await made();
    await hand("ana", await start("ana", lesson), false);
    const results = await run(() => reports.getLearningResults(as("hr"), id));
    expect(results.people).toEqual([expect.objectContaining({ quizzes: [expect.objectContaining({ attempts: 1, attemptsLeft: 1, best: 0, passed: false })] })]);
    const attemptId = results.people[0]!.quizzes[0]!.latestAttemptId!;
    expect((await run(() => reports.openLearningAttempt(as("hr"), attemptId))).review).toHaveLength(2);
    expect(await tenant.auditLog.count({ where: { action: "hr.learning_attempt_opened", entityId: attemptId } })).toBe(1);
    for (const key of ["mia", "ana", "admin"] as const) {
      expect(await refusal(run(() => reports.openLearningAttempt(as(key), attemptId))), key).toBe("HR_FORBIDDEN");
      expect(await refusal(run(() => reports.getLearningResults(as(key), id))), key).toBe("HR_FORBIDDEN");
      expect(await refusal(run(() => reports.getLearningReport(as(key), {}))), key).toBe("HR_FORBIDDEN");
    }
    const view = await run(() => team.getTeamLearning(as("mia")));
    expect(view.items).toEqual([expect.objectContaining({ courseId: id, share: { done: 0, of: 1 } })]);
    expect(JSON.stringify(view)).not.toMatch(/score|attempt|percent|passed|answer/i);
    expect(view.items.map((i) => i.person.id)).toEqual([who.ana]);
    expect((await run(() => reports.getLearningReport(as("hr"), {}))).courses).toEqual([expect.objectContaining({ id, given: 1, started: 1, done: 0, passed: 0, averageScore: 0 })]);
    expect((await run(() => reports.exportLearningReport(as("hr"), {}))).text).toContain("Fire safety");
  });
});

describe("paths", () => {
  it("gives one course after the other, and says when all are done", async () => {
    const [first, second] = [await course([text("One")]), await course([text("Two")], { title: "First aid" })];
    const path = await run(() => paths.createLearningPath(as("hr"), { title: "Start here", summary: "", courses: [{ courseId: first.id, dueDays: 7 }, { courseId: second.id, dueDays: null }] }));
    await run(() => paths.assignLearningPath(as("hr"), path.id, { kind: "PERSON", ids: [who.ana] }));
    const has = async () => (await tenant.hrTrainingRecord.findMany({ where: { userId: who.ana } })).map((r) => r.courseId);
    expect(await has()).toEqual([first.id]);
    expect((await run(() => learn.getMyLearning(as("ana")))).paths).toEqual([expect.objectContaining({ done: false, courses: [expect.objectContaining({ state: "NOW" }), expect.objectContaining({ state: "LATER" })] })]);
    await read("ana", first.lessons[0]!);
    expect((await has()).sort()).toEqual([first.id, second.id].sort());
    await read("ana", second.lessons[0]!);
    expect((await run(() => learn.getMyLearning(as("ana")))).paths[0]!.done).toBe(true);
    expect(sent.list.filter((n) => n.title.startsWith("Path finished"))).toMatchObject([{ link: "/app/learning" }]);
    expect((await run(() => paths.getLearningPath(as("hr"), path.id))).people).toEqual([expect.objectContaining({ done: 2, of: 2, finishedOn: today })]);
    expect(await refusal(run(() => paths.getLearningPath(as("mia"), path.id)))).toBe("HR_FORBIDDEN");
  });

  it("answers first, does the work in batches, goes on after a crash, and costs the hourly round no query per person", async () => {
    const MANY = 2000;
    const roleId = (await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } })).id;
    const ids = Array.from({ length: MANY }, () => randomUUID());
    await tenant.user.createMany({ data: ids.map((id, i) => ({ id, name: `Many ${i}`, email: `hr-learning-many-${i}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE" as const, roleId, department: `Lab ${RUN}` })) });
    const timed = async <T>(what: string, fn: () => Promise<T>) => {
      const [t0, q0] = [performance.now(), queries.count];
      const answer = await fn();
      const figure = { ms: Math.round(performance.now() - t0), queries: queries.count - q0 };
      console.info(`[learning-paths] ${what}: ${figure.ms} ms, ${figure.queries} queries for ${MANY + 1} people`);
      return { answer, ...figure };
    };
    try {
      const [first, second] = [await course([text("One")]), await course([text("Two")], { title: "First aid" })];
      const path = await run(() => paths.createLearningPath(as("hr"), { title: "Lab", summary: "", courses: [{ courseId: first.id, dueDays: 7 }, { courseId: second.id, dueDays: null }] }));
      // Stopped after the enrolments: the background part never runs.
      const assign = await timed("assign, the answer", () => inTenant(() => paths.assignLearningPath(as("hr"), path.id, { kind: "DEPARTMENT", targetId: dep })));
      expect(assign.answer.counts).toEqual({ active: MANY + 1, done: 0 });
      expect(assign.queries).toBeLessThan(60);
      await Promise.all(later.list.splice(0));
      expect(await tenant.hrTrainingRecord.count({ where: { courseId: first.id } })).toBe(MANY + 1);
      expect(sent.list.filter((n) => n.title.startsWith("Training for you"))).toHaveLength(MANY + 1);
      // A crash halfway: some have their course, some not, and nobody was told. The hourly round completes it, once.
      const gone = await tenant.hrTrainingRecord.findMany({ where: { courseId: first.id }, take: 1200, select: { id: true } });
      await tenant.hrTrainingRecord.deleteMany({ where: { id: { in: gone.map((r) => r.id) } } });
      sent.list.length = 0;
      await timed("hourly round, 1200 courses to give and tell", () => run(() => runHrLearning()));
      expect(await tenant.hrTrainingRecord.count({ where: { courseId: first.id } })).toBe(MANY + 1);
      expect(sent.list).toHaveLength(1200);
      const idle = await timed("hourly round, nothing to do", () => run(() => runHrLearning()));
      expect(idle.queries).toBeLessThan(40);
      expect(sent.list).toHaveLength(1200);
      // Everybody is done with the first: one statement for each batch.
      await tenant.hrTrainingRecord.updateMany({ where: { courseId: first.id }, data: { status: "DONE", openKey: null, completedOn: new Date(`${today}T00:00:00Z`) } });
      await timed("hourly round, everybody's next course", () => run(() => runHrLearning()));
      await run(() => runHrLearning());
      expect(await tenant.hrTrainingRecord.count({ where: { courseId: second.id } })).toBe(MANY + 1);
      // Finished: told once, also when the message is what the crash took.
      await tenant.hrTrainingRecord.updateMany({ where: { courseId: second.id }, data: { status: "DONE", openKey: null, completedOn: new Date(`${today}T00:00:00Z`) } });
      sent.list.length = 0;
      await run(() => runHrLearning());
      await run(() => runHrLearning());
      expect(sent.list.filter((n) => n.title === "Path finished: Lab")).toHaveLength(MANY + 1);
      expect(await tenant.hrLearningPathEnrolment.count({ where: { pathId: path.id, status: "DONE", doneToldAt: { not: null } } })).toBe(MANY + 1);
    } finally {
      await tenant.hrTrainingRecord.deleteMany({});
      await tenant.user.deleteMany({ where: { id: { in: ids } } });
    }
  }, 240_000);

  it("gives nothing to whoever is taken off, leaves or becomes external while a round runs, or by a path that is changed or archived then", async () => {
    // A second connection holds what it changes until the round waits for it. On Learner Ana alone, one change at a time.
    const other = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? "") }) as unknown as PrismaClient;
    const [a, b] = [await course([text("One")]), await course([text("Two")], { title: "First aid" })];
    const round = async (change: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0], pathId: string) => Promise<unknown>, locksPath = true) => {
      await tenant.hrTrainingRecord.deleteMany({});
      const path = await run(() => paths.createLearningPath(as("hr"), { title: "Lab", summary: "", courses: [{ courseId: a.id, dueDays: null }] }));
      await tenant.hrLearningPathEnrolment.create({ data: { pathId: path.id, userId: who.ana, assignedById: who.hr } });
      let running: Promise<unknown> = Promise.resolve();
      let ended = false;
      await other.$transaction(async (tx) => {
        if (locksPath) await tx.$queryRaw`SELECT id FROM HrLearningPath WHERE id = ${path.id} FOR UPDATE`;
        await change(tx, path.id);
        running = run(() => advancePaths({ pathId: path.id })).then(() => (ended = true));
        await new Promise((resolve) => setTimeout(resolve, 700));
        // It waits, so what follows is what it read after the commit.
        expect(ended).toBe(false);
      }, { timeout: 20_000 });
      await running;
      return (await tenant.hrTrainingRecord.findMany({ where: { userId: who.ana } })).map((r) => r.courseId);
    };
    try {
      expect(await round(async () => undefined)).toEqual([a.id]);
      expect(await round((tx, pathId) => tx.hrLearningPathEnrolment.updateMany({ where: { pathId }, data: { status: "CANCELLED" } }), false)).toEqual([]);
      expect(await round((tx, id) => tx.hrLearningPath.update({ where: { id }, data: { archivedAt: new Date() } }))).toEqual([]);
      expect(await round((tx, pathId) => tx.hrLearningPathCourse.updateMany({ where: { pathId }, data: { courseId: b.id } }))).toEqual([b.id]);
      for (const [data, back] of [[{ status: "INACTIVE" }, { status: "ACTIVE" }], [{ accountType: "EXTERNAL" }, { accountType: "EMPLOYEE" }]] as const) {
        try {
          expect(await round((tx) => tx.user.update({ where: { id: who.ana }, data }))).toEqual([]);
        } finally {
          await tenant.user.update({ where: { id: who.ana }, data: back });
        }
      }
    } finally {
      await other.$disconnect();
    }
  }, 60_000);

  it("reaches a department, movers and people who join, and not those from whom it was taken", async () => {
    const c = await course([text("One")]);
    const make = (title: string) => run(() => paths.createLearningPath(as("hr"), { title, summary: "", courses: [{ courseId: c.id, dueDays: null }] }));
    const [lab, joiners] = [await make("Lab"), await make("New here")];
    const given = await run(() => paths.assignLearningPath(as("hr"), lab.id, { kind: "DEPARTMENT", targetId: dep }));
    expect(given.people.map((p) => p.person.id)).toEqual([who.ana]);
    expect(await refusal(run(() => paths.assignLearningPath(as("hr"), lab.id, { kind: "DEPARTMENT", targetId: dep })))).toBe("HR_LEARNING_STATE");
    await run(() => paths.leaveLearningPath(as("hr"), given.people[0]!.enrolmentId));
    await tenant.user.update({ where: { id: who.ben }, data: { department: `Lab ${RUN}` } });
    expect((await run(() => paths.assignLearningPath(as("hr"), joiners.id, { kind: "NEW_JOINER" }))).people).toEqual([]);
    await tenant.user.update({ where: { id: who.ben }, data: { createdAt: new Date(Date.now() + 2000) } });
    await run(() => runHrLearning());
    await run(() => runHrLearning());
    const on = async (id: string) => (await tenant.hrLearningPathEnrolment.findMany({ where: { pathId: id, status: "ACTIVE" } })).map((e) => e.userId);
    expect(await on(lab.id)).toEqual([who.ben]);
    expect(await on(joiners.id)).toEqual([who.ben]);
    // The course is in both paths, and given once.
    expect(await tenant.hrTrainingRecord.count({ where: { userId: who.ben } })).toBe(1);
    await tenant.user.update({ where: { id: who.ben }, data: { department: null, createdAt: new Date() } });
  });
});

describe("a manager suggests", () => {
  it("a course of the catalogue to somebody of their own team, once, and the person decides", async () => {
    const { id } = await course([text("One")]);
    const suggest = (key: Who, to: Who) => refusal(run(() => team.suggestLearning(as(key), { courseId: id, userId: who[to], note: "Good for you" })));
    expect(await suggest("mia", "ben")).toBe("HR_LEARNING_INVALID");
    expect(await suggest("ana", "ana")).toBe("HR_LEARNING_INVALID");
    expect((await Promise.all([suggest("mia", "ana"), suggest("mia", "ana")])).sort()).toEqual(["HR_LEARNING_STATE", "allowed"]);
    expect(sent.list.map((n) => n.userId)).toEqual([who.ana]);
    const [s] = (await run(() => learn.getMyLearning(as("ana")))).suggestions;
    expect(s).toMatchObject({ note: "Good for you", from: { id: who.mia } });
    expect(await refusal(run(() => team.answerLearningSuggestion(as("ben"), s!.id, { accept: true })))).toBe("HR_LEARNING_NOT_FOUND");
    await run(() => team.answerLearningSuggestion(as("ana"), s!.id, { accept: true }));
    expect(await tenant.hrTrainingRecord.count({ where: { userId: who.ana, courseId: id } })).toBe(1);
    expect(await refusal(run(() => team.answerLearningSuggestion(as("ana"), s!.id, { accept: false })))).toBe("HR_LEARNING_STATE");
  });
});

/* ---------- Files ---------- */

const web = express();
web.use("/api/learning-media", (_req, res, next) => void inTenant(async () => new Promise<void>((done) => { res.once("close", done); next(); })), learningMediaRouter);
web.use(errorHandler);
const PART = 4 * 1024 * 1024;
/** Longer than one block, and every place has its own byte. */
const video = () => {
  const bytes = Buffer.alloc(PART + 5000);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 31 + (i >> 8)) & 255;
  Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom")]).copy(bytes);
  return bytes;
};
const binary = (res: NodeJS.ReadableStream, done: (e: Error | null, body: Buffer) => void) => {
  const all: Buffer[] = [];
  res.on("data", (b: Buffer) => all.push(b)).on("end", () => done(null, Buffer.concat(all)));
};

describe("the files of lessons", () => {
  const upload = (kind: "VIDEO" | "DOCUMENT", buffer: Buffer, name: string) => run(() => files.storeLearningFile(who.hr, kind, { buffer, originalName: name }));

  it("are refused without a scanner, and when they are something else", async () => {
    expect(await refusal(upload("VIDEO", Buffer.from("<html>".repeat(30)), "a.mp4"))).toBe("HR_LEARNING_INVALID");
    expect(await refusal(upload("DOCUMENT", Buffer.from("MZ".repeat(60)), "a.pdf"))).not.toBe("allowed");
    scanner.on = false;
    expect(await refusal(upload("VIDEO", video(), "a.mp4"))).toBe("HR_LEARNING_NO_SCANNER");
    expect(await tenant.hrLearningFile.count()).toBe(0);
  });

  it("play in parts over a signed address, which ends with the right to see the lesson", async () => {
    const bytes = video();
    const file = await upload("VIDEO", bytes, "../fire\u202e drill.mp4");
    expect(file.name).not.toMatch(/[/\\\u202e]/);
    expect(await tenant.hrLearningFilePart.count({ where: { fileId: file.id } })).toBe(2);
    const { id, lessons } = await course([{ kind: "VIDEO", title: "Watch", minutes: 1, required: true, preview: false, fileId: file.id }]);
    await give(id, ["ana"]);
    const { url } = (await open("ana", lessons[0]!)).file!;
    const get = (range?: string, address = url) => (range ? request(web).get(address).set("Range", range) : request(web).get(address)).buffer(true).parse(binary as never);
    const whole = await get();
    expect([whole.status, whole.headers["content-type"], whole.headers["accept-ranges"], whole.headers["x-content-type-options"]]).toEqual([200, "video/mp4", "bytes", "nosniff"]);
    expect(bytes.equals(whole.body as Buffer)).toBe(true);
    // Across the edge of two blocks.
    const part = await get(`bytes=${PART - 100}-${PART + 99}`);
    expect([part.status, part.headers["content-range"]]).toEqual([206, `bytes ${PART - 100}-${PART + 99}/${bytes.length}`]);
    expect(bytes.subarray(PART - 100, PART + 100).equals(part.body as Buffer)).toBe(true);
    expect((await get(`bytes=${bytes.length}-`)).status).toBe(416);
    expect((await get(undefined, `${url.slice(0, -2)}xx`)).status).toBe(404);

    await run(() => learn.saveLearningPosition(as("ana"), lessons[0]!, { seconds: 42 }));
    expect((await open("ana", lessons[0]!)).positionSeconds).toBe(42);

    // Module off, account closed, course taken back: the same address is dead at once.
    off.modules = ["learning"];
    expect((await get()).status).toBe(404);
    off.modules = [];
    await tenant.user.update({ where: { id: who.ana }, data: { status: "INACTIVE" } });
    expect((await get()).status).toBe(404);
    await tenant.user.update({ where: { id: who.ana }, data: { status: "ACTIVE" } });
    expect((await get("bytes=0-1")).status).toBe(206);
    const record = await recordOf("ana", id);
    await run(() => register.takeBackTraining(as("hr"), record.id, { version: record.version }));
    expect((await get()).status).toBe(404);
  });

  it("go a day after they came when no lesson uses them, blocks and rows", async () => {
    const [used, unused] = [await upload("DOCUMENT", Buffer.from(PDF), "a.pdf"), await upload("VIDEO", video(), "b.mp4")];
    await course([{ kind: "DOCUMENT", title: "Read", minutes: 1, required: true, preview: false, fileId: used.id }]);
    expect(await run(() => files.sweepLearningFiles())).toBe(0);
    expect(await run(() => files.sweepLearningFiles(new Date(Date.now() + 25 * 3_600_000)))).toBe(1);
    expect((await tenant.hrLearningFile.findMany()).map((f) => f.id)).toEqual([used.id]);
    expect(await tenant.hrLearningFilePart.count({ where: { fileId: unused.id } })).toBe(0);
  });
});

/* ---------- Packages ---------- */

const SEPARATE = "https://course-files.test";
const site = express();
site.set("trust proxy", 1);
site.use(scormHost);
site.get("/api/auth/me", (_req, res) => void res.json({ app: true }));
const onSeparate = (method: "get" | "post", address: string) => request(site)[method](address).set("Host", "course-files.test");

describe("a course package", () => {
  const zip = () => zipOf([{ name: "imsmanifest.xml", data: Buffer.from(manifestOf()) }, { name: "index.html", data: Buffer.from("<script>1</script>") }]);
  const bring = (buffer: Buffer, host = "app.example.com") => run(() => scorm.importScormPackage(as("hr"), { buffer, originalName: "fire.zip" }, host));
  const from = { hostname: "app.example.com", origin: undefined, host: "app.example.com" };
  const made = async () => {
    env.LEARNING_SCORM_ORIGIN = SEPARATE;
    const file = await bring(zip());
    const c = await course([{ kind: "SCORM", title: "Package", minutes: 5, required: true, fileId: file.id }]);
    await give(c.id, ["ana"]);
    const { url } = await run(() => scorm.launchPackage(as("ana"), c.lessons[0]!, from));
    return { ...c, lesson: c.lessons[0]!, address: new URL(url) };
  };

  it("is refused without a separate address, with the reason, and on one that shares the app's", async () => {
    expect(await refusal(bring(zip()))).toBe("HR_LEARNING_PACKAGES_OFF");
    env.LEARNING_SCORM_ORIGIN = SEPARATE;
    expect(await refusal(bring(zip(), "course-files.test"))).toBe("HR_LEARNING_PACKAGES_OFF");
    expect(await refusal(bring(zip(), "app.course-files.test"))).toBe("HR_LEARNING_PACKAGES_OFF");
    expect(await tenant.hrLearningFile.count()).toBe(0);
    const { id } = await course([text("One")], {}, {}, false);
    env.LEARNING_SCORM_ORIGIN = "";
    expect((await run(() => content.getLearningContent(as("hr"), id, undefined))).packagesOff).toContain("LEARNING_SCORM_ORIGIN");
    expect(await refusal(bring(zipOf([{ name: "../x.html" }])))).toBe("HR_LEARNING_PACKAGES_OFF");
  });

  it("leaves nothing behind when it is a bad one", async () => {
    env.LEARNING_SCORM_ORIGIN = SEPARATE;
    const good = { name: "imsmanifest.xml", data: Buffer.from(manifestOf()) };
    for (const items of [[good, { name: "../index.html" }], [good, { name: "index.html" }, { name: "setup.exe" }], [{ name: "index.html" }]]) expect(await refusal(bring(zipOf(items)))).toBe("HR_LEARNING_PACKAGE_INVALID");
    expect([await tenant.hrLearningFile.count(), await tenant.hrLearningPackage.count(), await tenant.hrLearningFilePart.count()]).toEqual([0, 0, 0]);
  });

  it("runs on its own address, where nothing of the app is, and without a cookie or a name", async () => {
    const { address } = await made();
    expect(address.origin).toBe(SEPARATE);
    const page = await onSeparate("get", address.pathname);
    expect(page.status).toBe(200);
    expect(page.headers["set-cookie"]).toBeUndefined();
    expect(page.headers["access-control-allow-origin"]).toBeUndefined();
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'self' ");
    expect(page.text).not.toMatch(/Learner ana|integration\.test/);
    expect(page.text).not.toContain(who.ana);
    const inside = await onSeparate("get", `${address.pathname}c/index.html`);
    expect([inside.status, inside.text]).toEqual([200, "<script>1</script>"]);
    for (const other of ["c/imsmanifest.xml/../../x", "c/%2e%2e%2findex.html", "c/none.html"]) expect((await onSeparate("get", `${address.pathname}${other}`)).status, other).toBe(404);
    // The app is not there, whatever the program adds to its request.
    expect((await onSeparate("get", "/api/auth/me")).status).toBe(404);
    expect((await onSeparate("get", "/api/auth/me").set("X-Forwarded-Host", "app.example.com")).status).toBe(404);
    // And the package is not on the app's address.
    expect((await request(site).get("/api/auth/me").set("Host", "app.example.com")).body).toEqual({ app: true });
    expect((await request(site).get(address.pathname).set("Host", "app.example.com")).status).toBe(404);
    expect((await onSeparate("get", address.pathname).set("Service-Worker", "script")).status).toBe(404);
    // In app.ts only the listener for broken answers stands before it: not helmet, cookies or any route.
    const source = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/app.ts"), "utf8");
    const uses = [...source.matchAll(/^app\.(?:use|get|post|all)\(([^\n;]*)/gm)].map((found) => found[1]);
    expect(uses.slice(0, 2)).toEqual(["responseErrorsHandled)", "scormHost)"]);
  });

  it("can finish its own lesson, and nothing else", async () => {
    const { id, lesson, address } = await made();
    const report = (body: object, at = address.pathname) => onSeparate("post", `${at}commit`).send(body);
    expect((await report({ status: "incomplete", score: 100, location: "p3" })).body).toEqual({ done: false });
    expect((await recordOf("ana", id)).status).not.toBe("DONE");
    for (const bad of [{ score: 1000 }, { status: "certified" }, { suspend: "x".repeat(70_000) }]) expect((await report(bad)).status).toBeGreaterThanOrEqual(400);
    // Another lesson, person or record in the body changes nothing: only the signed ticket names them.
    await give(id, ["ben"]);
    expect((await report({ status: "passed", user: who.ben, lesson: "x" })).body).toEqual({ done: true });
    expect((await recordOf("ana", id)).status).toBe("DONE");
    expect((await recordOf("ben", id)).status).not.toBe("DONE");
    expect(await tenant.hrLearningProgress.findFirstOrThrow({ where: { userId: who.ana, lessonId: lesson } })).toMatchObject({ scorm: { status: "passed", score: 100, location: "p3" } });
    // The course is over: a late report is taken and changes nothing.
    const before = await tenant.hrLearningProgress.findFirstOrThrow({ where: { userId: who.ana, lessonId: lesson } });
    expect((await report({ status: "failed", score: 1 })).body).toEqual({ done: true });
    expect(await tenant.hrLearningProgress.findFirstOrThrow({ where: { userId: who.ana, lessonId: lesson } })).toEqual(before);
    // Opened again, only to look at.
    const again = new URL((await run(() => scorm.launchPackage(as("ana"), lesson, from))).url);
    expect((await onSeparate("get", again.pathname)).text).toContain('"review":true');
    expect((await report({ status: "incomplete" }, again.pathname)).body).toEqual({ done: true });
    expect(await tenant.hrLearningProgress.findFirstOrThrow({ where: { userId: who.ana, lessonId: lesson } })).toEqual(before);
    // A button in the app can't do it either.
    await run(() => scorm.launchPackage(as("ben"), lesson, from));
    expect(await refusal(finish("ben", lesson))).toBe("HR_LEARNING_STATE");
  });

  it("reports for the record it was opened for, and not for one that was given since", async () => {
    const { id, lesson, address } = await made();
    const ticket = readLearningTicket(address.pathname.split("/")[2], "PACKAGE")!;
    const old = await recordOf("ana", id);
    await run(() => register.takeBackTraining(as("hr"), old.id, { version: old.version }));
    await give(id, ["ana"]);
    await run(() => scorm.launchPackage(as("ana"), lesson, from));
    const now = await recordOf("ana", id);
    expect(now.id).not.toBe(old.id);
    await give(id, ["ben"]);
    // Not the old one, not another person's, and not none.
    for (const record of [old.id, (await recordOf("ben", id)).id, null]) expect(await refusal(run(() => scorm.commitScorm({ ...ticket, record }, { status: "passed" })))).toBe("HR_LEARNING_NOT_FOUND");
    expect((await recordOf("ana", id)).status).toBe("ASSIGNED");
    expect(await run(() => scorm.commitScorm({ ...ticket, record: now.id }, { status: "passed" }))).toBe(true);
  });

  it("shows HR a package without keeping what it reports, and its ticket opens no file of the app", async () => {
    const { lesson, id } = await made();
    const { url } = await run(() => scorm.launchPackageForHr(as("hr"), lesson, from));
    const { pathname } = new URL(url);
    expect((await onSeparate("get", pathname)).status).toBe(200);
    expect((await onSeparate("post", `${pathname}commit`).send({ status: "passed" })).body).toEqual({ done: false });
    expect((await recordOf("ana", id)).status).not.toBe("DONE");
    const token = pathname.split("/")[2]!;
    expect(readLearningTicket(token, "PACKAGE")).not.toBeNull();
    expect((await request(web).get(`/api/learning-media/${token}`)).status).toBe(404);
    expect(await refusal(run(() => scorm.launchPackageForHr(as("mia"), lesson, from)))).toBe("HR_FORBIDDEN");
  });
});

/* ---------- Drafts and the person's own data ---------- */

describe("a draft by AI", () => {
  const words = Buffer.from("In case of fire leave the building by the nearest exit. ".repeat(10));
  const draft = (kind: "OUTLINE" | "QUESTIONS") => run(() => drafts.createLearningDraft(as("hr"), { kind, title: "Fire" }, { buffer: words, originalName: "fire.txt" }));

  it("is part of no course until a person takes it over, once", async () => {
    ai.answer = { sections: [{ title: "Fire", lessons: [{ title: "Leave", body: "Leave the building." }] }] };
    const { id, edit } = await course([text("One")], {}, {}, false);
    const made = await draft("OUTLINE");
    expect((await run(() => content.getLearningContent(as("hr"), id, undefined))).sections).toHaveLength(1);
    const apply = (outline = made.outline) => refusal(run(() => drafts.applyLearningDraft(as("hr"), made.id, { kind: "OUTLINE", version: made.version, courseId: id, courseVersion: edit.version, outline })));
    const changed = { sections: [{ title: "Fire", lessons: [{ title: "Leave", body: "Leave, and do not run." }] }] };
    expect((await Promise.all([apply(changed), apply(changed)])).filter((a) => a === "allowed")).toHaveLength(1);
    const { sections } = await run(() => content.getLearningContent(as("hr"), id, undefined));
    expect(sections).toHaveLength(2);
    expect(sections[1]!.lessons[0]!.body).toBe("Leave, and do not run.");
    expect(await tenant.hrLearningDraft.count()).toBe(0);
  });

  it("does not go into a course people are taking, and needs the switch, the scanner and HR", async () => {
    ai.answer = { questions: [{ topic: "Fire", kind: "TRUE_FALSE", text: "Run?", options: [{ text: "True", correct: false }, { text: "False", correct: true }], explanation: "" }] };
    const q = await draft("QUESTIONS");
    expect(await tenant.hrLearningQuestion.count()).toBe(0);
    expect((await run(() => drafts.applyLearningDraft(as("hr"), q.id, { kind: "QUESTIONS", version: q.version, questions: q.questions }))).questionIds).toHaveLength(1);
    ai.answer = { sections: [{ title: "Fire", lessons: [{ title: "Leave", body: "Leave." }] }] };
    const { id, edit } = await course([text("One")]);
    const o = await draft("OUTLINE");
    expect(await refusal(run(() => drafts.applyLearningDraft(as("hr"), o.id, { kind: "OUTLINE", version: o.version, courseId: id, courseVersion: edit.version, outline: o.outline })))).toBe("HR_LEARNING_STATE");
    expect(await tenant.hrLearningDraft.count()).toBe(1);
    expect(await refusal(run(() => drafts.getLearningDraft(as("mia"), o.id)))).toBe("HR_FORBIDDEN");
    ai.on = false;
    expect(await refusal(draft("OUTLINE"))).toBe("HR_AI_OFF");
    ai.on = true;
    scanner.on = false;
    expect(await refusal(draft("OUTLINE"))).toBe("HR_LEARNING_NO_SCANNER");
    await run(() => runHrLearning(new Date(Date.now() + 31 * 86_400_000)));
    expect(await tenant.hrLearningDraft.count()).toBe(0);
  });
});

describe("what is kept about a person", () => {
  it("is in their own file without the right answers, and all of it can be erased", async () => {
    const q = await question("exit");
    const { id, lessons } = await course([text("One"), quizLesson([q.id])]);
    await give(id, ["ana", "ben"]);
    await read("ana", lessons[0]!);
    await hand("ana", await start("ana", lessons[1]!), false);
    await open("ben", lessons[0]!);
    const rows = await run(() => subject.learningForExport(who.ana));
    expect(rows.map((r) => r.what).sort()).toEqual(["Lesson", "Lesson", "Quiz attempt 1"]);
    // The day where the workspace is, also just after midnight.
    expect(new Set(rows.map((r) => r.startedOn))).toEqual(new Set([today]));
    expect(JSON.stringify(rows)).toContain("exit: wrong exit");
    expect(JSON.stringify(rows)).not.toMatch(/right exit|WHY-/);
    // The next attempt runs: what they answered before waits until it is over.
    const second = await start("ana", lessons[1]!);
    const during = await run(() => subject.learningForExport(who.ana));
    expect(during.filter((r) => r.what?.startsWith("Quiz")).map((r) => [r.what, r.result, r.details])).toEqual([["Quiz attempt 1", "0%", null], ["Quiz attempt 2", null, null]]);
    await hand("ana", second, true);
    expect(JSON.stringify(await run(() => subject.learningForExport(who.ana)))).toContain("exit: wrong exit");
    expect(await run(() => subject.learningEraseItems(tenant, who.ana))).toEqual([who.ana]);
    await tenant.$transaction((tx) => subject.eraseLearningTx(tx, who.ana));
    expect(await run(() => subject.learningEraseItems(tenant, who.ana))).toEqual([]);
    expect(await tenant.hrLearningProgress.count({ where: { userId: who.ben } })).toBe(1);
    // Whoever wrote it: which course, and how many questions, not what they ask.
    const wrote = await run(() => subject.learningForExport(who.hr));
    expect(wrote.map((r) => [r.what, r.title, r.details])).toEqual([["Wrote for a course", "Fire safety", null], ["Wrote quiz questions", null, "1"]]);
    await tenant.$transaction((tx) => subject.eraseLearningTx(tx, who.hr));
    expect(await run(() => subject.learningEraseItems(tenant, who.hr))).toEqual([]);
  });

  it("ends an address with the workspace: another one, a lapsed plan, maintenance", async () => {
    const file = await run(() => files.storeLearningFile(who.hr, "DOCUMENT", { buffer: Buffer.from(PDF), originalName: "a.pdf" }));
    const { id, lessons } = await course([{ kind: "DOCUMENT", title: "Read", minutes: 1, required: true, preview: false, fileId: file.id }]);
    await give(id, ["ana"]);
    const { url } = (await open("ana", lessons[0]!)).file!;
    const ticket = readLearningTicket(url.split("/").at(-1), "FILE")!;
    expect(await run(() => learn.ticketFile(ticket))).toMatchObject({ id: file.id });
    // The same people and files, so only the comparison of the workspaces stands in the way.
    expect(await runInTenant(tenant, () => learn.ticketFile(ticket), randomUUID(), "another")).toBeNull();
    expect(await run(() => learn.ticketFile({ ...ticket, org: randomUUID() }))).toBeNull();
    for (const state of [{ org: "GRACE" }, { maintenance: true }]) {
      Object.assign(plan, state);
      expect((await request(web).get(url)).status, JSON.stringify(state)).toBe(404);
      Object.assign(plan, { org: "ACTIVE", maintenance: false });
    }
    expect((await request(web).get(url)).status).toBe(200);
  });

  it("ends the address HR has with the right to write courses", async () => {
    const file = await run(() => files.storeLearningFile(who.hr, "DOCUMENT", { buffer: Buffer.from(PDF), originalName: "a.pdf" }));
    const { lessons } = await course([{ kind: "DOCUMENT", title: "Read", minutes: 1, required: true, preview: false, fileId: file.id }], {}, {}, false);
    const { url } = (await run(() => learn.previewLearningLesson(as("hr2"), lessons[0]!, "HR"))).file!;
    expect((await request(web).get(url)).status).toBe(200);
    const roleOf = async (name: "HR" | "EMPLOYEE") => (await tenant.role.findFirstOrThrow({ where: { name } })).id;
    await tenant.user.update({ where: { id: who.hr2 }, data: { roleId: await roleOf("EMPLOYEE") } });
    try {
      expect((await request(web).get(url)).status).toBe(404);
    } finally {
      await tenant.user.update({ where: { id: who.hr2 }, data: { roleId: await roleOf("HR") } });
    }
  });

  it("follows Roles & access: a role that has lost learning opens no address any more", async () => {
    const file = await run(() => files.storeLearningFile(who.hr, "DOCUMENT", { buffer: Buffer.from(PDF), originalName: "a.pdf" }));
    const { id, lessons } = await course([{ kind: "DOCUMENT", title: "Read", minutes: 1, required: true, preview: false, fileId: file.id }]);
    await give(id, ["ana"]);
    const { url } = (await open("ana", lessons[0]!)).file!;
    expect((await request(web).get(url)).status).toBe(200);
    const denies = (roleModuleDenies: object) => tenant.globalNotificationSettings.upsert({ where: { id: "global" }, create: { id: "global", roleModuleDenies }, update: { roleModuleDenies } });
    await denies({ "learning.mine": ["EMPLOYEE"] });
    await run(async () => clearModuleRules());
    expect((await request(web).get(url)).status).toBe(404);
    await denies({});
    await run(async () => clearModuleRules());
  });
});
