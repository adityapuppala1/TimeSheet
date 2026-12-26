/**
 * Many résumés at once (docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md part F item 2). Files are kept encrypted beside an
 * upload, read in the background, and shown in a table. Nobody is a candidate until the person who uploaded them saves the rows; then
 * each goes through intake.ts, so repeats and every other rule are the ones of adding one candidate.
 *
 * ACCESS: whoever may add a candidate to the job (additions.ts#assertTakesCandidates), and only their own uploads. An upload is the
 * 404 of an unknown one for everybody else, and for its owner once they no longer work on the job.
 * An upload left alone is removed with its files after HR_RESUME_BATCH_DAYS (store.ts#removeExpiredHrResumeBatches).
 */
import type { HrResumeBatch } from "@prisma/client";
import {
  HR_RESUME_BATCH_DAYS,
  HR_RESUME_BATCHES_OPEN_MAX,
  hrCandidateUpdateSchema,
  hrResumeBatchCreateSchema,
  hrResumeBatchSaveSchema,
  hrStrictObject,
  type HrResumeBatchItem,
  type HrResumeBatchReason,
  type HrResumeBatchRow,
  type HrResumeBatchSaved,
  type HrResumeBatchState,
  type HrResumeBatchView
} from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { auditTx } from "../../audit.service.js";
import type { HrHiringActor } from "../../hr-approval-requests/approval-requests.service.js";
import { ipOf } from "../../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../../hrms-settings.service.js";
import { hrApplicationsOf, loadHrJobFor, visibleHrJobs, type HrJobRecord } from "../access.js";
import { assertTakesCandidates, byStaff } from "../additions.js";
import { hrHiringAiOn } from "../ai/index.js";
import { earlierHrApplication, placeHrApplication } from "../intake.js";
import { HR_DAY_MS } from "../job-shared.js";
import { getHrHiringSettings } from "../settings.js";
import { batchItems, closeBatch, closeBatchWhenDone, hrBatchNotFound, keepBatchFile, keptResumeOf, listZipFiles, openBatchText, refuseInterrupted, removeBatchItem, sealBatchText, type HrBatchItemRecord, type HrBatchText } from "./store.js";
import { hrBatchLease, readHrBatchInBackground, unpackHrBatchInBackground } from "./work.js";
import { hrShownFileName, listHrResumeZip } from "./zip.js";

const nothing = hrStrictObject({});
const notReady = () => new AppError(409, "This row was changed meanwhile. Reload the page.", { code: "HR_RESUME_BATCH_CHANGED" });

/** Their own open upload, to a job they still work on. */
async function loadBatch(actor: HrHiringActor, batchId: string): Promise<{ batch: HrResumeBatch; job: HrJobRecord }> {
  const batch = await prisma.hrResumeBatch.findUnique({ where: { id: batchId } });
  if (batch?.createdById !== actor.id || batch.state !== "OPEN" || batch.expiresAt <= new Date()) throw hrBatchNotFound();
  const { job } = await loadHrJobFor(actor, batch.jobId, "work").catch(() => {
    throw hrBatchNotFound();
  });
  await assertHrmsModuleEnabled("hiring");
  return { batch, job };
}

/* ---------- Reading ---------- */

interface Known {
  applied: Set<string>;
  known: Set<string>;
}

/** Which of these addresses belong to somebody who applied for this job, or whom this person may already see. */
async function knownPeople(actor: HrHiringActor, jobId: string, emails: string[]): Promise<Known> {
  const people = await prisma.hrCandidate.findMany({ where: { email: { in: emails }, erasedAt: null }, select: { id: true, email: true } });
  if (people.length === 0) return { applied: new Set(), known: new Set() };
  const { reapplyDays } = await getHrHiringSettings();
  const now = new Date();
  const [seen, earlier] = await Promise.all([
    prisma.hrApplication.findMany({ where: { AND: [await hrApplicationsOf(visibleHrJobs(actor)), { candidateId: { in: people.map((p) => p.id) } }] }, select: { candidateId: true } }),
    Promise.all(people.map(async (p) => ((await earlierHrApplication(prisma, jobId, p.id, reapplyDays, now)) ? [p.email ?? ""] : [])))
  ]);
  const seenIds = new Set(seen.map((a) => a.candidateId));
  return { applied: new Set(earlier.flat()), known: new Set(people.flatMap((p) => (seenIds.has(p.id) ? [p.email ?? ""] : []))) };
}

interface OpenItem {
  row: HrBatchItemRecord;
  text: HrBatchText | null;
  sha256: string | null;
}

/** The first row with this email or this very file, when it is not the row itself. */
function sameAs(items: readonly OpenItem[], { row, text, sha256 }: OpenItem): number | null {
  const email = text?.details?.email;
  const first = items.find((o) => (email && o.text?.details?.email === email) || (sha256 !== null && o.sha256 === sha256));
  return first && first.row.id !== row.id ? first.row.position : null;
}

