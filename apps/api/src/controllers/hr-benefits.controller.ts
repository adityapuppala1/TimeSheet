/**
 * Benefits, mounted at /api/hr/benefits by hrmsRouter before /people. People only, and only while the module is on.
 *
 *   GET  /mine; POST /mine/events, /mine/family, /mine/choices and what is under them     everybody, their own
 *   GET  /files/:id                       a plan's document: who may choose the plan; a card: its person; both: hr:benefits
 *   GET  /settings; PUT /settings         hr:config; a super admin or an HR Admin
 *   the rest: plans, costs, windows, choices, insurer files                                hr:benefits
 *
 * Every opening of one person's benefits, of a card and of an insurer file is on record before it is answered (services/hr-benefits).
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { requireHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrSupportDownloadRateLimit, hrSupportUploadRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrModuleOnly } from "../middleware/hr-module-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { chooseBenefit, decideBenefitChoice, decideMemberChange, endBenefitCover, getBenefitChoice, listBenefitChoices, saveBenefitCard, saveMyNominees, undoBenefitEnd, withdrawMyChoice } from "../services/hr-benefits/choices.js";
import { benefitNotFound, type HrBenefitActor } from "../services/hr-benefits/core.js";
import { addFamilyMember, removeFamilyMember, reportLifeEvent, saveFamilyMember, withdrawLifeEvent } from "../services/hr-benefits/family.js";
import { openBenefitFile, removeBenefitFile, uploadCard, uploadPlanFile } from "../services/hr-benefits/files.js";
import { closeInsurerMonth, downloadInsurerFile, getInsurerFiles, previewInsurerFile } from "../services/hr-benefits/insurer.js";
import { confirmLeaver, getBenefitAttention } from "../services/hr-benefits/leaving.js";
import { getMyBenefits } from "../services/hr-benefits/mine.js";
import { addBenefitCost, archiveBenefitPlan, cancelBenefitWindow, createBenefitPlan, createBenefitWindow, getBenefitPlan, getBenefitPlans, getBenefitWindows, removeBenefitCost, saveBenefitPlan, saveBenefitWindow } from "../services/hr-benefits/plans.js";
import { getHrModuleSettings, saveHrModuleSettings } from "../services/hr-module-settings.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, oneHrFile, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

export const hrBenefitsRouter = Router();
hrBenefitsRouter.use(hrNoStore, hrSignedIn);
const moduleOn = hrModuleOnly("benefits");
const write = hrWriteRateLimit("benefits");

/* ---------- Settings ---------- */

hrBenefitsRouter.get("/settings", requireHrAccess(permissions.HR_CONFIG), moduleOn, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrModuleSettings("benefits"));
});
hrBenefitsRouter.put("/settings", requireHrSettings, moduleOn, write, async (req, res) => {
  res.json(await saveHrModuleSettings(hrActorOf(req), "benefits", bodyOf(req)));
});

/** Everybody signed in who is a person, while the module is on. */
const people: RequestHandler[] = [hrSupportPeopleOnly, moduleOn];
/** The key first, so that nobody without it learns from the answer whether the module is on. */
const desk: RequestHandler[] = [requireHrAccess(permissions.HR_BENEFITS), ...people];

hrBenefitsRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : benefitNotFound());
});

type Change = (actor: HrBenefitActor, id: string, body: unknown) => Promise<unknown>;
const withoutBody =
  (run: (actor: HrBenefitActor, id: string) => Promise<unknown>): Change =>
  async (actor, id, body) => {
    nothing.parse(body);
    return run(actor, id);
  };
const withoutId =
  (run: (actor: HrBenefitActor, body: unknown) => Promise<unknown>): Change =>
  (actor, _id, body) =>
    run(actor, body);

/* ---------- Everybody ---------- */

