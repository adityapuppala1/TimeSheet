/** Writing a course: its settings, sections, lessons and their order. Every change takes the lock of the course and counts its version up. */
import { randomUUID } from "node:crypto";
import { Prisma, type HrLearningCourse, type HrLearningLesson } from "@prisma/client";
import {
  HR_LEARNING_LESSONS_MAX,
  HR_LEARNING_SECTIONS_MAX,
  hrLearningCourseSaveSchema,
  hrLearningLessonSaveSchema,
  hrLearningOrderSchema,
  hrLearningPublishSchema,
  hrLearningSectionSchema,
  hrVersionSchema,
  type HrLearningCourseEdit,
  type HrLearningCourseList,
  type HrLearningLessonInput
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { releaseMediaFilesTx, removeRichTextTx, saveMediaTx } from "../hr-media/items.js";
import { richTextEdits, saveTextTx } from "../hr-media/text.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { keepQuestionAuthors, writtenBy } from "./authors.js";
import { assertLearningWriter, auditLearning, kindOf, learningChanged, learningInvalid, learningNotFound, learningState, loadOutline, lockLearningCourse, quizOf, type HrLearningActor, type LearningOutline, type Tx } from "./core.js";
import { assertLessonFileTx, learningFileView } from "./learning-files.js";
import { courseAudience, tellCourseMentions } from "./mentions.js";
import { packagesOff } from "./scorm-origin.js";

const COURSE = "HrLearningCourse";
export type LearningHost = string | undefined;

/* ---------- Reading ---------- */

export async function listLearningCourses(actor: HrLearningActor): Promise<HrLearningCourseList> {
  assertLearningWriter(actor);
  const [courses, contents, lessons] = await Promise.all([
    prisma.hrTrainingCourse.findMany({ select: { id: true, title: true, archivedAt: true }, orderBy: [{ title: "asc" }, { id: "asc" }] }),
    prisma.hrLearningCourse.findMany(),
    prisma.hrLearningLesson.groupBy({ by: ["courseId"], where: { retiredAt: null }, _count: { _all: true } })
  ]);
  const [contentOf, count] = [new Map(contents.map((c) => [c.id, c])), new Map(lessons.map((l) => [l.courseId, l._count._all]))];
  return {
    items: courses.map((c) => {
      const content = contentOf.get(c.id);
      return { id: c.id, title: c.title, status: (content?.status as "DRAFT" | "PUBLISHED" | undefined) ?? "NONE", category: content?.category ?? "", catalogue: content?.catalogue ?? false, lessons: count.get(c.id) ?? 0, archived: c.archivedAt !== null };
    })
  };
}

/** Pure but for the count of questions: what a person would run into. */
async function missingIn(db: Tx, { lessons }: LearningOutline, needsCertificate: boolean): Promise<string[]> {
  const missing: string[] = [];
  if (!lessons.some((l) => l.required)) missing.push("Add a lesson that is required.");
  if (needsCertificate) missing.push("The register asks for an uploaded certificate for this course. Switch that off there first.");
  for (const l of lessons.filter((x) => x.kind === "QUIZ")) {
    const chosen = await db.hrLearningQuizQuestion.findMany({ where: { lessonId: l.id }, select: { questionId: true } });
    const live = await db.hrLearningQuestion.count({ where: { id: { in: chosen.map((c) => c.questionId) }, archivedAt: null } });
    if (live === 0) missing.push(`The quiz "${l.title}" has no questions.`);
    else if (live < (quizOf(l).draw ?? 1)) missing.push(`The quiz "${l.title}" has fewer questions than an attempt should get.`);
  }
  return missing;
}
export async function getLearningContent(actor: HrLearningActor, id: string, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const [course, content] = await Promise.all([prisma.hrTrainingCourse.findUnique({ where: { id } }), prisma.hrLearningCourse.findUnique({ where: { id } })]);
  if (!course) throw learningNotFound();
  const outline = await loadOutline(prisma, id);
  const [files, questions, missing] = await Promise.all([
    prisma.hrLearningFile.findMany({ where: { id: { in: outline.lessons.flatMap((l) => l.fileId ?? []) } } }),
    prisma.hrLearningQuizQuestion.findMany({ where: { lessonId: { in: outline.lessons.map((l) => l.id) } }, orderBy: { position: "asc" } }),
    missingIn(prisma, outline, course.needsCertificate)
  ]);
  const fileOf = new Map(files.map((f) => [f.id, learningFileView(f)]));
  const audience = new Set((await courseAudience(id)).map((p) => p.id));
  const rich = await richTextEdits("LESSON", outline.lessons.map((l) => ({ id: l.id, text: l.body ?? "" })), (userId) => audience.has(userId));
  return {
    id,
    version: content?.version ?? 0,
    title: course.title,
    status: (content?.status as "DRAFT" | "PUBLISHED" | undefined) ?? "DRAFT",
    category: content?.category ?? "",
    catalogue: content?.catalogue ?? false,
    ordered: content?.ordered ?? false,
    certificate: content?.certificate ?? true,
    sections: outline.sections.map((s) => ({
      id: s.id,
      title: s.title,
      lessons: s.lessons.map((l) => ({
        id: l.id,
        kind: kindOf(l),
        title: l.title,
        minutes: l.minutes,
        required: l.required,
        preview: l.preview,
        body: l.body,
        ...rich.get(l.id)!,
        link: l.link,
        file: l.fileId === null ? null : (fileOf.get(l.fileId) ?? null),
        quiz: l.kind === "QUIZ" ? { ...quizOf(l), questionIds: questions.filter((q) => q.lessonId === l.id).map((q) => q.questionId) } : null
      }))
    })),
    missing,
    packagesOff: packagesOff(host)
  };
}

/* ---------- Writing ---------- */

/** One change under the lock; the version counts up, whoever wrote is known (authors.ts), and it is on record. */
async function change(actor: HrLearningActor, id: string, seen: number, what: string, work: (tx: Tx, row: HrLearningCourse) => Promise<object | void>): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    const row = await lockLearningCourse(tx, id, seen);
    const details = await work(tx, row);
    // A published course must stay one that can be finished.
    if (row.status === "PUBLISHED") {
      const course = await tx.hrTrainingCourse.findUniqueOrThrow({ where: { id }, select: { needsCertificate: true } });
      const [problem] = await missingIn(tx, await loadOutline(tx, id), course.needsCertificate);
      if (problem) throw learningState(`People are taking this course, so this can't be saved. ${problem}`);
    }
    await tx.hrLearningCourse.update({ where: { id }, data: { version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await writtenBy(tx, "COURSE", [id], [actor.id]);
    await auditLearning(tx, actor, what, COURSE, id, details ?? {});
  });
  runInBackground(tellCourseMentions(id), "hr-learning");
}

export async function saveLearningContent(actor: HrLearningActor, id: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version, ...input } = hrLearningCourseSaveSchema.parse(body);
  if ((await prisma.hrTrainingCourse.count({ where: { id } })) === 0) throw learningNotFound();
  if (version === 0) {
    await hrOrgTransaction(async (tx) => {
      await tx.hrLearningCourse.create({ data: { id, ...input, createdById: actor.id }, select: { id: true } });
      await writtenBy(tx, "COURSE", [id], [actor.id]);
      await auditLearning(tx, actor, "content_created", COURSE, id);
    }, learningChanged);
  } else {
    await change(actor, id, version, "content_updated", async (tx) => {
      await tx.hrLearningCourse.update({ where: { id }, data: input, select: { id: true } });
    });
  }
  return getLearningContent(actor, id, host);
}
/** Taken back to a draft, nobody can open it, and only HR marks it done in the register. What people have done is kept. */
export async function publishLearningContent(actor: HrLearningActor, id: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version, published } = hrLearningPublishSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockLearningCourse(tx, id, version);
    if ((row.status === "PUBLISHED") === published) return;
    if (published) {
      const course = await tx.hrTrainingCourse.findUniqueOrThrow({ where: { id } });
      const missing = await missingIn(tx, await loadOutline(tx, id), course.needsCertificate);
      if (missing.length > 0) throw learningState(missing.join(" "));
    }
    await tx.hrLearningCourse.update({ where: { id }, data: { status: published ? "PUBLISHED" : "DRAFT", publishedAt: published ? new Date() : row.publishedAt, version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await writtenBy(tx, "COURSE", [id], [actor.id]);
    await auditLearning(tx, actor, published ? "published" : "taken_back", COURSE, id);
  });
  runInBackground(tellCourseMentions(id), "hr-learning");
  return getLearningContent(actor, id, host);
}

