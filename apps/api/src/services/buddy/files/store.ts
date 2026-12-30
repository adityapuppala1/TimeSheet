/**
 * Where the encrypted parts lie: `<STORAGE_BUDDY_DIR>/<workspace>/<blob>.<part>.<nonce>`, or under the same name in the remote store. No
 * route serves this directory, and nothing in it is readable.
 *
 * A PART IS ALWAYS WRITTEN AS A NEW OBJECT, first as `.tmp-…` on this server's disk, already encrypted, so that a slow connection holds no memory. Nothing
 * is ever replaced: the nonce makes each name new.
 *
 * Errors of the disk carry its paths, so none is handed on: only a code is logged.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { BUDDY_FILE_LIMITS } from "@timesheet/shared";
import { env } from "../../../config/env.js";
import { buddyFilesDir, isOrgSegment } from "../../../config/storage-paths.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { ConditionalWriteUnsupportedError, isFileStorageUnavailable, remoteFileStore } from "../../file-store/file-store.js";
import { tryObjectKeyFor } from "../../file-store/object-key.js";
import { inTurns } from "../shared-read.js";
import { sealedBytes } from "./space.js";

const TEMP = ".tmp-";
const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const LARGEST = sealedBytes(BUDDY_FILE_LIMITS.partBytes);

let dirOverride: string | null = null;
export function setBuddyFilesDirForTests(dir: string | null): void {
  if (env.NODE_ENV !== "test") throw new Error("setBuddyFilesDirForTests is for tests only.");
  dirOverride = dir;
}

export interface StoredPart {
  blobId: string;
  part: number;
  nonce: string;
}
export const newNonce = (): string => randomBytes(8).toString("hex");
export const partName = ({ blobId, part, nonce }: StoredPart): string => `${blobId}.${part}.${nonce}`;

export const fileStorageFailed = () => new AppError(503, "Files can't be stored or read right now. Try again in a few minutes.", { code: "BUDDY_FILES_UNAVAILABLE" });
/** The row is there and the bytes are not, or not as they were written. */
export const fileDamaged = () => new AppError(500, "This file can't be read any more.", { code: "BUDDY_FILE_DAMAGED" });

/** A refusal of ours goes on; anything else becomes the fixed sentence. */
async function guarded<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AppError && !isFileStorageUnavailable(error)) throw error;
    console.error(`[buddy-files] ${what} failed: ${errorCodeOf(error)}`);
    throw fileStorageFailed();
  }
}

function orgDir(orgId: string): string {
  if (!isOrgSegment(orgId)) throw new Error("Files of Buddy Chat need a UUID workspace id.");
  return path.join(dirOverride ?? buddyFilesDir(), orgId);
}
function pathOf(orgId: string, name: string): string {
  if (tryObjectKeyFor(orgId, "buddy", name) === null) throw new Error("This is no name of a stored part.");
  return path.join(orgDir(orgId), name);
}

async function openDir(orgId: string): Promise<string> {
  const dir = orgDir(orgId);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await fsp.lstat(dir)).isDirectory()) throw new Error("The workspace's directory is no directory.");
  return dir;
}

/** Whole parts in memory at a time, on their way to the remote store. */
const oneByOne = inTurns(4, 4);

/** Writes what `fill` gives to a new object. `fill` hands over encrypted bytes only. */
export async function storePart(orgId: string, stored: StoredPart, fill: (write: (sealed: Buffer) => Promise<void>) => Promise<void>): Promise<void> {
  const target = pathOf(orgId, partName(stored));
  const dir = await guarded("making a directory", () => openDir(orgId));
  const temp = path.join(dir, `${TEMP}${randomBytes(8).toString("hex")}`);
  const handle = await guarded("writing a part", () => fsp.open(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW, 0o600));
  try {
    try {
      await fill((sealed) => guarded("writing a part", () => handle.appendFile(sealed)));
      await guarded("writing a part", () => handle.sync());
    } finally {
      await handle.close();
    }
    const remote = remoteFileStore();
    await guarded("storing a part", () => (remote ? oneByOne("parts", async () => putRemote(orgId, partName(stored), await fsp.readFile(temp))) : fsp.rename(temp, target)));
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
  }
}
async function putRemote(orgId: string, name: string, bytes: Buffer): Promise<void> {
  const remote = remoteFileStore()!;
  try {
    await remote.put(orgId, "buddy", name, bytes, { createOnly: true });
  } catch (error) {
    // Some S3 gateways don't know the condition. The name is new and random, so nothing is replaced without it either.
    if (!(error instanceof ConditionalWriteUnsupportedError)) throw error;
    await remote.put(orgId, "buddy", name, bytes);
  }
}

