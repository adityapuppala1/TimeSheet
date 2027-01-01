/** What a person sees and does: their courses, the catalogue, a course, a lesson, and going on where they stopped. */
import type { HrLearningCourse, HrLearningLesson, HrTrainingCourse, HrTrainingRecord } from "@prisma/client";
import {
  HR_LEARNING_PAGE_SIZE,
  hrLearningCatalogueQuerySchema,
  hrLearningPositionSchema,
  permissions,
  type HrLearningCard,
  type HrLearningCatalogue,
  type HrLearningCoursePage,
  type HrLearningLessonPage,
  type HrLearningLessonState,
  type HrMyLearning,
  type HrMyLearningPath,
  type HrMyLearningSuggestion
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { loadHrAudiencePerson } from "../hr-audience.js";
import { isHrWriter } from "../hr-announcements/core.js";
import { ownersWithTag, richTexts } from "../hr-media/text.js";
import { hrOrgPersonOf, hrOrgTransaction, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { dayOf, giveCourse, isOpenRecord, trainingToday } from "../hr-training/core.js";
import { recordState, trainingClock } from "../hr-training/views.js";
import { getHrmsStatusCached } from "../hrms-settings.service.js";
import { isMaintenanceActive } from "../maintenance.service.js";
import { accessOf } from "../module-access.service.js";
import { getOrgStatus } from "../org-status.service.js";
import { certificateRow } from "./certificates.js";
import { wroteIt } from "./authors.js";
import { afterCourseDone, completeCourseTx } from "./completion.js";
import { assertLearner, currentRecord, isLearner, isOptional, kindOf, learningNotFound, learningState, lessonStates, loadOutline, lockOpenLesson, progressOf, publishedLesson, recordFor, shareOf, sharesOf, type HrLearningActor } from "./core.js";
import { countsAsDone, stepsOf } from "./path-steps.js";
import { quizStateOf } from "./quiz.js";
import { signLearningTicket, type LearningTicket } from "./tickets.js";

/* ---------- Cards ---------- */

export async function cardsOf(courseIds: readonly string[]): Promise<Map<string, HrLearningCard>> {
  const ids = [...new Set(courseIds)];
  const [courses, contents, lessons] = await Promise.all([
    prisma.hrTrainingCourse.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, summary: true } }),
    prisma.hrLearningCourse.findMany({ where: { id: { in: ids }, status: "PUBLISHED" }, select: { id: true, category: true } }),
    prisma.hrLearningLesson.findMany({ where: { courseId: { in: ids }, retiredAt: null }, select: { courseId: true, minutes: true } })
  ]);
  return new Map(
    contents.flatMap(({ id, category }) => {
      const course = courses.find((c) => c.id === id);
      if (!course) return [];
      const own = lessons.filter((l) => l.courseId === id);
      return [[id, { courseId: id, title: course.title, summary: course.summary, category, lessons: own.length, minutes: own.reduce((sum, l) => sum + (l.minutes ?? 0), 0) }] as const];
    })
  );
}

/* ---------- Lists ---------- */

