/**
 * WHAT: the general per-org escape from the tier defaults — "give THIS workspace THIS one thing" —
 * read, written, and recorded.
 *
 * WHY IT EXISTS. `Organization` has carried `seatLimitOverride` and `aiMonthlyBudgetCeilingOverride`
 * since Phase B6, and between them they cover seats and AI budget. Nothing else had an escape at
 * all. So switching one beta on for one design partner meant moving their whole tier — which hands
 * them nine other features nobody agreed to, changes what every entitlement check believes they
 * have paid for, and has to be remembered and reversed by hand afterwards. The escape was missing,
 * so the blunt instrument got used instead.
 *
 * THE RULE — an override may never silently GRANT past the plan — and the allowlist of keys both
 * live in `utils/feature-overrides.ts`, which is pure and has no database. This file is the half
 * that touches the world: it resolves which tier to judge an override against, it enforces the
 * acknowledgement, and it writes the audit row.
 *
 * A NUMERIC QUOTA IS SETTABLE, NOT JUST VIEWABLE. The first pass shipped the capability switches
 * editable and left the quotas readable-and-removable — a card that shows a number and refuses to
 * let you change it, which reads as broken rather than as cautious. It is now editable, and it goes
 * through EVERY mechanism below unchanged: raising `maxGoals` above what the tier includes is a
 * grant, needs the same acknowledgement a capability grant needs, and lands in the same audit row.
 *
 * Four mechanisms stand between an operator and an accidental or nonsensical grant, and all four
 * are here or in that util:
 *   0. `validateOverrideInput` REFUSES a value that is the wrong shape for its key, negative,
 *      fractional where the entitlement counts rows, or absurdly large — with a sentence naming the
 *      key. The read path drops those silently because it must never throw; the write path must
 *      not, because an operator who typed `-5` and was shown a clean card has been told nothing.
 *   1. `classifyOverrides` names the EFFECT of every key against the tier the workspace actually
 *      has right now — trial included, because judging against `planTier` while the resolver reads
 *      `trialTier` would show an operator the wrong answer for the length of a trial.
 *   2. The write REFUSES a body containing any grant unless the caller acknowledges it, and the
 *      refusal names the granting keys. Nobody arrives at a grant by accident.
 *   3. Every write lands in `platformAudit` with the before, the after, and the granting keys — so
 *      "who gave Acme the AI copilot, and when" is one query rather than an archaeology project.
 *
 * THE MODULE TABLE HOLDS THE REST. Whole modules and their parts are answered under "Modules" (plan-access.service.ts), in the
 * same JSON column. Those keys are not shown here, are refused when they are sent, and a save carries the stored ones along. A
 * save is made from a `version` and under a lock, so neither card can write over the other or over a colleague.
 */
import { columnsHeldByModules, neverInTier, type PlanTier } from "@timesheet/shared";
import { Prisma } from "../generated/control-client/index.js";
import { controlPrisma } from "../config/control-prisma.js";
import { AppError } from "../middleware/error.js";
import {
  beyondTierProblem,
  classifyOverrides,
  FEATURE_OVERRIDE_KEYS,
  grantingKeys,
  OVERRIDABLE_FEATURES,
  planExceptionsOf,
  readFeatureOverrides,
  validateOverrideInput,
  versionOf,
  type ClassifiedOverride,
  type FeatureOverrideKey,
  type FeatureOverrides
} from "../utils/feature-overrides.js";
import { platformAudit } from "./platform-audit.service.js";
import { effectiveTier } from "./plan-limits.service.js";

export interface OrgOverrideView {
  organizationId: string;
  slug: string;
  /** The tier the workspace is entitled to RIGHT NOW, trial included — the same answer
   *  `plan-limits.service.ts` resolves, so the console's judgement and the enforcement agree. */
  effectiveTier: string;
  /** Send it back with a save. Another value on the server means somebody saved in between. */
  version: string;
  overrides: FeatureOverrides;
  classified: ClassifiedOverride[];
  grants: FeatureOverrideKey[];
  /**
   * Every key that MAY be overridden HERE (not the ones the module table holds), with what this workspace's tier gives it.
   *
   * Sent to the console rather than hard-coded there: the allowlist in `utils/feature-overrides.ts`
   * is the authority, and a second copy in a React component is a list of switches that silently
   * does nothing the first time the two drift. It also means the editor can offer a key the
   * workspace has never overridden, which is the common case.
   */
  available: Array<{ key: FeatureOverrideKey; kind: "boolean" | "quota"; tierValue: boolean | number }>;
}

