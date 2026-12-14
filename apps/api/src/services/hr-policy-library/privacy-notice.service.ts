/**
 * WHAT: the workspace's HR privacy notice (spec 7, the 3b line; plan 3b D3, D4, D8, D15, D16): HR reads it (or
 * the starter draft), and an hr:config holder publishes its next version, which every active person is then
 * asked to read and accept (acknowledgement.service.ts).
 *
 * THE RULES:
 *   - D3: the notice is the ONE HrCompanyPolicy row of kind PRIVACY_NOTICE with singletonKey 'PRIVACY_NOTICE'
 *     (unique). It is created lazily on the first publish; two first publishes at once race on the unique key,
 *     and the loser (P2002) re-reads the winner's row, as lazyCreateSettings does. A version's body is PLAIN
 *     TEXT of 50-20 000 characters (hrPrivacyNoticeInputSchema), stored as given and rendered as text, never
 *     as HTML or Markdown. Every publish is the next version, and asks everyone again, the publisher included.
 *     The row is created BEFORE the publish's transaction, so a first publish that then fails leaves a notice
 *     row with no version. That is harmless: every read ignores it (getHrPrivacyNoticeAdmin answers notice
 *     null, "mine" asks only a notice with a current version, the policy list shows POLICY rows only, and
 *     the publish notice skips a row with no version), and the next publish gives it its first version.
 *   - The starter (HR_PRIVACY_NOTICE_STARTER) is only ever handed to the editor: it is NEVER published by the
 *     server. The workspace owner is responsible for the wording (spec 7).
 *   - D4: publishing needs hr:config (403 HR_POLICY_FORBIDDEN) and no maker-checker (research table: "none,
 *     audited"). Reading needs hr:view, or hr:config alone (who edits the notice reads it), as the policy
 *     library does. Permission keys only, never role names.
 *   - D8: the notice belongs to the CORE module: publishing needs it on (HRMS_MODULE_OFF / HRMS_NOT_IN_PLAN);
 *     reading does not. The documents switch never matters here.
 *   - Audit hr.privacy_notice_published { policyId, versionId, number } on entity HrCompanyPolicy: never the
 *     text, never the change note. Log lines carry the policy id and error codes only.
 *   - D15 LOCK ORDER: the publish takes the notice row FOR UPDATE FIRST (policy.service.ts#lockPolicy), then
 *     reads the last number under it (READ COMMITTED, so two publishes number 1 and 2), inserts, and audits
 *     last. Contention, or a lost (policyId, number) race, is 409 HR_REQUEST_BUSY.
 *   - D16: after the commit, policy-notices.ts tells everyone, in-app only, through runInBackground. Nothing
 *     after the commit fails the request: if the re-read fails, the answer is built from what was written.
 *   - The edit, archive and file-version paths of policy.service.ts refuse this row (422 HR_POLICY_KIND).
 */
