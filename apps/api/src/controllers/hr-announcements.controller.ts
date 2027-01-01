/**
 * News from HR, mounted at /api/hr/announcements by hrmsRouter before /people. People only, and only while the module is on.
 *
 *   GET  /mine; POST /mine/:id/read, /mine/:id/confirm                       everybody, what is meant for them
 *   GET  /mine/media/:fileId; HR: GET /media/:fileId, /mention-people, POST /media     pictures, videos and mentions (hr-media-routes.ts)
 *   GET  /settings                                                           hr:config
 *   PUT  /settings                                                           a super admin or an HR Admin
 *   GET  / (page), /options, /:id, /:id/people; POST /count, /, /wording; PUT, DELETE /:id; POST /:id/publish, /withdraw, /remind      HR
 */
import { Router, type Request } from "express";
import { hrAudienceCountSchema, hrStrictObject, permissions } from "@timesheet/shared";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrCultureAiRateLimit, hrJoiningMailRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrModuleOnly } from "../middleware/hr-module-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { announcementNotFound, assertAnnouncementWriter } from "../services/hr-announcements/core.js";
import { confirmHrAnnouncement, getMyHrAnnouncements, maySeeAnnouncement, readHrAnnouncement } from "../services/hr-announcements/mine.js";
import { getHrAnnouncement, getHrAnnouncementPeople, listHrAnnouncements, remindHrAnnouncement } from "../services/hr-announcements/views.js";
import { createHrAnnouncement, publishHrAnnouncement, removeHrAnnouncement, saveHrAnnouncement, withdrawHrAnnouncement } from "../services/hr-announcements/write.js";
import { countHrAudience, getHrAudienceOptions } from "../services/hr-audience.js";
import { rewordHrAnnouncement } from "../services/hr-culture-ai.js";
import { getHrModuleSettings, saveHrModuleSettings } from "../services/hr-module-settings.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrSignedIn, isHrRouteId } from "./hr-documents.controller.js";
import { hrWriterOf, mountHrMedia } from "./hr-media-routes.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
const meOf = (req: Request) => req.user!.id;

export const hrAnnouncementsRouter = Router();
hrAnnouncementsRouter.use(hrNoStore, hrSignedIn);
const moduleOn = hrModuleOnly("announcements");
const write = hrWriteRateLimit("announcements");

/* ---------- Settings ---------- */

hrAnnouncementsRouter.get("/settings", requireHrAccess(permissions.HR_CONFIG), moduleOn, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrModuleSettings("announcements"));
});
hrAnnouncementsRouter.put("/settings", requireHrSettings, moduleOn, write, async (req, res) => {
  res.json(await saveHrModuleSettings(hrActorOf(req), "announcements", bodyOf(req)));
});

hrAnnouncementsRouter.use(hrSupportPeopleOnly, moduleOn);

hrAnnouncementsRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : announcementNotFound());
});

mountHrMedia(hrAnnouncementsRouter, { area: "announcements", assertWriter: hrWriterOf(assertAnnouncementWriter), maySee: maySeeAnnouncement });

/* ---------- Everybody ---------- */

hrAnnouncementsRouter.get("/mine", async (req, res) => {
  res.json(await getMyHrAnnouncements(meOf(req), req.query));
});
hrAnnouncementsRouter.post("/mine/:id/read", write, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await readHrAnnouncement(meOf(req), idOf(req)));
});
hrAnnouncementsRouter.post("/mine/:id/confirm", write, async (req, res) => {
  res.json(await confirmHrAnnouncement(meOf(req), idOf(req), bodyOf(req)));
});

/* ---------- HR ---------- */

hrAnnouncementsRouter.get("/", async (req, res) => {
  res.json(await listHrAnnouncements(hrActorOf(req), req.query));
});
hrAnnouncementsRouter.get("/options", async (req, res) => {
  nothing.parse(req.query);
  assertAnnouncementWriter(hrActorOf(req));
  const [options, settings] = await Promise.all([getHrAudienceOptions(), getHrModuleSettings("announcements")]);
  res.json({ ...options, emailByDefault: settings.emailByDefault });
});
hrAnnouncementsRouter.post("/count", write, async (req, res) => {
  assertAnnouncementWriter(hrActorOf(req));
  res.json({ people: await countHrAudience(hrAudienceCountSchema.parse(bodyOf(req)).audience) });
});
hrAnnouncementsRouter.post("/wording", hrCultureAiRateLimit, async (req, res) => {
  assertAnnouncementWriter(hrActorOf(req));
  res.json(await rewordHrAnnouncement(bodyOf(req), meOf(req)));
});
hrAnnouncementsRouter.post("/", write, async (req, res) => {
  res.json(await createHrAnnouncement(hrActorOf(req), bodyOf(req)));
});
hrAnnouncementsRouter.get("/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrAnnouncement(hrActorOf(req), idOf(req)));
});
hrAnnouncementsRouter.get("/:id/people", async (req, res) => {
  res.json(await getHrAnnouncementPeople(hrActorOf(req), idOf(req), req.query));
});
hrAnnouncementsRouter.put("/:id", write, async (req, res) => {
  res.json(await saveHrAnnouncement(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAnnouncementsRouter.delete("/:id", write, async (req, res) => {
  await removeHrAnnouncement(hrActorOf(req), idOf(req), bodyOf(req));
  res.status(204).end();
});
hrAnnouncementsRouter.post("/:id/publish", write, async (req, res) => {
  res.json(await publishHrAnnouncement(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAnnouncementsRouter.post("/:id/withdraw", write, async (req, res) => {
  res.json(await withdrawHrAnnouncement(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAnnouncementsRouter.post("/:id/remind", hrJoiningMailRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await remindHrAnnouncement(hrActorOf(req), idOf(req)));
});

hrAnnouncementsRouter.use(hrFormErrors("HR_ANNOUNCEMENT_INVALID"), hrRouteErrors("hr-announcements"));