const rowOf = (batch: HrResumeBatch, job: HrJobRecord, files: number): HrResumeBatchRow => ({
  id: batch.id,
  job: { id: job.id, title: job.title },
  files,
  createdAt: batch.createdAt.toISOString(),
  expiresAt: batch.expiresAt.toISOString()
});

const isUnread = (state: string) => state === "WAITING" || state === "STORED";

async function viewOf(actor: HrHiringActor, batch: HrResumeBatch, job: HrJobRecord): Promise<HrResumeBatchView> {
  const [rows, ai] = await Promise.all([batchItems({ batchId: batch.id }), hrHiringAiOn()]);
  const files = await prisma.hrCandidateFile.findMany({ where: { id: { in: rows.map((r) => r.id) }, shreddedAt: null }, select: { id: true, sha256: true } });
  const shaOf = new Map(files.map((f) => [f.id, f.sha256]));
  const open = rows.map((row): OpenItem => ({ row, text: openBatchText(row), sha256: shaOf.get(row.id) ?? null }));
  const { applied, known } = await knownPeople(actor, job.id, open.flatMap(({ row, text }) => (row.state === "READY" && text?.details?.email ? [text.details.email] : [])));
  const items = open.map((item): HrResumeBatchItem => {
    const { row, text } = item;
    const ready = row.state === "READY";
    const email = text?.details?.email ?? "";
    return {
      id: row.id,
      position: row.position,
      state: row.state as HrResumeBatchState,
      fileName: text?.fileName ?? "",
      reason: row.reason as HrResumeBatchReason | null,
      details: text?.details ?? null,
      read: text?.read ?? null,
      sameAs: ready ? sameAs(open, item) : null,
      alreadyApplied: ready && applied.has(email),
      known: ready && known.has(email),
      applicationId: row.applicationId
    };
  });
  return { ...rowOf(batch, job, rows.length), working: rows.some((r) => isUnread(r.state)), ai: ai.resumeFill, items };
}

/** Also picks up a run that died with its server. */
export async function getHrResumeBatch(actor: HrHiringActor, batchId: string): Promise<HrResumeBatchView> {
  const { batch, job } = await loadBatch(actor, batchId);
  if (batch.busyUntil === null || batch.busyUntil < new Date()) {
    await refuseInterrupted(batch.id);
    if ((await prisma.hrResumeBatchItem.count({ where: { batchId: batch.id, state: "STORED" } })) > 0) readHrBatchInBackground(batch.id, actor.id);
  }
  return viewOf(actor, batch, job);
}

