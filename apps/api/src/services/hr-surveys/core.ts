/** What the survey services share: the row under its lock, its questions, and which surveys are open. */
import type { HrSurvey, Prisma } from "@prisma/client";
import { hrSurveyStateOf, type HrSurveyQuestion, type HrSurveyState } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { assertHrWriter, type HrNewsActor, type Tx } from "../hr-announcements/core.js";

export const HR_SURVEY_ENTITY = "HrSurvey";
/** Stands for "no department" or "no site" where a group is sealed. As long as an id, so the length of the sealed text says nothing. */
export const HR_SURVEY_NO_GROUP = "00000000-0000-0000-0000-000000000000";

export const surveyNotFound = () => new AppError(404, "This survey was not found.", { code: "HR_SURVEY_NOT_FOUND" });
export const surveyChanged = () => new AppError(409, "Somebody else changed this survey. Reload it, then try again.", { code: "HR_SURVEY_CHANGED" });
export const surveyState = (message: string) => new AppError(409, message, { code: "HR_SURVEY_STATE" });
export const assertSurveyWriter = (actor: HrNewsActor) => assertHrWriter(actor, "Only HR can run surveys.");

/** Only the services write this column, through the shared schema. */
export const surveyQuestionsOf = (s: Pick<HrSurvey, "questions">) => s.questions as unknown as HrSurveyQuestion[];
export const stateOf = (s: HrSurvey, now: Date = new Date()): HrSurveyState => hrSurveyStateOf(s, now);

export const surveyLink = (id: string) => `/app/surveys?open=${id}`;
/** The people a survey is for, as a number. Somebody who leaves is one fewer whether or not they answered, so it gives nothing away. */
export const surveyPeople = (audience: number, answered: number): number => Math.max(audience, answered);

export async function lockSurvey(tx: Tx, id: string, seen?: number): Promise<HrSurvey> {
  await tx.$queryRaw`SELECT id FROM \`HrSurvey\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrSurvey.findUnique({ where: { id } });
  if (!row) throw surveyNotFound();
  if (seen !== undefined && row.version !== seen) throw surveyChanged();
  return row;
}

export const openSurveys = (now: Date) => ({ status: "PUBLISHED", opensAt: { lte: now }, closesAt: { gt: now } }) as const satisfies Prisma.HrSurveyWhereInput;
