/** What is only mine in a chat: how far I read, my draft, mute and favourite. These lock my own row, not the chat (tx.ts). */
import { BUDDY_EVERYONE, buddyDraftSchema, buddyMineSchema, buddyReadSchema, BUDDY_LIMITS, type BuddyMute, type BuddyReads } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { assertActive, lockOwnView, openChat, type BuddyAccess } from "./access.js";
import { assertFits, cleanBuddyHtml, isEmptyBody, mentionedIds, renderBody } from "./body.js";
import { namesOfReaders } from "./chats.js";
import { tell } from "./events.js";
import type { BuddyCaller } from "./gate.js";
import { chatCipher, draftItem } from "./keys.js";
import { countMembersNow } from "./member-rows.js";
import { hidersOfReads, showsReads } from "./privacy.js";
import { sameMoment } from "./shared-read.js";
import { buddyTx } from "./tx.js";

/**
 * Only forward, and never past the newest message.
 *
 * Asked before the transaction, and decided by the one statement that writes: it moves the mark only while the person is in the chat and
 * only if it is still behind. What it did not move, somebody else's window of the same person moved, or they are out of the chat: read again.
 */
export async function markRead(caller: BuddyCaller, chatId: number, input: unknown): Promise<{ lastReadSeq: number }> {
  const { seq } = buddyReadSchema.parse(input);
  const { chat, member } = await openInChat(caller, chatId);
  const lastReadSeq = Math.min(seq, chat.lastSeq);
  if (lastReadSeq <= member.lastReadSeq) return { lastReadSeq: member.lastReadSeq };
  // Nobody is told of what somebody hides, not even that something was read.
  const shown = namesOfReaders(caller, await countMembersNow(caller, chatId)) && (await showsReads(caller));
  const moved = await buddyTx(async (tx) => {
    const { count } = await tx.buddyChatMember.updateMany({ where: { chatId, userId: caller.id, leftAt: null, lastReadSeq: { lt: lastReadSeq } }, data: { lastReadSeq } });
    if (count > 0) await tell(tx, [{ chatId, kind: "read", userId: caller.id, seq: lastReadSeq }, ...(shown ? [{ chatId, kind: "receipt" as const, seq: lastReadSeq }] : [])]);
    return count > 0;
  });
  return { lastReadSeq: moved ? lastReadSeq : (await openInChat(caller, chatId)).member.lastReadSeq };
}
async function openInChat(caller: BuddyCaller, chatId: number): Promise<BuddyAccess> {
  const access = await openChat(prisma, caller, chatId);
  assertActive(access);
  return access;
}

export async function getReads(caller: BuddyCaller, chatId: number): Promise<BuddyReads> {
  await openInChat(caller, chatId);
  // One more than may be shown tells that there are too many. The same for everybody in the chat, who all ask when somebody has read it.
  const reads = await sameMoment(`reads ${caller.orgId} ${chatId}`, () =>
    prisma.buddyChatMember.findMany({ where: { chatId, leftAt: null }, orderBy: { userId: "asc" }, select: { userId: true, lastReadSeq: true, fromSeq: true }, take: BUDDY_LIMITS.smallGroupPeople + 1 })
  );
  if (!namesOfReaders(caller, reads.length)) return { reads: [] };
  const hidden = await hidersOfReads([caller.id, ...reads.map((read) => read.userId)]);
  return { reads: hidden.has(caller.id) ? [] : reads.filter((read) => !hidden.has(read.userId)) };
}

export async function saveDraft(caller: BuddyCaller, chatId: number, input: unknown): Promise<void> {
  const body = cleanBuddyHtml(buddyDraftSchema.parse(input).html);
  await buddyTx(async (tx) => {
    const { chat } = await lockOwnView(tx, caller, chatId);
    const key = { chatId, userId: caller.id };
    if (isEmptyBody(body)) {
      const { count } = await tx.buddyDraft.deleteMany({ where: key });
      if (count === 0) return;
    } else {
      // Only people in the chat keep their mention: a draft must not turn an id into a name.
      const members = await tx.buddyChatMember.findMany({ where: { chatId, leftAt: null, userId: { in: mentionedIds(body) } }, select: { userId: true } });
      const people = await tx.user.findMany({ where: { id: { in: members.map((m) => m.userId) } }, select: { id: true, name: true } });
      const html = renderBody(body, new Map([[BUDDY_EVERYONE, BUDDY_EVERYONE], ...people.map((p) => [p.id, p.name] as const)]));
      assertFits(html);
      const bodyEnc = chatCipher(caller, chat).seal(html, draftItem(caller.id), "body");
      await tx.buddyDraft.upsert({ where: { chatId_userId: key }, create: { ...key, bodyEnc }, update: { bodyEnc }, select: { chatId: true } });
    }
    await tell(tx, [{ ...key, kind: "draft" }]);
  });
}

const HOUR_MS = 3_600_000;
/** "Always" is a date nobody will see: one column answers the question. */
const ALWAYS = new Date("9000-01-01T00:00:00.000Z");
function muteUntil(mute: BuddyMute): Date | null {
  if (mute === "OFF") return null;
  if (mute === "ALWAYS") return ALWAYS;
  return new Date(Date.now() + { HOUR: HOUR_MS, DAY: 24 * HOUR_MS, WEEK: 7 * 24 * HOUR_MS }[mute]);
}

export async function changeMine(caller: BuddyCaller, chatId: number, input: unknown): Promise<void> {
  const { mute, favourite } = buddyMineSchema.parse(input);
  await buddyTx(async (tx) => {
    await lockOwnView(tx, caller, chatId);
    const data = { ...(mute === undefined ? {} : { mutedUntil: muteUntil(mute) }), ...(favourite === undefined ? {} : { favourite }) };
    await tx.buddyChatMember.update({ where: { chatId_userId: { chatId, userId: caller.id } }, data, select: { userId: true } });
    await tell(tx, [{ chatId, kind: "mine", userId: caller.id }]);
  });
}
