/**
 * An answer to an anonymous survey while it is open. The database marks in the same moment that the person has answered, so whoever reads
 * its log or two of its dumps knows which rows are theirs. Those rows therefore say nothing without the HR key, which is not in the
 * database: every person gets one row for each question, also for one they left out, all of one shape and one length, with the question,
 * the answer and the group sealed together. Which question, what, and even that something was left out can't be seen.
 * settle.ts opens them once the survey has closed and stores the plain answers under new ids, mixed.
 *
 * What is left: somebody with an old dump AND the HR key, or who runs the server. Help and docs/API.md say so.
 */
import { randomUUID } from "node:crypto";
import type { HrSurveyAnswer } from "@prisma/client";
import type { HrSurveyAnswerItem, HrSurveyQuestion } from "@timesheet/shared";
import { openHrText, sealHrText } from "../hr-support/seal.js";

/** `questionId` of a sealed row. A question always has an id, so no plain row looks like it. */
export const SEALED_QUESTION = "";
/** The sealed columns are left out of every read that does not ask for them. */
export const SEALED_ANSWER = { textEnc: false, groupEnc: false } as const;
export type OpenSurveyAnswer = Pick<HrSurveyAnswer, "questionId" | "value"> & { text: string | null; group: string | null };

/** In bytes, above the longest answer: 2,000 characters of three bytes with their ids. Without a text question a row is short for everybody. */
const LENGTH = { words: 6400, choices: 512 };

export function sealedAnswerRows(surveyId: string, questions: readonly HrSurveyQuestion[], group: string | null, given: readonly HrSurveyAnswerItem[]): HrSurveyAnswer[] {
  const byQuestion = new Map(given.map((a) => [a.questionId, a]));
  const length = questions.some((q) => q.kind === "TEXT") ? LENGTH.words : LENGTH.choices;
  const rows = questions.map((q) => {
    const [id, a] = [randomUUID(), byQuestion.get(q.id)];
    const text = a?.text ?? "";
    // Own words are never split by department or site, so they carry no group at all.
    const plain = `${JSON.stringify([q.id, a?.value ?? null, q.kind === "TEXT" ? null : group, text.length])}\n${text}`;
    const padded = plain + " ".repeat(Math.max(0, length - Buffer.byteLength(plain)));
    return { id, surveyId, questionId: SEALED_QUESTION, value: null, textEnc: sealHrText("HrSurveyAnswer", id, "text", padded), groupEnc: null };
  });
  return rows.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** A plain row: a settled one, or one from before answers were sealed. */
const plainAnswer = (a: HrSurveyAnswer): OpenSurveyAnswer => ({ questionId: a.questionId, value: a.value, text: openHrText("HrSurveyAnswer", a.id, "text", a.textEnc), group: openHrText("HrSurveyAnswer", a.id, "group", a.groupEnc) });

/** null: the person left this question out. */
export function openSurveyAnswer(a: HrSurveyAnswer): OpenSurveyAnswer | null {
  if (a.questionId !== SEALED_QUESTION) return plainAnswer(a);
  const plain = openHrText("HrSurveyAnswer", a.id, "text", a.textEnc) ?? "";
  const end = plain.indexOf("\n");
  const [questionId, value, group, length] = JSON.parse(plain.slice(0, end)) as [string, string | null, string | null, number];
  const text = plain.slice(end + 1, end + 1 + length);
  return value === null && text === "" ? null : { questionId, value, text: text === "" ? null : text, group };
}
