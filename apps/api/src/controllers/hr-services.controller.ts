/**
 * Outside services for hiring, mounted at /api/hr/services by hrmsRouter before /people. People only, and only while the module is on.
 *
 *   GET  /setup, /setup/:kind/log                                   hr:config
 *   PUT  /setup/:kind; POST /setup/:kind/test, /new-secret, /disconnect   a super admin: whoever holds the keys
 *   GET  /setup/left; POST /setup/left/:id/done                     hr:config: still to delete at a service, and done by hand. Also while
 *                                                                   the module is off: what was sent is still there
 *   GET, POST /<part>/of/:id                                        the job, application or offer it belongs to
 *   POST /<part>/:id/<step>; POST /checks/:id/finish
 *   POST, GET /checks/:id/file, /signatures/:id/file                the report, the signed letter
 *
 * <part>: postings, checks, signatures. Who may do what is decided per item in hr-connectors/requests.ts.
 */
import { Router, type Request } from "express";
import { hrServiceKinds, HR_SERVICE_PATHS, hrServiceSteps, hrStrictObject, permissions, type HrServiceKind } from "@timesheet/shared";
import { requireHrAccess, requireHrReachSettings } from "../middleware/hr-access.js";
import { hrSupportDownloadRateLimit, hrSupportUploadRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrModuleOnly } from "../middleware/hr-module-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { connectHrService, disconnectHrService, finishHrServiceLeftover, getHrServiceLeft, getHrServiceLog, getHrServiceSetup, renewHrServiceSecret, testHrService } from "../services/hr-connectors/connections.js";
import { hrServiceNotFound } from "../services/hr-connectors/core.js";
import { finishHrCheck, getHrServicePanel, openHrServiceFile, startHrService, stepHrService, uploadHrServiceFile } from "../services/hr-connectors/requests.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, oneHrFile, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);
function kindIn(req: Request): HrServiceKind {
  const kind = hrServiceKinds.find((k) => k === req.params.kind);
  if (!kind) throw hrServiceNotFound();
  return kind;
}

export const hrServicesRouter = Router();
hrServicesRouter.use(hrNoStore, hrSignedIn);
const moduleOn = hrModuleOnly("connectors");
const write = hrWriteRateLimit("services");

/* ---------- Settings ---------- */

const seesSetup = requireHrAccess(permissions.HR_CONFIG);
hrServicesRouter.get("/setup", seesSetup, moduleOn, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrServiceSetup(hrActorOf(req)));
});
hrServicesRouter.get("/setup/:kind/log", seesSetup, moduleOn, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrServiceLog(kindIn(req)));
});
hrServicesRouter.get("/setup/left", seesSetup, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrServiceLeft());
});
hrServicesRouter.post("/setup/left/:id/done", seesSetup, hrSupportPeopleOnly, write, async (req, res) => {
  nothing.parse(bodyOf(req));
  if (!isHrRouteId(req.params.id)) throw hrServiceNotFound();
  res.json(await finishHrServiceLeftover(hrActorOf(req), idOf(req)));
});
hrServicesRouter.put("/setup/:kind", requireHrReachSettings, moduleOn, write, async (req, res) => {
  res.json(await connectHrService(hrActorOf(req), kindIn(req), bodyOf(req)));
});
hrServicesRouter.post("/setup/:kind/test", requireHrReachSettings, moduleOn, write, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await testHrService(hrActorOf(req), kindIn(req)));
});
hrServicesRouter.post("/setup/:kind/new-secret", requireHrReachSettings, moduleOn, write, async (req, res) => {
  res.json(await renewHrServiceSecret(hrActorOf(req), kindIn(req), bodyOf(req)));
});
hrServicesRouter.post("/setup/:kind/disconnect", requireHrReachSettings, moduleOn, write, async (req, res) => {
  res.json(await disconnectHrService(hrActorOf(req), kindIn(req), bodyOf(req)));
});

/* ---------- Postings, checks, signatures ---------- */

hrServicesRouter.use(hrSupportPeopleOnly, moduleOn);
hrServicesRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : hrServiceNotFound());
});

for (const kind of hrServiceKinds) {
  const part = `/${HR_SERVICE_PATHS[kind]}`;
  hrServicesRouter.get(`${part}/of/:id`, async (req, res) => {
    nothing.parse(req.query);
    res.json(await getHrServicePanel(hrActorOf(req), kind, idOf(req)));
  });
  hrServicesRouter.post(`${part}/of/:id`, write, async (req, res) => {
    res.json(await startHrService(hrActorOf(req), kind, idOf(req), bodyOf(req)));
  });
  for (const step of hrServiceSteps) {
    hrServicesRouter.post(`${part}/:id/${step}`, write, async (req, res) => {
      res.json(await stepHrService(hrActorOf(req), kind, idOf(req), step, bodyOf(req)));
    });
  }
  if (kind === "JOB_BOARD") continue;
  hrServicesRouter.post(`${part}/:id/file`, hrSupportUploadRateLimit, ...receiveHrFiles("file"), async (req, res) => {
    await answerWithHrFiles(req, res, async (files) => uploadHrServiceFile(hrActorOf(req), kind, idOf(req), hrFormOf(req), oneHrFile(files, "Choose the file first.")));
  });
  // Opening the file is on record, so a HEAD must not do it.
  hrServicesRouter.head(`${part}/:id/file`, hrRefuseHead);
  hrServicesRouter.get(`${part}/:id/file`, hrSupportDownloadRateLimit, async (req, res) => {
    nothing.parse(req.query);
    const { bytes, mime, name } = await openHrServiceFile(hrActorOf(req), kind, idOf(req));
    sendHrDocument(res, bytes, mime, name);
  });
}
hrServicesRouter.post("/checks/:id/finish", write, async (req, res) => {
  res.json(await finishHrCheck(hrActorOf(req), idOf(req), bodyOf(req)));
});

hrServicesRouter.use(hrFormErrors("HR_SERVICE_INVALID"), hrRouteErrors("hr-services"));
