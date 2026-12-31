/**
 * What a person's own file says about the phones that sign in with fingerprint or face. The key itself is not in it: it is no fact about the person. HR's copy has none of it, as with the
 * devices that get notifications (push/subject-record.ts). There is nothing to erase later: the keys go when access ends (user-access.service.ts).
 */
import { prisma } from "../../config/prisma.js";

export const DEVICE_KEY_EXPORT_KEYS = ["device", "addedAt", "lastUsedAt", "removedAt"] as const;
type ExportRow = Record<(typeof DEVICE_KEY_EXPORT_KEYS)[number], string | null>;
/** In every HR file, word for word, so it says nothing about this person. */
export const DEVICE_KEY_EXPORT_HR_NOTE = "Phones that sign in with fingerprint or face are never included in this file. The person can download them themselves.";

export async function deviceKeysForExport(edition: "self" | "hr", userId: string): Promise<{ rows: ExportRow[]; note: string | null }> {
  if (edition === "hr") return { rows: [], note: DEVICE_KEY_EXPORT_HR_NOTE };
  const keys = await prisma.deviceKey.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { name: true, createdAt: true, lastUsedAt: true, removedAt: true } });
  return { rows: keys.map((k) => ({ device: k.name, addedAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null, removedAt: k.removedAt?.toISOString() ?? null })), note: null };
}
