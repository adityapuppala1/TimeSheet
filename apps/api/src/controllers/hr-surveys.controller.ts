/**
 * Short surveys, mounted at /api/hr/surveys by hrmsRouter before /people. People only, and only while the module is on.
 * /mine has no line in the access log and no telemetry (utils/log-redact.ts): its time would say who sent an anonymous answer.
 *
 *   GET  /mine; POST /mine/:id/answers                                       everybody, what is open for them
 *   GET  /mine/media/:fileId; HR: GET /media/:fileId, /mention-people, POST /media     pictures, videos and mentions (hr-media-routes.ts)
 *   GET  /settings                                                           hr:config
 *   PUT  /settings                                                           a super admin or an HR Admin
 *   GET  /, /options, /:id, /:id/results; POST /count, /; PUT, DELETE /:id; POST /:id/publish, /extend, /close, /remind, /themes      HR
 */
import { Router, type Request } from "express";
import { hrAudienceCountSchema, hrStrictObject, permissions } from "@timesheet/shared";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrCultureAiRateLimit, hrJoiningMailRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrModuleOnly } from "../middleware/hr-module-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { countHrAudience, getHrAudienceOptions } from "../services/hr-audience.js";
import { getHrModuleSettings, saveHrModuleSettings } from "../services/hr-module-settings.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { answerHrSurvey, getMyHrSurveys, maySeeSurvey } from "../services/hr-surveys/answering.js";
import { assertSurveyWriter, surveyNotFound } from "../services/hr-surveys/core.js";
import { getHrSurveyResults, getHrSurveyThemes } from "../services/hr-surveys/results.js";
import { getHrSurvey, listHrSurveys, remindHrSurvey } from "../services/hr-surveys/views.js";
import { closeHrSurvey, createHrSurvey, extendHrSurvey, publishHrSurvey, removeHrSurvey, saveHrSurvey } from "../services/hr-surveys/write.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";
import { hrWriterOf, mountHrMedia } from "./hr-media-routes.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const meOf = (req: Request) => req.user!.id;

export const hrSurveysRouter = Router();
hrSurveysRouter.use(hrNoStore, hrSignedIn);
const moduleOn = hrModuleOnly("surveys");
const write = hrWriteRateLimit("surveys");

/* ---------- Settings ---------- */

hrSurveysRouter.get("/settings", requireHrAccess(permissions.HR_CONFIG), moduleOn, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrModuleSettings("surveys"));
});
hrSurveysRouter.put("/settings", requireHrSettings, moduleOn, write, async (req, res) => {
  res.json(await saveHrModuleSettings(hrActorOf(req), "surveys", bodyOf(req)));
});

hrSurveysRouter.use(hrSupportPeopleOnly, moduleOn);

hrSurveysRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : surveyNotFound());
});

mountHrMedia(hrSurveysRouter, { area: "surveys", assertWriter: hrWriterOf(assertSurveyWriter), maySee: maySeeSurvey });

/* ---------- Everybody ---------- */

hrSurveysRouter.get("/mine", async (req, res) => {
  res.json(await getMyHrSurveys(meOf(req), req.query));
});
hrSurveysRouter.post("/mine/:id/answers", write, async (req, res) => {
  res.json(await answerHrSurvey(meOf(req), idOf(req), bodyOf(req)));
});

/* ---------- HR ---------- */

hrSurveysRouter.get("/", async (req, res) => {
  res.json(await listHrSurveys(hrActorOf(req), req.query));
});
hrSurveysRouter.get("/options", async (req, res) => {
  nothing.parse(req.query);
  assertSurveyWriter(hrActorOf(req));
  const [options, settings] = await Promise.all([getHrAudienceOptions(), getHrModuleSettings("surveys")]);
  res.json({ ...options, anonymousByDefault: settings.anonymousByDefault });
});
hrSurveysRouter.post("/count", write, async (req, res) => {
  assertSurveyWriter(hrActorOf(req));
  res.json({ people: await countHrAudience(hrAudienceCountSchema.parse(bodyOf(req)).audience) });
});
hrSurveysRouter.post("/", write, async (req, res) => {
  res.json(await createHrSurvey(hrActorOf(req), bodyOf(req)));
});
hrSurveysRouter.get("/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrSurvey(hrActorOf(req), idOf(req)));
});
hrSurveysRouter.get("/:id/results", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrSurveyResults(hrActorOf(req), idOf(req)));
});
hrSurveysRouter.put("/:id", write, async (req, res) => {
  res.json(await saveHrSurvey(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrSurveysRouter.delete("/:id", write, async (req, res) => {
  await removeHrSurvey(hrActorOf(req), idOf(req), bodyOf(req));
  res.status(204).end();
});
hrSurveysRouter.post("/:id/publish", write, async (req, res) => {
  res.json(await publishHrSurvey(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrSurveysRouter.post("/:id/extend", write, async (req, res) => {
  res.json(await extendHrSurvey(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrSurveysRouter.post("/:id/close", write, async (req, res) => {
  res.json(await closeHrSurvey(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrSurveysRouter.post("/:id/remind", hrJoiningMailRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await remindHrSurvey(hrActorOf(req), idOf(req)));
});
hrSurveysRouter.post("/:id/themes", hrCultureAiRateLimit, async (req, res) => {
  res.json(await getHrSurveyThemes(hrActorOf(req), idOf(req), bodyOf(req)));
});

hrSurveysRouter.use(hrFormErrors("HR_SURVEY_INVALID"), hrRouteErrors("hr-surveys"));
