/**
 * WHAT: the company policy library routes (plan 3b Task 6; spec 3.5, section 7; D4, D7, D8, D17). Four routers, mounted
 * by hrmsRouter (whose router-wide requireAuth runs first); the two person-scoped ones BEFORE /profile and /people:
 *
 *   hrPoliciesRouter at /policies
 *     GET    /?includeArchived=                         hr:view or hr:config listHrPolicies
 *     POST   /                                          hr:config            createHrPolicy
 *     GET    /scope-options                             hr:config            hrPolicyScopeOptions (D17; before /:policyId)
 *     GET    /:policyId                                 hr:view or hr:config getHrPolicy
 *     PATCH  /:policyId                                 hr:config            updateHrPolicy
 *     POST   /:policyId/archive                         hr:config            setHrPolicyArchived
 *     POST   /:policyId/versions                        hr:config, upload limiter, multipart   publishHrPolicyVersion
 *     GET    /:policyId/people?status=&cursor=&take=    hr:view              listHrPolicyPeople
 *     HEAD   /:policyId/versions/:versionId/download    405, Allow: GET (never the GET handler)
 *     GET    /:policyId/versions/:versionId/download    signed in, download limiter   downloadHrPolicyVersion
 *     POST   /:policyId/acknowledge                     signed in, download limiter   acknowledgeHrPolicy
 *   hrPrivacyNoticeRouter at /privacy-notice
 *     GET    /                                          hr:view or hr:config getHrPrivacyNoticeAdmin
 *     POST   /versions                                  hr:config            publishHrPrivacyNotice
 *   hrMyPoliciesRouter at /profile/me/policies
 *     GET    /                                          signed in            listMyHrPolicies (the caller's own)
 *   hrPersonPoliciesRouter at /people/:userId/policies (mergeParams)
 *     GET    /                                          hr:view              listPersonHrPolicies
 *
 * THE RULES (the 3a document routes' rules, hr-documents.controller.ts, whose pieces this file reuses):
 *   - Gates are permission keys (requireHrAccess), never role names. A gate only gets a caller to the route: the services
 *     judge hr:config, hr:view, the module, who a policy applies to and visibleHrSubject again on facts from the database.
 *     No module gate on reads, the download or acceptance here: the services answer 403 HRMS_* themselves (D8). The
 *     version upload alone checks the documents module before parsing (hrUploadChain), as the 3a uploads do.
 *   - The subject of /profile/me/policies and of an acceptance is req.user.id; nothing in a body names a person. An
 *     acceptance carries req.ip as the evidence IP (D7); no route serves that IP back.
 *   - A :policyId or :versionId that is not a UUID is the SAME 404 (status, code and message) as an unknown policy,
 *     HR_POLICY_NOT_FOUND; a :userId that is not a UUID is HR_PERSON_NOT_FOUND (plan 2).
 *   - Each limiter is mounted AFTER the route's gate (a refused caller spends none): the 3a download allowance on the
 *     download, the 3a upload allowance, admission and running slot on the version upload (one bucket per person for
 *     documents and policy files alike).
 *   - The version upload is multipart only and is parsed by hrPolicyVersionUpload (memoryStorage; the 3a file limits,
 *     plus room for the change note, which the 3a 64-byte field limit would refuse). Every multer refusal is the 3a
 *     fixed answer (413 HR_DOCUMENT_TOO_LARGE, 422 HR_DOCUMENT_ONE_FILE / HR_DOCUMENT_FORM_INVALID / HR_DOCUMENT_NO_FILE).
 *   - validate() discards its parse, so every body and multipart field set is parsed here with the STRICT shared schema
 *     and the PARSED value goes to the service, which parses again; a query the service reads is handed to it as it came
 *     (its strict schema parses it); a route that takes no query or body refuses one. ANY ZodError on these routes is
 *     422 HR_POLICY_INVALID with the first issue's fixed message (an unknown key is always HR_UNKNOWN_KEY_MESSAGE).
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache.
 *   - The download is the 3a D13 response exactly (sendHrDocument): the stored sniffed type, attachment with the
 *     generated name, nosniff, CSP sandbox, no-store, no ETag; the plaintext is wiped once handed off. HEAD is 405.
 *   - Errors: AppErrors pass through; then hrRouteErrors("hr-policies") (escaped lock contention is 409 HR_REQUEST_BUSY;
 *     anything else a generic 500 HR_INTERNAL logged by code only).
 *   - D18: nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts).
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrPolicyAcceptSchema, hrPolicyArchiveSchema, hrPolicyInputSchema, hrPolicyVersionFieldsSchema, hrPrivacyNoticeInputSchema, hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireAnyHrAccess, requireHrAccess } from "../middleware/hr-access.js";
import { hrDocumentDownloadRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { hrPolicyVersionUpload } from "../middleware/upload.js";
import { listMyHrPolicies, acknowledgeHrPolicy, listPersonHrPolicies } from "../services/hr-policy-library/acknowledgement.service.js";
import {
  createHrPolicy,
  downloadHrPolicyVersion,
  getHrPolicy,
  hrPolicyNotFound,
  hrPolicyScopeOptions,
  listHrPolicies,
  listHrPolicyPeople,
  publishHrPolicyVersion,
  setHrPolicyArchived,
  updateHrPolicy
} from "../services/hr-policy-library/policy.service.js";
import { getHrPrivacyNoticeAdmin, publishHrPrivacyNotice } from "../services/hr-policy-library/privacy-notice.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, hrUploadChain, runHrUpload, sendHrDocument } from "./hr-documents.controller.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTE_TAG = "hr-policies";

const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

const noQuery = hrStrictObject({});

/** No body at all reads as {} (the strict schemas then say what is missing). */
const bodyOf = (req: Request): unknown => req.body ?? {};
/** The route ids, already checked to look like a UUID by the param handlers below. */
const policyIdOf = (req: Request) => String(req.params.policyId);
const versionIdOf = (req: Request) => String(req.params.versionId);

