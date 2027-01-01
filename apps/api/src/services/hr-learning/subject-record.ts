/** Download my data and the anonymiser, for learning courses. Everything about the person goes with them. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { dayOf } from "../hr-training/core.js";
import { dayOfMoment } from "./core.js";
import { eraseMentionTx, everMentionedIn, mentionedIn } from "../hr-media/text.js";
import { openHrText } from "../hr-support/seal.js";
import type { HrLearningAnswers, HrLearningAskedQuestion } from "@timesheet/shared";

export const LEARNING_EXPORT_KEYS = ["what", "title", "lesson", "status", "startedOn", "doneOn", "validUntil", "result", "details"] as const;
type Row = Record<(typeof LEARNING_EXPORT_KEYS)[number], string | null>;
const EMPTY: Row = { what: null, title: null, lesson: null, status: null, startedOn: null, doneOn: null, validUntil: null, result: null, details: null };

/** What they answered, in words. What would have been right is the company's, and stays out. */
function answersText(sheet: string | null, answers: string | null): string | null {
  if (sheet === null || answers === null) return null;
  const chosen = new Map((JSON.parse(answers) as HrLearningAnswers).map((a) => [a.questionId, a.optionIds]));
  return (JSON.parse(sheet) as HrLearningAskedQuestion[]).map((q) => `${q.text}: ${q.options.filter((o) => chosen.get(q.id)?.includes(o.id)).map((o) => o.text).join("; ") || "no answer"}`).join("\n");
}

function attemptStatus(a: { finishedAt: Date | null; passed: boolean | null }): string {
  if (a.finishedAt === null) return "Open";
  return a.passed ? "Passed" : "Not passed";
}

/** In a course people can take, or could. */
async function lessonsNaming(userId: string): Promise<{ id: string; title: string; courseId: string }[]> {
  const lessons = await prisma.hrLearningLesson.findMany({ where: { id: { in: await mentionedIn(prisma, "LESSON", userId) } }, select: { id: true, title: true, courseId: true }, orderBy: { id: "asc" } });
  const shown = new Set((await prisma.hrLearningCourse.findMany({ where: { id: { in: lessons.map((l) => l.courseId) }, publishedAt: { not: null } }, select: { id: true } })).map((c) => c.id));
  return lessons.filter((l) => shown.has(l.courseId));
}

