/** My chats: the list with its unread counts, one chat in full, and opening a chat with one person. Never anybody else's. */
import { Prisma } from "@prisma/client";
import { BUDDY_LIMITS, buddyChatsQuery, buddyDirectSchema, type BuddyChatList, type BuddyChatPreview, type BuddyChatSummary, type BuddyChatView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { ACCESS_COLUMNS, accessIn, addersOf, isGroup, isManager, isOwner, mayAdd, newestSeq, openChat, roleOf, sendersOf, sendRefused, type BuddyAccess } from "./access.js";
import { buddyPlainText } from "./body.js";
import { blockedBy, directKeyOf, otherIn, otherReachable, pairBlock, pairStates, writeBlock } from "./direct.js";
import { tell } from "./events.js";
import type { BuddyCaller } from "./gate.js";
import { CHAT_ITEM, chatCipher, draftItem, memberItem, newChatCipher } from "./keys.js";
import { MESSAGE_SELECT, openFor, peopleInNote, type MessageRow } from "./message-view.js";
import { activeOwners, countMembersNow, membersToWatch } from "./member-rows.js";
import { newThreads } from "./new-threads.js";
import { keepReachable, mayUseWhere, namePeople } from "./people.js";
import { showsReads } from "./privacy.js";
import { columnsOf, rowOf } from "./stored-rows.js";
import { buddyTx, type BuddyDb } from "./tx.js";
import { countUnread, isBehind, readTo, type CountedList, type UnreadCounts } from "./unread.js";

const PREVIEW_LETTERS = 140;

/* ---------- Summaries ---------- */

/** A former member keeps the name they knew. */
export function groupName(caller: BuddyCaller, access: BuddyAccess): string {
  const cipher = chatCipher(caller, access.chat);
  const name = access.active ? cipher.tryOpen(access.chat.titleEnc, CHAT_ITEM, "title") : cipher.tryOpen(access.member.leftTitleEnc, memberItem(caller.id), "title");
  return name ?? "Group";
}

function preview(caller: BuddyCaller, { access, newest: row, blocked }: ListedChat): BuddyChatPreview | null {
  if (!row) return null;
  const { html, system, files } = openFor(access, chatCipher(caller, access.chat), row);
  const folded = isGroup(access) && blocked;
  const text = html === null || folded ? null : buddyPlainText(html, PREVIEW_LETTERS);
  return { seq: row.seq, kind: row.kind === "SYSTEM" ? "SYSTEM" : "TEXT", senderId: row.senderId, text, ...(text !== null && files.length > 0 ? { files } : {}), system, deleted: row.deletedAt !== null, folded };
}

/** A chat as it stands in the list, with what one line of it needs. */
interface ListedChat {
  access: BuddyAccess;
  newest: MessageRow | null;
  hasDraft: boolean;
  /** The newest message is from somebody this person blocked. */
  blocked: boolean;
}

async function summaries(caller: BuddyCaller, listed: readonly ListedChat[]): Promise<{ chats: BuddyChatSummary[]; people: BuddyChatList["people"]; counts: UnreadCounts }> {
  if (listed.length === 0) return { chats: [], people: [], counts: new Map() };
  const accesses = listed.map(({ access }) => access);
  const counts = await countUnread(caller, accesses.filter(isBehind).map(readTo));
  const previews = listed.map((line) => preview(caller, line));
  const others = accesses.map((a) => otherIn(a.chat, caller.id));
  const people = await namePeople(caller.orgId, [...others, ...previews.flatMap((p) => [p?.senderId, ...peopleInNote(p?.system ?? null)])]);
  const now = new Date();
  const chats = listed.map(({ access, newest, hasDraft }, i): BuddyChatSummary => {
    const { chat, member, active } = access;
    const count = counts.get(chat.id);
    const last = active ? chat.lastMessageAt : (newest?.sentAt ?? null);
    const muted = member.mutedUntil !== null && member.mutedUntil > now;
    return {
      id: chat.id,
      kind: isGroup(access) ? "GROUP" : "DIRECT",
      name: isGroup(access) ? groupName(caller, access) : (people.find((p) => p.id === others[i])?.name ?? "Former user"),
      otherId: others[i],
      // Like the name: whoever left gets no later one, and the one of then may be gone.
      pictureId: active ? chat.pictureId : null,
      lastMessage: previews[i],
      lastMessageAt: last?.toISOString() ?? null,
      unread: count?.unread ?? 0,
      ...(count?.mentions ? { mentions: count.mentions } : {}),
      muted,
      mutedUntil: muted ? member.mutedUntil!.toISOString() : null,
      favourite: member.favourite,
      archived: active && chat.archivedAt !== null,
      left: !active,
      hasDraft
    };
  });
  return { chats, people, counts };
}

/* ---------- The list ---------- */

/** Where a page ended: favourite, time, chat. A chat somebody left stands at the time they left, so it tells nothing newer. */
const CURSOR = /^([01])\.(\d{1,15})\.(\d{1,10})$/;

/** Chosen by the member's row and the chat's, and only then, for those of the page, everything else. */
async function readList(caller: BuddyCaller, cursor: string | undefined, limit: number) {
  const at = CURSOR.exec(cursor ?? "");
  const sortAt = Prisma.sql`COALESCE(m.leftAt, c.lastMessageAt, c.createdAt)`;
  const [favourite, time, id] = at ? [Number(at[1]), new Date(Number(at[2])), Number(at[3])] : [0, new Date(0), 0];
  const after = at ? Prisma.sql`AND (m.favourite < ${favourite} OR (m.favourite = ${favourite} AND (${sortAt} < ${time} OR (${sortAt} = ${time} AND m.chatId < ${id}))))` : Prisma.empty;
  // A direct chat nobody has written in yet is shown to the one who opened it. The newest message is the newest this person may see.
  return prisma.$queryRaw<(Record<string, unknown> & { sortAt: Date; hasDraft: number | bigint; blocked: number | bigint })[]>`
    SELECT p.sortAt AS sortAt, ${ACCESS_COLUMNS}, ${columnsOf("n", MESSAGE_SELECT)}, d.userId IS NOT NULL AS hasDraft, b.userId IS NOT NULL AS blocked
    FROM (
      SELECT m.chatId AS chatId, m.favourite AS favourite, ${sortAt} AS sortAt FROM \`BuddyChatMember\` m JOIN \`BuddyChat\` c ON c.id = m.chatId
      WHERE m.userId = ${caller.id} AND (m.leftAt IS NULL OR m.toSeq IS NOT NULL) AND c.wrappedKey IS NOT NULL
        AND (c.kind = 'GROUP' OR c.lastSeq > 0 OR c.createdById = ${caller.id}) ${after}
      ORDER BY m.favourite DESC, sortAt DESC, m.chatId DESC LIMIT ${limit + 1}
    ) p
    JOIN \`BuddyChat\` c ON c.id = p.chatId
    JOIN \`BuddyChatMember\` m ON m.chatId = p.chatId AND m.userId = ${caller.id}
    LEFT JOIN \`BuddyMessage\` n ON n.chatId = p.chatId AND n.seq = IF(m.leftAt IS NULL, c.lastSeq, m.toSeq) AND n.seq > m.fromSeq
    LEFT JOIN \`BuddyDraft\` d ON d.chatId = p.chatId AND d.userId = ${caller.id}
    LEFT JOIN \`BuddyContact\` b ON b.userId = ${caller.id} AND b.otherId = n.senderId AND b.state = 'BLOCKED'
    ORDER BY p.favourite DESC, p.sortAt DESC, p.chatId DESC`;
}

export const listChats = async (caller: BuddyCaller, query: unknown): Promise<BuddyChatList> => (await listAndCounts(caller, query)).list;

/** `counted`: for the badge of the same answer, when every chat of this person is in the list. */
export async function listAndCounts(caller: BuddyCaller, query: unknown): Promise<{ list: BuddyChatList; counted: CountedList | null }> {
  const { cursor, limit } = buddyChatsQuery.parse(query);
  const rows = await readList(caller, cursor, limit);
  // The same rule as for opening one, asked again for each.
  const listed = rows.slice(0, limit).flatMap((row): ListedChat[] => {
    const access = accessIn(row);
    return access ? [{ access, newest: row.n_seq === null ? null : rowOf<MessageRow>(row, "n", MESSAGE_SELECT), hasDraft: Boolean(row.hasDraft), blocked: Boolean(row.blocked) }] : [];
  });
  const { counts, ...answer } = await summaries(caller, listed);
  const more = rows.length > limit;
  const last = rows[limit - 1];
  return {
    list: { ...answer, cursor: more ? `${Number(last.m_favourite)}.${last.sortAt.getTime()}.${Number(last.m_chatId)}` : null },
    counted: more || cursor !== undefined ? null : { accesses: listed.map(({ access }) => access), counts }
  };
}

/* ---------- One chat ---------- */

/** For the screen. Each route asks again. */
function rightsIn(caller: BuddyCaller, access: BuddyAccess): BuddyChatView["can"] {
  if (caller.readOnly) return { change: false, addPeople: false, changeRoles: false, archive: false, leave: false, mentionEveryone: false, deleteAny: false };
  const open = access.chat.archivedAt === null;
  const manages = open && isManager(access);
  return { change: manages, addPeople: mayAdd(access), changeRoles: open && isOwner(access), archive: isOwner(access), leave: access.active && isGroup(access), mentionEveryone: manages, deleteAny: manages };
}

/** What somebody who is not in the group any more isn't told. */
function rulesIn(access: BuddyAccess, description: string | null): Pick<BuddyChatView, "description" | "whoCanSend" | "whoCanAdd" | "myRole"> {
  if (!access.active) return { description: null, whoCanSend: "EVERYONE", whoCanAdd: "ADMINS", myRole: "MEMBER" };
  return { description, whoCanSend: sendersOf(access), whoCanAdd: addersOf(access), myRole: roleOf(access) };
}

export async function viewChat(caller: BuddyCaller, chatId: number): Promise<BuddyChatView> {
  const access = await openChat(prisma, caller, chatId);
  const { chat, member, active } = access;
  const cipher = chatCipher(caller, chat);
  // Looked up by id, like the access itself: Prisma reads those of all requests of this moment together (middleware/in-step.ts).
  const [newest, draft] = await Promise.all([
    newestSeq(access) > member.fromSeq ? prisma.buddyMessage.findUnique({ where: { chatId_seq: { chatId, seq: newestSeq(access) } }, select: MESSAGE_SELECT }) : null,
    active ? prisma.buddyDraft.findUnique({ where: { chatId_userId: { chatId, userId: caller.id } }, select: { bodyEnc: true, updatedAt: true } }) : null
  ]);
  const [{ chats, people }, memberCount, memberIds, reachable, owners, threads] = await Promise.all([
    blockedBy(caller.id, [newest?.senderId ?? null]).then((blocked) => summaries(caller, [{ access, newest, hasDraft: draft !== null, blocked: blocked.size > 0 }])),
    active ? countMembersNow(caller, chatId) : null,
    active && isGroup(access) ? membersToWatch(caller, chatId) : [],
    otherReachable(caller, access),
    isOwner(access) ? mayUseWhere().then((mayUse) => activeOwners(prisma, chatId, mayUse)) : [],
    newThreads(caller, access)
  ]);
  const draftHtml = draft && cipher.tryOpen(draft.bodyEnc, draftItem(caller.id), "body");
  return {
    ...chats[0],
    ...rulesIn(access, cipher.tryOpen(chat.descriptionEnc, CHAT_ITEM, "description")),
    memberCount,
    memberIds,
    fromSeq: member.fromSeq,
    lastSeq: newestSeq(access),
    lastReadSeq: member.lastReadSeq,
    changeSeq: active ? chat.lastChangeSeq : 0,
    ...threads,
    draft: draft && draftHtml !== null ? { html: draftHtml, updatedAt: draft.updatedAt.toISOString() } : null,
    sendBlock: await writeBlock(prisma, caller, access, reachable, true),
    can: rightsIn(caller, access),
    lastOwner: owners.length === 1 && owners[0] === caller.id,
    readNames: namesOfReaders(caller, memberCount) && (await showsReads(caller)),
    editWindow: caller.settings.editWindow,
    deleteWindow: caller.settings.deleteWindow,
    people
  };
}

export const namesOfReaders = (caller: BuddyCaller, memberCount: number | null): boolean => caller.settings.readReceipts && memberCount !== null && memberCount <= BUDDY_LIMITS.smallGroupPeople;

/* ---------- A chat with one person ---------- */

const directId = async (db: BuddyDb, a: string, b: string) => (await db.buddyChat.findUnique({ where: { directKey: directKeyOf(a, b) }, select: { id: true } }))?.id ?? null;

/** May a new direct chat be opened? That the other person blocked this one is not said here: they learn no more than when writing. */
async function assertMayOpen(caller: BuddyCaller, other: string): Promise<void> {
  const reachable = other !== caller.id && (await keepReachable([other])).has(other);
  const block = pairBlock(await pairStates(prisma, caller.id, other), caller.settings.whoCanMessage === "BUDDIES", reachable, true);
  if (block !== null) throw sendRefused(block);
}

/** The chat with this person, made when there is none. */
export async function openDirect(caller: BuddyCaller, input: unknown): Promise<BuddyChatView> {
  const { userId: other } = buddyDirectSchema.parse(input);
  const known = await directId(prisma, caller.id, other);
  if (known !== null) return viewChat(caller, known);
  await assertMayOpen(caller, other);
  try {
    const id = await buddyTx(async (tx) => {
      const chat = await tx.buddyChat.create({ data: { kind: "DIRECT", directKey: directKeyOf(caller.id, other), createdById: caller.id, lastMessageAt: new Date() }, select: { id: true } });
      await tx.buddyChat.update({ where: { id: chat.id }, data: { wrappedKey: newChatCipher(caller, chat.id).wrappedKey }, select: { id: true } });
      await tx.buddyChatMember.createMany({ data: [caller.id, other].map((userId) => ({ chatId: chat.id, userId })) });
      // The other person is told with the first message (message-write.ts): until then there is nothing for them to see, and somebody who
      // blocked this one must not notice that they tried.
      await tell(tx, [{ chatId: chat.id, kind: "added", userId: caller.id }]);
      return chat.id;
    });
    return await viewChat(caller, id);
  } catch (error) {
    // Both opened it at the same moment: the first one stored counts.
    if (!isUniqueViolation(error)) throw error;
    return viewChat(caller, (await directId(prisma, caller.id, other))!);
  }
}
