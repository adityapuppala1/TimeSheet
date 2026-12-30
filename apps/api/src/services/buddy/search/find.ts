/**
 * POST /api/buddy/search: the messages with all the words, newest first over all chats of one person.
 *
 * WHO MAY SEE A HIT is decided by the same rules as everywhere (access.ts, message-view.ts) for each one: what the person may read of the chat, no text
 * that was edited after they left, nothing deleted, and in a group nothing of somebody they blocked (the chat shows it folded). And every
 * hit is compared with its text: a code in the table only says where to look.
 *
 * NOTHING IN THE ANSWER TELLS WHAT A MESSAGE USED TO SAY. The table can still know the words of a deleted or edited message. So a message this person can't
 * read, or that does not hold the words any more, is not only left out: it counts for nothing. Whether there is a next page, and where
 * it begins, follows only from messages they can read as they are now. A page that is full has a next one only when another hit was really found.
 *
 * HOW IT GOES. For each chat there is a line of messages that can be hits, newest first (candidates.ts). They are read only as far as needed: always
 * those of the chats that can have the next newest one, so a page costs about as many messages as it shows, however many chats and
 * messages there are. Between them other requests get their turn (breathe.ts).
 *
 * THE WORK IS BOUNDED (MOST, BYTES_MOST). When it is used up and there is more to look at, the page ends there, and the cursor goes on from there. What is not
 * in the table yet is read as well, the newest WAITING_MOST messages of it; is there more, `incomplete` says so. It says so too while a text that
 * was edited is not in the table with its new words, which takes a minute.
 *
 * THE WORDS are what a person looks for. They are in no log, no table, no count and no error message.
 */
import { Prisma } from "@prisma/client";
import { buddySearchSchema, type BuddyFileNote, type BuddySearchAnswer, type BuddySearchChat, type BuddySearchHit } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { accessOf, CHAT_SELECT, chatNotFound, isGroup, MEMBER_SELECT, newestSeq, type BuddyAccess } from "../access.js";
import { groupName } from "../chats.js";
import { otherIn } from "../direct.js";
import type { BuddyCaller } from "../gate.js";
import { chatSearchCipher, type ChatCipher } from "../keys.js";
import { countSearch } from "../limits.js";
import { MESSAGE_SELECT, openFor, type MessageRow } from "../message-view.js";
import { namePeople } from "../people.js";
import { inTurns } from "../shared-read.js";
import { blob } from "../tx.js";
import { breather, type Breathe } from "./breathe.js";
import { lookFurther, lookupDone, newLookup, upToMoment, type Lookup } from "./candidates.js";
import { asWords, excerpt, formsToLookUp, holdsAll, searchedText, searchWords, type SearchWord } from "./words.js";

/** Chats of one search, the ones with the newest messages. */
const CHATS_MOST = 500;
/** Messages of one request, and their size as they are stored: found in the table, and not in the table yet. */
const MOST = 6_000;
const BYTES_MOST = 8 * 1024 * 1024;
const WAITING_MOST = 3_000;
/** Rows of the table in the first look, over all chats. */
const FIRST_ROWS = 2_400;
/** Chats read together, and how many messages of each: more every time, because whoever needs many needs them soon. */
const CHATS_AT_ONCE = 48;
const FIRST_MESSAGES = 4;
const MESSAGES_AT_ONCE = 128;
/** Of one read: from one chat, and altogether. Long messages are read fewer at a time. */
const CHAT_BYTES_AT_ONCE = 256 * 1024;
const ROWS_AT_ONCE = 600;
/** Searches at the same time in one workspace, and on this server. The others wait their turn. */
const turns = inTurns(3, 8);

/** Newest first: by time, then by chat and number, so that every message has its place. */
interface Place {
  at: number;
  chatId: number;
  seq: number;
}
const isBefore = (a: Place, b: Place): boolean => a.at < b.at || (a.at === b.at && (a.chatId < b.chatId || (a.chatId === b.chatId && a.seq < b.seq)));

const CURSOR = /^(\d{1,15})\.(\d{1,10})\.(\d{1,10})$/;
function readCursor(cursor: string | undefined): Place | null {
  const at = CURSOR.exec(cursor ?? "");
  return at ? { at: Number(at[1]), chatId: Number(at[2]), seq: Number(at[3]) } : null;
}
const cursorOf = ({ at, chatId, seq }: Place): string => `${at}.${chatId}.${seq}`;

