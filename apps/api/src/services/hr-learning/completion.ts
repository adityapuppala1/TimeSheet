/**
 * When a course is done by its lessons: decided here, under the lock of the training record. HR can also mark a record done in the register
 * (hr-training/register.ts), whatever was learned; that gives the certificate only when every required lesson is done (certifyConfirmedTx).
 */
import { randomInt } from "node:crypto";
import type { HrLearningCourse, HrTrainingRecord } from "@prisma/client";
import { hrTrainingAddMonths } from "@timesheet/shared";
import { runInBackground } from "../../utils/run-in-background.js";
import { dateOf, trainingToday } from "../hr-training/core.js";
import { closeRecordTx } from "../hr-training/mine.js";
import { wroteIt } from "./authors.js";
import { loadOutline, progressOf, shareOf, type HrLearningActor, type Tx } from "./core.js";
import { coursesWithLessons } from "./guard.js";
import { advancePaths } from "./path-steps.js";

/** "C-2027-7KQ4M2XD": nobody can guess the next one, and no letter looks like a digit. */
const LETTERS = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const certificateNumber = (day: string): string => `C-${day.slice(0, 4)}-${Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join("")}`;

/** Closes the record when every required lesson is done. False: it stays open, for a lesson that is missing, for HR, or while the course is taken back to a draft. */
export async function completeCourseTx(tx: Tx, actor: HrLearningActor, record: HrTrainingRecord, content: HrLearningCourse): Promise<boolean> {
  if (content.status !== "PUBLISHED") return false;
  const [outline, progress] = [await loadOutline(tx, content.id), await progressOf(tx, record.id)];
  const share = shareOf(outline.lessons, progress);
  if (share.of === 0 || share.done < share.of) return false;
  const course = await tx.hrTrainingCourse.findUniqueOrThrow({ where: { id: content.id } });
  if (course.needsCertificate || (await wroteIt(tx, course, content, record.userId))) return false;
  const today = trainingToday();
  const expiresOn = course.validMonths === null ? null : hrTrainingAddMonths(today, course.validMonths);
  await closeRecordTx(tx, actor, record, today, expiresOn);
  if (content.certificate) await certifyTx(tx, record, course.title, today, expiresOn);
  return true;
}
async function certifyTx(tx: Tx, record: HrTrainingRecord, courseTitle: string, issuedOn: string, expiresOn: string | null): Promise<void> {
  const person = await tx.user.findUniqueOrThrow({ where: { id: record.userId }, select: { name: true } });
  const data = { number: certificateNumber(issuedOn), recordId: record.id, courseId: record.courseId, userId: record.userId, personName: person.name, courseTitle, issuedOn: dateOf(issuedOn), expiresOn: expiresOn === null ? null : dateOf(expiresOn) };
  await tx.hrLearningCertificate.create({ data, select: { id: true } });
}
/** HR has marked it done in the register: the certificate too, when every lesson was really done. Otherwise the register's entry is all there is. */
export async function certifyConfirmedTx(tx: Tx, record: HrTrainingRecord, courseTitle: string, issuedOn: string, expiresOn: string | null): Promise<void> {
  if (!(await coursesWithLessons([record.courseId], tx)).has(record.courseId)) return;
  const content = await tx.hrLearningCourse.findUniqueOrThrow({ where: { id: record.courseId } });
  const share = shareOf((await loadOutline(tx, content.id)).lessons, await progressOf(tx, record.id));
  if (content.certificate && share.of > 0 && share.done === share.of) await certifyTx(tx, record, courseTitle, issuedOn, expiresOn);
}
/** After the commit: the next course of a path. The hourly round does what fails here. */
export function afterCourseDone(done: boolean, userId: string): void {
  if (done) runInBackground(advancePaths({ userId }), "hr-learning");
}
