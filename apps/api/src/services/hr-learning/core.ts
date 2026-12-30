/** What the learning services share: refusals, locks, the lessons of a course in order, and how far somebody is. */
import type { HrLearningCourse, HrLearningLesson, HrTrainingRecord, Prisma } from "@prisma/client";
import { hrLearningQuizSchema, type HrLearningLessonKind, type HrLearningLessonState, type HrLearningQuiz, type HrLearningShare } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { assertHrWriter } from "../hr-announcements/core.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { isOpenRecord, OPEN_TRAINING, trainingToday, type HrTrainingActor, type Tx } from "../hr-training/core.js";

export type { Tx };
export type HrLearningActor = HrTrainingActor;

export const learningNotFound = () => new AppError(404, "This course or lesson was not found.", { code: "HR_LEARNING_NOT_FOUND" });
export const learningChanged = () => new AppError(409, "This changed in the meantime. Reload it, then try again.", { code: "HR_LEARNING_CHANGED" });
export const learningState = (message: string) => new AppError(409, message, { code: "HR_LEARNING_STATE" });
export const learningInvalid = (message: string) => new AppError(422, message, { code: "HR_LEARNING_INVALID" });
export const assertLearningWriter = (actor: HrLearningActor) => assertHrWriter(actor, "Only HR can write courses.");

/** Courses are for employees who work here now, by the rule of every audience (hr-audience.ts). For a client or a contractor nothing is there. */
export const isLearner = async (userId: string, db: Tx = prisma): Promise<boolean> => (await db.user.count({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, { id: userId }] } })) > 0;
export async function assertLearner(userId: string, db: Tx = prisma): Promise<void> {
  if (!(await isLearner(userId, db))) throw learningNotFound();
}

/** Ids, days and field names only. */
export const auditLearning = (tx: Tx, actor: HrLearningActor, what: string, entity: string, id: string, metadata: object = {}) => auditTx(tx, actor.id, `hr.learning_${what}`, entity, id, metadata, ipOf(actor));

/** The day a moment fell on, as the register counts days. dayOf is for a column that holds a day. */
export const dayOfMoment = (at: Date | null): string | null => at && trainingToday(at);

/* ---------- A course and its lessons ---------- */

