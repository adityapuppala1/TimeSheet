/** People who are mentioned in the text of a lesson: who of them can see the course, and telling them, once for all lessons that name them. */
import { prisma } from "../../config/prisma.js";
import { loadHrAudience } from "../hr-audience.js";
import { tellMentioned } from "../hr-media/telling.js";
import { LEARNING_LINK } from "../hr-training/sending.js";

/** Everybody who has the course, or every employee when it is in the catalogue. Whether it is published is not asked here. */
export async function courseAudience(courseId: string): Promise<{ id: string; name: string }[]> {
  const [course, content, records, { people }] = await Promise.all([
    prisma.hrTrainingCourse.findUnique({ where: { id: courseId }, select: { archivedAt: true } }),
    prisma.hrLearningCourse.findUnique({ where: { id: courseId }, select: { catalogue: true } }),
    prisma.hrTrainingRecord.findMany({ where: { courseId, status: { not: "CANCELLED" } }, select: { userId: true } }),
    loadHrAudience(prisma)
  ]);
  if (content?.catalogue && course?.archivedAt === null) return people;
  const has = new Set(records.map((r) => r.userId));
  return people.filter((p) => has.has(p.id));
}

const isPublished = async (courseId: string): Promise<boolean> => (await prisma.hrLearningCourse.count({ where: { id: courseId, status: "PUBLISHED" } })) > 0;
export async function tellCourseMentions(courseId: string): Promise<number> {
  const [course, lessons] = await Promise.all([prisma.hrTrainingCourse.findUnique({ where: { id: courseId }, select: { title: true } }), prisma.hrLearningLesson.findMany({ where: { courseId, retiredAt: null }, select: { id: true } })]);
  const ids = lessons.map((l) => l.id);
  const waiting = { ownerKind: "LESSON", ownerId: { in: ids }, current: true, told: false };
  if (!course || !(await isPublished(courseId)) || (await prisma.hrTextMention.count({ where: waiting })) === 0) return 0;
  const notice = { category: "hr.training", title: `You are mentioned in a course: ${course.title}`, body: `A lesson of "${course.title}" mentions you. Open Learning to see the course.`, link: LEARNING_LINK } as const;
  return tellMentioned("LESSON", ids, await courseAudience(courseId), notice, () => isPublished(courseId));
}
/** The worker's round: who got a course since then. */
export async function tellLessonMentions(): Promise<number> {
  const waiting = await prisma.hrTextMention.findMany({ where: { ownerKind: "LESSON", current: true, told: false }, select: { ownerId: true }, distinct: ["ownerId"] });
  const courses = await prisma.hrLearningLesson.findMany({ where: { id: { in: waiting.map((w) => w.ownerId) }, retiredAt: null }, select: { courseId: true }, distinct: ["courseId"] });
  let sent = 0;
  for (const { courseId } of courses) sent += await tellCourseMentions(courseId);
  return sent;
}
