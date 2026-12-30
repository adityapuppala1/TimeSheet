/**
 * WHAT: "Modules by plan" in the platform console: read, preview and save which modules and parts each plan includes, and the
 * exceptions of one workspace. The rules are shared (packages/shared/src/plan-access.ts), so the table and this file agree.
 *
 * WHERE IT IS STORED. Whole modules stay in the plan's own *Enabled columns, parts in PlanTierLimit.subModuleDenies. A
 * workspace has Organization.featureOverrides for the columns (shared with the "Feature overrides" card, which keeps the
 * numbers) and Organization.subModuleOverrides for the parts. Nothing of a workspace's data is touched by any of it.
 *
 * TWO PEOPLE AT ONCE: every answer carries a `version` made from the choices themselves. A save reads the row under a lock and
 * answers 409 when it differs.
 *
 * WHEN IT APPLIES. Columns are read on every request. The list of parts is cached for a few seconds per workspace
 * (module-access.service.ts); a save clears it in this process, the others follow by themselves.
 */
import {
  beyondTier,
  BUDDY_NEVER_REASON,
  limitToTier,
  normalisePlanColumns,
  normalisePlanParts,
  normaliseTierDenies,
  PLAN_ACCESS_COLUMNS,
  planBeyond,
  planDifference,
  planIncludes,
  planItemTitle,
  planTiers,
  storedExceptions,
  withExceptions,
  type OrgPlanAccessPreview,
  type OrgPlanAccessView,
  type PlanAccessPreview,
  type PlanAccessView,
  type PlanChoice,
  type PlanDifference,
  type PlanExceptions,
  type PlanTier,
  type PlanTierAccess
} from "@timesheet/shared";
import { z } from "zod";
import { controlPrisma } from "../config/control-prisma.js";
import { Prisma } from "../generated/control-client/index.js";
import { AppError } from "../middleware/error.js";
import { planChoiceOf, planExceptionsOf, readFeatureOverrides, versionOf, withinTier, type FeatureOverrides } from "../utils/feature-overrides.js";
import { clearAllModuleRules, clearModuleRulesFor } from "./module-access.service.js";
import { effectiveTier } from "./plan-limits.service.js";
import type { PlatformProvenance } from "./platform-audit.service.js";

/** Writes one row of the platform's audit trail; platformAuditFor(req) makes it. */
export type PlanAudit = (action: string, entity: string, entityId: string, metadata: Record<string, unknown>, extra?: PlatformProvenance) => Promise<void>;

const LIMIT_KEYS = ["maxRequestForms", "maxPortfolios", "maxBlueprints", "maxGoals", "maxOpenJobs", "hrDocumentStorageMb", "maxDashboards", "buddyMaxGroupSize", "buddyStorageMb"] as const;

const tierParam = z.enum(planTiers);
const orgParam = z.string().min(1).max(64);
const version = z.string().min(1).max(64);
const tierPreviewBody = z.strictObject({ capabilities: z.unknown(), denies: z.unknown() });
const tierSaveBody = tierPreviewBody.extend({ version });
const orgPreviewBody = z.strictObject({ capabilities: z.unknown(), parts: z.unknown() });
const orgSaveBody = orgPreviewBody.extend({ version, acknowledgeGrants: z.boolean().optional() });

/** In one order, so two equal choices always have the same version. */
const sorted = (map: Readonly<Record<string, boolean>>) => Object.entries(map).sort(([a], [b]) => a.localeCompare(b));

type Row = Record<string, unknown>;
type Reader = Pick<Prisma.TransactionClient, "planTierLimit" | "organization">;

function refuse(problems: readonly string[]): void {
  if (problems.length > 0) throw new AppError(400, problems.slice(0, 3).join(" "), { code: "PLAN_ACCESS_INVALID", details: { problems: problems.slice(0, 20) } });
}
/** What the tier can never have is refused when it is switched on, and ignored when it was stored before. */
const refuseBeyondTier = (tier: PlanTier, before: Readonly<Record<string, boolean>>, after: Readonly<Record<string, boolean>>) => refuse(beyondTier(tier, before, after).length > 0 ? [BUDDY_NEVER_REASON] : []);
const changedMeanwhile = () => new AppError(409, "Somebody else changed this while you were working. Reload to see their changes.", { code: "PLAN_ACCESS_CHANGED" });