import { randomUUID } from "node:crypto";
import {
  HR_PRIVACY_NOTICE_STARTER,
  HR_PRIVACY_NOTICE_TITLE,
  hrPrivacyNoticeInputSchema,
  permissions,
  type HrPolicyDetailView,
  type HrPolicyVersionView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { noticeHrPolicyPublished } from "./policy-notices.js";
import { HR_POLICY_ENTITY, canonicalActorId, getHrPolicy, hrPolicyBusy, hrPolicyReadForbidden, hrPolicyWriteForbidden, lockPolicy } from "./policy.service.js";

/** The notice row's singletonKey (unique). */
const SINGLETON_KEY = "PRIVACY_NOTICE";

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

/** A singletonKey row of another kind breaks D3's invariant (only ensureNoticeRow writes that key): fail closed. */
const noticeInvalid = () => new AppError(500, "The privacy notice record on this server is invalid.", { code: "HR_PRIVACY_NOTICE_INVALID" });

/** The notice row, or null before the first publish. */
async function findNoticeRow(): Promise<{ id: string; kind: string; currentVersionId: string | null } | null> {
  return prisma.hrCompanyPolicy.findUnique({ where: { singletonKey: SINGLETON_KEY }, select: { id: true, kind: true, currentVersionId: true } });
}

/** hr:view (or hr:config alone). { notice: HrPolicyDetailView | null; starter: string }: notice is null until the first version is
 *  published (starter = HR_PRIVACY_NOTICE_STARTER, for the editor's first draft; never published by the server). No module gate. */
export async function getHrPrivacyNoticeAdmin(actor: HrActor): Promise<{ notice: HrPolicyDetailView | null; starter: string }> {
  if (!holds(actor, permissions.HR_VIEW) && !holds(actor, permissions.HR_CONFIG)) throw hrPolicyReadForbidden();
  const row = await findNoticeRow();
  if (!row || row.kind !== "PRIVACY_NOTICE" || row.currentVersionId === null) return { notice: null, starter: HR_PRIVACY_NOTICE_STARTER };
  return { notice: await getHrPolicy(actor, row.id), starter: HR_PRIVACY_NOTICE_STARTER };
}

/** D3: the singleton's id, created on the first publish. A lost creation race (P2002 on singletonKey) re-reads the winner's row. */
async function ensureNoticeRow(actorId: string): Promise<string> {
  const existing = await findNoticeRow();
  if (existing) {
    if (existing.kind !== "PRIVACY_NOTICE") throw noticeInvalid();
    return existing.id;
  }
  try {
    const created = await prisma.hrCompanyPolicy.create({
      data: { id: randomUUID(), kind: "PRIVACY_NOTICE", singletonKey: SINGLETON_KEY, title: HR_PRIVACY_NOTICE_TITLE, createdById: actorId },
      select: { id: true }
    });
    return created.id;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const winner = await findNoticeRow();
    if (!winner) throw error;
    if (winner.kind !== "PRIVACY_NOTICE") throw noticeInvalid();
    return winner.id;
  }
}

/** What a publish's transaction wrote (the post-commit fallback view is built from it). */
interface PublishedNotice {
  policyId: string;
  title: string;
  versionId: string;
  number: number;
  publishedAt: Date;
  body: string;
  changeNote: string | null;
}

/** The publisher's view of the version that has just COMMITTED: the detail any read serves, or, if that read fails, a minimal view of
 *  what was written (no counts, no names, no actions). Never an error. */
async function committedView(actor: HrActor, published: PublishedNotice): Promise<HrPolicyDetailView> {
  try {
    return await getHrPolicy(actor, published.policyId);
  } catch (error) {
    console.error(`[hr-policies] privacy notice ${published.policyId} is stored; its view fell back to the minimal one: ${errorCodeOf(error)}`);
  }
  const version: HrPolicyVersionView = {
    id: published.versionId,
    number: published.number,
    publishedAt: published.publishedAt.toISOString(),
    publishedBy: null,
    changeNote: published.changeNote,
    file: null,
    body: published.body
  };
  return {
    id: published.policyId,
    kind: "PRIVACY_NOTICE",
    title: published.title,
    description: null,
    scope: { employmentTypes: [], siteIds: [] },
    archived: false,
    currentVersion: version,
    counts: { inScope: 0, acknowledged: 0, pending: 0 },
    can: { edit: false, publish: false, archive: false },
    versions: [version]
  };
}

/** hr:config (HR_POLICY_FORBIDDEN); assertHrmsModuleEnabled("core"); hrPrivacyNoticeInputSchema. Ensure the singleton row
 *  (create kind PRIVACY_NOTICE, singletonKey 'PRIVACY_NOTICE', title HR_PRIVACY_NOTICE_TITLE; a P2002 re-reads), then tx: SELECT it FOR UPDATE,
 *  version.create (number = max + 1, body), currentVersionId, auditTx hr.privacy_notice_published { policyId, versionId, number } (never the
 *  text). After commit: runInBackground(noticeHrPolicyPublished(policyId)). */
export async function publishHrPrivacyNotice(actor: HrActor, body: unknown): Promise<HrPolicyDetailView> {
  if (!holds(actor, permissions.HR_CONFIG)) throw hrPolicyWriteForbidden();
  await assertHrmsModuleEnabled("core");
  const input = hrPrivacyNoticeInputSchema.parse(body);
  const actorId = await canonicalActorId(actor);
  const noticeId = await ensureNoticeRow(actorId);
  let published: PublishedNotice;
  try {
    published = await prisma.$transaction(async (tx): Promise<PublishedNotice> => {
      // D15: the notice row FIRST.
      const policy = await lockPolicy(tx, noticeId);
      if (!policy || policy.kind !== "PRIVACY_NOTICE") throw noticeInvalid();
      const last = await tx.hrCompanyPolicyVersion.findFirst({ where: { policyId: policy.id }, orderBy: [{ number: "desc" }], select: { number: true } });
      const number = (last?.number ?? 0) + 1;
      const version = await tx.hrCompanyPolicyVersion.create({
        data: { policyId: policy.id, number, body: input.body, changeNote: input.changeNote, publishedById: actorId },
        select: { id: true, publishedAt: true }
      });
      await tx.hrCompanyPolicy.update({ where: { id: policy.id }, data: { currentVersionId: version.id, updatedById: actorId }, select: { id: true } });
      await auditTx(tx, actorId, "hr.privacy_notice_published", HR_POLICY_ENTITY, policy.id, { policyId: policy.id, versionId: version.id, number }, ipOf(actor));
      return { policyId: policy.id, title: policy.title, versionId: version.id, number, publishedAt: version.publishedAt, body: input.body, changeNote: input.changeNote };
    }, HR_TX_OPTIONS);
  } catch (error) {
    // A lost (policyId, number) race means the row lock was not what serialised it: nothing was written, try again.
    if (isHrLockContention(error) || isUniqueViolation(error)) throw hrPolicyBusy();
    throw error;
  }
  // D16, after the commit: everyone is told in-app. Never awaited, never fails the request.
  runInBackground(noticeHrPolicyPublished(published.policyId), "hr-policy-notice");
  return committedView(actor, published);
}
