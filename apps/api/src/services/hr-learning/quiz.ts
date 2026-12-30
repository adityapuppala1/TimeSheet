/**
 * Quizzes. Everything is decided here: which questions, how many attempts, the time, what is right. What leaves the server before an
 * attempt is finished is HrLearningOpenAttempt, which has no field for a right answer.
 *
 * PARALLEL REQUESTS: starting, saving and finishing take the lock of the training record first (lockOpenLesson, lockAttempt), so they are
 * answered one after the other. The unique keys on the number and on the open attempt stand behind it.
 */
import { randomInt, randomUUID } from "node:crypto";
import type { HrLearningAttempt, HrTrainingRecord } from "@prisma/client";
import {
  hrLearningAnswersSchema,
  hrLearningIsRight,
  hrLearningPercent,
  type HrLearningAnswers,
  type HrLearningAskedQuestion,
  type HrLearningAttemptResult,
  type HrLearningOpenAttempt,
  type HrLearningQuestionKind,
  type HrLearningQuizState
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { isOpenRecord } from "../hr-training/core.js";
import { afterCourseDone, completeCourseTx } from "./completion.js";
import { assertLearner, learningInvalid, learningNotFound, learningState, lockOpenLesson, quizOf, type HrLearningActor, type LessonQuiz, type Tx } from "./core.js";

/** For the way through the network, after the time is up. */
export const QUIZ_GRACE_MS = 30_000;
const ATTEMPT = "HrLearningAttempt";
/** What is sealed. */
interface SheetQuestion extends HrLearningAskedQuestion {
  correct: string[];
  explanation: string;
}
type FullAttempt = HrLearningAttempt;

const sheetOf = (a: FullAttempt): SheetQuestion[] => JSON.parse(openHrText(ATTEMPT, a.id, "sheet", a.sheetEnc)!) as SheetQuestion[];
const answersOf = (a: FullAttempt): HrLearningAnswers => (a.answersEnc === null ? [] : (JSON.parse(openHrText(ATTEMPT, a.id, "answers", a.answersEnc)!) as HrLearningAnswers));
const sealAnswers = (id: string, answers: HrLearningAnswers) => sealHrText(ATTEMPT, id, "answers", JSON.stringify(answers));
/** Named field by field: a new field of the sheet does not go out by itself. */
const asked = ({ id, kind, text, options }: SheetQuestion): HrLearningAskedQuestion => ({ id, kind, text, options: options.map((o) => ({ id: o.id, text: o.text })) });

const openView = (a: FullAttempt): HrLearningOpenAttempt => ({ id: a.id, number: a.number, startedAt: a.startedAt.toISOString(), endsAt: a.endsAt?.toISOString() ?? null, questions: sheetOf(a).map(asked), answers: answersOf(a) });
const isOver = (a: Pick<FullAttempt, "endsAt">, now: Date, grace = QUIZ_GRACE_MS) => a.endsAt !== null && now.getTime() > a.endsAt.getTime() + grace;

/** Pure: null when there is no limit. */
export const attemptsLeft = (quiz: Pick<LessonQuiz, "attempts">, used: number, extra: number): number | null => (quiz.attempts === null ? null : Math.max(0, quiz.attempts + extra - used));

function shuffled<T>(all: readonly T[]): T[] {
  const list = [...all];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
}
async function drawSheet(tx: Tx, lessonId: string, quiz: LessonQuiz): Promise<SheetQuestion[]> {
  const chosen = await tx.hrLearningQuizQuestion.findMany({ where: { lessonId }, orderBy: { position: "asc" } });
  const bank = await tx.hrLearningQuestion.findMany({ where: { id: { in: chosen.map((c) => c.questionId) }, archivedAt: null }, omit: { correct: false, explanation: false } });
  const all = chosen.flatMap((c) => bank.find((q) => q.id === c.questionId) ?? []);
  const wanted = Math.min(quiz.draw ?? all.length, all.length);
  const picked = new Set(wanted < all.length ? shuffled(all.map((q) => q.id)).slice(0, wanted) : all.map((q) => q.id));
  const taken = all.filter((q) => picked.has(q.id));
  if (taken.length === 0) throw learningState("This quiz has no questions at the moment. Tell HR.");
  return (quiz.shuffle ? shuffled(taken) : taken).map((q) => {
    const options = q.options as { id: string; text: string }[];
    return { id: q.id, kind: q.kind as HrLearningQuestionKind, text: q.text, options: quiz.shuffle ? shuffled(options) : options, correct: q.correct as string[], explanation: q.explanation };
  });
}

/* ---------- Finishing ---------- */

/** Scores what was saved. `late`: the time ran out before the person finished. Under the lock of the record. */
async function settleTx(tx: Tx, actor: HrLearningActor, attempt: FullAttempt, record: HrTrainingRecord, late: boolean, now: Date): Promise<{ attempt: FullAttempt; courseDone: boolean }> {
  const chosen = new Map(answersOf(attempt).map((a) => [a.questionId, a.optionIds]));
  const sheet = sheetOf(attempt);
  const scorePercent = hrLearningPercent(sheet.filter((q) => hrLearningIsRight(chosen.get(q.id) ?? [], q.correct)).length, sheet.length);
  const passed = scorePercent >= attempt.passPercent;
  const data = { finishedAt: late && attempt.endsAt ? attempt.endsAt : now, openKey: null, scorePercent, passed, late };
  await tx.hrLearningAttempt.update({ where: { id: attempt.id }, data, select: { id: true } });
  const done = { attempt: { ...attempt, ...data }, courseDone: false };
  if (!passed) return done;
  await tx.hrLearningProgress.updateMany({ where: { recordId: record.id, lessonId: attempt.lessonId, doneAt: null }, data: { doneAt: now } });
  if (!isOpenRecord(record)) return done;
  const [lesson, content] = await Promise.all([tx.hrLearningLesson.findUnique({ where: { id: attempt.lessonId }, select: { courseId: true } }), tx.hrLearningCourse.findUnique({ where: { id: record.courseId } })]);
  return lesson && content ? { ...done, courseDone: await completeCourseTx(tx, actor, record, content) } : done;
}

async function quizFacts(db: Tx, recordId: string, lessonId: string): Promise<{ quiz: LessonQuiz; left: number | null }> {
  const [lesson, used, progress] = await Promise.all([
    db.hrLearningLesson.findUniqueOrThrow({ where: { id: lessonId } }),
    db.hrLearningAttempt.count({ where: { recordId, lessonId } }),
    db.hrLearningProgress.findUnique({ where: { recordId_lessonId: { recordId, lessonId } }, select: { extraAttempts: true } })
  ]);
  const quiz = quizOf(lesson);
  return { quiz, left: attemptsLeft(quiz, used, progress?.extraAttempts ?? 0) };
}
type Review = "ALL" | "WRONG" | "NONE";
const reviewOf = (a: FullAttempt, shows: Exclude<Review, "NONE">): NonNullable<HrLearningAttemptResult["review"]> => {
  const chosen = new Map(answersOf(a).map((x) => [x.questionId, x.optionIds]));
  return sheetOf(a).map((q) => {
    const own = chosen.get(q.id) ?? [];
    return { ...asked(q), chosen: own, right: hrLearningIsRight(own, q.correct), correct: shows === "ALL" ? q.correct : null, explanation: shows === "ALL" ? q.explanation : null };
  });
};
/**
 * What the person may see of an attempt that is over. The right answers: only when they passed it, and never while an attempt of theirs at
 * this lesson is not finished, under any record, since a renewed course asks the same questions. After the last attempt that failed: which
 * questions were wrong. HR may give another attempt, so never what would have been right.
 */
async function personSees(a: FullAttempt, left: number | null): Promise<Review> {
  if (!(await getHrModuleSettings("learning")).showAnswers) return "NONE";
  if ((await prisma.hrLearningAttempt.count({ where: { userId: a.userId, lessonId: a.lessonId, finishedAt: null } })) > 0) return "NONE";
  if (a.passed) return "ALL";
  const later = await prisma.hrLearningAttempt.count({ where: { recordId: a.recordId, lessonId: a.lessonId, number: { gt: a.number } } });
  return left === 0 && later === 0 ? "WRONG" : "NONE";
}
/** `all`: for HR, who sees everything. */
async function resultOf(a: FullAttempt, courseDone: boolean, all = false): Promise<HrLearningAttemptResult> {
  if (a.finishedAt === null || a.scorePercent === null || a.passed === null) throw learningState("This attempt is not finished.");
  const { left } = await quizFacts(prisma, a.recordId, a.lessonId);
  const shows = all ? "ALL" : await personSees(a, left);
  return { id: a.id, number: a.number, scorePercent: a.scorePercent, passPercent: a.passPercent, passed: a.passed, late: a.late, courseDone, attemptsLeft: a.passed ? null : left, review: shows === "NONE" ? null : reviewOf(a, shows) };
}

/* ---------- The person ---------- */

/** Starts the next attempt, or gives back the one that is open: a second tab, a reload and a double click start nothing. */
export async function startQuiz(actor: HrLearningActor, lessonId: string, now: Date = new Date()): Promise<HrLearningOpenAttempt> {
  const { attempt, courseDone, refusal } = await hrOrgTransaction(async (tx) => {
    const { record, lesson, progress } = await lockOpenLesson(tx, actor.id, lessonId);
    if (lesson.kind !== "QUIZ") throw learningNotFound();
    const none = { attempt: null, courseDone: false, refusal: null as string | null };
    if (progress.get(lessonId)?.doneAt) throw learningState("You have passed this quiz already.");
    const open = await tx.hrLearningAttempt.findUnique({ where: { openKey: `${record.id}:${lessonId}` }, omit: { sheetEnc: false, answersEnc: false } });
    if (open && !isOver(open, now, 0)) return { ...none, attempt: open };
    if (open) {
      // Its time is over: it counts with what was saved. That is kept, whatever becomes of the new one.
      const settled = await settleTx(tx, actor, open, record, true, now);
      if (settled.attempt.passed) return { ...none, courseDone: settled.courseDone, refusal: "The time of your last attempt was over, and you passed it with the answers you had saved." };
    }
    const { quiz, left } = await quizFacts(tx, record.id, lessonId);
    if (left === 0) return { ...none, refusal: "No attempt is left. Ask HR if you need another one." };
    await tx.hrLearningProgress.upsert({ where: { recordId_lessonId: { recordId: record.id, lessonId } }, create: { recordId: record.id, lessonId, userId: actor.id }, update: {}, select: { recordId: true } });
    const id = randomUUID();
    const sheet = await drawSheet(tx, lessonId, quiz);
    const number = ((await tx.hrLearningAttempt.aggregate({ where: { recordId: record.id, lessonId }, _max: { number: true } }))._max.number ?? 0) + 1;
    const attempt = await tx.hrLearningAttempt.create({
      data: { id, recordId: record.id, lessonId, userId: actor.id, number, openKey: `${record.id}:${lessonId}`, sheetEnc: sealHrText(ATTEMPT, id, "sheet", JSON.stringify(sheet)), passPercent: quiz.passPercent, startedAt: now, endsAt: quiz.timeLimitMinutes === null ? null : new Date(now.getTime() + quiz.timeLimitMinutes * 60_000) },
      omit: { sheetEnc: false, answersEnc: false }
    });
    return { ...none, attempt };
  });
  afterCourseDone(courseDone, actor.id);
  if (!attempt) throw learningState(refusal!);
  return openView(attempt);
}

/** Their own attempt and its record, both locked. 404 for anybody else's. */
async function lockAttempt(tx: Tx, userId: string, id: string): Promise<{ attempt: FullAttempt; record: HrTrainingRecord }> {
  const own = await tx.hrLearningAttempt.findFirst({ where: { id, userId }, select: { recordId: true } });
  if (!own) throw learningNotFound();
  await tx.$queryRaw`SELECT id FROM \`HrTrainingRecord\` WHERE id = ${own.recordId} FOR UPDATE`;
  const [record, attempt] = await Promise.all([tx.hrTrainingRecord.findUnique({ where: { id: own.recordId } }), tx.hrLearningAttempt.findUnique({ where: { id }, omit: { sheetEnc: false, answersEnc: false } })]);
  if (!record || !attempt) throw learningNotFound();
  return { attempt, record };
}
/** Only what was asked can be answered. Which part is wrong is not said. */
function assertAnswers(attempt: FullAttempt, answers: HrLearningAnswers): void {
  const options = new Map(sheetOf(attempt).map((q) => [q.id, { kind: q.kind, ids: new Set(q.options.map((o) => o.id)) }]));
  const fits = answers.every(({ questionId, optionIds }) => {
    const q = options.get(questionId);
    return q !== undefined && new Set(optionIds).size === optionIds.length && optionIds.every((o) => q.ids.has(o)) && (q.kind === "MULTIPLE" || optionIds.length <= 1);
  });
  if (!fits) throw learningInvalid("These answers do not belong to this attempt. Reload the quiz.");
}

export type HrLearningAttemptAnswer = { open: HrLearningOpenAttempt; result: null } | { open: null; result: HrLearningAttemptResult };
async function answer(actor: HrLearningActor, id: string, body: unknown, finish: boolean, now: Date): Promise<HrLearningAttemptAnswer> {
  const answers = body === null ? null : hrLearningAnswersSchema.parse(body).answers;
  const { attempt, courseDone } = await hrOrgTransaction(async (tx) => {
    const { attempt: row, record } = await lockAttempt(tx, actor.id, id);
    if (row.finishedAt !== null) return { attempt: row, courseDone: false };
    const over = isOver(row, now);
    let current = row;
    if (answers !== null && !over) {
      assertAnswers(row, answers);
      current = { ...row, answersEnc: sealAnswers(id, answers) };
      await tx.hrLearningAttempt.update({ where: { id }, data: { answersEnc: current.answersEnc }, select: { id: true } });
    }
    // A record that HR took back or finished: the attempt is closed too, so nothing stays open.
    return finish || over ? settleTx(tx, actor, current, record, over, now) : { attempt: current, courseDone: false };
  });
  afterCourseDone(courseDone, actor.id);
  return attempt.finishedAt === null ? { open: openView(attempt), result: null } : { open: null, result: await resultOf(attempt, courseDone) };
}
/** Saved while they answer, so a lost connection costs nothing. After the time it answers with the result. */
export const saveAnswers = (actor: HrLearningActor, id: string, body: unknown, now = new Date()) => assertLearner(actor.id).then(() => answer(actor, id, body, false, now));
export const finishAttempt = (actor: HrLearningActor, id: string, body: unknown, now = new Date()) => assertLearner(actor.id).then(() => answer(actor, id, body, true, now));
export const getMyAttempt = (actor: HrLearningActor, id: string, now = new Date()) => assertLearner(actor.id).then(() => answer(actor, id, null, false, now));

/** The start page of a quiz. */
export async function quizStateOf(recordId: string | null, lessonId: string, now = new Date()): Promise<HrLearningQuizState> {
  const lesson = await prisma.hrLearningLesson.findUniqueOrThrow({ where: { id: lessonId } });
  const quiz = quizOf(lesson);
  const chosen = await prisma.hrLearningQuizQuestion.findMany({ where: { lessonId }, select: { questionId: true } });
  const questions = await prisma.hrLearningQuestion.count({ where: { id: { in: chosen.map((c) => c.questionId) }, archivedAt: null } });
  const facts = { questions: Math.min(quiz.draw ?? questions, questions), passPercent: quiz.passPercent, attempts: quiz.attempts, timeLimitMinutes: quiz.timeLimitMinutes };
  if (recordId === null) return { ...facts, attemptsLeft: quiz.attempts, openAttemptId: null, results: [] };
  const [rows, { left }] = await Promise.all([prisma.hrLearningAttempt.findMany({ where: { recordId, lessonId }, orderBy: { number: "asc" } }), quizFacts(prisma, recordId, lessonId)]);
  return {
    ...facts,
    attemptsLeft: left,
    openAttemptId: rows.find((r) => r.finishedAt === null && !isOver(r, now, 0))?.id ?? null,
    results: rows.flatMap((r) => (r.finishedAt === null ? [] : [{ id: r.id, number: r.number, finishedAt: r.finishedAt.toISOString(), scorePercent: r.scorePercent!, passed: r.passed! }]))
  };
}

/* ---------- HR and the worker ---------- */

/** With what was chosen and what is right. The caller has checked who asks and written it down. */
export async function attemptForHr(id: string): Promise<HrLearningAttemptResult & { userId: string }> {
  const attempt = await prisma.hrLearningAttempt.findUnique({ where: { id }, omit: { sheetEnc: false, answersEnc: false } });
  if (!attempt) throw learningNotFound();
  return { ...(await resultOf(attempt, false, true)), userId: attempt.userId };
}
/** Attempts whose time ran out and whose owner did not come back. */
export async function settleOverdueAttempts(now: Date = new Date()): Promise<number> {
  const rows = await prisma.hrLearningAttempt.findMany({ where: { finishedAt: null, endsAt: { lt: new Date(now.getTime() - 2 * QUIZ_GRACE_MS) } }, select: { id: true, userId: true } });
  for (const { id, userId } of rows) await answer({ id: userId, permissions: [] }, id, null, false, now);
  return rows.length;
}
