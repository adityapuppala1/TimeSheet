/** What HR sees of the surveys: the list, one of them, how many have answered (never who), and the results. */
import type { HrSurvey } from "@prisma/client";
import { HR_SURVEY_SMALL_GROUP, hrTagQuerySchema, hrTagsOf, type HrSurveyBreakdown, type HrSurveyList, type HrSurveyRow, type HrSurveyView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrNewsActor } from "../hr-announcements/core.js";
import { hrAudienceOf, hrAudienceTest, hrAudienceViews, loadHrAudience, type HrAudienceDirectory } from "../hr-audience.js";
import { ownersWithTag, richTextEdits } from "../hr-media/text.js";
import { assertSurveyWriter, stateOf, surveyNotFound, surveyPeople, surveyQuestionsOf, surveyState } from "./core.js";
import { remindSurveyNow } from "./sending.js";

interface Tally {
  asked: number;
  answered: number;
}
async function tallies(ids: readonly string[]): Promise<Map<string, Tally>> {
  const found = await prisma.hrSurveyInvite.groupBy({ by: ["surveyId", "answered"], where: { surveyId: { in: [...ids] } }, _count: { _all: true } });
  const all = new Map<string, Tally>();
  for (const row of found) {
    const t = all.get(row.surveyId) ?? { asked: 0, answered: 0 };
    all.set(row.surveyId, { asked: t.asked + row._count._all, answered: t.answered + (row.answered ? row._count._all : 0) });
  }
  return all;
}
/** Fixed once an anonymous survey is settled (settle.ts). Until then the number is not exact: somebody could watch it go up. */
function countsOf(s: HrSurvey, directory: HrAudienceDirectory, { asked, answered }: Tally): HrSurveyRow["counts"] {
  if (s.anonymous && s.settledAt !== null) return { people: asked, answered };
  const audience = directory.people.filter(hrAudienceTest(hrAudienceOf(s), directory)).length;
  if (!s.anonymous) return { people: surveyPeople(audience, answered), answered };
  const said = answered - (answered % HR_SURVEY_SMALL_GROUP);
  return said === 0 ? { people: surveyPeople(audience, 0), answered: null } : { people: surveyPeople(audience, said), answered: said, atLeast: true };
}
export async function surveyRows(list: readonly HrSurvey[]): Promise<HrSurveyRow[]> {
  const now = new Date();
  const [directory, audiences, tally] = await Promise.all([
    loadHrAudience(prisma),
    hrAudienceViews(prisma, list.map(hrAudienceOf)),
    tallies(list.map((s) => s.id))
  ]);
  return list.map((s, i) => {
    const state = stateOf(s, now);
    return {
      id: s.id,
      version: s.version,
      title: s.title,
      state,
      anonymous: s.anonymous,
      audience: audiences[i]!,
      opensAt: s.opensAt?.toISOString() ?? null,
      closesAt: s.closesAt?.toISOString() ?? null,
      questions: surveyQuestionsOf(s).length,
      counts: state === "OPEN" || state === "CLOSED" ? countsOf(s, directory, tally.get(s.id) ?? { asked: 0, answered: 0 }) : null,
      tags: hrTagsOf(s.intro)
    };
  });
}

export async function listHrSurveys(actor: HrNewsActor, query: unknown = {}): Promise<HrSurveyList> {
  assertSurveyWriter(actor);
  const { tag } = hrTagQuerySchema.parse(query);
  const where = tag ? { id: { in: await ownersWithTag("SURVEY", tag) } } : {};
  return { items: await surveyRows(await prisma.hrSurvey.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 })), can: { write: true } };
}

export async function getHrSurvey(actor: HrNewsActor, id: string): Promise<HrSurveyView> {
  assertSurveyWriter(actor);
  const s = await prisma.hrSurvey.findUnique({ where: { id } });
  if (!s) throw surveyNotFound();
  const [[found], directory] = await Promise.all([surveyRows([s]), loadHrAudience(prisma)]);
  const row = found!;
  const audience = new Set(directory.people.filter(hrAudienceTest(hrAudienceOf(s), directory)).map((p) => p.id));
  const rich = await richTextEdits("SURVEY", [{ id, text: s.intro }], (userId) => audience.has(userId));
  const { state } = row;
  const before = state === "DRAFT" || state === "SCHEDULED";
  return {
    ...row,
    ...rich.get(id)!,
    intro: s.intro,
    questions: surveyQuestionsOf(s),
    breakdown: s.breakdown as HrSurveyBreakdown,
    can: { edit: before, publish: state === "DRAFT", close: state === "OPEN", extend: state === "OPEN", remove: before, remind: state === "OPEN" }
  };
}

export async function remindHrSurvey(actor: HrNewsActor, id: string): Promise<{ reminded: number | null }> {
  assertSurveyWriter(actor);
  const s = await prisma.hrSurvey.findUnique({ where: { id } });
  if (!s) throw surveyNotFound();
  if (stateOf(s) !== "OPEN") throw surveyState("Only an open survey can have a reminder.");
  const reminded = await remindSurveyNow(s);
  // How many have not answered is how many have, so an anonymous survey does not say it.
  return { reminded: s.anonymous ? null : reminded };
}
