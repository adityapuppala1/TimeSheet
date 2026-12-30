/**
 * Every night: the words of deleted messages and of texts that were edited go out of the search table (what retention deletes, it takes out itself).
 * Mostly they went right after the change (forget.ts); this finds what was left, and the words of people who were erased. It also runs while Buddy Chat is off.
 * Until then such a place leads to nothing: every hit is compared with the message as it is.
 *
 * WHILE THIS SERVER HAS THE CHAT'S TURN (lease.ts) nothing is added for it, so what is taken out can't be a word that a new edit just brought.
 * In a chat the server may not read (access.ts) no text is opened: every word of a changed message goes.
 * A chat on legal hold is left alone, as by the rest of the night, and is done once the hold is over.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { BUDDY_SEARCH, buddySearchSeqs } from "../../../utils/buddy-crypto.js";
import { serverMayRead } from "../access.js";
import { isHeld, lockUnlessHeld } from "../hold.js";
import { chatSearchCipher, messageItem, type KeyHolder } from "../keys.js";
import { blob, buddyTx } from "../tx.js";
import { withTurn, type Turn } from "./lease.js";
import { writePlaces, type Bytes } from "./table.js";
import { searchedStored } from "./words.js";

const CHATS_AT_ONCE = 200;
const MESSAGES_AT_ONCE = 500;
const ROWS_AT_ONCE = 500;
const PAUSE_MS = 20;
const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

/** Of messages of one block that are different now: the codes each still has. */
type Changed = Map<number, ReadonlySet<string>>;

/** Goes through the rows of one block. false: the chat is held now. */
async function cleanBlock(chatId: number, block: number, changed: Changed, today: string, turn: Turn): Promise<boolean> {
  let after: Bytes = new Uint8Array(0);
  for (;;) {
    const from = after;
    const rows = await buddyTx(async (tx) => {
      if (!(await lockUnlessHeld(tx, chatId, today))) return null;
      const found = await tx.$queryRaw<{ code: Bytes; positions: Bytes }[]>`SELECT code, positions FROM \`BuddySearchWord\` WHERE chatId = ${chatId} AND block = ${block} AND code > ${from} ORDER BY code LIMIT ${ROWS_AT_ONCE} FOR UPDATE`;
      for (const { code, positions } of found) {
        const hex = Buffer.from(code).toString("hex");
        const seqs = buddySearchSeqs(block, positions);
        await writePlaces(tx, { chatId, code, block }, seqs, seqs.filter((seq) => changed.get(seq)?.has(hex) ?? true));
      }
      return found;
    }, true);
    if (rows === null) return false;
    await turn.keep();
    if (rows.length < ROWS_AT_ONCE) return true;
    after = blob(rows.at(-1)!.code);
    await pause();
  }
}

async function cleanChat(holder: KeyHolder, chatId: number, today: string, turn: Turn): Promise<void> {
  const chat = await prisma.buddyChat.findUniqueOrThrow({ where: { id: chatId }, select: { kind: true, wrappedKey: true, lastChangeSeq: true, cleanedChangeSeq: true } });
  if (chat.wrappedKey === null) return;
  const words = serverMayRead(chat) ? chatSearchCipher(holder, { id: chatId, wrappedKey: chat.wrappedKey }) : null;
  for (let after = 0; ; ) {
    const rows = await prisma.buddyMessage.findMany({
      where: { chatId, seq: { gt: after }, changeSeq: { gt: chat.cleanedChangeSeq }, OR: [{ deletedAt: { not: null } }, { editChangeSeq: { gt: chat.cleanedChangeSeq } }] },
      orderBy: { seq: "asc" },
      take: MESSAGES_AT_ONCE,
      select: { seq: true, id: true, bodyEnc: true }
    });
    const blocks = new Map<number, Changed>();
    for (const row of rows) {
      const html = words?.cipher.tryOpen(row.bodyEnc, messageItem(row.seq, row.id), "body") ?? null;
      const codes = words === null || html === null ? [] : words.codesOf(searchedStored(html));
      const block = Math.floor(row.seq / BUDDY_SEARCH.block);
      blocks.set(block, (blocks.get(block) ?? new Map<number, ReadonlySet<string>>()).set(row.seq, new Set(codes.map((code) => code.toString("hex")))));
    }
    for (const [block, changed] of blocks) if (!(await cleanBlock(chatId, block, changed, today, turn))) return;
    if (rows.length < MESSAGES_AT_ONCE) break;
    after = rows.at(-1)!.seq;
  }
  await prisma.buddyChat.updateMany({ where: { id: chatId, cleanedChangeSeq: chat.cleanedChangeSeq }, data: { cleanedChangeSeq: chat.lastChangeSeq } });
}

/** Every chat something changed in since the last time. What can't be finished by `until` is done the next night. */
export async function cleanSearch(holder: KeyHolder, today: string, until: number): Promise<{ finished: boolean }> {
  const held = isHeld(Prisma.sql`c.id`, today);
  for (let after = 0; ; ) {
    const chats = await prisma.$queryRaw<{ id: number | bigint }[]>`SELECT c.id AS id FROM \`BuddyChat\` c WHERE c.id > ${after} AND c.wrappedKey IS NOT NULL AND c.indexedSeq > 0 AND c.cleanedChangeSeq < c.lastChangeSeq AND NOT ${held} ORDER BY c.id LIMIT ${CHATS_AT_ONCE}`;
    for (const { id } of chats) {
      if (Date.now() > until) return { finished: false };
      await withTurn(Number(id), (turn) => cleanChat(holder, Number(id), today, turn));
      await pause();
    }
    if (chats.length < CHATS_AT_ONCE) return { finished: true };
    after = Number(chats.at(-1)!.id);
  }
}
