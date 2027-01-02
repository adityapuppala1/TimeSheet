/**
 * What a person's own file says about pushes: their devices and what they chose. The address of a device is not in it: it is a key to that device, not a fact
 * about the person. HR's copy has none of it, as with Buddy Chat: when somebody's phone was last notified and how they use the chat is their own business.
 *
 * There is nothing to erase later. Devices go when access ends (user-access.service.ts), and the choices in the following night (clean.ts).
 */
import { PUSH_AREA_WORDS, pushAreas, type PushChoices } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { pushChoicesOf } from "./settings.js";

export const PUSH_EXPORT_KEYS = ["device", "addedAt", "lastNotifiedAt"] as const;
type ExportRow = Record<(typeof PUSH_EXPORT_KEYS)[number], string | null>;

const chosen = (choices: PushChoices): string => {
  const areas = pushAreas.filter((area) => choices[area]).map((area) => PUSH_AREA_WORDS[area].title);
  return `Notified about: ${areas.join(", ") || "nothing"}. Names in chat notifications: ${choices.showNames ? "shown" : "hidden"}. Outside working hours: ${choices.outsideHours === "SEND" ? "as usual" : "none"}. Decide from notifications: ${choices.decide ? "on" : "off"}.`;
};

/** In every HR file, word for word, so it says nothing about this person. */
export const PUSH_EXPORT_HR_NOTE = "Devices and notification choices are never included in this file. The person can download them themselves.";

export async function pushForExport(edition: "self" | "hr", userId: string): Promise<{ rows: ExportRow[]; note: string | null }> {
  if (edition === "hr") return { rows: [], note: PUSH_EXPORT_HR_NOTE };
  const [devices, saved] = await Promise.all([
    prisma.pushDevice.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { name: true, createdAt: true, lastSentAt: true } }),
    prisma.pushPersonChoice.count({ where: { userId } })
  ]);
  const rows = devices.map((d): ExportRow => ({ device: d.name, addedAt: d.createdAt.toISOString(), lastNotifiedAt: d.lastSentAt?.toISOString() ?? null }));
  if (rows.length === 0 && saved === 0) return { rows, note: null };
  return { rows, note: chosen((await pushChoicesOf([userId])).get(userId)!) };
}
