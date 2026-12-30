/**
 * WHO MAY OPEN REPORTS: the reviewers (reviewers.ts), which are the super admins and the people chosen in the settings. It opens reports and
 * nothing else: no chat and no other message. The switch, the plan and the role's modules don't matter here: what was reported has to be looked at also after Buddy Chat was switched off.
 *
 * CONFLICT: a report about somebody's own message, and every report of a message they reported themselves, do not exist for them. The answer is the same as for one
 * that is not there. A private message can be reported by one person only, the other one of the chat, and its row has no number of a chat: there the two people of the report count.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import type { BuddyWorkspaceKeyInUse } from "../../../utils/buddy-crypto.js";
import type { BuddyUser } from "../gate.js";
import { readBuddyStored, WRONG_KEYS_MESSAGE } from "../settings.js";
import { usualWorkspaceKey } from "../workspace-key.js";
import { activeReviewers, activeSuperAdmins } from "./reviewers.js";

export const currentReviewers = async (): Promise<string[]> => activeReviewers((await readBuddyStored()).settings.reportReviewerIds);

export interface Reviewer {
  id: string;
  role: string;
  ip?: string;
  orgId: string;
  workspaceKey: BuddyWorkspaceKeyInUse;
}
/** Asked first by every route that opens or decides reports: 403 BUDDY_NOT_REVIEWER. */
export async function reviewerOf(user: BuddyUser & { ip?: string }): Promise<Reviewer> {
  if (!(await currentReviewers()).includes(user.id)) throw new AppError(403, "Only reviewers can see reported messages.", { code: "BUDDY_NOT_REVIEWER" });
  const { orgId } = requireTenantContext();
  const workspaceKey = await usualWorkspaceKey(orgId);
  if (!workspaceKey) throw new AppError(503, WRONG_KEYS_MESSAGE, { code: "BUDDY_SERVER" });
  return { id: user.id, role: user.role, ip: user.ip, orgId, workspaceKey };
}

/** What says whom a report concerns. */
export const CONCERNS = { id: true, chatKind: true, chatId: true, seq: true, authorId: true } as const satisfies Prisma.BuddyReportSelect;
type ReportedMessage = Prisma.BuddyReportGetPayload<{ select: typeof CONCERNS }>;
/** All reports of one message have the same. */
const messageOf = ({ id, chatKind, chatId, seq }: Omit<ReportedMessage, "authorId">): string => (chatKind === "PRIVATE" ? id : `${chatId} ${seq}`);

/** Of each report the people it concerns: whose message it is, and everybody who reported that message, in this report or another one, open or decided. */
async function concernedBy(reports: readonly ReportedMessage[], db: Prisma.TransactionClient = prisma): Promise<Map<string, ReadonlySet<string>>> {
  if (reports.length === 0) return new Map();
  // By the author, for whom there is an index: all reports of one message have the same one.
  const rows = await db.buddyReport.findMany({ where: { authorId: { in: [...new Set(reports.map((r) => r.authorId))] }, reporterId: { not: null } }, select: { id: true, chatKind: true, chatId: true, seq: true, reporterId: true } });
  const reporters = new Map<string, string[]>();
  for (const row of rows) reporters.set(messageOf(row), [...(reporters.get(messageOf(row)) ?? []), row.reporterId!]);
  return new Map(reports.map((report) => [report.id, new Set([report.authorId, ...(reporters.get(messageOf(report)) ?? [])])]));
}
/** Everybody who reported this message. */
export async function reportersOf(db: Prisma.TransactionClient, { id, chatKind, chatId, seq, authorId }: ReportedMessage): Promise<string[]> {
  const rows = await db.buddyReport.findMany({ where: { authorId, ...(chatKind === "PRIVATE" ? { id } : { chatId, seq }), reporterId: { not: null } }, select: { reporterId: true } });
  return [...new Set(rows.map((row) => row.reporterId!))];
}

/** The rule as a filter: no report of this person's own messages, and none of a message they reported themselves, whoever made it. */
export async function noConflict(personId: string, db: Prisma.TransactionClient = prisma): Promise<Prisma.BuddyReportWhereInput> {
  const reported = await db.buddyReport.findMany({ where: { reporterId: personId, chatKind: { not: "PRIVATE" } }, distinct: ["chatId", "seq"], select: { chatId: true, seq: true } });
  const privately = await db.buddyReport.findMany({ where: { reporterId: personId, chatKind: "PRIVATE" }, select: { id: true } });
  const theirs: Prisma.BuddyReportWhereInput[] = [...reported, ...(privately.length > 0 ? [{ id: { in: privately.map((row) => row.id) } }] : [])];
  return { authorId: { not: personId }, ...(theirs.length > 0 ? { NOT: { OR: theirs } } : {}) };
}
/** Who of these reviewers may decide it. */
export async function eligibleFor(reviewers: readonly string[], reports: readonly ReportedMessage[]): Promise<Map<string, string[]>> {
  return new Map([...(await concernedBy(reports))].map(([id, concerned]) => [id, reviewers.filter((person) => !concerned.has(person))]));
}

/* ---------- What waits, for the alerts and for super admins ---------- */

const OPEN_MOST = 2_000;
export const WAITS_LONG_MS = 2 * 24 * 3_600_000;
interface Waiting {
  at: Date;
  concerned: ReadonlySet<string>;
}
export interface OpenReports {
  reviewers: string[];
  superAdmins: string[];
  open: Waiting[];
}
export async function openReports(): Promise<OpenReports> {
  const [reviewers, superAdmins, rows] = await Promise.all([
    currentReviewers(),
    activeSuperAdmins(),
    prisma.buddyReport.findMany({ where: { state: "OPEN" }, orderBy: { createdAt: "asc" }, take: OPEN_MOST, select: { ...CONCERNS, createdAt: true } })
  ]);
  const concerned = await concernedBy(rows);
  return { reviewers, superAdmins, open: rows.map((row) => ({ at: row.createdAt, concerned: concerned.get(row.id)! })) };
}
export const waitLong = (open: readonly Waiting[], now: Date): Waiting[] => open.filter(({ at }) => at.getTime() <= now.getTime() - WAITS_LONG_MS);
/** None of the reviewers may decide these. */
export const nobodyFor = ({ reviewers, open }: OpenReports): Waiting[] => open.filter(({ concerned }) => reviewers.every((id) => concerned.has(id)));

/**
 * What one super admin may know of the open reports. NOBODY LEARNS OF A REPORT THAT CONCERNS THEM: it is in none of their numbers, and no problem is shown to them
 * because of it. The one exception: nobody can decide it, and it concerns every super admin. Then somebody has to choose another reviewer, so all of them are told so.
 */
export function knownTo(personId: string, all: OpenReports, now = new Date()): { waiting: Waiting[]; long: Waiting[]; nobodyFor: Waiting[]; noReviewers: boolean } {
  const waiting = all.open.filter(({ concerned }) => !concerned.has(personId));
  return {
    waiting,
    long: waitLong(waiting, now),
    nobodyFor: nobodyFor(all).filter(({ concerned }) => !concerned.has(personId) || all.superAdmins.every((id) => concerned.has(id))),
    noReviewers: all.reviewers.length === 0
  };
}
