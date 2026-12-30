/** Files on top of buddy-world.ts: a folder of their own, a stand-in for the scanner, and one short call per step. */
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUDDY_FILE_LIMITS, type BuddyFileView, type BuddyMessageView, type BuddyPending, type BuddyUpload } from "@timesheet/shared";
import request from "supertest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { checkAll, checksFinished } from "../../src/services/buddy/files/check.js";
import { mindFiles, rescanAll } from "../../src/services/buddy/files/run.js";
import { sweepsFinished } from "../../src/services/buddy/files/rows.js";
import { forgetScannerVersion } from "../../src/services/buddy/files/scanner.js";
import { setBuddyFilesDirForTests } from "../../src/services/buddy/files/store.js";
import { signAccessToken } from "../../src/utils/security.js";
import { app, call, closeWorld, freshChats, ids, inOrg, openWorld, ORG, settings, tenant, type Who } from "./buddy-world.js";
import { fakeClamd, type FakeClamd } from "./fake-clamd.js";

export const PART = BUDDY_FILE_LIMITS.partBytes;
export const MB = 1024 * 1024;
export let clamd: FakeClamd;
let dir = "";
const before = { CLAMAV_HOST: env.CLAMAV_HOST, CLAMAV_PORT: env.CLAMAV_PORT };

export async function openFilesWorld(): Promise<void> {
  await openWorld();
  dir = mkdtempSync(path.join(tmpdir(), "buddy-files-"));
  setBuddyFilesDirForTests(dir);
  clamd = await fakeClamd();
  Object.assign(env, { CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: clamd.port });
}
/** How much the plan gives: for chats, and for the whole workspace. */
export async function space(buddyStorageMb: number, storageLimitMb = 100_000) {
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyStorageMb, storageLimitMb } });
}
/** What the database says about the scanner. By default as after a good test, which every file needs before it can be passed. */
export async function scannerIs(over: object = {}): Promise<void> {
  const state = { scanner: "OK", since: null, testedAt: new Date(), testedMb: BUDDY_FILE_LIMITS.checkedMbMax, askedAt: new Date(), goodAt: new Date(), failures: 0, closeFrom: null, ...over };
  await tenant.buddyFileState.upsert({ where: { id: "global" }, create: { id: "global", ...state }, update: state });
}
export async function freshFiles(over: Parameters<typeof settings>[0] = {}): Promise<void> {
  clamd.mode = "SCANS";
  clamd.most = Infinity;
  // A test that failed in the middle can have left an answer waiting.
  clamd.answer();
  await quiet();
  await clamd.open();
  forgetScannerVersion();
  await freshChats();
  rmSync(path.join(dir, ORG), { recursive: true, force: true });
  await controlPrisma.orgStorageUsage.deleteMany({ where: { organizationId: ORG } });
  await space(10_000);
  await settings({ filesEnabled: true, allowArchives: true, ...over });
  await scannerIs();
}
export async function closeFilesWorld(): Promise<void> {
  clamd.answer();
  await quiet();
  await clamd.close().catch(() => undefined);
  Object.assign(env, before);
  setBuddyFilesDirForTests(null);
  rmSync(dir, { recursive: true, force: true });
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { storageLimitMb: 0 } });
  await closeWorld();
}
/** Nothing is being checked, sent or deleted any more. */
export async function quiet(): Promise<void> {
  await checksFinished();
  await sweepsFinished();
}
/** As the worker does every minute. A file that waits for its next try is tried now. */
export async function checkNow(): Promise<void> {
  await checksFinished();
  await tenant.buddyFile.updateMany({ data: { nextTryAt: null } });
  await checkAll(ORG);
  await quiet();
}

/** The whole minute of the worker for this workspace: the quick part, and then files that are checked again. */
export async function mind(): Promise<void> {
  await quiet();
  // What was found a minute ago is asked again.
  forgetScannerVersion();
  await tenant.buddyFile.updateMany({ data: { nextTryAt: null } });
  const trusted = await inOrg(() => mindFiles(ORG));
  await quiet();
  if (trusted) await rescanAll([ORG], 10_000);
  await quiet();
}

