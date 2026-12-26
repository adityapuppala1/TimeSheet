/**
 * WHAT: the three helpers that turn a plan entitlement into the words a pill prints, read from the same
 * `PLAN_TIER_LIMITS` constant the control plane seeds and the API enforces, so a pill cannot disagree
 * with what a customer is actually allowed to use. Landing.tsx, the AI-by-module grid, the automation
 * timeline and the intake pipeline all import these; nothing about a plan is typed next to a claim.
 *
 * WHY NOT TYPED: gates FAIL CLOSED (see Landing.tsx's header). An over-generous badge means a customer is
 * refused at the moment they try to use what they were shown.
 */
import { deniedByPlan, PLAN_COLUMN_OWNER, PLAN_TIER_LIMITS, PLAN_TIER_SUB_MODULE_DENIES, type ChatPlatform, type PlanTier, type PlanTierLimits } from "@timesheet/shared";

/** Every boolean capability gate on a plan. Keeps `lowestTierFor` from being handed a seat count. */
export type CapabilityGate = {
  [K in keyof PlanTierLimits]: PlanTierLimits[K] extends boolean ? K : never;
}[keyof PlanTierLimits];

export const TIER_ORDER: PlanTier[] = ["STARTER", "TEAM", "ENTERPRISE"];
export const TIER_LABEL: Record<PlanTier, string> = { STARTER: "Starter", TEAM: "Team", ENTERPRISE: "Enterprise" };

/** The cheapest plan that actually switches a capability on, read from the enforced limits. */
export function lowestTierFor(gate: CapabilityGate): string {
  return TIER_LABEL[lowestTierKeyFor(gate)];
}

/** The plan has the switch, and does not leave its module out by name. */
function includes(tier: PlanTier, gate: CapabilityGate): boolean {
  const owner = PLAN_COLUMN_OWNER[gate];
  return PLAN_TIER_LIMITS[tier][gate] && !(owner !== undefined && deniedByPlan(PLAN_TIER_SUB_MODULE_DENIES[tier]).has(owner));
}

/** The same lookup, as the tier key (tests compare it with the limits directly). */
export function lowestTierKeyFor(gate: CapabilityGate): PlanTier {
  return TIER_ORDER.find((candidate) => includes(candidate, gate)) ?? "ENTERPRISE";
}

/** The cheapest plan that allows a chat platform, or null if none does. */
export function lowestTierForChat(platform: ChatPlatform): string | null {
  const tier = TIER_ORDER.find((candidate) => PLAN_TIER_LIMITS[candidate].allowedChatPlatforms.includes(platform));
  return tier ? TIER_LABEL[tier] : null;
}

/** What a pill prints for a gate: nothing when every plan has it, "Enterprise" for the top tier, "Team and up" for the middle. */
export function pillFor(gate: CapabilityGate | undefined): string | undefined {
  if (!gate) return undefined;
  const tier = lowestTierKeyFor(gate);
  if (tier === "STARTER") return undefined;
  return tier === "ENTERPRISE" ? TIER_LABEL.ENTERPRISE : `${TIER_LABEL[tier]} and up`;
}

/** The pill for a chat platform, by the same rule. */
export function chatPillFor(platform: ChatPlatform): string | undefined {
  const label = lowestTierForChat(platform);
  if (!label || label === TIER_LABEL.STARTER) return undefined;
  return label === TIER_LABEL.ENTERPRISE ? label : `${label} and up`;
}
