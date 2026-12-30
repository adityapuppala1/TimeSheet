/**
 * Checking files, in the background: what it really is, the virus scan, then what the scanner can't see (inside.ts). Pictures are drawn anew (picture.ts).
 *
 * WHO CHECKS a file is written in its row, for LEASE_SECONDS at a time by the database's clock, and renewed while the work goes on. A server that stops loses it, and
 * the next one begins again from the start. A result counts only while the row still names this check. A file that ended five checks without a result is refused:
 * it may be the reason.
 *
 * THE SCANNER IS AWAY, or its last test was not good (scanner.ts): the file waits, however long it takes, and that is no failed check. "Nobody knows" never becomes "clean".
 * That it is trusted is asked before a file is taken, and again in the transaction that calls it clean.
 *
 * A FEW AT A TIME: two files on one server, one of each workspace in turn, and in a workspace one of each person in turn. Pictures one at a time: each is opened in memory.
 * One that ended the server twice while it was drawn is refused and not tried again.
 *
 * WHAT IS DRAWN is counted as space without asking the limit again: it can be larger than the original. The next upload is stopped then. When the message is deleted at the
 * very end of a check, the bytes of the new picture can stay until the next night (clean.ts, dropOrphans); nobody has a key to them.
 */
import { randomUUID } from "node:crypto";
import type { BuddyFileProblem } from "@timesheet/shared";
import { buddyFileEnding } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { recordWorkspaceStorage } from "../../storage-quota.service.js";
import { CHAT_SELECT, serverMayRead } from "../access.js";
import { tell } from "../events.js";
import { chatCipher } from "../keys.js";
import { inWorkspace, lookUpWorkspace } from "../live/workspace.js";
import { readBuddyStored } from "../settings.js";
import { inTurns } from "../shared-read.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { getWorkspaceKey } from "../workspace-key.js";
import { blobSource, gather, writeBlob, type ByteSource } from "./blob.js";
import { assertAsNamed } from "./content.js";
import { countFiles } from "./counts.js";
import { assertNothingHidden } from "./inside.js";
import { drawAnew, drawSquare, isDrawable, type Drawable, type DrawnPicture } from "./picture.js";
import { putUp } from "./group-picture.js";
import { FileRefused } from "./refusal.js";
import { FILE_SELECT, markReleased, nameOf, releaseFiles, storedBlob, sweepSoon, type FileRow } from "./rows.js";
import { assertClean, lockFileState, noteInfected, noteScanner, ScannerTrouble, scannerVersion, stillTrusted, trustNow } from "./scanner.js";
import { trySend } from "./send.js";
import { removeStored } from "./store.js";

const LEASE_SECONDS = 90;
const RENEW_MS = 25_000;
/** One check may take so long; then somebody else tries. */
const LONGEST_MS = 30 * 60_000;
const TRIES_MOST = 5;
const AGAIN_SECONDS = 30;
/** Drawing it began so often and nobody lived to say how it ended. */
const DRAWS_MOST = 2;

interface Claimed {
  row: FileRow;
  leaseId: string;
  tries: number;
}

/** For each workspace the people whose files wait, each with the number of the last turn they had here. */
const hadTurn = new Map<string, Map<string, number>>();
let turnsGiven = 0;
/** Whoever had no turn for longest, and before them whoever had none; among those who are equal the file that waits longest. */
async function nextPerson(orgId: string): Promise<string | null> {
  const waiting = await prisma.$queryRaw<{ ownerId: string }[]>`
    SELECT ownerId FROM \`BuddyFile\` WHERE state = 'WAITING' AND (leaseUntil IS NULL OR leaseUntil < UTC_TIMESTAMP(3)) AND (nextTryAt IS NULL OR nextTryAt <= UTC_TIMESTAMP(3)) GROUP BY ownerId ORDER BY MIN(createdAt)`;
  const before = hadTurn.get(orgId);
  const turns = new Map(waiting.map(({ ownerId }) => [ownerId, before?.get(ownerId) ?? 0]));
  const [next] = [...turns].sort(([, a], [, b]) => a - b);
  if (!next) {
    hadTurn.delete(orgId);
    return null;
  }
  turnsGiven += 1;
  hadTurn.set(orgId, turns.set(next[0], turnsGiven));
  return next[0];
}