interface Hit extends Place {
  row: MessageRow;
  text: string;
  hasLink: boolean;
  files: BuddyFileNote[];
}
interface Wanted {
  words: SearchWord[];
  /** What the table was asked for. */
  lookedUp: SearchWord[];
  personId: string | null;
  hasLink: boolean;
  fileKind: "PICTURE" | "VIDEO" | "DOCUMENT" | null;
  /** Nothing older than this. */
  since: number;
  /** Only what stands before it. */
  before: Place | null;
  blocked: ReadonlySet<string>;
}
const placeOf = (row: MessageRow): Place => ({ at: row.sentAt.getTime(), chatId: row.chatId, seq: row.seq });
const sizeOf = (row: MessageRow): number => row.bodyEnc?.length ?? 0;

/** One chat in the search. */
class Line {
  /** Read and not looked at yet, newest first. Only messages this person can read now. */
  readonly rows: MessageRow[] = [];
  /** Nothing that comes later is newer than this. */
  newest: number;
  private take = FIRST_MESSAGES;

  constructor(
    readonly access: BuddyAccess,
    readonly cipher: ChatCipher,
    /** Not in the table yet: from `next` down to `last`. */
    readonly waiting: { next: number; last: number },
    readonly lookup: Lookup,
    /** From the table, newest first. */
    public found: number[],
    before: Place | null
  ) {
    // Of somebody who left: a second more, because that time is kept in whole seconds.
    const last = (access.active ? access.chat.lastMessageAt : access.member.leftAt)?.getTime() ?? 0;
    this.newest = Math.min(access.active ? last : last + 1_000, before?.at ?? Number.POSITIVE_INFINITY);
  }

  /** Nothing more to read. */
  get readOut(): boolean {
    return this.waiting.next < this.waiting.last && this.found.length === 0 && lookupDone(this.lookup);
  }
  get needsLookup(): boolean {
    return this.waiting.next < this.waiting.last && this.found.length === 0 && !lookupDone(this.lookup);
  }
  stop(): void {
    this.rows.length = 0;
    this.waiting.next = this.waiting.last - 1;
    this.found = [];
    this.lookup.block = -1;
  }
  /** The next numbers to read. Empty: look further in the table first. */
  next(): number[] {
    const { waiting, take } = this;
    this.take = Math.min(MESSAGES_AT_ONCE, take * 4);
    if (waiting.next < waiting.last) return this.found.splice(0, take);
    const to = Math.max(waiting.last, waiting.next - take + 1);
    const seqs = Array.from({ length: waiting.next - to + 1 }, (_, i) => waiting.next - i);
    waiting.next = to - 1;
    return seqs;
  }
  /** What was read of it. */
  add(rows: readonly MessageRow[]): void {
    this.rows.push(...rows);
    const average = rows.reduce((sum, row) => sum + sizeOf(row), 0) / Math.max(1, rows.length);
    if (average > 0) this.take = Math.max(1, Math.min(this.take, Math.floor(CHAT_BYTES_AT_ONCE / average)));
  }
}

/** The text of a message in this line, or null when it is no text they can read with the words it was found by. Such a one must leave no trace (see above). */
function textOf(line: Line, row: MessageRow, wanted: Wanted): { text: string; hasLink: boolean; files: BuddyFileNote[] } | null {
  const { html, files } = openFor(line.access, line.cipher, row);
  if (html === null) return null;
  const text = searchedText(html, files);
  if (mayBeOld(line, row) && !holdsAll(text, wanted.lookedUp)) return null;
  return { text, hasLink: html.includes("<a href="), files };
}
/** DOCUMENT: everything but pictures and video. */
const hasFile = (files: readonly BuddyFileNote[], kind: Wanted["fileKind"]): boolean => kind === null || files.some((f) => (f.kind === "PICTURE" || f.kind === "VIDEO" ? f.kind === kind : kind === "DOCUMENT"));
/** It was edited since the table was cleaned, so it can have been found by a word it does not hold any more. */
const mayBeOld = ({ access }: Line, row: MessageRow): boolean => row.seq <= marksOf(access).indexedSeq && row.editChangeSeq > marksOf(access).cleanedChangeSeq;