/* ---------- Sections ---------- */

export async function addLearningSection(actor: HrLearningActor, courseId: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version, title } = hrLearningSectionSchema.parse(body);
  await change(actor, courseId, version, "section_added", async (tx) => {
    const count = await tx.hrLearningSection.count({ where: { courseId } });
    if (count >= HR_LEARNING_SECTIONS_MAX) throw learningInvalid(`A course has at most ${HR_LEARNING_SECTIONS_MAX} sections.`);
    const last = await tx.hrLearningSection.aggregate({ where: { courseId }, _max: { position: true } });
    await tx.hrLearningSection.create({ data: { courseId, title, position: (last._max.position ?? -1) + 1 }, select: { id: true } });
  });
  return getLearningContent(actor, courseId, host);
}
async function sectionOf(id: string) {
  const row = await prisma.hrLearningSection.findUnique({ where: { id } });
  if (!row) throw learningNotFound();
  return row;
}
export async function saveLearningSection(actor: HrLearningActor, id: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version, title } = hrLearningSectionSchema.parse(body);
  const { courseId } = await sectionOf(id);
  await change(actor, courseId, version, "section_updated", async (tx) => {
    const { count } = await tx.hrLearningSection.updateMany({ where: { id, courseId }, data: { title } });
    if (count === 0) throw learningNotFound();
  });
  return getLearningContent(actor, courseId, host);
}
export async function removeLearningSection(actor: HrLearningActor, id: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  const { courseId } = await sectionOf(id);
  await change(actor, courseId, version, "section_removed", async (tx) => {
    if ((await tx.hrLearningLesson.count({ where: { sectionId: id, retiredAt: null } })) > 0) throw learningState("Move or remove its lessons first.");
    await tx.hrLearningSection.deleteMany({ where: { id, courseId } });
  });
  return getLearningContent(actor, courseId, host);
}

