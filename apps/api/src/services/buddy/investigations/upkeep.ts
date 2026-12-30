/**
 * What happens to requests by itself. Every minute, also while Buddy Chat is off (dashboard/watch.ts, reports/open-in.ts): a request that nobody decided lapses, notices that
 * could not be written are tried again, the asker is reminded on the day access ends, and what is over gets its rows in the general audit log.
 * ACCESS DOES NOT DEPEND ON ANY OF IT: every page asks the end itself (read.ts).
 *
 * THE GENERAL AUDIT LOG learns of a request only when everything is over, with that later time, and gets nothing but its id. A super admin who is involved reads that log,
 * too: a row in it any earlier would warn them.
 *
 * KEPT for three years after an approved one ended, one year for the others; every night the older ones go, with their log. Not while the asker, an approver, somebody named
 * or anybody in one of the chats is on legal hold. A request holds no message.
 */
import { serverTimezone } from "../../../config/env.js";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { zonedWallTimeToUtc } from "../../../utils/recipient-time.js";
import { auditTx } from "../../audit.service.js";
import { heldPeople, holdDay } from "../hold.js";
import type { KeyHolder } from "../keys.js";
import { readBuddyStored } from "../settings.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { dbNow } from "./log.js";
import { CLOSING, DAY_MS, DETAILS, investigationCipher, readDetails } from "./scope.js";
import { tellAsked, tellEndsToday } from "./tell.js";

const AT_ONCE = 100;
const APPROVED_YEARS_DAYS = 3 * 365;
const OTHERS_DAYS = 365;

/** Inside the workspace: is there one whose rows in the audit log are still to come? */
export const areInvestigationsOpen = async (): Promise<boolean> => (await prisma.buddyInvestigation.findFirst({ where: { auditedAt: null }, select: { id: true } })) !== null;

/** `now` is only for the day. Everything that ends something goes by the clock of the database. */
export async function keepInvestigations(now = new Date()): Promise<void> {
  if (!(await areInvestigationsOpen())) return;
  const at = await dbNow(prisma);
  await prisma.$executeRaw`UPDATE \`BuddyInvestigation\` SET endedAt = lapsesAt, state = 'LAPSED' WHERE state = 'WAITING' AND lapsesAt <= ${at}`;
  const untold = await prisma.buddyInvestigation.findMany({ where: { state: "WAITING", toldAt: null }, take: AT_ONCE, select: { id: true } });
  for (const { id } of untold) await tellAsked(id);
  await remind(now);
  const over = await prisma.buddyInvestigation.findMany({ where: { auditedAt: null, OR: [{ state: { in: ["REFUSED", "STOPPED", "LAPSED"] } }, { state: "APPROVED", accessEndsAt: { lte: at } }] }, orderBy: { createdAt: "asc" }, take: AT_ONCE, select: { id: true } });
  for (const { id } of over) await writeAudit(id, at);
}

/** Only while the note can be written. */
async function remind(now: Date): Promise<void> {
  const { settings } = await readBuddyStored();
  if (!settings.enabled || !settings.investigationsEnabled) return;
  const tomorrow = new Date(Date.parse(`${holdDay(now)}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  const ending = await prisma.buddyInvestigation.findMany({ where: { state: "APPROVED", remindedAt: null, closingEnc: null, auditedAt: null, accessEndsAt: { lt: zonedWallTimeToUtc(tomorrow, 0, 0, null, serverTimezone) } }, take: AT_ONCE, select: { id: true } });
  for (const { id } of ending) await tellEndsToday(id);
}

async function writeAudit(id: string, at: Date): Promise<void> {
  try {
    await buddyTx(async (tx) => {
      const { count } = await tx.buddyInvestigation.updateMany({ where: { id, auditedAt: null }, data: { auditedAt: at } });
      if (count === 0) return;
      const row = await tx.buddyInvestigation.findUniqueOrThrow({ where: { id }, select: { state: true, _count: { select: { approvals: true } } } });
      const rows = ["asked", ...Array.from({ length: row._count.approvals }, () => "decided"), row.state === "STOPPED" ? "stopped" : "ended"];
      for (const what of rows) await auditTx(tx, undefined, `buddy.investigation_${what}`, "BuddyInvestigation", id);
    }, true);
  } catch (error) {
    console.error(`[buddy-investigations] the audit rows could not be written: ${errorCodeOf(error)}`);
  }
}

/** Every night. How many went. */
export async function clearOldInvestigations(now: Date, today: string): Promise<number> {
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const held = heldPeople(today);
  for (let all = 0; ; ) {
    const gone = await buddyTx(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT i.id FROM \`BuddyInvestigation\` i
        WHERE i.auditedAt IS NOT NULL
          AND ((i.approvedAt IS NOT NULL AND COALESCE(i.endedAt, i.accessEndsAt) < ${ago(APPROVED_YEARS_DAYS)}) OR (i.approvedAt IS NULL AND i.endedAt < ${ago(OTHERS_DAYS)}))
          AND i.askedById NOT IN (${held})
          AND NOT EXISTS (SELECT 1 FROM \`BuddyInvestigationApproval\` a WHERE a.investigationId = i.id AND a.approverId IN (${held}))
          AND NOT EXISTS (SELECT 1 FROM \`BuddyInvestigationPerson\` p WHERE p.investigationId = i.id AND p.userId IN (${held}))
          AND NOT EXISTS (SELECT 1 FROM \`BuddyInvestigationChat\` c JOIN \`BuddyChatMember\` m ON m.chatId = c.chatId WHERE c.investigationId = i.id AND m.userId IN (${held}))
        LIMIT ${AT_ONCE}`;
      // Its chats, names, decisions and log go with it.
      return (await tx.buddyInvestigation.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })).count;
    }, true);
    all += gone;
    if (gone < AT_ONCE) return all;
  }
}

