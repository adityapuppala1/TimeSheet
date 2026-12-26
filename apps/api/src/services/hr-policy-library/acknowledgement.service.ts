/**
 * WHAT: the person side of the policy library (spec 3.5, 7; plan 3b Task 5): what a person is asked to read
 * and accept ("mine": the HR privacy notice and the company policies that apply to them), "I accept", and HR's
 * read-only list of the same items for one person.
 *
 * THE RULES:
 *   - D6: who is asked is worked out at READ time (policy-audience.ts): an active human (status ACTIVE, not
 *     deleted, not an AI agent) to whom a non-archived policy with a current version applies by scope; the
 *     privacy notice (once it has a version) applies to everyone. A joiner is asked on their next read, and
 *     a leaver is asked nothing (an agent or a deactivated user can neither list nor accept: 404).
 *   - D7: an acceptance names a VERSION. One row per version and person (unique (versionId, userId)):
 *       - accepting twice (a double click, a retry) returns the existing record and writes no second row or
 *         audit (the in-transaction read, and a lost insert race's P2002, are both a success);
 *       - accepting a version that is no longer current is 409 HR_POLICY_VERSION_STALE and writes nothing
 *         (Review Focus 2); the earlier acceptance of an older version stays, and the person is pending for
 *         the new one;
 *       - the row stores the request's IP (ipAddress, at most 45 characters, else null). It is omitted by the
 *         tenant client (TENANT_CLIENT_OMIT) and served by no view: no response here carries it. The audit row
 *         carries it the way every audit row does, in its own provenance column; the audit METADATA is ids only
 *         ({ policyId, versionId }).
 *       - gap fix D3 (2026-12-16): a NEW acceptance of a POLICY version needs that version's file to have been
 *         SERVED to the person first: an HrPolicyVersionOpen row (versionId, userId), which only the download
 *         route writes, when it sends the bytes (policy.service.ts#downloadHrPolicyVersion). No row is 409
 *         POLICY_NOT_OPENED "Open the policy and read it before you accept it." and writes nothing. Checked
 *         AFTER the stale check (a stale version's answer is to load the new one) and AFTER the repeat check,
 *         so an acceptance recorded before this rule existed stays valid and a repeat of it is still a success.
 *         The privacy notice has no file: its text is in the item the person accepts from, so it needs none.
 *         Each item carries `opened` (always true for the notice) so the web can enable Accept.
 *   - D8: a policy is asked while the documents module is on, the notice while core is on (`requested`).
 *     With documents off, "mine" lists no policies; with core off, the notice is shown but not requested.
 *     pendingCount counts requested PENDING items only (the app-wide banner). Accepting needs the item's
 *     module on (HRMS_MODULE_OFF / HRMS_NOT_IN_PLAN), checked AFTER visibility, so a policy that does not
 *     apply to the caller is the same 404 whatever the switches say.
 *   - One answer for "not yours to accept": a policy for another site, an archived one, one with no version
 *     and an unknown id are all 404 HR_POLICY_NOT_FOUND.
 *   - D15 LOCK ORDER: an acceptance takes the HrCompanyPolicy row LOCK IN SHARE MODE FIRST, then reads the
 *     current version under it (READ COMMITTED), then inserts; auditTx (whose foreign key share-locks the
 *     actor's User row) comes last. A publish holds the same row FOR UPDATE while it moves currentVersionId,
 *     so an acceptance either commits against the version it named or sees the new one and answers 409.
 *     Contention (1205/1213, P2028/P2034) is 409 HR_REQUEST_BUSY.
 *   - HR's per-person list: hr:view, through visibleHrSubject (an unknown id, an AI agent or a deleted user is
 *     404 HR_PERSON_NOT_FOUND); the same items, WITHOUT the notice's text; for a deactivated person nothing
 *     is requested; with documents off its policies are still listed (D8, HR reads), none of them requested.
 *   - Nothing after the acceptance commits fails the request: if the re-read of the item fails, the answer is
 *     built from what the transaction wrote (logged by policy id and error code).
 *   - Every refusal is fixed text that never quotes input; log lines carry ids and error codes only.
 */
