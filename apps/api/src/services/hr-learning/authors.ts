/**
 * Who has ever written a course: its entry in the register, its content, a file or a question it has or had. They know the answers and could
 * take lessons out, so somebody else in HR confirms that they are done, with lessons (completion.ts) and without (hr-training/mine.ts).
 * A leaf: hr-training writes and asks here too.
 */
import type { HrLearningCourse, HrTrainingCourse, Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

/** In the transaction of the change itself. Once per person, for good. */
export async function writtenBy(tx: Tx, kind: "COURSE" | "QUESTION", subjectIds: readonly string[], userIds: readonly string[]): Promise<void> {
  await tx.hrLearningAuthor.createMany({ data: subjectIds.flatMap((subjectId) => [...new Set(userIds)].map((userId) => ({ kind, subjectId, userId }))), skipDuplicates: true });
}

/** Before a quiz stops asking these questions: whoever wrote them knows this course for good. */
export async function keepQuestionAuthors(tx: Tx, courseId: string, questionIds: readonly string[]): Promise<void> {
  const authors = await tx.hrLearningAuthor.findMany({ where: { kind: "QUESTION", subjectId: { in: [...questionIds] } }, select: { userId: true } });
  await writtenBy(tx, "COURSE", [courseId], authors.map((a) => a.userId));
}

type Hands = "id" | "createdById" | "updatedById";
/** The course in the register, its sections and lessons, or a question its quizzes ask. The columns of the course speak for what is older than this table. */
export async function wroteIt(db: Tx, course: Pick<HrTrainingCourse, Hands>, content: Pick<HrLearningCourse, Hands> | null, userId: string): Promise<boolean> {
  if ([course.createdById, course.updatedById, content?.createdById, content?.updatedById].includes(userId)) return true;
  if ((await db.hrLearningAuthor.count({ where: { kind: "COURSE", subjectId: course.id, userId } })) > 0) return true;
  if (content === null) return false;
  const quizzes = await db.hrLearningLesson.findMany({ where: { courseId: course.id, kind: "QUIZ", retiredAt: null }, select: { id: true } });
  const asked = await db.hrLearningQuizQuestion.findMany({ where: { lessonId: { in: quizzes.map((l) => l.id) } }, select: { questionId: true } });
  return (await db.hrLearningAuthor.count({ where: { kind: "QUESTION", subjectId: { in: asked.map((a) => a.questionId) }, userId } })) > 0;
}

/**
 * Why a person can't mark their own record of a course done in the register. Content counts from the day it exists, as a draft and with the
 * module off too: taking a course back must not open this way around its lessons. Null: they can, as far as this is concerned.
 */
export async function whyNotAlone(db: Tx, course: Pick<HrTrainingCourse, Hands>, userId: string): Promise<"LESSONS" | "WROTE" | null> {
  if ((await db.hrLearningCourse.count({ where: { id: course.id } })) > 0) return "LESSONS";
  return (await wroteIt(db, course, null, userId)) ? "WROTE" : null;
}
