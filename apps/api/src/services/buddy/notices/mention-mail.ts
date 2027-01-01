/**
 * The email about missed mentions: only where the workspace switched it on. Asked every minute by the one server that has the turn (dashboard/watch.ts).
 *
 *   - a mention that stayed unread for an hour, at most one email every four hours, and each mention is in one email only;
 *   - not from a muted chat, not from somebody they blocked, not a deleted message, nothing older than a week;
 *   - only to people who may use Buddy Chat now, who did not switch these emails off, and in their working hours when they or the workspace want that;
 *   - it says how many, never who, where or what.
 *
 * ONCE ACROSS SERVERS: whoever sets `mentionMailAt` sends. It is set before, so a server that stops in between leaves an email out instead of sending two. It stays when the mail
 * fails: what can be tried again is tried again by the mail queue (workers/mail-queue.worker.ts), and a second one from here would come on top.
 *
 * ONE AFTER THE OTHER, and each person is marked only when it is their turn: the mail server takes so many a minute, and by then somebody may have read what they missed.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_DEFAULT_CHOICES, BUDDY_EVERYONE, type BuddySettings } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { templates } from "../../mail-templates.js";
import { dispatchTransactional } from "../../notify.service.js";
import { keepReachable } from "../people.js";
import { choicesOf, isQuietFor } from "./choices.js";
import { stillCounts } from "./mentions.js";

const HOUR_MS = 3_600_000;
const UNREAD_FOR_MS = HOUR_MS;
const AT_MOST_EVERY_MS = 4 * HOUR_MS;
const NOT_OLDER_MS = 7 * 24 * HOUR_MS;
/** People looked at in one question, and how many of them in one run. A large workspace is gone through over some minutes, and nobody is left out for long. */
const PEOPLE_AT_ONCE = 500;
const PEOPLE_MOST = 2_000;
/** Of one run. The rest comes with the next one: many people who are outside their working hours do not keep the others waiting for ever. */
const MAILS_MOST = 500;

/** The next people who are in a chat and could get an email now, by id. */
async function nextPeople(after: string, now: Date): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ userId: string }[]>`
    SELECT DISTINCT p.userId AS userId FROM \`BuddyChatMember\` p LEFT JOIN \`BuddyPersonChoice\` o ON o.userId = p.userId
    WHERE p.userId > ${after} AND p.leftAt IS NULL AND COALESCE(o.emailMentions, ${BUDDY_DEFAULT_CHOICES.emailMentions}) = 1
      AND (o.mentionMailAt IS NULL OR o.mentionMailAt <= ${new Date(now.getTime() - AT_MOST_EVERY_MS)})
    ORDER BY p.userId LIMIT ${PEOPLE_AT_ONCE}`;
  return rows.map((row) => row.userId);
}

/** Which of these people have missed mentions that no email told of yet, and how many. From each person to their chats, and there only to what they have not read: so
 *  a mention of everyone in a large group costs nothing for those who read it. Two questions, of the person and of everyone, because each has its place in the index. */
async function missed(people: readonly string[], now: Date): Promise<{ userId: string; count: number }[]> {
  if (people.length === 0) return [];
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const person = Prisma.sql`p.userId`;
  const everyone = Prisma.sql`${BUDDY_EVERYONE}`;
  const of = (mentioned: Prisma.Sql) => Prisma.sql`
    SELECT STRAIGHT_JOIN p.userId AS userId, x.chatId AS chatId, x.seq AS seq FROM \`BuddyChatMember\` p
    JOIN \`BuddyMention\` x FORCE INDEX (\`BuddyMention_userId_chatId_seq_idx\`) ON x.userId = ${mentioned} AND x.chatId = p.chatId AND x.seq > p.lastReadSeq
    JOIN \`BuddyMessage\` m ON m.chatId = x.chatId AND m.seq = x.seq
    LEFT JOIN \`BuddyPersonChoice\` o ON o.userId = p.userId
    WHERE p.userId IN (${Prisma.join([...people])}) AND p.leftAt IS NULL AND (p.mutedUntil IS NULL OR p.mutedUntil <= ${now}) AND x.seq > p.fromSeq
      AND x.at > ${ago(NOT_OLDER_MS)} AND x.at <= ${ago(UNREAD_FOR_MS)} AND ${stillCounts(person)} AND COALESCE(o.emailMentions, ${BUDDY_DEFAULT_CHOICES.emailMentions}) = 1
      AND (o.mentionMailAt IS NULL OR (o.mentionMailAt <= ${ago(AT_MOST_EVERY_MS)} AND x.at > o.mentionMailAt - INTERVAL 1 HOUR))`;
  const rows = await prisma.$queryRaw<{ userId: string; n: number | bigint }[]>`
    SELECT t.userId AS userId, COUNT(DISTINCT t.chatId, t.seq) AS n FROM (${of(person)} UNION ALL ${of(everyone)}) t GROUP BY t.userId`;
  return rows.map((row) => ({ userId: row.userId, count: Number(row.n) }));
}

/** By workspace: whom the last run came to. The next one goes on after them, so everybody gets their turn. */
const cameTo = new Map<string, string>();
/** The next people with missed mentions, once around at most. */
export async function nextMissed(orgId: string, now: Date): Promise<string[]> {
  const found: string[] = [];
  const from = cameTo.get(orgId) ?? "";
  let around = from === "";
  for (let looked = 0, after = from; looked < PEOPLE_MOST && found.length < MAILS_MOST; ) {
    const people = await nextPeople(after, now);
    looked += people.length;
    found.push(...(await missed(people, now)).map((m) => m.userId));
    after = people.length < PEOPLE_AT_ONCE ? "" : people.at(-1)!;
    cameTo.set(orgId, after);
    if (after !== "") continue;
    if (around) break;
    around = true;
  }
  return [...new Set(found)];
}

/** True for one server only. */
async function claim(userId: string, now: Date): Promise<boolean> {
  await prisma.buddyPersonChoice.createMany({ data: [{ userId }], skipDuplicates: true });
  const { count } = await prisma.buddyPersonChoice.updateMany({ where: { userId, OR: [{ mentionMailAt: null }, { mentionMailAt: { lte: new Date(now.getTime() - AT_MOST_EVERY_MS) } }] }, data: { mentionMailAt: now } });
  return count === 1;
}

async function mailTo(userId: string, settings: BuddySettings, now: Date): Promise<boolean> {
  if (await isQuietFor(userId, (await choicesOf(userId)).outsideHours, settings, now)) return false;
  // The list can be some minutes old by now.
  const [still] = await missed([userId], now);
  const user = still && (await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }));
  if (!user || !(await claim(userId, now))) return false;
  const vars = { name: user.name, count: still.count, mentions: still.count === 1 ? "1 message mentions you" : `${still.count} messages mention you` };
  await dispatchTransactional({ to: user.email, templateKey: "buddy.mentions", vars, fallback: { subject: "You were mentioned in Buddy Chat", html: templates.buddyMentions(vars) }, skipBcc: true });
  return true;
}

/** How many emails were sent. */
export async function mailMissedMentions(settings: BuddySettings, now = new Date()): Promise<number> {
  if (!settings.enabled || !settings.emailMissedMentions) return 0;
  const waiting = await nextMissed(requireTenantContext().orgId, now);
  const reachable = await keepReachable(waiting);
  let sent = 0;
  for (const userId of waiting.filter((id) => reachable.has(id))) {
    try {
      if (await mailTo(userId, settings, now)) sent += 1;
    } catch (error) {
      console.error(`[buddy-watch] an email about mentions could not be sent: ${errorCodeOf(error)}`);
    }
  }
  return sent;
}
