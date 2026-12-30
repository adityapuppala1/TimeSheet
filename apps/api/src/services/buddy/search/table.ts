/**
 * Writing to the search table (model BuddySearchWord), by its rule: lock the row, merge, write the whole value. Adding a place that is there
 * already changes nothing, so a batch can be repeated, and two servers doing the same leave the same rows.
 */
import { Prisma } from "@prisma/client";
import { buddySearchPosition, mergeBuddySearchPositions } from "../../../utils/buddy-crypto.js";
import { blob, buddyTx, type BuddyDb } from "../tx.js";

/** Rows locked by one transaction: some milliseconds, so that nobody waits. */
const ROWS_AT_ONCE = 400;
const TRIES = 3;
export type Bytes = Uint8Array<ArrayBuffer>;

/** A locked row led to `before` and keeps only `kept` of them. */
export async function writePlaces(tx: BuddyDb, key: { chatId: number; code: Bytes; block: number }, before: readonly number[], kept: readonly number[]): Promise<void> {
  if (kept.length === before.length) return;
  const where = { chatId_code_block: key };
  if (kept.length === 0) await tx.buddySearchWord.delete({ where, select: { chatId: true } });
  else await tx.buddySearchWord.update({ where, data: { positions: blob(Buffer.concat([...kept].sort((a, b) => a - b).map((seq) => buddySearchPosition(seq).position))) }, select: { chatId: true } });
}

/** Somebody else made one of the new rows in the same moment. */
class MadeMeanwhile extends Error {}

/** Of one block: the code and its places. */
type Additions = Map<string, Buffer[]>;

const inBlock = (chatId: number, block: number, rows: readonly { code: Bytes; positions: Bytes }[]) => Prisma.join(rows.map(({ code, positions }) => Prisma.sql`(${chatId}, ${code}, ${block}, ${positions})`));
const COLUMNS = Prisma.sql`(chatId, code, block, positions)`;

async function addRows(tx: BuddyDb, chatId: number, block: number, wanted: readonly { hex: string; added: Buffer }[]): Promise<void> {
  const codes = wanted.map(({ hex }) => blob(Buffer.from(hex, "hex")));
  const found = await tx.$queryRaw<{ code: Bytes; positions: Bytes }[]>`SELECT code, positions FROM \`BuddySearchWord\` WHERE chatId = ${chatId} AND code IN (${Prisma.join(codes)}) AND block = ${block} ORDER BY code FOR UPDATE`;
  const there = new Map(found.map(({ code, positions }) => [Buffer.from(code).toString("hex"), positions]));
  const rows = wanted.map(({ hex, added }, i) => ({ code: codes[i], before: there.get(hex), positions: blob(mergeBuddySearchPositions(there.get(hex) ?? new Uint8Array(0), added)) }));
  const longer = rows.filter(({ before, positions }) => before !== undefined && positions.length !== before.length);
  if (longer.length > 0) await tx.$executeRaw`INSERT INTO \`BuddySearchWord\` ${COLUMNS} VALUES ${inBlock(chatId, block, longer)} ON DUPLICATE KEY UPDATE positions = VALUES(positions)`;
  const fresh = rows.filter(({ before }) => before === undefined);
  if (fresh.length > 0 && (await tx.$executeRaw`INSERT IGNORE INTO \`BuddySearchWord\` ${COLUMNS} VALUES ${inBlock(chatId, block, fresh)}`) !== fresh.length) throw new MadeMeanwhile();
}

async function addChunk(chatId: number, block: number, wanted: readonly { hex: string; added: Buffer }[]): Promise<void> {
  for (let turn = 1; ; turn += 1) {
    try {
      return await buddyTx((tx) => addRows(tx, chatId, block, wanted), true);
    } catch (error) {
      if (!(error instanceof MadeMeanwhile) || turn >= TRIES) throw error;
    }
  }
}

/** Every code of these messages, to where the messages stand. `between`: after each transaction. */
export async function addToSearch(chatId: number, messages: readonly { seq: number; codes: readonly Buffer[] }[], between: () => Promise<void>): Promise<void> {
  const blocks = new Map<number, Additions>();
  for (const { seq, codes } of messages) {
    const { block, position } = buddySearchPosition(seq);
    const additions = blocks.get(block) ?? new Map<string, Buffer[]>();
    blocks.set(block, additions);
    for (const code of codes) {
      const hex = code.toString("hex");
      additions.set(hex, [...(additions.get(hex) ?? []), position]);
    }
  }
  for (const [block, additions] of blocks) {
    // Always in the order of the codes, so that two never wait for each other.
    const wanted = [...additions].map(([hex, positions]) => ({ hex, added: Buffer.concat(positions) })).sort((a, b) => (a.hex < b.hex ? -1 : 1));
    for (let at = 0; at < wanted.length; at += ROWS_AT_ONCE) {
      await addChunk(chatId, block, wanted.slice(at, at + ROWS_AT_ONCE));
      await between();
    }
  }
}