/* ---------- Lessons ---------- */

const ownerOf = (id: string) => ({ kind: "LESSON", id }) as const;
const textOf = (lesson: HrLearningLessonInput): string => (lesson.kind === "TEXT" ? lesson.body : "");
/** Every column is written, so what a lesson was before it changed its kind is gone. */
function lessonColumns(lesson: HrLearningLessonInput) {
  const quiz = lesson.kind === "QUIZ" ? { ...lesson.quiz, questionIds: undefined } : null;
  return {
    kind: lesson.kind,
    title: lesson.title,
    minutes: lesson.minutes,
    required: lesson.required,
    preview: "preview" in lesson ? lesson.preview : false,
    body: lesson.kind === "TEXT" ? lesson.body : null,
    link: lesson.kind === "LINK" ? lesson.link : null,
    fileId: "fileId" in lesson ? lesson.fileId : null,
    quiz: quiz === null ? Prisma.DbNull : (JSON.parse(JSON.stringify(quiz)) as Prisma.InputJsonObject)
  };
}
/** Its quiz asks these no longer: who wrote them stays known (authors.ts). */
async function leaveQuestionsTx(tx: Tx, courseId: string, lessonId: string, kept: readonly string[] = []): Promise<void> {
  const asked = await tx.hrLearningQuizQuestion.findMany({ where: { lessonId, questionId: { notIn: [...kept] } }, select: { questionId: true } });
  if (asked.length > 0) await keepQuestionAuthors(tx, courseId, asked.map((a) => a.questionId));
}
async function writeLessonPartsTx(tx: Tx, actorId: string, courseId: string, id: string, lesson: HrLearningLessonInput, before: HrLearningLesson | null): Promise<void> {
  await saveTextTx(tx, ownerOf(id), textOf(lesson), before?.body ?? "");
  await saveMediaTx(tx, actorId, ownerOf(id), lesson.media);
  // Whoever uploaded a file of the course made a part of it.
  if ("fileId" in lesson && lesson.fileId !== before?.fileId) await writtenBy(tx, "COURSE", [courseId], [await assertLessonFileTx(tx, lesson.kind, lesson.fileId)]);
  await leaveQuestionsTx(tx, courseId, id, lesson.kind === "QUIZ" ? lesson.quiz.questionIds : []);
  await tx.hrLearningQuizQuestion.deleteMany({ where: { lessonId: id } });
  if (lesson.kind !== "QUIZ" || lesson.quiz.questionIds.length === 0) return;
  const { questionIds } = lesson.quiz;
  if ((await tx.hrLearningQuestion.count({ where: { id: { in: questionIds } } })) !== questionIds.length) throw learningInvalid("Choose questions from the question bank.");
  await tx.hrLearningQuizQuestion.createMany({ data: questionIds.map((questionId, position) => ({ lessonId: id, questionId, position })) });
}
export async function addLearningLesson(actor: HrLearningActor, sectionId: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version, lesson } = hrLearningLessonSaveSchema.parse(body);
  const { courseId } = await sectionOf(sectionId);
  await change(actor, courseId, version, "lesson_added", async (tx) => {
    if ((await tx.hrLearningSection.count({ where: { id: sectionId, courseId } })) === 0) throw learningNotFound();
    if ((await tx.hrLearningLesson.count({ where: { courseId, retiredAt: null } })) >= HR_LEARNING_LESSONS_MAX) throw learningInvalid(`A course has at most ${HR_LEARNING_LESSONS_MAX} lessons.`);
    const id = randomUUID();
    const last = await tx.hrLearningLesson.aggregate({ where: { sectionId }, _max: { position: true } });
    await writeLessonPartsTx(tx, actor.id, courseId, id, lesson, null);
    await tx.hrLearningLesson.create({ data: { id, courseId, sectionId, position: (last._max.position ?? -1) + 1, ...lessonColumns(lesson) }, select: { id: true } });
    return { lessonId: id, kind: lesson.kind };
  });
  return getLearningContent(actor, courseId, host);
}
async function lessonOf(id: string): Promise<HrLearningLesson> {
  const row = await prisma.hrLearningLesson.findUnique({ where: { id } });
  if (!row || row.retiredAt !== null) throw learningNotFound();
  return row;
}
const isUsed = async (tx: Tx, lessonId: string) => (await tx.hrLearningProgress.count({ where: { lessonId } })) > 0;
export async function saveLearningLesson(actor: HrLearningActor, id: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version, lesson } = hrLearningLessonSaveSchema.parse(body);
  const { courseId } = await lessonOf(id);
  await change(actor, courseId, version, "lesson_updated", async (tx) => {
    const before = await tx.hrLearningLesson.findUnique({ where: { id } });
    if (!before || before.retiredAt !== null) throw learningNotFound();
    if (before.kind !== lesson.kind && (await isUsed(tx, id))) throw learningState("People have started this lesson, so its kind can't change. Remove it and add a new one.");
    await writeLessonPartsTx(tx, actor.id, courseId, id, lesson, before);
    await tx.hrLearningLesson.update({ where: { id }, data: lessonColumns(lesson), select: { id: true } });
    return { lessonId: id };
  });
  return getLearningContent(actor, courseId, host);
}
/** One that somebody has started is only taken out of the course: their attempts and results stay readable. */
export async function removeLearningLesson(actor: HrLearningActor, id: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  const { courseId } = await lessonOf(id);
  await change(actor, courseId, version, "lesson_removed", async (tx) => {
    await leaveQuestionsTx(tx, courseId, id);
    if (await isUsed(tx, id)) {
      await tx.hrLearningLesson.update({ where: { id }, data: { retiredAt: new Date() }, select: { id: true } });
      // Its text stays, and with it whom it names, for an erasure. Its pictures and videos are shown to nobody any more.
      await releaseMediaFilesTx(tx, ownerOf(id));
    } else {
      await tx.hrLearningQuizQuestion.deleteMany({ where: { lessonId: id } });
      await tx.hrLearningLesson.deleteMany({ where: { id } });
      await removeRichTextTx(tx, ownerOf(id));
    }
    return { lessonId: id };
  });
  return getLearningContent(actor, courseId, host);
}
export async function orderLearningContent(actor: HrLearningActor, courseId: string, body: unknown, host: LearningHost): Promise<HrLearningCourseEdit> {
  assertLearningWriter(actor);
  const { version, sections } = hrLearningOrderSchema.parse(body);
  await change(actor, courseId, version, "content_ordered", async (tx) => {
    const outline = await loadOutline(tx, courseId);
    const same = (given: string[], known: string[]) => given.length === known.length && new Set(given).size === given.length && given.every((g) => known.includes(g));
    if (!same(sections.map((s) => s.id), outline.sections.map((s) => s.id)) || !same(sections.flatMap((s) => s.lessons), outline.lessons.map((l) => l.id))) throw learningChanged();
    for (const [position, s] of sections.entries()) {
      await tx.hrLearningSection.update({ where: { id: s.id }, data: { position }, select: { id: true } });
      for (const [at, id] of s.lessons.entries()) await tx.hrLearningLesson.update({ where: { id }, data: { position: at, sectionId: s.id }, select: { id: true } });
    }
  });
  return getLearningContent(actor, courseId, host);
}

