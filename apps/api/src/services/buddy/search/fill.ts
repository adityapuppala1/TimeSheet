/**
 * Filling the search table of one chat (architecture 2026-12-26, section 6).
 *
 *   indexedSeq         every message up to here is in the table
 *   indexedChangeSeq   and every text that was edited up to this change
 *
 * THE MARKS MOVE AFTER THE ROWS, each only from the value that was read. So a run that stops anywhere is repeated from the last mark, and
 * repeating changes nothing (table.ts). The chat's change number is read BEFORE the texts: an edit that comes in between has a higher one and
 * is found by the next run.
 *
 * The old words of an edited text are taken out by forget.ts and clean.ts, never here. Nobody sees them: every hit is compared with the text.
 */
import { prisma } from "../../../config/prisma.js";
import { serverMayRead } from "../access.js";
import { chatSearchCipher, messageItem, type KeyHolder } from "../keys.js";
import { withTurn, type Turn } from "./lease.js";
import { addToSearch } from "./table.js";
import { searchedStored } from "./words.js";

const MESSAGES_AT_ONCE = 128;

export interface Pace {
  /** Called after each piece of work, so that the caller can slow down. */
  rest: () => Promise<void>;
  /** Time to stop. The rest is done by the next run. */
  over: () => boolean;
}
const MARKS = { id: true, kind: true, wrappedKey: true, lastSeq: true, lastChangeSeq: true, indexedSeq: true, indexedChangeSeq: true, cleanedChangeSeq: true } as const;
const TEXT = { seq: true, id: true, changeSeq: true, bodyEnc: true } as const;
interface TextRow {
  seq: number;
  id: string;
  changeSeq: number;
  bodyEnc: Uint8Array | null;
}
type Mark = "indexedSeq" | "indexedChangeSeq" | "cleanedChangeSeq";
/** Quietly: nothing about the chat changed for anybody. false: somebody else moved it. */
const move = async (chatId: number, mark: Mark, from: number, to: number): Promise<boolean> => (await prisma.buddyChat.updateMany({ where: { id: chatId, [mark]: from }, data: { [mark]: to } })).count === 1;

type Adder = (rows: readonly TextRow[]) => Promise<void>;
/** The new words of texts that were edited since the mark. false: out of time. */
async function addEdited(chat: { id: number; indexedSeq: number; indexedChangeSeq: number; lastChangeSeq: number }, add: Adder, pace: Pace): Promise<boolean> {
  for (let after = chat.indexedChangeSeq; ; ) {
    // Without an upper end: a message that was edited, and got a reaction a moment ago, has a newer change number.
    const rows = await prisma.buddyMessage.findMany({ where: { chatId: chat.id, changeSeq: { gt: after }, editChangeSeq: { gt: chat.indexedChangeSeq }, seq: { lte: chat.indexedSeq }, kind: "TEXT", bodyEnc: { not: null } }, orderBy: [{ changeSeq: "asc" }, { seq: "asc" }], take: MESSAGES_AT_ONCE, select: TEXT });
    await add(rows);
    if (rows.length < MESSAGES_AT_ONCE) break;
    if (pace.over()) return false;
    // Two messages can share a change number. That one is read again.
    after = Math.max(rows.at(-1)!.changeSeq - 1, after + 1);
  }
  await move(chat.id, "indexedChangeSeq", chat.indexedChangeSeq, chat.lastChangeSeq);
  return true;
}

async function fill(holder: KeyHolder, chatId: number, turn: Turn, pace: Pace): Promise<{ indexed: number; finished: boolean }> {
  const chat = await prisma.buddyChat.findUnique({ where: { id: chatId }, select: MARKS });
  if (!chat || !serverMayRead(chat)) return { indexed: 0, finished: true };
  const { cipher, codesOf } = chatSearchCipher(holder, { id: chatId, wrappedKey: chat.wrappedKey });
  let indexed = 0;
  const add: Adder = async (rows) => {
    const messages = rows.flatMap((row) => {
      const html = cipher.tryOpen(row.bodyEnc, messageItem(row.seq, row.id), "body");
      return html === null ? [] : [{ seq: row.seq, codes: codesOf(searchedStored(html)) }];
    });
    await addToSearch(chatId, messages, async () => {
      await turn.keep();
      await pace.rest();
    });
    indexed += messages.length;
  };

  if (chat.indexedSeq === 0) {
    // Nothing is in the table: every text is read from here on, as it is then.
    await move(chatId, "indexedChangeSeq", chat.indexedChangeSeq, chat.lastChangeSeq);
    await move(chatId, "cleanedChangeSeq", chat.cleanedChangeSeq, chat.lastChangeSeq);
  } else if (chat.indexedChangeSeq < chat.lastChangeSeq) {
    if (!(await addEdited(chat, add, pace))) return { indexed, finished: false };
  }

  for (let from = chat.indexedSeq; from < chat.lastSeq; ) {
    const rows = await prisma.buddyMessage.findMany({ where: { chatId, seq: { gt: from, lte: chat.lastSeq }, kind: "TEXT", bodyEnc: { not: null } }, orderBy: { seq: "asc" }, take: MESSAGES_AT_ONCE, select: TEXT });
    await add(rows);
    const to = rows.length < MESSAGES_AT_ONCE ? chat.lastSeq : rows.at(-1)!.seq;
    if (!(await move(chatId, "indexedSeq", from, to))) return { indexed, finished: false };
    from = to;
    if (from < chat.lastSeq && pace.over()) return { indexed, finished: false };
  }
  return { indexed, finished: true };
}

/** null: another server is at this chat. */
export const fillChat = (holder: KeyHolder, chatId: number, pace: Pace): Promise<{ indexed: number; finished: boolean } | null> => withTurn(chatId, (turn) => fill(holder, chatId, turn, pace));