type Db = Pick<Prisma.TransactionClient, "organization" | "planTierLimit">;
interface Loaded {
  org: { id: string; slug: string; featureOverrides: unknown };
  tier: PlanTier;
  tierLimit: Record<string, unknown>;
  /** Keys of the module table: stored in the same column, changed there. */
  held: string[];
  /** This card's own overrides. */
  own: FeatureOverrides;
}

async function loadOrgAndTier(db: Db, orgId: string): Promise<Loaded> {
  const org = await db.organization.findUnique({ where: { id: orgId } });
  if (!org) throw new AppError(404, "Organization not found");
  const tier = effectiveTier(org);
  const tierLimit = await db.planTierLimit.findUnique({ where: { tier } });
  if (!tierLimit) throw new AppError(409, `This deployment has no plan-tier row for ${tier}, so an override cannot be judged against it.`);
  const held = columnsHeldByModules(planExceptionsOf(org).parts);
  return { org, tier, tierLimit: tierLimit as unknown as Record<string, unknown>, held, own: split(org.featureOverrides, held).own };
}

function split(stored: unknown, held: readonly string[]): { own: FeatureOverrides; kept: FeatureOverrides } {
  const entries = Object.entries(readFeatureOverrides(stored));
  return { own: Object.fromEntries(entries.filter(([key]) => !held.includes(key))), kept: Object.fromEntries(entries.filter(([key]) => held.includes(key))) };
}

const versionFor = ({ tier, held, own }: Pick<Loaded, "tier" | "held" | "own">) => versionOf([tier, [...held].sort((a, b) => a.localeCompare(b)), Object.entries(own).sort(([a], [b]) => a.localeCompare(b))]);

function viewOf(loaded: Loaded): OrgOverrideView {
  const { org, tier, tierLimit, held, own } = loaded;
  const classified = classifyOverrides(tierLimit, own);
  return {
    organizationId: org.id,
    slug: org.slug,
    effectiveTier: tier,
    version: versionFor(loaded),
    overrides: own,
    classified,
    grants: grantsOn(tier, classified),
    available: FEATURE_OVERRIDE_KEYS.filter((key) => !held.includes(key) && !neverInTier(tier, key)).map((key) => ({ key, kind: OVERRIDABLE_FEATURES[key], tierValue: tierLimit[key] as boolean | number }))
  };
}

export async function getOrgFeatureOverrides(orgId: string): Promise<OrgOverrideView> {
  return viewOf(await loadOrgAndTier(controlPrisma, orgId));
}

/**
 * Replace a workspace's overrides wholesale.
 *
 * REPLACE, NOT MERGE, and that is the safer of the two. A merge means there is no way to remove an
 * override except by knowing it is there — so a key set by somebody who has since left stays set
 * forever, invisibly, because nobody thought to unset what they could not see. `{}` clears
 * everything, which is a sentence an operator can say out loud. "Everything" is this card's own keys: what the module table
 * holds is kept.
 *
 * THE GRANT GATE. Any key that hands out something the tier forbids requires `acknowledgeGrants`.
 * Without it this refuses with a 422 that NAMES those keys.
 */
