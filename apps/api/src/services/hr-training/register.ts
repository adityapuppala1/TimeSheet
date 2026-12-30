/** The register for HR: courses, sessions, who a course is given to, and what is done with a record. */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HrTrainingCourse, HrTrainingSession } from "@prisma/client";
import {
  hrTrainingArchiveSchema,
  hrTrainingAssignSchema,
  hrTrainingCourseSaveSchema,
  hrTrainingCourseSchema,
  hrTrainingFinishSchema,
  hrTrainingSessionChoiceSchema,
  hrTrainingSessionSchema,
  hrVersionSchema,
  type HrTrainingAssign,
  type HrTrainingAssigned,
  type HrTrainingCourseInput,
  type HrTrainingCourseRow,
  type HrTrainingCourseView,
  type HrTrainingOptions,
  type HrTrainingRegister,
  type HrTrainingRuleView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { loadHrAudience } from "../hr-audience.js";
import { writtenBy } from "../hr-learning/authors.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { assertTrainingWriter, auditTraining, giveCourse, HR_TRAINING_COURSE, HR_TRAINING_RECORD, isOpenRecord, lockCourse, lockRecord, trainingInvalid, trainingNotFound, trainingState, trainingToday, type HrTrainingActor, type Tx } from "./core.js";
import { certifyConfirmedTx } from "../hr-learning/completion.js";
import { shredCertificatesTx } from "./certificates.js";
import { assertDoneDay, chooseSessionTx, closeRecordTx } from "./mine.js";
import { applyRule } from "./rules.js";
import { sendTrainingNotice, tellNewTraining, trainingEnd } from "./sending.js";
import { recordState, sessionViews, trainingClock } from "./views.js";

/* ---------- Courses ---------- */

const inputOf = (c: HrTrainingCourse): HrTrainingCourseInput => ({ title: c.title, summary: c.summary, provider: c.provider, link: c.link, needsCertificate: c.needsCertificate, validMonths: c.validMonths, selfComplete: c.selfComplete });

async function courseRows(courses: readonly HrTrainingCourse[]): Promise<HrTrainingCourseRow[]> {
  const [clock, { people }, records] = await Promise.all([
    trainingClock(),
    loadHrAudience(prisma),
    prisma.hrTrainingRecord.findMany({ where: { courseId: { in: courses.map((c) => c.id) }, status: { not: "CANCELLED" } }, select: { courseId: true, userId: true, status: true, dueOn: true, expiresOn: true } })
  ]);
  const here = new Set(people.map((p) => p.id));
  const states = new Map<string, string[]>();
  for (const r of records) if (here.has(r.userId)) states.set(r.courseId, [...(states.get(r.courseId) ?? []), recordState(r, clock)]);
  return courses.map((c) => {
    const count = (...wanted: string[]) => (states.get(c.id) ?? []).filter((s) => wanted.includes(s)).length;
    return { ...inputOf(c), id: c.id, version: c.version, archived: c.archivedAt !== null, counts: { open: count("TO_DO", "OVERDUE", "CHECK"), overdue: count("OVERDUE"), done: count("DONE", "EXPIRING"), toCheck: count("CHECK") } };
  });
}

export async function getTrainingRegister(actor: HrTrainingActor): Promise<HrTrainingRegister> {
  assertTrainingWriter(actor);
  return { courses: await courseRows(await prisma.hrTrainingCourse.findMany({ orderBy: [{ title: "asc" }, { id: "asc" }] })), can: { write: true } };
}
export async function getTrainingOptions(actor: HrTrainingActor): Promise<HrTrainingOptions> {
  assertTrainingWriter(actor);
  const live = { where: { archivedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } } as const;
  const [departments, designations] = await Promise.all([prisma.hrDepartment.findMany(live), prisma.hrDesignation.findMany(live)]);
  return { departments, designations };
}

async function ruleViews(courseId: string): Promise<HrTrainingRuleView[]> {
  const rules = await prisma.hrTrainingRule.findMany({ where: { courseId, endedAt: null }, orderBy: { createdAt: "asc" } });
  const where = { id: { in: rules.map((r) => r.targetId) } };
  const select = { id: true, name: true } as const;
  const names = new Map([...(await prisma.hrDepartment.findMany({ where, select })), ...(await prisma.hrDesignation.findMany({ where, select }))].map((n) => [n.id, n.name]));
  return rules.map((r) => ({ id: r.id, kind: r.targetKind as HrTrainingRuleView["kind"], name: names.get(r.targetId) ?? "A deleted one", dueDays: r.dueDays }));
}
export async function getTrainingCourse(actor: HrTrainingActor, id: string): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const course = await prisma.hrTrainingCourse.findUnique({ where: { id } });
  if (!course) throw trainingNotFound();
  const sessions = await prisma.hrTrainingSession.findMany({ where: { courseId: id }, orderBy: { startsAt: "desc" }, take: 100 });
  const [rows, seen, rules] = await Promise.all([courseRows([course]), sessionViews(sessions), ruleViews(id)]);
  return { ...rows[0]!, sessions: sessions.map((s) => seen.get(s.id)!), rules };
}

