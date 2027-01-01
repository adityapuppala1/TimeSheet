/** Writing, publishing, extending and closing a survey. Its questions and whether it is anonymous are fixed once people can answer. */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HrSurvey, Prisma } from "@prisma/client";
import { HR_SURVEY_SMALL_GROUP, hrSurveyExtendSchema, hrSurveyInputSchema, hrSurveySaveSchema, hrVersionSchema, type HrSurveyBreakdown, type HrSurveyInput, type HrSurveyView } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrNewsActor, Tx } from "../hr-announcements/core.js";
import { assertHrAudience, countHrAudience, hrAudienceColumns, hrAudienceOf } from "../hr-audience.js";
import { removeRichTextTx, saveMediaTx } from "../hr-media/items.js";
import { saveTextTx } from "../hr-media/text.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertSurveyWriter, HR_SURVEY_ENTITY, lockSurvey, stateOf, surveyQuestionsOf, surveyState } from "./core.js";
import { tellSurvey } from "./sending.js";
import { getHrSurvey } from "./views.js";

const ownerOf = (id: string) => ({ kind: "SURVEY", id }) as const;
/** Media has rows of its own. */
type Columns = Omit<HrSurveyInput, "media">;
const columns = ({ audience, opensAt, closesAt, questions, ...rest }: Columns) => ({
  ...rest,
  questions: questions as unknown as Prisma.InputJsonArray,
  ...hrAudienceColumns(audience),
  opensAt: opensAt === null ? null : new Date(opensAt),
  closesAt: new Date(closesAt)
});
const inputOf = (row: HrSurvey): Columns => ({
  title: row.title,
  intro: row.intro,
  questions: surveyQuestionsOf(row),
  anonymous: row.anonymous,
  breakdown: row.breakdown as HrSurveyBreakdown,
  audience: hrAudienceOf(row),
  opensAt: row.opensAt?.toISOString() ?? null,
  closesAt: row.closesAt?.toISOString() ?? ""
});
/** By name only: the audit never holds what was written. */
const changedKeys = (before: Columns, after: Columns): string[] => (Object.keys(after) as (keyof Columns)[]).filter((k) => !isDeepStrictEqual(before[k], after[k]));
const audit = (tx: Tx, actor: HrNewsActor, what: string, id: string, metadata: object = {}) => auditTx(tx, actor.id, `hr.survey_${what}`, HR_SURVEY_ENTITY, id, metadata, ipOf(actor));

async function assertPublishable(s: Columns, now: Date): Promise<void> {
  if (new Date(s.closesAt) <= now) throw surveyState("It would have closed already. Choose a later end.");
  if (!s.anonymous) return;
  const people = await countHrAudience(s.audience);
  if (people < HR_SURVEY_SMALL_GROUP) throw new AppError(422, `An anonymous survey needs at least ${HR_SURVEY_SMALL_GROUP} people. Choose more people, or make it a survey with names.`, { code: "HR_SURVEY_TOO_FEW_PEOPLE" });
}

export async function createHrSurvey(actor: HrNewsActor, body: unknown): Promise<HrSurveyView> {
  assertSurveyWriter(actor);
  const { media, ...input } = hrSurveyInputSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    await assertHrAudience(tx, input.audience);
    await tx.hrSurvey.create({ data: { id, ...columns(input), createdById: actor.id }, select: { id: true } });
    await saveTextTx(tx, ownerOf(id), input.intro);
    await saveMediaTx(tx, actor.id, ownerOf(id), media);
    await audit(tx, actor, "created", id);
  });
  return getHrSurvey(actor, id);
}