/** `null`: it counts for nothing. "NO": they can read it, and it is no hit. */
function check(line: Line, row: MessageRow, wanted: Wanted): Hit | "NO" | null {
  const shown = (wanted.personId === null || row.senderId === wanted.personId) && !(isGroup(line.access) && wanted.blocked.has(row.senderId ?? ""));
  if (!shown && !mayBeOld(line, row)) return "NO";
  const said = textOf(line, row, wanted);
  if (said === null) return null;
  return shown && (!wanted.hasLink || said.hasLink) && hasFile(said.files, wanted.fileKind) && holdsAll(said.text, wanted.words) ? { ...placeOf(row), row, ...said } : "NO";
}

/** Only what this person can read: not what is deleted, and of a chat they left no text that was edited since. */
async function readMessages(asked: readonly { line: Line; seqs: number[] }[]): Promise<Map<number, MessageRow[]>> {
  const of = ({ line: { access }, seqs }: { line: Line; seqs: number[] }): Prisma.BuddyMessageWhereInput => ({ chatId: access.chat.id, seq: { in: seqs }, ...(access.active ? {} : { editChangeSeq: { lte: access.member.toChangeSeq ?? 0 } }) });
  const rows = await prisma.buddyMessage.findMany({ where: { kind: "TEXT", deletedAt: null, bodyEnc: { not: null }, OR: asked.map(of) }, orderBy: [{ chatId: "asc" }, { seq: "desc" }], select: MESSAGE_SELECT });
  const found = new Map<number, MessageRow[]>();
  for (const row of rows) {
    const known = found.get(row.chatId);
    if (known) known.push(row);
    else found.set(row.chatId, [row]);
  }
  return found;
}

/** The next messages of these chats. */
async function readOn(now: readonly Line[], wanted: Wanted, breathe: Breathe): Promise<void> {
  const empty = now.filter((l) => l.needsLookup);
  const further = await lookFurther(empty.map((l) => l.lookup), breathe);
  for (const line of empty) line.found = further.get(line.access.chat.id) ?? [];
  const asked: { line: Line; seqs: number[] }[] = [];
  for (let rows = 0, at = 0; at < now.length && rows < ROWS_AT_ONCE; at += 1) {
    const seqs = now[at].next();
    if (seqs.length > 0) asked.push({ line: now[at], seqs });
    rows += seqs.length;
  }
  if (asked.length === 0) return;
  const rows = await readMessages(asked);
  for (const { line } of asked) line.add((rows.get(line.access.chat.id) ?? []).filter((row) => wanted.before === null || isBefore(placeOf(row), wanted.before)));
}

/** The chat with the newest message in hand, once no other chat can have a newer one. null: all of them are at their end. */
async function nextLine(lines: readonly Line[], wanted: Wanted, breathe: Breathe): Promise<Line | null> {
  for (;;) {
    let first: Line | null = null;
    for (const line of lines) if (line.rows.length > 0 && (first === null || isBefore(placeOf(first.rows[0]), placeOf(line.rows[0])))) first = line;
    const least = first === null ? Number.NEGATIVE_INFINITY : first.rows[0].sentAt.getTime();
    const behind = lines.filter((l) => l.rows.length === 0 && !l.readOut && l.newest >= least).sort((a, b) => b.newest - a.newest);
    if (behind.length === 0) return first;
    await breathe();
    await readOn(behind.slice(0, CHATS_AT_ONCE), wanted, breathe);
  }
}

/** Reads until there are `limit` hits and one more is found, or the work is used up. The second answer: how far it came, or null when there is no more. */
async function collect(lines: readonly Line[], wanted: Wanted, limit: number, breathe: Breathe): Promise<{ hits: Hit[]; next: Place | null }> {
  const hits: Hit[] = [];
  /** The last one that counted. */
  let last: Place | null = null;
  let [messages, bytes] = [0, 0];
  for (;;) {
    const line = await nextLine(lines, wanted, breathe);
    if (line === null) return { hits, next: null };
    const row = line.rows.shift()!;
    const place = placeOf(row);
    line.newest = Math.min(line.newest, place.at);
    if (place.at < wanted.since) {
      line.stop();
      continue;
    }
    await breathe();
    const is = check(line, row, wanted);
    if (is === null) continue;
    // There is one more: a hit after a full page, or anything they can read after the work was used up.
    if ((is !== "NO" && hits.length === limit) || messages >= MOST || bytes >= BYTES_MOST) return { hits, next: last };
    if (is !== "NO") hits.push(is);
    last = place;
    messages += 1;
    bytes += sizeOf(row);
  }
}

