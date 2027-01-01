/** Download my data and the anonymiser, for announcements: which ones somebody was sent, read and confirmed. The days go with the person. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { eraseMentionTx, everMentionedIn, mentionedIn } from "../hr-media/text.js";

export const ANNOUNCEMENT_EXPORT_KEYS = ["title", "toldAt", "readAt", "confirmedAt", "mentioned"] as const;

export async function announcementsForExport(userId: string): Promise<Record<(typeof ANNOUNCEMENT_EXPORT_KEYS)[number], string | boolean | null>[]> {
  const [receipts, named] = await Promise.all([prisma.hrAnnouncementReceipt.findMany({ where: { userId } }), mentionedIn(prisma, "ANNOUNCEMENT", userId)]);
  // One that was never published is not theirs to know of yet.
  const where = { OR: [{ id: { in: receipts.map((r) => r.announcementId) } }, { id: { in: named }, status: { not: "DRAFT" } }] };
  const all = await prisma.hrAnnouncement.findMany({ where, orderBy: [{ publishAt: "asc" }, { id: "asc" }], select: { id: true, title: true } });
  const of = new Map(receipts.map((r) => [r.announcementId, r]));
  return all.map((a) => {
    const r = of.get(a.id);
    return { title: a.title, toldAt: r?.toldAt?.toISOString() ?? null, readAt: r?.readAt?.toISOString() ?? null, confirmedAt: r?.confirmedAt?.toISOString() ?? null, mentioned: named.includes(a.id) };
  });
}

/** "<announcement>:<person>" for what they were sent, "mention:<announcement>:<person>" for a text that names them. */
export async function announcementEraseItems(db: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const receipts = await db.hrAnnouncementReceipt.findMany({ where: { userId }, select: { announcementId: true } });
  return [...receipts.map((r) => `${r.announcementId}:${userId}`), ...(await everMentionedIn(db, "ANNOUNCEMENT", userId)).map((id) => `mention:${id}:${userId}`)];
}

export async function eraseAnnouncementsTx(tx: Prisma.TransactionClient, rowIds: readonly string[]): Promise<void> {
  for (const row of rowIds) {
    if (row.startsWith("mention:")) {
      const [, id, person] = row.split(":");
      await eraseMentionTx(tx, { kind: "ANNOUNCEMENT", id: id! }, person!);
      continue;
    }
    const [announcementId, userId] = row.split(":");
    await tx.hrAnnouncementReceipt.deleteMany({ where: { announcementId, userId } });
  }
}
