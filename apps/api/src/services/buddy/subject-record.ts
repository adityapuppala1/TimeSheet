/**
 * Download my data and the anonymiser, for Buddy Chat.
 *
 * DOWNLOAD MY DATA gives a person what THEY wrote: their messages with the names of the files they sent, what they did not send yet, drafts, the reports they made, what they asked for
 * and decided about investigations, and what they chose about notices and what others see. Never what others wrote, nor who they are. That there was an investigation about them is not said there. The file HR
 * prepares holds none of it: nobody else may read a chat, and that stays so here. It says to HR in how many ended investigations the person was named.
 *
 * ERASING empties their messages and deletes their files (the place in the chat stays, as when somebody deletes one) and removes their reactions, drafts, saved
 * messages, buddies, requests and blocks, what they chose about notices, and what reports hold of them (reports/upkeep.ts), and how investigations named them (investigations/upkeep.ts). Kept: that they were in a chat, as an id that no longer names anybody.
 *
 * PRIVATE CHAT (private/records.ts) adds devices and times to the person's own file, never a text, because the server has none, and is erased with the rest.
 *
 * NOT WHILE A CHAT OF THEIRS IS HELD because of somebody else (hold.ts): their messages are part of what must be kept. Then nothing of
 * the person is erased, and HR is told why. HR sees it before asking (buddyHoldsErase) and it is asked again with each chat locked.
 */
import type { Prisma } from "@prisma/client";
import { HR_RETENTION_BLOCKER_TEXT, type BuddyOutsideHours } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { BUDDY_EXPORT_LETTERS, buddyPlainText } from "./body.js";
import { tell, type BuddyEventInput } from "./events.js";
import { releaseFiles } from "./files/rows.js";
import { splitFileNotes } from "./files/trailer.js";
import { holdDay, isInHeldPrivateChat, lockUnlessHeld, wasInHeldChat } from "./hold.js";
import { chatCipher, draftItem, fileItem, messageItem, pendingItem, type ChatCipher } from "./keys.js";
import { endedAbout, eraseFromInvestigations, hasInvestigationTraces, investigationsForExport } from "./investigations/upkeep.js";
import { tellPrivate } from "./private/events.js";
import { erasePrivate, hasPrivateTraces, privateForExport } from "./private/records.js";
import { eraseFromReports, hasReportTraces, reportsForExport } from "./reports/upkeep.js";
import { isWrongKeys, getWorkspaceKey } from "./workspace-key.js";

export const BUDDY_EXPORT_KEYS = ["chat", "kind", "sentAt", "editedAt", "text"] as const;
type ExportRow = Record<(typeof BUDDY_EXPORT_KEYS)[number], string | null>;
export interface BuddyExport {
  rows: ExportRow[];
  note: string | null;
}

const EXPORT_MESSAGES = 10_000;
export const BUDDY_EXPORT_HR_NOTE = "Chat messages are never included in this file. The person can download what they wrote themselves.";
const NOT_READABLE = "Some messages could not be opened on this server and are left out.";
const OUTSIDE_HOURS_WORDS: Record<BuddyOutsideHours, string> = { WORKSPACE: "as the workspace says", HOLD: "no", SEND: "yes" };

async function rulesForExport(userId: string): Promise<ExportRow[]> {
  const row = await prisma.buddyRulesAccepted.findUnique({ where: { userId } });
  return row ? [{ chat: null, kind: "Rules accepted", sentAt: row.acceptedAt.toISOString(), editedAt: null, text: `The rules of Buddy Chat, version ${row.version}` }] : [];
}

