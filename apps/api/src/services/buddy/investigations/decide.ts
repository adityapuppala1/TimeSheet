/**
 * Approving, refusing, stopping, and the closing note. Each is one short transaction that holds the request's row, and in it every rule is asked again.
 *
 * TWO APPROVALS AT THE SAME MOMENT go one after the other: the second finds the first. The key of the table (one decision for a person and request) refuses the same
 * person twice, whatever the code does. With the approval that completes them, everybody who approved is asked again: whoever is no approver any more, whose sign-in
 * somebody else changed, or who is in one of the chats by now does not count, and the request goes on waiting. Nor do two approvals count as two when the same person
 * could have given both (../../separate-people.ts).
 *
 * NOTHING MORE CAN BE CHANGED. There is no route for the chats, the dates or the days, and an approval names the hash of what the approver was shown.
 *
 * ENDING ALWAYS WORKS, whatever is wrong with the rows, the log or the keys: whoever could damage a log could otherwise keep access from being stopped.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_INVESTIGATION_LIMITS, buddyInvestigationClosingSchema, buddyInvestigationDecisionSchema } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { isHrLockContention } from "../../../utils/lock-contention.js";
import { investigationWriter, type BuddyUser } from "../gate.js";
import { readBuddyStored } from "../settings.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { addEntry, assertRoom, DAMAGED, dbNow, readLog } from "./log.js";
import { separatePeople, type Choice, type People } from "../../separate-people.js";
import { approvalOf, approverOf, askerOf, assertByPassword, assertNotTied, assertNotWaiting, couldDecide, counted, findRequest, isAsker, joinedOf, lockRequest, readStandings, standingOf, tiedTo, viewerFrom, viewerOf, whyYouCant, type Viewer } from "./people.js";
import { arePeopleWhole } from "./involved.js";
import { CLOSING, DAY_MS, investigationCipher, isDecisionWhole, isScopeWhole, noteItem, sealDecision, type InvestigationCipher, type InvestigationRow } from "./scope.js";
import { damagedNotices, idsOf, mailNotices, writeNotices } from "./tell.js";

const conflict = (message: string, code: string) => new AppError(409, message, { code: `BUDDY_INVESTIGATION_${code}` });
const alreadyDecided = () => conflict("You have already decided about this request.", "DECIDED");
const isClosed = () => conflict("This request is closed.", "CLOSED");
const looksDifferent = () => conflict("This request looks different now. Open it again.", "CHANGED");
export const switchedOff = () => new AppError(403, "Investigations are switched off for this workspace.", { code: "BUDDY_INVESTIGATIONS_OFF" });

/** The switch, read inside the transaction: whoever turned it off a moment ago meant this as well. */
export async function assertSwitchedOn(db: BuddyDb): Promise<void> {
  const { settings } = await readBuddyStored(db);
  if (!settings.enabled || !settings.investigationsEnabled) throw switchedOff();
}

const isDone = (row: InvestigationRow, now: Date): boolean => row.state !== "WAITING" || row.lapsesAt <= now;

/** The approvals before this one that still count. Whether they are separate from it and from each other is asked with all of them together. */
async function stillStanding(tx: BuddyDb, row: InvestigationRow, words: InvestigationCipher, people: People): Promise<Choice[]> {
  const all = await readStandings(tx);
  const standingYet: Choice[] = [];
  for (const a of row.approvals) {
    const standing = all.get(a.approverId);
    // Since then: whoever was taken off the list and chosen again is a new choice.
    if (a.decision === "APPROVED" && standing?.waitsUntil === null && couldDecide(people, standing, row) && standing.approver!.since <= a.at && isDecisionWhole(row, words, a) && (await joinedOf(tx, [row.id], a.approverId)).size === 0) standingYet.push(approvalOf(a));
  }
  return standingYet;
}

interface Outcome {
  damaged: boolean;
  told: Awaited<ReturnType<typeof writeNotices>>;
}
/** Of a person who can't decide, now or ever: no word about why, which could say something about a chat. */
const notAllowed = (message: string) => new AppError(403, message, { code: "BUDDY_INVESTIGATION_NOT_ALLOWED" });