/* ---------- Tiers ---------- */

const tierVersion = (choice: PlanChoice) => versionOf([sorted(choice.capabilities), choice.denies]);
const limitsOf = (row: Row): Record<string, number> => ({ ...Object.fromEntries(LIMIT_KEYS.map((key) => [key, Number(row[key] ?? 0)])), aiMonthlyBudgetCeilingUsd: Number(row.aiMonthlyBudgetCeilingUsd ?? 0) });

async function readTier(db: Reader, tier: PlanTier): Promise<Row> {
  const row = await db.planTierLimit.findUnique({ where: { tier } });
  if (!row) throw new AppError(404, `This deployment has no plan called ${tier}.`);
  return row as unknown as Row;
}

const ORG_FIELDS = { planTier: true, trialTier: true, trialEndsAt: true, featureOverrides: true, subModuleOverrides: true } as const;

/** Every workspace that still exists, with the plan it is entitled to now. */
async function liveWorkspaces() {
  const orgs = await controlPrisma.organization.findMany({ where: { status: { not: "ARCHIVED" } }, select: ORG_FIELDS });
  return orgs.map((org) => ({ tier: effectiveTier(org), exceptions: planExceptionsOf(org) }));
}

export async function getPlanAccess(): Promise<PlanAccessView> {
  const [rows, orgs] = await Promise.all([controlPrisma.planTierLimit.findMany(), liveWorkspaces()]);
  const tiers = planTiers.flatMap((tier): PlanTierAccess[] => {
    const row = rows.find((r) => r.tier === tier) as unknown as Row | undefined;
    if (!row) return [];
    const choice = planChoiceOf(tier, row);
    return [{ tier, version: tierVersion(choice), capabilities: { ...choice.capabilities }, denies: [...choice.denies], limits: limitsOf(row), workspaces: orgs.filter((o) => o.tier === tier).length }];
  });
  return { tiers };
}

/** What was sent, on top of what is stored: a column that is not named keeps its value. */
function readTierChoice(tier: PlanTier, stored: PlanChoice, input: { capabilities: unknown; denies: unknown }): PlanChoice {
  const columns = normalisePlanColumns(input.capabilities);
  const denies = normaliseTierDenies(input.denies);
  refuse([...columns.problems, ...denies.problems, ...(input.denies === undefined ? ["Send the parts that are left out."] : [])]);
  refuseBeyondTier(tier, stored.capabilities, columns.capabilities);
  return { capabilities: { ...stored.capabilities, ...columns.capabilities }, denies: denies.denies };
}

const sameParts = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((key) => b.has(key));

/** Workspaces with the same exceptions get the same answer, so each kind is worked out once. */
async function countAffected(tier: PlanTier, before: PlanChoice, after: PlanChoice): Promise<PlanAccessPreview["workspaces"]> {
  const orgs = (await liveWorkspaces()).filter((o) => o.tier === tier);
  const seen = new Map<string, boolean>();
  const included = (choice: PlanChoice, exceptions: PlanExceptions) => planIncludes(limitToTier(tier, withExceptions(choice, exceptions)));
  const changes = (exceptions: PlanExceptions): boolean => {
    const id = versionOf([sorted(exceptions.capabilities), sorted(exceptions.parts)]);
    const known = seen.get(id) ?? !sameParts(included(before, exceptions), included(after, exceptions));
    seen.set(id, known);
    return known;
  };
  return { total: orgs.length, affected: orgs.filter((o) => changes(o.exceptions)).length };
}

export async function previewPlanAccess(tierName: unknown, body: unknown): Promise<PlanAccessPreview> {
  const tier = tierParam.parse(tierName);
  const input = tierPreviewBody.parse(body ?? {});
  const before = planChoiceOf(tier, await readTier(controlPrisma, tier));
  const after = readTierChoice(tier, before, input);
  return { version: tierVersion(before), ...planDifference(before, after), workspaces: await countAffected(tier, before, after) };
}

/** Only the keys, and only what was chosen: what went along with it follows from the catalogue. */
const auditKeys = (difference: PlanDifference) => ({ off: difference.stops.filter((s) => s.because === null).map((s) => s.key), on: difference.starts });

