/**
 * Who hears about an announcement: each person once for each text, then the reminders to confirm. Every message is claimed on the receipt
 * before it is sent, so a second run or a second server sends nothing twice, and a claim whose message did not go out is given back.
 * Before each person the announcement is read again: one that was changed, withdrawn or has ended stops the run (a change starts its own).
 * The mail names the title; the text is on the page, where
 * reading it counts.
 */
import type { HrAnnouncement } from "@prisma/client";
import { HR_MEDIA_EMAIL_NOTE } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrAudienceOf, hrAudienceTest, loadHrAudience, type HrAudienceDirectory, type HrAudiencePerson } from "../hr-audience.js";
import { hasMedia } from "../hr-media/items.js";
import { claimMention, giveMentionBack, MENTIONED_TOO, tellMentioned } from "../hr-media/telling.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { clearHrNotices, deliverHrNotice, hrNoticeReaders } from "../hr-notice.js";
import { liveAnnouncements } from "./core.js";

const DAY = 86_400_000;
/** Somebody who joins later finds old news on the page, but gets no message about it, unless they have to confirm it. */
const NEWS_FOR_NEWCOMERS_MS = 7 * DAY;

export const announcementLink = (id: string) => `/app/announcements?open=${id}`;

/** The one the run started with, unchanged and still shown. `now` may be ahead in a test; a long run must not trust the time it began. */
async function isCurrent(a: HrAnnouncement, now: Date): Promise<boolean> {
  const at = new Date(Math.max(now.getTime(), Date.now()));
  return (await prisma.hrAnnouncement.count({ where: { AND: [{ id: a.id, version: a.version }, liveAnnouncements(at)] } })) > 0;
}
/** Takes the notice from everybody who may not see the announcement now: withdrawn, or no longer meant for them. */
export async function clearAnnouncementNotices(id: string, now: Date = new Date()): Promise<void> {
  const a = await prisma.hrAnnouncement.findFirst({ where: { AND: [{ id }, liveAnnouncements(now)] } });
  if (!a) return clearHrNotices("hr.announcement", announcementLink(id));
  const meant = new Set(audienceOf(a, await loadHrAudience(prisma)).map((p) => p.id));
  const others = (await hrNoticeReaders("hr.announcement", announcementLink(id))).filter((userId) => !meant.has(userId));
  if (others.length > 0) await clearHrNotices("hr.announcement", announcementLink(id), others);
}
/** True when it reached them. A change that came while it was on its way is put right at once. */
async function deliver(a: HrAnnouncement, person: HrAudiencePerson, text: { title: string; body: string }, now: Date): Promise<boolean> {
  const emailNote = a.sendEmail && (await hasMedia({ kind: "ANNOUNCEMENT", id: a.id })) ? HR_MEDIA_EMAIL_NOTE : undefined;
  if (!(await deliverHrNotice("hr.announcement", person, { ...text, link: announcementLink(a.id), email: a.sendEmail, emailNote }))) return false;
  if (!(await isCurrent(a, now))) await clearAnnouncementNotices(a.id, now);
  return true;
}

function newsText(a: HrAnnouncement, again: boolean, named: boolean): { title: string; body: string } {
  const { title, body } = plainNews(a, again);
  return { title, body: named ? `${body}${MENTIONED_TOO}` : body };
}
function plainNews(a: HrAnnouncement, again: boolean): { title: string; body: string } {
  if (again) return { title: `Changed: ${a.title}`, body: `HR changed "${a.title}". Open Announcements, read it again and confirm it.` };
  const ask = a.needsConfirm ? " HR asks you to confirm that you have read it." : "";
  return { title: `News from HR: ${a.title}`, body: `HR published "${a.title}". Open Announcements to read it.${ask}` };
}

async function claimTold(a: HrAnnouncement, userId: string, now: Date): Promise<boolean> {
  await prisma.hrAnnouncementReceipt.createMany({ data: [{ announcementId: a.id, userId }], skipDuplicates: true });
  const { count } = await prisma.hrAnnouncementReceipt.updateMany({ where: { announcementId: a.id, userId, toldAt: null }, data: { toldAt: now } });
  return count === 1;
}

