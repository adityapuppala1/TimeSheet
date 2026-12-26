/**
 * Joining (programme phase 5 D5 to D20), mounted at /api/hr/joining by hrmsRouter before /people. People only. The services decide who
 * may read and write: by relation, or by hr:view and hr:manage; only the settings have a permission of their own here.
 *
 *   GET, PUT /settings                                                       hr:config; PUT the super admin only
 *   GET  /numbers, /questions; POST /questions/:id/answer
 *   GET  /my-joiners, /my-plan                                               signed in
 *   GET  /joiners/:id/portal; POST /joiners/:id/link, /end-access, /send-back
 *   GET, PUT /:who/:id/plan; GET /:who/:id/plan/colleagues?q=; POST /:who/:id/plan/goals/:goalId
 *   GET, PUT /:who/:id/background-check; POST /:who/:id/background-check/report (multipart `file`)
 *   GET, POST /:who/:id/letters; GET, PUT, DELETE /letters/:id; POST /letters/:id/issue, /revise; GET /letters/:id/letter.pdf
 *
 * `:who` is joiners or people. The joiner's own page is hr-joining-public.controller.ts.
 */
import { Router, type Request } from "express";
import { hrJoiningSubjects, hrStrictObject, permissions, type HrJoiningSubject } from "@timesheet/shared";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrDocumentUploadRateLimit, hrJoiningMailRateLimit, hrJoiningSearchRateLimit, hrStaffLetterRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { AppError } from "../middleware/error.js";
import { addHrBackgroundReport, getHrBackgroundCheck, saveHrBackgroundCheck } from "../services/hr-joining/background.js";
import { answerHrJoinerQuestion, endHrJoinerAccess, getHrJoinerPortal, listHrJoinerQuestions, sendBackHrJoinerDetails, sendHrJoinerLink } from "../services/hr-joining/hr-portal.js";
import { getHrJoiningNumbers } from "../services/hr-joining/numbers.js";
import { getHrJoiningPlan, getMyHrJoiners, getMyHrJoiningPlan, markHrJoiningGoal, saveHrJoiningPlan, searchHrPlanColleagues } from "../services/hr-joining/plan.js";
import { getHrJoiningSettingsView, saveHrJoiningSettings } from "../services/hr-joining/settings.js";
import { hrJoiningNotFound } from "../services/hr-joining/shared.js";
import { createHrLetter, downloadHrLetter, getHrLetter, issueHrLetter, listHrLetters, removeHrLetter, reviseHrLetter, updateHrLetter } from "../services/hr-letters/letters.service.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const whoOf = (req: Request) => req.params.who as HrJoiningSubject;

export const hrJoiningRouter = Router();
hrJoiningRouter.use(hrNoStore, hrSignedIn, hrSupportPeopleOnly);
const write = hrWriteRateLimit("joining");
const configure = requireHrAccess(permissions.HR_CONFIG);

for (const param of ["id", "goalId"]) {
  hrJoiningRouter.param(param, (_req, _res, next, id: unknown) => {
    next(isHrRouteId(id) ? undefined : hrJoiningNotFound());
  });
}
hrJoiningRouter.param("who", (_req, _res, next, who: string) => {
  next((hrJoiningSubjects as readonly string[]).includes(who) ? undefined : hrJoiningNotFound());
});

/* ---------- Settings, numbers, questions ---------- */

