/**
 * The virus scanner, for files that are too large to be held in memory: the bytes are opened, sent and forgotten piece by piece, as fast as the
 * scanner takes them. The protocol and the words of its answers are those of virus-scan.service.ts, which other uploads go on using.
 *
 * THREE ENDS of a scan, never mixed up: it is clean, it is not (FileRefused), or nobody knows (ScannerTrouble). "Nobody knows" is never clean.
 *
 * WHETHER IT IS TRUSTED stands in BuddyFileState. Only while that says OK a file is checked and becomes clean, and only a test with all samples makes it OK.
 *   FAILED   it answers, and does not find what it must. No new file is taken. What it passed since its last good test is in doubt: closed until it is checked again.
 *   AWAY     it can't be reached. Files are taken and wait. When it is back it is tested first: it can be another one, or the same with other settings.
 *   UNKNOWN  never tested. As AWAY.
 * `failures` counts the failed tests, so that a check that began before one and ends after it counts for nothing, also when the scanner is good again by then.
 * CLOSING what is in doubt can take long, so it is not part of noting that the test failed: `closeFrom` is written with it and says from when on files are still to be closed. It is
 * emptied after the last one, by whoever gets there (closeDoubted runs every minute), and until then the scanner can't become OK again.
 * All servers of an installation must reach the same scanner: the state is one for all of them.
 */
import net from "node:net";
import { BUDDY_FILE_LIMITS, type BuddyScannerState } from "@timesheet/shared";
import { env } from "../../../config/env.js";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { deepZip, eicar, tinyZip } from "../../virus-scan-samples.js";
import { readReply, stripNuls, talkToClamd, unreadableSignature } from "../../virus-scan.service.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { inPieces } from "./blob.js";
import { FileRefused } from "./refusal.js";

const MB = 1024 * 1024;
const FRAME = 64 * 1024;
/** Without a sign of life while it takes bytes, and while it thinks: a little longer than MaxScanTime in docker-compose.yml. */
const SENDING_MS = 60_000;
const THINKING_MS = 260_000;
/** For one file altogether. */
const LONGEST_MS = 15 * 60_000;
const COMMAND_MS = 5_000;

const address = () => ({ host: env.CLAMAV_HOST || "127.0.0.1", port: env.CLAMAV_PORT });

/** `reached`: there was a connection, so this file may be the reason. */
export class ScannerTrouble extends Error {
  constructor(readonly reached: boolean) {
    super("the scanner gave no answer");
    this.name = "ScannerTrouble";
  }
}

