/**
 * What the live connection will tell (model BuddyEvent). Ids and numbers, never text; the browser then asks for what changed.
 * Written as the LAST statement of its transaction, with the database's own clock in UTC: its CURRENT_TIMESTAMP follows the time
 * zone of each connection, and readers compare these times.
 *
 * For everybody in the chat (userId null):
 *   message   `seq` is new
 *   change    `seq` is different: edited, deleted, another reaction, another reply in its thread
 *   chat      the chat itself: name, description, who can send, archived, its people or their roles
 *   receipt   somebody read up to `seq`. Only while readers' names are shown (receipts on, small chat): ask GET .../reads
 * For one person, on all their devices:
 *   added     they are in this chat from now on
 *   removed   they left, or were taken out: their connection must stop getting this chat
 *   read      they read up to `seq` on another device
 *   draft     their draft of this chat changed
 *   mine      they muted it, or made it a favourite
 *   files     a file of theirs was checked, or a message that waited for its files was sent or could not be
 *   contact   their buddies, requests or blocks changed. chatId is 0
 *   private   something of their Private chat changed: devices, keys, or a message waits (services/buddy/private/). It never says what, or of whom. chatId is 0
 */
import { Prisma } from "@prisma/client";
import type { BuddyDb } from "./tx.js";

export type BuddyChatEventKind = "message" | "change" | "chat" | "receipt";
export type BuddyPersonEventKind = "added" | "removed" | "read" | "draft" | "mine" | "files" | "contact" | "private";
export type BuddyEventInput = { chatId: number; seq?: number } & ({ kind: BuddyChatEventKind; userId?: undefined } | { kind: BuddyPersonEventKind; userId: string });

export const NO_CHAT = 0;

export async function tell(tx: BuddyDb, events: readonly BuddyEventInput[]): Promise<void> {
  if (events.length === 0) return;
  const rows = events.map((e) => Prisma.sql`(${e.chatId}, ${e.userId ?? null}, ${e.kind}, ${e.seq ?? null}, UTC_TIMESTAMP(3))`);
  await tx.$executeRaw`INSERT INTO \`BuddyEvent\` (\`chatId\`, \`userId\`, \`kind\`, \`seq\`, \`createdAt\`) VALUES ${Prisma.join(rows)}`;
}