/** What the person chose, in one row. Nothing when they never changed anything. */
async function choicesForExport(userId: string): Promise<ExportRow[]> {
  const row = await prisma.buddyPersonChoice.findUnique({ where: { userId } });
  if (!row) return [];
  const yes = (on: boolean) => (on ? "yes" : "no");
  const said = [
    ["Notices about messages", yes(row.notices)], ["Text in notices", yes(row.showText)], ["Notices outside working hours", OUTSIDE_HOURS_WORDS[row.outsideHours as BuddyOutsideHours] ?? row.outsideHours],
    ["Email about missed mentions", yes(row.emailMentions)], ["Hide what I have read", yes(row.hideReads)], ["Hide my status", yes(row.hideStatus)]
  ];
  return [{ chat: null, kind: "Your choices", sentAt: null, editedAt: row.updatedAt.toISOString(), text: said.map((pair) => pair.join(": ")).join("; ") }];
}

export async function buddyForExport(edition: "self" | "hr", userId: string): Promise<BuddyExport> {
  if (edition === "hr") {
    const ended = await endedAbout(userId);
    const investigations = ended === 1 ? "investigation" : "investigations";
    return { rows: [], note: ended === 0 ? BUDDY_EXPORT_HR_NOTE : `${BUDDY_EXPORT_HR_NOTE} Named in ${ended} ended ${investigations}.` };
  }
  const [privately, chats, chosen] = await Promise.all([privateForExport(userId), prisma.buddyChat.findMany({ where: { members: { some: { userId } }, wrappedKey: { not: null } }, select: { id: true, kind: true, wrappedKey: true } }), Promise.all([rulesForExport(userId), choicesForExport(userId)]).then((rows) => rows.flat())]);
  const chatId = { in: chats.map((c) => c.id) };
  const [messages, drafts, pending, uploads] = await Promise.all([
    prisma.buddyMessage.findMany({ where: { chatId, senderId: userId, deletedAt: null }, orderBy: [{ sentAt: "desc" }, { chatId: "asc" }, { seq: "desc" }], take: EXPORT_MESSAGES + 1, select: { chatId: true, seq: true, id: true, threadSeq: true, sentAt: true, editedAt: true, bodyEnc: true } }),
    prisma.buddyDraft.findMany({ where: { userId, chatId }, orderBy: { chatId: "asc" }, select: { chatId: true, updatedAt: true, bodyEnc: true } }),
    prisma.buddyPendingSend.findMany({ where: { senderId: userId, chatId }, orderBy: { createdAt: "asc" }, select: { id: true, chatId: true, createdAt: true, bodyEnc: true } }),
    prisma.buddyFile.findMany({ where: { ownerId: userId, chatId, seq: null }, orderBy: { createdAt: "asc" }, select: { id: true, chatId: true, createdAt: true, nameEnc: true, purpose: true } })
  ]);
  const { ciphers, reports, investigations } = await openedFor(chats, userId);
  if (messages.length + drafts.length + pending.length + uploads.length + reports.length + investigations.length === 0) return { rows: [...privately.rows, ...chosen], note: privately.note };
  let unreadable = 0;
  const textOf = (id: number, stored: Uint8Array | null, item: string): string | null => {
    const text = ciphers.get(id)?.tryOpen(stored, item, "body") ?? null;
    if (text === null) unreadable += 1;
    if (text === null) return null;
    const { html, files } = splitFileNotes(text);
    return [buddyPlainText(html, BUDDY_EXPORT_LETTERS), ...files.map((file) => `[File: ${file.name}]`)].filter((part) => part !== "").join(" ");
  };
  const chatName = (id: number) => `${chats.find((c) => c.id === id)?.kind === "GROUP" ? "Group" : "Chat with one person"} ${id}`;
  const written = messages.slice(0, EXPORT_MESSAGES).reverse().map((m): ExportRow => ({ chat: chatName(m.chatId), kind: m.threadSeq === null ? "Message" : "Reply in a thread", sentAt: m.sentAt.toISOString(), editedAt: m.editedAt?.toISOString() ?? null, text: textOf(m.chatId, m.bodyEnc, messageItem(m.seq, m.id)) }));
  const waiting = drafts.map((d): ExportRow => ({ chat: chatName(d.chatId), kind: "Draft, not sent", sentAt: null, editedAt: d.updatedAt.toISOString(), text: textOf(d.chatId, d.bodyEnc, draftItem(userId)) }));
  const unsent = pending.map((p): ExportRow => ({ chat: chatName(p.chatId), kind: "Message that waits for its files", sentAt: null, editedAt: p.createdAt.toISOString(), text: textOf(p.chatId, p.bodyEnc, pendingItem(p.id)) }));
  const uploaded = uploads.map((f): ExportRow => {
    const name = ciphers.get(f.chatId)?.tryOpen(f.nameEnc, fileItem(f.id), "name") ?? null;
    return { chat: chatName(f.chatId), kind: f.purpose === "GROUP_PICTURE" ? "Picture for the group" : "File, not sent", sentAt: null, editedAt: f.createdAt.toISOString(), text: name === null ? null : `[File: ${name}]` };
  });
  const reported = reports.map((r): ExportRow => ({ chat: r.isPrivate ? "Private chat" : chatName(r.chatId), kind: "Your report of a message", sentAt: r.at.toISOString(), editedAt: null, text: r.text }));
  const investigated = investigations.map((r): ExportRow => ({ chat: null, kind: r.kind, sentAt: r.at.toISOString(), editedAt: null, text: r.text }));
  const notes = [...(messages.length > EXPORT_MESSAGES ? [`Only the newest ${EXPORT_MESSAGES} messages are listed.`] : []), ...(unreadable > 0 ? [NOT_READABLE] : []), ...(privately.note === null ? [] : [privately.note])];
  return { rows: [...written, ...waiting, ...unsent, ...uploaded, ...reported, ...investigated, ...privately.rows, ...chosen].filter((row) => row.text !== null), note: notes.length > 0 ? notes.join(" ") : null };
}

