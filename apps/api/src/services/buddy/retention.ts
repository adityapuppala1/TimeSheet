/**
 * What happens to a workspace's chats every night (workers/buddy-nightly.worker.ts): old messages go, groups get a missing owner, and
 * what the live connections left behind is cleared.
 *
 * OLD MESSAGES. The oldest messages of a chat are the first ones of it, so each chat is worked through from its beginning, a few hundred
 * at a time, each time in a short transaction that holds the chat (tx.ts). Reactions and saves go with their message. A reply whose first
 * message is gone becomes a message of its own, or nobody could open it. What the search table knows of the messages goes BEFORE them, so
 * a job that is interrupted at any point finds the rest the next night: the messages that are left are what it goes by. Meanwhile the chat's
 * search table is not filled (search/lease.ts): a word of a message that is about to go would be put back.
 *
 * LEGAL HOLD. A chat that is held is left alone (hold.ts). Asked again in every transaction: a hold that is set during the night counts
 * at once.
 *
 * FILES go with their message, key first (files/rows.ts); what nobody sent, and bytes nothing names, after the messages (files/clean.ts). The picture of a group goes once nobody
 * has been in it for as long as messages are kept.
 *
 * REPORTS go a year after their decision (reports/upkeep.ts), requests for investigations three years after access ended or one year when they were not approved
 * (investigations/upkeep.ts), and the search table loses the words of deleted messages and old texts (search/clean.ts).
 *
 * WHILE BUDDY CHAT IS SWITCHED OFF only those and the files nobody sent go on (the plan never mattered here): they are promises about data that somebody took back or that was decided, and a
 * switch does not end them. Old messages, drafts, events and owners stay as they are until it is on again.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { BUDDY_SEARCH, buddyKeysConfigured, buddySearchPosition, buddySearchSeqs } from "../../utils/buddy-crypto.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { saveNight } from "./dashboard/state.js";
import { cleanFiles } from "./files/clean.js";
import { dropOfEmptyGroups } from "./files/group-picture.js";
import { releaseFiles } from "./files/rows.js";
import { holdDay, isHeld, lockUnlessHeld } from "./hold.js";
import { rememberNightly, type BuddyNightlyResult } from "./live/health.js";
import { clearOldInvestigations } from "./investigations/upkeep.js";
import { DELETE_AT_ONCE, deleteOldEvents } from "./live/old-events.js";
import { chooseMissingOwners } from "./owners.js";
import { clearOldReports } from "./reports/upkeep.js";
import { cleanSearch } from "./search/clean.js";
import { withTurnSoon, type Turn } from "./search/lease.js";
import { readBuddyStored } from "./settings.js";
import { blob, buddyTx } from "./tx.js";
import { usualWorkspaceKey } from "./workspace-key.js";

const CHATS_AT_ONCE = 200;
const MESSAGES_AT_ONCE = 300;
const SEARCH_ROWS_AT_ONCE = 500;
/** People write while this runs. */
const PAUSE_MS = 20;
/** One workspace must not keep the others waiting the whole night. The rest is done the next one. */
const LONGEST_MS = 10 * 60_000;
/** For the server that fills the search table of a chat: it works on it for less than a minute at a time. */
const WAIT_MS = 70_000;
const DAY_MS = 86_400_000;

const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

export interface RetentionResult {
  messagesDeleted: number;
  /** Chats with old messages that were kept because of a legal hold. */
  chatsHeld: number;
  unfinished: boolean;
}

/** The first message that stays. Numbers and times rise together: both are given while the chat is locked. */
async function firstKept(chatId: number, before: Date): Promise<number> {
  const kept = await prisma.buddyMessage.findFirst({ where: { chatId, sentAt: { gte: before } }, orderBy: { seq: "asc" }, select: { seq: true } });
  if (kept) return kept.seq;
  const last = await prisma.buddyMessage.findFirst({ where: { chatId }, orderBy: { seq: "desc" }, select: { seq: true } });
  return (last?.seq ?? 0) + 1;
}

