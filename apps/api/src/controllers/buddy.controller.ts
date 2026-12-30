/**
 * Buddy Chat, mounted at /api/buddy: may I use it, and the workspace's settings. Chats, messages, groups and buddies are in
 * buddy-chats.controller.ts, the live connection in buddy-live.controller.ts, cards for links in buddy-cards.controller.ts, AI help in buddy-ai.controller.ts,
 * investigations in buddy-investigations.controller.ts, Private chat in buddy-private.controller.ts.
 *
 *   GET /status              every signed-in person; never a refusal, so the menu can ask
 *   GET /settings            super admin
 *   PUT /settings            super admin; the whole form, with the version it was read with
 *   GET /dashboard           super admin, also one who may not use the chat, and while it is off or not in the plan: totals and open problems
 */
import { buddyDashboardQuery } from "@timesheet/shared";
import { Router, type Request, type Response, type NextFunction } from "express";
import { requireTenantContext } from "../config/tenant-context.js";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { buddyAiRouter } from "./buddy-ai.controller.js";
import { buddyCardsRouter } from "./buddy-cards.controller.js";
import { buddyChatsRouter, buddyFaults } from "./buddy-chats.controller.js";
import { buddyInvestigationsRouter } from "./buddy-investigations.controller.js";
import { buddyLiveRouter } from "./buddy-live.controller.js";
import { buddyPrivateRouter } from "./buddy-private.controller.js";
import { getBuddyDashboard } from "../services/buddy/dashboard/view.js";
import { getBuddyStatus } from "../services/buddy/gate.js";
import { checkBuddyStreams } from "../services/buddy/live/hub.js";
import { decideProposal } from "../services/buddy/investigations/proposals.js";
import { getBuddySettings, saveBuddySettings } from "../services/buddy/settings.js";

export const buddyRouter = Router();

/** Nothing of Buddy Chat is kept by a browser or a proxy. */
buddyRouter.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

buddyRouter.get("/status", requireAuth, async (req, res) => {
  res.json(await getBuddyStatus(req.user!));
});

buddyRouter.get("/settings", requireAuth, requireSuperAdmin, async (req, res) => {
  res.json(await getBuddySettings(req.user!.id));
});

buddyRouter.put("/settings", requireAuth, requireSuperAdmin, async (req, res) => {
  const saved = await saveBuddySettings({ id: req.user!.id, ip: req.ip, sessionId: req.sessionId }, req.body ?? {});
  checkBuddyStreams(requireTenantContext().orgId);
  res.json(saved);
});

/** Another super admin confirms or refuses proposed approvers of investigations. */
buddyRouter.post("/settings/approvers", requireAuth, requireSuperAdmin, async (req, res) => {
  await decideProposal({ id: req.user!.id, ip: req.ip, sessionId: req.sessionId }, req.body ?? {});
  res.json(await getBuddySettings(req.user!.id));
});

buddyRouter.get("/dashboard", requireAuth, requireSuperAdmin, async (req, res) => {
  res.json(await getBuddyDashboard(buddyDashboardQuery.parse(req.query).days, req.user!.id));
});

buddyLiveRouter.use(buddyFaults);
buddyRouter.use(buddyLiveRouter);
buddyCardsRouter.use(buddyFaults);
buddyRouter.use(buddyCardsRouter);
buddyAiRouter.use(buddyFaults);
buddyRouter.use(buddyAiRouter);
buddyInvestigationsRouter.use(buddyFaults);
buddyRouter.use(buddyInvestigationsRouter);
buddyPrivateRouter.use(buddyFaults);
buddyRouter.use("/private", buddyPrivateRouter);
buddyRouter.use(buddyChatsRouter);
