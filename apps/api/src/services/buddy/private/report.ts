/**
 * Reporting private messages: the one place where the server gets the text of one, because the reporter's own device sends it (docs/superpowers/plans/2026-12-29-buddy-chat-private.md,
 * section 8). One message, and up to five earlier ones, each ticked by the reporter. Nothing else of the chat comes in, and nobody in the chat is told.
 *
 * THE PROOF. When a message was sent, the server stored a commitment made of its exact text and of an `opening` that only the devices have. The report brings both, and the server makes it
 * again:
 *   it is there, for this chat, sender and device      PROVEN
 *   an entry has the id, and it is another one         refused, all of it
 *   the entry is gone, or only a mark is left of it    NOT_PROVEN. A reviewer sees that nobody can check it
 *   no entry, and nothing that explains why            NO_TRACE. A reviewer reads that the server has no trace of such a message
 *   it can't have been sent (couldBe, below)           refused, all of it
 *
 * WHAT EXPLAINS A MISSING ENTRY. Every message of a chat has a number, without a gap, and entries go from the oldest on: a mark after the time the workspace keeps, nothing 90 days later
 * (records.ts). So one that is gone was sent more than 90 days ago, before everything that is left. A backup that was put back is another reason, but the server can't tell it from a text
 * that never was. Both can be reported, and neither is called a lie. The reporter gets NOT_PROVEN for both.
 *
 * IT IS LOOKED FOR BY WHAT IT SAYS, NOT BY ITS ID. The id in a text was written by the sender's device, and may be anything, for example that of another message. Were it looked for by that,
 * somebody could write messages that can be read and not reported. `n` is not compared for the same reason: the server has no such number, and a device may skip some.
 *
 * NOTHING OF IT IS LOGGED OR SAID IN AN ERROR, and the opening is not stored: whoever had both could prove the text to others.
 */
import { createHmac } from "node:crypto";
import { BUDDY_PRIVATE_CODES, BUDDY_PRIVATE_LIMITS, buddyPrivateBodySchema, buddyPrivateReportSchema, type BuddyPrivateBody, type BuddyPrivateReported, type BuddyReportProof } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { lockActor } from "../../sign-in-people.js";
import { privateNotFound, type BuddyPrivateCaller } from "../gate.js";
import { countReport } from "../limits.js";
import { inLine } from "../line.js";
import { privateOpenKey, reportWasStored, storePrivateReport, type PrivateReportCopy } from "../reports/raise.js";
import { blob, type BuddyDb } from "../tx.js";
import { restoredUntil } from "./after-restore.js";
import { activeHere, lockPrivateChat, otherOf, privateChatOf, type PrivateChatRow } from "./chats.js";
import { privateTx } from "./rows.js";

const unfit = () => new AppError(422, "This report doesn't fit what was sent in this chat, so it was not taken.", { code: BUDDY_PRIVATE_CODES.PROOF });

/* ---------- What came in ---------- */

interface Opened {
  body: string;
  opening: string;
}
type Text = Extract<BuddyPrivateBody, { kind: "TEXT" }>;
interface Claimed {
  text: Text;
  commitment: Buffer;
}
export const commitmentOf = ({ body, opening }: Opened): Buffer => createHmac("sha256", Buffer.from(opening, "base64")).update(body, "utf8").digest();

/** The rules of the browser for a copy that arrives (apps/web/src/lib/buddy/private/envelope.ts). null: no device of ours would have shown it as a message. */
export function readReported(opened: Opened): Claimed | null {
  let written: unknown;
  try {
    written = JSON.parse(opened.body);
  } catch {
    return null;
  }
  // Another spelling, or a name that stands twice: two readers could see two texts in it.
  if (JSON.stringify(written) !== opened.body) return null;
  const read = buddyPrivateBodySchema.safeParse(written);
  return read.success && read.data.kind === "TEXT" ? { text: read.data, commitment: commitmentOf(opened) } : null;
}

