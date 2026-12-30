/**
 * GET /buddy/chats/:chatId/messages/:seq/notice: may a short notice be shown to this person, and what is in it? Asked by the browser after a live event
 * with `notify`. Everything that speaks against it is decided here, and only "nothing to show" is answered: that somebody is muted, blocked or
 * outside their working hours is nobody's business, and never leaves the server.
 */
import type { BuddyNoticeAnswer } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { isGroup, openChat } from "../access.js";
import { buddyPlainText, mentions } from "../body.js";
import { groupName } from "../chats.js";
import { blockedBy } from "../direct.js";
import type { BuddyCaller } from "../gate.js";
import { chatCipher } from "../keys.js";
import { findMessage } from "../message-read.js";
import { openMessage } from "../message-view.js";
import { namePeople } from "../people.js";
import { choicesOf, isQuietFor } from "./choices.js";

const TEXT_LETTERS = 140;
/** Older than this is not news: a browser that comes back shows the badge. */
const NEWS_MS = 10 * 60_000;
const NOTHING: BuddyNoticeAnswer = { notice: null };

export async function getNotice(caller: BuddyCaller, chatId: number, seq: number, now = new Date()): Promise<BuddyNoticeAnswer> {
  const access = await openChat(prisma, caller, chatId);
  const row = await findMessage(prisma, access, seq);
  const { member, active } = access;
  const senderId = row.senderId;
  if (!active || caller.readOnly || senderId === null || senderId === caller.id || row.kind !== "TEXT" || row.deletedAt !== null) return NOTHING;
  if (seq <= member.lastReadSeq || (member.mutedUntil !== null && member.mutedUntil > now) || now.getTime() - row.sentAt.getTime() > NEWS_MS) return NOTHING;
  const { html, files, sticker } = openMessage(chatCipher(caller, access.chat), row);
  const group = isGroup(access);
  if (html === null || (group && !mentions(html, caller.id))) return NOTHING;
  const [choices, blocked] = await Promise.all([choicesOf(caller.id), blockedBy(caller.id, [senderId])]);
  if (!choices.notices || blocked.has(senderId) || (await isQuietFor(caller.id, choices.outsideHours, caller.settings, now))) return NOTHING;
  const [sender] = await namePeople(caller.orgId, [senderId]);
  const words = () => (sticker === undefined ? buddyPlainText(html, TEXT_LETTERS) || files.map((f) => f.name).join(", ").slice(0, TEXT_LETTERS) : "Sent a sticker");
  return {
    notice: {
      chatId,
      seq,
      threadSeq: row.threadSeq !== null && row.threadSeq > member.fromSeq ? row.threadSeq : null,
      why: group ? "MENTION" : "DIRECT",
      sender,
      chatName: group ? groupName(caller, access) : null,
      text: caller.settings.showTextInNotifications && choices.showText ? words() : null
    }
  };
}
