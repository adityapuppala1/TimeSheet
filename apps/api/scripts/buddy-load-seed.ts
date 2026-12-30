/**
 * Fills a THROWAWAY workspace for buddy-load.ts: invented people, direct chats, groups of 5 to 200, old messages with their search table,
 * and tickets and timesheets for the other pages. Refuses any database whose name does not contain the word "load".
 *
 *   npx tsx scripts/buddy-load-seed.ts --people 500 --messages 400000
 */
/* eslint-disable sonarjs/pseudo-random -- it only chooses who does what in a test */
import { randomUUID } from "node:crypto";
import { BUDDY_DEFAULT_SETTINGS } from "@timesheet/shared";
import { prisma } from "../src/config/prisma.js";
import { directKeyOf } from "../src/services/buddy/direct.js";
import { CHAT_ITEM, messageItem, newChatCipher, type ChatCipher, type KeyHolder } from "../src/services/buddy/keys.js";
import { fillWorkspace } from "../src/services/buddy/search/run.js";
import { ensureWorkspaceKey } from "../src/services/buddy/workspace-key.js";
import { inLoadWorkspace, LOAD_EMAIL, loadWord, numberArg } from "./lib/buddy-load-world.js";

const PEOPLE = numberArg("people", 500);
const MESSAGES = numberArg("messages", 400_000);
const DAYS = 120;
/** How many groups of how many people, for 500 people. Everybody also has direct chats with about ten others. */
const GROUPS: [groups: number, from: number, to: number][] = [[90, 5, 20], [30, 20, 60], [10, 60, 120], [4, 200, 200]];
const DIRECT_PER_PERSON = 5;

const pick = <T>(from: readonly T[]): T => from[Math.floor(Math.random() * from.length)];
const between = (from: number, to: number) => from + Math.floor(Math.random() * (to - from + 1));
function some<T>(from: readonly T[], count: number): T[] {
  const found = new Set<T>();
  while (found.size < Math.min(count, from.length)) found.add(pick(from));
  return [...found];
}
async function inParts<T>(rows: readonly T[], size: number, write: (part: T[]) => Promise<unknown>): Promise<void> {
  for (let at = 0; at < rows.length; at += size) await write(rows.slice(at, at + size));
}

const WORDS = 4_000;
const words = () => Array.from({ length: between(3, 18) }, () => loadWord(Math.floor(WORDS * Math.random() ** 3))).join(" ");

interface Chat {
  id: number;
  cipher: ChatCipher;
  members: string[];
  weight: number;
}

async function people(): Promise<string[]> {
  const { id: roleId } = await prisma.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- "-" is no hash of anything: these made-up people of a load test cannot sign in with a password
  const rows = Array.from({ length: PEOPLE }, (_, i) => ({ id: randomUUID(), name: `Load Person ${i + 1}`, email: `person-${i + 1}${LOAD_EMAIL}`, passwordHash: "-", status: "ACTIVE" as const, accountType: "EMPLOYEE" as const, roleId }));
  await prisma.user.createMany({ data: rows });
  await prisma.session.createMany({ data: rows.map(({ id }) => ({ id, userId: id, refreshHash: "no-refresh", authMethod: "PASSWORD", expiresAt: new Date(Date.now() + 365 * 86_400_000) })) });
  return rows.map(({ id }) => id);
}

async function otherPages(ids: readonly string[]): Promise<void> {
  const projects = Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ({ id: randomUUID(), code: `LOAD${i + 1}`, name: `Load project ${i + 1}` }));
  await prisma.project.createMany({ data: projects });
  const modules = projects.map(({ id }) => ({ id: randomUUID(), projectId: id, name: "Work" }));
  await prisma.projectModule.createMany({ data: modules });
  await prisma.userProjectAssignment.createMany({ data: ids.map((userId, i) => ({ userId, projectId: projects[i % projects.length].id })) });
  const tickets = projects.flatMap(({ id, code }, p) => Array.from({ length: 200 }, (_, n) => ({ key: `${code}-${n + 1}`, projectId: id, moduleId: modules[p].id, title: words(), description: words(), reporterId: ids[p + projects.length * (n % 50)] ?? ids[p], assigneeId: ids[p + projects.length * ((n + 7) % 50)] ?? ids[p] })));
  await inParts(tickets, 1_000, (data) => prisma.ticket.createMany({ data }));
  const times = ids.flatMap((userId, i) => Array.from({ length: 40 }, (_, day) => ({ userId, projectId: projects[i % projects.length].id, moduleId: modules[i % projects.length].id, activityType: "Development", taskDescription: words(), workDate: new Date(Date.now() - day * 86_400_000), startTime: "09:00", endTime: "17:00", totalHours: 8, status: "SUBMITTED" as const })));
  await inParts(times, 2_000, (data) => prisma.timesheet.createMany({ data }));
}