/** The library, one policy and the privacy notice: hr:view or hr:config, as the services allow. The people lists (names) stay hr:view. */
const readsLibrary = requireAnyHrAccess(permissions.HR_VIEW, permissions.HR_CONFIG);

const errorTail = [hrFormErrors("HR_POLICY_INVALID"), hrRouteErrors(ROUTE_TAG)];
const uploadChain = hrUploadChain(hrPolicyVersionUpload);

/** A route param that must look like a UUID, else `notFound` (the same answer as an unknown id). */
const uuidParam =
  (notFound: () => AppError) =>
  (_req: Request, _res: unknown, next: (error?: unknown) => void, id: unknown): void => {
    next(typeof id === "string" && UUID.test(id) ? undefined : notFound());
  };

/* ------------------------------- /policies ------------------------------ */

export const hrPoliciesRouter = Router();
hrPoliciesRouter.use(hrNoStore, hrSignedIn);
hrPoliciesRouter.param("policyId", uuidParam(hrPolicyNotFound));
hrPoliciesRouter.param("versionId", uuidParam(hrPolicyNotFound));

hrPoliciesRouter.get("/", readsLibrary, async (req, res) => {
  res.json(await listHrPolicies(hrActorOf(req), req.query));
});

hrPoliciesRouter.post("/", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  const body = hrPolicyInputSchema.parse(bodyOf(req));
  res.json(await createHrPolicy(hrActorOf(req), body));
});

// Before /:policyId, which would otherwise answer it (as a malformed id).
hrPoliciesRouter.get("/scope-options", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  noQuery.parse(req.query);
  res.json(await hrPolicyScopeOptions(hrActorOf(req)));
});

hrPoliciesRouter.get("/:policyId", readsLibrary, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrPolicy(hrActorOf(req), policyIdOf(req)));
});

