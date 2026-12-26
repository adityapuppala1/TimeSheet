/**
 * WHAT: the HR profile routes (plan 2 Task 5; spec 3.4, 3.11, section 7): My HR profile under
 * /api/hr/profile, and HR's People directory and person profile under /api/hr/people. Mounted by
 * hrmsRouter, whose router-wide requireAuth runs first.
 *
 *   GET   /profile/me                        signed in          getHrProfileView(actor, actor.id)
 *   PATCH /profile/me                        signed in          updateHrProfile(actor, actor.id, body)
 *   POST  /profile/me/reveal                 signed in, reveal  revealHrProfileField(actor, actor.id, body)
 *   POST  /profile/me/requests               signed in          requestHrProfileChange(actor, actor.id, body)
 *   GET   /profile/me/requests               signed in          listSubjectHrChanges(actor, actor.id, [PROFILE_SENSITIVE])
 *   GET   /people?search=&cursor=&take=&includeInactive=   hr:view   listHrDirectory
 *   GET   /people/:userId/profile            hr:view            getHrProfileView
 *   PATCH /people/:userId/profile            hr:manage          updateHrProfile
 *   POST  /people/:userId/profile/reveal     hr:sensitive:view, reveal   revealHrProfileField
 *   POST  /people/:userId/profile/requests   hr:manage          requestHrProfileChange
 *   GET   /people/:userId/profile/requests   hr:view            listSubjectHrChanges(actor, userId, [PROFILE_SENSITIVE])
 *
 * THE RULES:
 *   - /profile/me is the caller's own record: no hr:* key is needed (an ADMIN, who holds none, still
 *     has an HR record of their own, S8). The subject is req.user.id; nothing in a body names a
 *     person, and the services compare canonical ids from the database (1b B1).
 *   - /people needs a permission key (requireHrAccess), never a role name. The gate only gets a caller
 *     to the route: the services judge the owner, hr:manage, hr:sensitive:view and notice-period rules
 *     again on facts read from the database.
 *   - :userId must look like a UUID, else the same 404 HR_PERSON_NOT_FOUND as "no such person"; it is
 *     passed as typed and the services canonicalise it.
 *   - "reveal" is the ONE reveal allowance shared with the approvals reveal (per user per workspace,
 *     middleware/hr-reveal-rate-limit.ts), mounted after the gate so a refused caller spends none.
 *     A reveal is a POST because it writes an audit row (hr.profile_revealed, never the value).
 *   - No module gate here (1b D9): reads, reveal and the subject's list keep working with People (HR)
 *     off or downgraded; the write services answer 403 HRMS_* themselves.
 *   - validate() discards its parse, so every body and query is parsed here with a STRICT zod schema
 *     (unknown keys refused) and the PARSED value goes to the service, which parses again. The
 *     schemas' messages are fixed texts that never quote an input (a full Aadhaar number included).
 *   - Every response, refusals included, is Cache-Control: no-store: masked values are still
 *     HR-confidential, and a reveal carries a real value.
 *   - A view's `can.*` flags follow the route family: /profile/me passes "self" (owner rights),
 *     /people passes "hr" (no owner shortcut, only the caller's hr:* keys), so HR opening their own
 *     row under /people is never offered an action these gates would refuse.
 *   - Every view served here comes from the services, which never carry the checker's flag (that is
 *     for hr:approve holders, in the approvals inbox); no route adds it.
 *   - Errors: hrRouteErrors("hr-profile") (AppErrors and 422s pass through; escaped lock contention
 *     is 409 HR_REQUEST_BUSY; anything else a generic 500 HR_INTERNAL logged by code only).
 */
import { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import { hrProfileSensitiveFields, hrProfileUpdateSchema, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrRevealRateLimit } from "../middleware/hr-reveal-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { recordHrRecordView } from "../services/hr-access-report/record-views.js";
import { listSubjectHrChanges } from "../services/hr-change/hr-change.service.js";
import type { HrActor } from "../services/hr-change/registry.js";
import { parseHrProfileRequest, requestHrProfileChange } from "../services/hr-profile/profile-request.service.js";
import { getHrProfileView, listHrDirectory, revealHrProfileField, updateHrProfile } from "../services/hr-profile/profile.service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIRECTORY_TAKE_MAX = 50;
const SEARCH_MAX = 100;
/** What a subject sees on a profile page: changes to it (plan 2 D5), those given before joining included. */
const PROFILE_KINDS = ["PROFILE_SENSITIVE", "JOINING_DETAILS"] as const;
/** Their own list adds what they asked about their documents, so Cancel stays in reach when HR has replaced or deleted the document since. */
const OWN_KINDS = [...PROFILE_KINDS, "DOCUMENT_CHANGE"] as const;

const revealBody = z.strictObject({ field: z.enum(hrProfileSensitiveFields, "Choose a field to show.") });
/** Query values stay strings (the service reads them as text); a repeated key arrives as an array and is refused. */
const directoryQuery = z.strictObject({
  search: z.string().max(SEARCH_MAX, `Search must be at most ${SEARCH_MAX} characters.`).optional(),
  cursor: z.string().regex(UUID, "cursor must be a person id.").optional(),
  take: z
    .string()
    .regex(/^\d{1,2}$/, "take must be a number from 1 to 50.")
    .refine((t) => Number(t) >= 1 && Number(t) <= DIRECTORY_TAKE_MAX, "take must be a number from 1 to 50.")
    .optional(),
  includeInactive: z.enum(["true", "false"], "includeInactive must be true or false.").optional()
});

function actorOf(req: Request): HrActor {
  const user = req.user!;
  return { id: user.id, role: user.role, permissions: user.permissions ?? [], deniedModules: user.deniedModules, ip: req.ip };
}

/** The caller's own id: the subject of every /profile/me route. */
function selfOf(req: Request): string {
  return req.user!.id;
}

/** The route's person id, already checked to look like a UUID by the "userId" param handler. */
function personOf(req: Request): string {
  return String(req.params.userId);
}

/** No body at all reads as {} (the strict schemas then say what is missing). */
function bodyOf(req: Request): unknown {
  return req.body ?? {};
}

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  next();
};

/** Defence in depth: hrmsRouter runs requireAuth first, but these routers must never answer without a user. */
const signedIn: RequestHandler = (req, _res, next) => {
  next(req.user ? undefined : new AppError(401, "Authentication required"));
};

/* ------------------------------ /profile ------------------------------ */

export const hrProfileRouter = Router();
hrProfileRouter.use(noStore, signedIn);

hrProfileRouter.get("/me", async (req, res) => {
  res.json(await getHrProfileView(actorOf(req), selfOf(req), "self"));
});

hrProfileRouter.patch("/me", async (req, res) => {
  const body = hrProfileUpdateSchema.parse(bodyOf(req));
  res.json(await updateHrProfile(actorOf(req), selfOf(req), body, "self"));
});

hrProfileRouter.post("/me/reveal", hrRevealRateLimit, async (req, res) => {
  const body = revealBody.parse(bodyOf(req));
  res.json(await revealHrProfileField(actorOf(req), selfOf(req), body));
});

hrProfileRouter.post("/me/requests", async (req, res) => {
  const body = parseHrProfileRequest(bodyOf(req));
  res.json(await requestHrProfileChange(actorOf(req), selfOf(req), body));
});

hrProfileRouter.get("/me/requests", async (req, res) => {
  res.json(await listSubjectHrChanges(actorOf(req), selfOf(req), OWN_KINDS));
});

hrProfileRouter.use(hrRouteErrors("hr-profile"));

/* ------------------------------ /people ------------------------------- */

export const hrPeopleRouter = Router();
hrPeopleRouter.use(noStore, signedIn);

hrPeopleRouter.param("userId", (_req, _res, next, id: unknown) => {
  next(typeof id === "string" && UUID.test(id) ? undefined : new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" }));
});

hrPeopleRouter.get("/", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  const query = directoryQuery.parse(req.query);
  res.json(await listHrDirectory(actorOf(req), query));
});

hrPeopleRouter.get("/:userId/profile", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  const view = await getHrProfileView(actorOf(req), personOf(req), "hr");
  await recordHrRecordView(actorOf(req), { area: "profile", subjectUserId: view.userId });
  res.json(view);
});

hrPeopleRouter.patch("/:userId/profile", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  const body = hrProfileUpdateSchema.parse(bodyOf(req));
  res.json(await updateHrProfile(actorOf(req), personOf(req), body, "hr"));
});

hrPeopleRouter.post("/:userId/profile/reveal", requireHrAccess(permissions.HR_SENSITIVE_VIEW), hrRevealRateLimit, async (req, res) => {
  const body = revealBody.parse(bodyOf(req));
  res.json(await revealHrProfileField(actorOf(req), personOf(req), body));
});

hrPeopleRouter.post("/:userId/profile/requests", requireHrAccess(permissions.HR_MANAGE), async (req, res) => {
  const body = parseHrProfileRequest(bodyOf(req));
  res.json(await requestHrProfileChange(actorOf(req), personOf(req), body));
});

hrPeopleRouter.get("/:userId/profile/requests", requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  res.json(await listSubjectHrChanges(actorOf(req), personOf(req), PROFILE_KINDS));
});

hrPeopleRouter.use(hrRouteErrors("hr-profile"));