/** Content is written under this lock, so the version counts every change. */
export async function lockLearningCourse(tx: Tx, id: string, seen: number): Promise<HrLearningCourse> {
  await tx.$queryRaw`SELECT id FROM \`HrLearningCourse\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrLearningCourse.findUnique({ where: { id } });
  if (!row) throw learningNotFound();
  if (row.version !== seen) throw learningChanged();
  return row;
}

export interface LearningOutline {
  sections: { id: string; title: string; lessons: HrLearningLesson[] }[];
  /** All of them, in the order people take them. */
  lessons: HrLearningLesson[];
}
/** Without the lessons that were taken out. */
export async function loadOutline(db: Tx, courseId: string): Promise<LearningOutline> {
  const [sections, lessons] = await Promise.all([
    db.hrLearningSection.findMany({ where: { courseId }, orderBy: [{ position: "asc" }, { id: "asc" }] }),
    db.hrLearningLesson.findMany({ where: { courseId, retiredAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] })
  ]);
  const grouped = sections.map((s) => ({ id: s.id, title: s.title, lessons: lessons.filter((l) => l.sectionId === s.id) }));
  return { sections: grouped, lessons: grouped.flatMap((s) => s.lessons) };
}
export type LessonQuiz = Omit<HrLearningQuiz, "questionIds">;
/** As stored: the questions of a quiz have a table of their own. */
export function quizOf(lesson: Pick<HrLearningLesson, "quiz">): LessonQuiz {
  const { passPercent, attempts, timeLimitMinutes, shuffle } = hrLearningQuizSchema.parse({ ...(lesson.quiz as object), draw: null, questionIds: [] });
  const { draw } = lesson.quiz as { draw?: number | null };
  return { passPercent, attempts, timeLimitMinutes, shuffle, draw: draw ?? null };
}
export const kindOf = (lesson: Pick<HrLearningLesson, "kind">) => lesson.kind as HrLearningLessonKind;

/* ---------- How far ---------- */

export type LessonProgress = Prisma.HrLearningProgressGetPayload<object>;
type LessonFacts = Pick<HrLearningLesson, "id" | "required">;

function stateOf(own: Pick<LessonProgress, "doneAt"> | undefined, blocked: boolean): HrLearningLessonState {
  if (own?.doneAt != null) return "DONE";
  if (blocked) return "LOCKED";
  return own ? "STARTED" : "OPEN";
}
/** Pure. In a course with an order, a lesson opens once every required one before it is done. */
export function lessonStates(lessons: readonly LessonFacts[], progress: ReadonlyMap<string, Pick<LessonProgress, "doneAt">>, ordered: boolean): Map<string, HrLearningLessonState> {
  const states = new Map<string, HrLearningLessonState>();
  let blocked = false;
  for (const l of lessons) {
    const state = stateOf(progress.get(l.id), blocked);
    states.set(l.id, state);
    if (ordered && l.required && state !== "DONE") blocked = true;
  }
  return states;
}
export const shareOf = (lessons: readonly LessonFacts[], progress: ReadonlyMap<string, Pick<LessonProgress, "doneAt">>): HrLearningShare => {
  const required = lessons.filter((l) => l.required);
  return { done: required.filter((l) => progress.get(l.id)?.doneAt != null).length, of: required.length };
};
export const progressOf = async (db: Tx, recordId: string): Promise<Map<string, LessonProgress>> => new Map((await db.hrLearningProgress.findMany({ where: { recordId } })).map((p) => [p.lessonId, p]));

/** The same for many records at once. A record that is done counts as all of it, whatever was added since. */
export async function sharesOf(records: readonly Pick<HrTrainingRecord, "id" | "courseId" | "status">[]): Promise<Map<string, HrLearningShare>> {
  const [lessons, done] = await Promise.all([
    prisma.hrLearningLesson.findMany({ where: { courseId: { in: [...new Set(records.map((r) => r.courseId))] }, required: true, retiredAt: null }, select: { id: true, courseId: true } }),
    prisma.hrLearningProgress.findMany({ where: { recordId: { in: records.map((r) => r.id) }, doneAt: { not: null } }, select: { recordId: true, lessonId: true } })
  ]);
  const own = new Set(done.map((d) => `${d.recordId}:${d.lessonId}`));
  return new Map(
    records.map((r) => {
      const required = lessons.filter((l) => l.courseId === r.courseId);
      return [r.id, { done: r.status === "DONE" ? required.length : required.filter((l) => own.has(`${r.id}:${l.id}`)).length, of: required.length }];
    })
  );
}

/* ---------- Whose record ---------- */

/** What counts for a person and a course: the open record, else the last one that is done. */
export function currentRecord<R extends Pick<HrTrainingRecord, "status" | "createdAt">>(records: readonly R[]): R | null {
  const kept = records.filter((r) => r.status !== "CANCELLED").sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return kept.find(isOpenRecord) ?? kept[0] ?? null;
}
export const recordFor = async (db: Tx, userId: string, courseId: string): Promise<HrTrainingRecord | null> => currentRecord(await db.hrTrainingRecord.findMany({ where: { userId, courseId, status: { not: "CANCELLED" } } }));

/** Started by the person: nobody gave it, and it has no date. */
export const isOptional = (r: Pick<HrTrainingRecord, "assignedById" | "ruleId" | "dueOn">): boolean => r.assignedById === null && r.ruleId === null && r.dueOn === null;

/**
 * The person's open record of this course under its lock. Everything that decides something (a quiz, a lesson that is done, a package that
 * reports) goes through here, so two requests at once are answered one after the other.
 */
export async function lockOpenRecord(tx: Tx, userId: string, courseId: string): Promise<HrTrainingRecord> {
  const found = await tx.hrTrainingRecord.findFirst({ where: { userId, courseId, status: OPEN_TRAINING }, select: { id: true } });
  if (!found) throw learningState("This course is not open for you. Start it first.");
  await tx.$queryRaw`SELECT id FROM \`HrTrainingRecord\` WHERE id = ${found.id} FOR UPDATE`;
  const row = await tx.hrTrainingRecord.findUnique({ where: { id: found.id } });
  if (!row || !isOpenRecord(row)) throw learningState("This course is not open any more.");
  return row;
}
export interface OpenLesson {
  record: HrTrainingRecord;
  course: HrLearningCourse;
  lesson: HrLearningLesson;
  outline: LearningOutline;
  progress: Map<string, LessonProgress>;
}
/** The lesson somebody works on, under the lock of their record: published, still in the course, and its turn. */
export async function lockOpenLesson(tx: Tx, userId: string, lessonId: string): Promise<OpenLesson> {
  await assertLearner(userId, tx);
  const { lesson, course } = await publishedLesson(tx, lessonId);
  const record = await lockOpenRecord(tx, userId, course.id);
  const [outline, progress] = [await loadOutline(tx, course.id), await progressOf(tx, record.id)];
  if (lessonStates(outline.lessons, progress, course.ordered).get(lesson.id) === "LOCKED") throw learningState("Finish the lessons before this one first.");
  return { record, course, lesson, outline, progress };
}
export async function publishedLesson(db: Tx, lessonId: string): Promise<{ lesson: HrLearningLesson; course: HrLearningCourse }> {
  const lesson = await db.hrLearningLesson.findUnique({ where: { id: lessonId } });
  const course = lesson?.retiredAt === null ? await db.hrLearningCourse.findUnique({ where: { id: lesson.courseId } }) : null;
  if (!lesson || course?.status !== "PUBLISHED") throw learningNotFound();
  return { lesson, course };
}
