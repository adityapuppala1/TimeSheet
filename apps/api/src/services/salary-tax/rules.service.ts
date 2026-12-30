/**
 * The list of legal rules, kept by the platform owner. One person enters a rule, another approves it and names the professional who
 * confirmed it. An approved rule is never edited: it gets a last day or is withdrawn. Every write is conditional on the version seen.
 */
import { createHash } from "node:crypto";
import {
  hrSalaryFileFormatSchema,
  hrSalaryStates,
  payrollPlatformApproveSchema,
  payrollPlatformSaveSchema,
  payrollPlatformWithdrawSchema,
  payrollRuleApproveSchema,
  payrollRuleEndSchema,
  payrollRuleInputSchema,
  payrollRuleSaveSchema,
  payrollRuleWithdrawSchema,
  type PayrollPlatformView,
  type PayrollProfessional,
  type HrSalaryFileFormatValues,
  type PayrollRuleInput,
  type PayrollRuleKind,
  type PayrollRulesView,
  type PayrollRuleView
} from "@timesheet/shared";
import { controlPrisma } from "../../config/control-prisma.js";
import type { PayrollPlatform, PayrollRule, Prisma } from "../../generated/control-client/index.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { consoleTwoPersonActions, endPlatformRequests, queuePlatformAction, registerTwoPersonAction, type TwoPersonContext } from "../platform-governance.service.js";
import { platformAudit } from "../platform-audit.service.js";
import { ENGINE_VERSION, firstDay, lastDay, openRuleBook, PayrollStop, ruleValueSchemas } from "./engine/index.js";
import { COUNTRY_RULES, marchOf, stateRules, YEAR_RULES } from "./legal-gaps.js";
import { formatProblem } from "./file-formats.js";
import { FILE_FORMAT, payrollPlatformRow, PLATFORM_ROW, ruleEntryOf } from "./platform.js";
import { RULE_DRAFTS } from "./rule-drafts.js";

export interface PlatformActor {
  id: string;
  label: string;
}
type Said = (action: string, entity: string, entityId?: string | null, metadata?: Record<string, unknown>) => Promise<void>;

const notFound = () => new AppError(404, "This rule was not found.", { code: "PAYROLL_RULE_NOT_FOUND" });
const changed = () => new AppError(409, "Somebody changed this meanwhile. Load it again.", { code: "PAYROLL_RULE_CHANGED" });
const refused = (message: string) => new AppError(409, message, { code: "PAYROLL_RULE_STATE" });
const invalid = (message: string) => new AppError(422, message, { code: "PAYROLL_RULE_INVALID" });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const today = () => new Date().toISOString().slice(0, 10);

const writersOf = (row: PayrollRule): string[] => (Array.isArray(row.writerIds) ? row.writerIds.map(String) : []);
const professionalOf = (row: Pick<PayrollRule | PayrollPlatform, "professionalName" | "professionalQualification" | "professionalOn">): PayrollProfessional | null =>
  row.professionalName !== null && row.professionalQualification !== null && row.professionalOn !== null ? { name: row.professionalName, qualification: row.professionalQualification, confirmedOn: row.professionalOn } : null;

function ruleView(row: PayrollRule, viewerId: string): PayrollRuleView {
  const draft = row.state === "DRAFT";
  return {
    id: row.id,
    kind: row.kind as PayrollRuleView["kind"],
    scope: row.scope,
    from: row.fromDay,
    to: row.toDay,
    values: row.values,
    source: { title: row.sourceTitle, reference: row.sourceReference, issuedOn: row.sourceIssuedOn, address: row.sourceAddress },
    standing: row.standing as PayrollRuleView["standing"],
    note: row.note,
    state: row.state as PayrollRuleView["state"],
    version: row.version,
    enteredBy: row.enteredByLabel,
    approvedBy: row.approvedByLabel,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    professional: professionalOf(row),
    withdrawnReason: row.withdrawnReason,
    can: { edit: draft, approve: draft && !writersOf(row).some((id) => same(id, viewerId)) }
  };
}
const isOutdated = (row: PayrollPlatform | null): boolean => row !== null && row.professionalName !== null && row.approvedEngineVersion !== ENGINE_VERSION;
const platformView = (row: PayrollPlatform | null, approvalWaits: PayrollPlatformView["approvalWaits"]): PayrollPlatformView => ({
  version: row?.version ?? 0,
  enabled: row?.enabled ?? false,
  lastCheckOn: row?.lastCheckOn ?? null,
  // One that was given for another version of the calculation is no approval.
  approval: row === null || isOutdated(row) ? null : professionalOf(row),
  approvalOutdated: isOutdated(row),
  approvalWaits
});