/** The next file that nobody is at. */
async function claim(orgId: string): Promise<Claimed | null> {
  for (let turn = 0; turn < 5; turn += 1) {
    const ownerId = await nextPerson(orgId);
    if (ownerId === null) return null;
    const [next] = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM \`BuddyFile\` WHERE state = 'WAITING' AND ownerId = ${ownerId} AND (leaseUntil IS NULL OR leaseUntil < UTC_TIMESTAMP(3)) AND (nextTryAt IS NULL OR nextTryAt <= UTC_TIMESTAMP(3)) ORDER BY createdAt LIMIT 1`;
    if (!next) continue;
    const leaseId = randomUUID();
    const taken = await prisma.$executeRaw`
      UPDATE \`BuddyFile\` SET leaseId = ${leaseId}, leaseUntil = UTC_TIMESTAMP(3) + INTERVAL ${LEASE_SECONDS} SECOND, tries = tries + 1 WHERE id = ${next.id} AND state = 'WAITING' AND (leaseUntil IS NULL OR leaseUntil < UTC_TIMESTAMP(3))`;
    if (taken !== 1) continue;
    const row = await prisma.buddyFile.findUnique({ where: { id: next.id }, select: { ...FILE_SELECT, tries: true } });
    if (row) return { row, leaseId, tries: row.tries };
  }
  return null;
}
/** Keeps the lease while `work` goes on. */
async function keeping<T>({ row, leaseId }: Claimed, work: () => Promise<T>): Promise<T> {
  const until = Date.now() + LONGEST_MS;
  const renew = () => prisma.$executeRaw`UPDATE \`BuddyFile\` SET leaseUntil = UTC_TIMESTAMP(3) + INTERVAL ${LEASE_SECONDS} SECOND WHERE id = ${row.id} AND leaseId = ${leaseId}`;
  const timer = setInterval(() => {
    if (Date.now() < until) runInBackground(renew(), "buddy-files");
  }, RENEW_MS);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}
/** Without a result. `counts`: this file may be the reason. */
const letGo = ({ row, leaseId }: Claimed, counts: boolean, seconds: number) =>
  prisma.$executeRaw`UPDATE \`BuddyFile\` SET leaseId = NULL, leaseUntil = NULL, nextTryAt = UTC_TIMESTAMP(3) + INTERVAL ${seconds} SECOND, tries = GREATEST(0, tries - ${counts ? 0 : 1}) WHERE id = ${row.id} AND leaseId = ${leaseId}`;

/* ---------- One file ---------- */

type Drawn = Awaited<ReturnType<typeof writeBlob>>;
interface Clean {
  scannedBy: string;
  picture?: { full: Drawn; preview: Drawn; type: string; width: number; height: number };
}

/** One picture at a time on this server, whichever workspace it is of. */
const drawing = inTurns(1, 1);
/** Written down before it begins: a picture that takes the server with it must not do so again and again. Exported for its test. */
export const draw = (orgId: string, { row, leaseId }: Claimed, source: ByteSource, family: Drawable): Promise<DrawnPicture> =>
  drawing(orgId, async () => {
    await prisma.$executeRaw`UPDATE \`BuddyFile\` SET draws = draws + 1 WHERE id = ${row.id} AND leaseId = ${leaseId}`;
    const begun = await prisma.buddyFile.findUnique({ where: { id: row.id }, select: { draws: true } });
    if ((begun?.draws ?? 0) > DRAWS_MOST) throw new FileRefused("PICTURE");
    try {
      return await (row.purpose === "GROUP_PICTURE" ? drawSquare : drawAnew)(await gather(source.all()), family);
    } finally {
      await prisma.$executeRaw`UPDATE \`BuddyFile\` SET draws = 0 WHERE id = ${row.id} AND leaseId = ${leaseId}`;
    }
  });

