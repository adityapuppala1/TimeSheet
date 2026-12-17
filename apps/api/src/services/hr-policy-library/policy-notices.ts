/**
 * WHAT: the one notice of the policy library (plan 3b D16): when a policy version or a privacy notice version
 * is published, everyone it applies to is told, in-app, that there is something to read and accept. Sent
 * after the publish committed (policy.service.ts and privacy-notice.service.ts hand it to runInBackground).
 *
 * THE RULES:
 *   - IN-APP ONLY. Category hr.policy_published has no settings field (notify.service SETTINGS_FIELD null) and
 *     no email template: a company-wide email per version is mass mail, the dev box sends real mail, and the
 *     app-wide banner carries the request anyway. dispatchInAppToMany refuses a category with an email leg,
 *     so this can never start mailing by accident.
 *   - FIXED copy. Never the policy's title, description or change note (ids-only rule): a title can say what a
 *     policy is about, and the notification row outlives the policy. The link is the fixed Policies tab.
 *   - Who: the policy's audience as policy-audience.ts defines it, at the moment of sending (D6): active humans
 *     (never an AI agent, a deactivated or a deleted user) the policy applies to; everyone for the privacy
 *     notice. An archived policy or one with no version asks nobody, so it tells nobody.
 *   - Batches of HR_POLICY_NOTICE_BATCH rows, one after another (never in parallel: one workspace's notices
 *     must not hold many connections). A failed batch is logged and the next one is still sent.
 *   - Never throws. Log lines carry the policy id and error codes only (an error message can quote a row).
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { dispatchInAppToMany, type NotificationCategory } from "../notify.service.js";
import { loadAudience, policyAudienceTest } from "./policy-audience.js";

const CATEGORY = "hr.policy_published" satisfies NotificationCategory;

/** Where the person reads and accepts: My HR profile > Policies. A plain /app path. */
export const HR_POLICY_NOTICE_LINK = "/app/profile/hr?tab=policies";

/** Notification rows per INSERT. */
export const HR_POLICY_NOTICE_BATCH = 500;

const COPY: Record<"POLICY" | "PRIVACY_NOTICE", { title: string; body: string }> = {
  POLICY: {
    title: "A company policy needs your acceptance",
    body: "HR published a policy for you to read and accept. Open My HR profile > Policies."
  },
  PRIVACY_NOTICE: {
    title: "HR's privacy notice has changed",
    body: "Read how your HR data is used and confirm you've seen it. Open My HR profile > Policies."
  }
};

const LOG = "[hr-policy-notice]";

/** Never throws. Reads the policy; to every active human it applies to (loadAudience + policyAppliesTo), in sequential batches, an
 *  in-app notice through dispatchInAppToMany, category "hr.policy_published" (in-app only, D16). Fixed copy, no title. Logs
 *  `[hr-policy-notice] <policyId>: sent <n>` or the error code. */
export async function noticeHrPolicyPublished(policyId: string): Promise<void> {
  try {
    const policy = await prisma.hrCompanyPolicy.findUnique({
      where: { id: policyId },
      select: { kind: true, scopeEmploymentTypes: true, scopeSiteIds: true, currentVersionId: true, archivedAt: true }
    });
    if (!policy || policy.currentVersionId === null || policy.archivedAt !== null) {
      console.info(`${LOG} ${policyId}: sent 0`);
      return;
    }
    const kind = policy.kind === "PRIVACY_NOTICE" ? "PRIVACY_NOTICE" : "POLICY";
    const appliesTo = policyAudienceTest({ kind, scopeEmploymentTypes: policy.scopeEmploymentTypes, scopeSiteIds: policy.scopeSiteIds });
    const userIds = (await loadAudience(prisma)).filter(appliesTo).map((person) => person.id);
    const copy = COPY[kind];
    let sent = 0;
    for (let start = 0; start < userIds.length; start += HR_POLICY_NOTICE_BATCH) {
      try {
        sent += await dispatchInAppToMany({
          userIds: userIds.slice(start, start + HR_POLICY_NOTICE_BATCH),
          category: CATEGORY,
          title: copy.title,
          body: copy.body,
          link: HR_POLICY_NOTICE_LINK
        });
      } catch (error) {
        console.error(`${LOG} ${policyId}: a batch failed: ${errorCodeOf(error)}`);
      }
    }
    console.info(`${LOG} ${policyId}: sent ${sent}`);
  } catch (error) {
    console.error(`${LOG} ${policyId}: failed: ${errorCodeOf(error)}`);
  }
}