/** While nobody can answer yet. */
export async function saveHrSurvey(actor: HrNewsActor, id: string, body: unknown): Promise<HrSurveyView> {
  assertSurveyWriter(actor);
  const { version, survey: given } = hrSurveySaveSchema.parse(body);
  const { media, ...survey } = given;
  await hrOrgTransaction(async (tx) => {
    const row = await lockSurvey(tx, id, version);
    const now = new Date();
    const state = stateOf(row, now);
    if (state === "OPEN" || state === "CLOSED") throw surveyState("People can answer this survey already, so it can't be changed. You can only keep it open longer, or close it.");
    const input = state === "SCHEDULED" ? { ...survey, opensAt: survey.opensAt ?? now.toISOString() } : survey;
    if (state === "SCHEDULED") await assertPublishable(input, now);
    const changed = changedKeys(inputOf(row), input);
    if (await saveMediaTx(tx, actor.id, ownerOf(id), media)) changed.push("media");
    if (changed.length === 0) return;
    if (changed.includes("intro")) await saveTextTx(tx, ownerOf(id), input.intro, row.intro);
    if (changed.includes("audience")) await assertHrAudience(tx, input.audience);
    await tx.hrSurvey.update({ where: { id }, data: { ...columns(input), version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await audit(tx, actor, "updated", id, { changed });
  });
  runInBackground(tellSurvey(id), "hr-surveys");
  return getHrSurvey(actor, id);
}

export async function publishHrSurvey(actor: HrNewsActor, id: string, body: unknown): Promise<HrSurveyView> {
  assertSurveyWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockSurvey(tx, id, version);
    const now = new Date();
    if (row.status !== "DRAFT") throw surveyState("This survey is already published.");
    await assertPublishable(inputOf(row), now);
    const opensAt = row.opensAt === null || row.opensAt < now ? now : row.opensAt;
    await tx.hrSurvey.update({ where: { id }, data: { status: "PUBLISHED", opensAt, publishedById: actor.id, version: row.version + 1 }, select: { id: true } });
    await audit(tx, actor, "published", id);
  });
  runInBackground(tellSurvey(id), "hr-surveys");
  return getHrSurvey(actor, id);
}

async function setEnd(actor: HrNewsActor, id: string, version: number, what: "extended" | "closed", endOf: (row: HrSurvey, now: Date) => Date): Promise<HrSurveyView> {
  await hrOrgTransaction(async (tx) => {
    const row = await lockSurvey(tx, id, version);
    const now = new Date();
    if (stateOf(row, now) !== "OPEN") throw surveyState("Only an open survey can be kept open longer or closed.");
    await tx.hrSurvey.update({ where: { id }, data: { closesAt: endOf(row, now), version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await audit(tx, actor, what, id);
  });
  return getHrSurvey(actor, id);
}
export async function extendHrSurvey(actor: HrNewsActor, id: string, body: unknown): Promise<HrSurveyView> {
  assertSurveyWriter(actor);
  const { version, closesAt } = hrSurveyExtendSchema.parse(body);
  const view = await setEnd(actor, id, version, "extended", (row) => {
    const later = new Date(closesAt);
    if (later <= row.closesAt!) throw surveyState("Choose a later end than the one it has.");
    return later;
  });
  // A run that was telling people stops at the change; this one goes on with the rest.
  runInBackground(tellSurvey(id), "hr-surveys");
  return view;
}
/** For good: a closed survey is never opened again, because two looks at its results would show what the answers in between were. */
export async function closeHrSurvey(actor: HrNewsActor, id: string, body: unknown): Promise<HrSurveyView> {
  assertSurveyWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  return setEnd(actor, id, version, "closed", (_row, now) => now);
}

/** Only while nobody can have answered it. */
export async function removeHrSurvey(actor: HrNewsActor, id: string, body: unknown): Promise<void> {
  assertSurveyWriter(actor);
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockSurvey(tx, id, version);
    const state = stateOf(row);
    if (state !== "DRAFT" && state !== "SCHEDULED") throw surveyState("Only a survey that has not opened can be deleted.");
    await tx.hrSurvey.delete({ where: { id }, select: { id: true } });
    await removeRichTextTx(tx, ownerOf(id));
    await audit(tx, actor, "deleted", id);
  });
}
