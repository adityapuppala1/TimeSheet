/**
 * Who hears about a survey: each person once, then reminders to those who have not answered. Claimed before it is sent, and given back when
 * it did not go out. Before each person the survey is read again: one that was changed or has closed stops the run (a change starts its own).
 */
import type { HrSurvey } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import type { Tx } from "../hr-announcements/core.js";
import { hrAudienceOf, hrAudienceTest, loadHrAudience, type HrAudienceDirectory, type HrAudiencePerson } from "../hr-audience.js";
import { claimMention, giveMentionBack, MENTIONED_TOO, tellMentioned } from "../hr-media/telling.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { deliverHrNotice } from "../hr-notice.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { openSurveys, surveyLink, surveyState } from "./core.js";

const DAY = 86_400_000;
const audienceOf = (s: HrSurvey, directory: HrAudienceDirectory) => directory.people.filter(hrAudienceTest(hrAudienceOf(s), directory));

const send = (s: HrSurvey, person: HrAudiencePerson, title: string, body: string) => deliverHrNotice("hr.survey", person, { title, body, link: surveyLink(s.id), email: true });

/** The one the run started with, unchanged and still open. `now` may be ahead in a test; a long run must not trust the time it began. */
async function isCurrent(db: Tx, s: HrSurvey, now: Date): Promise<boolean> {
  const at = new Date(Math.max(now.getTime(), Date.now()));
  return (await db.hrSurvey.count({ where: { AND: [{ id: s.id, version: s.version, settledAt: null }, openSurveys(at)] } })) > 0;
}
/** Under the lock of the survey, so nobody is added to a list that was settled in between. null: stop. */
const claimTold = (s: HrSurvey, userId: string, now: Date): Promise<boolean | null> =>
  hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrSurvey\` WHERE id = ${s.id} LOCK IN SHARE MODE`;
    if (!(await isCurrent(tx, s, now))) return null;
    await tx.hrSurveyInvite.createMany({ data: [{ surveyId: s.id, userId }], skipDuplicates: true });
    return (await tx.hrSurveyInvite.updateMany({ where: { surveyId: s.id, userId, told: false }, data: { told: true } })).count === 1;
  });

async function tellNew(s: HrSurvey, people: readonly HrAudiencePerson[], now: Date): Promise<number> {
  const told = new Set((await prisma.hrSurveyInvite.findMany({ where: { surveyId: s.id, OR: [{ told: true }, { answered: true }] }, select: { userId: true } })).map((r) => r.userId));
  const kind = s.anonymous ? "It is anonymous." : "HR sees your name next to your answers.";
  let sent = 0;
  for (const person of people) {
    if (told.has(person.id)) continue;
    const claimed = await claimTold(s, person.id, now);
    if (claimed === null) return sent;
    if (!claimed) continue;
    const named = await claimMention("SURVEY", [s.id], person.id);
    if (await send(s, person, `A survey for you: ${s.title}`, `HR asks for your answers to "${s.title}". ${kind} Open Surveys to answer.${named ? MENTIONED_TOO : ""}`)) {
      sent += 1;
      continue;
    }
    await prisma.hrSurveyInvite.updateMany({ where: { surveyId: s.id, userId: person.id }, data: { told: false } });
    if (named) await giveMentionBack("SURVEY", [s.id], person.id);
  }
  return sent;
}
/** Whoever heard of it before the introduction named them: in the app only, and the same whether or not they have answered. */
const tellNamed = (s: HrSurvey, people: readonly HrAudiencePerson[], now: Date): Promise<number> =>
  tellMentioned("SURVEY", [s.id], people, { category: "hr.survey", title: `You are mentioned: ${s.title}`, body: `The survey "${s.title}" mentions you. Open Surveys to see it.`, link: surveyLink(s.id) }, () => isCurrent(prisma, s, now));
const tellAll = async (s: HrSurvey, people: readonly HrAudiencePerson[], now: Date): Promise<number> => (await tellNew(s, people, now)) + (await tellNamed(s, people, now));

/** One round of reminders. The count on the survey is the claim, so two runs at once send one. */
async function remind(s: HrSurvey, people: readonly HrAudiencePerson[], now: Date): Promise<number> {
  const { count } = await prisma.hrSurvey.updateMany({ where: { id: s.id, reminders: s.reminders }, data: { reminders: { increment: 1 }, remindedAt: now } });
  if (count === 0) return 0;
  let sent = 0;
  for (const person of people) {
    if (!(await isCurrent(prisma, s, now))) return sent;
    // Read for each person: somebody may answer while the others are told.
    const waits = await prisma.hrSurveyInvite.count({ where: { surveyId: s.id, userId: person.id, told: true, answered: false } });
    if (waits > 0 && (await send(s, person, `Still open: ${s.title}`, `You have not answered "${s.title}" yet. Open Surveys to answer.`))) sent += 1;
  }
  return sent;
}

/** Right after publishing, or after a change. */
export async function tellSurvey(id: string, now: Date = new Date()): Promise<number> {
  const s = await prisma.hrSurvey.findFirst({ where: { AND: [{ id }, openSurveys(now)] } });
  return s ? tellAll(s, audienceOf(s, await loadHrAudience(prisma)), now) : 0;
}

const lastWord = (s: HrSurvey) => s.remindedAt ?? s.opensAt!;
/** HR's own reminder, at most once a day for a survey. */
export async function remindSurveyNow(s: HrSurvey, now: Date = new Date()): Promise<number> {
  if (lastWord(s).getTime() > now.getTime() - DAY) throw surveyState("People heard about this survey less than a day ago. Try again tomorrow.");
  return remind(s, audienceOf(s, await loadHrAudience(prisma)), now);
}

/** The worker's round: open ones reach newcomers, and reminders go out as set. */
export async function runHrSurveys(now: Date = new Date()): Promise<number> {
  const open = await prisma.hrSurvey.findMany({ where: openSurveys(now) });
  if (open.length === 0) return 0;
  const [directory, { remindEveryDays, remindTimes }] = await Promise.all([loadHrAudience(prisma), getHrModuleSettings("surveys")]);
  let sent = 0;
  for (const s of open) {
    const people = audienceOf(s, directory);
    if (s.reminders < remindTimes && lastWord(s).getTime() <= now.getTime() - remindEveryDays * DAY) sent += await remind(s, people, now);
    sent += await tellAll(s, people, now);
  }
  return sent;
}
