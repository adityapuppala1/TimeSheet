/**
 * Leavers after the acceptance (programme phase 8): clearance, settlement dates, handover, settings, numbers and themes. Mounted by
 * hrmsRouter at /api/hr/exits BEFORE hrExitsRouter, because that one answers GET /exits/:exitId. Everything is attached per route: what this
 * router does not match goes on to the older exit routes untouched.
 *
 *   GET  /work, /me/leaving                      signed in; the services decide by relation to the exit
 *   GET, PUT /settings                           PUT super admin; GET hr:config or hr:view
 *   GET  /numbers, /numbers.csv; POST /themes    hr:view
 *   GET  /:exitId/work                           hr:view, the manager, the area's people; never the leaver (404)
 *   POST /:exitId/clearance                      hr:manage; /:area/clear, /reopen, /remind by area
 *   PUT  /:exitId/settlement-paid                hr:payroll and hr:view
 *   GET, PUT /:exitId/handover; GET .../people; POST .../apply, .../draft
 *
 * A malformed id is the 404 of an unknown one. The services parse every body.
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrClearanceAreas, hrStrictObject, permissions, type HrClearanceArea } from "@timesheet/shared";
import { z } from "zod";
import { requireAnyHrAccess, requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrExitAiRateLimit, hrExitDownloadRateLimit, hrExitSearchRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { recordHrRecordView } from "../services/hr-access-report/record-views.js";
import { clearExitArea, remindExitArea, reopenExitArea, startExitClearance } from "../services/hr-exit-work/clearance.js";
import { applyExitHandover, saveExitHandover, searchHandoverPeople } from "../services/hr-exit-work/handover.js";
import { draftExitHandover } from "../services/hr-exit-work/handover-draft.js";
import { getExitHandover } from "../services/hr-exit-work/handover-view.js";
import { getMyLeaving } from "../services/hr-exit-work/my-leaving.js";
import { getExitNumbers, getExitNumbersCsv } from "../services/hr-exit-work/numbers.js";
import { getHrExitSettingsView, saveHrExitSettings, type HrExitActor } from "../services/hr-exit-work/settings.js";
import { setExitSettlementPaid } from "../services/hr-exit-work/settlement.js";
import { getExitThemes } from "../services/hr-exit-work/themes.js";
import { getExitWork, listExitWork } from "../services/hr-exit-work/work-view.js";
import { hrExitNotFound } from "../services/hr-offboarding/exit-access.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const searchSchema = hrStrictObject({ q: z.string().max(100).optional() });
const bodyOf = (req: Request): unknown => req.body ?? {};
const exitOf = (req: Request) => String(req.params.exitId);
const areaOf = (req: Request) => req.params.area as HrClearanceArea;
const actorOf = (req: Request): HrExitActor => hrActorOf(req);
const write = hrWriteRateLimit("exits");

/** The id and the area, before any gate. */
const idCheck: RequestHandler = (req, _res, next) => {
  const areaFits = req.params.area === undefined || (hrClearanceAreas as readonly string[]).includes(String(req.params.area));
  next(isHrRouteId(req.params.exitId) && areaFits ? undefined : hrExitNotFound());
};
const open = [hrNoStore, hrSignedIn, hrSupportPeopleOnly] as const;
const one = [hrNoStore, hrSignedIn, idCheck, hrSupportPeopleOnly] as const;

export const hrExitWorkRouter = Router();

hrExitWorkRouter.get("/work", ...open, async (req, res) => {
  res.json(await listExitWork(actorOf(req), req.query));
});
hrExitWorkRouter.get("/me/leaving", ...open, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getMyLeaving(actorOf(req)));
});

hrExitWorkRouter.get("/settings", hrNoStore, requireAnyHrAccess(permissions.HR_VIEW, permissions.HR_CONFIG), async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrExitSettingsView(actorOf(req)));
});
hrExitWorkRouter.put("/settings", hrNoStore, requireHrSettings, write, async (req, res) => {
  res.json(await saveHrExitSettings(actorOf(req), bodyOf(req)));
});

hrExitWorkRouter.get("/numbers", hrNoStore, requireHrAccess(permissions.HR_VIEW), async (req, res) => {
  res.json(await getExitNumbers(actorOf(req), req.query));
});
hrExitWorkRouter.head("/numbers.csv", hrNoStore, hrRefuseHead);
hrExitWorkRouter.get("/numbers.csv", hrNoStore, requireHrAccess(permissions.HR_VIEW), hrExitDownloadRateLimit, async (req, res) => {
  const { name, text } = await getExitNumbersCsv(actorOf(req), req.query);
  sendHrDocument(res, Buffer.from(text, "utf8"), "text/csv; charset=utf-8", name);
});
hrExitWorkRouter.post("/themes", hrNoStore, requireHrAccess(permissions.HR_VIEW), hrExitAiRateLimit, async (req, res) => {
  res.json(await getExitThemes(actorOf(req), bodyOf(req)));
});

/* ---------- One exit ---------- */

hrExitWorkRouter.get("/:exitId/work", ...one, async (req, res) => {
  nothing.parse(req.query);
  const work = await getExitWork(actorOf(req), exitOf(req));
  // The same row as the exit record: HR opened somebody's exit. A manager or an area sees states and dates only.
  if (work.hr) await recordHrRecordView(actorOf(req), { area: "exit", exitId: work.exitId, subjectUserId: work.person.id, interview: false });
  res.json(work);
});

type Act = (actor: HrExitActor, exitId: string, body: unknown) => Promise<void>;
/** A write, then the page as it is now. */
const answered = (act: Act): RequestHandler => async (req, res) => {
  await act(actorOf(req), exitOf(req), bodyOf(req));
  res.json(await getExitWork(actorOf(req), exitOf(req)));
};
hrExitWorkRouter.post("/:exitId/clearance", ...one, write, answered(startExitClearance));
hrExitWorkRouter.put("/:exitId/settlement-paid", ...one, write, answered(setExitSettlementPaid));
const AREA_ACTIONS = [["clear", clearExitArea], ["reopen", reopenExitArea], ["remind", remindExitArea]] as const;
for (const [action, run] of AREA_ACTIONS) {
  hrExitWorkRouter.post(`/:exitId/clearance/:area/${action}`, ...one, write, (req, res, next) => answered((actor, exitId, body) => run(actor, exitId, areaOf(req), body))(req, res, next));
}

hrExitWorkRouter.get("/:exitId/handover", ...one, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getExitHandover(actorOf(req), exitOf(req)));
});
hrExitWorkRouter.put("/:exitId/handover", ...one, write, async (req, res) => {
  res.json(await saveExitHandover(actorOf(req), exitOf(req), bodyOf(req)));
});
hrExitWorkRouter.get("/:exitId/handover/people", ...one, hrExitSearchRateLimit, async (req, res) => {
  res.json(await searchHandoverPeople(actorOf(req), exitOf(req), searchSchema.parse(req.query).q ?? ""));
});
hrExitWorkRouter.post("/:exitId/handover/apply", ...one, write, async (req, res) => {
  res.json(await applyExitHandover(actorOf(req), exitOf(req), bodyOf(req)));
});
hrExitWorkRouter.post("/:exitId/handover/draft", ...one, hrExitAiRateLimit, async (req, res) => {
  res.json(await draftExitHandover(actorOf(req), exitOf(req), bodyOf(req)));
});

hrExitWorkRouter.use(hrFormErrors("HR_EXIT_INVALID"), hrRouteErrors("hr-exit-work"));