async function look(orgId: string, claimed: Claimed): Promise<Clean | null> {
  const { row } = claimed;
  const chat = await prisma.buddyChat.findUnique({ where: { id: row.chatId }, select: CHAT_SELECT });
  if (!chat || chat.wrappedKey === null || row.wrappedKey === null || row.blobId === null) return null;
  // Not looked into, so nobody knows whether it is clean: it is refused, and its sender is told.
  if (!serverMayRead(chat)) throw new FileRefused("NOT_CHECKED");
  const cipher = chatCipher({ orgId, workspaceKey: await getWorkspaceKey(orgId) }, chat);
  const key = cipher.openFile(row.wrappedKey, row.id);
  const { ref, stored } = await storedBlob(orgId, row.blobId);
  const source = blobSource(ref, stored, key);
  const name = nameOf(cipher, row) ?? "";
  const { settings } = await readBuddyStored();
  const scannedBy = await scannerVersion();
  const family = await assertAsNamed(source, name);
  if (row.purpose === "GROUP_PICTURE" && !isDrawable(family)) throw new FileRefused("PICTURE");
  await assertClean(source.all());
  await assertNothingHidden(source, family, buddyFileEnding(name), { allowMacros: settings.allowMacros, scanAgain: assertClean });
  if (!isDrawable(family)) return { scannedBy };
  const drawn = await draw(orgId, claimed, source, family);
  const full = await writeBlob(orgId, drawn.full, key);
  return { scannedBy, picture: { full, preview: await writeBlob(orgId, drawn.preview, key), type: drawn.type, width: drawn.width, height: drawn.height } };
}

/** The row, if it is still this check's. */
async function lockMine(tx: BuddyDb, { row, leaseId }: Claimed): Promise<FileRow | null> {
  await tx.$queryRaw`SELECT id FROM \`BuddyFile\` WHERE id = ${row.id} FOR UPDATE`;
  return tx.buddyFile.findFirst({ where: { id: row.id, state: "WAITING", leaseId }, select: FILE_SELECT });
}
const DONE = { leaseId: null, leaseUntil: null, nextTryAt: null } as const;

/** `began`: trustNow() before the check. "DOUBT": the scanner is not trusted any more, so nobody knows whether it is clean. */
async function store(orgId: string, claimed: Claimed, clean: Clean, began: number): Promise<{ pendingId: string | null } | "DOUBT"> {
  const { picture, scannedBy } = clean;
  const scanned = { scannedAt: new Date(), scannedBy };
  const made = picture ? [picture.full, picture.preview] : [];
  const mine = await buddyTx(async (tx) => {
    if (!(await stillTrusted(tx, began))) return "DOUBT" as const;
    const row = await lockMine(tx, claimed);
    if (!row) return null;
    for (const { row: blob, stored } of made) await tx.buddyBlob.create({ data: { ...blob, ...scanned, stored: { create: stored.map(({ part, nonce }) => ({ part, nonce })) } }, select: { id: true } });
    const drawn = picture && { blobId: picture.full.row.id, thumbId: picture.preview.row.id, bytes: picture.full.row.bytes, contentType: picture.type, width: picture.width, height: picture.height };
    await tx.buddyFile.update({ where: { id: row.id }, data: { state: "CLEAN", ...DONE, ...drawn }, select: { id: true } });
    if (picture) await markReleased(tx, [row.blobId]);
    else await tx.buddyBlob.updateMany({ where: { id: row.blobId! }, data: scanned });
    await tell(tx, [{ chatId: row.chatId, kind: "files", userId: row.ownerId }]);
    return row;
  });
  if (mine === null || mine === "DOUBT") {
    // Taken back meanwhile, or somebody else is at it, or the answer is worth nothing.
    for (const { stored } of made) for (const part of stored) await removeStored(orgId, part).catch(() => undefined);
    return mine ?? { pendingId: null };
  }
  if (made.length > 0) {
    await recordWorkspaceStorage(made.reduce((sum, m) => sum + m.row.heldBytes, 0));
    sweepSoon(orgId);
  }
  return { pendingId: mine.pendingId };
}