/** A row with its key, which the app's clients leave out unless they are asked. */
export const fileRow = (id: string) => tenant.buddyFile.findUnique({ where: { id }, omit: { wrappedKey: false, nameEnc: false } });

/** What lies on the disk of this workspace. */
export const onDisk = (): string[] => {
  try {
    return readdirSync(path.join(dir, ORG)).sort();
  } catch {
    return [];
  }
};
export const pathOnDisk = (name: string): string => path.join(dir, ORG, name);
export const allBytes = (): Buffer => Buffer.concat(onDisk().map((name) => readFileSync(pathOnDisk(name))));

export const start = (who: Who, chatId: number, name: string, bytes: number) => call(who, "post", `/chats/${chatId}/files`, { name, bytes });
export const token = (who: Who, sessionId?: string) => signAccessToken(ids[who], sessionId as string, ORG);
export const putPart = (who: Who, chatId: number, fileId: string, part: number, bytes: Buffer, type = "application/octet-stream") =>
  request(app).put(`/api/buddy/chats/${chatId}/files/${fileId}/parts/${part}`).set({ Authorization: `Bearer ${token(who)}`, "Content-Type": type }).send(bytes);
export const finish = (who: Who, chatId: number, fileId: string) => call(who, "post", `/chats/${chatId}/files/${fileId}/finish`);
export const upload = async (who: Who, chatId: number, fileId: string): Promise<BuddyUpload> => (await call(who, "get", `/chats/${chatId}/files/${fileId}`).expect(200)).body;
export const partOf = (bytes: Buffer, part: number): Buffer => bytes.subarray((part - 1) * PART, part * PART);

/** Everything up to finish. */
export async function put(who: Who, chatId: number, name: string, bytes: Buffer): Promise<string> {
  const { id, parts } = (await start(who, chatId, name, bytes.length).expect(201)).body as BuddyUpload;
  for (let part = 1; part <= parts; part += 1) await putPart(who, chatId, id, part, partOf(bytes, part)).expect(204);
  await finish(who, chatId, id).expect(200);
  return id;
}
/** Uploaded and checked. */
export async function checked(who: Who, chatId: number, name: string, bytes: Buffer): Promise<BuddyUpload> {
  const id = await put(who, chatId, name, bytes);
  await quiet();
  return upload(who, chatId, id);
}
export const sendFiles = (who: Who, chatId: number, files: string[], over: object = {}) => call(who, "post", `/chats/${chatId}/messages`, { clientId: randomUUID(), html: "", files, ...over });
/** A message with one file, checked and sent. */
export async function sentFile(who: Who, chatId: number, name: string, bytes: Buffer, over: object = {}): Promise<{ message: BuddyMessageView; file: BuddyFileView }> {
  const { id } = await checked(who, chatId, name, bytes);
  const { message } = (await sendFiles(who, chatId, [id], over).expect(201)).body as { message: BuddyMessageView };
  return { message, file: message.files![0] };
}
export const pending = async (who: Who, chatId: number): Promise<BuddyPending[]> => (await call(who, "get", `/chats/${chatId}/pending`).expect(200)).body.pending;

/** A download as bytes. */
export const fetched = (path_: string, headers: Record<string, string>) =>
  request(app)
    .get(path_)
    .set(headers)
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => done(null, Buffer.concat(chunks)));
      res.on("close", () => done(null, Buffer.concat(chunks)));
    });
export const content = (who: Who, chatId: number, fileId: string, headers: Record<string, string> = {}, piece = "content") => fetched(`/api/buddy/chats/${chatId}/files/${fileId}/${piece}`, { Authorization: `Bearer ${token(who)}`, ...headers });
/** What a refusal says, from a body that was read as bytes. */
export const codeOf = (body: Buffer): string | undefined => (JSON.parse(body.toString("utf8")) as { code?: string }).code;