async function tellNew(a: HrAnnouncement, people: readonly HrAudiencePerson[], now: Date): Promise<number> {
  if (!a.needsConfirm && a.publishAt!.getTime() < now.getTime() - NEWS_FOR_NEWCOMERS_MS) return 0;
  const receipts = await prisma.hrAnnouncementReceipt.findMany({ where: { announcementId: a.id }, select: { userId: true, toldAt: true, confirmedRound: true } });
  const of = new Map(receipts.map((r) => [r.userId, r]));
  let sent = 0;
  for (const person of people) {
    const receipt = of.get(person.id);
    if (receipt?.toldAt) continue;
    if (!(await isCurrent(a, now))) return sent;
    if (!(await claimTold(a, person.id, now))) continue;
    const named = await claimMention("ANNOUNCEMENT", [a.id], person.id);
    if (await deliver(a, person, newsText(a, a.confirmRound > 1 && Boolean(receipt?.confirmedRound), named), now)) {
      sent += 1;
      continue;
    }
    await prisma.hrAnnouncementReceipt.updateMany({ where: { announcementId: a.id, userId: person.id, toldAt: now }, data: { toldAt: null } });
    if (named) await giveMentionBack("ANNOUNCEMENT", [a.id], person.id);
  }
  return sent;
}
/** Whoever had the news before the text named them: in the app only. */
const tellNamed = (a: HrAnnouncement, people: readonly HrAudiencePerson[], now: Date): Promise<number> =>
  tellMentioned("ANNOUNCEMENT", [a.id], people, { category: "hr.announcement", title: `You are mentioned: ${a.title}`, body: `"${a.title}" from HR mentions you. Open Announcements to read it.`, link: announcementLink(a.id) }, () => isCurrent(a, now));
const tellAll = async (a: HrAnnouncement, people: readonly HrAudiencePerson[], now: Date): Promise<number> => (await tellNew(a, people, now)) + (await tellNamed(a, people, now));

/** `after`: how long since the last message. `times` null: HR asked for it by hand, which counts as one, but is not held back by the limit. */
async function remind(a: HrAnnouncement, people: readonly HrAudiencePerson[], now: Date, rule: { after: number; times: number | null }): Promise<number> {
  const before = new Date(now.getTime() - rule.after);
  const waiting = await prisma.hrAnnouncementReceipt.findMany({
    where: { announcementId: a.id, toldAt: { lte: before }, ...(rule.times === null ? {} : { reminders: { lt: rule.times } }), AND: [{ OR: [{ remindedAt: null }, { remindedAt: { lte: before } }] }, { OR: [{ confirmedRound: null }, { confirmedRound: { lt: a.confirmRound } }] }] }
  });
  const byId = new Map(people.map((p) => [p.id, p]));
  let sent = 0;
  for (const r of waiting) {
    const person = byId.get(r.userId);
    if (!person) continue;
    if (!(await isCurrent(a, now))) return sent;
    const { count } = await prisma.hrAnnouncementReceipt.updateMany({ where: { announcementId: a.id, userId: r.userId, reminders: r.reminders }, data: { remindedAt: now, reminders: { increment: 1 } } });
    if (count === 0) continue;
    const text = { title: `Please confirm: ${a.title}`, body: `HR waits for you to confirm that you have read "${a.title}". Open Announcements to do it.` };
    if (await deliver(a, person, text, now)) sent += 1;
    else await prisma.hrAnnouncementReceipt.updateMany({ where: { announcementId: a.id, userId: r.userId, remindedAt: now }, data: { remindedAt: r.remindedAt, reminders: r.reminders } });
  }
  return sent;
}

const audienceOf = (a: HrAnnouncement, directory: HrAudienceDirectory) => directory.people.filter(hrAudienceTest(hrAudienceOf(a), directory));

/** Right after publishing, or after a change. */
export async function tellAnnouncement(id: string, now: Date = new Date()): Promise<number> {
  const a = await prisma.hrAnnouncement.findFirst({ where: { AND: [{ id }, liveAnnouncements(now)] } });
  return a ? tellAll(a, audienceOf(a, await loadHrAudience(prisma)), now) : 0;
}

/** HR's own reminder: at most once a day for each person. */
export async function remindAnnouncementNow(a: HrAnnouncement, now: Date = new Date()): Promise<number> {
  return remind(a, audienceOf(a, await loadHrAudience(prisma)), now, { after: DAY, times: null });
}

/** The worker's round: scheduled ones that started, newcomers and movers, and reminders. */
export async function runHrAnnouncements(now: Date = new Date()): Promise<number> {
  const live = await prisma.hrAnnouncement.findMany({ where: liveAnnouncements(now) });
  if (live.length === 0) return 0;
  const [directory, settings] = await Promise.all([loadHrAudience(prisma), getHrModuleSettings("announcements")]);
  let sent = 0;
  for (const a of live) {
    const people = audienceOf(a, directory);
    sent += await tellAll(a, people, now);
    if (a.needsConfirm && settings.remindTimes > 0) sent += await remind(a, people, now, { after: settings.remindAfterDays * DAY, times: settings.remindTimes });
  }
  return sent;
}
