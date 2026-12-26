/**
 * The HR dashboard, reports, scheduled reports and their AI help (programme phase 9), mounted at /api/hr/insights by hrmsRouter before /people.
 *
 *   GET  /dashboard, /dashboard/csv                                  hr:view
 *   GET  /me, /my-team (404 without a team)                          signed in: their own things
 *   GET  /my-jobs                                                    hr:hiring
 *   GET  /reports, /reports/:key, /reports/:key/options, /csv        whoever may open the page behind the report; anybody else 404
 *   GET  /deliveries, /deliveries/people; POST /deliveries; PUT, DELETE /deliveries/:id; POST /deliveries/:id/active     the caller's own
 *   POST /brief                                                      hr:view, AI switch
 *   POST /brief/reminders (AI switch), /reminders                    hr:manage
 *   POST /ask                                                        whoever may open that page, AI switch
 *
 * The usual HR route rules (hr-organisation.controller.ts). A report holds counts, never a name (services/hr-insights/).
 */
import { Router, type Request, type RequestHandler, type Response } from "express";
import { hrReportKeys, hrStrictObject, permissions, type HrReportKey } from "@timesheet/shared";
import { requireHrAccess } from "../middleware/hr-access.js";
import { hrInsightsAiRateLimit, hrInsightsDownloadRateLimit, hrInsightsReadRateLimit, hrInsightsSearchRateLimit, hrInsightsWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { askHrInsights, draftHrReminders, writeHrBrief } from "../services/hr-insights/assist.js";
import { createHrDelivery, deliveryNotFound, listHrDeliveries, removeHrDelivery, searchDeliveryPeople, setHrDeliveryActive, updateHrDelivery } from "../services/hr-insights/deliveries.service.js";
import { getMyInsightCards, getMyInsightJobs, getMyTeamCards } from "../services/hr-insights/personal.js";
import { sendHrReminder } from "../services/hr-insights/reminders.js";
import { downloadHrDashboard, downloadHrReport, getHrReportLibrary, getHrReportOptions, openHrInsightDashboard, openHrReport, type HrReportFile } from "../services/hr-insights/reports/reports.service.js";
import { reportNotFound, type InsightViewer } from "../services/hr-insights/viewer.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const keyOf = (req: Request) => req.params.key as HrReportKey;
const people = hrSupportPeopleOnly;
const reads: RequestHandler[] = [requireHrAccess(permissions.HR_VIEW), people];
const manages: RequestHandler[] = [requireHrAccess(permissions.HR_MANAGE), people];
const sendCsv = (res: Response, file: HrReportFile) => sendHrDocument(res, file.bytes, "text/csv; charset=utf-8", file.name);

export const hrInsightsRouter = Router();
hrInsightsRouter.use(hrNoStore, hrSignedIn);
hrInsightsRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : deliveryNotFound());
});
hrInsightsRouter.param("key", (_req, _res, next, key: unknown) => {
  next(hrReportKeys.some((k) => k === key) ? undefined : reportNotFound());
});

/* ---------- The dashboard and the personal cards ---------- */

hrInsightsRouter.get("/dashboard", ...reads, hrInsightsReadRateLimit, async (req, res) => {
  res.json(await openHrInsightDashboard(hrActorOf(req), req.query));
});
hrInsightsRouter.head("/dashboard/csv", hrRefuseHead);
hrInsightsRouter.get("/dashboard/csv", ...reads, hrInsightsDownloadRateLimit, async (req, res) => {
  sendCsv(res, await downloadHrDashboard(hrActorOf(req), req.query));
});

type Read = (viewer: InsightViewer) => Promise<unknown>;
const READS: ReadonlyArray<[string, RequestHandler[], Read]> = [
  ["/me", [people], getMyInsightCards],
  ["/my-team", [people], getMyTeamCards],
  ["/my-jobs", [requireHrAccess(permissions.HR_HIRING), people], getMyInsightJobs],
  ["/reports", [people], getHrReportLibrary],
  ["/deliveries", [people], listHrDeliveries]
];
for (const [path, gates, read] of READS) {
  hrInsightsRouter.get(path, ...gates, hrInsightsReadRateLimit, async (req, res) => {
    nothing.parse(req.query);
    res.json(await read(hrActorOf(req)));
  });
}

/* ---------- AI help and reminders ---------- */

hrInsightsRouter.post("/brief", ...reads, hrInsightsAiRateLimit, async (req, res) => {
  res.json(await writeHrBrief(hrActorOf(req), bodyOf(req)));
});
hrInsightsRouter.post("/brief/reminders", ...manages, hrInsightsAiRateLimit, async (req, res) => {
  res.json(await draftHrReminders(hrActorOf(req), bodyOf(req)));
});
hrInsightsRouter.post("/reminders", ...manages, hrInsightsWriteRateLimit, async (req, res) => {
  res.json(await sendHrReminder(hrActorOf(req), bodyOf(req)));
});

/* ---------- Everything below is by the report, in the services ---------- */

hrInsightsRouter.use(people);

hrInsightsRouter.post("/ask", hrInsightsAiRateLimit, async (req, res) => {
  res.json(await askHrInsights(hrActorOf(req), bodyOf(req)));
});

hrInsightsRouter.get("/reports/:key", hrInsightsReadRateLimit, async (req, res) => {
  res.json(await openHrReport(hrActorOf(req), keyOf(req), req.query));
});
hrInsightsRouter.get("/reports/:key/options", hrInsightsReadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrReportOptions(hrActorOf(req), keyOf(req)));
});
hrInsightsRouter.head("/reports/:key/csv", hrRefuseHead);
hrInsightsRouter.get("/reports/:key/csv", hrInsightsDownloadRateLimit, async (req, res) => {
  sendCsv(res, await downloadHrReport(hrActorOf(req), keyOf(req), req.query));
});

hrInsightsRouter.get("/deliveries/people", hrInsightsSearchRateLimit, async (req, res) => {
  res.json(await searchDeliveryPeople(hrActorOf(req), req.query));
});
hrInsightsRouter.post("/deliveries", hrInsightsWriteRateLimit, async (req, res) => {
  res.status(201).json(await createHrDelivery(hrActorOf(req), bodyOf(req)));
});
hrInsightsRouter.put("/deliveries/:id", hrInsightsWriteRateLimit, async (req, res) => {
  res.json(await updateHrDelivery(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrInsightsRouter.post("/deliveries/:id/active", hrInsightsWriteRateLimit, async (req, res) => {
  res.json(await setHrDeliveryActive(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrInsightsRouter.delete("/deliveries/:id", hrInsightsWriteRateLimit, async (req, res) => {
  await removeHrDelivery(hrActorOf(req), idOf(req));
  res.status(204).end();
});

hrInsightsRouter.use(hrFormErrors("HR_INSIGHTS_INVALID"), hrRouteErrors("hr-insights"));