/** The newest chats of this person that a search goes through, as they may read them. */
async function chatsOf(caller: BuddyCaller, chatId: number | undefined): Promise<{ accesses: BuddyAccess[]; more: boolean }> {
  const rows = await prisma.buddyChatMember.findMany({
    where: { userId: caller.id, ...(chatId === undefined ? {} : { chatId }), OR: [{ leftAt: null }, { toSeq: { not: null } }], chat: { wrappedKey: { not: null } } },
    orderBy: [{ chat: { lastMessageAt: "desc" } }, { chatId: "desc" }],
    take: CHATS_MOST + 1,
    select: { ...MEMBER_SELECT, chat: { select: { ...CHAT_SELECT, indexedSeq: true, indexedChangeSeq: true, cleanedChangeSeq: true } } }
  });
  const accesses = rows.slice(0, CHATS_MOST).flatMap((member) => accessOf(member.chat, member) ?? []);
  if (chatId !== undefined && accesses.length === 0) throw chatNotFound();
  return { accesses, more: rows.length > CHATS_MOST };
}
type Marks = { indexedSeq: number; indexedChangeSeq: number; cleanedChangeSeq: number };
const marksOf = (access: BuddyAccess): Marks => access.chat as BuddyAccess["chat"] & Marks;
const indexedOf = (access: BuddyAccess): number => marksOf(access).indexedSeq;

/** Is there a text whose newest words are not in the table yet? */
async function editsWait(accesses: readonly BuddyAccess[]): Promise<boolean> {
  const behind = accesses.filter((a) => a.active && indexedOf(a) > 0 && marksOf(a).indexedChangeSeq < a.chat.lastChangeSeq);
  if (behind.length === 0) return false;
  const any = behind.map((a) => Prisma.sql`(chatId = ${a.chat.id} AND changeSeq > ${marksOf(a).indexedChangeSeq} AND editChangeSeq > ${marksOf(a).indexedChangeSeq} AND seq <= ${indexedOf(a)})`);
  return (await prisma.$queryRaw<unknown[]>`SELECT 1 FROM \`BuddyMessage\` WHERE (${Prisma.join(any, " OR ")}) AND deletedAt IS NULL LIMIT 1`).length > 0;
}

/** How many of the messages that are not in the table each chat may read: the same for all, and what one does not need goes to the others. */
function share(needed: readonly number[], most: number): number[] {
  const order = needed.map((n, i) => ({ n, i })).sort((a, b) => a.n - b.n);
  const given = needed.map(() => 0);
  let left = most;
  order.forEach(({ n, i }, at) => {
    given[i] = Math.min(n, Math.floor(left / (order.length - at)));
    left -= given[i];
  });
  return given;
}

async function linesOf(caller: BuddyCaller, accesses: readonly BuddyAccess[], forms: readonly string[], before: Place | null, breathe: Breathe): Promise<{ lines: Line[]; skipped: boolean }> {
  const all = accesses.map((access) => ({ chatId: access.chat.id, from: access.member.fromSeq, to: newestSeq(access) }));
  const isLater = ({ chat, active }: BuddyAccess) => before !== null && (!active || (chat.lastMessageAt?.getTime() ?? 0) > before.at);
  const cut = before ? new Map((await upToMoment(all.filter((_, i) => isLater(accesses[i])), new Date(before.at))).map((range) => [range.chatId, range])) : null;
  const parts = all.map((range) => cut?.get(range.chatId) ?? range).map((range, i) => ({ access: accesses[i], range })).filter(({ range }) => range.to > range.from);
  const waitingFrom = parts.map(({ access, range }) => Math.max(range.from, indexedOf(access)) + 1);
  const needed = parts.map(({ range }, i) => Math.max(0, range.to - waitingFrom[i] + 1));
  const given = share(needed, WAITING_MOST);
  const width = Math.max(1, Math.floor(FIRST_ROWS / Math.max(1, parts.length * forms.length)));
  const lines: Line[] = [];
  for (const [i, { access, range }] of parts.entries()) {
    await breathe();
    const { cipher, codeOf } = chatSearchCipher(caller, { id: range.chatId, wrappedKey: access.chat.wrappedKey! });
    const lookup = newLookup({ ...range, to: Math.min(range.to, indexedOf(access)) }, forms.map((form) => blob(codeOf(form))), width);
    lines.push(new Line(access, cipher, { next: needed[i] === 0 ? 0 : range.to, last: needed[i] === 0 ? 1 : range.to - given[i] + 1 }, lookup, [], before));
  }
  // The first look, for all chats at once: most of them have none of the words, and are done with it.
  const found = await lookFurther(lines.map((l) => l.lookup), breathe);
  for (const line of lines) line.found = found.get(line.access.chat.id) ?? [];
  return { lines, skipped: needed.some((n, i) => n > given[i]) };
}

