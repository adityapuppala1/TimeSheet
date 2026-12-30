/** The platform's legal rules as a workspace sees them: read only, with source and state, and its own months that used a rule withdrawn since. */
import type { HrSalaryRulesView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { getPayrollRules } from "../salary-tax/rules.service.js";
import { hasRight, getSalarySettings } from "./access.js";
import { idList, salaryNotFound, type SalaryActor } from "./core.js";

export async function getSalaryRules(actor: SalaryActor): Promise<HrSalaryRulesView> {
  const settings = await getSalarySettings();
  if (!(["prepare", "approve", "setup", "view"] as const).some((r) => hasRight(actor, settings, r))) throw salaryNotFound();
  const [{ platform, rules }, runs] = await Promise.all([getPayrollRules(""), prisma.hrSalaryRun.findMany({ where: { state: { in: ["APPROVED", "PAID"] } }, select: { month: true, ruleIds: true }, orderBy: { month: "asc" } })]);
  return {
    lastCheckOn: platform.lastCheckOn,
    approval: platform.approvalOutdated ? null : platform.approval,
    // Who works for the platform is not the customer's business.
    rules: rules.map(({ enteredBy: _enteredBy, approvedBy: _approvedBy, can: _can, version: _version, ...rule }) => ({ ...rule, usedInMonths: rule.state === "WITHDRAWN" ? runs.filter((r) => idList(r.ruleIds).includes(rule.id)).map((r) => r.month) : [] }))
  };
}