/** Search entries of the messages before `keepFrom`: whole blocks, then the beginning of the one it lies in. false: held meanwhile. */
async function clearSearch(chatId: number, keepFrom: number, today: string, turn: Turn): Promise<boolean> {
  const { block } = buddySearchPosition(keepFrom);
  for (;;) {
    const gone = await buddyTx(async (tx) => ((await lockUnlessHeld(tx, chatId, today)) ? tx.$executeRaw`DELETE FROM \`BuddySearchWord\` WHERE chatId = ${chatId} AND block < ${block} LIMIT ${SEARCH_ROWS_AT_ONCE}` : null));
    if (gone === null) return false;
    await turn.keep();
    if (gone < SEARCH_ROWS_AT_ONCE) break;
    await pause();
  }
  if (keepFrom % BUDDY_SEARCH.block === 0) return true;
  let after = new Uint8Array(0);
  for (;;) {
    const from = after;
    const rows = await buddyTx(async (tx) => {
      if (!(await lockUnlessHeld(tx, chatId, today))) return null;
      const found = await tx.$queryRaw<{ code: Uint8Array<ArrayBuffer>; positions: Uint8Array<ArrayBuffer> }[]>`SELECT code, positions FROM \`BuddySearchWord\` WHERE chatId = ${chatId} AND block = ${block} AND code > ${from} ORDER BY code LIMIT ${SEARCH_ROWS_AT_ONCE} FOR UPDATE`;
      for (const { code, positions } of found) {
        const seqs = buddySearchSeqs(block, positions);
        const kept = seqs.filter((seq) => seq >= keepFrom).sort((a, b) => a - b);
        if (kept.length === seqs.length) continue;
        const key = { chatId_code_block: { chatId, code, block } };
        if (kept.length === 0) await tx.buddySearchWord.delete({ where: key, select: { chatId: true } });
        else await tx.buddySearchWord.update({ where: key, data: { positions: blob(Buffer.concat(kept.map((seq) => buddySearchPosition(seq).position))) }, select: { chatId: true } });
      }
      return found;
    });
    if (rows === null) return false;
    await turn.keep();
    if (rows.length < SEARCH_ROWS_AT_ONCE) return true;
    after = blob(rows.at(-1)!.code);
    await pause();
  }
}

/** The next few messages before `keepFrom`. null: held meanwhile. */
const deleteSome = (chatId: number, keepFrom: number, today: string): Promise<number | null> =>
  buddyTx(async (tx) => {
    if (!(await lockUnlessHeld(tx, chatId, today))) return null;
    const rows = await tx.buddyMessage.findMany({ where: { chatId, seq: { lt: keepFrom } }, orderBy: { seq: "asc" }, take: MESSAGES_AT_ONCE, select: { seq: true } });
    const last = rows.at(-1)?.seq;
    if (last === undefined) return 0;
    await tx.buddyMessage.updateMany({ where: { chatId, threadSeq: { lte: last }, seq: { gt: last } }, data: { threadSeq: null } });
    await tx.buddyMention.deleteMany({ where: { chatId, seq: { lte: last } } });
    await releaseFiles(tx, { chatId, seq: { lte: last } });
    await tx.buddyMessage.deleteMany({ where: { chatId, seq: { lte: last } } });
    return rows.length;
  });

/** Everything of one chat that is older. `null`: it is held. */
async function clearChat(chatId: number, before: Date, today: string, until: number, turn: Turn): Promise<{ deleted: number; finished: boolean } | null> {
  const keepFrom = await firstKept(chatId, before);
  if (!(await clearSearch(chatId, keepFrom, today, turn))) return null;
  let deleted = 0;
  for (;;) {
    const some = await deleteSome(chatId, keepFrom, today);
    if (some === null) return deleted > 0 ? { deleted, finished: true } : null;
    deleted += some;
    if (some < MESSAGES_AT_ONCE) return { deleted, finished: true };
    if (Date.now() > until) return { deleted, finished: false };
    await turn.keep();
    await pause();
  }
}

/** Drafts nobody touched since then, in any chat that is not held. */
async function clearDrafts(before: Date, today: string): Promise<void> {
  const held = isHeld(Prisma.sql`\`BuddyDraft\`.chatId`, today);
  for (;;) {
    const gone = await buddyTx((tx) => tx.$executeRaw`DELETE FROM \`BuddyDraft\` WHERE updatedAt < ${before} AND NOT ${held} LIMIT ${SEARCH_ROWS_AT_ONCE}`);
    if (gone < SEARCH_ROWS_AT_ONCE) return;
    await pause();
  }
}

/** The next chats by id, and whether they hold something older. The first message of each is one step into the primary key, however long
 *  the chat is. */
async function nextChats(after: number, before: Date, today: string): Promise<{ id: number; old: boolean; held: boolean }[]> {
  const held = isHeld(Prisma.sql`c.id`, today);
  const rows = await prisma.$queryRaw<{ id: number | bigint; old: number | bigint | null; held: number | bigint }[]>`
    SELECT c.id AS id, (SELECT m.sentAt FROM \`BuddyMessage\` m WHERE m.chatId = c.id ORDER BY m.seq LIMIT 1) < ${before} AS old, ${held} AS held
    FROM \`BuddyChat\` c WHERE c.id > ${after} ORDER BY c.id LIMIT ${CHATS_AT_ONCE}`;
  return rows.map((row) => ({ id: Number(row.id), old: Number(row.old ?? 0) === 1, held: Number(row.held) === 1 }));
}