async function search(caller: BuddyCaller, input: ReturnType<typeof buddySearchSchema.parse>, words: SearchWord[]): Promise<BuddySearchAnswer> {
  const cursor = readCursor(input.cursor);
  // `to` itself is not in it.
  const to = input.to === undefined ? null : { at: new Date(input.to).getTime(), chatId: 0, seq: 0 };
  const before = cursor && to && isBefore(to, cursor) ? to : (cursor ?? to);
  const [{ accesses, more }, blocks] = await Promise.all([chatsOf(caller, input.chatId), prisma.buddyContact.findMany({ where: { userId: caller.id, state: "BLOCKED" }, select: { otherId: true } })]);
  const breathe = breather();
  const forms = formsToLookUp(words);
  const [{ lines, skipped }, edits] = await Promise.all([linesOf(caller, accesses, forms, before, breathe), editsWait(accesses)]);
  const wanted: Wanted = { words, lookedUp: asWords(forms), personId: input.personId ?? null, hasLink: input.hasLink === true, fileKind: input.fileKind ?? null, since: input.from === undefined ? Number.NEGATIVE_INFINITY : new Date(input.from).getTime(), before, blocked: new Set(blocks.map((b) => b.otherId)) };
  const { hits, next } = await collect(lines, wanted, input.limit, breathe);
  const named = accesses.filter((a) => hits.some((hit) => hit.chatId === a.chat.id));
  const people = await namePeople(caller.orgId, [...hits.map((hit) => hit.row.senderId), ...named.map((a) => otherIn(a.chat, caller.id))]);
  const chats = named.map((access): BuddySearchChat => {
    const otherId = otherIn(access.chat, caller.id);
    return { id: access.chat.id, kind: isGroup(access) ? "GROUP" : "DIRECT", name: isGroup(access) ? groupName(caller, access) : (people.find((p) => p.id === otherId)?.name ?? "Former user"), otherId, left: !access.active, pictureId: access.active ? access.chat.pictureId : null };
  });
  const fromSeqs = new Map(named.map((a) => [a.chat.id, a.member.fromSeq]));
  return {
    hits: hits.map(({ row, text, hasLink, files }): BuddySearchHit => ({
      chatId: row.chatId,
      seq: row.seq,
      senderId: row.senderId,
      sentAt: row.sentAt.toISOString(),
      editedAt: row.editedAt?.toISOString() ?? null,
      // A thread that began before they joined can't be opened: its replies stand in the chat itself (message-read.ts).
      threadSeq: row.threadSeq !== null && row.threadSeq > fromSeqs.get(row.chatId)! ? row.threadSeq : null,
      hasLink,
      ...(files.length > 0 ? { files } : {}),
      parts: excerpt(text, words)
    })),
    chats,
    people,
    cursor: next ? cursorOf(next) : null,
    incomplete: skipped || edits || more
  };
}

export async function searchMessages(caller: BuddyCaller, body: unknown): Promise<BuddySearchAnswer> {
  const input = buddySearchSchema.parse(body);
  const words = searchWords(input.text);
  if (words.length === 0) throw new AppError(422, "Write a word to look for.", { code: "BUDDY_SEARCH_EMPTY" });
  await countSearch(caller);
  return turns(caller.orgId, () => search(caller, input, words));
}
