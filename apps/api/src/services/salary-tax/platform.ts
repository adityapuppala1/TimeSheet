/** The platform's side of salary, as every workspace reads it: the switch, the overall approval and the list of legal rules. Never cached: taking an approval back counts at once. */
import { HR_SALARY_NOT_CHECKED } from "@timesheet/shared";
import { controlPrisma } from "../../config/control-prisma.js";
import type { PayrollRule } from "../../generated/control-client/index.js";
import { ENGINE_VERSION, type AnyRuleEntry, type RuleApproval } from "./engine/index.js";

export const PLATFORM_ROW = "default";
export const payrollPlatformRow = () => controlPrisma.payrollPlatform.findUnique({ where: { id: PLATFORM_ROW } });

export const isSalaryPlatformOn = async (): Promise<boolean> => (await payrollPlatformRow())?.enabled ?? false;

/** A professional has approved the rules and the examples as a whole, for the calculation as it is now. */
export async function isSalaryApprovedByProfessional(): Promise<boolean> {
  const row = await payrollPlatformRow();
  return row !== null && row.professionalName !== null && row.approvedEngineVersion === ENGINE_VERSION;
}
export const notCheckedText = (approved: boolean): string | null => (approved ? null : HR_SALARY_NOT_CHECKED);

function approvalOf(row: PayrollRule): RuleApproval {
  if (row.state === "APPROVED" && row.professionalName !== null && row.approvedAt !== null) return { state: "APPROVED", approvedBy: row.professionalName, approvedOn: row.professionalOn ?? row.approvedAt.toISOString().slice(0, 10) };
  return row.state === "WITHDRAWN" ? { state: "WITHDRAWN" } : { state: "DRAFT" };
}
export const ruleEntryOf = (row: PayrollRule): AnyRuleEntry =>
  ({
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    from: row.fromDay,
    to: row.toDay,
    source: { title: row.sourceTitle, reference: row.sourceReference, issuedOn: row.sourceIssuedOn, address: row.sourceAddress },
    approval: approvalOf(row),
    values: row.values
  }) as unknown as AnyRuleEntry;

/** Not a rule of the calculation: how a file for an authority or a bank is written (hr-salary/files.ts). No run reads one. */
export const FILE_FORMAT = "FILE_FORMAT";
/** Drafts too: one beside an approved entry stops the calculation. */
export async function loadLegalRules(): Promise<AnyRuleEntry[]> {
  const rows = await controlPrisma.payrollRule.findMany({ where: { state: { not: "WITHDRAWN" }, kind: { not: FILE_FORMAT } }, orderBy: [{ fromDay: "asc" }, { id: "asc" }] });
  return rows.map(ruleEntryOf);
}
/** The approved formats that hold on a day. A draft beside one stops it: somebody thinks the format is different. */
export async function loadFileFormats(day: string): Promise<{ formats: PayrollRule[]; stopped: ReadonlySet<string> }> {
  const rows = await controlPrisma.payrollRule.findMany({ where: { kind: FILE_FORMAT, state: { not: "WITHDRAWN" }, fromDay: { lte: day }, OR: [{ toDay: null }, { toDay: { gte: day } }] }, orderBy: [{ scope: "asc" }, { id: "asc" }] });
  const stopped = new Set(rows.filter((r) => approvalOf(r).state !== "APPROVED").map((r) => r.scope));
  return { formats: rows.filter((r) => approvalOf(r).state === "APPROVED" && !stopped.has(r.scope)), stopped };
}
/** With withdrawn ones, for showing which rule a past result used. */
export async function legalRulesById(ids: readonly string[]): Promise<Map<string, PayrollRule>> {
  if (ids.length === 0) return new Map();
  return new Map((await controlPrisma.payrollRule.findMany({ where: { id: { in: [...ids] } } })).map((r) => [r.id, r]));
}
