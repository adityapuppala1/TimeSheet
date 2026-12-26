/** What the announcement services share: who may write, the row under its lock, and what "live" means in a query. */
import type { HrAnnouncement, Prisma } from "@prisma/client";
import { permissions } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import type { HrOrgActor } from "../hr-organisation/org-shared.js";

export type Tx = Prisma.TransactionClient;
export interface HrNewsActor extends HrOrgActor {
  permissions: readonly string[];
  /** What "Roles & access" took from their role. */
  deniedModules?: readonly string[];
}

export const HR_ANNOUNCEMENT_ENTITY = "HrAnnouncement";
export const announcementNotFound = () => new AppError(404, "This announcement was not found.", { code: "HR_ANNOUNCEMENT_NOT_FOUND" });
export const announcementChanged = () => new AppError(409, "Somebody else changed this announcement. Reload it, then try again.", { code: "HR_ANNOUNCEMENT_CHANGED" });
export const announcementState = (message: string) => new AppError(409, message, { code: "HR_ANNOUNCEMENT_STATE" });

/** HR's side needs both keys: reading who has read what is HR data. */
export const isHrWriter = (actor: HrNewsActor): boolean => [permissions.HR_VIEW, permissions.HR_MANAGE].every((key) => actor.permissions.includes(key));
export function assertHrWriter(actor: HrNewsActor, message: string): void {
  if (!isHrWriter(actor)) throw new AppError(403, message, { code: "HR_FORBIDDEN" });
}
export const assertAnnouncementWriter = (actor: HrNewsActor) => assertHrWriter(actor, "Only HR can write announcements.");

export async function lockAnnouncement(tx: Tx, id: string, seen: number): Promise<HrAnnouncement> {
  await tx.$queryRaw`SELECT id FROM \`HrAnnouncement\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrAnnouncement.findUnique({ where: { id } });
  if (!row) throw announcementNotFound();
  if (row.version !== seen) throw announcementChanged();
  return row;
}

export const liveAnnouncements = (now: Date) =>
  ({ status: "PUBLISHED", publishAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }) as const satisfies Prisma.HrAnnouncementWhereInput;