export async function setOrgFeatureOverrides(input: {
  orgId: string;
  overrides: FeatureOverrides;
  /** The state the save was made from (OrgOverrideView.version). */
  version: string;
  acknowledgeGrants: boolean;
  actorLabel: string;
  reason?: string;
  ipAddress?: string;
}): Promise<OrgOverrideView> {
  // VALIDATED, then sanitised, before anything is classified.
  //
  // The order matters twice over. An unknown key can never reach the stored column and so can never
  // be classified as a grant of something that does not exist — that was always true. What is new
  // is the REFUSAL: a numeric quota can now be SET from the console, and a value that is negative,
  // fractional or absurd has to come back as a sentence the operator can act on rather than
  // vanishing into a saved card that looks like it worked. `readFeatureOverrides` cannot do that
  // job — it runs inside every entitlement check and must never throw — so the write path asks
  // `validateOverrideInput` instead, and the two are documented against each other in that file.
  const { clean, errors } = validateOverrideInput(input.overrides);
  if (errors.length > 0) {
    throw new AppError(422, `That override could not be saved: ${errors.join(" ")}`, { code: "OVERRIDE_INVALID" });
  }
  const { loaded, before, after } = await controlPrisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Organization WHERE id = ${input.orgId} FOR UPDATE`;
    const current = await loadOrgAndTier(tx, input.orgId);
    if (versionFor(current) !== input.version) {
      throw new AppError(409, "Somebody else changed this workspace while you were working. Reload to see their changes.", { code: "FEATURE_OVERRIDES_CHANGED" });
    }
    refuseHeldKeys(clean, current.held);
    const never = beyondTierProblem(current.tier, current.own, clean);
    if (never) throw new AppError(422, `${never} Nothing was saved.`, { code: "OVERRIDE_NOT_IN_TIER" });
    refuseUnconfirmedGrants(grantsOn(current.tier, classifyOverrides(current.tierLimit, clean)), current.tier, input.acknowledgeGrants);
    const stored = { ...split(current.org.featureOverrides, current.held).kept, ...clean };
    await tx.organization.update({
      where: { id: current.org.id },
      data: {
        // SQL NULL rather than `{}` when empty, so "no override" is ONE state in the database rather
        // than two every reader would have to treat alike. `Prisma.DbNull` and not a bare `null`: on
        // a nullable Json column Prisma cannot tell a bare null from the JSON value `null`, which
        // would be a third state and the worst of the three.
        featureOverrides: Object.keys(stored).length ? (stored as Prisma.InputJsonValue) : Prisma.DbNull
      }
    });
    return { loaded: { ...current, own: clean }, before: readFeatureOverrides(current.org.featureOverrides), after: stored };
  });
  const view = viewOf(loaded);

  // AWAITED, not detached. The whole promise of this feature is that a grant cannot happen
  // unrecorded, and a fire-and-forget audit write is a recording that may or may not exist.
  await platformAudit(
    "PLATFORM_ADMIN",
    input.actorLabel,
    "organization.feature_overrides_set",
    "Organization",
    view.organizationId,
    { slug: view.slug, tier: view.effectiveTier, keys: Object.keys(clean), grants: view.grants },
    { reason: input.reason, ipAddress: input.ipAddress, before, after: after as Prisma.InputJsonValue }
  );

  return view;
}

/** A key this tier can never have grants nothing, so it asks for no confirmation. It stays stored (kept from a higher plan,
 *  back with it); a new one is refused by `beyondTierProblem`. */
const grantsOn = (tier: PlanTier, classified: ClassifiedOverride[]) => grantingKeys(classified).filter((key) => !neverInTier(tier, key));

function refuseHeldKeys(sent: FeatureOverrides, held: readonly string[]): void {
  const wrong = Object.keys(sent).filter((key) => held.includes(key));
  if (wrong.length > 0) throw new AppError(422, `${wrong.join(", ")} is changed under Modules, not here. Nothing was saved.`, { code: "OVERRIDE_IN_MODULES" });
}

/** The granting keys are NAMED in the message as well: the console works out the same list, and anything calling the API
 *  directly has only the message to go by. */
function refuseUnconfirmedGrants(grants: FeatureOverrideKey[], tier: string, acknowledged: boolean): void {
  if (grants.length === 0 || acknowledged) return;
  throw new AppError(
    422,
    `This would grant ${grants.join(", ")} beyond what the ${tier} plan includes. That is allowed, but it has to be deliberate — confirm the grant and it will be recorded against your name in the audit trail.`,
    { code: "OVERRIDE_GRANTS_BEYOND_PLAN" }
  );
}
