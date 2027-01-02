/**
 * "Closes soon", once, for a survey somebody has not answered and an announcement they have not confirmed. Both have reminders of their own (hr-surveys/sending.ts,
 * hr-announcements/sending.ts): this one fills only the gap at the end, when none of those comes any more. In the app and by push; the others also send emails.
 *
 * Training has its own reminder before the day. A policy has no last day.
 */
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { zonedParts } from "../../utils/recipient-time.js";
import { hrAudienceOf, hrAudienceTest, loadHrAudience } from "../hr-audience.js";
import { liveAnnouncements } from "../hr-announcements/core.js";
import { announcementLink } from "../hr-announcements/sending.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { openSurveys, surveyLink } from "../hr-surveys/core.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { deliverNews } from "./deliver.js";
import type { NewsPerson } from "./people.js";

const DAY_MS = 86_400_000;
/** Wide enough to hold one morning for everybody. */
const SOON_MS = 36 * 3_600_000;

/** The regular reminders go out once an hour, so one that is due in the last hour can come too late. */
const REMINDER_ROUND_MS = 3_600_000;

/** No other reminder comes before it closes, and the last word is not from just now. */
export function isLastChance(at: { lastWord: Date; sent: number; closes: Date; now: Date }, rule: { everyDays: number; times: number }): boolean {
  const next = at.sent < rule.times ? at.lastWord.getTime() + rule.everyDays * DAY_MS : Infinity;
  return next + REMINDER_ROUND_MS >= at.closes.getTime() && at.lastWord.getTime() <= at.now.getTime() - DAY_MS;
}

const longDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
/** The day it closes where this person is. */
const dayFor = (person: NewsPerson, closes: Date): string => longDay(zonedParts(closes, person.timezone, serverTimezone).dateKey);

type Due = ReadonlyMap<string, NewsPerson>;

/** Who had a notice about it less than a day ago: somebody who was asked late, for one. */
async function toldLately(link: string, now: Date): Promise<Set<string>> {
  const rows = await prisma.notification.findMany({ where: { category: "hr.survey", link, createdAt: { gt: new Date(now.getTime() - DAY_MS) } }, select: { userId: true }, distinct: ["userId"] });
  return new Set(rows.map((r) => r.userId));
}

export async function tellClosingSurveys(due: Due, now: Date): Promise<number> {
  if (!(await isHrmsModuleOn("surveys"))) return 0;
  const open = await prisma.hrSurvey.findMany({ where: { AND: [openSurveys(now), { closesAt: { lte: new Date(now.getTime() + SOON_MS) }, settledAt: null }] } });
  if (open.length === 0) return 0;
  const [directory, rule] = await Promise.all([loadHrAudience(prisma), getHrModuleSettings("surveys")]);
  let sent = 0;
  for (const s of open) {
    if (!isLastChance({ lastWord: s.remindedAt ?? s.opensAt!, sent: s.reminders, closes: s.closesAt!, now }, { everyDays: rule.remindEveryDays, times: rule.remindTimes })) continue;
    const meant = new Set(directory.people.filter(hrAudienceTest(hrAudienceOf(s), directory)).map((p) => p.id));
    const waiting = await prisma.hrSurveyInvite.findMany({ where: { surveyId: s.id, told: true, answered: false }, select: { userId: true } });
    const lately = await toldLately(surveyLink(s.id), now);
    const notices = waiting.filter((w) => meant.has(w.userId) && due.has(w.userId) && !lately.has(w.userId)).map(({ userId }) => ({ userId, about: [s.id], words: () => ({ title: `Closes soon: ${s.title}`, body: `"${s.title}" closes on ${dayFor(due.get(userId)!, s.closesAt!)}. You have not answered it yet. Open Surveys to answer.` }) }));
    sent += await deliverNews({ kind: "SURVEY", category: "hr.survey", link: surveyLink(s.id), notices });
  }
  return sent;
}

export async function tellClosingAnnouncements(due: Due, now: Date): Promise<number> {
  if (!(await isHrmsModuleOn("announcements"))) return 0;
  const live = await prisma.hrAnnouncement.findMany({ where: { AND: [liveAnnouncements(now), { needsConfirm: true, expiresAt: { lte: new Date(now.getTime() + SOON_MS) } }] } });
  if (live.length === 0) return 0;
  const [directory, rule] = await Promise.all([loadHrAudience(prisma), getHrModuleSettings("announcements")]);
  let sent = 0;
  for (const a of live) {
    const meant = new Set(directory.people.filter(hrAudienceTest(hrAudienceOf(a), directory)).map((p) => p.id));
    const receipts = await prisma.hrAnnouncementReceipt.findMany({ where: { announcementId: a.id, toldAt: { not: null }, OR: [{ confirmedRound: null }, { confirmedRound: { lt: a.confirmRound } }] }, select: { userId: true, toldAt: true, remindedAt: true, reminders: true } });
    const waiting = receipts.filter((r) => meant.has(r.userId) && due.has(r.userId) && isLastChance({ lastWord: r.remindedAt ?? r.toldAt!, sent: r.reminders, closes: a.expiresAt!, now }, { everyDays: rule.remindAfterDays, times: rule.remindTimes }));
    const notices = waiting.map(({ userId }) => ({ userId, about: [a.id], words: () => ({ title: `Please confirm soon: ${a.title}`, body: `"${a.title}" can be read and confirmed until ${dayFor(due.get(userId)!, a.expiresAt!)}. Open Announcements to do it.` }) }));
    sent += await deliverNews({ kind: "ANNOUNCEMENT", category: "hr.announcement", link: announcementLink(a.id), notices });
  }
  return sent;
}