const listOrNothing = (denies: readonly string[]) => (denies.length > 0 ? ([...denies] as Prisma.InputJsonValue) : Prisma.DbNull);

export async function savePlanAccess(tierName: unknown, body: unknown, audit: PlanAudit): Promise<PlanAccessView> {
  const tier = tierParam.parse(tierName);
  const input = tierSaveBody.parse(body ?? {});
  const difference = await controlPrisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT tier FROM PlanTierLimit WHERE tier = ${tier} FOR UPDATE`;
    const before = planChoiceOf(tier, await readTier(tx, tier));
    if (tierVersion(before) !== input.version) throw changedMeanwhile();
    const after = readTierChoice(tier, before, input);
    if (tierVersion(after) === input.version) return null;
    await tx.planTierLimit.update({ where: { tier }, data: { ...after.capabilities, subModuleDenies: listOrNothing(after.denies) } });
    return planDifference(before, after);
  });
  if (difference) {
    clearAllModuleRules();
    clearPlanGaps();
    await audit("plan_tier.modules_changed", "PlanTierLimit", tier, { tier, ...auditKeys(difference) });
  }
  return getPlanAccess();
}

/* ---------- One workspace ---------- */

const isColumn = (key: string) => PLAN_ACCESS_COLUMNS.includes(key);

const orgVersion = (tier: PlanTier, exceptions: PlanExceptions) => versionOf([tier, sorted(exceptions.capabilities), sorted(exceptions.parts)]);

async function readWorkspace(db: Reader, orgId: string) {
  const org = await db.organization.findUnique({ where: { id: orgId } });
  if (!org) throw new AppError(404, "Organization not found");
  const tier = effectiveTier(org);
  const row = await readTier(db, tier);
  return { org, tier, row, tierChoice: planChoiceOf(tier, row), exceptions: planExceptionsOf(org) };
}

export async function getOrgPlanAccess(orgIdParam: unknown): Promise<OrgPlanAccessView> {
  const { org, tier, row, tierChoice, exceptions } = await readWorkspace(controlPrisma, orgParam.parse(orgIdParam));
  const own = withinTier(tier, row, readFeatureOverrides(org.featureOverrides));
  const numbers = Object.fromEntries(Object.entries(own.overrides).filter(([, value]) => typeof value === "number")) as Record<string, number>;
  const limits = limitsOf(own.tierLimit);
  const aiMonthlyBudgetCeilingUsd = Number(org.aiMonthlyBudgetCeilingOverride ?? limits.aiMonthlyBudgetCeilingUsd);
  return {
    organizationId: org.id,
    version: orgVersion(tier, exceptions),
    tier,
    onTrial: tier !== org.planTier || (org.trialTier !== null && org.trialEndsAt !== null && org.trialEndsAt.getTime() > Date.now()),
    tierChoice: { capabilities: { ...tierChoice.capabilities }, denies: [...tierChoice.denies] },
    exceptions: { capabilities: { ...exceptions.capabilities }, parts: { ...exceptions.parts } },
    limits: { ...limits, ...numbers, aiMonthlyBudgetCeilingUsd }
  };
}

function readExceptions(input: { capabilities: unknown; parts: unknown }): PlanExceptions {
  const columns = normalisePlanColumns(input.capabilities);
  const parts = normalisePlanParts(input.parts);
  refuse([...columns.problems, ...parts.problems]);
  return { capabilities: columns.capabilities, parts: parts.parts };
}

function compare(tier: PlanTier, tierChoice: PlanChoice, before: PlanExceptions, after: PlanExceptions): PlanDifference & { beyondPlan: string[] } {
  refuseBeyondTier(tier, before.capabilities, after.capabilities);
  const [was, now] = [limitToTier(tier, withExceptions(tierChoice, before)), limitToTier(tier, withExceptions(tierChoice, after))];
  return { ...planDifference(was, now), beyondPlan: planBeyond(tierChoice, was, now) };
}

export async function previewOrgPlanAccess(orgIdParam: unknown, body: unknown): Promise<OrgPlanAccessPreview> {
  const after = storedExceptions(readExceptions(orgPreviewBody.parse(body ?? {})));
  const { tier, tierChoice, exceptions } = await readWorkspace(controlPrisma, orgParam.parse(orgIdParam));
  return { version: orgVersion(tier, exceptions), ...compare(tier, tierChoice, exceptions, after) };
}

/** The stored column keeps everything this screen does not own. */
function mergedOverrides(stored: unknown, capabilities: Readonly<Record<string, boolean>>): Prisma.InputJsonValue | typeof Prisma.DbNull {
  const others = Object.entries(readFeatureOverrides(stored)).filter(([key]) => !isColumn(key));
  const merged = { ...Object.fromEntries(others), ...capabilities } as FeatureOverrides;
  return Object.keys(merged).length > 0 ? (merged as Prisma.InputJsonValue) : Prisma.DbNull;
}
const partsOrNothing = (parts: Readonly<Record<string, boolean>>) => (Object.keys(parts).length > 0 ? ({ ...parts } as Prisma.InputJsonValue) : Prisma.DbNull);

export async function saveOrgPlanAccess(orgIdParam: unknown, body: unknown, audit: PlanAudit): Promise<OrgPlanAccessView> {
  const orgId = orgParam.parse(orgIdParam);
  const input = orgSaveBody.parse(body ?? {});
  const wanted = readExceptions(input);
  const made = await controlPrisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Organization WHERE id = ${orgId} FOR UPDATE`;
    const { org, tier, tierChoice, exceptions } = await readWorkspace(tx, orgId);
    if (orgVersion(tier, exceptions) !== input.version) throw changedMeanwhile();
    // The columns always follow the answers, whatever was sent.
    const after = storedExceptions(wanted);
    const difference = compare(tier, tierChoice, exceptions, after);
    if (difference.beyondPlan.length > 0 && input.acknowledgeGrants !== true) {
      const named = difference.beyondPlan.slice(0, 3).map(planItemTitle).join("; ");
      throw new AppError(422, `This gives the workspace more than its plan (${tier}) includes (${named}). Confirm it, and it is recorded with your name.`, { code: "PLAN_ACCESS_BEYOND_PLAN", details: { beyondPlan: difference.beyondPlan } });
    }
    if (orgVersion(tier, after) === input.version) return null;
    await tx.organization.update({ where: { id: org.id }, data: { featureOverrides: mergedOverrides(org.featureOverrides, after.capabilities), subModuleOverrides: partsOrNothing(after.parts) } });
    return { slug: org.slug, tier, difference, exceptions: [...Object.keys(after.capabilities), ...Object.keys(after.parts)] };
  });
  if (made) {
    clearModuleRulesFor(orgId);
    await audit("organization.modules_changed", "Organization", orgId, { slug: made.slug, tier: made.tier, ...auditKeys(made.difference), beyondPlan: made.difference.beyondPlan, exceptions: made.exceptions });
  }
  return getOrgPlanAccess(orgId);
}

