/** Managers: how far the people who report to them are, and a course they suggest. No score, no attempt and no answer is read here. */
import { randomUUID } from "node:crypto";
import { hrLearningAnswerSuggestionSchema, hrLearningSuggestSchema, type HrMyLearning, type HrTeamLearning } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { loadHrAudience, loadHrAudiencePerson, type HrAudiencePerson } from "../hr-audience.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { dayOf, giveCourse, isOpenRecord, OPEN_TRAINING, trainingToday } from "../hr-training/core.js";
import { LEARNING_LINK, sendTrainingNotice } from "../hr-training/sending.js";
import { recordState, trainingClock } from "../hr-training/views.js";
import { auditLearning, isOptional, learningInvalid, learningNotFound, learningState, recordFor, sharesOf, type HrLearningActor } from "./core.js";
import { getMyLearning } from "./learn.js";
import { countsAsDone } from "./path-steps.js";

const YEAR = 365 * 86_400_000;
/** Where people learn. The page comes with the screens. */
const personView = (p: HrAudiencePerson) => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl, active: true });

export async function getTeamLearning(actor: HrLearningActor): Promise<HrTeamLearning> {
  const [{ people }, settings, clock] = await Promise.all([loadHrAudience(prisma, { managerId: actor.id }), getHrModuleSettings("learning"), trainingClock()]);
  const [ids, byId] = [people.map((p) => p.id), new Map(people.map((p) => [p.id, p]))];
  const [all, suggestions] = await Promise.all([
    prisma.hrTrainingRecord.findMany({ where: { userId: { in: ids }, OR: [{ status: OPEN_TRAINING }, { status: "DONE", completedOn: { gte: new Date(Date.now() - YEAR) } }] }, orderBy: [{ dueOn: "asc" }, { id: "asc" }] }),
    prisma.hrLearningSuggestion.findMany({ where: { managerId: actor.id, userId: { in: ids } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 100 })
  ]);
  const content = new Set((await prisma.hrLearningCourse.findMany({ where: { id: { in: all.map((r) => r.courseId) }, status: "PUBLISHED" }, select: { id: true } })).map((c) => c.id));
  const rows = all.filter((r) => content.has(r.courseId));
  const [shares, courses] = await Promise.all([sharesOf(rows), prisma.hrTrainingCourse.findMany({ where: { id: { in: [...rows, ...suggestions].map((r) => r.courseId) } }, select: { id: true, title: true } })]);
  const titles = new Map(courses.map((c) => [c.id, c.title]));
  return {
    items: rows.map((r) => ({ person: personView(byId.get(r.userId)!), courseId: r.courseId, title: titles.get(r.courseId) ?? "A course", state: recordState(r, clock), optional: isOptional(r), dueOn: dayOf(r.dueOn), share: shares.get(r.id)! })),
    people: people.map(personView),
    suggestions: suggestions.map((s) => ({ id: s.id, person: personView(byId.get(s.userId)!), title: titles.get(s.courseId) ?? "A course", state: s.status as "OPEN" | "ACCEPTED" | "DECLINED" })),
    can: { suggest: settings.managerSuggestions && people.length > 0 }
  };
}

/** A course from the catalogue, to somebody who reports to them today. The person decides. */
export async function suggestLearning(actor: HrLearningActor, body: unknown): Promise<HrTeamLearning> {
  const { courseId, userId, note } = hrLearningSuggestSchema.parse(body);
  if (!(await getHrModuleSettings("learning")).managerSuggestions) throw learningState("Suggesting courses is switched off for this workspace.");
  const { person } = await loadHrAudiencePerson(prisma, userId);
  if (!person || person.managerId !== actor.id || userId === actor.id) throw learningInvalid("Choose somebody who reports to you.");
  const [course, content, record] = await Promise.all([prisma.hrTrainingCourse.findUnique({ where: { id: courseId } }), prisma.hrLearningCourse.findUnique({ where: { id: courseId } }), recordFor(prisma, userId, courseId)]);
  if (!course || course.archivedAt !== null || content?.status !== "PUBLISHED" || !content.catalogue) throw learningInvalid("Choose a course from the catalogue.");
  if (record && (isOpenRecord(record) || countsAsDone(record, trainingToday()))) throw learningState(`${person.name} has this course already.`);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    // The unique key decides, so two clicks at once ask once.
    const { count } = await tx.hrLearningSuggestion.createMany({ data: [{ id, courseId, userId, managerId: actor.id, openKey: `${courseId}:${userId}`, note }], skipDuplicates: true });
    if (count === 0) throw learningState(`This course is suggested to ${person.name} already.`);
    await auditLearning(tx, actor, "suggested", "HrLearningSuggestion", id, { subjectUserId: userId, courseId });
  });
  await sendTrainingNotice(person, `A course for you: ${course.title}`, `Your manager suggests the course "${course.title}". Open Learn to start it or to say no.`, LEARNING_LINK);
  return getTeamLearning(actor);
}

export async function answerLearningSuggestion(actor: HrLearningActor, id: string, body: unknown): Promise<HrMyLearning> {
  const { accept } = hrLearningAnswerSuggestionSchema.parse(body);
  const { person } = await loadHrAudiencePerson(prisma, actor.id);
  if (!person) throw learningNotFound();
  await hrOrgTransaction(async (tx) => {
    const row = await tx.hrLearningSuggestion.findFirst({ where: { id, userId: actor.id } });
    if (!row) throw learningNotFound();
    const { count } = await tx.hrLearningSuggestion.updateMany({ where: { id, status: "OPEN" }, data: { status: accept ? "ACCEPTED" : "DECLINED", openKey: null, answeredAt: new Date() } });
    if (count === 0) throw learningState("You have answered this already.");
    if (!accept) return;
    const [course, content] = [await tx.hrTrainingCourse.findUnique({ where: { id: row.courseId } }), await tx.hrLearningCourse.findUnique({ where: { id: row.courseId } })];
    if (course?.archivedAt !== null || content?.status !== "PUBLISHED") throw learningState("This course is not offered any more.");
    const record = await giveCourse(tx, { courseId: row.courseId, userId: actor.id, dueOn: null });
    if (record !== null) await tx.hrTrainingRecord.updateMany({ where: { id: record }, data: { toldAt: new Date() } });
  });
  return getMyLearning(actor);
}
