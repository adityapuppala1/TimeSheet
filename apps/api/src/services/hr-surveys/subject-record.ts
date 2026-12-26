/**
 * Download my data and the anonymiser, for surveys. Answers to an anonymous survey are in neither: nobody can tell whose they are. While it
 * is open, that the person was asked and answered is on record: their own copy says it, the one HR reads does not. Once it has closed
 * nothing about them is left (settle.ts).
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { HR_SURVEY_RATINGS, type HrSurveyAnswerItem, type HrSurveyQuestion } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { openHrText } from "../hr-support/seal.js";
import { surveyQuestionsOf } from "./core.js";

export const SURVEY_EXPORT_KEYS = ["title", "anonymous", "answered", "answeredAt", "answers"] as const;
type Row = Record<(typeof SURVEY_EXPORT_KEYS)[number], string | boolean | null>;

function answerText(questions: readonly HrSurveyQuestion[], a: HrSurveyAnswerItem): string {
  const q = questions.find((one) => one.id === a.questionId);
  const said = a.text || q?.options.find((o) => o.id === a.value)?.text || `${a.value} of ${HR_SURVEY_RATINGS.length}`;
  return `${q?.text ?? "A question"} ${said}`;
}

export async function surveysForExport(edition: "self" | "hr", userId: string): Promise<Row[]> {
  const [invites, named] = await Promise.all([prisma.hrSurveyInvite.findMany({ where: { userId } }), prisma.hrSurveyNamedAnswer.findMany({ where: { userId }, omit: { answersEnc: false } })]);
  const surveys = await prisma.hrSurvey.findMany({ where: { id: { in: [...invites, ...named].map((r) => r.surveyId) } }, orderBy: [{ opensAt: "asc" }, { id: "asc" }] });
  return surveys.map((s) => {
    const own = named.find((n) => n.surveyId === s.id);
    const answers = JSON.parse((own && openHrText("HrSurveyNamedAnswer", own.id, "answers", own.answersEnc)) ?? "[]") as HrSurveyAnswerItem[];
    return {
      title: s.title,
      anonymous: s.anonymous,
      answered: s.anonymous && edition === "hr" ? null : invites.some((i) => i.surveyId === s.id && i.answered),
      answeredAt: own?.answeredAt.toISOString() ?? null,
      answers: own ? answers.map((a) => answerText(surveyQuestionsOf(s), a)).join("; ") : null
    };
  });
}

/** "invite:<survey>:<person>" or "named:<row>". */
export async function surveyEraseItems(db: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const [invites, named] = await Promise.all([db.hrSurveyInvite.findMany({ where: { userId }, select: { surveyId: true } }), db.hrSurveyNamedAnswer.findMany({ where: { userId }, select: { id: true } })]);
  return [...invites.map((i) => `invite:${i.surveyId}:${userId}`), ...named.map((n) => `named:${n.id}`)];
}
export async function eraseSurveysTx(tx: Prisma.TransactionClient, rowIds: readonly string[]): Promise<void> {
  for (const row of rowIds) {
    const [kind, id, userId] = row.split(":");
    if (kind === "named") await tx.hrSurveyNamedAnswer.deleteMany({ where: { id } });
    // An answer that is counted stays counted, without the person: a number that drops would say that they had answered.
    else await tx.hrSurveyInvite.updateMany({ where: { surveyId: id, userId }, data: { userId: randomUUID() } });
  }
}