export async function learningForExport(userId: string): Promise<Row[]> {
  const where = { userId };
  const [progress, attempts, enrolments, certificates, suggestions, wrote, named] = await Promise.all([
    prisma.hrLearningProgress.findMany({ where, orderBy: [{ openedAt: "asc" }, { lessonId: "asc" }] }),
    prisma.hrLearningAttempt.findMany({ where, orderBy: [{ startedAt: "asc" }, { id: "asc" }], omit: { sheetEnc: false, answersEnc: false } }),
    prisma.hrLearningPathEnrolment.findMany({ where, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    prisma.hrLearningCertificate.findMany({ where, orderBy: [{ issuedOn: "asc" }, { id: "asc" }] }),
    prisma.hrLearningSuggestion.findMany({ where, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    prisma.hrLearningAuthor.findMany({ where, orderBy: [{ createdAt: "asc" }, { subjectId: "asc" }] }),
    lessonsNaming(userId)
  ]);
  const [courseWork, questionWork] = [wrote.filter((w) => w.kind === "COURSE"), wrote.filter((w) => w.kind === "QUESTION")];
  if ([progress, attempts, enrolments, certificates, suggestions, wrote, named].every((rows) => rows.length === 0)) return [];
  const lessons = await prisma.hrLearningLesson.findMany({ where: { id: { in: [...progress, ...attempts].map((r) => r.lessonId) } }, select: { id: true, title: true, courseId: true } });
  lessons.push(...named);
  // While an attempt at a quiz is open, what they answered before would tell them what to change.
  const open = new Set(attempts.filter((a) => a.finishedAt === null).map((a) => a.lessonId));
  const [courses, paths] = await Promise.all([
    prisma.hrTrainingCourse.findMany({ where: { id: { in: [...[...lessons, ...suggestions].map((r) => r.courseId), ...courseWork.map((w) => w.subjectId)] } }, select: { id: true, title: true } }),
    prisma.hrLearningPath.findMany({ where: { id: { in: enrolments.map((e) => e.pathId) } }, select: { id: true, title: true } })
  ]);
  const titleOf = (id: string | undefined) => courses.find((c) => c.id === id)?.title ?? null;
  const lessonOf = (id: string) => {
    const lesson = lessons.find((l) => l.id === id);
    return { title: titleOf(lesson?.courseId), lesson: lesson?.title ?? null };
  };
  return [
    ...progress.map((p) => ({ ...EMPTY, what: "Lesson", ...lessonOf(p.lessonId), status: p.doneAt ? "Done" : "Started", startedOn: dayOfMoment(p.openedAt), doneOn: dayOfMoment(p.doneAt), details: p.scorm === null ? null : JSON.stringify(p.scorm) })),
    ...attempts.map((a) => ({
      ...EMPTY,
      what: `Quiz attempt ${a.number}`,
      ...lessonOf(a.lessonId),
      status: attemptStatus(a),
      startedOn: dayOfMoment(a.startedAt),
      doneOn: dayOfMoment(a.finishedAt),
      result: a.scorePercent === null ? null : `${a.scorePercent}%`,
      details: open.has(a.lessonId) ? null : answersText(openHrText("HrLearningAttempt", a.id, "sheet", a.sheetEnc), openHrText("HrLearningAttempt", a.id, "answers", a.answersEnc))
    })),
    ...enrolments.map((e) => ({ ...EMPTY, what: "Path", title: paths.find((p) => p.id === e.pathId)?.title ?? null, status: { ACTIVE: "Active", DONE: "Done" }[e.status] ?? "Taken back", startedOn: dayOfMoment(e.createdAt), doneOn: dayOfMoment(e.completedAt) })),
    ...certificates.map((c) => ({ ...EMPTY, what: "Certificate", title: c.courseTitle, doneOn: dayOf(c.issuedOn), validUntil: dayOf(c.expiresOn), details: c.number })),
    ...suggestions.map((s) => ({ ...EMPTY, what: "Suggested by a manager", title: titleOf(s.courseId), status: { OPEN: "Open", ACCEPTED: "Accepted" }[s.status] ?? "Declined", startedOn: dayOfMoment(s.createdAt), doneOn: dayOfMoment(s.answeredAt), details: s.note || null })),
    ...courseWork.map((w) => ({ ...EMPTY, what: "Wrote for a course", title: titleOf(w.subjectId), startedOn: dayOfMoment(w.createdAt) })),
    ...named.map((l) => ({ ...EMPTY, what: "Mentioned in a lesson", ...lessonOf(l.id) })),
    // How many, not which: what a question asks is the company's.
    ...(questionWork.length === 0 ? [] : [{ ...EMPTY, what: "Wrote quiz questions", startedOn: dayOfMoment(questionWork[0]!.createdAt), details: String(questionWork.length) }])
  ];
}

/** The person, when there is anything of theirs. */
export async function learningEraseItems(db: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const where = { userId };
  const counts = await Promise.all([db.hrLearningProgress.count({ where }), db.hrLearningAttempt.count({ where }), db.hrLearningPathEnrolment.count({ where }), db.hrLearningCertificate.count({ where }), db.hrLearningSuggestion.count({ where }), db.hrLearningAuthor.count({ where }), db.hrTextMention.count({ where: { ...where, ownerKind: "LESSON" } })]);
  return counts.some((n) => n > 0) ? [userId] : [];
}
export async function eraseLearningTx(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const where = { userId };
  await tx.hrLearningAttempt.deleteMany({ where });
  await tx.hrLearningProgress.deleteMany({ where });
  await tx.hrLearningPathEnrolment.deleteMany({ where });
  await tx.hrLearningCertificate.deleteMany({ where });
  await tx.hrLearningSuggestion.deleteMany({ where });
  await tx.hrLearningAuthor.deleteMany({ where });
  for (const id of await everMentionedIn(tx, "LESSON", userId)) await eraseMentionTx(tx, { kind: "LESSON", id }, userId);
}