/** Of a server without the right keys: none. The rest of the person's file must still be made. */
async function openedFor(chats: readonly { id: number; wrappedKey: string | null }[], userId: string): Promise<{ ciphers: Map<number, ChatCipher>; reports: Awaited<ReturnType<typeof reportsForExport>>; investigations: Awaited<ReturnType<typeof investigationsForExport>> }> {
  const { orgId } = requireTenantContext();
  const ciphers = new Map<number, ChatCipher>();
  let reports: Awaited<ReturnType<typeof reportsForExport>> = [];
  let investigations: Awaited<ReturnType<typeof investigationsForExport>> = [];
  const asked = await Promise.all([prisma.buddyInvestigation.findFirst({ where: { askedById: userId }, select: { id: true } }), prisma.buddyInvestigationApproval.findFirst({ where: { approverId: userId }, select: { approverId: true } }), prisma.buddyReport.findFirst({ where: { reporterId: userId }, select: { id: true } })]);
  // Without anything of it there may be no key either.
  if (chats.length === 0 && !asked.some(Boolean)) return { ciphers, reports, investigations };
  try {
    const holder = { orgId, workspaceKey: await getWorkspaceKey(orgId) };
    for (const chat of chats) ciphers.set(chat.id, chatCipher(holder, chat));
    reports = await reportsForExport(holder, userId);
    investigations = await investigationsForExport(holder, userId);
  } catch (error) {
    if (!isWrongKeys(error)) throw error;
  }
  return { ciphers, reports, investigations };
}

/* ---------- Erasing ---------- */

/** One item for all of it: the nightly job goes on deleting old messages while an erase waits for approval, and the plan must not change
 *  under it for that. */
const EVERYTHING = "all";

