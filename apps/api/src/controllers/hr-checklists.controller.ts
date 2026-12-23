/**
 * WHAT: the HR checklist routes (plan 4a Task 7; D3, D5, D7, D12, D15). Five routers, mounted by hrmsRouter (whose
 * router-wide requireAuth runs first); the two person-scoped ones BEFORE /profile and /people:
 *
 *   hrChecklistTemplatesRouter at /checklist-templates
 *     GET    /?kind=&includeArchived=                  hr:view or hr:config   listHrChecklistTemplates (plan 7: or hr:payroll,
 *                                                                            which lists only the PAYROLL templates)
 *     GET    /:templateId                              hr:view or hr:config   getHrChecklistTemplate (plan 7: or hr:payroll, PAYROLL only)
 *     POST   /                                         hr:config              createHrChecklistTemplate
 *     PUT    /:templateId                              hr:config              updateHrChecklistTemplate
 *     POST   /:templateId/archive                      hr:config              setHrChecklistTemplateArchived
 *   hrChecklistsRouter at /checklists (plan 7 D12: every gate below also admits hr:payroll, for the month runs; the
 *   services judge each run; POST / also takes { templateId, payrollMonth } for a PAYROLL template, hr:payroll only)
 *     GET    /?status=&kind=&cursor=&take=             hr:view                listHrChecklistRuns
 *     GET    /unassigned?cursor=&take=                 hr:view                listUnassignedHrChecklistTasks (before /:runId)
 *     GET    /:runId                                   hr:view                getHrChecklistRun
 *     POST   /                                         hr:manage              startHrChecklistRun ({ templateId } and exactly
 *                                                                            one of subjectUserId or preJoinerId, plan 4b D10;
 *                                                                            the pre-joiner refusals, 404 HR_PRE_JOINER_NOT_FOUND
 *                                                                            and 409 HR_PRE_JOINER_CLOSED, pass through)
 *     POST   /:runId/cancel                            hr:manage              cancelHrChecklistRun
 *   hrChecklistTasksRouter at /checklist-tasks (every action: the task limiter, after the gate)
 *     POST   /:taskId/complete                         signed in              completeHrChecklistTask (service: assignee or hr:manage)
 *     POST   /:taskId/block                            signed in              blockHrChecklistTask (same)
 *     POST   /:taskId/reopen                           signed in              reopenHrChecklistTask (same; reopening a closed task is HR's)
 *     POST   /:taskId/skip                             hr:manage              skipHrChecklistTask
 *     PATCH  /:taskId                                  hr:manage              editHrChecklistTask
 *   hrMyChecklistTasksRouter at /profile/me/checklist-tasks
 *     GET    /                                         signed in              listMyHrChecklistTasks (the caller's own, D15)
 *   hrMyChecklistRunsRouter at /profile/me/checklists
 *     GET    /                                         signed in              listMyHrChecklistRuns (own joining/exit runs, counts only)
 *   hrPersonChecklistsRouter at /people/:userId/checklists (mergeParams)
 *     GET    /                                         hr:view                listPersonHrChecklists
 *
 * THE RULES (the 3a/3b HR route rules, whose pieces this file reuses from hr-documents.controller.ts):
 *   - Gates are permission keys (requireHrAccess / requireAnyHrAccess), never role names. A gate only gets a caller to
 *     the route: the services judge hr:view + hr:manage, the assignee, the caller's own run (403 HR_CHECKLIST_OWN_RUN),
 *     the kind's module (403 HRMS_MODULE_OFF on writes; reads stay open, D12) and visibleHrSubject again, on facts from
 *     the database.
 *   - The actor is always req.user with req.ip ({ id, role, permissions, ip }); nothing in a body names the actor, and
 *     a body that tries (userId, actorId) is refused as an unknown key.
 *   - A :templateId, :runId or :taskId that is not a UUID is the SAME 404 (status, code and message) as an unknown id;
 *     a :userId that is not a UUID is HR_PERSON_NOT_FOUND. These run before any gate, so a malformed id is no oracle.
 *   - validate() discards its parse, so every body is parsed here with the STRICT shared schema and the PARSED value goes
 *     to the service, which parses again. A list query is bounded here (known keys only, one short string each) and
 *     parsed exactly by the service; a route that takes no query refuses one. ANY ZodError on these routes is 422
 *     HR_CHECKLIST_INVALID with the first issue's fixed message (an unknown key is always HR_UNKNOWN_KEY_MESSAGE).
 *   - The task actions spend their own allowance (hrChecklistTaskRateLimit: 60 a minute per person per workspace,
 *     429 HR_CHECKLIST_RATE_LIMITED; a bucket apart from document downloads and policy acceptance), mounted AFTER the
 *     route's gate, so a refused caller spends none.
 *   - Every response, refusals included, is Cache-Control: no-store + Pragma: no-cache.
 *   - Errors: AppErrors pass through; then hrRouteErrors("hr-checklists") (escaped lock contention is 409
 *     HR_REQUEST_BUSY; anything else a generic 500 HR_INTERNAL logged by code only).
 *   - D16: nothing AI, search or analytics imports this file (hr-documents-ai-boundary.test.ts).
 */
import { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import {
  hrChecklistArchiveSchema,
  hrChecklistCancelSchema,
  hrChecklistDoneSchema,
  hrChecklistNoteSchema,
  hrChecklistStartSchema,
  hrChecklistTaskEditSchema,
  hrChecklistTemplateInputSchema,
  hrStrictObject,
  permissions
} from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireAnyHrAccess, requireHrAccess } from "../middleware/hr-access.js";
import { hrChecklistTaskRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { cancelHrChecklistRun, startHrChecklistRun } from "../services/hr-checklists/run.service.js";
import {
  getHrChecklistRun,
  hrChecklistRunNotFound,
  listHrChecklistRuns,
  listMyHrChecklistRuns,
  listMyHrChecklistTasks,
  listPersonHrChecklists,
  listUnassignedHrChecklistTasks
} from "../services/hr-checklists/run-views.js";
import {
  blockHrChecklistTask,
  completeHrChecklistTask,
  editHrChecklistTask,
  hrChecklistTaskNotFound,
  reopenHrChecklistTask,
  skipHrChecklistTask
} from "../services/hr-checklists/task.service.js";
import {
  createHrChecklistTemplate,
  getHrChecklistTemplate,
  hrChecklistTemplateNotFound,
  listHrChecklistTemplates,
  setHrChecklistTemplateArchived,
  updateHrChecklistTemplate
} from "../services/hr-checklists/template.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn } from "./hr-documents.controller.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTE_TAG = "hr-checklists";

const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

/* ------------------------------------------------------------------ *
 * Queries: bounded here, parsed exactly by the services
 * ------------------------------------------------------------------ */

/** A query value: one short string (a repeated key is an array, a bracketed one an object: both refused). Ids are VARCHAR(191). */
const QUERY_MESSAGE = "Check the filters and try again.";
const queryValue = z.string(QUERY_MESSAGE).max(191, QUERY_MESSAGE).optional();
const noQuery = hrStrictObject({});
const templatesQuery = hrStrictObject({ kind: queryValue, includeArchived: queryValue });
const runsQuery = hrStrictObject({ status: queryValue, kind: queryValue, cursor: queryValue, take: queryValue });
const pageQuery = hrStrictObject({ cursor: queryValue, take: queryValue });

/** No body at all reads as {} (the strict schemas then say what is missing). */
const bodyOf = (req: Request): unknown => req.body ?? {};
/** The route ids, already checked to look like a UUID by the param handlers below. */
const templateIdOf = (req: Request) => String(req.params.templateId);
const runIdOf = (req: Request) => String(req.params.runId);
const taskIdOf = (req: Request) => String(req.params.taskId);

/** Templates: hr:view or hr:config (HR, who holds hr:manage but not hr:config, must pick one when starting; D3). */
/** Plan 7 D12 (Task 4 review): hr:payroll too, so a payroll person can pick a PAYROLL template to start a month's checklist; the
 *  service shows them only the PAYROLL templates. */
const readsTemplates = requireAnyHrAccess(permissions.HR_VIEW, permissions.HR_CONFIG, permissions.HR_PAYROLL);
const configures = requireHrAccess(permissions.HR_CONFIG);
/** Plan 7 D12: the runs routes also admit hr:payroll (the month runs are read and run by payroll people); the services then
 *  decide per run: hr:view for a person's run, hr:payroll for a month's, and hr:manage or hr:payroll for the writes. */
const views = requireAnyHrAccess(permissions.HR_VIEW, permissions.HR_PAYROLL);
const manages = requireAnyHrAccess(permissions.HR_MANAGE, permissions.HR_PAYROLL);
/** A person's checklists: hr:view only (a month run is no person's). */
const viewsPeople = requireHrAccess(permissions.HR_VIEW);
/** The checklist task allowance (its own bucket): always after the gate, so a refused caller spends none. */
const taskLimiter = hrChecklistTaskRateLimit;

const errorTail = [hrFormErrors("HR_CHECKLIST_INVALID"), hrRouteErrors(ROUTE_TAG)];

/** A route param that must look like a UUID, else `notFound` (the same answer as an unknown id). */
const uuidParam =
  (notFound: () => AppError) =>
  (_req: Request, _res: unknown, next: (error?: unknown) => void, id: unknown): void => {
    next(typeof id === "string" && UUID.test(id) ? undefined : notFound());
  };

/* ------------------------- /checklist-templates ------------------------- */

export const hrChecklistTemplatesRouter = Router();
hrChecklistTemplatesRouter.use(hrNoStore, hrSignedIn);
hrChecklistTemplatesRouter.param("templateId", uuidParam(hrChecklistTemplateNotFound));

hrChecklistTemplatesRouter.get("/", readsTemplates, async (req, res) => {
  const query = templatesQuery.parse(req.query);
  res.json(await listHrChecklistTemplates(hrActorOf(req), query));
});

hrChecklistTemplatesRouter.get("/:templateId", readsTemplates, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrChecklistTemplate(hrActorOf(req), templateIdOf(req)));
});

