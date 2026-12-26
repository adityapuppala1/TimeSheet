/**
 * HR help (programme phase 7), mounted at /api/hr/help by hrmsRouter before /people. Open to every signed-in person: the services decide
 * by relation to the case (services/hr-helpdesk/access.ts), and a case somebody may not see is the 404 of an unknown one.
 *
 *   GET    /access, /options, /my-cases, /cases (desk), /numbers (desk), /cases/:id, /cases/:id/files/:fileId (the file)
 *   GET, PUT /settings                                     PUT super admin; GET hr:config or hr:view
 *   POST   /ask (AI), /suggest-category (AI), /cases (multipart)
 *   POST   /cases/:id/replies (multipart), /resolve, /close, /reopen, /draft-reply (AI); PATCH /cases/:id; PUT /cases/:id/rating
 *   GET    /committee                                      hr:config, and the members
 *   POST   /committee; PATCH, DELETE /committee/:memberId; PUT /committee/settings       super admin
 *
 * Private reports have their own router (hr-private-cases.controller.ts); nothing here reads one.
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireAnyHrAccess, requireHrReachSettings, requireHrSettings } from "../middleware/hr-access.js";
import { hrSupportAiRateLimit, hrSupportDownloadRateLimit, hrSupportUploadRateLimit, hrSupportWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import type { HrHiringActor } from "../services/hr-approval-requests/approval-requests.service.js";
import { askHrPolicies, draftHrCaseReply, suggestHrCaseCategory } from "../services/hr-helpdesk/case-ai.js";
import { getHrCaseNumbers } from "../services/hr-helpdesk/case-numbers.js";
import { getHrCase, listHrCases, listMyHrCases } from "../services/hr-helpdesk/case-views.js";
import { closeHrCase, getHrHelpAccess, getHrHelpOptions, openHrCaseFile, raiseHrCase, rateHrCase, reopenHrCase, replyHrCase, resolveHrCase, updateHrCase } from "../services/hr-helpdesk/cases.service.js";
import { getHrHelpdeskSettingsView, saveHrHelpdeskSettings } from "../services/hr-helpdesk/settings.js";
import { addCommitteeMember, getCommitteeSettings, removeCommitteeMember, savePrivateSettings, updateCommitteeMember } from "../services/hr-private-cases/committee.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { tellWhoLostTheirReaders } from "../services/hr-support/ticks.js";
import { assertHrmsModuleEnabled } from "../services/hrms-settings.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const memberIdOf = (req: Request) => String(req.params.memberId);

export const hrHelpRouter = Router();
hrHelpRouter.use(hrNoStore, hrSignedIn);
/** After a permission gate, so that one refuses before anything is read. */
const people = hrSupportPeopleOnly;

/** An id no row can have is the 404 of its kind before any read. */
const known =
  (message: string, code: string) =>
  (_req: Request, _res: unknown, next: (error?: unknown) => void, id: unknown): void =>
    next(isHrRouteId(id) ? undefined : new AppError(404, message, { code }));
hrHelpRouter.param("id", known("This case was not found.", "HR_CASE_NOT_FOUND"));
hrHelpRouter.param("fileId", known("This case was not found.", "HR_CASE_NOT_FOUND"));
hrHelpRouter.param("memberId", known("This committee member was not found.", "HR_COMMITTEE_NOT_FOUND"));

/** Reads without a query of their own. */
type Read = (actor: HrHiringActor) => Promise<unknown>;
const READS: ReadonlyArray<[string, RequestHandler[], Read]> = [
  ["/access", [people], getHrHelpAccess],
  ["/options", [people], getHrHelpOptions],
  ["/settings", [requireAnyHrAccess(permissions.HR_VIEW, permissions.HR_CONFIG), people], getHrHelpdeskSettingsView],
  ["/committee", [people], getCommitteeSettings]
];
for (const [path, gates, read] of READS) {
  hrHelpRouter.get(path, ...gates, async (req, res) => {
    nothing.parse(req.query);
    res.json(await read(hrActorOf(req)));
  });
}

const settingsOnly: RequestHandler[] = [requireHrSettings, people];
/** Who reads private reports is a super admin's to decide: an HR Admin keeps the dates and the keeping period only. */
const membersOnly: RequestHandler[] = [requireHrReachSettings, people];

