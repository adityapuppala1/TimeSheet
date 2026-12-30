/**
 * Files that nobody needs any more, every night (retention.ts, runBuddyNight), also while Buddy Chat is switched off:
 *   - uploads that were not sent within a day, and messages that waited too long for their files;
 *   - files whose message or chat is gone, whatever took it away;
 *   - files withdrawn, and pictures of groups replaced, during a legal hold that is over;
 *   - stored bytes that no row names, left by a server that stopped at the wrong moment.
 * Uploads that got no new part for an hour are deleted every minute already (run.ts), so that what they reserved is free again.
 * Each part can be repeated, and none of them touches a file of a message that is there.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_FILE_LIMITS } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { buddyTx } from "../tx.js";
import { tell } from "../events.js";
import { dropReplaced } from "./group-picture.js";
import { finishWithdrawing } from "./rescan.js";
import { markReleased, NOT_SENT, releaseFiles, sweepReleased } from "./rows.js";
import { endPending } from "./send.js";
import { listStored, removeStored } from "./store.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const UNSENT_MS = BUDDY_FILE_LIMITS.unsentHours * HOUR_MS;
/** A scanner that is away for longer is not coming back in time for this message. */
const WAITS_MOST_MS = 7 * DAY_MS;
/** A message that could not be sent stays so long for its sender to see it. */
const FAILED_KEPT_MS = 14 * DAY_MS;
const AT_ONCE = 200;

const dropUnsent = (now: Date): Promise<void> => dropAll({ ...NOT_SENT, pendingId: null, createdAt: { lt: new Date(now.getTime() - UNSENT_MS) } });
/** Whoever comes back later starts this upload again. */
export const dropPaused = (now: Date): Promise<void> => dropAll({ state: "UPLOADING", ...NOT_SENT, pendingId: null, touchedAt: { lt: new Date(now.getTime() - BUDDY_FILE_LIMITS.pausedMinutes * 60_000) } });
async function dropAll(where: Prisma.BuddyFileWhereInput): Promise<void> {
  for (;;) {
    const rows = await prisma.buddyFile.findMany({ where, take: AT_ONCE, select: { id: true } });
    // Asked again: it can have been sent a moment ago.
    const gone = rows.length === 0 ? 0 : await buddyTx((tx) => releaseLocked(tx, rows.map((r) => r.id), where), true);
    if (rows.length < AT_ONCE || gone === 0) return;
  }
}
async function releaseLocked(tx: Prisma.TransactionClient, ids: string[], where: Prisma.BuddyFileWhereInput): Promise<number> {
  await tx.$queryRaw`SELECT id FROM \`BuddyFile\` WHERE id IN (${Prisma.join([...ids].sort((a, b) => (a < b ? -1 : 1)))}) ORDER BY id FOR UPDATE`;
  return releaseFiles(tx, { AND: [{ id: { in: ids } }, where] });
}

async function endWaiting(now: Date): Promise<void> {
  const late = await prisma.buddyFile.findMany({ where: { state: "WAITING", pendingId: { not: null }, createdAt: { lt: new Date(now.getTime() - WAITS_MOST_MS) } }, take: AT_ONCE, select: { id: true } });
  for (const { id } of late) {
    await buddyTx(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`BuddyFile\` WHERE id = ${id} FOR UPDATE`;
      const row = await tx.buddyFile.findFirst({ where: { id, state: "WAITING" }, select: { chatId: true, ownerId: true, blobId: true, pendingId: true } });
      if (!row) return;
      await tx.buddyFile.update({ where: { id }, data: { state: "REFUSED", problem: "NOT_CHECKED", wrappedKey: null, blobId: null, leaseId: null, leaseUntil: null }, select: { id: true } });
      await markReleased(tx, [row.blobId]);
      await tx.buddyPendingSend.updateMany({ where: { id: row.pendingId!, state: "WAITING" }, data: { state: "REFUSED" } });
      await tell(tx, [{ chatId: row.chatId, kind: "files", userId: row.ownerId }]);
    });
  }
  const old = await prisma.buddyPendingSend.findMany({ where: { state: { not: "WAITING" }, updatedAt: { lt: new Date(now.getTime() - FAILED_KEPT_MS) } }, take: AT_ONCE, select: { id: true } });
  for (const { id } of old) await buddyTx((tx) => endPending(tx, id), true);
}

