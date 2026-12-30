/**
 * The words of a message that was just deleted or edited go out of the search table at once, not only at night. Nobody can see them there (every hit is compared with
 * the message as it is), so this is for the table itself: a word somebody took back should not stay behind.
 *
 * AFTER THE ANSWER, never in its way. It takes the chat's turn like whoever fills the table (lease.ts), so nothing is added next to it, and holds the chat for some
 * milliseconds. When the turn is not free soon, when the chat is on legal hold, when the server may not read the chat, or when anything fails, the night does it (clean.ts): this never moves its mark.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { BUDDY_SEARCH, buddySearchSeqs } from "../../../utils/buddy-crypto.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { serverMayRead } from "../access.js";
import { holdDay, lockUnlessHeld } from "../hold.js";
import { chatSearchCipher, messageItem, type KeyHolder } from "../keys.js";
import { blob, chatTx } from "../tx.js";
import { withTurnSoon, type Turn } from "./lease.js";
import { writePlaces, type Bytes } from "./table.js";
import { searchedStored } from "./words.js";

const CODES_AT_ONCE = 400;
const WAIT_MS = 3_000;

/** The message as it was before. */
export interface OldText {
  seq: number;
  id: string;
  bodyEnc: Uint8Array | null;
}
interface SealedChat {
  id: number;
  kind: string;
  wrappedKey: string | null;
}

async function forget(holder: KeyHolder, chat: { id: number; wrappedKey: string }, old: OldText, turn: Turn): Promise<void> {
  const { cipher, codesOf } = chatSearchCipher(holder, chat);
  const codesIn = (bodyEnc: Uint8Array | null): string[] => {
    const html = cipher.tryOpen(bodyEnc, messageItem(old.seq, old.id), "body");
    return html === null ? [] : codesOf(searchedStored(html)).map((code) => code.toString("hex"));
  };
  const before = codesIn(old.bodyEnc).sort((a, b) => (a < b ? -1 : 1));
  const block = Math.floor(old.seq / BUDDY_SEARCH.block);
  for (let at = 0; at < before.length; at += CODES_AT_ONCE) {
    const held = await chatTx(chat.id, async (tx) => {
      if (!(await lockUnlessHeld(tx, chat.id, holdDay()))) return true;
      // Read again under the lock: the words it has now stay.
      const now = await tx.buddyMessage.findUnique({ where: { chatId_seq: { chatId: chat.id, seq: old.seq } }, select: { id: true, bodyEnc: true } });
      const stays = new Set(now?.id === old.id ? codesIn(now.bodyEnc) : []);
      const gone = before.slice(at, at + CODES_AT_ONCE).filter((code) => !stays.has(code));
      if (gone.length === 0) return false;
      const rows = await tx.$queryRaw<{ code: Bytes; positions: Bytes }[]>`SELECT code, positions FROM \`BuddySearchWord\` WHERE chatId = ${chat.id} AND code IN (${Prisma.join(gone.map((code) => blob(Buffer.from(code, "hex"))))}) AND block = ${block} ORDER BY code FOR UPDATE`;
      for (const row of rows) {
        const seqs = buddySearchSeqs(block, row.positions);
        await writePlaces(tx, { chatId: chat.id, code: row.code, block }, seqs, seqs.filter((seq) => seq !== old.seq));
      }
      return false;
    }, true);
    if (held) return;
    await turn.keep();
  }
}

async function forgetSoon(holder: KeyHolder, chat: { id: number; wrappedKey: string }, old: OldText): Promise<void> {
  const known = await prisma.buddyChat.findUnique({ where: { id: chat.id }, select: { indexedSeq: true, indexingUntil: true } });
  // Not in the table yet, and nobody is putting it there: then it never comes.
  if (!known || (known.indexedSeq < old.seq && known.indexingUntil === null)) return;
  await withTurnSoon(chat.id, WAIT_MS, (turn) => forget(holder, chat, old, turn));
}

const working = new Set<Promise<void>>();
/** After the change was stored. */
export function forgetOldWords(holder: KeyHolder, chat: SealedChat, old: OldText | null): void {
  if (old === null || old.bodyEnc === null || !serverMayRead(chat)) return;
  const { id, wrappedKey } = chat;
  const work: Promise<void> = forgetSoon({ orgId: holder.orgId, workspaceKey: holder.workspaceKey }, { id, wrappedKey }, old).finally(() => working.delete(work));
  working.add(work);
  runInBackground(work, "buddy-search");
}
/** Ends when nothing is being taken out. For tests. */
export const oldWordsGone = (): Promise<unknown> => Promise.allSettled([...working]);
