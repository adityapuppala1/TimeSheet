/** The question bank, for HR alone. An attempt keeps its own copy (quiz.ts), so a change here changes no result and no attempt that runs. */
import { randomUUID } from "node:crypto";
import type { HrLearningQuestion, Prisma } from "@prisma/client";
import { HR_LEARNING_PAGE_SIZE, hrLearningArchiveSchema, hrLearningQuestionSaveSchema, hrLearningQuestionSchema, hrLearningQuestionsQuerySchema, type HrLearningQuestionInput, type HrLearningQuestionKind, type HrLearningQuestions, type HrLearningQuestionView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { writtenBy } from "./authors.js";
import { assertLearningWriter, auditLearning, learningChanged, learningNotFound, learningState, quizOf, type HrLearningActor, type Tx } from "./core.js";

const QUESTION = "HrLearningQuestion";
/** The client leaves both out everywhere else (config/prisma.ts). */
const WITH_ANSWERS = { correct: false, explanation: false } as const;

function viewOf(q: HrLearningQuestion, quizzes: number): HrLearningQuestionView {
  const correct = new Set(q.correct as string[]);
  const options = (q.options as { id: string; text: string }[]).map((o) => ({ text: o.text, correct: correct.has(o.id) }));
  return { id: q.id, version: q.version, archived: q.archivedAt !== null, quizzes, topic: q.topic, kind: q.kind as HrLearningQuestionKind, text: q.text, options, explanation: q.explanation };
}
function columnsOf({ options, ...q }: HrLearningQuestionInput) {
  const rows = options.map((o) => ({ id: randomUUID(), ...o }));
  return { ...q, options: rows.map(({ id, text }) => ({ id, text })), correct: rows.filter((o) => o.correct).map((o) => o.id) };
}
async function viewById(id: string): Promise<HrLearningQuestionView> {
  const [row, quizzes] = await Promise.all([prisma.hrLearningQuestion.findUnique({ where: { id }, omit: WITH_ANSWERS }), prisma.hrLearningQuizQuestion.count({ where: { questionId: id } })]);
  if (!row) throw learningNotFound();
  return viewOf(row, quizzes);
}

export async function listLearningQuestions(actor: HrLearningActor, query: unknown): Promise<HrLearningQuestions> {
  assertLearningWriter(actor);
  const { topic, q, archived, page: asked } = hrLearningQuestionsQuerySchema.parse(query);
  const page = Number(asked ?? 1);
  const where: Prisma.HrLearningQuestionWhereInput = { archivedAt: archived === "true" ? { not: null } : null, ...(topic ? { topic } : {}), ...(q ? { text: { contains: q } } : {}) };
  const [rows, total, topics] = await Promise.all([
    prisma.hrLearningQuestion.findMany({ where, omit: WITH_ANSWERS, orderBy: [{ topic: "asc" }, { createdAt: "asc" }, { id: "asc" }], skip: (page - 1) * HR_LEARNING_PAGE_SIZE, take: HR_LEARNING_PAGE_SIZE }),
    prisma.hrLearningQuestion.count({ where }),
    prisma.hrLearningQuestion.findMany({ where: { archivedAt: null }, distinct: ["topic"], select: { topic: true }, orderBy: { topic: "asc" } })
  ]);
  const uses = new Map((await prisma.hrLearningQuizQuestion.groupBy({ by: ["questionId"], where: { questionId: { in: rows.map((r) => r.id) } }, _count: { _all: true } })).map((u) => [u.questionId, u._count._all]));
  return { items: rows.map((r) => viewOf(r, uses.get(r.id) ?? 0)), topics: topics.map((t) => t.topic), total, page, pageSize: HR_LEARNING_PAGE_SIZE };
}

/** `authorIds`: who else has seen or written it before, such as whoever made the draft. */
export async function addQuestionTx(tx: Tx, actor: HrLearningActor, input: HrLearningQuestionInput, authorIds: readonly string[] = []): Promise<string> {
  const id = randomUUID();
  await tx.hrLearningQuestion.create({ data: { id, ...columnsOf(input), createdById: actor.id }, select: { id: true } });
  await writtenBy(tx, "QUESTION", [id], [actor.id, ...authorIds]);
  await auditLearning(tx, actor, "question_created", QUESTION, id);
  return id;
}
export async function createLearningQuestion(actor: HrLearningActor, body: unknown): Promise<HrLearningQuestionView> {
  assertLearningWriter(actor);
  const input = hrLearningQuestionSchema.parse(body);
  return viewById(await hrOrgTransaction((tx) => addQuestionTx(tx, actor, input)));
}
async function changeQuestion(actor: HrLearningActor, id: string, version: number, what: string, data: Prisma.HrLearningQuestionUpdateManyMutationInput, first: (tx: Tx) => Promise<void> = async () => undefined): Promise<HrLearningQuestionView> {
  await hrOrgTransaction(async (tx) => {
    await first(tx);
    const { count } = await tx.hrLearningQuestion.updateMany({ where: { id, version }, data: { ...data, version: version + 1, updatedById: actor.id } });
    if (count === 0) throw (await tx.hrLearningQuestion.count({ where: { id } })) === 0 ? learningNotFound() : learningChanged();
    await writtenBy(tx, "QUESTION", [id], [actor.id]);
    await auditLearning(tx, actor, what, QUESTION, id);
  });
  return viewById(id);
}
export async function saveLearningQuestion(actor: HrLearningActor, id: string, body: unknown): Promise<HrLearningQuestionView> {
  assertLearningWriter(actor);
  const { version, question } = hrLearningQuestionSaveSchema.parse(body);
  return changeQuestion(actor, id, version, "question_updated", columnsOf(question));
}
/**
 * People are taking these quizzes and have to pass them, so one more question less must leave enough. Under the lock of the courses, which
 * every change of a quiz takes too: two questions archived at once are counted one after the other.
 */
async function assertEnoughLeft(tx: Tx, questionId: string): Promise<void> {
  const uses = async () => tx.hrLearningLesson.findMany({ where: { id: { in: (await tx.hrLearningQuizQuestion.findMany({ where: { questionId }, select: { lessonId: true } })).map((u) => u.lessonId) }, kind: "QUIZ", required: true, retiredAt: null } });
  for (const id of [...new Set((await uses()).map((l) => l.courseId))].sort((a, b) => a.localeCompare(b))) await tx.$queryRaw`SELECT id FROM \`HrLearningCourse\` WHERE id = ${id} FOR UPDATE`;
  const quizzes = await uses();
  const [published, chosen] = [
    new Set((await tx.hrLearningCourse.findMany({ where: { id: { in: quizzes.map((l) => l.courseId) }, status: "PUBLISHED" }, select: { id: true } })).map((c) => c.id)),
    await tx.hrLearningQuizQuestion.findMany({ where: { lessonId: { in: quizzes.map((l) => l.id) }, questionId: { not: questionId } } })
  ];
  const live = new Set((await tx.hrLearningQuestion.findMany({ where: { id: { in: chosen.map((c) => c.questionId) }, archivedAt: null }, select: { id: true } })).map((q) => q.id));
  const short = quizzes.find((l) => published.has(l.courseId) && chosen.filter((c) => c.lessonId === l.id && live.has(c.questionId)).length < (quizOf(l).draw ?? 1));
  if (!short) return;
  const course = await tx.hrTrainingCourse.findUnique({ where: { id: short.courseId }, select: { title: true } });
  throw learningState(`People have to pass the quiz "${short.title}" of the course "${course?.title ?? "a course"}", and it would have too few questions without this one. Add another question to it first.`);
}
/** Archived: no new attempt asks it. */
export async function archiveLearningQuestion(actor: HrLearningActor, id: string, body: unknown): Promise<HrLearningQuestionView> {
  assertLearningWriter(actor);
  const { version, archived } = hrLearningArchiveSchema.parse(body);
  return changeQuestion(actor, id, version, archived ? "question_archived" : "question_restored", { archivedAt: archived ? new Date() : null }, archived ? (tx) => assertEnoughLeft(tx, id) : undefined);
}
