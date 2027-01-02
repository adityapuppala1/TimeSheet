/**
 * Once an anonymous survey has closed, before anybody reads it: what no page may ever show is removed for good.
 *   - A question with fewer than five answers loses them.
 *   - Answers of a small department or site lose the tag that says which one.
 *   - Every answer that stays is opened (sealed.ts) and written anew under a new random id, mixed with the others.
 *   - The list of who was asked and who answered is replaced by as many rows without a person: nobody can look it up any more, and the two
 *     numbers HR sees stay what they were, whoever leaves or is erased later.
 * And the notices about it leave everybody's bell.
 */
import { randomUUID } from "node:crypto";
import type { HrSurvey, HrSurveyAnswer } from "@prisma/client";
import { HR_SURVEY_RATINGS, HR_SURVEY_SMALL_GROUP, hrSurveyGroups, type HrSurveyGroupCounts, type HrSurveyQuestion } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { Tx } from "../hr-announcements/core.js";
import { countHrAudience, hrAudienceOf } from "../hr-audience.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { clearHrNotices } from "../hr-notice.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { sealHrText } from "../hr-support/seal.js";
import { lockSurvey, stateOf, surveyLink, surveyPeople, surveyQuestionsOf } from "./core.js";
import { openSurveyAnswer, SEALED_ANSWER, type OpenSurveyAnswer } from "./sealed.js";

const CHUNK = 500;
/** The values a question can have, in the order they are shown. */
export const surveyValues = (q: HrSurveyQuestion): string[] => (q.kind === "RATING" ? HR_SURVEY_RATINGS.map(String) : q.options.map((o) => o.id));
export const countValues = (values: readonly string[], answers: readonly OpenSurveyAnswer[]) => values.map((v) => answers.filter((a) => a.value === v).length);

/** The answers of each group, by the id of the group. */
export function surveyGroupCounts(q: HrSurveyQuestion, answers: readonly OpenSurveyAnswer[]): HrSurveyGroupCounts[] {
  const groups = [...new Set(answers.map((a) => a.group).filter((g): g is string => g !== null))];
  return groups.map((name) => ({ name, counts: countValues(surveyValues(q), answers.filter((a) => a.group === name)) }));
}

/** Pure: what stays of the answers to one question. */
export function settledAnswers(q: HrSurveyQuestion, answers: readonly OpenSurveyAnswer[]): OpenSurveyAnswer[] {
  if (answers.length < HR_SURVEY_SMALL_GROUP) return [];
  const small = new Set(hrSurveyGroups(surveyGroupCounts(q, answers)).names);
  return answers.map((a) => (a.group !== null && small.has(a.group) ? { ...a, group: null } : a));
}

function sealed(surveyId: string, a: OpenSurveyAnswer): HrSurveyAnswer {
  const id = randomUUID();
  return {
    id,
    surveyId,
    questionId: a.questionId,
    value: a.value,
    textEnc: a.text === null ? null : sealHrText("HrSurveyAnswer", id, "text", a.text),
    groupEnc: a.group === null ? null : sealHrText("HrSurveyAnswer", id, "group", a.group)
  };
}

interface Prepared {
  /** How many rows were read. */
  read: number;
  rows: HrSurveyAnswer[];
}
/** What will be stored instead. The ids first, which the index alone answers, then the long sealed rows a part at a time. */
async function prepare(db: Tx, survey: HrSurvey): Promise<Prepared> {
  const { id: surveyId } = survey;
  const answers: OpenSurveyAnswer[] = [];
  const ids = (await db.hrSurveyAnswer.findMany({ where: { surveyId }, select: { id: true } })).map((a) => a.id);
  await inChunks(ids, async (part) => {
    const found = await db.hrSurveyAnswer.findMany({ where: { id: { in: part } }, omit: SEALED_ANSWER });
    answers.push(...found.map(openSurveyAnswer).filter((a) => a !== null));
  });
  const rows = surveyQuestionsOf(survey)
    .flatMap((q) => settledAnswers(q, answers.filter((a) => a.questionId === q.id)))
    .map((a) => sealed(surveyId, a))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return { read: ids.length, rows };
}
async function inChunks<T>(rows: readonly T[], write: (part: T[]) => Promise<unknown>): Promise<void> {
  for (let at = 0; at < rows.length; at += CHUNK) await write(rows.slice(at, at + CHUNK));
}

