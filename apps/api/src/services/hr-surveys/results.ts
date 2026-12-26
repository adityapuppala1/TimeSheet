/**
 * The results, for HR. An anonymous survey shows nothing until it has closed and is settled (settle.ts), so its results never change and
 * two looks at them cannot be compared. There is one split at most, fixed before anybody answered. Nothing here can name who wrote what:
 * the rows do not say it.
 */
import { randomInt } from "node:crypto";
import type { HrSurvey } from "@prisma/client";
import {
  HR_SURVEY_RATINGS,
  HR_SURVEY_SMALL_GROUP,
  hrSurveyMean,
  hrSurveyThemesSchema,
  type HrSurveyAnswerItem,
  type HrSurveyBreakdown,
  type HrSurveyGroups,
  type HrSurveyQuestion,
  type HrSurveyQuestionResult,
  type HrSurveyResults,
  type HrSurveyThemes
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrNewsActor } from "../hr-announcements/core.js";
import { loadHrAudience } from "../hr-audience.js";
import { groupSurveyTexts, surveyTextsForAi } from "../hr-culture-ai.js";
import { hrSurveyThemesOn } from "../hr-organisation/ai-features.js";
import { loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { assertSurveyWriter, HR_SURVEY_NO_GROUP, stateOf, surveyNotFound, surveyQuestionsOf, surveyState } from "./core.js";
import { openSurveyAnswer, SEALED_ANSWER, type OpenSurveyAnswer } from "./sealed.js";
import { countValues, settleHrSurvey, surveyGroupCounts, surveyValues } from "./settle.js";
import { surveyRows } from "./views.js";

/** One answer, with the person only when the survey said so. */
interface Said extends OpenSurveyAnswer {
  person: string | null;
}

function shuffled<T>(list: readonly T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

async function namedAnswers(survey: HrSurvey): Promise<Said[]> {
  const [rows, directory] = await Promise.all([prisma.hrSurveyNamedAnswer.findMany({ where: { surveyId: survey.id }, omit: { answersEnc: false } }), loadHrAudience(prisma)]);
  const people = await loadHrOrgPeople(prisma, rows.map((r) => r.userId));
  const now = new Map(directory.people.map((p) => [p.id, p]));
  const groupOf = (userId: string): string | null => {
    if (survey.breakdown === "NONE") return null;
    const p = now.get(userId);
    return (survey.breakdown === "SITE" ? p?.siteId : p?.departmentId) ?? HR_SURVEY_NO_GROUP;
  };
  return rows.flatMap((r) => {
    const answers = JSON.parse(openHrText("HrSurveyNamedAnswer", r.id, "answers", r.answersEnc) ?? "[]") as HrSurveyAnswerItem[];
    return answers.map((a) => ({ questionId: a.questionId, value: a.value, text: a.text === "" ? null : a.text, group: groupOf(r.userId), person: people.get(r.userId)?.name ?? "Former user" }));
  });
}
const anonymousAnswers = async (id: string): Promise<Said[]> => (await prisma.hrSurveyAnswer.findMany({ where: { surveyId: id }, omit: SEALED_ANSWER })).flatMap((row) => {
    const a = openSurveyAnswer(row);
    return a === null ? [] : [{ ...a, person: null }];
  });

async function groupNames(breakdown: string, answers: readonly Said[]): Promise<Map<string, string>> {
  const ids = [...new Set(answers.map((a) => a.group).filter((g): g is string => g !== null))];
  const where = { id: { in: ids } };
  const select = { id: true, name: true } as const;
  const rows = breakdown === "SITE" ? await prisma.attendanceSite.findMany({ where, select }) : await prisma.hrDepartment.findMany({ where, select });
  return new Map([...rows.map((r) => [r.id, r.name] as const), [HR_SURVEY_NO_GROUP, breakdown === "SITE" ? "No site" : "No department"]]);
}

function splitOf(q: HrSurveyQuestion, answers: readonly Said[], names: ReadonlyMap<string, string>): HrSurveyGroups | null {
  const loose = answers.filter((a) => a.group === null);
  if (q.kind === "TEXT" || answers.length === loose.length) return null;
  const groups = surveyGroupCounts(q, answers).map((g) => ({ ...g, name: names.get(g.name) ?? "A deleted one" }));
  return { groups: groups.sort((a, b) => a.name.localeCompare(b.name)), others: loose.length === 0 ? null : countValues(surveyValues(q), loose) };
}

const EMPTY = { answers: null, options: [], counts: null, mean: null, split: null, texts: null, named: null };
function resultOf(q: HrSurveyQuestion, answers: readonly Said[], names: ReadonlyMap<string, string>, anonymous: boolean): HrSurveyQuestionResult {
  const base = { id: q.id, kind: q.kind, text: q.text };
  if (anonymous && answers.length < HR_SURVEY_SMALL_GROUP) return { ...base, ...EMPTY };
  const options = q.kind === "RATING" ? HR_SURVEY_RATINGS.map(String) : q.options.map((o) => o.text);
  if (q.kind === "TEXT") {
    const texts = answers.filter((a) => a.text !== null);
    return {
      ...base,
      ...EMPTY,
      answers: texts.length,
      texts: anonymous ? shuffled(texts.map((a) => a.text!)) : null,
      named: anonymous ? null : texts.map((a) => ({ person: a.person!, text: a.text! })).sort((a, b) => a.person.localeCompare(b.person))
    };
  }
  const counts = countValues(surveyValues(q), answers);
  const label = (value: string | null) => options[surveyValues(q).indexOf(value ?? "")] ?? "";
  return {
    ...base,
    ...EMPTY,
    answers: answers.length,
    options,
    counts,
    mean: q.kind === "RATING" ? hrSurveyMean(counts) : null,
    split: splitOf(q, answers, names),
    named: anonymous ? null : answers.map((a) => ({ person: a.person!, text: label(a.value) })).sort((a, b) => a.person.localeCompare(b.person))
  };
}

async function read(actor: HrNewsActor, id: string): Promise<{ survey: HrSurvey; answers: Said[] | null }> {
  assertSurveyWriter(actor);
  const found = await prisma.hrSurvey.findUnique({ where: { id } });
  if (!found) throw surveyNotFound();
  const state = stateOf(found);
  if (state === "DRAFT" || state === "SCHEDULED") throw surveyState("This survey has not opened yet.");
  if (!found.anonymous) return { survey: found, answers: await namedAnswers(found) };
  if (state === "OPEN") return { survey: found, answers: null };
  const survey = await settleHrSurvey(found);
  return { survey, answers: await anonymousAnswers(id) };
}

export async function getHrSurveyResults(actor: HrNewsActor, id: string): Promise<HrSurveyResults> {
  const { survey, answers } = await read(actor, id);
  const [row, names, aiOn] = await Promise.all([surveyRows([survey]), groupNames(survey.breakdown, answers ?? []), hrSurveyThemesOn()]);
  const base = { anonymous: survey.anonymous, breakdown: survey.breakdown as HrSurveyBreakdown, counts: row[0]!.counts! };
  if (answers === null) return { ...base, state: "NOT_CLOSED", questions: [], aiQuestions: [] };
  const questions = surveyQuestionsOf(survey).map((q) => resultOf(q, answers.filter((a) => a.questionId === q.id), names, survey.anonymous));
  const enough = questions.filter((q) => q.kind === "TEXT" && (q.answers ?? 0) >= HR_SURVEY_SMALL_GROUP).map((q) => q.id);
  const nothing = questions.every((q) => (q.answers ?? 0) === 0);
  return { ...base, state: nothing ? "TOO_FEW" : "SHOWN", questions, aiQuestions: aiOn && stateOf(survey) === "CLOSED" ? enough : [] };
}

/** AI groups the answers to one question. Nothing is stored; the provider is the one chosen for HR data (hr-culture-ai.ts). */
export async function getHrSurveyThemes(actor: HrNewsActor, id: string, body: unknown): Promise<HrSurveyThemes> {
  const { questionId } = hrSurveyThemesSchema.parse(body);
  const { survey, answers } = await read(actor, id);
  const question = surveyQuestionsOf(survey).find((q) => q.id === questionId && q.kind === "TEXT");
  if (!question || answers === null || stateOf(survey) !== "CLOSED") throw surveyState("AI groups the answers once the survey has closed.");
  const people = await prisma.user.findMany({ where: { isAgent: false }, select: { name: true } });
  const texts = surveyTextsForAi(shuffled(answers.filter((a) => a.questionId === questionId).flatMap((a) => (a.text === null ? [] : [a.text]))), people.map((p) => p.name));
  if (texts.length < HR_SURVEY_SMALL_GROUP) throw surveyState("There are too few answers that may go to AI: at least five are needed. Read them here instead.");
  const themes = await groupSurveyTexts(question.text, texts, actor.id);
  return { themes: themes.map(({ title, detail }) => ({ title, detail })) };
}
