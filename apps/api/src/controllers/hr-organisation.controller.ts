/**
 * The People foundations routes (programme phase 1), four routers mounted by hrmsRouter before /people:
 *
 *   hrOrganisationRouter at /org
 *     GET  /                                          hr:view                      getHrOrganisation
 *     POST /departments, PUT /departments/:id         hr:manage, write limiter     saveHrDepartment
 *     POST /departments/:id/archive, /restore         hr:manage, write limiter     setHrDepartmentArchived (no body)
 *     the same four under /designations and /grades
 *     POST /aliases, POST /aliases/remove             hr:manage, write limiter     204
 *     POST /suggestions                               hr:manage, own limiter       suggestHrOrganisationMatches (no body; may call AI)
 *   hrNumberSeriesRouter at /number-series            GET / hr:view; PUT /:scope super admin
 *   hrApprovalChainsRouter at /approval-chains        GET / hr:view; PUT /:kind and POST /:kind/test super admin
 *
 * The usual HR route rules: permission keys (settings writes also need the super admin role: requireHrSettings); the services parse the bodies (validate() discards its parse) and
 * hold the module gate (writes need People switched on, reads stay open); a malformed id is the 404 of an unknown one; a limiter
 * sits after its gate; every answer is no-store.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrOrgSuggestRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { listHrApprovalChains, saveHrApprovalChain, testHrApprovalChain } from "../services/hr-organisation/approval-chains.service.js";
import { listHrNumberSeries, saveHrNumberSeries } from "../services/hr-organisation/number-series.service.js";
import type { HrOrgActor } from "../services/hr-organisation/org-shared.js";
import {
  addHrOrgAlias,
  getHrOrganisation,
  removeHrOrgAlias,
  saveHrDepartment,
  saveHrDesignation,
  saveHrGrade,
  setHrDepartmentArchived,
  setHrDesignationArchived,
  setHrGradeArchived,
  suggestHrOrganisationMatches
} from "../services/hr-organisation/organisation.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";

const noQuery = hrStrictObject({});
const noBody = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const param = (req: Request, name: string) => String(req.params[name]);

const views = requireHrAccess(permissions.HR_VIEW);
const manages = requireHrAccess(permissions.HR_MANAGE);
const writeLimiter = hrWriteRateLimit("organisation");

const router = () => {
  const r = Router();
  r.use(hrNoStore, hrSignedIn);
  return r;
};
const errorTail: (RequestHandler | ErrorRequestHandler)[] = [hrFormErrors("HR_ORG_INVALID"), hrRouteErrors("hr-organisation")];

/* ------------------------------- /org ------------------------------- */

export const hrOrganisationRouter = router();
hrOrganisationRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : new AppError(404, "This entry was not found.", { code: "HR_ORG_NOT_FOUND" }));
});

hrOrganisationRouter.get("/", views, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await getHrOrganisation(hrActorOf(req).permissions.includes(permissions.HR_MANAGE)));
});

/** Create, edit, archive and restore, the same for the three kinds of entry. */
function mountEntries(path: string, save: (actor: HrOrgActor, id: string | null, body: unknown) => Promise<unknown>, setArchived: (actor: HrOrgActor, id: string, archived: boolean) => Promise<unknown>) {
  hrOrganisationRouter.post(path, manages, writeLimiter, async (req, res) => {
    res.json(await save(hrActorOf(req), null, bodyOf(req)));
  });
  hrOrganisationRouter.put(`${path}/:id`, manages, writeLimiter, async (req, res) => {
    res.json(await save(hrActorOf(req), param(req, "id"), bodyOf(req)));
  });
  for (const [action, archived] of [["archive", true], ["restore", false]] as const) {
    hrOrganisationRouter.post(`${path}/:id/${action}`, manages, writeLimiter, async (req, res) => {
      noBody.parse(bodyOf(req));
      res.json(await setArchived(hrActorOf(req), param(req, "id"), archived));
    });
  }
}
mountEntries("/departments", saveHrDepartment, setHrDepartmentArchived);
mountEntries("/designations", saveHrDesignation, setHrDesignationArchived);
mountEntries("/grades", saveHrGrade, setHrGradeArchived);

hrOrganisationRouter.post("/aliases", manages, writeLimiter, async (req, res) => {
  await addHrOrgAlias(hrActorOf(req), bodyOf(req));
  res.status(204).end();
});

hrOrganisationRouter.post("/aliases/remove", manages, writeLimiter, async (req, res) => {
  await removeHrOrgAlias(hrActorOf(req), bodyOf(req));
  res.status(204).end();
});

hrOrganisationRouter.post("/suggestions", manages, hrOrgSuggestRateLimit, async (req, res) => {
  noBody.parse(bodyOf(req));
  res.json(await suggestHrOrganisationMatches(hrActorOf(req)));
});

hrOrganisationRouter.use(...errorTail);

/* --------------------------- /number-series --------------------------- */

export const hrNumberSeriesRouter = router();

hrNumberSeriesRouter.get("/", views, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listHrNumberSeries());
});

hrNumberSeriesRouter.put("/:scope", requireHrSettings, writeLimiter, async (req, res) => {
  res.json(await saveHrNumberSeries(hrActorOf(req), param(req, "scope"), bodyOf(req)));
});

hrNumberSeriesRouter.use(...errorTail);

/* -------------------------- /approval-chains -------------------------- */

export const hrApprovalChainsRouter = router();

hrApprovalChainsRouter.get("/", views, async (req, res) => {
  noQuery.parse(req.query);
  res.json(await listHrApprovalChains());
});

hrApprovalChainsRouter.put("/:kind", requireHrSettings, writeLimiter, async (req, res) => {
  res.json(await saveHrApprovalChain(hrActorOf(req), param(req, "kind"), bodyOf(req)));
});

hrApprovalChainsRouter.post("/:kind/test", requireHrSettings, writeLimiter, async (req, res) => {
  res.json(await testHrApprovalChain(param(req, "kind"), bodyOf(req)));
});

hrApprovalChainsRouter.use(...errorTail);
