/**
 * The private chats of a person: with whom, and when something was sent last. Never a text, a sender or a number of messages, because the server has none to show.
 *
 * TWO PEOPLE HAVE ONE CHAT, and nobody else ever learns of it. Whoever is not one of the two gets the 404 of a chat that never was, and so does whoever wants a new chat with somebody
 * they can't write to, or who has not set it up. A chat that exists stays in the list, with the reason why nothing can be sent.
 *
 * WHILE NOBODY HAS WRITTEN IN IT, a chat is there only for whoever opened it (sinceWhen). For the other person it is one that never was, everywhere, and opening it is opening a new one.
 *
 * A BLOCK IS NEVER TOLD: whoever blocked you looks like somebody who has not set it up, here, in the picker (people.ts), when you send (send.ts) and in what changed (events.ts).
 */
import { buddyPrivateChatSchema, type BuddyPersonView, type BuddyPrivateChats, type BuddyPrivateChatView } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { isUniqueViolation } from "../../../utils/unique-index.js";
import { keepWithModule } from "../../module-access.service.js";
import { lockActor } from "../../sign-in-people.js";
import { directKeyOf, pairBlock } from "../direct.js";
import { privateNotFound, type BuddyPrivateCaller } from "../gate.js";
import { keepReachable, namePeople } from "../people.js";
import type { BuddyDb } from "../tx.js";
import { mayOpenWith, NO_STATES, statesWith } from "./people.js";
import { privateTx, stillWaiting, thisDevice, type PrivateMe } from "./rows.js";

const CHAT = { id: true, firstId: true, secondId: true, createdById: true, lastSeq: true, lastMessageAt: true, createdAt: true, joinedAt: true } as const satisfies Prisma.BuddyPrivateChatSelect;
export type PrivateChatRow = Prisma.BuddyPrivateChatGetPayload<{ select: typeof CHAT }>;

/* ---------- One chat ---------- */

/** The other one of the two. null: that person was erased. */
export const otherOf = (chat: Pick<PrivateChatRow, "firstId" | "secondId">, me: string): string | null => (chat.firstId === me ? chat.secondId : chat.firstId);
/** Since when this person has the chat: they opened it, or its first message was sent. null: it is not theirs, or the other one opened it and never wrote, which nobody tells them. */
export function sinceWhen(chat: Pick<PrivateChatRow, "firstId" | "secondId" | "createdById" | "createdAt" | "joinedAt">, me: string): Date | null {
  if (!isIn(chat, me)) return null;
  return chat.createdById === me ? chat.createdAt : chat.joinedAt;
}
/** Compared here again: the columns ignore case. */
const isIn = (chat: Pick<PrivateChatRow, "firstId" | "secondId">, me: string): boolean => chat.firstId === me || chat.secondId === me;

const LARGEST_ID = 2_147_483_647;
/** From the address of a request. */
export function privateChatId(raw: string): number {
  const id = /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : 0;
  if (id === 0 || id > LARGEST_ID) throw privateNotFound();
  return id;
}
/** A chat of this person, or the 404. */
export async function privateChatOf(db: BuddyDb, me: Pick<PrivateMe, "id">, chatId: number): Promise<PrivateChatRow> {
  const chat = await db.buddyPrivateChat.findUnique({ where: { id: chatId }, select: CHAT });
  if (!chat || sinceWhen(chat, me.id) === null) throw privateNotFound();
  return chat;
}
/** The same with its lock, which comes before those of people and devices (rows.ts). It gives the numbers of the messages, so sending in one chat goes one by one. */
export async function lockPrivateChat(tx: BuddyDb, me: Pick<PrivateMe, "id">, chatId: number): Promise<PrivateChatRow> {
  await tx.$queryRaw`SELECT id FROM \`BuddyPrivateChat\` WHERE id = ${chatId} FOR UPDATE`;
  return privateChatOf(tx, me, chatId);
}

/** The device of this browser, when it was approved. */
export async function activeHere(me: PrivateMe): Promise<string> {
  const { id, state } = await thisDevice(me);
  if (state !== "ACTIVE") throw stillWaiting();
  return id;
}

/* ---------- As they are shown ---------- */

