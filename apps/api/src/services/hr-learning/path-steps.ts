/**
 * Moving people along a path: the next course is given when the one before is done. Right after a course is done, in the background when a
 * path is given or changed, and every hour for everybody. Each step can be repeated: what a crash left out, the next round does. People are
 * read in batches; only a message is one person's. What is written is decided again under the lock of the paths and of the enrolments, in this
 * order and before any record: a path that was changed, or a person who was taken off it, in the meantime counts as it is then.
 */
import { Prisma, type HrLearningPathEnrolment, type HrLearningPathRule } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { loadHrAudience, type HrAudienceDirectory, type HrAudiencePerson } from "../hr-audience.js";
import { addDays, dayOf, giveCourses, isOpenRecord, trainingToday, type NewTraining, type Tx } from "../hr-training/core.js";
import { LEARNING_LINK, sendTrainingNotice, tellNewTraining } from "../hr-training/sending.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

/** Pure: a course that is done and has not ended. */
export const countsAsDone = (r: { status: string; expiresOn: Date | null }, today: string): boolean => r.status === "DONE" && (r.expiresOn === null || dayOf(r.expiresOn)! >= today);

export interface PathStep {
  courseId: string;
  dueDays: number | null;
}
type StepRecord = { courseId: string; status: string; expiresOn: Date | null; updatedAt: Date };
/**
 * Pure. What comes next: a course to give, nothing for now, or the end. A course HR took back since the person is on the path is not given
 * again: that was a decision, and the last change of such a record. An archived course is left out, since nobody can get it.
 */
export function nextStep(steps: readonly PathStep[], records: readonly StepRecord[], { today, since, archived }: { today: string; since: Date; archived: ReadonlySet<string> }): { give: PathStep } | "WAIT" | "DONE" {
  const open = steps.filter((s) => !archived.has(s.courseId)).find((s) => !records.some((r) => r.courseId === s.courseId && countsAsDone(r, today)));
  if (!open) return "DONE";
  const own = records.filter((r) => r.courseId === open.courseId);
  if (own.some((r) => isOpenRecord(r) || (r.status === "CANCELLED" && r.updatedAt >= since))) return "WAIT";
  return { give: open };
}

export async function stepsOf(pathIds: readonly string[], db: Tx = prisma): Promise<Map<string, PathStep[]>> {
  const rows = await db.hrLearningPathCourse.findMany({ where: { pathId: { in: [...pathIds] } }, orderBy: [{ position: "asc" }, { courseId: "asc" }] });
  return new Map(pathIds.map((id) => [id, rows.filter((r) => r.pathId === id).map(({ courseId, dueDays }) => ({ courseId, dueDays }))]));
}

/* ---------- Moving on ---------- */

/** People in one round trip to the database. */
const BATCH = 500;
const batchesOf = <T>(all: readonly T[], size = BATCH): T[][] => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

interface Moves {
  give: { enrolmentId: string; course: NewTraining }[];
  finished: string[];
}
/** What there is to do for one batch: the steps, the archived courses and everybody's records in one query each. */
async function movesOf(db: Tx, rows: readonly HrLearningPathEnrolment[], today: string): Promise<Moves> {
  const steps = await stepsOf([...new Set(rows.map((e) => e.pathId))], db);
  const courseIds = [...new Set([...steps.values()].flat().map((s) => s.courseId))];
  const archived = new Set((await db.hrTrainingCourse.findMany({ where: { id: { in: courseIds }, archivedAt: { not: null } }, select: { id: true } })).map((c) => c.id));
  const records = new Map<string, StepRecord[]>();
  for (const r of await db.hrTrainingRecord.findMany({ where: { userId: { in: [...new Set(rows.map((e) => e.userId))] }, courseId: { in: courseIds } }, select: { userId: true, courseId: true, status: true, expiresOn: true, updatedAt: true } })) records.set(r.userId, [...(records.get(r.userId) ?? []), r]);
  const { give, finished }: Moves = { give: [], finished: [] };
  for (const e of rows) {
    const own = steps.get(e.pathId) ?? [];
    const next = nextStep(own, records.get(e.userId) ?? [], { today, since: e.createdAt, archived });
    if (next === "WAIT") continue;
    // A path without a course that can still be taken proves nothing.
    if (next === "DONE") finished.push(...(own.every((s) => archived.has(s.courseId)) ? [] : [e.id]));
    else give.push({ enrolmentId: e.id, course: { courseId: next.give.courseId, userId: e.userId, dueOn: next.give.dueDays === null ? null : addDays(today, next.give.dueDays), assignedById: e.assignedById } });
  }
  return { give, finished };
}
/** Of these enrolments, the ones that still count, locked until the end of the transaction. The paths first, then the enrolments. */
async function lockEnrolments(tx: Tx, pathIds: readonly string[], ids: readonly string[]): Promise<HrLearningPathEnrolment[]> {
  await tx.$queryRaw`SELECT id FROM \`HrLearningPath\` WHERE id IN (${Prisma.join([...pathIds].sort((a, b) => a.localeCompare(b)))}) ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM \`HrLearningPathEnrolment\` WHERE id IN (${Prisma.join([...ids])}) ORDER BY id FOR UPDATE`;
  const live = await tx.hrLearningPath.findMany({ where: { id: { in: [...pathIds] }, archivedAt: null }, select: { id: true } });
  const rows = await tx.hrLearningPathEnrolment.findMany({ where: { id: { in: [...ids] }, pathId: { in: live.map((p) => p.id) }, status: "ACTIVE" } });
  const here = new Set((await tx.user.findMany({ where: { ...ACTIVE_EMPLOYEE_WHERE, id: { in: rows.map((e) => e.userId) } }, select: { id: true } })).map((u) => u.id));
  return rows.filter((e) => here.has(e.userId));
}
/** Looked at without a lock first, since most people have nothing to do; then only the others, decided again under the locks and written there. */
async function advanceBatch(batch: readonly HrLearningPathEnrolment[], today: string): Promise<void> {
  const seen = await movesOf(prisma, batch, today);
  const ids = new Set([...seen.finished, ...seen.give.map((g) => g.enrolmentId)]);
  if (ids.size === 0) return;
  const pathIds = [...new Set(batch.filter((e) => ids.has(e.id)).map((e) => e.pathId))];
  await hrOrgTransaction(async (tx) => {
    const { give, finished } = await movesOf(tx, await lockEnrolments(tx, pathIds, [...ids]), today);
    await giveCourses(tx, give.map((g) => g.course));
    if (finished.length > 0) await tx.hrLearningPathEnrolment.updateMany({ where: { id: { in: finished } }, data: { status: "DONE", completedAt: new Date() } });
  }, undefined, { maxWait: 10_000, timeout: 30_000 });
}

