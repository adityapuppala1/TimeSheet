/**
 * LEGAL HOLD, for all of Buddy Chat. A chat is held while anybody who is or was in it is on hold (HR retention, "Put on hold"), and while an
 * approved investigation of it runs (investigations/): from the second approval until access ends. There is this one rule, and three things
 * follow from it:
 *   - the nightly job deletes nothing in the chat (retention.ts);
 *   - nobody edits or deletes a message in it (message-write.ts);
 *   - nobody who was in it can be erased: HR gets the reason instead (subject-record.ts, hr-retention/anonymiser.ts).
 * It is asked again after the chat was locked, each time: a hold that was set a moment ago counts at once.
 *
 * PRIVATE CHATS (private/) have a query of their own, over the two people: nothing about them stands in BuddyChatMember. A hold on either keeps the entries, which say that something was
 * sent, by whom and when. It does not reach the text: the server never had it, and what is on the devices goes on being deleted there.
 *
 * NOBODY IN THE CHAT IS TOLD. Only HR knows who is on hold, so no answer of /api/buddy may say or show it. The words are the same for both reasons:
 * nobody can tell a hold from an investigation.
 */
import { Prisma } from "@prisma/client";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import type { BuddyDb } from "./tx.js";

/** The day a hold is compared with, as HR retention does it. */
export const holdDay = (now = new Date()): string => hrChecklistToday(now);

/** The people on hold that day (HrRetentionCase, the same rule as hrRetentionHoldInForce). */
export const heldPeople = (today: string) => Prisma.sql`SELECT h.subjectUserId FROM \`HrRetentionCase\` h WHERE h.status = 'HELD' AND h.subjectUserId IS NOT NULL AND (h.holdUntil IS NULL OR h.holdUntil >= ${today})`;
/** An investigation of the chat runs now, by the clock of the database. */
const isInvestigated = (chatId: Prisma.Sql) => Prisma.sql`EXISTS (SELECT 1 FROM \`BuddyInvestigationChat\` ic JOIN \`BuddyInvestigation\` i ON i.id = ic.investigationId WHERE ic.chatId = ${chatId} AND i.state = 'APPROVED' AND i.accessEndsAt > UTC_TIMESTAMP(3))`;
/** The rule, for use inside a query. */
export const isHeld = (chatId: Prisma.Sql, today: string) => Prisma.sql`(EXISTS (SELECT 1 FROM \`BuddyChatMember\` p WHERE p.chatId = ${chatId} AND p.userId IN (${heldPeople(today)})) OR ${isInvestigated(chatId)})`;

/** For a chat that is locked already. */
export async function isChatHeld(tx: BuddyDb, chatId: number, today = holdDay()): Promise<boolean> {
  const id = Prisma.sql`${chatId}`;
  const [{ held }] = await tx.$queryRaw<{ held: number | bigint }[]>`SELECT ${isHeld(id, today)} AS held`;
  return Number(held) !== 0;
}
/** Locks the chat. false: it is held, so nothing may go. */
export async function lockUnlessHeld(tx: BuddyDb, chatId: number, today: string): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM \`BuddyChat\` WHERE id = ${chatId} FOR UPDATE`;
  return !(await isChatHeld(tx, chatId, today));
}

/** Is any chat held that this person is or was in? */
export async function wasInHeldChat(db: BuddyDb, userId: string, today: string): Promise<boolean> {
  const held = isHeld(Prisma.sql`m.chatId`, today);
  const rows = await db.$queryRaw<unknown[]>`SELECT m.chatId FROM \`BuddyChatMember\` m WHERE m.userId = ${userId} AND ${held} LIMIT 1`;
  return rows.length > 0;
}

/* ---------- Private chats ---------- */

/** The rule for the two people of a private chat, for use inside a query. Of one who was erased the id is null, and the other one still counts. */
export const isPairHeld = (firstId: Prisma.Sql, secondId: Prisma.Sql, today: string) => Prisma.sql`(COALESCE(${firstId} IN (${heldPeople(today)}), 0) OR COALESCE(${secondId} IN (${heldPeople(today)}), 0))`;
const PAIR = [Prisma.sql`c.firstId`, Prisma.sql`c.secondId`] as const;

/** Locks the private chat, so that nothing is sent in it meanwhile. false: it is held, so no entry may go. */
export async function lockPrivateUnlessHeld(tx: BuddyDb, chatId: number, today: string): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM \`BuddyPrivateChat\` WHERE id = ${chatId} FOR UPDATE`;
  const rows = await tx.$queryRaw<unknown[]>`SELECT c.id FROM \`BuddyPrivateChat\` c WHERE c.id = ${chatId} AND ${isPairHeld(...PAIR, today)}`;
  return rows.length === 0;
}

/** Is any private chat of this person held? */
export async function isInHeldPrivateChat(db: BuddyDb, userId: string, today: string): Promise<boolean> {
  const rows = await db.$queryRaw<unknown[]>`SELECT c.id FROM \`BuddyPrivateChat\` c WHERE (c.firstId = ${userId} OR c.secondId = ${userId}) AND ${isPairHeld(...PAIR, today)} LIMIT 1`;
  return rows.length > 0;
}