async function pathsOf(userId: string, records: readonly HrTrainingRecord[]): Promise<HrMyLearningPath[]> {
  const enrolments = await prisma.hrLearningPathEnrolment.findMany({ where: { userId, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" } });
  const paths = await prisma.hrLearningPath.findMany({ where: { id: { in: enrolments.map((e) => e.pathId) }, archivedAt: null } });
  const steps = await stepsOf(paths.map((p) => p.id));
  const titles = new Map((await prisma.hrTrainingCourse.findMany({ where: { id: { in: [...steps.values()].flat().map((s) => s.courseId) } }, select: { id: true, title: true } })).map((c) => [c.id, c.title]));
  const today = trainingToday();
  return enrolments.flatMap((e) => {
    const path = paths.find((p) => p.id === e.pathId);
    if (!path) return [];
    const done = e.status === "DONE";
    const state = (courseId: string) => {
      const own = records.filter((r) => r.courseId === courseId);
      if (done || own.some((r) => countsAsDone(r, today))) return "DONE" as const;
      return own.some(isOpenRecord) ? ("NOW" as const) : ("LATER" as const);
    };
    return [{ id: path.id, title: path.title, summary: path.summary, done, courses: steps.get(path.id)!.map(({ courseId }) => ({ courseId, title: titles.get(courseId) ?? "A course", state: state(courseId) })) }];
  });
}
async function suggestionsFor(userId: string): Promise<HrMyLearningSuggestion[]> {
  const rows = await prisma.hrLearningSuggestion.findMany({ where: { userId, status: "OPEN" }, orderBy: { createdAt: "desc" } });
  const [cards, people] = await Promise.all([cardsOf(rows.map((r) => r.courseId)), loadHrOrgPeople(prisma, rows.map((r) => r.managerId))]);
  return rows.flatMap((r) => {
    const course = cards.get(r.courseId);
    return course ? [{ id: r.id, course, from: hrOrgPersonOf(people, r.managerId)!, note: r.note }] : [];
  });
}

export async function getMyLearning(actor: HrLearningActor): Promise<HrMyLearning> {
  const userId = actor.id;
  const { person } = await loadHrAudiencePerson(prisma, userId);
  if (!person) return { courses: [], paths: [], suggestions: [], certificates: [] };
  const all = await prisma.hrTrainingRecord.findMany({ where: { userId, status: { not: "CANCELLED" } } });
  const cards = await cardsOf(all.map((r) => r.courseId));
  const current = [...cards.keys()].flatMap((courseId) => currentRecord(all.filter((r) => r.courseId === courseId)) ?? []);
  const [shares, clock, paths, suggestions, certificates] = await Promise.all([sharesOf(current), trainingClock(), pathsOf(userId, all), suggestionsFor(userId), prisma.hrLearningCertificate.findMany({ where: { userId }, orderBy: [{ issuedOn: "desc" }, { id: "asc" }] })]);
  const courses = current.map((r) => ({ ...cards.get(r.courseId)!, state: recordState(r, clock), optional: isOptional(r), dueOn: dayOf(r.dueOn), completedOn: dayOf(r.completedOn), expiresOn: dayOf(r.expiresOn), share: shares.get(r.id)! }));
  const open = (c: (typeof courses)[number]) => (c.completedOn === null ? 0 : 1);
  courses.sort((a, b) => open(a) - open(b) || (a.dueOn ?? "9").localeCompare(b.dueOn ?? "9") || a.title.localeCompare(b.title));
  return { courses, paths, suggestions, certificates: certificates.map(certificateRow) };
}

async function coursesWithTag(tag: string): Promise<Set<string>> {
  const lessons = await prisma.hrLearningLesson.findMany({ where: { id: { in: await ownersWithTag("LESSON", tag) }, retiredAt: null }, select: { courseId: true } });
  return new Set(lessons.map((l) => l.courseId));
}
export async function getLearningCatalogue(actor: HrLearningActor, query: unknown): Promise<HrLearningCatalogue> {
  const { q, category, tag, page: asked } = hrLearningCatalogueQuerySchema.parse(query);
  const page = Number(asked ?? 1);
  if (!(await isLearner(actor.id))) return { items: [], categories: [], total: 0, page, pageSize: HR_LEARNING_PAGE_SIZE };
  const open = await prisma.hrLearningCourse.findMany({ where: { status: "PUBLISHED", catalogue: true }, select: { id: true } });
  const live = await prisma.hrTrainingCourse.findMany({ where: { id: { in: open.map((c) => c.id) }, archivedAt: null }, select: { id: true } });
  const all = [...(await cardsOf(live.map((c) => c.id))).values()].sort((a, b) => a.title.localeCompare(b.title) || a.courseId.localeCompare(b.courseId));
  const tagged = tag ? await coursesWithTag(tag) : null;
  const words = (q ?? "").toLocaleLowerCase("en").split(/\s+/).filter(Boolean);
  const found = all.filter((c) => (tagged === null || tagged.has(c.courseId)) && (category === undefined || category === "" || c.category === category) && words.every((w) => `${c.title}\n${c.summary}\n${c.category}`.toLocaleLowerCase("en").includes(w)));
  const shown = found.slice((page - 1) * HR_LEARNING_PAGE_SIZE, page * HR_LEARNING_PAGE_SIZE);
  const mine = await prisma.hrTrainingRecord.findMany({ where: { userId: actor.id, courseId: { in: shown.map((c) => c.courseId) }, status: { not: "CANCELLED" } } });
  const stateOf = (courseId: string) => {
    const record = currentRecord(mine.filter((r) => r.courseId === courseId));
    if (record === null) return "NONE";
    return isOpenRecord(record) ? "OPEN" : "DONE";
  };
  return { items: shown.map((c) => ({ ...c, mine: stateOf(c.courseId) })), categories: [...new Set(all.map((c) => c.category).filter((c) => c !== ""))].sort((a, b) => a.localeCompare(b)), total: found.length, page, pageSize: HR_LEARNING_PAGE_SIZE };
}

/* ---------- One course ---------- */

interface Seen {
  course: HrTrainingCourse;
  content: HrLearningCourse;
  record: HrTrainingRecord | null;
}
/** They have the course, or it is in the catalogue. Everything else is not there for them. */
async function seenCourse(userId: string, courseId: string): Promise<Seen> {
  await assertLearner(userId);
  const [course, content, record] = await Promise.all([prisma.hrTrainingCourse.findUnique({ where: { id: courseId } }), prisma.hrLearningCourse.findUnique({ where: { id: courseId } }), recordFor(prisma, userId, courseId)]);
  if (!course || content?.status !== "PUBLISHED" || (!record && !(content.catalogue && course.archivedAt === null))) throw learningNotFound();
  return { course, content, record };
}
export async function getLearningCoursePage(actor: HrLearningActor, courseId: string): Promise<HrLearningCoursePage> {
  const { course, content, record } = await seenCourse(actor.id, courseId);
  const [outline, progress, clock] = [await loadOutline(prisma, courseId), record ? await progressOf(prisma, record.id) : new Map(), await trainingClock()];
  const states = lessonStates(outline.lessons, progress, content.ordered);
  // Finished: everything stays open to read again, also what was added since.
  const stateOf = (l: HrLearningLesson): HrLearningLessonState => {
    if (!record) return l.preview ? "OPEN" : "LOCKED";
    const state = states.get(l.id)!;
    return record.status === "DONE" && state === "LOCKED" ? "OPEN" : state;
  };
  const share = record?.status === "DONE" ? { done: outline.lessons.filter((l) => l.required).length, of: outline.lessons.filter((l) => l.required).length } : shareOf(outline.lessons, progress);
  const certificate = record?.status === "DONE" ? await prisma.hrLearningCertificate.findUnique({ where: { recordId: record.id }, select: { id: true } }) : null;
  const last = [...progress.values()].filter((p) => p.doneAt === null && states.get(p.lessonId) === "STARTED").sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  const ready = outline.lessons.find((l) => ["OPEN", "STARTED"].includes(states.get(l.id)!) && l.required) ?? outline.lessons.find((l) => ["OPEN", "STARTED"].includes(states.get(l.id)!));
  const open = record !== null && isOpenRecord(record);
  return {
    id: course.id,
    title: course.title,
    summary: course.summary,
    category: content.category,
    record: record && { id: record.id, state: recordState(record, clock), optional: isOptional(record), dueOn: dayOf(record.dueOn), completedOn: dayOf(record.completedOn), expiresOn: dayOf(record.expiresOn) },
    sections: outline.sections.filter((s) => s.lessons.length > 0).map((s) => ({ id: s.id, title: s.title, lessons: s.lessons.map((l) => ({ id: l.id, kind: kindOf(l), title: l.title, minutes: l.minutes, required: l.required, preview: l.preview, state: stateOf(l) })) })),
    share,
    next: open ? (last?.lessonId ?? ready?.id ?? null) : null,
    waitsForHr: open && share.of > 0 && share.done === share.of && (course.needsCertificate || (await wroteIt(prisma, course, content, actor.id))),
    certificateId: certificate?.id ?? null,
    can: { start: !open && content.catalogue && course.archivedAt === null && !(record !== null && countsAsDone(record, trainingToday())) }
  };
}
/** From the catalogue: theirs, without a date. */
export async function startLearningCourse(actor: HrLearningActor, courseId: string): Promise<HrLearningCoursePage> {
  const page = await getLearningCoursePage(actor, courseId);
  if (page.can.start) {
    const id = await giveCourse(prisma, { courseId, userId: actor.id, dueOn: null });
    // They did it themselves: no message about a new course.
    if (id !== null) await prisma.hrTrainingRecord.updateMany({ where: { id }, data: { toldAt: new Date() } });
    return getLearningCoursePage(actor, courseId);
  }
  if (page.record?.completedOn) throw learningState("You have done this course, and it is still valid.");
  return page;
}

/* ---------- One lesson ---------- */

type Side = LearningTicket["side"];
const ticketFor = (kind: LearningTicket["k"], actorId: string, side: Side, recordId: string | null, lesson: Pick<HrLearningLesson, "id" | "fileId">, app: string | null) => {
  const { orgId, orgSlug } = requireTenantContext();
  return signLearningTicket({ k: kind, org: orgId, slug: orgSlug, user: actorId, lesson: lesson.id, file: lesson.fileId!, side, record: recordId, app });
};
async function lessonPage(actorId: string, lesson: HrLearningLesson, side: Side, state: HrLearningLessonState, record: HrTrainingRecord | null, positionSeconds = 0): Promise<HrLearningLessonPage> {
  const shows = lesson.fileId !== null && (lesson.kind === "VIDEO" || lesson.kind === "DOCUMENT");
  const file = shows ? await prisma.hrLearningFile.findUniqueOrThrow({ where: { id: lesson.fileId! } }) : null;
  const rich = await richTexts("LESSON", [{ id: lesson.id, text: lesson.body ?? "" }], side === "HR" ? "HR" : "MINE");
  return {
    id: lesson.id,
    courseId: lesson.courseId,
    kind: kindOf(lesson),
    title: lesson.title,
    state,
    body: lesson.body,
    ...rich.get(lesson.id)!,
    link: lesson.link,
    file: file && { url: `/api/learning-media/${ticketFor("FILE", actorId, side, record?.id ?? null, lesson, null)}`, name: file.name, mime: file.mime, sizeBytes: file.sizeBytes },
    positionSeconds,
    quiz: lesson.kind === "QUIZ" ? await quizStateOf(record?.id ?? null, lesson.id) : null
  };
}
/** Opens it and remembers that: a lesson that was never opened can't be marked done. */
export async function openLearningLesson(actor: HrLearningActor, lessonId: string): Promise<HrLearningLessonPage> {
  await assertLearner(actor.id);
  const { lesson, course } = await publishedLesson(prisma, lessonId);
  const record = await recordFor(prisma, actor.id, course.id);
  if (!record) throw learningNotFound();
  // Finished: to read again. Nothing is written any more.
  if (!isOpenRecord(record)) return lessonPage(actor.id, lesson, "MINE", (await progressOf(prisma, record.id)).get(lessonId)?.doneAt ? "DONE" : "OPEN", record);
  const progress = await hrOrgTransaction(async (tx) => {
    const open = await lockOpenLesson(tx, actor.id, lessonId);
    // Written again each time, so "continue" finds the last one.
    return tx.hrLearningProgress.upsert({ where: { recordId_lessonId: { recordId: open.record.id, lessonId } }, create: { recordId: open.record.id, lessonId, userId: actor.id }, update: { updatedAt: new Date() } });
  });
  return lessonPage(actor.id, lesson, "MINE", progress.doneAt ? "DONE" : "STARTED", record, progress.positionSeconds);
}
/** From the catalogue, without the course; and for HR, any lesson of any course. */
export async function previewLearningLesson(actor: HrLearningActor, lessonId: string, side: "PREVIEW" | "HR"): Promise<HrLearningLessonPage> {
  const lesson = await prisma.hrLearningLesson.findUnique({ where: { id: lessonId } });
  if (!lesson || lesson.retiredAt !== null || !(side === "HR" ? isHrWriter(actor) : (await isLearner(actor.id)) && (await inCatalogue(lesson)))) throw learningNotFound();
  return lessonPage(actor.id, lesson, side, "OPEN", null);
}
async function inCatalogue(lesson: Pick<HrLearningLesson, "courseId" | "preview">): Promise<boolean> {
  if (!lesson.preview) return false;
  const [content, course] = await Promise.all([prisma.hrLearningCourse.findUnique({ where: { id: lesson.courseId } }), prisma.hrTrainingCourse.findUnique({ where: { id: lesson.courseId }, select: { archivedAt: true } })]);
  return content?.status === "PUBLISHED" && content.catalogue && course?.archivedAt === null;
}

/** They have opened it, or have done the course, or it can be looked at from the catalogue. */
async function readsLesson(userId: string, lessonId: string): Promise<boolean> {
  const lesson = await prisma.hrLearningLesson.findUnique({ where: { id: lessonId } });
  if (!lesson || lesson.retiredAt !== null) return false;
  if (await inCatalogue(lesson)) return true;
  const [content, record] = await Promise.all([prisma.hrLearningCourse.findUnique({ where: { id: lesson.courseId }, select: { status: true } }), recordFor(prisma, userId, lesson.courseId)]);
  if (content?.status !== "PUBLISHED" || record === null) return false;
  return !isOpenRecord(record) || (await prisma.hrLearningProgress.count({ where: { recordId: record.id, lessonId } })) > 0;
}
/** Who may open the pictures and videos beside one of these lessons now. */
export async function maySeeLesson(userId: string, lessonIds: readonly string[]): Promise<boolean> {
  if (!(await isLearner(userId))) return false;
  for (const id of lessonIds) if (await readsLesson(userId, id)) return true;
  return false;
}

export async function finishLearningLesson(actor: HrLearningActor, lessonId: string): Promise<HrLearningCoursePage> {
  const { done, courseId } = await hrOrgTransaction(async (tx) => {
    const { record, lesson, course, progress } = await lockOpenLesson(tx, actor.id, lessonId);
    if (lesson.kind === "QUIZ") throw learningState("A quiz is done when it is passed.");
    if (lesson.kind === "SCORM") throw learningState("This lesson is done when it says so itself.");
    const own = progress.get(lessonId);
    if (!own) throw learningState("Open the lesson first.");
    if (own.doneAt === null) await tx.hrLearningProgress.update({ where: { recordId_lessonId: { recordId: record.id, lessonId } }, data: { doneAt: new Date() }, select: { recordId: true } });
    return { done: await completeCourseTx(tx, actor, record, course), courseId: course.id };
  });
  afterCourseDone(done, actor.id);
  return getLearningCoursePage(actor, courseId);
}
/** For a course that changed until nothing was left to do: a lesson was taken out, or is not required any more. */
export async function checkLearningCourse(actor: HrLearningActor, courseId: string): Promise<HrLearningCoursePage> {
  const { record } = await seenCourse(actor.id, courseId);
  if (record && isOpenRecord(record)) {
    const done = await hrOrgTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrTrainingRecord\` WHERE id = ${record.id} FOR UPDATE`;
      const [row, content] = [await tx.hrTrainingRecord.findUnique({ where: { id: record.id } }), await tx.hrLearningCourse.findUniqueOrThrow({ where: { id: courseId } })];
      return row !== null && isOpenRecord(row) && completeCourseTx(tx, actor, row, content);
    });
    afterCourseDone(done, actor.id);
  }
  return getLearningCoursePage(actor, courseId);
}
/** Every few seconds while a video plays: one small write, only on a lesson that is open. */
export async function saveLearningPosition(actor: HrLearningActor, lessonId: string, body: unknown): Promise<void> {
  const { seconds } = hrLearningPositionSchema.parse(body);
  await assertLearner(actor.id);
  const { course, lesson } = await publishedLesson(prisma, lessonId);
  const record = await recordFor(prisma, actor.id, course.id);
  if (!record || !isOpenRecord(record) || lesson.kind !== "VIDEO") return;
  await prisma.hrLearningProgress.updateMany({ where: { recordId: record.id, lessonId, userId: actor.id }, data: { positionSeconds: seconds, updatedAt: new Date() } });
}

/* ---------- A signed address ---------- */

/**
 * Whether this person could open the lesson in the app right now, by the rules of middleware/auth.ts: the account, maintenance, a plan that
 * has lapsed, and what their active role may do today. Learners are employees; HR needs the right to write courses.
 */
async function mayUse(userId: string, side: Side): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { status: true, deletedAt: true, role: { select: { name: true, permissions: { select: { permission: { select: { key: true } } } } } } } });
  if (user?.status !== "ACTIVE" || user.deletedAt !== null) return false;
  if ((await getOrgStatus(requireTenantContext().orgId)) !== "ACTIVE" || (user.role.name !== "SUPER_ADMIN" && (await isMaintenanceActive()))) return false;
  const access = await accessOf(user.role.name, user.role.permissions.map((p) => p.permission.key));
  if (access.deniedModules.includes(side === "HR" ? "learning.manage" : "learning.mine")) return false;
  return side === "HR" ? [permissions.HR_VIEW, permissions.HR_MANAGE].every((key) => access.permissions.includes(key)) : isLearner(userId);
}
/** Whether whoever holds this ticket may still see the file: asked again for every request. The tenant is the ticket's. */
export async function ticketFile(ticket: LearningTicket): Promise<{ id: string; name: string; mime: string; sizeBytes: number; kind: string } | null> {
  if (requireTenantContext().orgId !== ticket.org || !(await getHrmsStatusCached()).enabled.learning) return null;
  const [allowed, lesson] = await Promise.all([mayUse(ticket.user, ticket.side), prisma.hrLearningLesson.findUnique({ where: { id: ticket.lesson } })]);
  if (!allowed || !lesson || lesson.retiredAt !== null || lesson.fileId !== ticket.file) return null;
  if (ticket.side === "PREVIEW" && !(await inCatalogue(lesson))) return null;
  if (ticket.side === "MINE") {
    const [record, content] = await Promise.all([prisma.hrTrainingRecord.findUnique({ where: { id: ticket.record ?? "" }, select: { userId: true, status: true, courseId: true } }), prisma.hrLearningCourse.findUnique({ where: { id: lesson.courseId }, select: { status: true } })]);
    if (record?.userId !== ticket.user || record.status === "CANCELLED" || record.courseId !== lesson.courseId || content?.status !== "PUBLISHED") return null;
  }
  return prisma.hrLearningFile.findUnique({ where: { id: ticket.file }, select: { id: true, name: true, mime: true, sizeBytes: true, kind: true } });
}
export const packageTicket = (actorId: string, side: "MINE" | "HR", recordId: string | null, lesson: Pick<HrLearningLesson, "id" | "fileId">, app: string) => ticketFor("PACKAGE", actorId, side, recordId, lesson, app);
