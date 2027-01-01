/**
 * What a person sees of the surveys, and sending the answers.
 *
 * ANONYMOUS: the answers are written as sealed rows of their own (sealed.ts), with random ids and nothing that names or joins them, in the
 * same transaction that marks the person as having answered. Nothing else is written: no audit entry, no time, no change to the survey. The route has no
 * line in the access log and no row in request telemetry (utils/log-redact.ts). Never add one of those here.
 */
import { randomUUID } from "node:crypto";
import type { HrSurvey } from "@prisma/client";
import { hrSurveyAnswersSchema, hrSurveyProblems, hrTagKey, hrTagQuerySchema, hrTagsOf, type HrMySurveys, type HrSurveyAnswerItem } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrAudienceOf, hrAudienceTest, loadHrAudiencePerson, type HrAudiencePerson } from "../hr-audience.js";
import { richTexts } from "../hr-media/text.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { assertHrKeysReady, sealHrText } from "../hr-support/seal.js";
import { HR_SURVEY_NO_GROUP, openSurveys, stateOf, surveyChanged, surveyNotFound, surveyQuestionsOf, surveyState } from "./core.js";
import { sealedAnswerRows } from "./sealed.js";

async function openFor(userId: string, ids?: readonly string[]): Promise<{ person: HrAudiencePerson | null; surveys: HrSurvey[] }> {
  const [{ person, directory }, open] = await Promise.all([
    loadHrAudiencePerson(prisma, userId),
    prisma.hrSurvey.findMany({ where: { AND: [openSurveys(new Date()), ids ? { id: { in: [...ids] } } : {}] }, orderBy: [{ closesAt: "asc" }, { id: "asc" }] })
  ]);
  return { person, surveys: person === null ? [] : open.filter((s) => hrAudienceTest(hrAudienceOf(s), directory)(person)) };
}

/** Whether one of these is open for them now: who may open its pictures and videos. NOTHING IS WRITTEN: that somebody looked would be one more thing about them. */
export const maySeeSurvey = async (userId: string, ids: readonly string[]): Promise<boolean> => (await openFor(userId, ids)).surveys.length > 0;

export async function getMyHrSurveys(userId: string, query: unknown = {}): Promise<HrMySurveys> {
  const { tag } = hrTagQuerySchema.parse(query);
  const { surveys } = await openFor(userId);
  const done = await prisma.hrSurveyInvite.findMany({ where: { userId, answered: true, surveyId: { in: surveys.map((s) => s.id) } }, select: { surveyId: true } });
  const answered = new Set(done.map((d) => d.surveyId));
  const rich = await richTexts("SURVEY", surveys.map((s) => ({ id: s.id, text: s.intro })), "MINE");
  const items = surveys.map((s) => ({ id: s.id, title: s.title, intro: s.intro, ...rich.get(s.id)!, anonymous: s.anonymous, closesAt: s.closesAt!.toISOString(), questions: surveyQuestionsOf(s), answered: answered.has(s.id) }));
  const shown = tag ? surveys.filter((s) => hrTagsOf(s.intro).includes(hrTagKey(tag))).map((s) => s.id) : null;
  return { items: shown ? items.filter((i) => shown.includes(i.id)) : items, waiting: items.filter((i) => !i.answered).length };
}

const said = (a: HrSurveyAnswerItem) => a.value !== null || a.text !== "";

function groupOf(survey: HrSurvey, person: HrAudiencePerson): string | null {
  if (survey.breakdown === "NONE") return null;
  return (survey.breakdown === "SITE" ? person.siteId : person.departmentId) ?? HR_SURVEY_NO_GROUP;
}

export async function answerHrSurvey(userId: string, id: string, body: unknown): Promise<HrMySurveys> {
  const { anonymous, answers } = hrSurveyAnswersSchema.parse(body);
  const { person, surveys } = await openFor(userId);
  const survey = surveys.find((s) => s.id === id);
  // The same answer for one that is closed, not for them, or does not exist.
  if (!survey || !person) throw surveyNotFound();
  if (survey.anonymous !== anonymous) throw surveyState("This survey changed while it was open here. Reload the page and read it again.");
  const questions = surveyQuestionsOf(survey);
  const known = new Map(questions.map((q) => [q.id, q]));
  const [problem] = hrSurveyProblems(questions, answers);
  if (problem || !answers.every((a) => known.has(a.questionId)) || new Set(answers.map((a) => a.questionId)).size !== answers.length) {
    throw new AppError(422, problem?.message ?? "Reload the page and try again.", { code: "HR_SURVEY_ANSWER_INVALID" });
  }
  // A text question holds words and nothing else; the others a choice and nothing else.
  const given = answers.map((a) => (known.get(a.questionId)?.kind === "TEXT" ? { ...a, value: null } : { ...a, text: "" })).filter(said);
  assertHrKeysReady();
  await hrOrgTransaction(async (tx) => {
    // Shared with other answers, and it keeps the survey from being closed or settled in between.
    await tx.$queryRaw`SELECT id FROM \`HrSurvey\` WHERE id = ${id} LOCK IN SHARE MODE`;
    const now = await tx.hrSurvey.findUnique({ where: { id } });
    if (!now || now.settledAt !== null || stateOf(now) !== "OPEN") throw surveyState("This survey has closed.");
    // The questions and the promise checked above are the ones of this version, and of no other.
    if (now.version !== survey.version) throw surveyChanged();
    await tx.hrSurveyInvite.createMany({ data: [{ surveyId: id, userId }], skipDuplicates: true });
    const { count } = await tx.hrSurveyInvite.updateMany({ where: { surveyId: id, userId, answered: false }, data: { answered: true } });
    if (count !== 1) throw surveyState("You have answered this survey already.");
    if (survey.anonymous) {
      await tx.hrSurveyAnswer.createMany({ data: sealedAnswerRows(id, questions, groupOf(survey, person), given) });
      return;
    }
    const rowId = randomUUID();
    await tx.hrSurveyNamedAnswer.create({ data: { id: rowId, surveyId: id, userId, answersEnc: sealHrText("HrSurveyNamedAnswer", rowId, "answers", JSON.stringify(given)) }, select: { id: true } });
  });
  return getMyHrSurveys(userId);
}
