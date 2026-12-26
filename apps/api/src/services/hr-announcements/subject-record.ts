/** Download my data and the anonymiser, for announcements: which ones somebody was sent, read and confirmed. The days go with the person. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";

export const ANNOUNCEMENT_EXPORT_KEYS = ["title", "toldAt", "readAt", "confirmedAt"] as const;

export async function announcementsForExport(userId: string): Promise<Record<(typeof ANNOUNCEMENT_EXPORT_KEYS)[number], string | null>[]> {
  const receipts = await prisma.hrAnnouncementReceipt.findMany({ where: { userId } });
  const titles = await prisma.hrAnnouncement.findMany({ where: { id: { in: receipts.map((r) => r.announcementId) } }, orderBy: [{ publishAt: "asc" }, { id: "asc" }], select: { id: true, title: true } });
  return titles.flatMap((a) =>
    receipts
      .filter((r) => r.announcementId === a.id)
      .map((r) => ({ title: a.title, toldAt: r.toldAt?.toISOString() ?? null, readAt: r.readAt?.toISOString() ?? null, confirmedAt: r.confirmedAt?.toISOString() ?? null }))
  );
}

/** By announcement: the row of this person. */
export const announcementEraseItems = async (db: Prisma.TransactionClient, userId: string): Promise<string[]> =>
  (await db.hrAnnouncementReceipt.findMany({ where: { userId }, select: { announcementId: true } })).map((r) => `${r.announcementId}:${userId}`);

export async function eraseAnnouncementsTx(tx: Prisma.TransactionClient, rowIds: readonly string[]): Promise<void> {
  for (const row of rowIds) {
    const [announcementId, userId] = row.split(":");
    await tx.hrAnnouncementReceipt.deleteMany({ where: { announcementId, userId } });
  }
}