/** What a run of this month would miss, and the answer for the March of its tax year: said early, because February needs it already. */
export function ruleGaps(rows: readonly PayrollRule[], month: string): string[] {
  const book = openRuleBook(rows.filter((r) => r.state !== "WITHDRAWN" && r.kind !== FILE_FORMAT).map(ruleEntryOf));
  const now = [...COUNTRY_RULES, ...hrSalaryStates.flatMap(stateRules)].map(([kind, scope]) => ({ kind, scope, at: month }));
  return [...now, ...YEAR_RULES.map(([kind, scope]) => ({ kind, scope, at: marchOf(month) }))].flatMap(({ kind, scope, at }) => {
    try {
      book.parts(kind, scope, firstDay(at), lastDay(at));
      return [];
    } catch (error) {
      if (!(error instanceof PayrollStop)) throw error;
      return [error.message];
    }
  });
}

export async function getPayrollRules(viewerId: string): Promise<PayrollRulesView> {
  const [waits, rows, platform, owners] = await Promise.all([
    waitingApproval(),
    controlPrisma.payrollRule.findMany({ orderBy: [{ kind: "asc" }, { scope: "asc" }, { fromDay: "desc" }, { id: "asc" }] }),
    payrollPlatformRow(),
    controlPrisma.platformAdminUser.count({ where: { role: "OWNER", status: "ACTIVE" } })
  ]);
  const loaded = new Set(rows.map((r) => r.draftKey));
  return { platform: platformView(platform, waits), rules: rows.map((r) => ruleView(r, viewerId)), gaps: ruleGaps(rows, today().slice(0, 7)), owners, draftsToLoad: RULE_DRAFTS.filter((d) => !loaded.has(d.key)).length };
}

const SCOPES: Partial<Record<PayrollRuleKind, RegExp>> = { PROFESSIONAL_TAX: /^IN-[A-Z]{2}$/, LABOUR_WELFARE_FUND: /^IN-[A-Z]{2}$/, INCOME_TAX: /^IN\/(NEW|OLD)$/, FILE_FORMAT: /^IN(-[A-Z]{2}|\/(PF|ESI|TAX|JOURNAL|BANK(-[A-Z0-9]{1,4})?))$/ };
/** The values as the calculation reads them, or 422 with the first thing that is wrong. */
export function ruleData(input: PayrollRuleInput) {
  if (!(SCOPES[input.kind] ?? /^IN$/).test(input.scope)) throw invalid("This kind of rule belongs to another scope: IN, a state, or a tax regime.");
  const values = (input.kind === FILE_FORMAT ? hrSalaryFileFormatSchema : ruleValueSchemas[input.kind]).safeParse(input.values);
  if (!values.success) {
    const [issue] = values.error.issues;
    throw invalid(`${issue.path.join(".") || "values"}: ${issue.code === "unrecognized_keys" ? "holds something unknown." : issue.message}`);
  }
  const wrong = input.kind === FILE_FORMAT ? formatProblem(input.scope, values.data as HrSalaryFileFormatValues) : null;
  if (wrong !== null) throw invalid(wrong);
  return {
    kind: input.kind,
    scope: input.scope,
    fromDay: input.from,
    toDay: input.to,
    values: values.data as Prisma.InputJsonValue,
    sourceTitle: input.source.title,
    sourceReference: input.source.reference,
    sourceIssuedOn: input.source.issuedOn,
    sourceAddress: input.source.address,
    standing: input.standing,
    note: input.note
  };
}

