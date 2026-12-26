/**
 * Private reports (programme phase 7 D13 to D21), mounted at /api/hr/private-cases by hrmsRouter before /people. No permission key opens
 * anything here: the person who raised a report and its readers on the committee, and nobody else (services/hr-private-cases/).
 *
 *   GET  /                                    what the caller may see; POST / sends a report (multipart)
 *   POST /people                              a name search for the form; a POST, so no name stands in a server log
 *   POST /unlock                              a member confirms that a reset sign-in is back with its owner
 *   GET  /:id, /:id/files/:fileId             each opening is written to the report's own log first
 *   POST /:id/replies (multipart), /start, /close, /reopen, /let-in, /resend; PUT /:id/about, /:id/progress
 *
 * Refusals carry a code and fixed words. Request telemetry skips this prefix and logged addresses lose everything after it, so nothing
 * outside the report says that somebody used it. The rate limits are the ones of HR cases, for the same reason.
 */
import { Router, type Request } from "express";
import { hrStrictObject } from "@timesheet/shared";
import { hrSupportDownloadRateLimit, hrSupportSearchRateLimit, hrSupportUploadRateLimit, hrSupportWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { privateNotFound } from "../services/hr-private-cases/records.js";
import {
  closePrivateReport,
  getPrivateHome,
  getPrivateReport,
  letIntoPrivateReport,
  openPrivateFile,
  raisePrivateReport,
  reopenPrivateReport,
  replyPrivateReport,
  resendPrivateReport,
  searchPrivatePeople,
  setPrivateAbout,
  setPrivateProgress,
  startPrivateReport,
  unlockPrivatePages
} from "../services/hr-private-cases/reports.service.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

export const hrPrivateCasesRouter = Router();
hrPrivateCasesRouter.use(hrNoStore, hrSignedIn, hrSupportPeopleOnly);

for (const param of ["id", "fileId"]) {
  hrPrivateCasesRouter.param(param, (_req, _res, next, id: unknown) => {
    next(isHrRouteId(id) ? undefined : privateNotFound());
  });
}

hrPrivateCasesRouter.get("/", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getPrivateHome(hrActorOf(req)));
});
hrPrivateCasesRouter.post("/", hrSupportUploadRateLimit, ...receiveHrFiles("files"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => raisePrivateReport(hrActorOf(req), hrFormOf(req), files));
});

// Fixed paths before /:id.
hrPrivateCasesRouter.post("/people", hrSupportSearchRateLimit, async (req, res) => {
  res.json(await searchPrivatePeople(hrActorOf(req), bodyOf(req)));
});
hrPrivateCasesRouter.post("/unlock", hrSupportWriteRateLimit, async (req, res) => {
  await unlockPrivatePages(hrActorOf(req), bodyOf(req));
  res.status(204).end();
});

hrPrivateCasesRouter.head("/:id", hrRefuseHead);
hrPrivateCasesRouter.get("/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getPrivateReport(hrActorOf(req), idOf(req)));
});
hrPrivateCasesRouter.head("/:id/files/:fileId", hrRefuseHead);
hrPrivateCasesRouter.get("/:id/files/:fileId", hrSupportDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { bytes, mime, name } = await openPrivateFile(hrActorOf(req), idOf(req), String(req.params.fileId));
  sendHrDocument(res, bytes, mime, name);
});
hrPrivateCasesRouter.post("/:id/replies", hrSupportUploadRateLimit, ...receiveHrFiles("files"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => replyPrivateReport(hrActorOf(req), idOf(req), hrFormOf(req), files));
});

const CHANGES = [
  ["post", "start", startPrivateReport],
  ["post", "close", closePrivateReport],
  ["post", "reopen", reopenPrivateReport],
  ["post", "let-in", letIntoPrivateReport],
  ["post", "resend", resendPrivateReport],
  ["put", "about", setPrivateAbout],
  ["put", "progress", setPrivateProgress]
] as const;
for (const [method, path, run] of CHANGES) {
  hrPrivateCasesRouter[method](`/:id/${path}`, hrSupportWriteRateLimit, async (req, res) => {
    res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}

hrPrivateCasesRouter.use(hrFormErrors("HR_CASE_INVALID"), hrRouteErrors("hr-help"));