/** Whoever finished a path and has not heard about it. Claimed first; the claim is given back when nothing went out. */
async function tellFinishedPaths(only: { userId?: string; pathId?: string }, people: ReadonlyMap<string, HrAudiencePerson>, now = new Date()): Promise<void> {
  const rows = await prisma.hrLearningPathEnrolment.findMany({ where: { ...only, status: "DONE", doneToldAt: null }, select: { id: true, pathId: true, userId: true } });
  if (rows.length === 0) return;
  const titles = new Map((await prisma.hrLearningPath.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.pathId))] } }, select: { id: true, title: true } })).map((p) => [p.id, p.title]));
  for (const { id, pathId, userId } of rows) {
    const person = people.get(userId);
    if (!person || (await prisma.hrLearningPathEnrolment.updateMany({ where: { id, doneToldAt: null }, data: { doneToldAt: now } })).count === 0) continue;
    const title = titles.get(pathId) ?? "A path";
    if (!(await sendTrainingNotice(person, `Path finished: ${title}`, `You have finished all courses of "${title}". Open Learn to see them.`, LEARNING_LINK))) await prisma.hrLearningPathEnrolment.updateMany({ where: { id, doneToldAt: now }, data: { doneToldAt: null } });
  }
}

/** All paths, one person's, or one path. Tells people about what they got. */
export async function advancePaths(only: { userId?: string; pathId?: string } = {}, given?: HrAudienceDirectory): Promise<void> {
  const paths = await prisma.hrLearningPath.findMany({ where: { id: only.pathId, archivedAt: null }, select: { id: true } });
  if (paths.length === 0) return;
  const [rows, directory] = await Promise.all([
    prisma.hrLearningPathEnrolment.findMany({ where: { userId: only.userId, pathId: { in: paths.map((p) => p.id) }, status: "ACTIVE" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    given ?? loadHrAudience(prisma, only.userId ? { id: only.userId } : {})
  ]);
  const people = new Map(directory.people.map((p) => [p.id, p]));
  for (const batch of batchesOf(rows.filter((e) => people.has(e.userId)))) await advanceBatch(batch, trainingToday());
  await tellFinishedPaths(only, people);
  await tellNewTraining(given);
}

/* ---------- Who gets a path ---------- */

export async function enrol(db: Tx, pathId: string, userIds: readonly string[], assignedById: string, ruleId?: string): Promise<number> {
  let added = 0;
  for (const batch of batchesOf(userIds, 1000)) added += (await db.hrLearningPathEnrolment.createMany({ data: batch.map((userId) => ({ pathId, userId, assignedById, ruleId })), skipDuplicates: true })).count;
  return added;
}
/** Somebody who had the path, or from whom HR took it, does not get it again by a rule: the unique key of path and person decides. */
export async function applyPathRule(rule: HrLearningPathRule, directory: HrAudienceDirectory, db: Tx = prisma): Promise<number> {
  let covered = directory.people;
  if (rule.targetKind === "NEW_JOINER") {
    // The day the account was made: no other start date is kept for everybody.
    const joined = new Set((await db.user.findMany({ where: { ...ACTIVE_EMPLOYEE_WHERE, createdAt: { gte: rule.createdAt } }, select: { id: true } })).map((u) => u.id));
    covered = covered.filter((p) => joined.has(p.id));
  } else if (rule.targetKind === "DESIGNATION") covered = covered.filter((p) => p.designationId === rule.targetId);
  else {
    const departments = directory.under([rule.targetId!]);
    covered = covered.filter((p) => p.departmentId !== null && departments.has(p.departmentId));
  }
  const had = new Set((await db.hrLearningPathEnrolment.findMany({ where: { pathId: rule.pathId }, select: { userId: true } })).map((e) => e.userId));
  return enrol(db, rule.pathId, covered.flatMap((p) => (had.has(p.id) ? [] : [p.id])), rule.createdById, rule.id);
}
export async function applyPathRules(directory: HrAudienceDirectory): Promise<void> {
  const rules = await prisma.hrLearningPathRule.findMany({ where: { endedAt: null } });
  const live = new Set((await prisma.hrLearningPath.findMany({ where: { id: { in: rules.map((r) => r.pathId) }, archivedAt: null }, select: { id: true } })).map((p) => p.id));
  for (const rule of rules) if (live.has(rule.pathId)) await applyPathRule(rule, directory);
}
