/**
 * One server at a time works on the search table of a chat. The turn is a time in the chat's row by the database's clock: whoever sets it when it
 * is empty or over has the turn, and moves it on while working. A server that stops loses it after a minute, and the next one goes on
 * from the chat's own marks. Two that both think they have it do no harm to what is found: adding is repeatable, and marks move only from the
 * value that was read.
 */
import { prisma } from "../../../config/prisma.js";

const SECONDS = 60;
const RENEW_AFTER_MS = 15_000;
const ASK_AGAIN_MS = 500;

/** Somebody else has the turn now. */
export class TurnLost extends Error {}

export interface Turn {
  /** Keeps the turn. Throws TurnLost when it is gone. */
  keep: () => Promise<void>;
}

const inAWhile = async (): Promise<string> => (await prisma.$queryRaw<{ at: string }[]>`SELECT CAST(UTC_TIMESTAMP(3) + INTERVAL ${SECONDS} SECOND AS CHAR) AS at`)[0].at;

/** The same, but waits for whoever is at it, for `longestMs` at most. For work that must not run next to the filling (retention.ts). */
export async function withTurnSoon<T>(chatId: number, longestMs: number, work: (turn: Turn) => Promise<T>): Promise<{ done: T } | null> {
  for (const until = Date.now() + longestMs; ; ) {
    const mine = await withTurn(chatId, async (turn) => ({ done: await work(turn) }));
    if (mine || Date.now() >= until) return mine;
    await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
  }
}

/** null: another server is at it. */
export async function withTurn<T>(chatId: number, work: (turn: Turn) => Promise<T>): Promise<T | null> {
  let mine = await inAWhile();
  let renewedAt = Date.now();
  const taken = await prisma.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = CAST(${mine} AS DATETIME(3)) WHERE id = ${chatId} AND (indexingUntil IS NULL OR indexingUntil < UTC_TIMESTAMP(3))`;
  if (taken !== 1) return null;
  const keep = async () => {
    if (Date.now() - renewedAt < RENEW_AFTER_MS) return;
    const next = await inAWhile();
    if ((await prisma.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = CAST(${next} AS DATETIME(3)) WHERE id = ${chatId} AND indexingUntil = CAST(${mine} AS DATETIME(3))`) !== 1) throw new TurnLost();
    mine = next;
    renewedAt = Date.now();
  };
  try {
    return await work({ keep });
  } catch (error) {
    if (error instanceof TurnLost) return null;
    throw error;
  } finally {
    await prisma.$executeRaw`UPDATE \`BuddyChat\` SET indexingUntil = NULL WHERE id = ${chatId} AND indexingUntil = CAST(${mine} AS DATETIME(3))`;
  }
}