hrHelpRouter.put("/settings", ...settingsOnly, hrSupportWriteRateLimit, async (req, res) => {
  res.json(await saveHrHelpdeskSettings(hrActorOf(req), bodyOf(req)));
});

/* ---------- The committee ---------- */

hrHelpRouter.post("/committee", ...membersOnly, hrSupportWriteRateLimit, async (req, res) => {
  res.json(await addCommitteeMember(hrActorOf(req), bodyOf(req)));
});
hrHelpRouter.put("/committee/settings", ...settingsOnly, hrSupportWriteRateLimit, async (req, res) => {
  res.json(await savePrivateSettings(hrActorOf(req), bodyOf(req)));
});
hrHelpRouter.patch("/committee/:memberId", ...membersOnly, hrSupportWriteRateLimit, async (req, res) => {
  res.json(await updateCommitteeMember(hrActorOf(req), memberIdOf(req), bodyOf(req)));
  tellWhoLostTheirReaders();
});
hrHelpRouter.delete("/committee/:memberId", ...membersOnly, hrSupportWriteRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await removeCommitteeMember(hrActorOf(req), memberIdOf(req)));
  tellWhoLostTheirReaders();
});

/* ---------- Everything below is by relation, in the services ---------- */

hrHelpRouter.use(people);

hrHelpRouter.post("/ask", hrSupportAiRateLimit, async (req, res) => {
  res.json(await askHrPolicies(hrActorOf(req), bodyOf(req)));
});
hrHelpRouter.post("/suggest-category", hrSupportAiRateLimit, async (req, res) => {
  res.json(await suggestHrCaseCategory(hrActorOf(req), bodyOf(req)));
});

/* ---------- Cases ---------- */

hrHelpRouter.get("/my-cases", async (req, res) => {
  res.json(await listMyHrCases(hrActorOf(req), req.query));
});
hrHelpRouter.get("/cases", async (req, res) => {
  res.json(await listHrCases(hrActorOf(req), req.query));
});
hrHelpRouter.get("/numbers", async (req, res) => {
  res.json(await getHrCaseNumbers(hrActorOf(req), req.query));
});

/** The service checks the module again; this spares the parse of a body. */
const helpdeskOn: RequestHandler = async (_req, _res, next) => {
  await assertHrmsModuleEnabled("helpdesk");
  next();
};
hrHelpRouter.post("/cases", hrSupportUploadRateLimit, helpdeskOn, ...receiveHrFiles("files"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => raiseHrCase(hrActorOf(req), hrFormOf(req), files));
});
hrHelpRouter.post("/cases/:id/replies", hrSupportUploadRateLimit, ...receiveHrFiles("files"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => replyHrCase(hrActorOf(req), idOf(req), hrFormOf(req), files));
});

// Opening a case marks it read, so a HEAD must not.
hrHelpRouter.head("/cases/:id", hrRefuseHead);
hrHelpRouter.get("/cases/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrCase(hrActorOf(req), idOf(req)));
});
hrHelpRouter.head("/cases/:id/files/:fileId", hrRefuseHead);
hrHelpRouter.get("/cases/:id/files/:fileId", hrSupportDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { bytes, mime, name } = await openHrCaseFile(hrActorOf(req), idOf(req), String(req.params.fileId));
  sendHrDocument(res, bytes, mime, name);
});

type Change = (actor: HrHiringActor, id: string, body: unknown) => Promise<unknown>;
const CHANGES: ReadonlyArray<["post" | "put" | "patch", string, Change]> = [
  ["patch", "/cases/:id", updateHrCase],
  ["post", "/cases/:id/resolve", resolveHrCase],
  ["post", "/cases/:id/close", closeHrCase],
  ["post", "/cases/:id/reopen", reopenHrCase],
  ["put", "/cases/:id/rating", rateHrCase]
];
for (const [method, path, run] of CHANGES) {
  hrHelpRouter[method](path, hrSupportWriteRateLimit, async (req, res) => {
    res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}
hrHelpRouter.post("/cases/:id/draft-reply", hrSupportAiRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await draftHrCaseReply(hrActorOf(req), idOf(req)));
});

hrHelpRouter.use(hrFormErrors("HR_CASE_INVALID"), hrRouteErrors("hr-help"));