export async function decideInvestigation(user: BuddyUser, id: string, body: unknown): Promise<void> {
  const caller = await investigationWriter(user);
  const viewer = await viewerFrom(await standingOf(prisma, caller.id));
  const seen = await findRequest(prisma, viewer.standing, id);
  const input = buddyInvestigationDecisionSchema.parse(body);
  const words = investigationCipher(viewer, seen);
  const chatIds = [...new Set(seen.chats.flatMap((c) => c.chatId ?? []))].sort((a, b) => a - b);

  const { damaged, told } = await buddyTx(async (tx): Promise<Outcome> => {
    // Whoever writes, edits or joins in these chats waits: the hold and "involved" begin with this approval.
    if (chatIds.length > 0) await tx.$queryRaw`SELECT id FROM \`BuddyChat\` WHERE id IN (${Prisma.join(chatIds)}) ORDER BY id FOR UPDATE`;
    const { row } = await lockRequest(tx, caller.id, id);
    // A change of the list waits, or was before this.
    await tx.$queryRaw`SELECT userId FROM \`BuddyInvestigationApprover\` ORDER BY userId FOR UPDATE`;
    await assertSwitchedOn(tx);
    const at = await dbNow(tx);
    if (row.askedById === caller.id) throw new AppError(403, "You can't decide about your own request.", { code: "BUDDY_INVESTIGATION_OWN" });
    // Asked again, now that the list is locked.
    const me = await standingOf(tx, caller.id);
    if (!counted(me, row.createdAt)) throw notAllowed("Only an approver who was chosen at least three days before the request can decide.");
    const people = await separatePeople(tx, [caller.id, row.askedById, ...row.approvals.map((a) => a.approverId)]);
    const tie = tiedTo(people, me, row);
    if (tie === "ONESELF") throw notAllowed(whyYouCant(tie));
    if ((await joinedOf(tx, [id], caller.id)).size > 0) throw notAllowed("You can't decide about this request.");
    assertNotWaiting(me);
    await assertByPassword(tx, caller.id, user.sessionId);
    assertNotTied(tie);
    if (row.approvals.some((a) => a.approverId === caller.id)) throw alreadyDecided();
    if (isDone(row, at)) throw isClosed();
    if (input.scopeHash !== row.scopeHash) throw looksDifferent();
    if (!isScopeWhole(row, words) || !(await arePeopleWhole(tx, row, words)) || (await readLog(tx, row, words)).damaged) {
      await assertRoom(tx, id, at);
      await addEntry(tx, row, words, { what: "SCOPE_WRONG", byId: caller.id, at });
      return { damaged: true, told: await damagedNotices(tx, row) };
    }
    const { since, chosenById, chosenBehind, confirmedById, confirmedBehind } = me.approver!;
    const complete = input.decision === "APPROVED" && people.enough(askerOf(row), await stillStanding(tx, row, words, people), BUDDY_INVESTIGATION_LIMITS.approvals - 1, [approverOf(me)]);
    await tx.buddyInvestigationApproval.create({
      data: { investigationId: id, approverId: caller.id, decision: input.decision, sealEnc: sealDecision(words, row.scopeHash, { approverId: caller.id, decision: input.decision, at }), noteEnc: input.note ? words.seal(input.note, noteItem(caller.id)) : null, approverSince: since, chosenById, chosenBehind, confirmedById, confirmedBehind, behind: people.behind(caller.id), at },
      select: { approverId: true }
    });
    await addEntry(tx, row, words, { what: input.decision, byId: caller.id, at });
    const everybodyElse = () => idsOf(tx, row, (s) => s.id !== caller.id);
    if (input.decision === "REFUSED") {
      await tx.buddyInvestigation.update({ where: { id }, data: { state: "REFUSED", endedAt: at, endedById: caller.id }, select: { id: true } });
      return { damaged: false, told: await writeNotices(tx, [["YOU_REFUSED", [caller.id]], ["REFUSED", await everybodyElse()]]) };
    }
    if (!complete) return { damaged: false, told: await writeNotices(tx, [["YOU_APPROVED", [caller.id]]]) };
    await tx.buddyInvestigation.update({ where: { id }, data: { state: "APPROVED", approvedAt: at, accessEndsAt: new Date(at.getTime() + row.days * DAY_MS) }, select: { id: true } });
    return { damaged: false, told: await writeNotices(tx, [["YOU_APPROVED", [caller.id]], ["APPROVED", await everybodyElse()]]) };
  }, true).catch((error: unknown) => {
    throw errorCodeOf(error) === "P2002" ? alreadyDecided() : error;
  });
  mailNotices(told);
  if (damaged) throw looksDifferent();
}