async function load(id: string): Promise<PayrollRule> {
  const row = await controlPrisma.payrollRule.findUnique({ where: { id } });
  if (row?.id !== id) throw notFound();
  return row;
}
/** Raises the version when the row is still as it was seen. */
async function change(row: PayrollRule, seen: number, state: string, data: Prisma.PayrollRuleUpdateManyMutationInput): Promise<void> {
  if (row.state !== state) throw refused(state === "DRAFT" ? "Only a draft can be changed. An approved rule gets a last day or is withdrawn, and a new one follows." : "Only an approved rule can get a last day.");
  const { count } = await controlPrisma.payrollRule.updateMany({ where: { id: row.id, version: seen, state }, data: { ...data, version: { increment: 1 } } });
  if (count !== 1) throw changed();
}
const about = (row: Pick<PayrollRule, "kind" | "scope" | "fromDay">) => ({ kind: row.kind, scope: row.scope, from: row.fromDay });

export async function enterPayrollRule(actor: PlatformActor, body: unknown, said: Said): Promise<PayrollRulesView> {
  const row = await controlPrisma.payrollRule.create({ data: { ...ruleData(payrollRuleInputSchema.parse(body)), enteredById: actor.id, enteredByLabel: actor.label, writerIds: [actor.id] } });
  await said("payroll.rule_entered", "PayrollRule", row.id, about(row));
  return getPayrollRules(actor.id);
}

/** Fills the list with the researched drafts that are not in it yet. It approves nothing. */
export async function loadRuleDrafts(actor: PlatformActor, said: Said): Promise<PayrollRulesView> {
  const there = new Set((await controlPrisma.payrollRule.findMany({ where: { draftKey: { not: null } }, select: { draftKey: true } })).map((r) => r.draftKey));
  const wanted = RULE_DRAFTS.filter((d) => !there.has(d.key));
  try {
    await controlPrisma.payrollRule.createMany({ data: wanted.map((d) => ({ ...ruleData(d.rule), draftKey: d.key, state: "DRAFT", enteredById: actor.id, enteredByLabel: actor.label, writerIds: [actor.id] })) });
  } catch (error) {
    if (isUniqueViolation(error)) throw changed();
    throw error;
  }
  if (wanted.length > 0) await said("payroll.rule_drafts_loaded", "PayrollRule", null, { count: wanted.length });
  return getPayrollRules(actor.id);
}

export async function savePayrollRule(actor: PlatformActor, id: string, body: unknown, said: Said): Promise<PayrollRulesView> {
  const input = payrollRuleSaveSchema.parse(body);
  const row = await load(id);
  await change(row, input.version, "DRAFT", { ...ruleData(input.rule), writerIds: [...new Set([...writersOf(row), actor.id])] });
  await said("payroll.rule_changed", "PayrollRule", id, about(row));
  return getPayrollRules(actor.id);
}

/** The row that is locked. Outside the transaction: trying to insert one that exists holds a shared lock, and two of those block each other. */
const makePlatformRow = () => controlPrisma.$executeRaw`INSERT IGNORE INTO \`PayrollPlatform\` (id, updatedAt) VALUES (${PLATFORM_ROW}, NOW(3))`;

export async function approvePayrollRule(actor: PlatformActor, id: string, body: unknown, said: Said): Promise<PayrollRulesView> {
  const { version, professional } = payrollRuleApproveSchema.parse(body);
  if (professional.confirmedOn > today()) throw invalid("The day of the confirmation can't be in the future.");
  const row = await load(id);
  if (writersOf(row).some((w) => same(w, actor.id))) throw new AppError(403, "You wrote this rule, so another person has to approve it.", { code: "PAYROLL_RULE_OWN" });
  await makePlatformRow();
  await controlPrisma.$transaction(async (tx) => {
    // One at a time for the whole list, so that two approvals can't put two rules on one day.
    await tx.$queryRaw`SELECT id FROM \`PayrollPlatform\` WHERE id = ${PLATFORM_ROW} FOR UPDATE`;
    const now = await tx.payrollRule.findUnique({ where: { id } });
    if (now?.state !== "DRAFT") throw refused("This rule is not a draft any more.");
    if (writersOf(now).some((w) => same(w, actor.id))) throw changed();
    const beside = await tx.payrollRule.count({ where: { id: { not: id }, kind: now.kind, scope: now.scope, state: "APPROVED", ...(now.toDay === null ? {} : { fromDay: { lte: now.toDay } }), OR: [{ toDay: null }, { toDay: { gte: now.fromDay } }] } });
    if (beside > 0) throw refused("Another approved rule covers the same days. Give it a last day first.");
    const { count } = await tx.payrollRule.updateMany({
      where: { id, version, state: "DRAFT" },
      data: { state: "APPROVED", version: { increment: 1 }, approvedById: actor.id, approvedByLabel: actor.label, approvedAt: new Date(), professionalName: professional.name, professionalQualification: professional.qualification, professionalOn: professional.confirmedOn }
    });
    if (count !== 1) throw changed();
  });
  await said("payroll.rule_approved", "PayrollRule", id, { ...about(row), professional: professional.name });
  return getPayrollRules(actor.id);
}