import type { Prisma } from "@prisma/client";
import { hrPolicyAcceptSchema, permissions, type HrMyPoliciesView, type HrMyPolicyItem, type HrPolicyKind as SharedHrPolicyKind, type HrmsModule } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { tickHrPoliciesRead } from "../hr-checklists/checklist-catch-up.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { visibleHrSubject } from "../hr-profile/profile.service.js";
import { assertHrmsModuleEnabled, getHrmsStatus } from "../hrms-settings.service.js";
import { ACTIVE_AUDIENCE_WHERE, ackStatusFor, policyAudienceTest, type AudiencePerson } from "./policy-audience.js";
import {
  HR_POLICY_ENTITY,
  POLICY_SELECT,
  VERSION_SELECT,
  hrPolicyBusy,
  hrPolicyNotFound,
  hrPolicyReadForbidden,
  hrPolicyVersionViews,
  type HrPolicyVersionRow,
  type PolicyRow
} from "./policy.service.js";

/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
/** HrPolicyAcknowledgement.ipAddress is VARCHAR(45) (the longest textual IPv6 address). */
const IP_MAX = 45;
/** The most policies one person is asked at once (a workspace far beyond any real library). */
const POLICIES_MAX = 200;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const storedIp = (ip: string | undefined) => (typeof ip === "string" && ip !== "" && ip.length <= IP_MAX ? ip : null);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const sameId = (a: string | null | undefined, b: string | null | undefined) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const staleVersion = () => new AppError(409, "This policy was updated. Read the new version, then accept it.", { code: "HR_POLICY_VERSION_STALE" });
/** Gap fix D3: the version's file was never served to this person. */
const notOpened = () => new AppError(409, "Open the policy and read it before you accept it.", { code: "POLICY_NOT_OPENED" });

/** A person as the audience test sees them, and whether anything may be asked of them (an active human). */
interface Asked extends AudiencePerson {
  active: boolean;
}

/** Which switches are on (HrmsStatus.enabled). */
interface ModulesOn {
  core: boolean;
  documents: boolean;
}

/** D8: the notice belongs to core, a policy to documents. */
const moduleOf = (policy: Pick<PolicyRow, "kind">): HrmsModule => (policy.kind === "PRIVACY_NOTICE" ? "core" : "documents");

/** Would `policy` be asked of `person`, switches aside: it has a current version and, for a POLICY, it is not archived and applies by
 *  scope (D6). The notice applies to everyone. */
function asksOf(policy: PolicyRow, person: AudiencePerson): boolean {
  if (policy.currentVersionId === null) return false;
  if (policy.kind === "PRIVACY_NOTICE") return true;
  return policy.archivedAt === null && policyAudienceTest(policy)(person);
}

/** The actor as an active human (canonical id), or null for an unknown id, an AI agent, a deactivated or a deleted user. */
async function activeHuman(actor: HrActor): Promise<Asked | null> {
  if (!validId(actor.id)) return null;
  const me = await prisma.user.findFirst({ where: { id: actor.id, ...ACTIVE_AUDIENCE_WHERE }, select: { id: true, employmentType: true, siteId: true } });
  return me ? { id: me.id, employmentType: me.employmentType ?? null, siteId: me.siteId ?? null, active: true } : null;
}

/** The rows that may be asked of `person`: the notice (once it has a version) and, with documents on, every non-archived POLICY with a
 *  version that applies to them, by title. */
