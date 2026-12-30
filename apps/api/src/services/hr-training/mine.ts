/** What a person sees and does with their own courses, and what a manager sees of the people who report to them. */
import type { HrTrainingRecord } from "@prisma/client";
import { hrTrainingFinishSchema, hrTrainingGoalSchema, hrTrainingSessionChoiceSchema, type HrEntryTraining, type HrMyTraining, type HrTeamTraining } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { loadHrAudience, loadHrAudiencePerson } from "../hr-audience.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { loadRecord, relationTo } from "../hr-performance/records.js";
import type { HrPerfActor } from "../hr-performance/core.js";
import { auditTraining, dateOf, HR_TRAINING_RECORD, isOpenRecord, lockRecord, OPEN_TRAINING, trainingInvalid, trainingNotFound, trainingState, trainingToday, type HrTrainingActor, type Tx } from "./core.js";
import { assertModule, hasModule } from "../module-access.service.js";
import { whyNotAlone } from "../hr-learning/authors.js";
import { trainingEnd } from "./sending.js";
import { linkableGoals, recordViews, sessionViews, trainingClock } from "./views.js";

export async function getMyTraining(actor: HrTrainingActor): Promise<HrMyTraining> {
  const userId = actor.id;
  const { person } = await loadHrAudiencePerson(prisma, userId);
  if (!person) return { items: [], goals: [] };
  const rows = await prisma.hrTrainingRecord.findMany({ where: { userId, status: { not: "CANCELLED" } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }] });
  const [views, upcoming, goals] = await Promise.all([
    recordViews(rows, new Map([[userId, person]]), { actor, reader: "SELF" }),
    prisma.hrTrainingSession.findMany({ where: { courseId: { in: rows.filter((r) => r.status === "ASSIGNED").map((r) => r.courseId) }, cancelledAt: null, startsAt: { gt: new Date() } }, orderBy: { startsAt: "asc" } }),
    linkableGoals(actor)
  ]);
  const seen = await sessionViews(upcoming);
  return { items: views.map((v) => ({ ...v, sessions: v.can.chooseSession ? upcoming.filter((s) => s.courseId === v.course.id).map((s) => seen.get(s.id)!) : [] })), goals };
}

/** Their own, and only while they are an employee. 404 for anybody else's. */
export async function lockOwnRecord(tx: Tx, actor: HrTrainingActor, id: string, version: number): Promise<HrTrainingRecord> {
  const own = await tx.hrTrainingRecord.findFirst({ where: { id, userId: actor.id }, select: { id: true } });
  if (!own) throw trainingNotFound();
  return lockRecord(tx, id, version);
}
export function assertDoneDay(day: string): void {
  if (day > trainingToday()) throw trainingInvalid("The day it was done can't be in the future.");
}

export async function finishMyTraining(actor: HrTrainingActor, id: string, body: unknown): Promise<HrMyTraining> {
  const { version, completedOn } = hrTrainingFinishSchema.parse(body);
  assertDoneDay(completedOn);
  await hrOrgTransaction(async (tx) => {
    const row = await lockOwnRecord(tx, actor, id, version);
    const course = await tx.hrTrainingCourse.findUniqueOrThrow({ where: { id: row.courseId } });
    if (row.status !== "ASSIGNED") throw trainingState("This training is not open any more.");
    const alone = await whyNotAlone(tx, course, actor.id);
    if (alone === "LESSONS") throw trainingState("This course has lessons. It is done when you have finished them, or when HR marks it done.");
    if (course.needsCertificate) throw trainingState("Upload the certificate: HR marks it done.");
    if (!course.selfComplete) throw trainingState("HR marks this training done.");
    if (alone === "WROTE") throw trainingState("You worked on this course, so somebody else in HR marks it done for you.");
    await closeRecordTx(tx, actor, row, completedOn, trainingEnd(completedOn, course.validMonths));
  });
  return getMyTraining(actor);
}

/** Done: nothing is open any more, so the course can be given again later. */
export async function closeRecordTx(tx: Tx, actor: HrTrainingActor, row: HrTrainingRecord, completedOn: string, expiresOn: string | null): Promise<void> {
  const data = { status: "DONE", openKey: null, completedOn: dateOf(completedOn), completedById: actor.id, expiresOn: expiresOn === null ? null : dateOf(expiresOn), returnNote: "", version: row.version + 1 };
  await tx.hrTrainingRecord.update({ where: { id: row.id }, data, select: { id: true } });
  await auditTraining(tx, actor, "done", HR_TRAINING_RECORD, row.id, { subjectUserId: row.userId });
}