async function chat(holder: KeyHolder, members: string[], weight: number, name: string | null): Promise<Chat> {
  const { id } = await prisma.buddyChat.create({ data: { kind: name === null ? "DIRECT" : "GROUP", directKey: name === null ? directKeyOf(members[0], members[1]) : null, createdById: members[0] }, select: { id: true } });
  const { wrappedKey, cipher } = newChatCipher(holder, id);
  await prisma.buddyChat.update({ where: { id }, data: { wrappedKey, titleEnc: name === null ? null : cipher.seal(name, CHAT_ITEM, "title") }, select: { id: true } });
  await prisma.buddyChatMember.createMany({ data: members.map((userId, i) => ({ chatId: id, userId, role: name !== null && i === 0 ? "OWNER" : "MEMBER" })) });
  return { id, cipher, members, weight };
}

async function chats(holder: KeyHolder, ids: readonly string[]): Promise<Chat[]> {
  const made: Chat[] = [];
  const pairs = new Set<string>();
  for (const a of ids) for (const b of some(ids, DIRECT_PER_PERSON)) if (a !== b) pairs.add(directKeyOf(a, b));
  for (const pair of pairs) made.push(await chat(holder, pair.split(":"), Math.random() ** 3, null));
  for (const [groups, from, to] of GROUPS) {
    for (let n = 0; n < Math.ceil((groups * ids.length) / 500); n += 1) made.push(await chat(holder, some(ids, between(from, to)), 5 + 40 * Math.random() ** 2, `Load group ${made.length}`));
  }
  return made;
}

async function messages(all: readonly Chat[]): Promise<void> {
  const weights = all.reduce((sum, c) => sum + c.weight, 0);
  for (const { id: chatId, cipher, members, weight } of all) {
    const count = Math.round((MESSAGES * weight) / weights);
    if (count === 0) continue;
    const start = Date.now() - DAYS * 86_400_000;
    const rows = Array.from({ length: count }, (_, i) => {
      const [seq, id] = [i + 1, randomUUID()];
      return { chatId, seq, id, clientId: randomUUID(), senderId: pick(members), changeSeq: seq, sentAt: new Date(start + ((i + Math.random()) / count) * (DAYS * 86_400_000 - 60_000)), bodyEnc: cipher.seal(`<p>${words()}</p>`, messageItem(seq, id), "body") };
    });
    await inParts(rows, 1_000, (data) => prisma.buddyMessage.createMany({ data }));
    await prisma.buddyChat.update({ where: { id: chatId }, data: { lastSeq: count, lastChangeSeq: count, lastMessageAt: rows[count - 1].sentAt }, select: { id: true } });
    // Most people have read everything, the others are a little behind.
    await prisma.buddyChatMember.updateMany({ where: { chatId }, data: { lastReadSeq: count } });
    await prisma.buddyChatMember.updateMany({ where: { chatId, userId: { in: some(members, Math.floor(members.length / 5)) } }, data: { lastReadSeq: Math.max(0, count - between(1, 30)) } });
  }
}

await inLoadWorkspace(async (orgId) => {
  if ((await prisma.user.count({ where: { email: { endsWith: LOAD_EMAIL } } })) > 0) throw new Error("This workspace is filled already. Use a new database.");
  await prisma.buddyChatSettings.create({ data: { id: "global", version: 1, value: { ...BUDDY_DEFAULT_SETTINGS, enabled: true } as object } });
  const holder: KeyHolder = { orgId, workspaceKey: await ensureWorkspaceKey(orgId) };
  const ids = await people();
  await otherPages(ids);
  const all = await chats(holder, ids);
  console.log(`${ids.length} people, ${all.length} chats. Writing ${MESSAGES} messages.`);
  await messages(all);
  console.log("Filling the search table.");
  for (let done = false; !done; ) ({ finished: done } = await fillWorkspace(orgId, 60_000, { rest: async () => undefined, over: () => false }));
  console.log(`Done: ${await prisma.buddyMessage.count()} messages, ${await prisma.buddySearchWord.count()} rows in the search table.`);
});
process.exit();
