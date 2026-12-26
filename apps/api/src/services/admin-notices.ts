/**
 * In-app notices to the people who run the workspace, about something another administrator did that they should know of:
 * a request decided by the person who made it (nobody else could), a changed approval chain, a new kiosk.
 *
 * In-app only (category `admin.notice`), and never the reason, the days or a figure: some of the people told may not see
 * those. A failure here never undoes what was done.
 */
import type { RoleName } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { audit } from "./audit.service.js";
import { holderWhere } from "./hr-recipients.js";
import { dispatchInAppToMany } from "./notify.service.js";

const NOTICE_CAP = 200;

export interface AdminNotice {
  title: string;
  body: string;
  link?: string;
}

/** Tells everyone holding one of these roles, except whoever did it. Never throws. */
export async function tellRoleHolders(roleNames: readonly RoleName[], exceptId: string, notice: AdminNotice): Promise<void> {
  try {
    const people = await prisma.user.findMany({ where: { ...holderWhere(roleNames), id: { not: exceptId } }, select: { id: true }, orderBy: { id: "asc" }, take: NOTICE_CAP });
    if (people.length > 0) await dispatchInAppToMany({ userIds: people.map((p) => p.id), category: "admin.notice", ...notice });
  } catch (error) {
    console.error("[admin-notices] failed:", (error as Error).message);
  }
}

export interface OwnDecision {
  action: string;
  entity: string;
  entityId: string;
  /** "APPROVED", "WAIVED"... */
  decision: string;
  /** "leave request", as in "Sam decided their own leave request". */
  what: string;
}

/** Somebody decided their own request because nobody else could: its own audit row, and the other administrators are told. */
export async function recordOwnDecision(actor: { id: string; name?: string | null }, d: OwnDecision): Promise<void> {
  await audit(actor.id, d.action, d.entity, d.entityId, { decision: d.decision });
  const who = actor.name?.trim() || "A super admin";
  await tellRoleHolders(["SUPER_ADMIN", "ADMIN", "HR_ADMIN"], actor.id, {
    title: `${who} decided their own ${d.what}`,
    body: "Nobody else could decide it. The audit log has the entry."
  });
}