/** Sends everything and gives the scanner's answer. An error while the bytes are read goes on as it is. */
async function ask(source: AsyncIterable<Buffer>): Promise<string> {
  const socket = net.createConnection(address());
  let [reached, answer] = [false, ""];
  const until = Date.now() + LONGEST_MS;
  const ended = new Promise<void>((resolve) => {
    socket.on("connect", () => (reached = true));
    socket.on("data", (chunk) => (answer += chunk.toString("utf8")));
    socket.on("timeout", () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("end", () => socket.destroy());
    socket.on("close", () => resolve());
  });
  socket.setTimeout(SENDING_MS);
  /** False: the connection is over, which can be an answer as well: it stops reading once it found something. */
  const write = async (bytes: Buffer): Promise<boolean> => {
    if (socket.destroyed || Date.now() > until) return false;
    if (!socket.write(bytes)) await Promise.race([new Promise<void>((resolve) => socket.once("drain", resolve)), ended]);
    return !socket.destroyed;
  };
  try {
    let open = await write(Buffer.from(`zINSTREAM${String.fromCharCode(0)}`, "latin1"));
    for await (const piece of inPieces(source, FRAME)) {
      if (!open) break;
      const length = Buffer.alloc(4);
      length.writeUInt32BE(piece.length, 0);
      // A copy: the socket may still hold it when the next block is opened.
      open = await write(Buffer.concat([length, piece]));
    }
    if (open) {
      socket.setTimeout(THINKING_MS);
      await write(Buffer.alloc(4));
      await ended;
    }
  } finally {
    socket.destroy();
  }
  const said = stripNuls(answer);
  if (said === "") throw new ScannerTrouble(reached);
  return said;
}

/** "ok", or what was found. */
async function lookThrough(source: AsyncIterable<Buffer>): Promise<string> {
  const reply = readReply(await ask(source));
  if (reply.kind === "error") throw new ScannerTrouble(true);
  return reply.kind === "ok" ? "ok" : reply.signature;
}

/** Nothing found, or it throws. */
export async function assertClean(source: AsyncIterable<Buffer>): Promise<void> {
  const found = await lookThrough(source);
  if (found === "ok") return;
  const unreadable = unreadableSignature(found);
  if (unreadable === null) throw new FileRefused("INFECTED");
  throw new FileRefused(unreadable === "locked" ? "LOCKED" : "TOO_MUCH");
}

/** Its version and definitions, as "ClamAV 1.5.5/28210/Sun Dec 13 06:26:32 2026". Asked again after a minute. */
let known: { at: number; version: string } | null = null;
export async function scannerVersion(): Promise<string> {
  if (known && Date.now() - known.at < 60_000) return known.version;
  const { host, port } = address();
  const said = await talkToClamd(host, port, "VERSION", COMMAND_MS).catch(() => "");
  if (said === "") throw new ScannerTrouble(false);
  known = { at: Date.now(), version: said.slice(0, 100) };
  return known.version;
}
export const forgetScannerVersion = (): void => {
  known = null;
  last = null;
};
/** When the definitions were made. */
export function definitionsOf(version: string | null): Date | null {
  const made = Date.parse(`${version?.split("/")[2] ?? ""} UTC`);
  return Number.isNaN(made) ? null : new Date(made);
}

/* ---------- The test with samples ---------- */

async function* one(bytes: Buffer): AsyncGenerator<Buffer> {
  yield bytes;
}
async function* zeros(bytes: number): AsyncGenerator<Buffer> {
  const piece = Buffer.alloc(FRAME);
  for (let left = bytes; left > 0; left -= FRAME) yield left >= FRAME ? piece : piece.subarray(0, left);
}

export interface ScannerFound {
  state: Exclude<BuddyScannerState, "UNKNOWN">;
  message: string | null;
  version: string | null;
  /** Of a FAILED one: it said "clean" to what is not, so what it said before is worth nothing either. A scanner that refuses or says nothing passed no file. */
  blind?: true;
  /** Of a FAILED one: only a file as large as allowed was too much for it. */
  tooLarge?: true;
}
const failed = (message: string, version: string): ScannerFound => ({ state: "FAILED", message, version });
const blind = (message: string, version: string): ScannerFound => ({ ...failed(message, version), blind: true });
const AWAY: ScannerFound = { state: "AWAY", message: "The virus scanner can't be reached. Check that it runs, and CLAMAV_HOST and CLAMAV_PORT on the server.", version: null };
const SET = "in clamd.conf";

/** Everything that must hold before people may send files. Harmless samples, made in memory. */
export async function trySamples(largestMb: number): Promise<ScannerFound> {
  let version: string | null = null;
  try {
    forgetScannerVersion();
    version = await scannerVersion();
    const eicarFound = (said: string) => said.toLowerCase().includes("eicar");
    if (!eicarFound(await lookThrough(one(eicar())))) return blind("The virus scanner did not recognise the harmless test file. Its virus definitions may be missing.", version);
    if (!eicarFound(await lookThrough(one(tinyZip("sample.txt", eicar()))))) return blind(`The virus scanner does not look inside ZIP files. Set ScanArchive yes ${SET}.`, version);
    if (!(await lookThrough(one(tinyZip("sample.txt", Buffer.from("harmless"), { locked: true })))).startsWith("Heuristics.Encrypted")) return blind(`The virus scanner does not report files with a password. Set AlertEncrypted yes ${SET}.`, version);
    if (!(await lookThrough(one(deepZip()))).startsWith("Heuristics.Limits.Exceeded")) return blind(`The virus scanner does not report archives it can't check in full. Set AlertExceedsMax yes ${SET}.`, version);
    const large = await lookThrough(zeros(largestMb * MB)).catch(() => "error");
    if (large !== "ok") return { ...failed(`The virus scanner does not check files of ${largestMb} MB. Raise StreamMaxLength and MaxFileSize ${SET} above that, or allow only smaller files.`, version), tooLarge: true };
    return { state: "OK", message: null, version };
  } catch (error) {
    if (!(error instanceof ScannerTrouble)) throw error;
    if (version !== null) return failed("The virus scanner answers, but it did not check the harmless samples. Look at its log.", version);
    return { ...AWAY, version };
  }
}

/* ---------- What is remembered ---------- */

const ID = "global";
export const readFileState = (db: BuddyDb = prisma) => db.buddyFileState.findUnique({ where: { id: ID } });
export type FileState = NonNullable<Awaited<ReturnType<typeof readFileState>>>;

/** The row, made when it is missing. */
export async function ensureFileState(): Promise<FileState> {
  const row = await readFileState();
  if (row) return row;
  await prisma.buddyFileState.createMany({ data: [{ id: ID }], skipDuplicates: true });
  return prisma.buddyFileState.findUniqueOrThrow({ where: { id: ID } });
}
/** Nobody can change it until this transaction is over. Before any file or blob is locked. */
export const lockFileState = (tx: BuddyDb): Promise<unknown> => tx.$queryRaw`SELECT id FROM \`BuddyFileState\` WHERE id = 'global' FOR UPDATE`;
/** After lockFileState. */
export async function noteInfected(tx: BuddyDb): Promise<void> {
  await tx.buddyFileState.updateMany({ where: { id: ID }, data: { infectedAt: new Date() } });
}

/** What a check began with: how many tests the scanner had failed by then. null: it is not trusted now, so nothing is checked. */
export async function trustNow(): Promise<number | null> {
  const state = await readFileState();
  return state?.scanner === "OK" ? state.failures : null;
}
/** Is it still the same? Asked in the transaction that stores the result, first of all, and it stays so until its end. */
export async function stillTrusted(tx: BuddyDb, began: number): Promise<boolean> {
  // The old words for a shared lock: MariaDB does not know the new ones.
  const [state] = await tx.$queryRaw<{ scanner: string; failures: number | bigint }[]>`SELECT scanner, failures FROM \`BuddyFileState\` WHERE id = 'global' LOCK IN SHARE MODE`;
  return state?.scanner === "OK" && Number(state.failures) === began;
}

/** Clocks of servers differ a little. */
const CLOCKS_MS = 10 * 60_000;
/** From when on nothing it passed is worth anything: since its last good test, or everything. */
const doubtedFrom = (goodAt: Date | null): Date => new Date(goodAt === null ? 0 : goodAt.getTime() - CLOCKS_MS);
const CLOSE_AT_ONCE = 500;
/** Closes what a failed test left in doubt, the newest first. Nothing is passed meanwhile: the scanner is not OK. */
export async function closeDoubted(): Promise<void> {
  const from = (await readFileState())?.closeFrom;
  if (!from) return;
  for (;;) {
    const blobs = await prisma.buddyBlob.findMany({ where: { scannedAt: { gte: from }, doubtAt: null, infectedAt: null, goneAt: null }, orderBy: { scannedAt: "desc" }, take: CLOSE_AT_ONCE, select: { id: true } });
    if (blobs.length === 0) break;
    await prisma.buddyBlob.updateMany({ where: { id: { in: blobs.map((blob) => blob.id) }, doubtAt: null }, data: { doubtAt: new Date() } });
  }
  // Not when another test failed meanwhile that reaches further back.
  await prisma.buddyFileState.updateMany({ where: { id: ID, closeFrom: from }, data: { closeFrom: null } });
}

/** `tested`: with all samples, up to `mb`. Without it only that it was there or was not: that never makes it OK, and does not end FAILED. */
export async function noteScanner(found: ScannerFound, tested?: { mb: number; began: Date }): Promise<void> {
  if (found.state !== "OK" && last?.found.state === "OK") last = null;
  await ensureFileState();
  // Never before what is in doubt is closed. A failed test is noted first.
  if (found.state === "OK") await closeDoubted();
  await buddyTx(async (tx) => {
    await lockFileState(tx);
    const before = await tx.buddyFileState.findUniqueOrThrow({ where: { id: ID } });
    const now = new Date();
    // Another server's test failed after this one began: that one counts.
    const overtaken = tested !== undefined && found.state === "OK" && (before.closeFrom !== null || (before.scanner === "FAILED" && before.testedAt !== null && before.testedAt > tested.began));
    if (overtaken || (tested === undefined && before.scanner !== "OK" && (found.state === "OK" || before.scanner === "FAILED"))) {
      await tx.buddyFileState.update({ where: { id: ID }, data: { askedAt: now }, select: { id: true } });
      return;
    }
    const from = found.blind ? doubtedFrom(before.goodAt) : null;
    const since = before.scanner === found.state ? (before.since ?? now) : now;
    await tx.buddyFileState.update({
      where: { id: ID },
      data: {
        scanner: found.state,
        since: found.state === "OK" ? null : since,
        message: found.message?.slice(0, 500) ?? null,
        askedAt: now,
        ...(found.version === null ? {} : { version: found.version, definitionsAt: definitionsOf(found.version) }),
        ...(tested === undefined || found.state === "AWAY" ? {} : { testedAt: now, testedMb: tested.mb }),
        ...(tested !== undefined && found.state === "OK" ? { goodAt: tested.began } : {}),
        ...(found.state === "FAILED" ? { failures: { increment: 1 } } : {}),
        ...(from !== null && (before.closeFrom === null || from < before.closeFrom) ? { closeFrom: from } : {})
      },
      select: { id: true }
    });
  }, true);
  if (found.blind) await closeDoubted();
}

/** Before files are switched on, or larger ones allowed: a scanner that does not check them would leave every file waiting. */
export async function assertScannerReady(largestMb: number): Promise<void> {
  const mb = Math.min(largestMb, BUDDY_FILE_LIMITS.checkedMbMax);
  const began = new Date();
  const found = await trySamples(mb);
  if (found.state !== "OK") {
    // It called a sample clean: so it is with what it passed until now, whether files are on or were on once.
    if (found.blind) await noteScanner(found, { mb, began });
    // Files may be on already, with what was allowed until now: the next minute tests it for that. One that failed is tested again soon anyway.
    else await prisma.buddyFileState.updateMany({ where: { id: ID, scanner: { not: "FAILED" } }, data: { testedAt: null } });
    throw new AppError(409, `This was not saved. ${found.message}`, { code: "BUDDY_SCANNER_NOT_READY", details: { setting: "filesEnabled" } });
  }
  await noteScanner(found, { mb, began });
}

/** Many workspaces ask the same scanner. When it comes back they need not each send it all samples in the same minute; and while it takes connections and says nothing, they need not
 *  each wait until that is certain. */
const SAME_MS = 60_000;
interface Tested {
  began: Date;
  ended: number;
  mb: number;
  found: ScannerFound;
}
let last: Tested | null = null;
/** What another workspace found, when it says the same about this one. */
function shared({ since, goodAt }: FileState, mb: number): Tested | null {
  if (last?.found.state === "OK") return last.mb >= mb && Date.now() - last.began.getTime() < SAME_MS && (since === null || last.began > since) ? last : null;
  // From its end on: finding out that it says nothing can itself take minutes. A better test of this workspace since then counts more.
  return last && Date.now() - last.ended < SAME_MS && (goodAt === null || last.began > goodAt) && !(last.found.tooLarge && last.mb > mb) ? last : null;
}
async function testOnce(mb: number, before: FileState): Promise<Tested> {
  const same = shared(before, mb);
  if (same) return same;
  const began = new Date();
  const found = await trySamples(mb);
  last = { began, ended: Date.now(), mb, found };
  return last;
}
/** Only whether it is there. */
async function askOnce(mb: number, before: FileState): Promise<ScannerFound> {
  if (last?.found.state === "AWAY" && shared(before, mb)) return last.found;
  const began = new Date();
  const version = await scannerVersion().catch(() => null);
  if (version !== null) return { state: "OK", message: null, version };
  last = { began, ended: Date.now(), mb, found: AWAY };
  return AWAY;
}

const AGAIN_AFTER_MS = 23 * 3_600_000;
const BROKEN_AGAIN_AFTER_MS = 10 * 60_000;
function isDue({ scanner, testedAt, testedMb }: FileState, mb: number, now: Date): boolean {
  if (testedAt === null || (scanner !== "OK" && scanner !== "FAILED")) return true;
  return now.getTime() - testedAt.getTime() > (scanner === "OK" ? AGAIN_AFTER_MS : BROKEN_AGAIN_AFTER_MS) || (scanner === "OK" && testedMb < mb);
}
/** Once a day with samples, sooner while it does not work, and at once when it is back; otherwise only whether it is there. */
export async function checkScanner(largestMb: number, now = new Date()): Promise<FileState> {
  const mb = Math.min(largestMb, BUDDY_FILE_LIMITS.checkedMbMax);
  const before = await ensureFileState();
  if (isDue(before, mb, now)) {
    // One server does it: a sample of the largest size is work for the scanner.
    const { count } = await prisma.buddyFileState.updateMany({ where: { id: ID, testedAt: before.testedAt, askedAt: before.askedAt }, data: { askedAt: now } });
    if (count === 1) {
      const { found, began } = await testOnce(mb, before);
      await noteScanner(found, { mb, began });
    }
  } else await noteScanner(await askOnce(mb, before));
  return ensureFileState();
}
