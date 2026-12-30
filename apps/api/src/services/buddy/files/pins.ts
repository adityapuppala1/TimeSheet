/** Pinning a message for everybody in the chat: whoever may write there. It is part of the chat like a reaction, so devices learn of it as of any change of the message. */
import { BUDDY_FILE_LIMITS, buddyPinSchema, type BuddyMessageAnswer } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { lockChat, openChat } from "../access.js";
import { assertMayWrite, otherReachable } from "../direct.js";
import { tell } from "../events.js";
import type { BuddyCaller } from "../gate.js";
import { countReaction } from "../limits.js";
import { answerWith, findMessage } from "../message-read.js";
import { markChanged } from "../message-write.js";
import { chatTx } from "../tx.js";

export async function pinMessage(caller: BuddyCaller, chatId: number, seq: number, input: unknown): Promise<BuddyMessageAnswer> {
  const { on } = buddyPinSchema.parse(input);
  const reachable = await otherReachable(caller, await openChat(prisma, caller, chatId));
  await countReaction(caller);
  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    const row = await findMessage(tx, access, seq);
    await assertMayWrite(tx, caller, access, reachable);
    if (row.kind !== "TEXT" || row.deletedAt !== null) throw new AppError(409, "This message can't be pinned.", { code: "BUDDY_NOT_ALLOWED" });
    const there = await tx.buddyPin.findUnique({ where: { chatId_seq: { chatId, seq } }, select: { seq: true } });
    if ((there !== null) === on) return;
    if (!on) await tx.buddyPin.delete({ where: { chatId_seq: { chatId, seq } }, select: { seq: true } });
    else {
      if ((await tx.buddyPin.count({ where: { chatId } })) >= BUDDY_FILE_LIMITS.pinsMax) throw new AppError(409, `A chat can have ${BUDDY_FILE_LIMITS.pinsMax} pinned messages. Unpin one first.`, { code: "BUDDY_PINS_FULL" });
      await tx.buddyPin.create({ data: { chatId, seq, byId: caller.id, at: new Date(), changeSeq: access.chat.lastChangeSeq + 1 }, select: { seq: true } });
    }
    await markChanged(tx, access.chat, [seq]);
    await tell(tx, [{ chatId, kind: "change", seq }]);
  });
  return answerWith(caller, chatId, seq);
}