/** One chat with something older in it, noted in `result`. */
async function clearOne(chat: { id: number; held: boolean }, before: Date, today: string, until: number, result: RetentionResult): Promise<void> {
  const mine = chat.held ? { done: null } : await withTurnSoon(chat.id, WAIT_MS, (turn) => clearChat(chat.id, before, today, until, turn));
  if (!mine) {
    // Somebody else was at it all the time: the next night.
    result.unfinished = true;
  } else if (mine.done === null) {
    result.chatsHeld += 1;
  } else {
    result.messagesDeleted += mine.done.deleted;
    result.unfinished ||= !mine.done.finished;
  }
}

/** Deletes what is older than `days`, chat by chat. Safe to stop and to repeat. */
export async function clearOldMessages(days: number, now = new Date(), longestMs = LONGEST_MS): Promise<RetentionResult> {
  const before = new Date(now.getTime() - days * DAY_MS);
  const today = holdDay(now);
  const until = Date.now() + longestMs;
  const result: RetentionResult = { messagesDeleted: 0, chatsHeld: 0, unfinished: false };
  for (let chats = await nextChats(0, before, today); chats.length > 0; chats = await nextChats(chats.at(-1)!.id, before, today)) {
    for (const chat of chats.filter((c) => c.old)) {
      if (Date.now() > until) return { ...result, unfinished: true };
      await clearOne(chat, before, today, until, result);
    }
  }
  await clearDrafts(before, today);
  return result;
}

async function clearEvents(): Promise<void> {
  while ((await deleteOldEvents()) >= DELETE_AT_ONCE) await pause();
}

type Part = (name: string, work: () => Promise<void>) => Promise<void>;
async function inPart(name: string, work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error) {
    console.error(`[buddy-nightly] ${name} failed: ${errorCodeOf(error)}`);
    return false;
  }
}

/** What has to go whether Buddy Chat is used or not: decided reports and investigations after their time, files nobody sent or whose message is gone, and words of messages that were deleted, edited or erased. Holds are respected in all.
 *  True: there is more to clean the next night. */
async function clearAlways(orgId: string, now: Date, part: Part): Promise<boolean> {
  let unfinished = false;
  await part("old reports", async () => {
    await clearOldReports(now, holdDay(now));
  });
  await part("old investigations", async () => {
    await clearOldInvestigations(now, holdDay(now));
  });
  await part("clearing files", () => cleanFiles(orgId, now));
  await part("cleaning the search table", async () => {
    const workspaceKey = await usualWorkspaceKey(orgId);
    // A server without the right keys can't tell which words are left. The dashboard says so.
    if (workspaceKey) unfinished = !(await cleanSearch({ orgId, workspaceKey }, holdDay(now), Date.now() + LONGEST_MS)).finished;
  });
  return unfinished;
}

/** One workspace's night. null: Buddy Chat is off here, and only what has to go anyway was cleared. One part that fails does not keep the others from running. */
export async function runBuddyNight(orgId: string, now = new Date()): Promise<BuddyNightlyResult | null> {
  if (!buddyKeysConfigured()) return null;
  const { settings } = await readBuddyStored();
  const result = { ok: true, unfinished: false, messagesDeleted: 0, chatsHeld: 0, ownersChosen: 0 };
  const part: Part = async (name, work) => {
    result.ok = (await inPart(name, work)) && result.ok;
  };
  if (!settings.enabled) {
    // Where nobody ever had a chat there is nothing of it. A request can name one that never was.
    if ((await prisma.buddyChat.findFirst({ select: { id: true } })) ?? (await prisma.buddyInvestigation.findFirst({ select: { id: true } }))) await clearAlways(orgId, now, part);
    return null;
  }
  await part("retention", async () => {
    if (settings.retentionDays !== null) Object.assign(result, await clearOldMessages(settings.retentionDays, now));
  });
  await part("pictures of empty groups", async () => {
    if (settings.retentionDays !== null) await dropOfEmptyGroups(new Date(now.getTime() - settings.retentionDays * DAY_MS), holdDay(now));
  });
  await part("choosing owners", async () => {
    result.ownersChosen = await chooseMissingOwners(orgId);
  });
  await part("clearing events", clearEvents);
  if (await clearAlways(orgId, now, part)) result.unfinished = true;
  const finished: BuddyNightlyResult = { ...result, finishedAt: new Date().toISOString() };
  rememberNightly(orgId, finished);
  await part("noting the result", () => saveNight(finished, now));
  return finished;
}
