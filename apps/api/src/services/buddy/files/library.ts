/** What was shared in one chat: pictures and video, other files, links, and pinned messages. Only from messages this person may see, the newest first. */
import type { Prisma } from "@prisma/client";
import { buddyLibraryQuery, type BuddyLibraryPage } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { knownChanges, openChat, visibleSeqs, type BuddyAccess } from "../access.js";
import { linksOf } from "../body.js";
import type { BuddyCaller } from "../gate.js";
import { chatCipher } from "../keys.js";
import { MESSAGE_SELECT, openFor, viewMessages } from "../message-view.js";
import { namePeople } from "../people.js";
import { FILE_SELECT, viewFile } from "./rows.js";

/** Links stand in encrypted texts, so each of them is opened. */
const MESSAGES_READ = 300;
const EMPTY: BuddyLibraryPage = { files: [], links: [], messages: [], people: [], cursor: null };

const CURSOR = /^(\d{1,10})(?:\.(\d{1,3}))?$/;
function cursorOf(cursor: string | undefined): { seq: number; place: number } | null {
  if (cursor === undefined) return null;
  const at = CURSOR.exec(cursor);
  if (!at || Number(at[1]) > 2_147_483_647) throw new AppError(422, "This page can't be found. Start again from the beginning.", { code: "BUDDY_CURSOR_INVALID" });
  return { seq: Number(at[1]), place: Number(at[2] ?? 0) };
}

async function filesPage(caller: BuddyCaller, access: BuddyAccess, kinds: string[], cursor: string | undefined, limit: number): Promise<BuddyLibraryPage> {
  const chatId = access.chat.id;
  const at = cursorOf(cursor);
  const older: Prisma.BuddyFileWhereInput = at === null ? {} : { OR: [{ seq: { lt: at.seq } }, { seq: at.seq, place: { gt: at.place } }] };
  const rows = await prisma.buddyFile.findMany({ where: { chatId, state: "CLEAN", kind: { in: kinds }, AND: [{ seq: visibleSeqs(access) }, older] }, orderBy: [{ seq: "desc" }, { place: "asc" }], take: limit + 1, select: FILE_SELECT });
  const page = rows.slice(0, limit);
  const messages = new Map((await prisma.buddyMessage.findMany({ where: { chatId, seq: { in: [...new Set(page.map((row) => row.seq!))] }, deletedAt: null }, select: { seq: true, threadSeq: true, senderId: true, sentAt: true } })).map((m) => [m.seq, m]));
  const cipher = chatCipher(caller, access.chat);
  const files = page.flatMap((row) => {
    const message = messages.get(row.seq!);
    return message ? [{ file: viewFile(cipher, row), seq: message.seq, threadSeq: message.threadSeq, senderId: message.senderId, sentAt: message.sentAt.toISOString() }] : [];
  });
  const last = page.at(-1);
  return { ...EMPTY, files, people: await namePeople(caller.orgId, files.map((f) => f.senderId)), cursor: rows.length > limit && last ? `${last.seq}.${last.place}` : null };
}

async function linksPage(caller: BuddyCaller, access: BuddyAccess, cursor: string | undefined, limit: number): Promise<BuddyLibraryPage> {
  const at = cursorOf(cursor);
  const rows = await prisma.buddyMessage.findMany({ where: { chatId: access.chat.id, kind: "TEXT", deletedAt: null, AND: [{ seq: visibleSeqs(access) }, at === null ? {} : { seq: { lt: at.seq } }] }, orderBy: { seq: "desc" }, take: MESSAGES_READ, select: MESSAGE_SELECT });
  const cipher = chatCipher(caller, access.chat);
  const links: BuddyLibraryPage["links"] = [];
  let looked = 0;
  // A message is never split between two pages, so one with many links can make a page a little longer.
  for (const row of rows) {
    if (links.length >= limit) break;
    looked += 1;
    const { html } = openFor(access, cipher, row);
    for (const url of new Set(linksOf(html ?? ""))) links.push({ url, seq: row.seq, threadSeq: row.threadSeq, senderId: row.senderId, sentAt: row.sentAt.toISOString() });
  }
  const more = looked < rows.length || rows.length === MESSAGES_READ;
  return { ...EMPTY, links, people: await namePeople(caller.orgId, links.map((l) => l.senderId)), cursor: more ? String(rows[looked - 1].seq) : null };
}

async function pinnedPage(caller: BuddyCaller, access: BuddyAccess): Promise<BuddyLibraryPage> {
  const pins = await prisma.buddyPin.findMany({ where: { chatId: access.chat.id, seq: visibleSeqs(access), changeSeq: knownChanges(access) }, orderBy: [{ at: "desc" }, { seq: "desc" }], select: { seq: true } });
  const rows = new Map((await prisma.buddyMessage.findMany({ where: { chatId: access.chat.id, seq: { in: pins.map((p) => p.seq) }, deletedAt: null }, select: MESSAGE_SELECT })).map((row) => [row.seq, row]));
  return { ...EMPTY, ...(await viewMessages(caller, access, pins.flatMap((p) => rows.get(p.seq) ?? []))) };
}

export async function getLibrary(caller: BuddyCaller, chatId: number, query: unknown): Promise<BuddyLibraryPage> {
  const { kind, cursor, limit } = buddyLibraryQuery.parse(query);
  const access = await openChat(prisma, caller, chatId);
  if (kind === "LINKS") return linksPage(caller, access, cursor, limit);
  if (kind === "PINNED") return pinnedPage(caller, access);
  return filesPage(caller, access, kind === "MEDIA" ? ["PICTURE", "VIDEO"] : ["DOCUMENT", "ARCHIVE", "AUDIO"], cursor, limit);
}