hrChecklistTemplatesRouter.post("/", configures, async (req, res) => {
  const body = hrChecklistTemplateInputSchema.parse(bodyOf(req));
  res.json(await createHrChecklistTemplate(hrActorOf(req), body));
});

hrChecklistTemplatesRouter.put("/:templateId", configures, async (req, res) => {
  const body = hrChecklistTemplateInputSchema.parse(bodyOf(req));
  res.json(await updateHrChecklistTemplate(hrActorOf(req), templateIdOf(req), body));
});

hrChecklistTemplatesRouter.post("/:templateId/archive", configures, async (req, res) => {
  const body = hrChecklistArchiveSchema.parse(bodyOf(req));
  res.json(await setHrChecklistTemplateArchived(hrActorOf(req), templateIdOf(req), body));
});

hrChecklistTemplatesRouter.use(...errorTail);

/* ------------------------------ /checklists ----------------------------- */

export const hrChecklistsRouter = Router();
hrChecklistsRouter.use(hrNoStore, hrSignedIn);
hrChecklistsRouter.param("runId", uuidParam(hrChecklistRunNotFound));

hrChecklistsRouter.get("/", views, async (req, res) => {
  const query = runsQuery.parse(req.query);
  res.json(await listHrChecklistRuns(hrActorOf(req), query));
});

// Before /:runId, which would otherwise answer it (as a malformed id).
hrChecklistsRouter.get("/unassigned", views, async (req, res) => {
  const query = pageQuery.parse(req.query);
  res.json(await listUnassignedHrChecklistTasks(hrActorOf(req), query));
});

hrChecklistsRouter.get("/:runId", views, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrChecklistRun(hrActorOf(req), runIdOf(req)));
});

hrChecklistsRouter.post("/", manages, async (req, res) => {
  const body = hrChecklistStartSchema.parse(bodyOf(req));
  res.json(await startHrChecklistRun(hrActorOf(req), body));
});

