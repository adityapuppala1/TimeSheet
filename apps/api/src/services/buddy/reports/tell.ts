/**
 * Notices about reports. Each says only that there is something to look at: no name, no chat, no reason.
 *
 *   reviewers     when a report comes in, and once more when it waits two days. Never somebody it is about or who made it
 *   the reporter  that it was looked at
 *
 * ONCE ACROSS SERVERS: whoever sets the time in the report's row tells. While there is no reviewer who may decide it, it is not set, and when somebody could not be told it
 * goes back. The checks of every minute (dashboard/watch.ts) try again, also while Buddy Chat is off, and nobody is told twice.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_SAFETY_PAGE } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { templates } from "../../mail-templates.js";
import { dispatchInAppToMany, dispatchNotification } from "../../notify.service.js";
import { CONCERNS, currentReviewers, eligibleFor, WAITS_LONG_MS } from "./who.js";

const AT_ONCE = 200;

function words(reports: number, again: boolean): string {
  if (again) return `${reports === 1 ? "A reported message has" : reports + " reported messages have"} waited in Buddy Chat for more than two days.`;
  return reports === 1 ? "A message was reported in Buddy Chat. Please look at it." : `${reports} messages were reported in Buddy Chat. Please look at them.`;
}
async function send(userId: string, reports: number, again: boolean): Promise<void> {
  const title = again ? "A report is still waiting" : "A report is waiting";
  const text = words(reports, again);
  await dispatchNotification({ userId, category: "buddy.report", title, body: text, link: BUDDY_SAFETY_PAGE, email: { templateKey: "buddy.report", vars: { title, text }, fallback: { subject: title, html: templates.buddyReport({ title, text }) } } });
}

type Told = "toldAt" | "remindedAt";
/** In the report's log table: somebody was told, while somebody else could not be. */
const ALREADY = { toldAt: "TOLD", remindedAt: "REMINDED" } as const satisfies Record<Told, string>;
type WaitingReport = Prisma.BuddyReportGetPayload<{ select: typeof CONCERNS }>;

/** Marks the reports as told of. The answer: reviewer, to the reports they are told of now. */
async function claim(waiting: readonly WaitingReport[], what: Told, now: Date): Promise<Map<string, string[]>> {
  const eligible = await eligibleFor(await currentReviewers(), waiting);
  const before = await prisma.buddyReportEvent.findMany({ where: { reportId: { in: waiting.map((r) => r.id) }, what: ALREADY[what] }, select: { reportId: true, byId: true } });
  const knows = new Set(before.map((e) => `${e.reportId} ${e.byId}`));
  const news = new Map<string, string[]>();
  for (const { id } of waiting) {
    const people = eligible.get(id) ?? [];
    if (people.length === 0) continue;
    const { count } = await prisma.buddyReport.updateMany({ where: { id, state: "OPEN", [what]: null }, data: { [what]: now } });
    if (count === 1) for (const person of people.filter((p) => !knows.has(`${id} ${p}`))) news.set(person, [...(news.get(person) ?? []), id]);
  }
  return news;
}

/** Some could not be told. The others are written down, and then the time goes back: the next minute only those who don't know yet are told. */
async function tryAgain(told: readonly { reportId: string; byId: string }[], missed: ReadonlySet<string>, what: Told, now: Date): Promise<void> {
  const known = told.filter(({ reportId }) => missed.has(reportId));
  if (known.length > 0) await prisma.buddyReportEvent.createMany({ data: known.map((row) => ({ ...row, what: ALREADY[what], at: now })) });
  await prisma.buddyReport.updateMany({ where: { id: { in: [...missed] }, [what]: now }, data: { [what]: null } });
}

async function tellOf(what: Told, now: Date): Promise<void> {
  const again = what === "remindedAt";
  const waiting = await prisma.buddyReport.findMany({ where: { state: "OPEN", [what]: null, ...(again ? { toldAt: { not: null }, createdAt: { lte: new Date(now.getTime() - WAITS_LONG_MS) } } : {}) }, orderBy: { createdAt: "asc" }, take: AT_ONCE, select: CONCERNS });
  if (waiting.length === 0) return;
  const told: { reportId: string; byId: string }[] = [];
  const missed = new Set<string>();
  for (const [userId, reports] of await claim(waiting, what, now)) {
    try {
      await send(userId, reports.length, again);
      told.push(...reports.map((reportId) => ({ reportId, byId: userId })));
    } catch (error) {
      for (const id of reports) missed.add(id);
      console.error(`[buddy-reports] a notice could not be written: ${errorCodeOf(error)}`);
    }
  }
  if (missed.size > 0) await tryAgain(told, missed, what, now);
}

/** Of every report nobody was told of yet, and of those that wait too long. */
export async function tellReviewers(now = new Date()): Promise<void> {
  await tellOf("toldAt", now);
  await tellOf("remindedAt", now);
}

export async function tellReporter(reportId: string): Promise<void> {
  const report = await prisma.buddyReport.findUnique({ where: { id: reportId }, select: { reporterId: true } });
  if (!report?.reporterId) return;
  await dispatchInAppToMany({ userIds: [report.reporterId], category: "buddy.report_looked_at", title: "We looked at your report", body: "Thank you for telling us about a message in Buddy Chat. Somebody has looked at it.", link: "/app/chat" });
}
