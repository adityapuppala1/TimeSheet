/**
 * WHAT: the pre-joiner routes (plan 4b Task 7; spec 3.6, C6; D3, D4, D8, D12, D15). Two routers, mounted by hrmsRouter (whose
 * router-wide requireAuth runs first); the document one BEFORE /pre-joiners, which would otherwise answer it:
 *
 *   hrPreJoinersRouter at /pre-joiners
 *     GET    /?status=&cursor=&take=                   hr:view                    listHrPreJoiners
 *     GET    /seats                                    hr:view                    getHrSeatHeadroom (before /:preJoinerId)
 *     GET    /:preJoinerId                             hr:view                    getHrPreJoiner (the only view with the personal email and phone, D2)
 *     GET    /:preJoinerId/next-code?joinDate=         hr:manage                  getHrNextEmployeeCode (a preview; reserves nothing)
 *     POST   /                                         hr:manage, write limiter   createHrPreJoiner
 *     PATCH  /:preJoinerId                             hr:manage, write limiter   updateHrPreJoiner
 *     POST   /:preJoinerId/accept                      hr:manage, write limiter   acceptHrPreJoiner (no body)
 *     POST   /:preJoinerId/withdraw                    hr:manage, write limiter   withdrawHrPreJoiner
 *     POST   /:preJoinerId/convert                     hr:manage, convert limiter convertHrPreJoiner
 *   hrPreJoinerDocumentsRouter at /pre-joiners/:preJoinerId/documents (mergeParams)
 *     GET    /?includeDeleted=                         hr:view                    listHrPreJoinerDocuments
 *     POST   /                                         hr:manage, the 3a upload chain (multipart)   uploadHrPreJoinerDocument
 *   Verify, reject, delete and download of a pre-joiner document use the existing /documents/:documentId routes (D12). The
 *   checklist start for a pre-joiner is POST /checklists { templateId, preJoinerId } (hr-checklists.controller.ts, D10).
 *
 * THE RULES (the 3a-4a HR route rules; the pieces are reused from hr-documents.controller.ts):
 *   - Gates are permission keys (requireHrAccess), never role names. A gate only gets a caller to the route: the services judge
 *     hr:manage AND hr:view (403 HR_PRE_JOINER_FORBIDDEN), the onboarding and documents modules (403 HRMS_MODULE_OFF on writes;
 *     reads stay open, 4a D12) and the record's status, on facts from the database. An ADMIN holds no hr:* key, so it reaches
 *     none of these; conversion needs no users:manage (spec C6) and creates an EMPLOYEE account only.
 *   - The actor is always req.user with req.ip ({ id, role, permissions, ip }); nothing in a body names the actor, and a body
 *     that tries (userId, actorId, createdById) is refused as an unknown key.
 *   - A :preJoinerId that is not 1-191 characters (the VARCHAR(191) id) is the SAME 404 (status, code and message) as an unknown
 *     id. It runs before any gate, so a malformed id is no oracle.
 *   - validate() discards its parse, so every body is parsed here with the STRICT shared schema and the PARSED value goes to the
 *     service, which parses again. A query is bounded here (known keys only, one short string each) and parsed exactly by the
 *     service; a route that takes no query refuses one. ANY ZodError is 422 HR_PRE_JOINER_INVALID (HR_DOCUMENT_INVALID on the
 *     document routes, the 3a answer) with the first issue's fixed message; an unknown key is always HR_UNKNOWN_KEY_MESSAGE.
 *   - Writes spend the checklist write allowance (hrWriteRateLimit("preJoiners"): the checklist allowance's bucket, 60 a minute per person per workspace); a conversion
 *     spends its own (hrPreJoinerConvertRateLimit, 10 a minute: it creates an account and sends an email); an upload spends the
 *     3a upload allowance through hrUploadChain. Every limiter sits AFTER the route's gate, so a refused caller spends none.
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache.
 *   - Errors: AppErrors pass through with their status, code and fixed message; then hrRouteErrors("hr-pre-joiners") (escaped
 *     lock contention is 409 HR_REQUEST_BUSY; anything else a generic 500 HR_INTERNAL logged by code only, never a message,
 *     which could quote a name or an email).
 *   - D15: nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts).
 */
import { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import {
  hrDocumentUploadFieldsSchema,
  hrPreJoinerConvertSchema,
  hrPreJoinerCreateSchema,
  hrPreJoinerUpdateSchema,
  hrPreJoinerWithdrawSchema,
  hrStrictObject,
  permissions
} from "@timesheet/shared";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrPreJoinerConvertRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { hrDocumentUpload } from "../middleware/upload.js";
import { recordHrRecordView } from "../services/hr-access-report/record-views.js";
import { listHrPreJoinerDocuments, uploadHrPreJoinerDocument } from "../services/hr-documents/document.service.js";
import { getHrNextEmployeeCode } from "../services/hr-organisation/number-series.service.js";
import { convertHrPreJoiner } from "../services/hr-pre-joiners/pre-joiner-convert.js";
import { hrPreJoinerNotFound } from "../services/hr-pre-joiners/pre-joiner-lock.js";
import { acceptHrPreJoiner, createHrPreJoiner, updateHrPreJoiner, withdrawHrPreJoiner } from "../services/hr-pre-joiners/pre-joiner.service.js";
import { getHrPreJoiner, getHrSeatHeadroom, listHrPreJoiners } from "../services/hr-pre-joiners/pre-joiner-views.js";
import { assertHrmsModuleEnabled } from "../services/hrms-settings.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, hrUploadChain, isHrRouteId, runHrUpload } from "./hr-documents.controller.js";

const ROUTE_TAG = "hr-pre-joiners";
/** HrPreJoiner.id is VARCHAR(191). */
const ID_MAX = 191;

/* ------------------------------------------------------------------ *
 * Queries: bounded here, parsed exactly by the services
 * ------------------------------------------------------------------ */

/** A query value: one short string (a repeated key is an array, a bracketed one an object: both refused). */
const QUERY_MESSAGE = "Check the filters and try again.";
const queryValue = z.string(QUERY_MESSAGE).max(ID_MAX, QUERY_MESSAGE).optional();
const noQuery = hrStrictObject({});
const noBody = hrStrictObject({});
const listQuery = hrStrictObject({ status: queryValue, cursor: queryValue, take: queryValue });
const nextCodeQuery = hrStrictObject({ joinDate: queryValue });
const documentsQuery = hrStrictObject({ includeDeleted: z.enum(["true", "false"], "Choose whether to include deleted documents.").optional() });

/** No body at all reads as {} (the strict schemas then say what is missing). */
const bodyOf = (req: Request): unknown => req.body ?? {};
/** The route id, already checked by the param check below (isHrRouteId). */
const preJoinerIdOf = (req: Request) => String(req.params.preJoinerId);

const views = requireHrAccess(permissions.HR_VIEW);
const manages = requireHrAccess(permissions.HR_MANAGE);
/** The checklist write allowance, spent by every pre-joiner write but conversion; always after the gate. */
const writeLimiter = hrWriteRateLimit("preJoiners");
const uploadChain = hrUploadChain(hrDocumentUpload);

/* ----------------------------- /pre-joiners ----------------------------- */

export const hrPreJoinersRouter = Router();
hrPreJoinersRouter.use(hrNoStore, hrSignedIn);
hrPreJoinersRouter.param("preJoinerId", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : hrPreJoinerNotFound());
});

hrPreJoinersRouter.get("/", views, async (req, res) => {
  const query = listQuery.parse(req.query);
  res.json(await listHrPreJoiners(hrActorOf(req), query));
});

