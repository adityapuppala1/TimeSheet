/**
 * Pay records (programme phase 8): /api/hr/pay. Mounted by hrmsRouter. Who sees what is decided by the services (hr-pay/access.ts,
 * round-access.ts), from hr:pay, the settings and the reporting line: everybody else gets the 404 of a page that is not there.
 *
 *   GET  /access, /me                              signed in
 *   GET, PUT /settings                             hr:config; PUT the super admin only
 *   GET  /people, /people/:userId                  hr:pay, the people named; one person also their direct manager, if that is switched on
 *   POST /people/:userId/changes, /removals        hr:pay, the people named; never about oneself
 *   GET  /rounds, /rounds/:id, /rounds/:id/lines   the same; managers who were asked, their own team
 *   POST /rounds; PUT /rounds/:id; POST .../ask, /cancel, /submit, /load; PUT .../lines/:lineId; POST .../refresh; POST .../lines/bulk; GET .../lines.csv
 *   GET  /export-check                             hr:payroll
 *
 * Amounts leave on /me, one person, a review (its budget and its cost) and its lines, and the file. Each opening is recorded BEFORE the answer: one that cannot be
 * recorded is not given. A malformed id is the 404 of an unknown one. Deciding and withdrawing: /api/hr/approvals.
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions, type HrPayRoundView, type HrPersonPay } from "@timesheet/shared";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrPayDownloadRateLimit, hrPayReadRateLimit, hrPayWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { recordHrRecordView } from "../services/hr-access-report/record-views.js";
import { getHrPayAccess, type HrPayActor } from "../services/hr-pay/access.js";
import { payNotFound } from "../services/hr-pay/errors.js";
import { checkPayExport } from "../services/hr-pay/export-check.js";
import { loadPayFile } from "../services/hr-pay/load.js";
import { listPayPeople } from "../services/hr-pay/people.js";
import { askPayChange, askPayRemoval, getMyPay, getPersonPay } from "../services/hr-pay/person.js";
import { refreshPayLine, savePayLine, savePayLines } from "../services/hr-pay/round-lines.js";
import { exportPayLines, getPayRound, listPayLines, listPayRounds } from "../services/hr-pay/round-view.js";
import { askManagers, cancelPayRound, createPayRound, savePayRound, submitPayRound } from "../services/hr-pay/rounds.js";
import { getHrPaySettingsView, saveHrPaySettings } from "../services/hr-pay/settings.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const actorOf = (req: Request): HrPayActor => hrActorOf(req);
const idOf = (req: Request) => String(req.params.id);
const lineOf = (req: Request) => String(req.params.lineId);

export const hrPayRouter = Router();
hrPayRouter.use(hrNoStore, hrSignedIn, hrSupportPeopleOnly);
const idCheck = (_req: unknown, _res: unknown, next: (error?: unknown) => void, id: unknown) => next(isHrRouteId(id) ? undefined : payNotFound());
hrPayRouter.param("id", idCheck);
hrPayRouter.param("lineId", idCheck);

hrPayRouter.get("/access", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrPayAccess(actorOf(req)));
});
hrPayRouter.get("/me", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getMyPay(actorOf(req)));
});
hrPayRouter.get("/settings", requireHrAccess(permissions.HR_CONFIG), async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrPaySettingsView());
});
hrPayRouter.put("/settings", requireHrSettings, hrPayWriteRateLimit, async (req, res) => {
  res.json(await saveHrPaySettings(actorOf(req), bodyOf(req)));
});
hrPayRouter.get("/export-check", requireHrAccess(permissions.HR_PAYROLL), async (req, res) => {
  res.json(await checkPayExport(actorOf(req), req.query));
});

/* ---------- People ---------- */

