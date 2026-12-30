/**
 * WHO REVIEWS REPORTED MESSAGES: every super admin, and the people chosen as well in the settings (`reportReviewerIds`, may be empty). All of them only while they are
 * active and have an employee account: never an External account, a system account or an AI teammate.
 *
 * This is the only place that answers it, asked again on every request: whoever loses the role, the account or the choice is out at once. A super admin is
 * somebody who HOLDS the role, whichever of their roles they work in at the moment, as for the alerts (dashboard/alerts.ts): switching roles is
 * their own choice and takes one click, and nobody should be missing as a reviewer because of it.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_ACCOUNT_TYPE } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../../workspace-metrics.js";

const SUPER_ADMIN = { role: { name: "SUPER_ADMIN" } } as const;
export const HOLDS_SUPER_ADMIN = [SUPER_ADMIN, { userRoles: { some: SUPER_ADMIN } }];
/** A person who can sign in: no AI teammate, and no account the app made for itself. */
export const PERSON = { status: "ACTIVE", deletedAt: null, isAgent: false, NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } } } as const satisfies Prisma.UserWhereInput;

export async function activeReviewers(chosen: readonly string[], db: Prisma.TransactionClient = prisma): Promise<string[]> {
  const rows = await db.user.findMany({
    where: { ...PERSON, accountType: BUDDY_ACCOUNT_TYPE, OR: [...HOLDS_SUPER_ADMIN, { id: { in: [...chosen] } }] },
    select: { id: true }
  });
  return rows.map((row) => row.id);
}

/** Everybody who is a super admin in one of their roles, once each, with any kind of account: they get the alerts of the dashboard. */
export const activeSuperAdmins = async (): Promise<string[]> => (await prisma.user.findMany({ where: { ...PERSON, OR: HOLDS_SUPER_ADMIN }, select: { id: true } })).map((row) => row.id);