export async function createTrainingCourse(actor: HrTrainingActor, body: unknown): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const input = hrTrainingCourseSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    await tx.hrTrainingCourse.create({ data: { id, ...input, createdById: actor.id }, select: { id: true } });
    await writtenBy(tx, "COURSE", [id], [actor.id]);
    await auditTraining(tx, actor, "course_created", HR_TRAINING_COURSE, id);
  });
  return getTrainingCourse(actor, id);
}
export async function saveTrainingCourse(actor: HrTrainingActor, id: string, body: unknown): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const { version, course } = hrTrainingCourseSaveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockCourse(tx, id, version);
    const before = inputOf(row);
    const changed = (Object.keys(course) as (keyof HrTrainingCourseInput)[]).filter((k) => !isDeepStrictEqual(before[k], course[k]));
    if (changed.length === 0) return;
    await tx.hrTrainingCourse.update({ where: { id }, data: { ...course, version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await writtenBy(tx, "COURSE", [id], [actor.id]);
    await auditTraining(tx, actor, "course_updated", HR_TRAINING_COURSE, id, { changed });
  });
  return getTrainingCourse(actor, id);
}
/** An archived course is given to nobody new. Who has it keeps it. */
export async function archiveTrainingCourse(actor: HrTrainingActor, id: string, body: unknown): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const { version, archived } = hrTrainingArchiveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockCourse(tx, id, version);
    if ((row.archivedAt !== null) === archived) return;
    await tx.hrTrainingCourse.update({ where: { id }, data: { archivedAt: archived ? new Date() : null, version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await writtenBy(tx, "COURSE", [id], [actor.id]);
    await auditTraining(tx, actor, archived ? "course_archived" : "course_restored", HR_TRAINING_COURSE, id);
  });
  return getTrainingCourse(actor, id);
}

/* ---------- Sessions ---------- */

const when = (s: HrTrainingSession) => s.startsAt.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
async function tellSession(session: HrTrainingSession, userIds: readonly string[], change: "moved" | "cancelled"): Promise<void> {
  const [course, people] = await Promise.all([prisma.hrTrainingCourse.findUniqueOrThrow({ where: { id: session.courseId } }), prisma.user.findMany({ where: { id: { in: [...userIds] }, status: "ACTIVE" }, select: { id: true, name: true } })]);
  const words = { moved: ["Session changed", `A session of "${course.title}" that you joined has a new time or place. Open My training to see it.`], cancelled: ["Session cancelled", `The session of "${course.title}" on ${when(session)} is cancelled. Open My training to choose another one.`] } as const;
  for (const p of people) await sendTrainingNotice(p, `${words[change][0]}: ${course.title}`, words[change][1]);
}
const inSession = async (tx: Tx, sessionId: string) => (await tx.hrTrainingRecord.findMany({ where: { sessionId, status: { not: "CANCELLED" } }, select: { userId: true } })).map((r) => r.userId);

