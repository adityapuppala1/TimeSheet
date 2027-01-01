/**
 * The rules each person accepts before they write (packages/shared/src/buddy-rules.ts).
 *
 * Asked by every route that brings words, files or reactions in front of somebody else. Reading, reporting, blocking, deleting and leaving go on
 * without it: nobody has to agree to something to get away from a chat.
 */
import { BUDDY_RULES_CODE, BUDDY_RULES_VERSION, buddyRulesSchema } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation } from "../../utils/unique-index.js";

export async function hasAcceptedRules(userId: string): Promise<boolean> {
  const row = await prisma.buddyRulesAccepted.findUnique({ where: { userId }, select: { version: true } });
  return row !== null && row.version >= BUDDY_RULES_VERSION;
}

export async function assertRulesAccepted(userId: string): Promise<void> {
  if (!(await hasAcceptedRules(userId))) throw new AppError(403, "Open Buddy Chat and accept its rules first.", { code: BUDDY_RULES_CODE });
}

/** The first time counts: accepting the same rules again changes nothing. */
export async function acceptRules(userId: string, body: unknown, now = new Date()): Promise<void> {
  const { version } = buddyRulesSchema.parse(body);
  if (await hasAcceptedRules(userId)) return;
  const row = { version, acceptedAt: now };
  try {
    await prisma.buddyRulesAccepted.upsert({ where: { userId }, create: { userId, ...row }, update: row, select: { userId: true } });
  } catch (error) {
    // Two windows at the same moment: the other one stored it.
    if (!isUniqueViolation(error)) throw error;
  }
}
