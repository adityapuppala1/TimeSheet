/**
 * WHAT: who a company policy or the HR privacy notice applies to, and where one person stands against
 * its current version (spec 3.5, 7; plan 3b D6, D7).
 *
 * THE RULES:
 *   - D6: worked out at READ time over active people, never snapshotted at publish: a joiner, a site move or
 *     a deactivation shows on the next read. "Active people" are active humans only: status ACTIVE, not
 *     deleted, not an AI agent, not a system account (ACTIVE_AUDIENCE_WHERE, the one definition every policy read uses).
 *   - A POLICY's scope is the leave axes (employment types, work sites; empty = everyone on that axis),
 *     judged by leave-calc's inPolicyScope, so a person with no value on a restricted axis is OUT (a
 *     site-scoped policy is not asked of someone with no site). The PRIVACY_NOTICE applies to everyone,
 *     whatever its scope columns hold.
 *   - Site ids compare case-insensitively (the collation does; the shared scope schema stores them
 *     lower-cased), so a person's siteId is lower-cased before the comparison.
 *   - D7: a person is ACKNOWLEDGED only by an acceptance of the CURRENT version; an acceptance of an older one
 *     leaves them PENDING, with acknowledgedVersion naming the newest version they ever accepted.
 *
 * Pure apart from loadAudience. No AI, search or analytics module reads this (D18,
 * hr-documents-ai-boundary.test).
 */
import type { Prisma } from "@prisma/client";
import type { HrPolicyAckStatus } from "@timesheet/shared";
import { inPolicyScope, scopeList } from "../leave-calc.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../workspace-metrics.js";

export interface AudiencePerson {
  id: string;
  employmentType: string | null;
  siteId: string | null;
}

export interface AudiencePolicy {
  kind: "POLICY" | "PRIVACY_NOTICE";
  scopeEmploymentTypes: unknown;
  scopeSiteIds: unknown;
}

/** The most people one audience read returns (a workspace far beyond any plan's seat count). */
export const AUDIENCE_MAX = 20_000;

/** D6: active humans. Every policy read (counts, people lists, "mine", notices) filters on exactly this.
 *  The intake/integration identities (Chat Intake, Email Intake, GitHub Integration, Security Ingestion: ACTIVE,
 *  isAgent false, but an "@system.local" address and nobody who can sign in) are not people, so they are never asked. */
export const ACTIVE_AUDIENCE_WHERE = {
  status: "ACTIVE",
  deletedAt: null,
  isAgent: false,
  NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } }
} as const satisfies Prisma.UserWhereInput;

/** policyAppliesTo with the policy's scope lists read ONCE: for a loop over many people. Pure. */
export function policyAudienceTest(policy: AudiencePolicy): (person: AudiencePerson) => boolean {
  if (policy.kind === "PRIVACY_NOTICE") return () => true;
  const scope = {
    scopeEmploymentTypes: scopeList(policy.scopeEmploymentTypes),
    scopeSiteIds: scopeList(policy.scopeSiteIds).map((id) => id.toLowerCase())
  };
  return (person) => inPolicyScope(scope, { employmentType: person.employmentType, siteId: person.siteId === null ? null : person.siteId.toLowerCase() });
}

/** PRIVACY_NOTICE: everyone; POLICY: inPolicyScope over the two axes (D6). Pure. */
export function policyAppliesTo(policy: AudiencePolicy, person: AudiencePerson): boolean {
  return policyAudienceTest(policy)(person);
}

/** The person's status against the current version: ACKNOWLEDGED only for an ack of the CURRENT version; acknowledgedVersion = the
 *  highest version number they ever accepted (null if none). Pure. */
export function ackStatusFor(
  currentVersionId: string | null,
  acks: readonly { versionId: string; number: number; acknowledgedAt: Date }[]
): { status: HrPolicyAckStatus; acknowledgedAt: string | null; acknowledgedVersion: number | null } {
  const current = currentVersionId === null ? undefined : acks.find((a) => a.versionId.toLowerCase() === currentVersionId.toLowerCase());
  let highest: number | null = null;
  for (const a of acks) if (highest === null || a.number > highest) highest = a.number;
  if (current) return { status: "ACKNOWLEDGED", acknowledgedAt: current.acknowledgedAt.toISOString(), acknowledgedVersion: highest };
  return { status: "PENDING", acknowledgedAt: null, acknowledgedVersion: highest };
}

/** Active humans (status ACTIVE, deletedAt null, isAgent false), take 20000, select id, employmentType, siteId. */
export async function loadAudience(db: Prisma.TransactionClient): Promise<AudiencePerson[]> {
  const rows = await db.user.findMany({
    where: ACTIVE_AUDIENCE_WHERE,
    select: { id: true, employmentType: true, siteId: true },
    orderBy: { id: "asc" },
    take: AUDIENCE_MAX
  });
  return rows.map((r) => ({ id: r.id, employmentType: r.employmentType ?? null, siteId: r.siteId ?? null }));
}
