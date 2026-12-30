/** For the tests of Buddy Chat's search: filling the table, asking, and comparing the table with the messages as they are. */
import { randomUUID } from "node:crypto";
import type { BuddySearchAnswer, BuddySearchInput } from "@timesheet/shared";
import { chatSearchCipher, messageItem, type KeyHolder } from "../../src/services/buddy/keys.js";
import type { Pace } from "../../src/services/buddy/search/fill.js";
import { fillWorkspace } from "../../src/services/buddy/search/run.js";
import { searchedStored } from "../../src/services/buddy/search/words.js";
import { oldWordsGone } from "../../src/services/buddy/search/forget.js";
import { usualWorkspaceKey } from "../../src/services/buddy/workspace-key.js";
import { buddySearchSeqs } from "../../src/utils/buddy-crypto.js";
import { call, inOrg, ORG, tenant, type Who } from "./buddy-world.js";

export const atFullSpeed: Pace = { rest: async () => undefined, over: () => false };
export const fill = (pace: Pace = atFullSpeed) => inOrg(() => fillWorkspace(ORG, 60_000, pace));

export const ask = (who: Who, input: BuddySearchInput) => call(who, "post", "/search", input);
export const search = async (who: Who, input: BuddySearchInput | string): Promise<BuddySearchAnswer> => (await ask(who, typeof input === "string" ? { text: input } : input).expect(200)).body;
/** The whole text of each hit. */
export const found = async (who: Who, input: BuddySearchInput | string): Promise<string[]> => (await search(who, input)).hits.map((hit) => hit.parts.map((p) => p.text).join(""));

const cipherOf = async (chatId: number) => {
  const { wrappedKey } = await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId }, select: { wrappedKey: true } });
  const holder: KeyHolder = { orgId: ORG, workspaceKey: (await inOrg(() => usualWorkspaceKey(ORG)))! };
  return chatSearchCipher(holder, { id: chatId, wrappedKey: wrappedKey! });
};

/** Many messages at once, past the limits of the routes. Answers the number of the first one. */
export async function writeMany(chatId: number, senderId: string, texts: readonly string[], sentAt: (i: number) => Date = (i) => new Date(Date.now() - (texts.length - i) * 1_000)): Promise<number> {
  const { cipher } = await cipherOf(chatId);
  const { lastSeq, lastChangeSeq } = await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId } });
  const rows = texts.map((text, i) => {
    const [seq, id] = [lastSeq + 1 + i, randomUUID()];
    return { chatId, seq, id, clientId: randomUUID(), senderId, sentAt: sentAt(i), changeSeq: lastChangeSeq + 1 + i, bodyEnc: cipher.seal(`<p>${text}</p>`, messageItem(seq, id), "body") };
  });
  for (let at = 0; at < rows.length; at += 1_000) await tenant.buddyMessage.createMany({ data: rows.slice(at, at + 1_000) });
  await tenant.buddyChat.update({ where: { id: chatId }, data: { lastSeq: lastSeq + rows.length, lastChangeSeq: lastChangeSeq + rows.length, lastMessageAt: rows.at(-1)!.sentAt }, select: { id: true } });
  return lastSeq + 1;
}

/** Makes a change to messages while the table can't be touched, as when another server works on the chat: the old words stay in it until the night. */
export async function withOldWordsLeft(chatId: number, change: () => Promise<unknown>): Promise<void> {
  const before = await tenant.buddySearchWord.findMany({ where: { chatId } });
  await change();
  await oldWordsGone();
  await tenant.buddySearchWord.deleteMany({ where: { chatId } });
  await tenant.buddySearchWord.createMany({ data: before });
}

const inOrder = (table: Record<string, number[]>) => Object.fromEntries(Object.entries(table).sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, seqs]) => [code, [...seqs].sort((a, b) => a - b)]));

/** Code to the numbers it leads to, as the table has it. */
export async function tableOf(chatId: number): Promise<Record<string, number[]>> {
  const table: Record<string, number[]> = {};
  for (const row of await tenant.buddySearchWord.findMany({ where: { chatId }, orderBy: [{ code: "asc" }, { block: "asc" }] })) {
    const seqs = buddySearchSeqs(row.block, row.positions);
    if (row.positions.length !== seqs.length * 2) throw new Error("A place stands twice in the table.");
    const key = Buffer.from(row.code).toString("hex");
    table[key] ??= [];
    table[key].push(...seqs);
  }
  return inOrder(table);
}
/** The same as it should be by the messages as they are now. */
export async function tableByMessages(chatId: number): Promise<Record<string, number[]>> {
  const { cipher, codesOf } = await cipherOf(chatId);
  const table: Record<string, number[]> = {};
  for (const row of await tenant.buddyMessage.findMany({ where: { chatId, kind: "TEXT", bodyEnc: { not: null } }, orderBy: { seq: "asc" }, select: { seq: true, id: true, bodyEnc: true } })) {
    for (const code of codesOf(searchedStored(cipher.open(row.bodyEnc!, messageItem(row.seq, row.id), "body")))) {
      const key = code.toString("hex");
      table[key] ??= [];
      table[key].push(row.seq);
    }
  }
  return inOrder(table);
}