export async function listHrResumeBatches(actor: HrHiringActor): Promise<{ items: HrResumeBatchRow[] }> {
  await assertHrmsModuleEnabled("hiring");
  const batches = await prisma.hrResumeBatch.findMany({ where: { createdById: actor.id, state: "OPEN", expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
  const rows = batches.map(async (batch) => {
    const found = await loadHrJobFor(actor, batch.jobId, "work").catch(() => null);
    return found && rowOf(batch, found.job, await prisma.hrResumeBatchItem.count({ where: { batchId: batch.id } }));
  });
  return { items: (await Promise.all(rows)).filter((row) => row !== null) };
}

/* ---------- Uploading ---------- */

/** Browsers send a file's name as UTF-8, and multer reads it as Latin-1. */
function sentName(name: string): string {
  const read = Buffer.from(name, "latin1").toString("utf8");
  return hrShownFileName((read.includes("\uFFFD") ? name : read).replaceAll("\\", "/"));
}

export async function createHrResumeBatch(actor: HrHiringActor, body: unknown): Promise<HrResumeBatchView> {
  const { jobId } = hrResumeBatchCreateSchema.parse(body);
  const job = await assertTakesCandidates(actor, jobId);
  const now = new Date();
  const open = await prisma.hrResumeBatch.count({ where: { createdById: actor.id, state: "OPEN", expiresAt: { gt: now } } });
  if (open >= HR_RESUME_BATCHES_OPEN_MAX) throw new AppError(409, "You have several uploads open. Finish or remove one first.", { code: "HR_RESUME_BATCH_LIMIT" });
  const batch = await prisma.$transaction(async (tx) => {
    const created = await tx.hrResumeBatch.create({ data: { jobId: job.id, createdById: actor.id, state: "OPEN", confirmedAt: now, expiresAt: new Date(now.getTime() + HR_RESUME_BATCH_DAYS * HR_DAY_MS) } });
    await auditTx(tx, actor.id, "hr.resumes_upload_started", "HrJob", job.id, { jobId: job.id }, ipOf(actor));
    return created;
  });
  return viewOf(actor, batch, job);
}

export async function addHrResumeFile(actor: HrHiringActor, batchId: string, file: { buffer: Buffer; originalName: string }): Promise<{ received: true }> {
  const { batch } = await loadBatch(actor, batchId);
  await assertTakesCandidates(actor, batch.jobId);
  await keepBatchFile(batch.id, actor.id, file, sentName(file.originalName));
  readHrBatchInBackground(batch.id, actor.id);
  return { received: true };
}

/** Asked before a zip is received at all: whoever may not add it never takes the turn of somebody who may. */
export async function assertTakesHrResumeZip(actor: HrHiringActor, batchId: string): Promise<void> {
  const { batch } = await loadBatch(actor, batchId);
  await assertTakesCandidates(actor, batch.jobId);
}

/** `done`: the zip's bytes are let go. Called once the unpacking ends; not when this throws. */
export async function addHrResumeZip(actor: HrHiringActor, batchId: string, buffer: Buffer, done: () => void): Promise<{ received: true }> {
  await assertTakesHrResumeZip(actor, batchId);
  const files = listHrResumeZip(buffer);
  const itemIds = await listZipFiles(batchId, files.map((f) => f.name), hrBatchLease());
  unpackHrBatchInBackground(batchId, actor.id, { buffer, files, itemIds }, done);
  return { received: true };
}

/* ---------- Reviewing ---------- */

export async function correctHrResumeItem(actor: HrHiringActor, batchId: string, itemId: string, body: unknown): Promise<HrResumeBatchView> {
  const details = hrCandidateUpdateSchema.parse(body);
  const { batch, job } = await loadBatch(actor, batchId);
  const [row] = await batchItems({ id: itemId, batchId: batch.id, state: "READY" });
  if (!row) throw notReady();
  const detailsEnc = sealBatchText(row.id, { fileName: openBatchText(row)?.fileName ?? "", read: "EDITED", details });
  const { count } = await prisma.hrResumeBatchItem.updateMany({ where: { id: row.id, state: "READY" }, data: { detailsEnc } });
  if (count !== 1) throw notReady();
  return viewOf(actor, batch, job);
}

export async function removeHrResumeItem(actor: HrHiringActor, batchId: string, itemId: string): Promise<HrResumeBatchView> {
  const { batch, job } = await loadBatch(actor, batchId);
  await removeBatchItem(batch.id, itemId);
  return viewOf(actor, batch, job);
}

export async function discardHrResumeBatch(actor: HrHiringActor, batchId: string, body: unknown): Promise<void> {
  nothing.parse(body);
  const { batch } = await loadBatch(actor, batchId);
  await closeBatch(batch.id);
}

/** One transaction a person, as an import. A row that fails or is a repeat stays in the table; the others are saved. */
async function saveRow(actor: HrHiringActor, jobId: string, sourceId: string | null, row: HrBatchItemRecord): Promise<"added" | "skipped" | string> {
  const parsed = hrCandidateUpdateSchema.safeParse(openBatchText(row)?.details);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "Check this row.";
  const { name, email, phone, ...details } = parsed.data;
  const placed = await placeHrApplication({ ...byStaff(actor), jobId, origin: "IMPORT", person: { name, email, phone }, details, expectedPay: "", sourceId }, keptResumeOf(row));
  return placed.repeat ? "skipped" : "added";
}

export async function saveHrResumeBatch(actor: HrHiringActor, batchId: string, body: unknown): Promise<HrResumeBatchSaved> {
  const { itemIds, sourceId } = hrResumeBatchSaveSchema.parse(body);
  const { batch, job } = await loadBatch(actor, batchId);
  await assertTakesCandidates(actor, job.id);
  const rows = await batchItems({ id: { in: itemIds }, batchId: batch.id, state: "READY" });
  if (rows.length !== itemIds.length) throw notReady();
  const counts = { added: 0, skipped: 0 };
  const failed: HrResumeBatchSaved["failed"] = [];
  try {
    for (const row of rows) {
      const outcome = await saveRow(actor, job.id, sourceId, row);
      if (outcome === "added" || outcome === "skipped") counts[outcome] += 1;
      else failed.push({ itemId: row.id, message: outcome });
    }
  } finally {
    // Said also when it stopped half way: those are candidates now.
    if (counts.added > 0) await auditTx(prisma, actor.id, "hr.resumes_added", "HrJob", job.id, { jobId: job.id, counts }, ipOf(actor));
  }
  let view = await viewOf(actor, batch, job);
  if (!view.items.some((i) => i.state === "READY" || isUnread(i.state)) && !(await closeBatchWhenDone(batch.id))) view = await viewOf(actor, batch, job);
  return { ...counts, failed, batch: view };
}
