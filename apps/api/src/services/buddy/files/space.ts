/** Sizes and places of stored bytes. Pure, but for the sum. */
import type { PrismaClient } from "@prisma/client";
import { BUDDY_FILE_LIMITS } from "@timesheet/shared";
import { BUDDY_BLOCK_BYTES, BUDDY_BLOCK_OVERHEAD } from "../../../utils/buddy-crypto.js";

const PART = BUDDY_FILE_LIMITS.partBytes;
export const SEALED_BLOCK = BUDDY_BLOCK_BYTES + BUDDY_BLOCK_OVERHEAD;
export const BLOCKS_IN_PART = PART / BUDDY_BLOCK_BYTES;

export const partsOf = (bytes: number): number => Math.ceil(bytes / PART);
/** Plain bytes of one part, counted from 1. */
export const partBytes = (bytes: number, part: number): number => Math.min(PART, bytes - (part - 1) * PART);
export const blocksOf = (bytes: number): number => Math.ceil(bytes / BUDDY_BLOCK_BYTES);
/** What `bytes` take in the store. */
export const sealedBytes = (bytes: number): number => bytes + blocksOf(bytes) * BUDDY_BLOCK_OVERHEAD;

/** Everything Buddy Chat's files take or have reserved in one workspace. */
export async function heldByFiles(db: Pick<PrismaClient, "$queryRaw">): Promise<number> {
  const [{ held }] = await db.$queryRaw<{ held: number | bigint }[]>`SELECT CAST(COALESCE(SUM(heldBytes), 0) AS SIGNED) AS held FROM \`BuddyBlob\``;
  return Number(held);
}