export async function endPayrollRule(actor: PlatformActor, id: string, body: unknown, said: Said): Promise<PayrollRulesView> {
  const { version, to } = payrollRuleEndSchema.parse(body);
  const row = await load(id);
  if (to < row.fromDay) throw invalid("The last day is before the first.");
  if (row.toDay !== null && to > row.toDay) throw refused("A last day can only be moved to an earlier day. Enter a new rule for the days after it.");
  await change(row, version, "APPROVED", { toDay: to });
  await said("payroll.rule_ended", "PayrollRule", id, { ...about(row), to });
  return getPayrollRules(actor.id);
}

export async function withdrawPayrollRule(actor: PlatformActor, id: string, body: unknown, said: Said): Promise<PayrollRulesView> {
  const { version, reason } = payrollRuleWithdrawSchema.parse(body);
  const row = await load(id);
  if (row.state === "WITHDRAWN") throw refused("This rule is withdrawn already.");
  await change(row, version, row.state, { state: "WITHDRAWN", withdrawnReason: reason });
  await said("payroll.rule_withdrawn", "PayrollRule", id, about(row));
  return getPayrollRules(actor.id);
}

async function storePlatform(before: PayrollPlatform | null, data: Omit<Prisma.PayrollPlatformUncheckedCreateInput, "id">): Promise<void> {
  if (before !== null) {
    const { count } = await controlPrisma.payrollPlatform.updateMany({ where: { id: PLATFORM_ROW, version: before.version }, data: { ...data, version: { increment: 1 } } });
    if (count !== 1) throw changed();
    return;
  }
  try {
    await controlPrisma.payrollPlatform.create({ data: { id: PLATFORM_ROW, ...data } });
  } catch (error) {
    if (isUniqueViolation(error)) throw changed();
    throw error;
  }
}

/** The switch and the day of the last check. The overall approval stays as it is. */
export async function savePayrollPlatform(actor: PlatformActor, body: unknown, said: Said): Promise<PayrollRulesView> {
  const input = payrollPlatformSaveSchema.parse(body);
  if (input.lastCheckOn !== null && input.lastCheckOn > today()) throw invalid("The day can't be in the future.");
  const before = await payrollPlatformRow();
  if ((before?.version ?? 0) !== input.version) throw changed();
  await storePlatform(before, { enabled: input.enabled, lastCheckOn: input.lastCheckOn });
  await said("payroll.platform_saved", "PayrollPlatform", PLATFORM_ROW, { enabled: input.enabled, lastCheckOn: input.lastCheckOn });
  return getPayrollRules(actor.id);
}

/* ---------- The overall approval of a professional ---------- */

const APPROVAL = consoleTwoPersonActions.PAYROLL_APPROVAL;
const queuedApproval = payrollPlatformApproveSchema.shape.professional;
/** The approved rules, in one mark: the approval is for these and for the calculation as it is now. A file format is no rule of the calculation. */
async function approvedRulesMark(): Promise<string> {
  const rows = await controlPrisma.payrollRule.findMany({ where: { state: "APPROVED", kind: { not: FILE_FORMAT } }, select: { id: true, version: true }, orderBy: { id: "asc" } });
  return createHash("sha256").update(JSON.stringify(rows.map((r) => [r.id, r.version]))).digest("hex");
}
async function waitingApproval(): Promise<PayrollPlatformView["approvalWaits"]> {
  const row = await controlPrisma.pendingPlatformAction.findFirst({ where: { action: APPROVAL, status: "PENDING", expiresAt: { gt: new Date() } }, orderBy: { requestedAt: "desc" } });
  const professional = queuedApproval.safeParse((row?.body as { professional?: unknown } | null | undefined)?.professional);
  return row === null || !professional.success ? null : { professional: professional.data, requestedBy: row.requestedByLabel, requestedAt: row.requestedAt.toISOString(), expiresAt: row.expiresAt.toISOString() };
}