async function sendPerson(req: Request, res: Parameters<RequestHandler>[1], pay: HrPersonPay): Promise<void> {
  await recordHrRecordView(actorOf(req), { area: "pay", subjectUserId: pay.person.id });
  res.json(pay);
}
hrPayRouter.get("/people", async (req, res) => {
  res.json(await listPayPeople(actorOf(req), req.query));
});
hrPayRouter.get("/people/:id", hrPayReadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  await sendPerson(req, res, await getPersonPay(actorOf(req), idOf(req)));
});
hrPayRouter.post("/people/:id/changes", hrPayWriteRateLimit, async (req, res) => {
  await sendPerson(req, res, await askPayChange(actorOf(req), idOf(req), bodyOf(req)));
});
hrPayRouter.post("/people/:id/removals", hrPayWriteRateLimit, async (req, res) => {
  await sendPerson(req, res, await askPayRemoval(actorOf(req), idOf(req), bodyOf(req)));
});

/* ---------- Pay reviews ---------- */

const recordReview = (req: Request, roundId: string) => recordHrRecordView(actorOf(req), { area: "pay_review", roundId });
/** The budget and what the raises cost are pay too: whoever is shown them stands in the log. */
async function sendRound(req: Request, res: Parameters<RequestHandler>[1], round: HrPayRoundView, status = 200): Promise<void> {
  if (round.money !== null) await recordReview(req, round.id);
  res.status(status).json(round);
}
hrPayRouter.get("/rounds", async (req, res) => {
  res.json(await listPayRounds(actorOf(req), req.query));
});
hrPayRouter.post("/rounds", hrPayWriteRateLimit, async (req, res) => {
  await sendRound(req, res, await createPayRound(actorOf(req), bodyOf(req)), 201);
});
hrPayRouter.get("/rounds/:id", async (req, res) => {
  nothing.parse(req.query);
  await sendRound(req, res, await getPayRound(actorOf(req), idOf(req)));
});
hrPayRouter.put("/rounds/:id", hrPayWriteRateLimit, async (req, res) => {
  await sendRound(req, res, await savePayRound(actorOf(req), idOf(req), bodyOf(req)));
});
const ACTIONS = [["ask", askManagers], ["cancel", cancelPayRound], ["submit", submitPayRound]] as const;
for (const [action, run] of ACTIONS) {
  hrPayRouter.post(`/rounds/:id/${action}`, hrPayWriteRateLimit, async (req, res) => {
    await sendRound(req, res, await run(actorOf(req), idOf(req), bodyOf(req)));
  });
}
hrPayRouter.post("/rounds/:id/load", hrPayWriteRateLimit, async (req, res) => {
  res.json(await loadPayFile(actorOf(req), idOf(req), bodyOf(req)));
});

const recordLines = (req: Request) => recordReview(req, idOf(req));
hrPayRouter.get("/rounds/:id/lines", hrPayReadRateLimit, async (req, res) => {
  const lines = await listPayLines(actorOf(req), idOf(req), req.query);
  await recordLines(req);
  res.json(lines);
});
hrPayRouter.head("/rounds/:id/lines.csv", hrRefuseHead);
hrPayRouter.get("/rounds/:id/lines.csv", hrPayDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { name, text } = await exportPayLines(actorOf(req), idOf(req));
  sendHrDocument(res, Buffer.from(text, "utf8"), "text/csv; charset=utf-8", name);
});
hrPayRouter.put("/rounds/:id/lines/:lineId", hrPayWriteRateLimit, async (req, res) => {
  const saved = await savePayLine(actorOf(req), idOf(req), lineOf(req), bodyOf(req));
  await recordLines(req);
  res.json(saved);
});
hrPayRouter.post("/rounds/:id/lines/bulk", hrPayWriteRateLimit, async (req, res) => {
  const saved = await savePayLines(actorOf(req), idOf(req), bodyOf(req));
  await recordLines(req);
  res.json(saved);
});
hrPayRouter.post("/rounds/:id/lines/:lineId/refresh", hrPayWriteRateLimit, async (req, res) => {
  const saved = await refreshPayLine(actorOf(req), idOf(req), lineOf(req), bodyOf(req));
  await recordLines(req);
  res.json(saved);
});

hrPayRouter.use(hrFormErrors("HR_PAY_INVALID"), hrRouteErrors("hr-pay"));