/* ---------- Erasing a person, and "Download my data" ---------- */

const directRowsOf = (db: BuddyDb, userId: string) =>
  db.$queryRaw<{ investigationId: string; position: number }[]>`
    SELECT c.investigationId, c.position FROM \`BuddyInvestigationChat\` c JOIN \`BuddyInvestigationPerson\` p ON p.investigationId = c.investigationId AND p.userId = ${userId} AND p.how = 'NAMED'
    WHERE c.kind = 'DIRECT' AND c.namedEnc IS NOT NULL AND (c.chatId IS NULL OR EXISTS (SELECT 1 FROM \`BuddyChatMember\` m WHERE m.chatId = c.chatId AND m.userId = ${userId}))`;

export async function hasInvestigationTraces(db: BuddyDb, userId: string): Promise<boolean> {
  if (await db.buddyInvestigationPerson.findFirst({ where: { userId }, select: { userId: true } })) return true;
  if (await db.buddyInvestigation.findFirst({ where: { askedById: userId, closingEnc: { not: null } }, select: { id: true } })) return true;
  if (await db.buddyInvestigationApprover.findUnique({ where: { userId }, select: { userId: true } })) return true;
  if (await db.buddyInvestigationProposal.findFirst({ where: { OR: [{ byId: userId }, { peopleIds: { contains: JSON.stringify(userId) } }] }, select: { id: true } })) return true;
  return (await db.buddyInvestigationApproval.findFirst({ where: { approverId: userId, noteEnc: { not: null } }, select: { approverId: true } })) !== null;
}
/**
 * How a chat between two people was named goes when this person may be one of them, and their own notes go. What they asked for and decided stays, with an id that names nobody any more: the
 * seals and the log hold it. While access to one of their chats runs nothing is erased at all (hold.ts).
 */
export async function eraseFromInvestigations(tx: BuddyDb, userId: string): Promise<void> {
  for (const { investigationId, position } of await directRowsOf(tx, userId)) await tx.buddyInvestigationChat.update({ where: { investigationId_position: { investigationId, position } }, data: { namedEnc: null }, select: { position: true } });
  await tx.buddyInvestigationPerson.deleteMany({ where: { userId } });
  await tx.buddyInvestigation.updateMany({ where: { askedById: userId }, data: { closingEnc: null } });
  await tx.buddyInvestigationApproval.updateMany({ where: { approverId: userId }, data: { noteEnc: null } });
  await tx.buddyInvestigationApprover.deleteMany({ where: { userId } });
  await tx.buddyInvestigationProposal.deleteMany({ where: { OR: [{ byId: userId }, { peopleIds: { contains: JSON.stringify(userId) } }] } });
}

/** What the person asked for in their own words, and that they decided. No chat, and nobody's name. That there was a request ABOUT them is never said here. */
export async function investigationsForExport(holder: KeyHolder, userId: string): Promise<{ kind: string; at: Date; text: string }[]> {
  const [asked, decided] = await Promise.all([
    prisma.buddyInvestigation.findMany({ where: { askedById: userId }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true, wrappedKey: true, detailsEnc: true, closingEnc: true } }),
    prisma.buddyInvestigationApproval.findMany({ where: { approverId: userId }, orderBy: { at: "asc" }, select: { decision: true, at: true } })
  ]);
  return [
    ...asked.map((row) => {
      const words = investigationCipher(holder, row);
      const { title, reason } = readDetails(words.open(row.detailsEnc, DETAILS));
      const closing = words.open(row.closingEnc, CLOSING);
      return { kind: "Your request for an investigation", at: row.createdAt, text: [title, reason, ...(closing === null ? [] : [`Closing note: ${closing}`])].join("\n") };
    }),
    ...decided.map((row) => ({ kind: "Your decision about an investigation", at: row.at, text: row.decision === "APPROVED" ? "Approved" : "Refused" }))
  ];
}
/** For HR's edition, which HR answers by hand: only ended ones, so that nobody is warned through it. */
export async function endedAbout(userId: string): Promise<number> {
  const [count] = await prisma.$queryRaw<{ n: bigint | number }[]>`
    SELECT COUNT(*) AS n FROM \`BuddyInvestigation\` i JOIN \`BuddyInvestigationPerson\` p ON p.investigationId = i.id AND p.userId = ${userId} AND p.how = 'NAMED'
    WHERE i.approvedAt IS NOT NULL AND (i.state = 'STOPPED' OR i.accessEndsAt <= UTC_TIMESTAMP(3))`;
  return Number(count?.n ?? 0);
}
