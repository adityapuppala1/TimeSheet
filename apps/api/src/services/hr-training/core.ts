/** What the training services share: days, who may write, the rows under their lock, and creating a record. */
import { randomUUID } from "node:crypto";
import type { HrTrainingCourse, HrTrainingRecord, Prisma } from "@prisma/client";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { assertHrWriter, isHrWriter, type HrNewsActor, type Tx } from "../hr-announcements/core.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { ipOf } from "../hr-organisation/org-shared.js";

export type { Tx };
export type HrTrainingActor = HrNewsActor;
export const HR_TRAINING_COURSE = "HrTrainingCourse";
export const HR_TRAINING_RECORD = "HrTrainingRecord";
/** Still to do, or waiting for HR. */
export const OPEN_TRAINING = { in: ["ASSIGNED", "CHECK"] } as const satisfies Prisma.StringFilter;
export const isOpenRecord = (r: { status: string }) => r.status === "ASSIGNED" || r.status === "CHECK";

export const trainingNotFound = () => new AppError(404, "This training was not found.", { code: "HR_TRAINING_NOT_FOUND" });
export const trainingChanged = () => new AppError(409, "This changed in the meantime. Reload it, then try again.", { code: "HR_TRAINING_CHANGED" });
export const trainingState = (message: string) => new AppError(409, message, { code: "HR_TRAINING_STATE" });
export const trainingInvalid = (message: string) => new AppError(422, message, { code: "HR_TRAINING_INVALID" });
export const mayKeepTraining = isHrWriter;
export const assertTrainingWriter = (actor: HrTrainingActor) => assertHrWriter(actor, "Only HR can keep the training register.");

/* ---------- Days ("YYYY-MM-DD", the workspace's) ---------- */

export const trainingToday = hrChecklistToday;
export const dayOf = (at: Date | null): string | null => at?.toISOString().slice(0, 10) ?? null;
export const dateOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
export const addDays = (day: string, days: number): string => new Date(dateOf(day).getTime() + days * 86_400_000).toISOString().slice(0, 10);

/* ---------- Rows under their lock ---------- */

export async function lockCourse(tx: Tx, id: string, seen?: number): Promise<HrTrainingCourse> {
  await tx.$queryRaw`SELECT id FROM \`HrTrainingCourse\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrTrainingCourse.findUnique({ where: { id } });
  if (!row) throw trainingNotFound();
  if (seen !== undefined && row.version !== seen) throw trainingChanged();
  return row;
}
export async function lockRecord(tx: Tx, id: string, seen: number): Promise<HrTrainingRecord> {
  await tx.$queryRaw`SELECT id FROM \`HrTrainingRecord\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrTrainingRecord.findUnique({ where: { id } });
  if (!row) throw trainingNotFound();
  if (row.version !== seen) throw trainingChanged();
  return row;
}

/* ---------- One record ---------- */

export interface NewTraining {
  courseId: string;
  userId: string;
  dueOn: string | null;
  ruleId?: string;
  assignedById?: string;
}
/** False when they have this course open already: the unique key decides, so two at once give it once. */
export async function giveCourse(db: Tx, { courseId, userId, dueOn, ruleId, assignedById }: NewTraining): Promise<string | null> {
  const id = randomUUID();
  const { count } = await db.hrTrainingRecord.createMany({
    data: [{ id, courseId, userId, openKey: `${courseId}:${userId}`, status: "ASSIGNED", dueOn: dueOn === null ? null : dateOf(dueOn), ruleId, assignedById }],
    skipDuplicates: true
  });
  return count === 1 ? id : null;
}
/** The same for many at once, in one statement. Whoever has a course open already is left out. */
export async function giveCourses(db: Tx, rows: readonly NewTraining[]): Promise<number> {
  if (rows.length === 0) return 0;
  const data = rows.map(({ courseId, userId, dueOn, ruleId, assignedById }) => ({ courseId, userId, openKey: `${courseId}:${userId}`, status: "ASSIGNED", dueOn: dueOn === null ? null : dateOf(dueOn), ruleId, assignedById }));
  return (await db.hrTrainingRecord.createMany({ data, skipDuplicates: true })).count;
}

/** Ids, days and field names only. */
export const auditTraining = (tx: Tx, actor: HrTrainingActor, what: string, entity: string, id: string, metadata: object = {}) => auditTx(tx, actor.id, `hr.training_${what}`, entity, id, metadata, ipOf(actor));
