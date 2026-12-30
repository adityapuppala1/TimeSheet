/** Paths as HR keeps them: courses in order, who gets them, and how far people are. */
import { randomUUID } from "node:crypto";
import type { HrLearningPath } from "@prisma/client";
import { hrLearningArchiveSchema, hrLearningPathAssignSchema, hrLearningPathSaveSchema, hrLearningPathSchema, type HrLearningPathInput, type HrLearningPathRow, type HrLearningPathView, type HrLearningRuleKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { loadHrAudience } from "../hr-audience.js";
import { hrOrgPersonOf, hrOrgTransaction, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { trainingToday } from "../hr-training/core.js";
import { assertLearningWriter, auditLearning, dayOfMoment, learningChanged, learningInvalid, learningNotFound, learningState, type HrLearningActor, type Tx } from "./core.js";
import { advancePaths, applyPathRule, countsAsDone, enrol, stepsOf } from "./path-steps.js";

const PATH = "HrLearningPath";

async function rowsOf(paths: readonly HrLearningPath[]): Promise<HrLearningPathRow[]> {
  const ids = paths.map((p) => p.id);
  const [steps, counts] = await Promise.all([stepsOf(ids), prisma.hrLearningPathEnrolment.groupBy({ by: ["pathId", "status"], where: { pathId: { in: ids } }, _count: { _all: true } })]);
  const courseIds = [...new Set([...steps.values()].flat().map((s) => s.courseId))];
  const [courses, contents] = await Promise.all([prisma.hrTrainingCourse.findMany({ where: { id: { in: courseIds } }, select: { id: true, title: true } }), prisma.hrLearningCourse.findMany({ where: { id: { in: courseIds }, status: "PUBLISHED" }, select: { id: true } })]);
  const [titles, published] = [new Map(courses.map((c) => [c.id, c.title])), new Set(contents.map((c) => c.id))];
  const count = (pathId: string, status: string) => counts.find((c) => c.pathId === pathId && c.status === status)?._count._all ?? 0;
  return paths.map((p) => ({
    id: p.id,
    version: p.version,
    title: p.title,
    summary: p.summary,
    archived: p.archivedAt !== null,
    courses: steps.get(p.id)!.map((s) => ({ ...s, title: titles.get(s.courseId) ?? "A deleted course", published: published.has(s.courseId) })),
    counts: { active: count(p.id, "ACTIVE"), done: count(p.id, "DONE") }
  }));
}
export async function listLearningPaths(actor: HrLearningActor): Promise<{ items: HrLearningPathRow[] }> {
  assertLearningWriter(actor);
  return { items: await rowsOf(await prisma.hrLearningPath.findMany({ orderBy: [{ title: "asc" }, { id: "asc" }] })) };
}

async function ruleViews(pathId: string): Promise<HrLearningPathView["rules"]> {
  const rules = await prisma.hrLearningPathRule.findMany({ where: { pathId, endedAt: null }, orderBy: { createdAt: "asc" } });
  const where = { id: { in: rules.flatMap((r) => r.targetId ?? []) } };
  const select = { id: true, name: true } as const;
  const names = new Map([...(await prisma.hrDepartment.findMany({ where, select })), ...(await prisma.hrDesignation.findMany({ where, select }))].map((n) => [n.id, n.name]));
  return rules.map((r) => ({ id: r.id, kind: r.targetKind as HrLearningRuleKind, name: r.targetId === null ? null : (names.get(r.targetId) ?? "A deleted one"), since: dayOfMoment(r.createdAt)! }));
}
export async function getLearningPath(actor: HrLearningActor, id: string): Promise<HrLearningPathView> {
  assertLearningWriter(actor);
  const path = await prisma.hrLearningPath.findUnique({ where: { id } });
  if (!path) throw learningNotFound();
  const [[row], rules, enrolments] = await Promise.all([rowsOf([path]), ruleViews(id), prisma.hrLearningPathEnrolment.findMany({ where: { pathId: id, status: { not: "CANCELLED" } }, orderBy: { createdAt: "asc" } })]);
  const userIds = enrolments.map((e) => e.userId);
  const courseIds = row!.courses.map((c) => c.courseId);
  const [people, records] = await Promise.all([loadHrOrgPeople(prisma, userIds), prisma.hrTrainingRecord.findMany({ where: { userId: { in: userIds }, courseId: { in: courseIds }, status: "DONE" }, select: { userId: true, courseId: true, status: true, expiresOn: true } })]);
  const today = trainingToday();
  const counts = new Set(records.filter((r) => countsAsDone(r, today)).map((r) => `${r.userId}:${r.courseId}`));
  return {
    ...row!,
    rules,
    people: enrolments.map((e) => ({
      enrolmentId: e.id,
      person: hrOrgPersonOf(people, e.userId)!,
      done: e.status === "DONE" ? courseIds.length : courseIds.filter((c) => counts.has(`${e.userId}:${c}`)).length,
      of: courseIds.length,
      finishedOn: dayOfMoment(e.completedAt)
    }))
  };
}

async function writeCoursesTx(tx: Tx, pathId: string, courses: HrLearningPathInput["courses"]): Promise<void> {
  const known = await tx.hrTrainingCourse.count({ where: { id: { in: courses.map((c) => c.courseId) }, archivedAt: null } });
  if (known !== courses.length) throw learningInvalid("Choose courses that are not archived.");
  await tx.hrLearningPathCourse.deleteMany({ where: { pathId } });
  await tx.hrLearningPathCourse.createMany({ data: courses.map((c, position) => ({ pathId, position, ...c })) });
}
export async function createLearningPath(actor: HrLearningActor, body: unknown): Promise<HrLearningPathView> {
  assertLearningWriter(actor);
  const { courses, ...input } = hrLearningPathSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    await tx.hrLearningPath.create({ data: { id, ...input, createdById: actor.id }, select: { id: true } });
    await writeCoursesTx(tx, id, courses);
    await auditLearning(tx, actor, "path_created", PATH, id);
  });
  return getLearningPath(actor, id);
}
async function lockPath(tx: Tx, id: string, seen: number): Promise<HrLearningPath> {
  await tx.$queryRaw`SELECT id FROM \`HrLearningPath\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrLearningPath.findUnique({ where: { id } });
  if (!row) throw learningNotFound();
  if (row.version !== seen) throw learningChanged();
  return row;
}
/** Who is on it goes on with the new list. */
export async function saveLearningPath(actor: HrLearningActor, id: string, body: unknown): Promise<HrLearningPathView> {
  assertLearningWriter(actor);
  const { version, path } = hrLearningPathSaveSchema.parse(body);
  const { courses, ...input } = path;
  await hrOrgTransaction(async (tx) => {
    const row = await lockPath(tx, id, version);
    await writeCoursesTx(tx, id, courses);
    await tx.hrLearningPath.update({ where: { id }, data: { ...input, version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await auditLearning(tx, actor, "path_updated", PATH, id);
  });
  runInBackground(advancePaths({ pathId: id }), "hr-learning");
  return getLearningPath(actor, id);
}
/** Nobody gets an archived path, and nobody is moved on in it. The courses people have stay. */
export async function archiveLearningPath(actor: HrLearningActor, id: string, body: unknown): Promise<HrLearningPathView> {
  assertLearningWriter(actor);
  const { version, archived } = hrLearningArchiveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockPath(tx, id, version);
    if ((row.archivedAt !== null) === archived) return;
    await tx.hrLearningPath.update({ where: { id }, data: { archivedAt: archived ? new Date() : null, version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await auditLearning(tx, actor, archived ? "path_archived" : "path_restored", PATH, id);
  });
  return getLearningPath(actor, id);
}

/* ---------- Who gets it ---------- */

async function givePeopleTx(tx: Tx, actor: HrLearningActor, pathId: string, ids: readonly string[]): Promise<number> {
  const { people } = await loadHrAudience(tx, { id: { in: [...ids] } });
  if (people.length !== new Set(ids).size) throw learningInvalid("Choose employees who work here now.");
  // By hand it can be given again to somebody it was taken from.
  const back = await tx.hrLearningPathEnrolment.updateMany({ where: { pathId, userId: { in: people.map((p) => p.id) }, status: "CANCELLED" }, data: { status: "ACTIVE", assignedById: actor.id, ruleId: null, createdAt: new Date() } });
  return back.count + (await enrol(tx, pathId, people.map((p) => p.id), actor.id));
}
/** Who is on the path is stored before the answer, in one step. Their first course and its message follow in the background, or in the hourly round. */
export async function assignLearningPath(actor: HrLearningActor, id: string, body: unknown): Promise<HrLearningPathView> {
  assertLearningWriter(actor);
  const input = hrLearningPathAssignSchema.parse(body);
  const path = await prisma.hrLearningPath.findUnique({ where: { id } });
  if (!path) throw learningNotFound();
  if (path.archivedAt !== null) throw learningState("This path is archived. Restore it first.");
  const lockLive = async (tx: Tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrLearningPath\` WHERE id = ${id} FOR UPDATE`;
    if ((await tx.hrLearningPath.count({ where: { id, archivedAt: null } })) === 0) throw learningChanged();
  };
  const assigned = async (tx: Tx, added: number) => auditLearning(tx, actor, "path_assigned", PATH, id, { kind: input.kind, added });
  if (input.kind === "PERSON") {
    await hrOrgTransaction(async (tx) => {
      await lockLive(tx);
      await assigned(tx, await givePeopleTx(tx, actor, id, input.ids));
    });
  } else {
    const targetId = input.kind === "NEW_JOINER" ? null : input.targetId;
    if (targetId !== null) {
      const where = { id: targetId, archivedAt: null };
      if ((input.kind === "DEPARTMENT" ? await prisma.hrDepartment.count({ where }) : await prisma.hrDesignation.count({ where })) === 0) throw learningInvalid("Choose one from the list.");
    }
    const directory = await loadHrAudience(prisma);
    await hrOrgTransaction(async (tx) => {
      await lockLive(tx);
      if ((await tx.hrLearningPathRule.count({ where: { pathId: id, targetKind: input.kind, targetId, endedAt: null } })) > 0) throw learningState("This path is given to them already.");
      const rule = await tx.hrLearningPathRule.create({ data: { pathId: id, targetKind: input.kind, targetId, createdById: actor.id } });
      await assigned(tx, await applyPathRule(rule, directory, tx));
    });
  }
  runInBackground(advancePaths({ pathId: id }), "hr-learning");
  return getLearningPath(actor, id);
}
/** Nobody new gets it by this rule. Who is on the path stays on it. */
export async function endLearningPathRule(actor: HrLearningActor, ruleId: string): Promise<HrLearningPathView> {
  assertLearningWriter(actor);
  const rule = await prisma.hrLearningPathRule.findUnique({ where: { id: ruleId } });
  if (!rule || rule.endedAt !== null) throw learningNotFound();
  await hrOrgTransaction(async (tx) => {
    await tx.hrLearningPathRule.update({ where: { id: ruleId }, data: { endedAt: new Date() }, select: { id: true } });
    await auditLearning(tx, actor, "path_rule_ended", PATH, rule.pathId);
  });
  return getLearningPath(actor, rule.pathId);
}
/** They get no further course of it. The ones they have stay in the register, where HR can take them back. */
export async function leaveLearningPath(actor: HrLearningActor, enrolmentId: string): Promise<HrLearningPathView> {
  assertLearningWriter(actor);
  const row = await prisma.hrLearningPathEnrolment.findUnique({ where: { id: enrolmentId } });
  if (!row) throw learningNotFound();
  await hrOrgTransaction(async (tx) => {
    const { count } = await tx.hrLearningPathEnrolment.updateMany({ where: { id: enrolmentId, status: "ACTIVE" }, data: { status: "CANCELLED" } });
    if (count === 0) throw learningState("This person is not on the path any more.");
    await auditLearning(tx, actor, "path_taken_back", PATH, row.pathId, { subjectUserId: row.userId });
  });
  return getLearningPath(actor, row.pathId);
}
