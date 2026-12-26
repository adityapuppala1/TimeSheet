/**
 * Company equipment (programme phase 5 D22 to D30), mounted at /api/hr/assets by hrmsRouter before /people. People only. The services
 * decide who may read and work (services/hr-assets/access.ts); reading the settings needs hr:config, changing them and the types a super admin.
 *
 *   GET  / (filters), /export.csv, /holders?q=, /:id
 *   GET  /settings                                                                    hr:config
 *   PUT  /settings; POST /types; PUT /types/:id; POST /types/:id/archive              super admin
 *   GET  /mine; POST /mine/:issueId/confirm                                           the person themselves
 *   GET  /people/:userId, /joiners/:joinerId                                          one person's
 *   POST /, /import; PUT, DELETE /:id; POST /:id/reserve, /issue, /return, /release, /repair, /restock, /lose, /retire, /remind
 */
import { Router, type Request } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrAssetExportRateLimit, hrAssetImportRateLimit, hrJoiningMailRateLimit, hrJoiningSearchRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { hrAssetNotFound, hrAssetWorker } from "../services/hr-assets/access.js";
import { searchHrAssetHolders } from "../services/hr-assets/holders.js";
import { confirmHrAsset, issueHrAsset, moveHrAsset, remindHrAsset, reserveHrAsset, returnHrAsset } from "../services/hr-assets/moves.js";
import { createHrAsset, importHrAssets, removeHrAsset, updateHrAsset } from "../services/hr-assets/register.js";
import { archiveHrAssetType, getHrAssetSettingsView, saveHrAssetSettings, saveHrAssetType } from "../services/hr-assets/settings.js";
import { exportHrAssets, getHrAsset, getHrJoinerAssets, getHrPersonAssets, getMyHrAssets, listHrAssets } from "../services/hr-assets/views.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

export const hrAssetsRouter = Router();
hrAssetsRouter.use(hrNoStore, hrSignedIn, hrSupportPeopleOnly);
const write = hrWriteRateLimit("assets");
const configure = requireHrAccess(permissions.HR_CONFIG);

for (const param of ["id", "issueId", "userId", "joinerId"]) {
  hrAssetsRouter.param(param, (_req, _res, next, id: unknown) => {
    next(isHrRouteId(id) ? undefined : hrAssetNotFound());
  });
}

hrAssetsRouter.get("/", async (req, res) => {
  res.json(await listHrAssets(hrActorOf(req), req.query));
});
hrAssetsRouter.post("/", write, async (req, res) => {
  res.json(await createHrAsset(hrActorOf(req), bodyOf(req)));
});
hrAssetsRouter.post("/import", hrAssetImportRateLimit, async (req, res) => {
  res.json(await importHrAssets(hrActorOf(req), bodyOf(req)));
});
hrAssetsRouter.head("/export.csv", hrRefuseHead);
hrAssetsRouter.get("/export.csv", hrAssetExportRateLimit, async (req, res) => {
  sendHrDocument(res, Buffer.from(await exportHrAssets(hrActorOf(req), req.query), "utf8"), "text/csv; charset=utf-8", "assets.csv");
});
hrAssetsRouter.get("/holders", hrJoiningSearchRateLimit, async (req, res) => {
  await hrAssetWorker(hrActorOf(req), "release");
  res.json(await searchHrAssetHolders(req.query));
});

/* ---------- Settings ---------- */

hrAssetsRouter.get("/settings", configure, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrAssetSettingsView());
});
hrAssetsRouter.put("/settings", requireHrSettings, write, async (req, res) => {
  res.json(await saveHrAssetSettings(hrActorOf(req), bodyOf(req)));
});
hrAssetsRouter.post("/types", requireHrSettings, write, async (req, res) => {
  res.json(await saveHrAssetType(hrActorOf(req), null, bodyOf(req)));
});
hrAssetsRouter.put("/types/:id", requireHrSettings, write, async (req, res) => {
  res.json(await saveHrAssetType(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAssetsRouter.post("/types/:id/archive", requireHrSettings, write, async (req, res) => {
  res.json(await archiveHrAssetType(hrActorOf(req), idOf(req), bodyOf(req)));
});

/* ---------- One person's ---------- */

hrAssetsRouter.get("/mine", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getMyHrAssets(hrActorOf(req)));
});
hrAssetsRouter.post("/mine/:issueId/confirm", write, async (req, res) => {
  res.json(await confirmHrAsset(hrActorOf(req), String(req.params.issueId), bodyOf(req)));
});
hrAssetsRouter.get("/people/:userId", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrPersonAssets(hrActorOf(req), String(req.params.userId)));
});
hrAssetsRouter.get("/joiners/:joinerId", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrJoinerAssets(hrActorOf(req), String(req.params.joinerId)));
});

/* ---------- One asset ---------- */

hrAssetsRouter.get("/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrAsset(hrActorOf(req), idOf(req)));
});
hrAssetsRouter.put("/:id", write, async (req, res) => {
  res.json(await updateHrAsset(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAssetsRouter.delete("/:id", write, async (req, res) => {
  await removeHrAsset(hrActorOf(req), idOf(req), bodyOf(req));
  res.status(204).end();
});
hrAssetsRouter.post("/:id/reserve", write, async (req, res) => {
  res.json(await reserveHrAsset(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAssetsRouter.post("/:id/issue", write, async (req, res) => {
  res.json(await issueHrAsset(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAssetsRouter.post("/:id/return", write, async (req, res) => {
  res.json(await returnHrAsset(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrAssetsRouter.post("/:id/remind", hrJoiningMailRateLimit, async (req, res) => {
  res.json(await remindHrAsset(hrActorOf(req), idOf(req), bodyOf(req)));
});
for (const action of ["release", "repair", "restock", "lose", "retire"] as const) {
  hrAssetsRouter.post(`/:id/${action}`, write, async (req, res) => {
    res.json(await moveHrAsset(hrActorOf(req), action, idOf(req), bodyOf(req)));
  });
}

hrAssetsRouter.use(hrFormErrors("HR_ASSET_INVALID"), hrRouteErrors("hr-assets"));
