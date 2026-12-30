/**
 * Drafts by AI from a document. HR's alone, and nothing of one is part of a course until a person sends back what they read and changed
 * (applyLearningDraft): an outline goes into a course nobody can take yet, questions into the bank. The document is not kept.
 */
import type { HrLearningDraft } from "@prisma/client";
import { hrLearningApplySchema, hrLearningDraftFormSchema, hrLearningDraftQuestionsSchema, hrLearningOutlineSchema, type HrLearningDraftKind, type HrLearningDraftView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { draftHrCourse } from "../ai.service.js";
import { isHrProviderStop } from "../hr-ai-provider.js";
import { hrCourseDraftOn } from "../hr-organisation/ai-features.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import type { HrSupportUpload } from "../hr-support/files.js";
import { extractRequirementsImportText } from "../requirements-doc-import.service.js";
import { writtenBy } from "./authors.js";
import { appendOutlineTx } from "./content.js";
import { assertLearningWriter, auditLearning, learningChanged, learningInvalid, learningNotFound, learningState, lockLearningCourse, type HrLearningActor } from "./core.js";
import { scanLearningUpload } from "./learning-files.js";
import { addQuestionTx } from "./questions.js";

const DRAFT = "HrLearningDraft";
export const DRAFT_DAYS = 30;
const READABLE_FROM = 200;
const READABLE_TO = 60_000;

function viewOf(d: HrLearningDraft): HrLearningDraftView {
  const kind = d.kind as HrLearningDraftKind;
  return {
    id: d.id,
    version: d.version,
    kind,
    title: d.title,
    createdAt: d.createdAt.toISOString(),
    outline: kind === "OUTLINE" ? hrLearningOutlineSchema.parse(d.content) : null,
    questions: kind === "QUESTIONS" ? hrLearningDraftQuestionsSchema.parse(d.content).questions : null
  };
}
export async function listLearningDrafts(actor: HrLearningActor): Promise<{ items: { id: string; kind: HrLearningDraftKind; title: string; createdAt: string }[]; aiHelp: boolean }> {
  assertLearningWriter(actor);
  const [rows, aiHelp] = await Promise.all([prisma.hrLearningDraft.findMany({ orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: { id: true, kind: true, title: true, createdAt: true } }), hrCourseDraftOn()]);
  return { items: rows.map((r) => ({ ...r, kind: r.kind as HrLearningDraftKind, createdAt: r.createdAt.toISOString() })), aiHelp };
}
export async function getLearningDraft(actor: HrLearningActor, id: string): Promise<HrLearningDraftView> {
  assertLearningWriter(actor);
  const row = await prisma.hrLearningDraft.findUnique({ where: { id } });
  if (!row) throw learningNotFound();
  return viewOf(row);
}

const NO_DRAFT = "No draft could be written from this document. Try again, or write the course yourself.";
export async function createLearningDraft(actor: HrLearningActor, form: unknown, { buffer, originalName }: HrSupportUpload): Promise<HrLearningDraftView> {
  assertLearningWriter(actor);
  const { kind, title } = hrLearningDraftFormSchema.parse(form);
  if (!(await hrCourseDraftOn())) throw new AppError(403, "This help from AI is switched off, or no AI is set up for this workspace.", { code: "HR_AI_OFF" });
  // Before a parser opens it.
  await scanLearningUpload(buffer);
  const { text } = await extractRequirementsImportText({ buffer, originalname: originalName });
  if (text.replaceAll(/\s/g, "").length < READABLE_FROM) throw learningInvalid("There is too little text in this document. A scanned picture can't be read.");
  if (text.length > READABLE_TO) throw learningInvalid("This document is too long for one draft. Upload one chapter of it.");
  const content = await draftHrCourse(kind, title, text, actor.id).catch((error: unknown) => {
    // A provider's own words can quote the document, so only the code is logged.
    if (isHrProviderStop(error)) throw error;
    console.warn(`[hr-learning] AI draft failed: ${errorCodeOf(error)}`);
    return null;
  });
  if (content === null) throw new AppError(502, NO_DRAFT, { code: "HR_AI_FAILED" });
  const row = await prisma.hrLearningDraft.create({ data: { kind, title, content, createdById: actor.id } });
  await auditLearning(prisma, actor, "draft_created", DRAFT, row.id, { kind });
  return viewOf(row);
}

/** Once: the draft goes in the same step, so a double click adds nothing twice. */
export async function applyLearningDraft(actor: HrLearningActor, id: string, body: unknown): Promise<{ courseId: string | null; questionIds: string[] }> {
  assertLearningWriter(actor);
  const input = hrLearningApplySchema.parse(body);
  return hrOrgTransaction(async (tx) => {
    // Whoever had it written knows what it says, also when somebody else takes it over.
    const maker = (await tx.hrLearningDraft.findUnique({ where: { id }, select: { createdById: true } }))?.createdById;
    const makers = maker === undefined ? [] : [maker];
    const { count } = await tx.hrLearningDraft.deleteMany({ where: { id, version: input.version, kind: input.kind } });
    if (count === 0) throw (await tx.hrLearningDraft.count({ where: { id } })) === 0 ? learningNotFound() : learningChanged();
    await auditLearning(tx, actor, "draft_used", DRAFT, id, { kind: input.kind });
    if (input.kind === "QUESTIONS") {
      const questionIds: string[] = [];
      for (const q of input.questions) questionIds.push(await addQuestionTx(tx, actor, q, makers));
      return { courseId: null, questionIds };
    }
    const { courseId, courseVersion, outline } = input;
    if ((await tx.hrTrainingCourse.count({ where: { id: courseId } })) === 0) throw learningNotFound();
    if (courseVersion === 0) await tx.hrLearningCourse.create({ data: { id: courseId, createdById: actor.id }, select: { id: true } });
    const course = await lockLearningCourse(tx, courseId, courseVersion === 0 ? 1 : courseVersion);
    if (course.status === "PUBLISHED") throw learningState("People are taking this course. Take it back to a draft first, then add the outline.");
    await appendOutlineTx(tx, courseId, outline.sections);
    await tx.hrLearningCourse.update({ where: { id: courseId }, data: { version: course.version + 1, updatedById: actor.id }, select: { id: true } });
    await writtenBy(tx, "COURSE", [courseId], [actor.id, ...makers]);
    await auditLearning(tx, actor, "outline_added", "HrLearningCourse", courseId, { draftId: id });
    return { courseId, questionIds: [] };
  }, learningChanged);
}
export async function discardLearningDraft(actor: HrLearningActor, id: string): Promise<{ ok: true }> {
  assertLearningWriter(actor);
  const { count } = await prisma.hrLearningDraft.deleteMany({ where: { id } });
  if (count === 0) throw learningNotFound();
  await auditLearning(prisma, actor, "draft_discarded", DRAFT, id);
  return { ok: true };
}
/** Drafts nobody took over. */
export const sweepLearningDrafts = async (now: Date = new Date()): Promise<number> => (await prisma.hrLearningDraft.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - DRAFT_DAYS * 86_400_000) } } })).count;