/** The seat is counted under the lock of the session, so the last one is given once. */
export async function chooseSessionTx(tx: Tx, actor: HrTrainingActor, row: HrTrainingRecord, sessionId: string | null): Promise<void> {
  if (row.status !== "ASSIGNED") throw trainingState("This training is not open any more.");
  if (sessionId !== null && sessionId !== row.sessionId) {
    await tx.$queryRaw`SELECT id FROM \`HrTrainingSession\` WHERE id = ${sessionId} FOR UPDATE`;
    const session = await tx.hrTrainingSession.findUnique({ where: { id: sessionId } });
    if (!session || session.courseId !== row.courseId) throw trainingNotFound();
    if (session.cancelledAt !== null || session.startsAt <= new Date()) throw trainingState("This session can't be joined any more. Choose another one.");
    const taken = await tx.hrTrainingRecord.count({ where: { sessionId, status: { not: "CANCELLED" } } });
    if (session.seats !== null && taken >= session.seats) throw trainingState("This session is full. Choose another one.");
  }
  await tx.hrTrainingRecord.update({ where: { id: row.id }, data: { sessionId, version: row.version + 1 }, select: { id: true } });
  await auditTraining(tx, actor, "session_chosen", HR_TRAINING_RECORD, row.id, { subjectUserId: row.userId });
}
export async function chooseMySession(actor: HrTrainingActor, id: string, body: unknown): Promise<HrMyTraining> {
  const { version, sessionId } = hrTrainingSessionChoiceSchema.parse(body);
  await hrOrgTransaction(async (tx) => chooseSessionTx(tx, actor, await lockOwnRecord(tx, actor, id, version), sessionId));
  return getMyTraining(actor);
}

export async function linkMyGoal(actor: HrTrainingActor, id: string, body: unknown): Promise<HrMyTraining> {
  const { version, goal } = hrTrainingGoalSchema.parse(body);
  const goals = goal === null ? [] : await linkableGoals(actor);
  if (goal !== null && !goals.some((g) => g.entryId === goal.entryId && g.goalId === goal.goalId)) throw trainingInvalid("Choose one of your goals.");
  await hrOrgTransaction(async (tx) => {
    const row = await lockOwnRecord(tx, actor, id, version);
    if (!isOpenRecord(row)) throw trainingState("This training is not open any more.");
    await tx.hrTrainingRecord.update({ where: { id }, data: { perfEntryId: goal?.entryId ?? null, goalId: goal?.goalId ?? null, version: row.version + 1 }, select: { id: true } });
    await auditTraining(tx, actor, "goal_linked", HR_TRAINING_RECORD, id, { subjectUserId: row.userId });
  });
  return getMyTraining(actor);
}

/* ---------- A manager ---------- */

/** The people who report to them today, and how far they are. Finished ones without an end are history and are left out after a year. */
const YEAR = 365 * 86_400_000;
export async function getTeamTraining(actor: HrTrainingActor): Promise<HrTeamTraining> {
  const { people } = await loadHrAudience(prisma, { managerId: actor.id });
  const rows = await prisma.hrTrainingRecord.findMany({
    where: { userId: { in: people.map((p) => p.id) }, OR: [{ status: OPEN_TRAINING }, { status: "DONE", OR: [{ expiresOn: { not: null } }, { completedOn: { gte: new Date(Date.now() - YEAR) } }] }] },
    orderBy: [{ dueOn: "asc" }, { id: "asc" }]
  });
  const items = await recordViews(rows, new Map(people.map((p) => [p.id, p])), { actor, reader: "MANAGER" });
  const count = (...states: string[]) => items.filter((i) => states.includes(i.state)).length;
  return { items, counts: { people: people.length, open: count("TO_DO", "OVERDUE", "CHECK"), overdue: count("OVERDUE"), expiring: count("EXPIRING", "EXPIRED") } };
}

/* ---------- On a performance entry ---------- */

/** For those who may see the entry: the person, their reviewer, and HR. */
export async function getEntryTraining(actor: HrPerfActor, entryId: string): Promise<HrEntryTraining> {
  const record = await loadRecord(prisma, entryId);
  if (!record) throw trainingNotFound();
  const { entry, cycle } = record;
  const who = relationTo(actor, entry);
  const sides = [who.self && "training.mine", who.reviewer && "training.team", (who.view || who.config) && "training.register"].filter((side) => side !== false);
  if (sides.length === 0) throw trainingNotFound();
  // One of the three pages is enough: a manager in HR keeps it when only the team page is taken from the role.
  if (!sides.some((side) => hasModule(actor, side))) assertModule(actor, sides[0]!);
  const { person } = await loadHrAudiencePerson(prisma, entry.userId);
  if (!person) return { items: [] };
  const period = { gte: dateOf(cycle.periodStart), lte: dateOf(cycle.periodEnd) };
  const rows = await prisma.hrTrainingRecord.findMany({ where: { userId: entry.userId, status: { not: "CANCELLED" }, OR: [{ completedOn: period }, { status: OPEN_TRAINING, dueOn: period }, { perfEntryId: entryId }] }, orderBy: [{ completedOn: "asc" }, { dueOn: "asc" }, { id: "asc" }] });
  const reader = who.self ? "SELF" : "MANAGER";
  return { items: (await recordViews(rows, new Map([[entry.userId, person]]), { actor, reader }, await trainingClock())).map((v) => ({ ...v, returnNote: "", certificate: null })) };
}
