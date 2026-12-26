/**
 * Unpacking and reading, after the answer: the page can be left. One run at a time for an upload, held by `busyUntil`; a run that died
 * is picked up by the next look at the upload (batches.service.ts#viewOf), except files still in a zip, which was only in memory.
 */
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { readHrResumeFile } from "../files.js";
import { readHrResumeDetails } from "./read.js";
import { batchItems, keepZipFile, openBatchText, sealBatchText, type HrBatchItemRecord } from "./store.js";
import { unpackHrResume, type HrZipFile } from "./zip.js";

/** Longer than any one file takes: 10 seconds to read it and a minute of AI. */
const LEASE_MS = 3 * 60_000;
const AT_ONCE = 3;
export const hrBatchLease = () => new Date(Date.now() + LEASE_MS);

async function claim(batchId: string): Promise<boolean> {
  const { count } = await prisma.hrResumeBatch.updateMany({ where: { id: batchId, state: "OPEN", OR: [{ busyUntil: null }, { busyUntil: { lt: new Date() } }] }, data: { busyUntil: hrBatchLease() } });
  return count === 1;
}
const keepLease = (batchId: string) => prisma.hrResumeBatch.updateMany({ where: { id: batchId }, data: { busyUntil: hrBatchLease() } });
const release = (batchId: string) => prisma.hrResumeBatch.updateMany({ where: { id: batchId }, data: { busyUntil: null } });

async function readOne(item: HrBatchItemRecord, userId: string): Promise<void> {
  const fileName = openBatchText(item)?.fileName ?? "";
  const file = await readHrResumeFile(item.id).catch((error: unknown) => {
    console.error(`[hr-hiring] a file of a bulk upload could not be opened ${item.id}: ${errorCodeOf(error)}`);
    return null;
  });
  if (!file) {
    await prisma.hrResumeBatchItem.updateMany({ where: { id: item.id, state: "STORED" }, data: { state: "REFUSED", reason: "FAILED" } });
    return;
  }
  const found = await readHrResumeDetails(file.buffer, fileName, userId).finally(() => file.buffer.fill(0));
  await prisma.hrResumeBatchItem.updateMany({ where: { id: item.id, state: "STORED" }, data: { state: "READY", detailsEnc: sealBatchText(item.id, { fileName, ...found }) } });
}

async function readStored(batchId: string, userId: string): Promise<void> {
  for (;;) {
    const items = await batchItems({ batchId, state: "STORED" }, AT_ONCE);
    if (items.length === 0) return;
    await keepLease(batchId);
    await Promise.all(items.map((item) => readOne(item, userId)));
  }
}

async function run(batchId: string, userId: string, first: () => Promise<void> = async () => undefined): Promise<void> {
  try {
    await first();
    await readStored(batchId, userId);
  } finally {
    await release(batchId);
  }
  // One sent between the last look and the release.
  if ((await prisma.hrResumeBatchItem.count({ where: { batchId, state: "STORED" } })) > 0) await readIfFree(batchId, userId);
}
async function readIfFree(batchId: string, userId: string): Promise<void> {
  if (await claim(batchId)) await run(batchId, userId);
}

export const readHrBatchInBackground = (batchId: string, userId: string): void => runInBackground(readIfFree(batchId, userId), "hr-hiring");

/** The caller holds the lease (store.ts#listZipFiles). The zip is wiped, and `done` called, whatever happens. */
export function unpackHrBatchInBackground(batchId: string, userId: string, zip: { buffer: Buffer; files: readonly HrZipFile[]; itemIds: readonly string[] }, done: () => void): void {
  const unpack = async () => {
    try {
      for (const [i, file] of zip.files.entries()) {
        await keepLease(batchId);
        await keepZipFile(batchId, userId, zip.itemIds[i], async () => ({ buffer: await unpackHrResume(zip.buffer, file), originalName: file.name }));
      }
    } finally {
      zip.buffer.fill(0);
      done();
    }
  };
  runInBackground(run(batchId, userId, unpack), "hr-hiring");
}
