/**
 * The legal rules of salary and tax, mounted at /api/platform-admin/payroll-rules by the console router, which has signed the operator in.
 *
 *   GET    /                        every platform role
 *   POST   /, /load-drafts; PUT /:id; POST /:id/end, /:id/withdraw      platform:operate
 *   POST   /:id/approve             OWNER, and never somebody who wrote on the rule
 *   PUT    /platform                OWNER: the switch and the day of the last check
 *   POST   /platform/approval       OWNER, with a reason: 202, it waits for ANOTHER owner in the console's approvals
 *   POST   /platform/approval/withdraw      OWNER, with a reason, at once
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrStrictObject, platformCapabilities, type PayrollRulesView } from "@timesheet/shared";
import { requirePlatformCapability, requirePlatformReason, requirePlatformRole } from "../middleware/platform-admin-auth.js";
import { AppError } from "../middleware/error.js";
import { platformAuditFor } from "../services/platform-audit.service.js";
import { approvePayrollRule, askPayrollApproval, endPayrollRule, enterPayrollRule, getPayrollRules, loadRuleDrafts, savePayrollPlatform, savePayrollRule, withdrawPayrollApproval, withdrawPayrollRule, type PlatformActor } from "../services/salary-tax/rules.service.js";
import { hrFormErrors, isHrRouteId } from "./hr-documents.controller.js";

const operate = requirePlatformCapability(platformCapabilities.PLATFORM_OPERATE);
const owner = requirePlatformRole(["OWNER"]);
const nothing = hrStrictObject({});
const actorOf = (req: Request): PlatformActor => ({ id: req.platformAdmin!.id, label: req.platformAdmin!.email });
type Said = ReturnType<typeof platformAuditFor>;
type Change = (actor: PlatformActor, id: string, body: unknown, said: Said) => Promise<PayrollRulesView>;

export const payrollRulesRouter = Router();
payrollRulesRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
payrollRulesRouter.param("id", (_req, _res, next, id: unknown) => {
  next(isHrRouteId(id) ? undefined : new AppError(404, "This rule was not found.", { code: "PAYROLL_RULE_NOT_FOUND" }));
});
payrollRulesRouter.get("/", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getPayrollRules(req.platformAdmin!.id));
});
payrollRulesRouter.post("/platform/approval", owner, requirePlatformReason, async (req, res) => {
  res.status(202).json(await askPayrollApproval(actorOf(req), req.body ?? {}, { route: req.originalUrl.split("?")[0], method: req.method, reason: req.platformReason!, ipAddress: req.ip }));
});
payrollRulesRouter.post("/platform/approval/withdraw", owner, requirePlatformReason, async (req, res) => {
  res.json(await withdrawPayrollApproval(actorOf(req), req.body ?? {}, platformAuditFor(req)));
});
const ROUTES: ReadonlyArray<["post" | "put", string, RequestHandler, Change]> = [
  ["put", "/platform", owner, (actor, _id, body, said) => savePayrollPlatform(actor, body, said)],
  ["post", "/", operate, (actor, _id, body, said) => enterPayrollRule(actor, body, said)],
  ["post", "/load-drafts", operate, (actor, _id, body, said) => (nothing.parse(body), loadRuleDrafts(actor, said))],
  ["put", "/:id", operate, savePayrollRule],
  ["post", "/:id/approve", owner, approvePayrollRule],
  ["post", "/:id/end", operate, endPayrollRule],
  ["post", "/:id/withdraw", operate, withdrawPayrollRule]
];
for (const [method, path, may, run] of ROUTES) {
  payrollRulesRouter[method](path, may, async (req, res) => {
    res.json(await run(actorOf(req), String(req.params.id), req.body ?? {}, platformAuditFor(req)));
  });
}
payrollRulesRouter.use(hrFormErrors("PAYROLL_RULE_INVALID"));