export async function buddyEraseItems(db: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const chatId = { in: await chatsOf(db, userId) };
  const [message, reaction, draft, saved, contact, choice, rules, mention, file, pending, pin, reports, investigations, privately] = await Promise.all([
    db.buddyMessage.findFirst({ where: { chatId, senderId: userId, bodyEnc: { not: null } }, select: { seq: true } }),
    db.buddyReaction.findFirst({ where: { chatId, userId }, select: { seq: true } }),
    db.buddyDraft.findFirst({ where: { userId }, select: { chatId: true } }),
    db.buddySaved.findFirst({ where: { userId }, select: { seq: true } }),
    db.buddyContact.findFirst({ where: { OR: [{ userId }, { otherId: userId }] }, select: { userId: true } }),
    db.buddyPersonChoice.findUnique({ where: { userId }, select: { userId: true } }),
    db.buddyRulesAccepted.findUnique({ where: { userId }, select: { userId: true } }),
    db.buddyMention.findFirst({ where: { userId }, select: { seq: true } }),
    db.buddyFile.findFirst({ where: { ownerId: userId }, select: { id: true } }),
    db.buddyPendingSend.findFirst({ where: { senderId: userId }, select: { id: true } }),
    db.buddyPin.findFirst({ where: { byId: userId }, select: { seq: true } }),
    hasReportTraces(db, userId),
    hasInvestigationTraces(db, userId),
    hasPrivateTraces(db, userId)
  ]);
  return message || reaction || draft || saved || contact || choice || rules || mention || file || pending || pin || reports || investigations || privately ? [EVERYTHING] : [];
}

const chatsOf = async (db: Prisma.TransactionClient, userId: string): Promise<number[]> => (await db.buddyChatMember.findMany({ where: { userId }, orderBy: { chatId: "asc" }, select: { chatId: true } })).map((m) => m.chatId);

/** Would erasing them take something out of a chat that is held? Nothing left to erase is no reason to refuse. */
export const buddyHoldsErase = async (db: Prisma.TransactionClient, userId: string, items: readonly string[], today: string): Promise<boolean> => items.length > 0 && ((await wasInHeldChat(db, userId, today)) || (await isInHeldPrivateChat(db, userId, today)));

/**
 * Empties what this person wrote and reacted to in one chat, which is locked. Every message that is different now gets a change number of
 * its own, so that devices ask for it and drop the text: their messages, the first message of a thread they answered in (it counts its
 * replies), and what they had reacted to. One number for all of them would not do: a page of changes never ends inside a number.
 * Answers the last of these messages, or null when there was nothing.
 */
async function emptyIn(tx: Prisma.TransactionClient, chatId: number, userId: string, now: Date): Promise<number | null> {
  const { lastChangeSeq: before } = await tx.buddyChat.findUniqueOrThrow({ where: { id: chatId }, select: { lastChangeSeq: true } });
  const changed = await tx.$executeRaw`
    UPDATE \`BuddyMessage\` m JOIN (
      SELECT o.seq AS seq FROM \`BuddyMessage\` o WHERE o.chatId = ${chatId} AND o.senderId = ${userId} AND o.bodyEnc IS NOT NULL
      UNION SELECT t.threadSeq FROM \`BuddyMessage\` t WHERE t.chatId = ${chatId} AND t.senderId = ${userId} AND t.bodyEnc IS NOT NULL AND t.threadSeq IS NOT NULL
      UNION SELECT r.seq FROM \`BuddyReaction\` r WHERE r.chatId = ${chatId} AND r.userId = ${userId}
    ) c ON c.seq = m.seq SET m.changeSeq = ${before} + m.seq WHERE m.chatId = ${chatId}`;
  if (changed === 0) return null;
  const last = await tx.buddyMessage.findFirstOrThrow({ where: { chatId, changeSeq: { gt: before } }, orderBy: { changeSeq: "desc" }, select: { seq: true, changeSeq: true } });
  await tx.buddyChat.update({ where: { id: chatId }, data: { lastChangeSeq: last.changeSeq }, select: { id: true } });
  // What others put on these messages goes too, as for any deleted message.
  await tx.$executeRaw`DELETE r FROM \`BuddyReaction\` r JOIN \`BuddyMessage\` m ON m.chatId = r.chatId AND m.seq = r.seq WHERE r.chatId = ${chatId} AND (m.senderId = ${userId} OR r.userId = ${userId})`;
  await tx.$executeRaw`DELETE s FROM \`BuddySaved\` s JOIN \`BuddyMessage\` m ON m.chatId = s.chatId AND m.seq = s.seq WHERE s.chatId = ${chatId} AND m.senderId = ${userId}`;
  await tx.$executeRaw`DELETE x FROM \`BuddyMention\` x JOIN \`BuddyMessage\` m ON m.chatId = x.chatId AND m.seq = x.seq WHERE x.chatId = ${chatId} AND m.senderId = ${userId}`;
  await tx.$executeRaw`DELETE p FROM \`BuddyPin\` p JOIN \`BuddyMessage\` m ON m.chatId = p.chatId AND m.seq = p.seq WHERE p.chatId = ${chatId} AND m.senderId = ${userId}`;
  await tx.buddyMessage.updateMany({ where: { chatId, senderId: userId, bodyEnc: { not: null } }, data: { bodyEnc: null, deletedAt: now, deletedById: null } });
  return last.seq;
}