/** All of them, or a refusal: each is a text between these two people in this workspace, and the last one, which is reported, is by the other person. */
function readAll(me: BuddyPrivateCaller, other: string, all: readonly Opened[]): Claimed[] {
  const claims = all.map((opened) => {
    const claim = readReported(opened);
    const fits = claim?.text.workspace === me.orgId && ((claim.text.from === other && claim.text.to === me.id) || (claim.text.from === me.id && claim.text.to === other));
    if (!claim || !fits) throw unfit();
    return claim;
  });
  if (claims.at(-1)!.text.from === me.id) throw new AppError(409, "You can't report your own message.", { code: "BUDDY_REPORT_NOT_POSSIBLE" });
  return claims;
}

/* ---------- What the server has of it ---------- */

const ENTRY = { id: true, chatId: true, seq: true, senderId: true, senderDeviceId: true, commitment: true, sentAt: true } as const;
interface Checked extends PrivateReportCopy {
  /** Of its entry or mark, when there is one. */
  seq: number | null;
}

/** The clock of a sender's device may be a little fast. */
const CLOCK_MS = 5 * 60_000;
const MARKS_KEPT_MS = BUDDY_PRIVATE_LIMITS.removedDays * 86_400_000;
type Chat = Pick<PrivateChatRow, "id" | "lastSeq" | "createdAt">;
/** What the server knows that has a say about texts without an entry. */
interface Known {
  now: number;
  chat: Chat;
  /** Devices that could ever send, removed ones too, as "person device". Their rows stay until the person is erased. */
  devices: Set<string>;
  /** Something of the chat is gone altogether. */
  forgot: boolean;
  /** When the oldest entry that is left was sent. */
  oldest: number | null;
  /** What was sent until then may have been lost with a backup that was put back: the device and the whole chat, too. */
  restored: number | null;
}
const deviceName = ({ from, fromDevice }: Pick<Text, "from" | "fromDevice">) => `${from} ${fromDevice}`;
async function whatIsKnown(db: BuddyDb, chat: Chat, texts: readonly Text[]): Promise<Known> {
  const [devices, left, oldest, restored] = [
    await db.buddyPrivateDevice.findMany({ where: { id: { in: texts.map((text) => text.fromDevice) }, approvedAt: { not: null } }, select: { id: true, userId: true } }),
    await db.buddyPrivateMessage.count({ where: { chatId: chat.id } }),
    await db.buddyPrivateMessage.findFirst({ where: { chatId: chat.id, removedAt: null }, orderBy: { seq: "asc" }, select: { sentAt: true } }),
    await restoredUntil(db)
  ];
  return { now: Date.now(), chat, devices: new Set(devices.map((device) => deviceName({ from: device.userId, fromDevice: device.id }))), forgot: left < chat.lastSeq, oldest: oldest?.sentAt.getTime() ?? null, restored: restored?.getTime() ?? null };
}
/** Not of a time to come, from a device that person had, and in a chat somebody wrote in. */
function couldBe(text: Text, { now, chat, devices, restored }: Known): boolean {
  const at = Date.parse(text.at);
  if (at > now + CLOCK_MS) return false;
  return (chat.lastSeq > 0 && devices.has(deviceName(text))) || (restored !== null && at <= restored + CLOCK_MS);
}
/** Is it from the part of the chat that the server forgot in its own time? */
function isForgotten(text: Text, { now, chat, forgot, oldest }: Known): boolean {
  const at = Date.parse(text.at);
  return forgot && at < now - MARKS_KEPT_MS && at >= chat.createdAt.getTime() - CLOCK_MS && (oldest === null || at <= oldest + CLOCK_MS);
}