async function lockSession(tx: Tx, id: string): Promise<HrTrainingSession> {
  await tx.$queryRaw`SELECT id FROM \`HrTrainingSession\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrTrainingSession.findUnique({ where: { id } });
  if (!row) throw trainingNotFound();
  if (row.cancelledAt !== null) throw trainingState("This session is cancelled.");
  return row;
}
export async function addTrainingSession(actor: HrTrainingActor, courseId: string, body: unknown): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const { startsAt, endsAt, place, seats } = hrTrainingSessionSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    const course = await lockCourse(tx, courseId);
    if (course.archivedAt !== null) throw trainingState("This course is archived. Restore it first.");
    await tx.hrTrainingSession.create({ data: { id, courseId, startsAt: new Date(startsAt), endsAt: new Date(endsAt), place, seats, createdById: actor.id }, select: { id: true } });
    await auditTraining(tx, actor, "session_added", "HrTrainingSession", id);
  });
  return getTrainingCourse(actor, courseId);
}
export async function saveTrainingSession(actor: HrTrainingActor, id: string, body: unknown): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const input = hrTrainingSessionSchema.parse(body);
  const { after, moved, people } = await hrOrgTransaction(async (tx) => {
    const row = await lockSession(tx, id);
    const joined = await inSession(tx, id);
    if (input.seats !== null && input.seats < joined.length) throw trainingInvalid(`${joined.length} people have a seat already. Give at least that many.`);
    const next = await tx.hrTrainingSession.update({ where: { id }, data: { startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), place: input.place, seats: input.seats } });
    await auditTraining(tx, actor, "session_updated", "HrTrainingSession", id);
    return { after: next, moved: next.startsAt.getTime() !== row.startsAt.getTime() || next.place !== row.place, people: joined };
  });
  if (moved) runInBackground(tellSession(after, people, "moved"), "hr-training");
  return getTrainingCourse(actor, after.courseId);
}
export async function cancelTrainingSession(actor: HrTrainingActor, id: string): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const { row, people } = await hrOrgTransaction(async (tx) => {
    const session = await lockSession(tx, id);
    const joined = (await tx.hrTrainingRecord.findMany({ where: { sessionId: id, status: "ASSIGNED" }, select: { userId: true } })).map((r) => r.userId);
    await tx.hrTrainingSession.update({ where: { id }, data: { cancelledAt: new Date() }, select: { id: true } });
    // They can choose another one. A record that is done keeps the session it was done in.
    await tx.hrTrainingRecord.updateMany({ where: { sessionId: id, status: "ASSIGNED" }, data: { sessionId: null, version: { increment: 1 } } });
    await auditTraining(tx, actor, "session_cancelled", "HrTrainingSession", id);
    return { row: session, people: joined };
  });
  runInBackground(tellSession(row, people, "cancelled"), "hr-training");
  return getTrainingCourse(actor, row.courseId);
}

/* ---------- Giving a course ---------- */

async function givePeople(actor: HrTrainingActor, courseId: string, input: Extract<HrTrainingAssign, { kind: "PERSON" }>): Promise<HrTrainingAssigned> {
  const { people } = await loadHrAudience(prisma, { id: { in: input.ids } });
  if (people.length !== new Set(input.ids).size) throw trainingInvalid("Choose employees who work here now.");
  let added = 0;
  for (const p of people) if (await giveCourse(prisma, { courseId, userId: p.id, dueOn: input.dueOn, assignedById: actor.id })) added += 1;
  return { added, skipped: people.length - added };
}
async function giveGroup(actor: HrTrainingActor, courseId: string, input: Exclude<HrTrainingAssign, { kind: "PERSON" }>): Promise<HrTrainingAssigned> {
  const [targetId] = input.ids as [string];
  const where = { id: targetId, archivedAt: null };
  const known = input.kind === "DEPARTMENT" ? await prisma.hrDepartment.count({ where }) : await prisma.hrDesignation.count({ where });
  if (known === 0) throw trainingInvalid("Choose one from the list.");
  const rule = await hrOrgTransaction(async (tx) => {
    await lockCourse(tx, courseId);
    if ((await tx.hrTrainingRule.count({ where: { courseId, targetKind: input.kind, targetId, endedAt: null } })) > 0) throw trainingState("This course is given to them already.");
    return tx.hrTrainingRule.create({ data: { courseId, targetKind: input.kind, targetId, dueDays: input.dueDays, createdById: actor.id } });
  });
  return applyRule(rule, await loadHrAudience(prisma), trainingToday());
}
export async function assignTraining(actor: HrTrainingActor, courseId: string, body: unknown): Promise<HrTrainingAssigned> {
  assertTrainingWriter(actor);
  const input = hrTrainingAssignSchema.parse(body);
  const course = await prisma.hrTrainingCourse.findUnique({ where: { id: courseId } });
  if (!course) throw trainingNotFound();
  if (course.archivedAt !== null) throw trainingState("This course is archived. Restore it first.");
  const result = input.kind === "PERSON" ? await givePeople(actor, courseId, input) : await giveGroup(actor, courseId, input);
  await auditTraining(prisma, actor, "assigned", HR_TRAINING_COURSE, courseId, { kind: input.kind, added: result.added });
  runInBackground(tellNewTraining(), "hr-training");
  return result;
}
/** Newcomers don't get it any more. Who has it keeps it. */
export async function endTrainingRule(actor: HrTrainingActor, id: string): Promise<HrTrainingCourseView> {
  assertTrainingWriter(actor);
  const rule = await prisma.hrTrainingRule.findUnique({ where: { id } });
  if (!rule || rule.endedAt !== null) throw trainingNotFound();
  await hrOrgTransaction(async (tx) => {
    await tx.hrTrainingRule.update({ where: { id }, data: { endedAt: new Date() }, select: { id: true } });
    await auditTraining(tx, actor, "rule_ended", HR_TRAINING_COURSE, rule.courseId);
  });
  return getTrainingCourse(actor, rule.courseId);
}

/* ---------- Records ---------- */

export async function finishTraining(actor: HrTrainingActor, id: string, body: unknown): Promise<void> {
  assertTrainingWriter(actor);
  const { version, completedOn } = hrTrainingFinishSchema.parse(body);
  assertDoneDay(completedOn);
  await hrOrgTransaction(async (tx) => {
    const row = await lockRecord(tx, id, version);
    if (row.status !== "ASSIGNED") throw trainingState("This training is not open any more.");
    if (row.userId === actor.id) throw trainingState("Mark your own training on the My training page, or ask somebody else in HR.");
    const course = await tx.hrTrainingCourse.findUniqueOrThrow({ where: { id: row.courseId } });
    const expiresOn = trainingEnd(completedOn, course.validMonths);
    await closeRecordTx(tx, actor, row, completedOn, expiresOn);
    await certifyConfirmedTx(tx, row, course.title, completedOn, expiresOn);
  });
}
export async function chooseTrainingSession(actor: HrTrainingActor, id: string, body: unknown): Promise<void> {
  assertTrainingWriter(actor);
  const { version, sessionId } = hrTrainingSessionChoiceSchema.parse(body);
  await hrOrgTransaction(async (tx) => chooseSessionTx(tx, actor, await lockRecord(tx, id, version), sessionId));
}
export async function takeBackTraining(actor: HrTrainingActor, id: string, body: unknown): Promise<void> {
  assertTrainingWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockRecord(tx, id, version);
    if (!isOpenRecord(row)) throw trainingState("Only an open training can be taken back.");
    await shredCertificatesTx(tx, { recordId: id });
    await tx.hrTrainingRecord.update({ where: { id }, data: { status: "CANCELLED", openKey: null, sessionId: null, completedOn: null, expiresOn: null, returnNote: "", version: row.version + 1 }, select: { id: true } });
    await auditTraining(tx, actor, "taken_back", HR_TRAINING_RECORD, id, { subjectUserId: row.userId });
  });
}