/** Encrypted bytes `from` up to and without `to`, as they arrive. A part that is not there is a damaged file. */
export async function openStored(orgId: string, stored: StoredPart, from: number, to: number): Promise<Readable> {
  if (from < 0 || to <= from || to > LARGEST) throw fileDamaged();
  const name = partName(stored);
  return guarded("reading a part", async () => {
    const remote = remoteFileStore();
    const opened = remote ? await remote.open(orgId, "buddy", name, { from, to: to - 1 }) : null;
    if (opened) return opened.stream;
    try {
      const handle = await fsp.open(pathOf(orgId, name), fs.constants.O_RDONLY | NO_FOLLOW);
      return handle.createReadStream({ start: from, end: to - 1 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      console.error("[buddy-files] a stored part is missing");
      throw fileDamaged();
    }
  });
}

/** Already gone is success. In both places: a part from before the store was changed is still on the disk. */
export async function removeStored(orgId: string, stored: StoredPart): Promise<void> {
  const name = partName(stored);
  await guarded("deleting a part", async () => {
    await remoteFileStore()?.remove(orgId, "buddy", name);
    await fsp.rm(pathOf(orgId, name), { force: true });
  });
}

const TEMP_MS = 3_600_000;
const lookedAt = new Map<string, number>();
/** Writes that a stopping server cut off, once an hour: the folder can be large. No write takes so long. */
export async function dropTemps(orgId: string, now = Date.now()): Promise<void> {
  if (now - (lookedAt.get(orgId) ?? 0) < TEMP_MS) return;
  lookedAt.set(orgId, now);
  const dir = orgDir(orgId);
  await guarded("clearing what was cut off", async () => {
    const names = await fsp.readdir(dir).catch(() => []);
    for (const name of names.filter((n) => n.startsWith(TEMP))) {
      const stat = await fsp.lstat(path.join(dir, name)).catch(() => null);
      if (stat?.isFile() && stat.mtimeMs < now - TEMP_MS) await fsp.rm(path.join(dir, name), { force: true });
    }
  });
}

export interface ListedPart extends StoredPart {
  modifiedAt: Date;
}
const NAME = /^(.{36})\.(\d+)\.([0-9a-f]{16})$/;
const listed = (name: string, modifiedAt: Date): ListedPart | null => {
  const found = NAME.exec(name);
  return found && { blobId: found[1], part: Number(found[2]), nonce: found[3], modifiedAt };
};
/** Everything stored, for finding what no row names. Leftovers of writes that a stopping server cut off are deleted here. */
export async function listStored(orgId: string, tempOlderThan: Date): Promise<ListedPart[]> {
  return guarded("listing the parts", async () => {
    const remote = (await remoteFileStore()?.list(orgId, "buddy")) ?? [];
    const found = remote.map((o) => listed(o.relative, o.modifiedAt));
    const dir = orgDir(orgId);
    const names = await fsp.readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names) {
      const stat = await fsp.lstat(path.join(dir, name)).catch(() => null);
      if (!stat?.isFile()) continue;
      if (!name.startsWith(TEMP)) found.push(listed(name, stat.mtime));
      else if (stat.mtime < tempOlderThan) await fsp.rm(path.join(dir, name), { force: true });
    }
    return found.filter((part) => part !== null);
  });
}