hrJoiningRouter.get("/settings", configure, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrJoiningSettingsView());
});
hrJoiningRouter.put("/settings", requireHrSettings, write, async (req, res) => {
  res.json(await saveHrJoiningSettings(hrActorOf(req), bodyOf(req)));
});
hrJoiningRouter.get("/numbers", async (req, res) => {
  res.json(await getHrJoiningNumbers(hrActorOf(req)));
});
hrJoiningRouter.get("/questions", async (req, res) => {
  res.json(await listHrJoinerQuestions(hrActorOf(req), req.query));
});
hrJoiningRouter.post("/questions/:id/answer", hrJoiningMailRateLimit, async (req, res) => {
  res.json(await answerHrJoinerQuestion(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.get("/my-joiners", async (req, res) => {
  res.json(await getMyHrJoiners(hrActorOf(req)));
});
hrJoiningRouter.get("/my-plan", async (req, res) => {
  res.json(await getMyHrJoiningPlan(hrActorOf(req)));
});

/* ---------- Letters by their own id, ahead of /:who/:id ---------- */

hrJoiningRouter.get("/letters/:id", hrStaffLetterRateLimit, async (req, res) => {
  res.json(await getHrLetter(hrActorOf(req), idOf(req)));
});
hrJoiningRouter.put("/letters/:id", write, async (req, res) => {
  res.json(await updateHrLetter(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.delete("/letters/:id", write, async (req, res) => {
  await removeHrLetter(hrActorOf(req), idOf(req), bodyOf(req));
  res.status(204).end();
});
hrJoiningRouter.post("/letters/:id/issue", write, async (req, res) => {
  res.json(await issueHrLetter(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.post("/letters/:id/revise", write, async (req, res) => {
  res.json(await reviseHrLetter(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.head("/letters/:id/letter.pdf", hrRefuseHead);
hrJoiningRouter.get("/letters/:id/letter.pdf", hrStaffLetterRateLimit, async (req, res) => {
  const { bytes, fileName } = await downloadHrLetter(hrActorOf(req), idOf(req));
  sendHrDocument(res, bytes, "application/pdf", fileName);
});

/* ---------- The joiner's portal, HR's side ---------- */

hrJoiningRouter.get("/joiners/:id/portal", async (req, res) => {
  res.json(await getHrJoinerPortal(hrActorOf(req), idOf(req)));
});
hrJoiningRouter.post("/joiners/:id/link", hrJoiningMailRateLimit, async (req, res) => {
  res.json(await sendHrJoinerLink(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.post("/joiners/:id/end-access", write, async (req, res) => {
  res.json(await endHrJoinerAccess(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.post("/joiners/:id/send-back", hrJoiningMailRateLimit, async (req, res) => {
  res.json(await sendBackHrJoinerDetails(hrActorOf(req), idOf(req), bodyOf(req)));
});

/* ---------- Plan, background check, letters of one person ---------- */

hrJoiningRouter.get("/:who/:id/plan", async (req, res) => {
  res.json(await getHrJoiningPlan(hrActorOf(req), whoOf(req), idOf(req)));
});
hrJoiningRouter.put("/:who/:id/plan", write, async (req, res) => {
  res.json(await saveHrJoiningPlan(hrActorOf(req), whoOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.get("/:who/:id/plan/colleagues", hrJoiningSearchRateLimit, async (req, res) => {
  res.json(await searchHrPlanColleagues(hrActorOf(req), whoOf(req), idOf(req), req.query));
});
hrJoiningRouter.post("/:who/:id/plan/goals/:goalId", write, async (req, res) => {
  res.json(await markHrJoiningGoal(hrActorOf(req), whoOf(req), idOf(req), String(req.params.goalId), bodyOf(req)));
});

hrJoiningRouter.get("/:who/:id/background-check", async (req, res) => {
  res.json(await getHrBackgroundCheck(hrActorOf(req), whoOf(req), idOf(req)));
});
hrJoiningRouter.put("/:who/:id/background-check", write, async (req, res) => {
  res.json(await saveHrBackgroundCheck(hrActorOf(req), whoOf(req), idOf(req), bodyOf(req)));
});
hrJoiningRouter.post("/:who/:id/background-check/report", hrDocumentUploadRateLimit, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, ([file]) => {
    if (!file) throw new AppError(422, "Choose the report first.", { code: "HR_BACKGROUND_INVALID" });
    return addHrBackgroundReport(hrActorOf(req), whoOf(req), idOf(req), file);
  });
});

hrJoiningRouter.get("/:who/:id/letters", hrStaffLetterRateLimit, async (req, res) => {
  res.json(await listHrLetters(hrActorOf(req), whoOf(req), idOf(req)));
});
hrJoiningRouter.post("/:who/:id/letters", write, async (req, res) => {
  res.json(await createHrLetter(hrActorOf(req), whoOf(req), idOf(req), bodyOf(req)));
});

hrJoiningRouter.use(hrFormErrors("HR_JOINING_INVALID"), hrRouteErrors("hr-joining"));