/** Records nothing yet: the request waits until ANOTHER owner agrees. */
export async function askPayrollApproval(actor: PlatformActor, body: unknown, from: { route: string; method: string; reason: string; ipAddress?: string }) {
  const { version, professional } = payrollPlatformApproveSchema.parse(body);
  if (professional.confirmedOn > today()) throw invalid("The day of the confirmation can't be in the future.");
  if (((await payrollPlatformRow())?.version ?? 0) !== version) throw changed();
  await makePlatformRow();
  return controlPrisma.$transaction(
    async (tx) => {
      // One at a time, until the request is stored: two owners who ask at once leave one request.
      await tx.$queryRaw`SELECT id FROM \`PayrollPlatform\` WHERE id = ${PLATFORM_ROW} FOR UPDATE`;
      const row = await tx.payrollPlatform.findUniqueOrThrow({ where: { id: PLATFORM_ROW } });
      if (row.version !== Math.max(version, 1)) throw changed();
      if (row.professionalName !== null && row.approvedEngineVersion === ENGINE_VERSION) throw refused("An approval stands already. Take it back before you ask for another.");
      if ((await waitingApproval()) !== null) throw refused("An approval waits for another owner already. Withdraw that request first.");
      return queuePlatformAction({ action: APPROVAL, ...from, params: {}, body: { professional, version: row.version, engineVersion: ENGINE_VERSION, rules: await approvedRulesMark() }, requester: { id: actor.id, email: actor.label } });
    },
    { timeout: 20_000 }
  );
}
/** Runs when the second owner agrees: for the very calculation and rules the request was about. */
async function recordPayrollApproval(ctx: TwoPersonContext): Promise<PayrollRulesView> {
  const professional = queuedApproval.parse(ctx.body.professional);
  if (ctx.body.engineVersion !== ENGINE_VERSION || ctx.body.rules !== (await approvedRulesMark())) throw refused("The calculation or an approved rule has changed since this was asked. The professional has to look again, and the approval has to be asked for again.");
  // Whatever was written since, a withdrawal above all, was not known when this was asked. storePlatform writes over this very version only.
  const before = await payrollPlatformRow();
  if (before === null || ctx.body.version !== before.version) throw refused("The platform's settings for salary have changed since this was asked, or an approval was taken back. The approval has to be asked for again.");
  await storePlatform(before, { professionalName: professional.name, professionalQualification: professional.qualification, professionalOn: professional.confirmedOn, approvedEngineVersion: ENGINE_VERSION, approvedById: ctx.approver.id });
  await platformAudit("PLATFORM_ADMIN", ctx.actorLabel, "payroll.platform_approved", "PayrollPlatform", PLATFORM_ROW, { professional: professional.name, engineVersion: ENGINE_VERSION, requestedBy: ctx.requester.label }, { reason: ctx.reason, ipAddress: ctx.ipAddress });
  return getPayrollRules(ctx.approver.id);
}
registerTwoPersonAction(APPROVAL, recordPayrollApproval);

/** One owner is enough, and it counts at once: from now on every run is a trial. */
export async function withdrawPayrollApproval(actor: PlatformActor, body: unknown, said: Said): Promise<PayrollRulesView> {
  const { version } = payrollPlatformWithdrawSchema.parse(body);
  const before = await payrollPlatformRow();
  if ((before?.version ?? 0) !== version) throw changed();
  if (before?.professionalName == null) throw refused("There is no approval to take back.");
  await storePlatform(before, { professionalName: null, professionalQualification: null, professionalOn: null, approvedEngineVersion: null, approvedById: null });
  // A request that still waits was about the approval as it was before.
  await endPlatformRequests(APPROVAL, { id: actor.id, email: actor.label }, "The professional's approval was taken back.");
  await said("payroll.platform_approval_withdrawn", "PayrollPlatform", PLATFORM_ROW, { engineVersion: ENGINE_VERSION });
  return getPayrollRules(actor.id);
}