hrBenefitsRouter.get("/mine", ...people, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getMyBenefits(hrActorOf(req)));
});
const MINE: ReadonlyArray<["post" | "put" | "delete", string, Change]> = [
  ["post", "/mine/events", withoutId(reportLifeEvent)],
  ["post", "/mine/events/:id/withdraw", withoutBody(withdrawLifeEvent)],
  ["post", "/mine/family", withoutId(addFamilyMember)],
  ["put", "/mine/family/:id", saveFamilyMember],
  ["delete", "/mine/family/:id", removeFamilyMember],
  ["post", "/mine/choices", withoutId(chooseBenefit)],
  ["post", "/mine/choices/:id/withdraw", withdrawMyChoice],
  ["put", "/mine/choices/:id/nominees", saveMyNominees]
];
for (const [method, path, run] of MINE) {
  hrBenefitsRouter[method](path, ...people, write, async (req, res) => {
    res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}
// An opening is on record, so a HEAD must not make one.
hrBenefitsRouter.head("/files/:id", hrRefuseHead);
hrBenefitsRouter.get("/files/:id", ...people, hrSupportDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { bytes, mime, name } = await openBenefitFile(hrActorOf(req), idOf(req));
  sendHrDocument(res, bytes, mime, name);
});

/* ---------- The desk ---------- */

hrBenefitsRouter.get("/plans", ...desk, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getBenefitPlans(hrActorOf(req)));
});
hrBenefitsRouter.get("/plans/:id", ...desk, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getBenefitPlan(hrActorOf(req), idOf(req)));
});
hrBenefitsRouter.get("/windows", ...desk, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getBenefitWindows(hrActorOf(req)));
});
hrBenefitsRouter.get("/choices", ...desk, async (req, res) => {
  res.json(await listBenefitChoices(hrActorOf(req), req.query));
});
hrBenefitsRouter.get("/attention", ...desk, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getBenefitAttention(hrActorOf(req)));
});
hrBenefitsRouter.head("/choices/:id", hrRefuseHead);
hrBenefitsRouter.get("/choices/:id", ...desk, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getBenefitChoice(hrActorOf(req), idOf(req)));
});
hrBenefitsRouter.get("/plans/:id/insurer", ...desk, async (req, res) => {
  nothing.parse(req.query);
  res.json(await getInsurerFiles(hrActorOf(req), idOf(req)));
});
hrBenefitsRouter.head("/plans/:id/insurer/preview", hrRefuseHead);
hrBenefitsRouter.get("/plans/:id/insurer/preview", ...desk, hrSupportDownloadRateLimit, async (req, res) => {
  res.json(await previewInsurerFile(hrActorOf(req), idOf(req), req.query));
});
hrBenefitsRouter.head("/insurer/:id/download", hrRefuseHead);
hrBenefitsRouter.get("/insurer/:id/download", ...desk, hrSupportDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { text, name } = await downloadInsurerFile(hrActorOf(req), idOf(req));
  sendHrDocument(res, Buffer.from(text, "utf8"), "text/csv; charset=utf-8", name);
});

const DESK: ReadonlyArray<["post" | "put" | "delete", string, Change]> = [
  ["post", "/plans", withoutId(createBenefitPlan)],
  ["put", "/plans/:id", saveBenefitPlan],
  ["post", "/plans/:id/archive", archiveBenefitPlan],
  ["post", "/plans/:id/costs", addBenefitCost],
  ["post", "/plans/:id/costs/remove", removeBenefitCost],
  ["post", "/plans/:id/insurer", closeInsurerMonth],
  ["post", "/windows", withoutId(createBenefitWindow)],
  ["put", "/windows/:id", saveBenefitWindow],
  ["post", "/windows/:id/cancel", cancelBenefitWindow],
  ["post", "/choices/:id/decide", decideBenefitChoice],
  ["post", "/choices/:id/end", endBenefitCover],
  ["post", "/choices/:id/undo-end", undoBenefitEnd],
  ["post", "/choices/:id/member", decideMemberChange],
  ["post", "/choices/:id/card", saveBenefitCard],
  ["post", "/attention/:id/confirm", confirmLeaver],
  ["delete", "/files/:id", withoutBody(removeBenefitFile)]
];
for (const [method, path, run] of DESK) {
  hrBenefitsRouter[method](path, ...desk, write, async (req, res) => {
    res.json((await run(hrActorOf(req), idOf(req), bodyOf(req))) ?? { ok: true });
  });
}
hrBenefitsRouter.post("/plans/:id/files", ...desk, hrSupportUploadRateLimit, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => {
    await uploadPlanFile(hrActorOf(req), idOf(req), hrFormOf(req), oneHrFile(files, "Choose a document first."));
    return getBenefitPlan(hrActorOf(req), idOf(req));
  });
});
hrBenefitsRouter.post("/choices/:id/card-file", ...desk, hrSupportUploadRateLimit, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => {
    await uploadCard(hrActorOf(req), idOf(req), hrFormOf(req), oneHrFile(files, "Choose the card first."));
    return getBenefitChoice(hrActorOf(req), idOf(req));
  });
});

hrBenefitsRouter.use(hrFormErrors("HR_BENEFIT_INVALID"), hrRouteErrors("hr-benefits"));