/* ---------- The public price list ---------- */

type PlanGaps = Partial<Record<PlanTier, string[]>>;
/** The page is public, so a visitor's request must not cost a read and a calculation each time. */
const GAPS_TTL_MS = 60_000;
let gaps: { readAt: number; value: Promise<PlanGaps> } | null = null;

/** After a plan was saved. Another process follows within GAPS_TTL_MS. */
export function clearPlanGaps(): void {
  gaps = null;
}

/** Per plan, the parts it does not include at the moment, so the price list never promises one. */
export async function getPlanGaps(): Promise<PlanGaps> {
  if (gaps && Date.now() - gaps.readAt < GAPS_TTL_MS) return gaps.value;
  const mine = { readAt: Date.now(), value: readPlanGaps() };
  gaps = mine;
  try {
    return await mine.value;
  } catch (error) {
    if (gaps === mine) gaps = null;
    throw error;
  }
}
async function readPlanGaps(): Promise<PlanGaps> {
  const rows = await controlPrisma.planTierLimit.findMany();
  return Object.fromEntries(rows.map((row) => [row.tier, planGapsOf(row.tier, row as unknown as Row)]));
}
function planGapsOf(tier: PlanTier, row: Row): string[] {
  const has = planIncludes(planChoiceOf(tier, row));
  return [...planIncludes({ capabilities: {}, denies: [] })].filter((key) => !has.has(key));
}