/** For a draft that is taken over (drafts.ts): new sections with text lessons, at the end. */
export async function appendOutlineTx(tx: Tx, courseId: string, sections: readonly { title: string; lessons: readonly { title: string; body: string }[] }[]): Promise<void> {
  const [have, lessons, last] = [await tx.hrLearningSection.count({ where: { courseId } }), await tx.hrLearningLesson.count({ where: { courseId, retiredAt: null } }), await tx.hrLearningSection.aggregate({ where: { courseId }, _max: { position: true } })];
  if (have + sections.length > HR_LEARNING_SECTIONS_MAX || lessons + sections.reduce((n, s) => n + s.lessons.length, 0) > HR_LEARNING_LESSONS_MAX) throw learningInvalid("The course would have too many sections or lessons.");
  for (const [i, s] of sections.entries()) {
    const sectionId = randomUUID();
    await tx.hrLearningSection.create({ data: { id: sectionId, courseId, title: s.title, position: (last._max.position ?? -1) + 1 + i }, select: { id: true } });
    const rows = s.lessons.map((l, position) => ({ id: randomUUID(), courseId, sectionId, position, kind: "TEXT", title: l.title, body: l.body, required: true }));
    await tx.hrLearningLesson.createMany({ data: rows });
    for (const { id, body } of rows) await saveTextTx(tx, ownerOf(id), body);
  }
}