/** Whoever deletes a message takes its files with it. This finds what a way that forgot them left behind. */
async function dropOrphans(): Promise<void> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT f.id AS id FROM \`BuddyFile\` f LEFT JOIN \`BuddyChat\` c ON c.id = f.chatId LEFT JOIN \`BuddyMessage\` m ON m.chatId = f.chatId AND m.seq = f.seq
    WHERE c.id IS NULL OR c.wrappedKey IS NULL OR (f.seq IS NOT NULL AND (m.seq IS NULL OR m.deletedAt IS NOT NULL)) LIMIT ${AT_ONCE * 5}`;
  if (rows.length > 0) await buddyTx((tx) => releaseFiles(tx, { id: { in: rows.map((r) => r.id) } }), true);
  await prisma.$executeRaw`DELETE p FROM \`BuddyPendingSend\` p LEFT JOIN \`BuddyChat\` c ON c.id = p.chatId WHERE c.id IS NULL OR c.wrappedKey IS NULL`;
  await prisma.$executeRaw`
    UPDATE \`BuddyBlob\` b SET b.releasedAt = UTC_TIMESTAMP(3) WHERE b.releasedAt IS NULL AND b.createdAt < UTC_TIMESTAMP(3) - INTERVAL 1 DAY
      AND NOT EXISTS (SELECT 1 FROM \`BuddyFile\` f WHERE f.blobId = b.id) AND NOT EXISTS (SELECT 1 FROM \`BuddyFile\` t WHERE t.thumbId = b.id)
      AND NOT EXISTS (SELECT 1 FROM \`BuddyReportFile\` r WHERE r.blobId = b.id) AND NOT EXISTS (SELECT 1 FROM \`BuddyReportFile\` s WHERE s.thumbId = b.id)`;
}

/** Objects without a row. A new one has its row a moment later, so only old ones count. */
async function dropStray(orgId: string, now: Date): Promise<void> {
  const before = new Date(now.getTime() - DAY_MS);
  const old = (await listStored(orgId, before)).filter((part) => part.modifiedAt < before);
  for (let at = 0; at < old.length; at += AT_ONCE) {
    const some = old.slice(at, at + AT_ONCE);
    const known = await prisma.buddyBlobPart.findMany({ where: { blobId: { in: [...new Set(some.map((s) => s.blobId))] } }, select: { blobId: true, part: true, nonce: true } });
    const names = new Set(known.map((k) => `${k.blobId}.${k.part}.${k.nonce}`));
    for (const part of some) if (!names.has(`${part.blobId}.${part.part}.${part.nonce}`)) await removeStored(orgId, part);
  }
}

/** Those a legal hold kept closed until now. All of them, in pages: one that is still held must not keep the others waiting. */
async function endWithdrawn(orgId: string): Promise<void> {
  for (let after = ""; ; ) {
    const rows = await prisma.buddyBlob.findMany({ where: { infectedAt: { not: null }, id: { gt: after } }, orderBy: { id: "asc" }, take: AT_ONCE, select: { id: true } });
    for (const { id } of rows) await finishWithdrawing(orgId, id);
    if (rows.length < AT_ONCE) return;
    after = rows.at(-1)!.id;
  }
}

export async function cleanFiles(orgId: string, now: Date): Promise<void> {
  // First, and always: what a stopped server or a restored database left behind has no row by definition.
  await dropStray(orgId, now);
  // Nobody ever sent a file here.
  if (!(await prisma.buddyBlob.findFirst({ select: { id: true } })) && !(await prisma.buddyFile.findFirst({ select: { id: true } }))) return;
  await dropUnsent(now);
  await endWaiting(now);
  await dropOrphans();
  await dropReplaced();
  await endWithdrawn(orgId);
  while (await sweepReleased(orgId));
}
