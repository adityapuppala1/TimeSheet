/**
 * The training register, mounted at /api/hr/training by hrmsRouter before /people. People only, and only while the module is on.
 *
 *   GET  /mine; POST /mine/:id/finish, /session, /goal, /certificate (a file)      everybody, their own courses
 *   GET  /team                                                                     a manager: how far their people are
 *   GET  /entries/:entryId                                                         those who may see that performance entry
 *   GET  /certificates/:fileId                                                     the person, and HR
 *   GET  /settings; PUT /settings                                                  hr:config; a super admin or an HR Admin
 *   GET  /, /options, /records, /records/export, /courses/:id; POST and PUT below  HR
 */
import { Router, type Request } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrSupportDownloadRateLimit, hrSupportUploadRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrModuleOnly } from "../middleware/hr-module-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { getHrModuleSettings, saveHrModuleSettings } from "../services/hr-module-settings.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { checkTrainingCertificate, openTrainingCertificate, uploadMyCertificate } from "../services/hr-training/certificates.js";
import { trainingNotFound, type HrTrainingActor } from "../services/hr-training/core.js";
import { chooseMySession, finishMyTraining, getEntryTraining, getMyTraining, getTeamTraining, linkMyGoal } from "../services/hr-training/mine.js";
import { exportTrainingRecords, listTrainingRecords } from "../services/hr-training/records.js";
import {
  addTrainingSession,
  archiveTrainingCourse,
  assignTraining,
  cancelTrainingSession,
  chooseTrainingSession,
  createTrainingCourse,
  endTrainingRule,
  finishTraining,
  getTrainingCourse,
  getTrainingOptions,
  getTrainingRegister,
  saveTrainingCourse,
  saveTrainingSession,
  takeBackTraining
} from "../services/hr-training/register.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, oneHrFile, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

export const hrTrainingRouter = Router();
hrTrainingRouter.use(hrNoStore, hrSignedIn);
const moduleOn = hrModuleOnly("training");
const write = hrWriteRateLimit("training");

/* ---------- Settings ---------- */

hrTrainingRouter.get("/settings", requireHrAccess(permissions.HR_CONFIG), moduleOn, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrModuleSettings("training"));
});
hrTrainingRouter.put("/settings", requireHrSettings, moduleOn, write, async (req, res) => {
  res.json(await saveHrModuleSettings(hrActorOf(req), "training", bodyOf(req)));
});

hrTrainingRouter.use(hrSupportPeopleOnly, moduleOn);

hrTrainingRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : trainingNotFound());
});

/* ---------- Everybody ---------- */

hrTrainingRouter.get("/mine", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getMyTraining(hrActorOf(req)));
});
hrTrainingRouter.post("/mine/:id/certificate", hrSupportUploadRateLimit, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => uploadMyCertificate(hrActorOf(req), idOf(req), hrFormOf(req), oneHrFile(files, "Choose the certificate first.")));
});
type Change = (actor: HrTrainingActor, id: string, body: unknown) => Promise<unknown>;
const MINE: ReadonlyArray<[string, Change]> = [
  ["finish", finishMyTraining],
  ["session", chooseMySession],
  ["goal", linkMyGoal]
];
for (const [path, run] of MINE) {
  hrTrainingRouter.post(`/mine/:id/${path}`, write, async (req, res) => {
    res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}
hrTrainingRouter.get("/team", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getTeamTraining(hrActorOf(req)));
});
hrTrainingRouter.get("/entries/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getEntryTraining(hrActorOf(req), idOf(req)));
});
hrTrainingRouter.head("/certificates/:id", hrRefuseHead);
hrTrainingRouter.get("/certificates/:id", hrSupportDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { bytes, mime, name } = await openTrainingCertificate(hrActorOf(req), idOf(req));
  sendHrDocument(res, bytes, mime, name);
});

/* ---------- HR ---------- */

hrTrainingRouter.get("/", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getTrainingRegister(hrActorOf(req)));
});
hrTrainingRouter.get("/options", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getTrainingOptions(hrActorOf(req)));
});
hrTrainingRouter.get("/records", async (req, res) => {
  res.json(await listTrainingRecords(hrActorOf(req), req.query));
});
// The export is on record, so a HEAD must not make one.
hrTrainingRouter.head("/records/export", hrRefuseHead);
hrTrainingRouter.get("/records/export", hrSupportDownloadRateLimit, async (req, res) => {
  const { text, name } = await exportTrainingRecords(hrActorOf(req), req.query);
  sendHrDocument(res, Buffer.from(text, "utf8"), "text/csv; charset=utf-8", name);
});
hrTrainingRouter.get("/courses/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getTrainingCourse(hrActorOf(req), idOf(req)));
});
hrTrainingRouter.post("/courses", write, async (req, res) => {
  res.json(await createTrainingCourse(hrActorOf(req), bodyOf(req)));
});

const withoutBody =
  (run: (actor: HrTrainingActor, id: string) => Promise<unknown>): Change =>
  async (actor, id, body) => {
    nothing.parse(body);
    return run(actor, id);
  };
const CHANGES: ReadonlyArray<["post" | "put", string, Change]> = [
  ["put", "/courses/:id", saveTrainingCourse],
  ["post", "/courses/:id/archive", archiveTrainingCourse],
  ["post", "/courses/:id/sessions", addTrainingSession],
  ["post", "/courses/:id/assign", assignTraining],
  ["put", "/sessions/:id", saveTrainingSession],
  ["post", "/sessions/:id/cancel", withoutBody(cancelTrainingSession)],
  ["post", "/rules/:id/end", withoutBody(endTrainingRule)],
  ["post", "/records/:id/finish", finishTraining],
  ["post", "/records/:id/session", chooseTrainingSession],
  ["post", "/records/:id/check", checkTrainingCertificate],
  ["post", "/records/:id/take-back", takeBackTraining]
];
for (const [method, path, run] of CHANGES) {
  hrTrainingRouter[method](path, write, async (req, res) => {
    res.json((await run(hrActorOf(req), idOf(req), bodyOf(req))) ?? { ok: true });
  });
}

hrTrainingRouter.use(hrFormErrors("HR_TRAINING_INVALID"), hrRouteErrors("hr-training"));
