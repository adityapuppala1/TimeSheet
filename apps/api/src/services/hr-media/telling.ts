/**
 * Telling people that they are mentioned: once, in the bell, never by an email of its own. Whoever hears about the item itself at that moment
 * gets one message that says both (`claimMention`, by the sender of that area); `tellMentioned` is for the others: an edit named them later.
 */
import { prisma } from "../../config/prisma.js";
import { deliverHrNotice, type HrNoticeCategory } from "../hr-notice.js";
import type { HrMediaOwnerKind } from "./core.js";

export const MENTIONED_TOO = " You are mentioned in it.";

/** True for the one who may tell it now. */
export async function claimMention(kind: HrMediaOwnerKind, ownerIds: readonly string[], userId: string): Promise<boolean> {
  const { count } = await prisma.hrTextMention.updateMany({ where: { ownerKind: kind, ownerId: { in: [...ownerIds] }, userId, current: true, told: false }, data: { told: true } });
  return count > 0;
}
/** It did not arrive. */
export const giveMentionBack = (kind: HrMediaOwnerKind, ownerIds: readonly string[], userId: string) => prisma.hrTextMention.updateMany({ where: { ownerKind: kind, ownerId: { in: [...ownerIds] }, userId, current: true }, data: { told: false } });

export interface MentionNotice {
  category: HrNoticeCategory;
  title: string;
  body: string;
  link: string;
}
/** `people`: who may see it now. `isCurrent`: asked before each person; false stops the run. */
export async function tellMentioned(kind: HrMediaOwnerKind, ownerIds: readonly string[], people: readonly { id: string; name: string }[], notice: MentionNotice, isCurrent: () => Promise<boolean>): Promise<number> {
  const waiting = new Set((await prisma.hrTextMention.findMany({ where: { ownerKind: kind, ownerId: { in: [...ownerIds] }, current: true, told: false }, select: { userId: true } })).map((m) => m.userId));
  let sent = 0;
  for (const person of people.filter((p) => waiting.has(p.id))) {
    if (!(await isCurrent())) return sent;
    if (!(await claimMention(kind, ownerIds, person.id))) continue;
    const { category, ...words } = notice;
    if (await deliverHrNotice(category, person, { ...words, email: false })) sent += 1;
    else await giveMentionBack(kind, ownerIds, person.id);
  }
  return sent;
}