/** By the asker, an approver or a super admin, also when investigations are switched off or not in the plan: ending something early is always possible. */
export async function stopInvestigation(userId: string, id: string): Promise<void> {
  // The keys may be away, or this request's key changed.
  const viewer = await viewerOf(userId).catch(() => null);
  const wordsOf = (row: InvestigationRow): InvestigationCipher | null => {
    try {
      return viewer && investigationCipher(viewer, row);
    } catch {
      return null;
    }
  };
  const told = await buddyTx(async (tx) => {
    const { row } = await lockRequest(tx, userId, id);
    const at = await dbNow(tx);
    if (!isRunning(row, at) && isDone(row, at)) throw isClosed();
    await tx.buddyInvestigation.update({ where: { id }, data: { state: "STOPPED", endedAt: at, endedById: userId }, select: { id: true } });
    try {
      await addEntry(tx, row, wordsOf(row), { what: "STOPPED", byId: userId, at });
    } catch (error) {
      if (isHrLockContention(error)) throw error;
      // A number that somebody made too large, for example. The rest of the transaction stands: the database takes back only the statement that failed.
      console.error(`[buddy-investigations] a stop could not be written in the log: ${errorCodeOf(error)}`);
      await tx.buddyInvestigation.update({ where: { id }, data: { entriesMark: DAMAGED }, select: { id: true } });
    }
    try {
      return await writeNotices(tx, [["STOPPED", await idsOf(tx, row, (s) => s.id !== userId)]]);
    } catch (error) {
      if (isHrLockContention(error)) throw error;
      console.error(`[buddy-investigations] nobody could be told of a stop: ${errorCodeOf(error)}`);
      return [];
    }
  }, true);
  mailNotices(told);
}
export const isRunning = (row: Pick<InvestigationRow, "state" | "accessEndsAt">, now: Date): boolean => row.state === "APPROVED" && row.accessEndsAt !== null && row.accessEndsAt > now;

/** Once, by the asker, any time after the second approval. It does not end access. */
export async function closeInvestigation(user: BuddyUser, id: string, body: unknown): Promise<void> {
  const caller = await investigationWriter(user);
  const viewer: Viewer = await viewerFrom(await standingOf(prisma, caller.id));
  await findRequest(prisma, viewer.standing, id);
  const { text } = buddyInvestigationClosingSchema.parse(body);
  await buddyTx(async (tx) => {
    const { row, standing } = await lockRequest(tx, caller.id, id);
    if (!isAsker(standing, row)) throw new AppError(403, "Only the person who asked can write the closing note.", { code: "BUDDY_INVESTIGATION_NOT_ASKER" });
    if (row.approvedAt === null) throw conflict("A closing note can be written once the request was approved.", "WAITING");
    if (row.closingEnc !== null) throw conflict("The closing note is written already. It can't be changed.", "HAS_CLOSING");
    const words = investigationCipher(viewer, row);
    await tx.buddyInvestigation.update({ where: { id }, data: { closingEnc: words.seal(text, CLOSING) }, select: { id: true } });
    await addEntry(tx, row, words, { what: "CLOSED", byId: caller.id, at: await dbNow(tx) });
  }, true);
}