async function askedRows(person: AudiencePerson, documentsOn: boolean): Promise<{ notice: PolicyRow | null; policies: PolicyRow[] }> {
  const [notice, policies] = await Promise.all([
    prisma.hrCompanyPolicy.findFirst({ where: { kind: "PRIVACY_NOTICE", currentVersionId: { not: null } }, orderBy: [{ id: "asc" }], select: POLICY_SELECT }),
    documentsOn
      ? prisma.hrCompanyPolicy.findMany({
          where: { kind: "POLICY", archivedAt: null, currentVersionId: { not: null } },
          orderBy: [{ title: "asc" }, { id: "asc" }],
          take: POLICIES_MAX,
          select: POLICY_SELECT
        })
      : Promise.resolve([] as PolicyRow[])
  ]);
  return { notice, policies: policies.filter((p) => asksOf(p, person)) };
}

/**
 * `person`'s item for each of `rows` (in order), with their acceptances of each policy: one acknowledgement read, one current-version
 * read, then the version views and the accepted versions' numbers (no N+1). A row whose current version cannot be read is left out
 * (fail closed). withBody false drops the notice's text (HR's per-person list).
 */
async function itemsFor(person: Asked, rows: readonly PolicyRow[], modules: ModulesOn, withBody: boolean): Promise<HrMyPolicyItem[]> {
  if (rows.length === 0) return [];
  const currentIds = rows.map((p) => p.currentVersionId).filter((id): id is string => id !== null);
  const [acks, currents, opens] = await Promise.all([
    prisma.hrPolicyAcknowledgement.findMany({
      where: { userId: person.id, policyId: { in: rows.map((p) => p.id) } },
      select: { policyId: true, versionId: true, acknowledgedAt: true }
    }),
    prisma.hrCompanyPolicyVersion.findMany({ where: { id: { in: currentIds } }, select: VERSION_SELECT }),
    // Gap fix D3: which current versions' files were served to this person.
    prisma.hrPolicyVersionOpen.findMany({ where: { userId: person.id, versionId: { in: currentIds } }, select: { versionId: true } })
  ]);
  const openedIds = new Set(opens.map((o) => o.versionId.toLowerCase()));
  const ackedVersionIds = [...new Set(acks.map((a) => a.versionId))];
  const [views, numbers] = await Promise.all([
    hrPolicyVersionViews(prisma, currents),
    ackedVersionIds.length === 0
      ? Promise.resolve([] as { id: string; number: number }[])
      : prisma.hrCompanyPolicyVersion.findMany({ where: { id: { in: ackedVersionIds } }, select: { id: true, number: true } })
  ]);
  const numberOf = new Map(numbers.map((v) => [v.id.toLowerCase(), v.number]));
  const items: HrMyPolicyItem[] = [];
  for (const p of rows) {
    const view = p.currentVersionId === null ? undefined : views.get(p.currentVersionId.toLowerCase());
    if (!view) continue;
    const mine = acks.flatMap((a) => {
      const number = numberOf.get(a.versionId.toLowerCase());
      return sameId(a.policyId, p.id) && number !== undefined ? [{ versionId: a.versionId, number, acknowledgedAt: a.acknowledgedAt }] : [];
    });
    items.push({
      policyId: p.id,
      kind: p.kind as SharedHrPolicyKind,
      title: p.title,
      description: p.description,
      version: withBody ? view : { ...view, body: null },
      ...ackStatusFor(p.currentVersionId, mine),
      requested: person.active && (moduleOf(p) === "core" ? modules.core : modules.documents),
      opened: p.kind === "PRIVACY_NOTICE" || openedIds.has(view.id.toLowerCase())
    });
  }
  return items;
}

/** "Mine" for `person`: the notice item, the policy items and the requested PENDING count. Policies are listed while `listPolicies`
 *  (the person's own list: documents on; HR's per-person read: always, D8); `requested` always follows the real switches. */
