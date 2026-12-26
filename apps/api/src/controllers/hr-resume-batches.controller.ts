/**
 * Many résumés at once, part of /api/hr/hiring (hr-hiring.controller.ts mounts it behind hrNoStore, hrSignedIn and hrHumansOnly).
 * The service lets in whoever may add a candidate to the job, and shows an upload to nobody but its owner.
 *
 *   GET, POST /resume-batches
 *   GET  /resume-batches/:id; POST /resume-batches/:id/files, /zip (multipart), /save, /discard
 *   PUT  /resume-batches/:id/items/:itemId; POST /resume-batches/:id/items/:itemId/remove
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { HR_RESUME_ZIP_MAX_BYTES, hrStrictObject } from "@timesheet/shared";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { HR_DOCUMENT_BUSY_RETRY_SECONDS, hrBulkResumeRateLimit, hrBulkZipRateLimit, hrCandidateImportRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrResumeZipUpload, HR_RESUME_FORM_MAX_BYTES, preserveTenantContext } from "../middleware/upload.js";
import {
  addHrResumeFile,
  addHrResumeZip,
  assertTakesHrResumeZip,
  correctHrResumeItem,
  createHrResumeBatch,
  discardHrResumeBatch,
  getHrResumeBatch,
  listHrResumeBatches,
  removeHrResumeItem,
  saveHrResumeBatch
} from "../services/hr-hiring/bulk/batches.service.js";
import { hrActorOf, isHrRouteId } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const writeLimiter = hrWriteRateLimit("hiring");
const idOf = (req: Request) => String(req.params.id);
const itemOf = (req: Request) => String(req.params.itemId);
const bodyOf = (req: Request): unknown => req.body ?? {};

/* ---------- A zip's turn ---------- */

/** Up to 50 MB stay in memory until the last file is unpacked: one zip a workspace, and this many in the process. */
export const HR_ZIPS_AT_ONCE = 3;
/** Sending slowly holds the turn no longer than this. */
export const HR_ZIP_RECEIVE_MS = 90_000;
const zipsHeld = new Set<string>();
const zipBusy = () => new AppError(503, "Another zip file is being unpacked. Try again in a minute, or upload the files themselves.", { code: "HR_DOCUMENT_BUSY" });
const zipTooLarge = () => new AppError(413, "A zip file can be at most 50 MB.", { code: "HR_RESUME_TOO_LARGE" });
const zipInvalid = () => new AppError(422, "Choose one zip file.", { code: "HR_RESUME_ZIP_INVALID" });
const zipTooSlow = () => new AppError(408, "This zip file took too long to arrive. Try again, send a smaller zip, or upload the files themselves.", { code: "HR_RESUME_ZIP_SLOW" });

/** Before a turn is taken: their own open upload, a job they may add to, the module on, and a request that can be a zip. */
const mayAddZip: RequestHandler = async (req, _res, next) => {
  if (!req.is("multipart/form-data")) throw zipInvalid();
  if (Number(req.headers["content-length"]) > HR_RESUME_ZIP_MAX_BYTES + HR_RESUME_FORM_MAX_BYTES) throw zipTooLarge();
  await assertTakesHrResumeZip(hrActorOf(req), idOf(req));
  next();
};

const takeZipTurn: RequestHandler = (_req, res, next) => {
  if (res.destroyed) return;
  const { orgId } = requireTenantContext();
  if (zipsHeld.has(orgId) || zipsHeld.size >= HR_ZIPS_AT_ONCE) {
    res.setHeader("Retry-After", String(HR_DOCUMENT_BUSY_RETRY_SECONDS));
    return next(zipBusy());
  }
  zipsHeld.add(orgId);
  let mine = true;
  // Once only: later the turn may be somebody else's.
  const giveBack = () => {
    if (mine) zipsHeld.delete(orgId);
    mine = false;
  };
  res.locals.zipTurnOver = giveBack;
  res.once("close", () => {
    if (!res.locals.zipUnpacking) giveBack();
  });
  next();
};

const parseZip = preserveTenantContext((req, res, next) => {
  let answered = false;
  const answer = (error?: unknown) => {
    if (answered) return;
    answered = true;
    clearTimeout(deadline);
    next(error);
  };
  const deadline = setTimeout(() => {
    // The connection closes with the answer, which lets go of what arrived so far.
    res.setHeader("Connection", "close");
    answer(zipTooSlow());
  }, HR_ZIP_RECEIVE_MS);
  hrResumeZipUpload.single("zip")(req, res, (error?: unknown) => {
    if (error === undefined || error === null) return answer();
    answer(error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE" ? zipTooLarge() : zipInvalid());
  });
});

async function receiveZip(req: Request, res: Response): Promise<void> {
  if (!req.file) throw zipInvalid();
  const { buffer } = req.file;
  const giveBack = res.locals.zipTurnOver as () => void;
  // From here the service lets go of it, or the catch below does.
  res.locals.zipUnpacking = true;
  try {
    const answer = await addHrResumeZip(hrActorOf(req), idOf(req), buffer, giveBack);
    res.json(answer);
  } catch (error) {
    buffer.fill(0);
    giveBack();
    throw error;
  }
}

/* ---------- Routes ---------- */

/** `receive` and `answer` are the ones of a single résumé (hr-hiring.controller.ts): the same size, admission and slots. */
export function hrResumeBatchesRouter(receive: RequestHandler[], answer: (req: Request, res: Response, work: (resume: { buffer: Buffer; originalName: string }) => Promise<unknown>) => Promise<void>): Router {
  const router = Router();
  const known = (_req: Request, _res: Response, next: (error?: unknown) => void, id: unknown) => next(isHrRouteId(id) ? undefined : new AppError(404, "This upload is finished or was removed.", { code: "HR_RESUME_BATCH_NOT_FOUND" }));
  router.param("id", known);
  router.param("itemId", known);

  router.get("/", async (req, res) => {
    nothing.parse(req.query);
    res.json(await listHrResumeBatches(hrActorOf(req)));
  });
  router.post("/", writeLimiter, async (req, res) => {
    res.json(await createHrResumeBatch(hrActorOf(req), bodyOf(req)));
  });
  router.get("/:id", async (req, res) => {
    nothing.parse(req.query);
    res.json(await getHrResumeBatch(hrActorOf(req), idOf(req)));
  });
  router.post("/:id/files", hrBulkResumeRateLimit, ...receive, async (req, res) => {
    await answer(req, res, (resume) => addHrResumeFile(hrActorOf(req), idOf(req), resume));
  });
  router.post("/:id/zip", hrBulkZipRateLimit, mayAddZip, takeZipTurn, parseZip, receiveZip);
  router.post("/:id/save", hrCandidateImportRateLimit, async (req, res) => {
    res.json(await saveHrResumeBatch(hrActorOf(req), idOf(req), bodyOf(req)));
  });
  router.post("/:id/discard", writeLimiter, async (req, res) => {
    await discardHrResumeBatch(hrActorOf(req), idOf(req), bodyOf(req));
    res.status(204).end();
  });
  router.put("/:id/items/:itemId", writeLimiter, async (req, res) => {
    res.json(await correctHrResumeItem(hrActorOf(req), idOf(req), itemOf(req), bodyOf(req)));
  });
  router.post("/:id/items/:itemId/remove", writeLimiter, async (req, res) => {
    nothing.parse(bodyOf(req));
    res.json(await removeHrResumeItem(hrActorOf(req), idOf(req), itemOf(req)));
  });
  return router;
}