/** First the key, in one transaction with the answer; then the bytes. */
async function refuse(orgId: string, claimed: Claimed, problem: BuddyFileProblem): Promise<string | null> {
  const mine = await buddyTx(async (tx) => {
    if (problem === "INFECTED") await lockFileState(tx);
    const row = await lockMine(tx, claimed);
    if (!row) return null;
    await tx.buddyFile.update({ where: { id: row.id }, data: { state: "REFUSED", problem, wrappedKey: null, blobId: null, ...DONE }, select: { id: true } });
    await markReleased(tx, [row.blobId]);
    if (problem === "INFECTED") await noteInfected(tx);
    await tell(tx, [{ chatId: row.chatId, kind: "files", userId: row.ownerId }]);
    return row;
  });
  if (!mine) return null;
  sweepSoon(orgId);
  await countFiles("filesRefused", 1);
  return mine.pendingId;
}

/** The checked file goes where it was meant for. */
async function useNow(claimed: Claimed, pendingId: string | null): Promise<void> {
  // Both are done by the next tick when they fail now (run.ts).
  if (claimed.row.purpose === "GROUP_PICTURE") await putUp(claimed.row.id).catch((error: unknown) => console.error(`[buddy-files] a group's picture could not be put up yet: ${errorCodeOf(error)}`));
  if (pendingId !== null) await trySend(pendingId).catch((error: unknown) => console.error(`[buddy-files] a waiting message could not be sent yet: ${errorCodeOf(error)}`));
}

/** True: there may be another one. */
export async function checkNext(orgId: string): Promise<boolean> {
  const began = await trustNow();
  if (began === null) return false;
  const claimed = await claim(orgId);
  if (!claimed) return false;
  let pendingId: string | null = null;
  try {
    if (claimed.tries > TRIES_MOST) pendingId = await refuse(orgId, claimed, "NOT_CHECKED");
    else {
      const clean = await keeping(claimed, () => look(orgId, claimed));
      // The chat is gone, and with it whoever could read this.
      if (clean === null) await buddyTx((tx) => releaseFiles(tx, { id: claimed.row.id }), true);
      else {
        const stored = await store(orgId, claimed, clean, began);
        if (stored === "DOUBT") {
          await letGo(claimed, false, 0);
          return false;
        }
        pendingId = stored.pendingId;
      }
    }
  } catch (error) {
    if (error instanceof FileRefused) pendingId = await refuse(orgId, claimed, error.problem);
    else return notNow(claimed, error);
  }
  await useNow(claimed, pendingId);
  return true;
}
async function notNow(claimed: Claimed, error: unknown): Promise<boolean> {
  if (error instanceof ScannerTrouble) {
    await letGo(claimed, error.reached, AGAIN_SECONDS * (error.reached ? claimed.tries : 1));
    if (!error.reached) await noteScanner({ state: "AWAY", message: "The virus scanner can't be reached. Check that it runs, and CLAMAV_HOST and CLAMAV_PORT on the server.", version: null });
    // Without a scanner the next one ends the same way.
    return error.reached;
  }
  console.error(`[buddy-files] a check ended without a result: ${errorCodeOf(error)}`);
  const storeIsAway = error instanceof AppError && error.code === "BUDDY_FILES_UNAVAILABLE";
  await letGo(claimed, !storeIsAway, AGAIN_SECONDS * claimed.tries);
  return !storeIsAway;
}

/* ---------- All of them ---------- */

const turns = inTurns(1, 2);
const running = new Map<string, { again: boolean; work: Promise<void> }>();

async function run(orgId: string, state: { again: boolean }): Promise<void> {
  const workspace = await lookUpWorkspace(orgId);
  if (!workspace) return;
  do {
    state.again = false;
    while (await turns(orgId, () => inWorkspace(workspace, () => checkNext(orgId))));
  } while (state.again);
}
/** Something waits in this workspace. Ends when nothing does. */
export function checkAll(orgId: string): Promise<void> {
  const known = running.get(orgId);
  if (known) {
    known.again = true;
    return known.work;
  }
  const state = { again: false, work: Promise.resolve() };
  running.set(orgId, state);
  state.work = run(orgId, state).finally(() => running.delete(orgId));
  return state.work;
}
export const checkSoon = (orgId: string): void => runInBackground(checkAll(orgId).catch((error: unknown) => console.error(`[buddy-files] checking failed: ${errorCodeOf(error)}`)), "buddy-files");
/** Ends when nothing is being checked. For tests. */
export const checksFinished = (): Promise<unknown> => Promise.allSettled([...running.values()].map((r) => r.work));