hrChecklistsRouter.post("/:runId/cancel", manages, async (req, res) => {
  const body = hrChecklistCancelSchema.parse(bodyOf(req));
  res.json(await cancelHrChecklistRun(hrActorOf(req), runIdOf(req), body));
});

hrChecklistsRouter.use(...errorTail);

/* --------------------------- /checklist-tasks --------------------------- */

export const hrChecklistTasksRouter = Router();
hrChecklistTasksRouter.use(hrNoStore, hrSignedIn);
hrChecklistTasksRouter.param("taskId", uuidParam(hrChecklistTaskNotFound));

// Signed in only: the service lets the assignee (or an hr:manage holder) act, and answers the not-found 404 to anyone else.
hrChecklistTasksRouter.post("/:taskId/complete", taskLimiter, async (req, res) => {
  const body = hrChecklistDoneSchema.parse(bodyOf(req));
  res.json(await completeHrChecklistTask(hrActorOf(req), taskIdOf(req), body));
});

hrChecklistTasksRouter.post("/:taskId/block", taskLimiter, async (req, res) => {
  const body = hrChecklistNoteSchema.parse(bodyOf(req));
  res.json(await blockHrChecklistTask(hrActorOf(req), taskIdOf(req), body));
});

// Unblock (BLOCKED -> TODO) is the assignee's too; reopening a DONE or SKIPPED task is HR's alone (the service decides).
hrChecklistTasksRouter.post("/:taskId/reopen", taskLimiter, async (req, res) => {
  noQuery.parse(bodyOf(req));
  res.json(await reopenHrChecklistTask(hrActorOf(req), taskIdOf(req)));
});

hrChecklistTasksRouter.post("/:taskId/skip", manages, taskLimiter, async (req, res) => {
  const body = hrChecklistNoteSchema.parse(bodyOf(req));
  res.json(await skipHrChecklistTask(hrActorOf(req), taskIdOf(req), body));
});

hrChecklistTasksRouter.patch("/:taskId", manages, taskLimiter, async (req, res) => {
  const body = hrChecklistTaskEditSchema.parse(bodyOf(req));
  res.json(await editHrChecklistTask(hrActorOf(req), taskIdOf(req), body));
});

hrChecklistTasksRouter.use(...errorTail);

/* ---------------------- /profile/me/checklist-tasks --------------------- */

export const hrMyChecklistTasksRouter = Router();
hrMyChecklistTasksRouter.use(hrNoStore, hrSignedIn);

// The caller's own open tasks (D15): req.user.id, never a query or body.
hrMyChecklistTasksRouter.get("/", async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listMyHrChecklistTasks(hrActorOf(req)));
});

hrMyChecklistTasksRouter.use(...errorTail);

/* ------------------------ /profile/me/checklists ------------------------ */

export const hrMyChecklistRunsRouter = Router();
hrMyChecklistRunsRouter.use(hrNoStore, hrSignedIn);

// The caller's own joining/exit checklists (counts only): req.user.id, never a query or body.
hrMyChecklistRunsRouter.get("/", async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listMyHrChecklistRuns(hrActorOf(req)));
});

hrMyChecklistRunsRouter.use(...errorTail);

/* ----------------------- /people/:userId/checklists --------------------- */

export const hrPersonChecklistsRouter = Router({ mergeParams: true });
hrPersonChecklistsRouter.use(hrNoStore, hrSignedIn);

// A param of the mount path (mergeParams), so router.param never sees it: checked here, before any gate.
const checkPerson: RequestHandler = (req, _res, next) => {
  const id: unknown = req.params.userId;
  next(typeof id === "string" && UUID.test(id) ? undefined : personNotFound());
};
hrPersonChecklistsRouter.use(checkPerson);

hrPersonChecklistsRouter.get("/", viewsPeople, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listPersonHrChecklists(hrActorOf(req), String(req.params.userId)));
});

hrPersonChecklistsRouter.use(...errorTail);