const GONE: BuddyPersonView = { id: "", name: "Former user", avatarUrl: null, designation: null, active: false };

async function views(me: BuddyPrivateCaller, chats: readonly PrivateChatRow[]): Promise<BuddyPrivateChatView[]> {
  const others = chats.map((chat) => otherOf(chat, me.id)).filter((id): id is string => id !== null);
  if (chats.length === 0) return [];
  const [people, states, devices, reachable] = await Promise.all([
    namePeople(me.orgId, others),
    statesWith(me, others),
    prisma.buddyPrivateDevice.findMany({ where: { userId: { in: others }, state: "ACTIVE" }, distinct: ["userId"], select: { userId: true } }),
    keepReachable(others).then(async (found) => new Set(await keepWithModule([...found], "buddy.private")))
  ]);
  const ready = new Set(devices.map((device) => device.userId));
  return chats.map((chat) => {
    const other = otherOf(chat, me.id);
    const pair = (other !== null && states.get(other)) || NO_STATES;
    return {
      id: chat.id,
      person: people.find((person) => person.id === other) ?? GONE,
      lastMessageAt: chat.lastMessageAt?.toISOString() ?? null,
      createdAt: sinceWhen(chat, me.id)!.toISOString(),
      ready: other !== null && ready.has(other) && pair.theirs !== "BLOCKED",
      sendBlock: other === null ? "PERSON_UNAVAILABLE" : pairBlock(pair, me.settings.whoCanMessage === "BUDDIES", reachable.has(other), true)
    };
  });
}

/** GET /chats */
export async function listPrivateChats(me: BuddyPrivateCaller): Promise<BuddyPrivateChats> {
  const rows = await prisma.buddyPrivateChat.findMany({ where: { OR: [{ firstId: me.id }, { secondId: me.id }] }, select: CHAT });
  const at = (chat: PrivateChatRow) => (chat.lastMessageAt ?? sinceWhen(chat, me.id)!).getTime();
  return { chats: await views(me, rows.filter((chat) => sinceWhen(chat, me.id) !== null).sort((a, b) => at(b) - at(a) || b.id - a.id)) };
}

/* ---------- Opening one ---------- */

/** The chat of the two, as far as `me` has it. */
async function chatWith(db: BuddyDb, me: string, other: string): Promise<PrivateChatRow | null> {
  const chat = await db.buddyPrivateChat.findUnique({ where: { pairKey: directKeyOf(me, other) }, select: CHAT });
  return chat && sinceWhen(chat, me) !== null && isIn(chat, other) ? chat : null;
}

/** A new one, or the one the other person opened already, which this person has from now on. */
function makeOrJoin(me: BuddyPrivateCaller, other: string): Promise<PrivateChatRow> {
  const pairKey = directKeyOf(me.id, other);
  const [firstId, secondId] = pairKey.split(":");
  return privateTx(async (tx) => {
    await lockActor(tx, { id: me.id, sessionId: me.sessionId });
    const now = new Date();
    // Only while it is empty: a first message at the same moment may have set it.
    await tx.buddyPrivateChat.updateMany({ where: { pairKey, createdById: { not: me.id }, joinedAt: null }, data: { joinedAt: now } });
    return (await chatWith(tx, me.id, other)) ?? tx.buddyPrivateChat.create({ data: { pairKey, firstId, secondId, createdById: me.id, createdAt: now }, select: CHAT });
  }, true);
}

/** POST /chats, from an active device. The other person hears of the chat with its first message. */
export async function openPrivateChat(me: BuddyPrivateCaller, body: unknown): Promise<BuddyPrivateChatView> {
  const { userId } = buddyPrivateChatSchema.parse(body);
  await activeHere(me);
  if (userId === me.id) throw privateNotFound();
  let chat = await chatWith(prisma, me.id, userId);
  if (!chat) {
    if (!(await mayOpenWith(me, userId))) throw privateNotFound();
    chat = await makeOrJoin(me, userId).catch((error: unknown) => {
      // Both opened it at the same moment. The one that was made first is there now.
      if (!isUniqueViolation(error)) throw error;
      return makeOrJoin(me, userId);
    });
  }
  return (await views(me, [chat]))[0];
}