async function forgetWho(tx: Tx, surveyId: string, audience: number): Promise<void> {
  const answered = await tx.hrSurveyInvite.count({ where: { surveyId, answered: true } });
  await tx.hrSurveyInvite.deleteMany({ where: { surveyId } });
  const rows = Array.from({ length: surveyPeople(audience, answered) }, (_, i) => ({ surveyId, userId: randomUUID(), told: true, answered: i < answered }));
  await inChunks(rows, (data) => tx.hrSurveyInvite.createMany({ data }));
}

/** "Closes soon" went only to people who had not answered, so the rows that say who was told it go when the survey closes. */
const forgetToldOfClosing = (db: Pick<Tx, "companyNewsSent">, surveyId: string) => db.companyNewsSent.deleteMany({ where: { kind: "SURVEY", about: surveyId } });

async function settleAnonymous(tx: Tx, survey: HrSurvey, audience: number, before: Prepared): Promise<void> {
  const { id } = survey;
  // An answer that was on its way when the survey closed, or a survey that was open longer after all: read them again under the lock.
  const same = (await tx.hrSurveyAnswer.count({ where: { surveyId: id } })) === before.read;
  const { rows } = same ? before : await prepare(tx, survey);
  await tx.hrSurveyAnswer.deleteMany({ where: { surveyId: id } });
  await inChunks(rows, (data) => tx.hrSurveyAnswer.createMany({ data }));
  await forgetWho(tx, id, audience);
}

const mustSettle = (s: HrSurvey, now: Date): boolean => s.settledAt === null && stateOf(s, now) === "CLOSED";

/** A large workspace has tens of thousands of rows here; Prisma's own limit is 5 seconds. */
const SETTLE_TX = { maxWait: 10_000, timeout: 120_000 };

export async function settleHrSurvey(survey: HrSurvey): Promise<HrSurvey> {
  const { id } = survey;
  if (!mustSettle(survey, new Date())) return survey;
  const audience = await countHrAudience(hrAudienceOf(survey));
  // Opening the answers takes the longest, so it is done before anything is locked.
  const before = survey.anonymous ? await prepare(prisma, survey) : { read: 0, rows: [] };
  // Before and after: a run that stops in between never comes back for the notices, and one may still be on its way.
  await clearHrNotices("hr.survey", surveyLink(id));
  const settled = await hrOrgTransaction(async (tx) => {
    const row = await lockSurvey(tx, id);
    const now = new Date();
    if (!mustSettle(row, now)) return row;
    if (row.anonymous) await settleAnonymous(tx, row, audience, before);
    await forgetToldOfClosing(tx, id);
    return tx.hrSurvey.update({ where: { id }, data: { settledAt: now } });
  }, undefined, SETTLE_TX);
  await clearHrNotices("hr.survey", surveyLink(id));
  await forgetToldOfClosing(prisma, id);
  return settled;
}

/** The worker's round, also while the module is off: what was promised does not wait for a switch. */
export async function settleClosedHrSurveys(now: Date = new Date()): Promise<void> {
  const due = await prisma.hrSurvey.findMany({ where: { status: "PUBLISHED", closesAt: { lte: now }, settledAt: null } });
  for (const survey of due) {
    try {
      await settleHrSurvey(survey);
    } catch (error) {
      // One that fails does not keep the others waiting. The next run tries it again.
      console.error(`[hr-news] a survey could not be settled: ${errorCodeOf(error)}`);
    }
  }
}