hrPoliciesRouter.patch("/:policyId", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  const body = hrPolicyInputSchema.parse(bodyOf(req));
  res.json(await updateHrPolicy(hrActorOf(req), policyIdOf(req), body));
});

hrPoliciesRouter.post("/:policyId/archive", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  const body = hrPolicyArchiveSchema.parse(bodyOf(req));
  res.json(await setHrPolicyArchived(hrActorOf(req), policyIdOf(req), body));
});

hrPoliciesRouter.post("/:policyId/versions", requireHrAccess(permissions.HR_CONFIG), ...uploadChain, async (req, res) => {
  await runHrUpload(
    req,
    res,
    (raw) => hrPolicyVersionFieldsSchema.parse(raw),
    (upload) => publishHrPolicyVersion(hrActorOf(req), policyIdOf(req), upload)
  );
});

hrPoliciesRouter.get("/:policyId/people", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  res.json(await listHrPolicyPeople(hrActorOf(req), policyIdOf(req), req.query));
});

hrPoliciesRouter.head("/:policyId/versions/:versionId/download", hrRefuseHead);

// Signed in only: the service answers hr:view (any version) or "applies to you, current, not archived" (else 404).
hrPoliciesRouter.get("/:policyId/versions/:versionId/download", hrDocumentDownloadRateLimit, async (req, res) => {
  noQuery.parse(req.query);
  const { bytes, mime, fileName } = await downloadHrPolicyVersion(hrActorOf(req), policyIdOf(req), versionIdOf(req));
  sendHrDocument(res, bytes, mime, fileName);
});

// Signed in only: the acceptance is the caller's own (req.user.id, req.ip); the body names the version read, nothing else.
// The 3a download allowance (60 a minute per person per workspace, shared with opening files): accepting follows opening the
// policy, and a script hammering accept writes no more than a person reading.
hrPoliciesRouter.post("/:policyId/acknowledge", hrDocumentDownloadRateLimit, async (req, res) => {
  const body = hrPolicyAcceptSchema.parse(bodyOf(req));
  res.json(await acknowledgeHrPolicy(hrActorOf(req), policyIdOf(req), body));
});

hrPoliciesRouter.use(...errorTail);

/* ---------------------------- /privacy-notice --------------------------- */

export const hrPrivacyNoticeRouter = Router();
hrPrivacyNoticeRouter.use(hrNoStore, hrSignedIn);

hrPrivacyNoticeRouter.get("/", readsLibrary, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrPrivacyNoticeAdmin(hrActorOf(req)));
});

hrPrivacyNoticeRouter.post("/versions", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  const body = hrPrivacyNoticeInputSchema.parse(bodyOf(req));
  res.json(await publishHrPrivacyNotice(hrActorOf(req), body));
});

hrPrivacyNoticeRouter.use(...errorTail);

/* ------------------------- /profile/me/policies ------------------------- */

export const hrMyPoliciesRouter = Router();
hrMyPoliciesRouter.use(hrNoStore, hrSignedIn);

hrMyPoliciesRouter.get("/", async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listMyHrPolicies(hrActorOf(req)));
});

hrMyPoliciesRouter.use(...errorTail);

/* ------------------------ /people/:userId/policies ---------------------- */

export const hrPersonPoliciesRouter = Router({ mergeParams: true });
hrPersonPoliciesRouter.use(hrNoStore, hrSignedIn);

// A param of the mount path (mergeParams), so router.param never sees it: checked here, before any gate.
const checkPerson: RequestHandler = (req, _res, next) => {
  const id: unknown = req.params.userId;
  next(typeof id === "string" && UUID.test(id) ? undefined : personNotFound());
};
hrPersonPoliciesRouter.use(checkPerson);

hrPersonPoliciesRouter.get("/", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listPersonHrPolicies(hrActorOf(req), String(req.params.userId)));
});

hrPersonPoliciesRouter.use(...errorTail);
