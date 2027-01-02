/**
 * Writes notices so that each person is told each piece of news ONCE: also when two servers do it, when a server stops in the middle and starts again, and
 * when somebody's time zone changes. The row that says so (`CompanyNewsSent`) and the notice are written in one transaction: both are there, or neither.
 *
 * NEVER AN EMAIL. Nothing here goes through dispatchNotification or the mail service, also for a category that has emails elsewhere.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { keepReachable } from "../module-access.service.js";
import type { NotificationCategory } from "../notify.service.js";
import { tellPush } from "../push/hook.js";

export type NewsKind = "OWN_DAY" | "TEAM_DAY" | "COLLEAGUE" | "HOLIDAY" | "SURVEY" | "ANNOUNCEMENT";
export interface NewsNotice {
  userId: string;
  /** What it tells. Of these, the ones this person has not heard are given to `words`; none left: no notice. */
  about: string[];
  words: (fresh: readonly string[]) => { title: string; body: string };
}
export interface News {
  kind: NewsKind;
  category: NotificationCategory;
  link: string;
  notices: NewsNotice[];
}

const AT_ONCE = 200;
const TITLE_CHARS = 191;
/** Longer than any of this is news: a colleague for a week, a day for a day. */
export const KEPT_DAYS = 40;
const pair = (about: string, userId: string) => `${about} ${userId}`;

async function write({ kind, category, link }: News, notices: readonly NewsNotice[]): Promise<number> {
  const runId = randomUUID();
  const claims = notices.flatMap((n) => n.about.map((about) => ({ kind, about, userId: n.userId, runId })));
  const written = await prisma.$transaction(async (tx) => {
    // Another server that is writing the same is waited for, and its rows are then not ours.
    await tx.companyNewsSent.createMany({ data: claims, skipDuplicates: true });
    const ours = await tx.companyNewsSent.findMany({ where: { kind, about: { in: [...new Set(claims.map((c) => c.about))] }, userId: { in: notices.map((n) => n.userId) }, runId }, select: { about: true, userId: true } });
    const mine = new Set(ours.map((c) => pair(c.about, c.userId)));
    const rows = notices.flatMap((n) => {
      const fresh = n.about.filter((about) => mine.has(pair(about, n.userId)));
      if (fresh.length === 0) return [];
      const { title, body } = n.words(fresh);
      return [{ id: randomUUID(), userId: n.userId, title: title.slice(0, TITLE_CHARS), body, category, link }];
    });
    if (rows.length > 0) await tx.notification.createMany({ data: rows });
    return rows;
  });
  if (written.length > 0) tellPush({ kind: "notices", category, notices: written.map(({ id, userId }) => ({ id, userId, link })) });
  return written.length;
}

/** One that can't be written stops nobody else: the group is then written one by one, and what still fails is tried again in the next round. */
async function writeGroup(news: News, group: readonly NewsNotice[]): Promise<number> {
  try {
    return await write(news, group);
  } catch (error) {
    if (group.length === 1) {
      console.error(`[company-news] ${news.kind}: one notice failed: ${errorCodeOf(error)}`);
      return 0;
    }
  }
  let sent = 0;
  for (const notice of group) sent += await writeGroup(news, [notice]);
  return sent;
}

/** How many people were told. */
export async function deliverNews(news: News): Promise<number> {
  const about = [...new Set(news.notices.flatMap((n) => n.about))];
  if (about.length === 0) return 0;
  // Asked first, because in all rounds but one of the day everybody has heard it.
  const told = new Set((await prisma.companyNewsSent.findMany({ where: { kind: news.kind, about: { in: about } }, select: { about: true, userId: true } })).map((c) => pair(c.about, c.userId)));
  const open = news.notices.map((n) => ({ ...n, about: n.about.filter((a) => !told.has(pair(a, n.userId))) })).filter((n) => n.about.length > 0);
  if (open.length === 0) return 0;
  const reached = new Set(await keepReachable(open.map((n) => n.userId), { templateKey: news.category, link: news.link }));
  // The same order on every server, so that two of them wait for each other and do not lock each other out.
  const due = open.filter((n) => reached.has(n.userId)).sort((a, b) => a.userId.localeCompare(b.userId));
  let sent = 0;
  for (let at = 0; at < due.length; at += AT_ONCE) sent += await writeGroup(news, due.slice(at, at + AT_ONCE));
  return sent;
}

export async function forgetOldNews(now: Date): Promise<void> {
  await prisma.companyNewsSent.deleteMany({ where: { sentAt: { lt: new Date(now.getTime() - KEPT_DAYS * 24 * 3_600_000) } } });
}