// Before /:preJoinerId, which would otherwise answer it.
hrPreJoinersRouter.get("/seats", views, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrSeatHeadroom(hrActorOf(req)));
});

hrPreJoinersRouter.get("/:preJoinerId", views, async (req, res) => {
  noQuery.parse(req.query);
  const view = await getHrPreJoiner(hrActorOf(req), preJoinerIdOf(req));
  await recordHrRecordView(hrActorOf(req), { area: "pre_joiner", preJoinerId: view.id });
  res.json(view);
});

hrPreJoinersRouter.get("/:preJoinerId/next-code", manages, async (req, res) => {
  const { joinDate } = nextCodeQuery.parse(req.query);
  res.json(await getHrNextEmployeeCode(hrActorOf(req), preJoinerIdOf(req), joinDate));
});

hrPreJoinersRouter.post("/", manages, writeLimiter, async (req, res) => {
  const body = hrPreJoinerCreateSchema.parse(bodyOf(req));
  res.json(await createHrPreJoiner(hrActorOf(req), body));
});

hrPreJoinersRouter.patch("/:preJoinerId", manages, writeLimiter, async (req, res) => {
  const body = hrPreJoinerUpdateSchema.parse(bodyOf(req));
  res.json(await updateHrPreJoiner(hrActorOf(req), preJoinerIdOf(req), body));
});

hrPreJoinersRouter.post("/:preJoinerId/accept", manages, writeLimiter, async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await acceptHrPreJoiner(hrActorOf(req), preJoinerIdOf(req)));
});

hrPreJoinersRouter.post("/:preJoinerId/withdraw", manages, writeLimiter, async (req, res) => {
  const body = hrPreJoinerWithdrawSchema.parse(bodyOf(req));
  res.json(await withdrawHrPreJoiner(hrActorOf(req), preJoinerIdOf(req), body));
});

hrPreJoinersRouter.post("/:preJoinerId/convert", manages, hrPreJoinerConvertRateLimit, async (req, res) => {
  const body = hrPreJoinerConvertSchema.parse(bodyOf(req));
  res.json(await convertHrPreJoiner(hrActorOf(req), preJoinerIdOf(req), body));
});

hrPreJoinersRouter.use(hrFormErrors("HR_PRE_JOINER_INVALID"), hrRouteErrors(ROUTE_TAG));

/* ---------------------- /pre-joiners/:preJoinerId/documents ---------------------- */

export const hrPreJoinerDocumentsRouter = Router({ mergeParams: true });
hrPreJoinerDocumentsRouter.use(hrNoStore, hrSignedIn);

// A param of the mount path (mergeParams), so router.param never sees it: checked here, before any gate.
const checkPreJoiner: RequestHandler = (req, _res, next) => {
  next(isHrRouteId(req.params.preJoinerId) ? undefined : hrPreJoinerNotFound());
};
hrPreJoinerDocumentsRouter.use(checkPreJoiner);

hrPreJoinerDocumentsRouter.get("/", views, async (req, res) => {
  const query = documentsQuery.parse(req.query);
  res.json(await listHrPreJoinerDocuments(hrActorOf(req), preJoinerIdOf(req), query));
});

/** The service checks again; this only spares an onboarding-off workspace the parse of a body (Task 7 review NIT 1). */
const requireOnboardingModule: RequestHandler = async (_req, _res, next) => {
  await assertHrmsModuleEnabled("onboarding");
  next();
};

hrPreJoinerDocumentsRouter.post("/", manages, requireOnboardingModule, ...uploadChain, async (req, res) => {
  await runHrUpload(
    req,
    res,
    (raw) => hrDocumentUploadFieldsSchema.parse(raw),
    (upload) => uploadHrPreJoinerDocument(hrActorOf(req), preJoinerIdOf(req), upload)
  );
});

hrPreJoinerDocumentsRouter.use(hrFormErrors("HR_DOCUMENT_INVALID"), hrRouteErrors(ROUTE_TAG));
