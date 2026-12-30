/** One request after the connection was away: what changed in the chats this device holds, the list and the badge. Bounded, so that five
 *  hundred people who come back in the same minute are no more than that many small requests. */
import { BUDDY_LIVE, buddyCatchUpSchema, type BuddyCatchUp, type BuddyPersonView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { accessOf, CHAT_SELECT, MEMBER_SELECT, type BuddyAccess } from "./access.js";
import { listAndCounts } from "./chats.js";
import type { BuddyCaller } from "./gate.js";
import { changesIn } from "./message-read.js";
import { inTurns } from "./shared-read.js";
import { getUnread } from "./unread.js";

/** Chats whose messages are in the answer. For the others it says that there is more. */
const CHATS_FILLED = 10;
const MESSAGES_OF_ONE_CHAT = 50;

/** At the same time, for one workspace and on the whole server. When everybody comes back at once they wait here, and sending and reading
 *  go on meanwhile. The first keeps some of a workspace's few database connections free, the second keeps memory small: one answer
 *  can be a few megabytes while it is made. How often one person may ask is limited before (buddy-live.controller.ts). */
const IN_ONE_WORKSPACE = 8;
const ON_THIS_SERVER = 16;
const turn = inTurns(IN_ONE_WORKSPACE, ON_THIS_SERVER, true);
/** `gone`: whoever asked no longer waits, so there is nothing to work out when their turn comes. While a server is behind, the same windows
 *  ask again and again, and it would never get to the end of it. null: they were gone. */
export const catchUp = (caller: BuddyCaller, input: unknown, gone: () => boolean = () => false): Promise<BuddyCatchUp | null> => turn(caller.orgId, async () => (gone() ? null : read(caller, input)));

/** The chats asked for that this person is in. `every`: all of theirs, when the list has just read them. */
async function openOnes(caller: BuddyCaller, chatIds: readonly number[], every: readonly BuddyAccess[] | undefined): Promise<BuddyAccess[]> {
  if (every) return every.filter((access) => access.active && chatIds.includes(access.chat.id));
  const members = await prisma.buddyChatMember.findMany({ where: { userId: caller.id, chatId: { in: [...chatIds] } }, select: { ...MEMBER_SELECT, chat: { select: CHAT_SELECT } } });
  return members.flatMap((member) => {
    const access = accessOf(member.chat, member);
    return access?.active ? [access] : [];
  });
}

async function read(caller: BuddyCaller, input: unknown): Promise<BuddyCatchUp> {
  const asked = new Map(buddyCatchUpSchema.parse(input).chats.map((c) => [c.chatId, c.changeSeq]));
  // The list first: it has read most of the chats asked for, and after it most of what the badge adds up is counted.
  const { list, counted } = await listAndCounts(caller, {});
  const accesses = await openOnes(caller, [...asked.keys()], counted?.accesses);
  const open = new Set(accesses.map((access) => access.chat.id));

  const chats: BuddyCatchUp["chats"] = [];
  const people = new Map<string, BuddyPersonView>();
  let room: number = BUDDY_LIVE.catchUpMessagesMax;
  const changed = accesses.filter(({ chat }) => chat.lastChangeSeq > asked.get(chat.id)!).sort((a, b) => (b.chat.lastMessageAt?.getTime() ?? 0) - (a.chat.lastMessageAt?.getTime() ?? 0));
  for (const access of changed) {
    const chatId = access.chat.id;
    const after = asked.get(chatId)!;
    if (chats.length >= CHATS_FILLED || room <= 0) {
      chats.push({ chatId, messages: [], changeSeq: after, more: true });
      continue;
    }
    const page = await changesIn(caller, access, after, Math.min(MESSAGES_OF_ONE_CHAT, room));
    room -= page.messages.length;
    for (const person of page.people) people.set(person.id, person);
    chats.push({ chatId, messages: page.messages, changeSeq: page.changeSeq, more: page.more });
  }
  const unread = await getUnread(caller, counted);
  return { chats, closed: [...asked.keys()].filter((id) => !open.has(id)), people: [...people.values()], list, unread };
}
