/** Results for HR: how courses and paths go, how far each person is, their quizzes, and one more attempt. Only people who work here now. */
import type { HrLearningAttempt, HrLearningLesson, HrTrainingRecord } from "@prisma/client";
import { hrLearningMoreAttemptsSchema, hrLearningReportQuerySchema, type HrLearningAttemptResult, type HrLearningCourseResults, type HrLearningReport, type HrLearningReportRow } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { audit } from "../audit.service.js";
import { loadHrAudience, loadHrAudiencePerson, type HrAudiencePerson } from "../hr-audience.js";
import { csvOf } from "../hr-insights/dashboard.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { isOpenRecord } from "../hr-training/core.js";
import { LEARNING_LINK, sendTrainingNotice } from "../hr-training/sending.js";
import { recordState, trainingClock } from "../hr-training/views.js";
import { assertLearningWriter, auditLearning, currentRecord, learningNotFound, learningState, quizOf, sharesOf, type HrLearningActor } from "./core.js";
import { attemptForHr, attemptsLeft } from "./quiz.js";

type Finished = Pick<HrLearningAttempt, "recordId" | "lessonId" | "userId" | "scorePercent" | "passed">;

/** For each person and course the record that counts today. */
async function currentRecords(courseIds: readonly string[], userIds: ReadonlySet<string>): Promise<HrTrainingRecord[]> {
  const all = await prisma.hrTrainingRecord.findMany({ where: { courseId: { in: [...courseIds] }, status: { not: "CANCELLED" } } });
  const groups = new Map<string, HrTrainingRecord[]>();
  for (const r of all) {
    if (!userIds.has(r.userId)) continue;
    const key = `${r.courseId}:${r.userId}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].flatMap((g) => currentRecord(g) ?? []);
}
/** Pure. `passed`: of the people who finished a quiz, how many passed every one they took. The average is of their best results. */
export function quizFigures(attempts: readonly Finished[]): Pick<HrLearningReportRow, "passed" | "averageScore"> {
  const best = new Map<string, { userId: string; score: number; passed: boolean }>();
  for (const a of attempts) {
    const key = `${a.recordId}:${a.lessonId}`;
    const before = best.get(key);
    best.set(key, { userId: a.userId, score: Math.max(before?.score ?? 0, a.scorePercent ?? 0), passed: (before?.passed ?? false) || a.passed === true });
  }
  const all = [...best.values()];
  if (all.length === 0) return { passed: null, averageScore: null };
  const people = new Set(all.map((b) => b.userId));
  const failed = new Set(all.filter((b) => !b.passed).map((b) => b.userId));
  return { passed: Math.round(((people.size - failed.size) * 100) / people.size), averageScore: Math.round(all.reduce((sum, b) => sum + b.score, 0) / all.length) };
}

export async function getLearningReport(actor: HrLearningActor, query: unknown): Promise<HrLearningReport> {
  assertLearningWriter(actor);
  const { departmentId } = hrLearningReportQuerySchema.parse(query);
  const [directory, clock, contents, paths] = await Promise.all([loadHrAudience(prisma), trainingClock(), prisma.hrLearningCourse.findMany({ select: { id: true } }), prisma.hrLearningPath.findMany({ where: { archivedAt: null }, orderBy: [{ title: "asc" }, { id: "asc" }] })]);
  const departments = departmentId === undefined ? null : directory.under([departmentId]);
  const people = new Set(directory.people.filter((p) => departments === null || (p.departmentId !== null && departments.has(p.departmentId))).map((p) => p.id));
  const ids = contents.map((c) => c.id);
  const [courses, records, enrolments] = await Promise.all([prisma.hrTrainingCourse.findMany({ where: { id: { in: ids } }, select: { id: true, title: true }, orderBy: [{ title: "asc" }, { id: "asc" }] }), currentRecords(ids, people), prisma.hrLearningPathEnrolment.findMany({ where: { pathId: { in: paths.map((p) => p.id) } }, select: { pathId: true, userId: true, status: true } })]);
  const [progress, attempts] = await Promise.all([
    prisma.hrLearningProgress.findMany({ where: { recordId: { in: records.map((r) => r.id) } }, distinct: ["recordId"], select: { recordId: true } }),
    prisma.hrLearningAttempt.findMany({ where: { recordId: { in: records.map((r) => r.id) }, finishedAt: { not: null } }, select: { recordId: true, lessonId: true, userId: true, scorePercent: true, passed: true } })
  ]);
  const begun = new Set(progress.map((p) => p.recordId));
  return {
    courses: courses.map((c) => {
      const own = records.filter((r) => r.courseId === c.id);
      const recordIds = new Set(own.map((r) => r.id));
      return { id: c.id, title: c.title, given: own.length, started: own.filter((r) => isOpenRecord(r) && begun.has(r.id)).length, done: own.filter((r) => r.status === "DONE").length, overdue: own.filter((r) => recordState(r, clock) === "OVERDUE").length, ...quizFigures(attempts.filter((a) => recordIds.has(a.recordId))) };
    }),
    paths: paths.map((p) => {
      const own = enrolments.filter((e) => e.pathId === p.id && people.has(e.userId));
      return { id: p.id, title: p.title, active: own.filter((e) => e.status === "ACTIVE").length, done: own.filter((e) => e.status === "DONE").length };
    })
  };
}
/** The courses of the same report as a file, on record before it is sent. */
export async function exportLearningReport(actor: HrLearningActor, query: unknown): Promise<{ text: string; name: string }> {
  const { courses } = await getLearningReport(actor, query);
  await audit(actor.id, "hr.learning_exported", "HrLearningCourse", "report", { rows: courses.length }, ipOf(actor));
  const head = ["Course", "Given to", "Started", "Done", "Overdue", "Passed the quizzes (%)", "Average result (%)"];
  return { text: csvOf([head, ...courses.map((c) => [c.title, c.given, c.started, c.done, c.overdue, c.passed, c.averageScore])]), name: "learning-courses.csv" };
}

export async function getLearningResults(actor: HrLearningActor, courseId: string): Promise<HrLearningCourseResults> {
  assertLearningWriter(actor);
  const course = await prisma.hrTrainingCourse.findUnique({ where: { id: courseId }, select: { id: true, title: true } });
  if (!course || (await prisma.hrLearningCourse.count({ where: { id: courseId } })) === 0) throw learningNotFound();
  const [{ people }, clock, quizzes] = await Promise.all([loadHrAudience(prisma), trainingClock(), prisma.hrLearningLesson.findMany({ where: { courseId, kind: "QUIZ", retiredAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] })]);
  const byId = new Map(people.map((p) => [p.id, p]));
  const records = await currentRecords([courseId], new Set(byId.keys()));
  const ids = { in: records.map((r) => r.id) };
  const [shares, attempts, progress, certificates] = await Promise.all([
    sharesOf(records),
    prisma.hrLearningAttempt.findMany({ where: { recordId: ids }, orderBy: { number: "asc" } }),
    prisma.hrLearningProgress.findMany({ where: { recordId: ids, extraAttempts: { gt: 0 } }, select: { recordId: true, lessonId: true, extraAttempts: true } }),
    prisma.hrLearningCertificate.findMany({ where: { recordId: ids }, select: { id: true, recordId: true } })
  ]);
  const quizRow = (r: HrTrainingRecord, lesson: HrLearningLesson): HrLearningCourseResults["people"][number]["quizzes"][number] => {
    const own = attempts.filter((a) => a.recordId === r.id && a.lessonId === lesson.id);
    const finished = own.filter((a) => a.finishedAt !== null);
    const extra = progress.find((p) => p.recordId === r.id && p.lessonId === lesson.id)?.extraAttempts ?? 0;
    return { lessonId: lesson.id, title: lesson.title, attempts: own.length, attemptsLeft: attemptsLeft(quizOf(lesson), own.length, extra), best: finished.length === 0 ? null : Math.max(...finished.map((a) => a.scorePercent ?? 0)), passed: finished.some((a) => a.passed === true), latestAttemptId: finished.at(-1)?.id ?? null };
  };
  const personView = (p: HrAudiencePerson) => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl, active: true });
  const rows = records.map((r) => ({ recordId: r.id, person: personView(byId.get(r.userId)!), state: recordState(r, clock), share: shares.get(r.id)!, certificateId: certificates.find((c) => c.recordId === r.id)?.id ?? null, quizzes: quizzes.map((q) => quizRow(r, q)) }));
  return { courseId, title: course.title, people: rows.sort((a, b) => a.person.name.localeCompare(b.person.name) || a.recordId.localeCompare(b.recordId)) };
}

/** What somebody answered, on record as soon as it is opened. Not their own: right answers are for after the last attempt there too. */
export async function openLearningAttempt(actor: HrLearningActor, id: string): Promise<HrLearningAttemptResult> {
  assertLearningWriter(actor);
  const { userId, ...result } = await attemptForHr(id);
  if (userId === actor.id) throw learningState("Open your own attempts under Learn.");
  await auditLearning(prisma, actor, "attempt_opened", "HrLearningAttempt", id, { subjectUserId: userId });
  return result;
}

/** One more, only when none is left: so a double click gives one. The reason stays in the audit. */
export async function giveLearningAttempt(actor: HrLearningActor, body: unknown): Promise<HrLearningCourseResults> {
  assertLearningWriter(actor);
  const { recordId, lessonId, reason } = hrLearningMoreAttemptsSchema.parse(body);
  const { userId, courseId, title } = await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrTrainingRecord\` WHERE id = ${recordId} FOR UPDATE`;
    const [record, lesson] = [await tx.hrTrainingRecord.findUnique({ where: { id: recordId } }), await tx.hrLearningLesson.findUnique({ where: { id: lessonId } })];
    if (!record || !lesson || lesson.courseId !== record.courseId || lesson.kind !== "QUIZ" || lesson.retiredAt !== null) throw learningNotFound();
    if (record.userId === actor.id) throw learningState("Somebody else in HR gives you another attempt.");
    if (!isOpenRecord(record)) throw learningState("This course is not open for them any more.");
    const where = { recordId_lessonId: { recordId, lessonId } };
    const [progress, used] = [await tx.hrLearningProgress.findUnique({ where }), await tx.hrLearningAttempt.count({ where: { recordId, lessonId } })];
    const open = await tx.hrLearningAttempt.count({ where: { recordId, lessonId, finishedAt: null } });
    if (!progress || progress.doneAt !== null || open > 0 || attemptsLeft(quizOf(lesson), used, progress.extraAttempts) !== 0) throw learningState("They still have an attempt, or have passed.");
    await tx.hrLearningProgress.update({ where, data: { extraAttempts: { increment: 1 } }, select: { recordId: true } });
    await auditLearning(tx, actor, "attempt_given", "HrTrainingRecord", recordId, { subjectUserId: record.userId, lessonId, reason });
    return { userId: record.userId, courseId: record.courseId, title: lesson.title };
  });
  const { person } = await loadHrAudiencePerson(prisma, userId);
  if (person) await sendTrainingNotice(person, `Another attempt: ${title}`, `HR has given you another attempt at the quiz "${title}". Open Learn to take it.`, LEARNING_LINK);
  return getLearningResults(actor, courseId);
}