async function checkAll(db: BuddyDb, chat: Chat, claims: readonly Claimed[]): Promise<Checked[]> {
  const chatId = chat.id;
  const fitting = await db.buddyPrivateMessage.findMany({ where: { chatId, commitment: { in: claims.map((claim) => blob(claim.commitment)) } }, select: ENTRY });
  const named = await db.buddyPrivateMessage.findMany({ where: { id: { in: claims.map((claim) => claim.text.id) } }, select: ENTRY });
  let known: Known | null = null;
  const checked: Checked[] = [];
  for (const { text, commitment } of claims) {
    const entry = fitting.find((row) => row.commitment !== null && commitment.equals(row.commitment) && row.senderId === text.from && row.senderDeviceId === text.fromDevice);
    const copy = { senderId: text.from, text: text.text };
    if (entry) {
      checked.push({ ...copy, proof: "PROVEN", messageId: entry.id, sentAt: entry.sentAt, seq: entry.seq });
      continue;
    }
    // The column ignores case.
    const same = named.find((row) => row.id.toLowerCase() === text.id.toLowerCase());
    if (same && (same.chatId !== chatId || same.commitment !== null)) throw unfit();
    known ??= await whatIsKnown(db, chat, claims.map((claim) => claim.text));
    // The same words as for everything that doesn't fit: which of the reasons it was, is not said.
    if (!couldBe(text, known)) throw unfit();
    checked.push({ ...copy, proof: same || isForgotten(text, known) ? "NOT_PROVEN" : "NO_TRACE", messageId: text.id.toLowerCase(), sentAt: new Date(text.at), seq: same?.seq ?? null });
  }
  // "Earlier" is what they said it is, as far as the server can tell, and none is there twice.
  const places = checked.flatMap(({ seq }) => (seq === null ? [] : [seq]));
  const inOrder = places.every((seq, at) => at === 0 || seq > places[at - 1]);
  if (!inOrder || new Set(checked.map((copy) => copy.messageId)).size !== checked.length) throw unfit();
  return checked;
}

/* ---------- The report ---------- */

/** POST /reports, from an active device. Also while Private chat is STOPPED: what is on the device can still be read, so it can still be reported. */
export async function reportPrivate(me: BuddyPrivateCaller, input: unknown): Promise<{ created: boolean; report: BuddyPrivateReported }> {
  const { chatId, reason, note, message, earlier } = buddyPrivateReportSchema.parse(input);
  // Whoever is not in the chat, and whose other person was erased: the answer for one that never was.
  const chat = await privateChatOf(prisma, me, chatId);
  const other = otherOf(chat, me.id);
  if (other === null) throw privateNotFound();
  await activeHere(me);
  const claims = readAll(me, other, [...earlier, message]);
  const answer = (created: boolean, row: { createdAt: Date; proof: string | null }) => {
    // Never NO_TRACE: only a reviewer hears what the server still knows.
    const proof: BuddyReportProof = row.proof === "PROVEN" ? "PROVEN" : "NOT_PROVEN";
    return { created, report: { messageId: claims.at(-1)!.text.id, at: row.createdAt.toISOString(), proof } };
  };
  const known = async (db: BuddyDb, reported: Checked) => db.buddyReport.findUnique({ where: { openKey: privateOpenKey(chatId, reported.messageId, me.id) }, select: { createdAt: true, proof: true } });

  // Refused before it counts, and before it is counted a second time.
  const before = await known(prisma, (await checkAll(prisma, chat, claims)).at(-1)!);
  if (before) return answer(false, before);
  await countReport(me);
  const stored = await inLine(`private:${me.orgId}:${chatId}`, () =>
    privateTx(async (tx) => {
      await lockActor(tx, { id: me.id, sessionId: me.sessionId });
      // Whoever erases one of the two holds the chat, and takes the reports about them after it (subject-record.ts). So it is either before that, or refused here.
      const locked = await lockPrivateChat(tx, me, chatId);
      if (otherOf(locked, me.id) !== other) throw privateNotFound();
      const copies = await checkAll(tx, locked, claims);
      const repeated = await known(tx, copies.at(-1)!);
      if (repeated) return { created: false, row: repeated };
      return { created: true, row: await storePrivateReport(tx, me, { chatId, authorId: other, reason, note: note ?? "", copies }) };
    }, true)
  );
  if (stored.created) reportWasStored(me.orgId);
  return answer(stored.created, stored.row);
}