async function viewFor(person: Asked, modules: ModulesOn, withBody: boolean, listPolicies: boolean): Promise<HrMyPoliciesView> {
  const { notice, policies } = await askedRows(person, listPolicies);
  const items = await itemsFor(person, notice ? [notice, ...policies] : policies, modules, withBody);
  return {
    privacyNotice: items.find((i) => i.kind === "PRIVACY_NOTICE") ?? null,
    policies: items.filter((i) => i.kind === "POLICY"),
    pendingCount: items.filter((i) => i.requested && i.status === "PENDING").length
  };
}

/** Signed in (any active human). The privacy notice item when it has a version, plus every non-archived POLICY with a version that applies
 *  to the actor. requested = core on (notice) / documents on (policies); with documents off, policies is [] (D8). pendingCount = requested
 *  PENDING items. The notice item carries its body; policy items carry file metadata only. */
export async function listMyHrPolicies(actor: HrActor): Promise<HrMyPoliciesView> {
  const [me, status] = await Promise.all([activeHuman(actor), getHrmsStatus()]);
  if (!me) throw personNotFound();
  return viewFor(me, status.enabled, true, status.enabled.documents);
}

/** What an acceptance's transaction wrote (null: the person had already accepted this version; nothing was written). */
interface Accepted {
  policy: PolicyRow;
  version: HrPolicyVersionRow;
  acknowledgedAt: Date;
}