/** The group they put a picture up for is back to its initials. The file itself goes with their others. */
async function clearPictureOf(tx: Prisma.TransactionClient, chatId: number, userId: string): Promise<boolean> {
  const theirs = await tx.buddyFile.findMany({ where: { chatId, ownerId: userId, purpose: "GROUP_PICTURE" }, select: { id: true } });
  if (theirs.length === 0) return false;
  return (await tx.buddyChat.updateMany({ where: { id: chatId, pictureId: { in: theirs.map((f) => f.id) } }, data: { pictureId: null } })).count > 0;
}

/**
 * Part of the HR erase transaction, and its last large part: from here on the person's chats are locked until it is over, and people wait
 * who write in them. It is the one place that locks several chats, always in the order of their ids, and it comes after the locks of the
 * HR record. Should it ever wait for somebody who waits for it, the database ends one of the two and that one can be tried again.
 */
export async function eraseBuddyTx(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<void> {
  const today = holdDay(now);
  const events: BuddyEventInput[] = [];
  for (const chatId of await chatsOf(tx, userId)) {
    if (!(await lockUnlessHeld(tx, chatId, today))) throw new AppError(409, HR_RETENTION_BLOCKER_TEXT.CHAT_HELD, { code: "HR_RETENTION_BLOCKED" });
    const seq = await emptyIn(tx, chatId, userId, now);
    if (seq !== null) events.push({ chatId, kind: "change", seq });
    if (await clearPictureOf(tx, chatId, userId)) events.push({ chatId, kind: "chat" });
  }
  // Sent and unsent ones, and pictures of groups. A sent file always has the sender of its message as its owner. The bytes go after the commit (files/rows.ts).
  await releaseFiles(tx, { ownerId: userId });
  await tx.buddyPendingSend.deleteMany({ where: { senderId: userId } });
  await tx.buddyPin.updateMany({ where: { byId: userId }, data: { byId: "" } });
  await tx.buddyDraft.deleteMany({ where: { userId } });
  await tx.buddySaved.deleteMany({ where: { userId } });
  await tx.buddyContact.deleteMany({ where: { OR: [{ userId }, { otherId: userId }] } });
  await tx.buddyMention.deleteMany({ where: { userId } });
  await tx.buddyPersonChoice.deleteMany({ where: { userId } });
  await tx.buddyRulesAccepted.deleteMany({ where: { userId } });
  // Their private chats come after all other chats, by id.
  const told = await erasePrivate(tx, userId, now);
  // After all chats: whoever reports a message holds its chat, so no report about them, and none of theirs, is stored behind this.
  await eraseFromReports(tx, userId);
  await eraseFromInvestigations(tx, userId);
  await tell(tx, events);
  await tellPrivate(tx, told);
}