/** D15: the policy row LOCK IN SHARE MODE first, the version re-checked under it, then the row and its audit. */
async function acceptTransaction(actor: HrActor, me: Asked, policyId: string, versionId: string): Promise<Accepted | null> {
  try {
    return await prisma.$transaction(async (tx: Prisma.TransactionClient): Promise<Accepted | null> => {
      await tx.$queryRaw`SELECT id FROM \`HrCompanyPolicy\` WHERE id = ${policyId} LOCK IN SHARE MODE`;
      const policy = await tx.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT });
      // Archived, re-scoped or emptied while the request was on its way: still the one 404.
      if (!policy || !asksOf(policy, me)) throw hrPolicyNotFound();
      if (!sameId(policy.currentVersionId, versionId)) throw staleVersion();
      const version = await tx.hrCompanyPolicyVersion.findFirst({ where: { id: policy.currentVersionId as string, policyId: policy.id }, select: VERSION_SELECT });
      if (!version) throw staleVersion();
      const existing = await tx.hrPolicyAcknowledgement.findFirst({ where: { versionId: version.id, userId: me.id }, select: { id: true } });
      if (existing) return null;
      // Gap fix D3: a new acceptance of a policy file needs the file served to this person first (a plain read, no lock).
      if (policy.kind === "POLICY") {
        const opened = await tx.hrPolicyVersionOpen.findFirst({ where: { versionId: version.id, userId: me.id }, select: { id: true } });
        if (!opened) throw notOpened();
      }
      const row = await tx.hrPolicyAcknowledgement.create({
        data: { policyId: policy.id, versionId: version.id, userId: me.id, ipAddress: storedIp(actor.ip) },
        select: { acknowledgedAt: true }
      });
      // Ids only in the metadata; the IP is the audit row's provenance, as on every audit row.
      await auditTx(tx, me.id, "hr.policy_acknowledged", HR_POLICY_ENTITY, policy.id, { policyId: policy.id, versionId: version.id }, ipOf(actor));
      return { policy, version, acknowledgedAt: row.acknowledgedAt };
    }, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw hrPolicyBusy();
    // D7: a lost insert race on (versionId, userId) means the acceptance exists: a success, with no second audit row.
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/** The answer when the re-read after a committed acceptance fails: what the transaction wrote, no names. */
function acceptedFallback(accepted: Accepted): HrMyPolicyItem {
  const { policy, version } = accepted;
  return {
    policyId: policy.id,
    kind: policy.kind as SharedHrPolicyKind,
    title: policy.title,
    description: policy.description,
    version: {
      id: version.id,
      number: version.number,
      publishedAt: version.publishedAt.toISOString(),
      publishedBy: null,
      changeNote: version.changeNote,
      file: null,
      body: version.body
    },
    status: "ACKNOWLEDGED",
    acknowledgedAt: accepted.acknowledgedAt.toISOString(),
    acknowledgedVersion: version.number,
    requested: true,
    // Only an opened version (or the notice) can have been accepted by this request.
    opened: true
  };
}

/** hrPolicyAcceptSchema. The policy must be visible to the actor exactly as listMyHrPolicies would show it (switches aside), else 404
 *  HR_POLICY_NOT_FOUND. Its module must be on (HRMS_MODULE_OFF / HRMS_NOT_IN_PLAN). tx: SELECT policy LOCK IN SHARE MODE (D15);
 *  versionId !== currentVersionId -> 409 HR_POLICY_VERSION_STALE; already accepted -> the existing item; a POLICY version whose file
 *  was never served to the actor -> 409 POLICY_NOT_OPENED (gap fix D3); create the ack { ipAddress: actor.ip ?? null }; auditTx
 *  hr.policy_acknowledged { policyId, versionId } with the IP provenance. A repeat (or a P2002) returns the existing item and writes no
 *  second audit row. Returns the actor's HrMyPolicyItem. */
export async function acknowledgeHrPolicy(actor: HrActor, policyId: string, body: unknown): Promise<HrMyPolicyItem> {
  const { versionId } = hrPolicyAcceptSchema.parse(body);
  if (!validId(policyId)) throw hrPolicyNotFound();
  const [me, policy] = await Promise.all([activeHuman(actor), prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT })]);
  if (!me || !policy || !asksOf(policy, me)) throw hrPolicyNotFound();
  const status = await assertHrmsModuleEnabled(moduleOf(policy));
  const accepted = await acceptTransaction(actor, me, policy.id, versionId);
  // After the commit: a checklist task never decides whether an acceptance stands.
  if (accepted) await tickHrPoliciesRead(me.id);
  try {
    const fresh = await prisma.hrCompanyPolicy.findUnique({ where: { id: policy.id }, select: POLICY_SELECT });
    const [item] = fresh && asksOf(fresh, me) ? await itemsFor(me, [fresh], status.enabled, true) : [];
    if (item) return item;
    if (!accepted) throw hrPolicyNotFound();
    console.error(`[hr-policies] acceptance of ${policy.id} is stored; its view fell back to the minimal one: GONE_AFTER_COMMIT`);
  } catch (error) {
    // Nothing was written by this request: its refusal stands. A committed acceptance is never turned into an error.
    if (!accepted) throw error;
    console.error(`[hr-policies] acceptance of ${policy.id} is stored; its view fell back to the minimal one: ${errorCodeOf(error)}`);
  }
  return acceptedFallback(accepted);
}

/** hr:view + visibleHrSubject (404 HR_PERSON_NOT_FOUND). That person's items as listMyHrPolicies computes them, WITHOUT the notice body.
 *  Policies are listed even with documents off (D8: HR reads keep working), with requested false; a deactivated person's items
 *  still show, and nothing is requested of them. */
export async function listPersonHrPolicies(actor: HrActor, subjectUserId: string): Promise<HrMyPolicyItem[]> {
  if (!holds(actor, permissions.HR_VIEW)) throw hrPolicyReadForbidden();
  const { subject } = await visibleHrSubject(actor, subjectUserId);
  const [person, status] = await Promise.all([
    prisma.user.findUnique({ where: { id: subject.id }, select: { id: true, employmentType: true, siteId: true, status: true } }),
    getHrmsStatus()
  ]);
  if (!person) throw personNotFound();
  const view = await viewFor(
    { id: person.id, employmentType: person.employmentType ?? null, siteId: person.siteId ?? null, active: person.status === "ACTIVE" },
    status.enabled,
    false,
    // D8: HR-side reads keep working with the module off, so HR still sees a person's past acceptances (nothing is requested).
    true
  );
  return view.privacyNotice ? [view.privacyNotice, ...view.policies] : view.policies;
}
