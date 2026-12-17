/**
 * HRMS phase 5: the probation OUTCOME notices, confirmed and extended (spec 3.7; plan 5 D11).
 *
 * Callers: Task 2's PROBATION_EXTEND handler calls noticeProbationExtended from its afterApproved hook (with
 * `reason: null`); confirmProbation and the legacy extendProbation (probation.service.ts) call these after their
 * commit, through runInBackground. The tests of Tasks 2 and 3 mock this module.
 *
 * THE RULES (D11):
 *   - Who: the person, and their manager when that manager is ACTIVE and not deleted (read again here, so a
 *     manager change made since the decision is honoured).
 *   - IN-APP: the title and body as before plan 5, with the date. The legacy extension's body adds
 *     "Reason: <reason>" only when `reason` is not null (People (HR) off); the request path passes null, because
 *     the reason was written for the checker.
 *   - EMAIL: fixed copy that says only that an update is waiting, never the outcome, a date or a reason (spec 3.7:
 *     an email outlives the decision and can be forwarded). To the person "An update about your probation" /
 *     "There's an update about your probation. Open TimeSphere to read it."; to the manager "An update about
 *     <name>'s probation" / "There's an update about <name>'s probation. Open TimeSphere to read it.". One copy
 *     for every outcome, with People (HR) on or off.
 *   - Category and template key `hr.probation` (BCC-exempt by its `hr.` prefix; the leave-decided email toggle),
 *     with the templates.hrNotice fallback.
 *   - Never throws: a failure is logged by user id and error code only, and the outcome is never undone. One
 *     recipient's failure does not stop the other's notice.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";

/** The person whose probation changed. `managerId` is read again for an ACTIVE manager by the notice. */
export interface ProbationNoticePerson {
  id: string;
  name: string;
  managerId: string | null;
}

const CATEGORY = "hr.probation" satisfies NotificationCategory;
const PERSON_LINK = "/app/profile";
const MANAGER_LINK = "/app/attendance/org?view=probation";
const LOG = "[hr.probation]";

interface Recipient {
  id: string;
  name: string;
  isPerson: boolean;
}

/** One recipient's in-app copy. The email is built from `isPerson` and the person's name alone (D11). */
interface InApp {
  title: string;
  body: string;
}

async function recipientsOf(person: ProbationNoticePerson): Promise<Recipient[]> {
  const out: Recipient[] = [{ id: person.id, name: person.name, isPerson: true }];
  if (person.managerId) {
    const m = await prisma.user.findFirst({ where: { id: person.managerId, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } });
    if (m) out.push({ ...m, isPerson: false });
  }
  return out;
}

/** D11: the email says only that an update is waiting. */
function emailCopy(r: Recipient, personName: string): { subject: string; message: string } {
  if (r.isPerson) return { subject: "An update about your probation", message: "There's an update about your probation. Open TimeSphere to read it." };
  return { subject: `An update about ${personName}'s probation`, message: `There's an update about ${personName}'s probation. Open TimeSphere to read it.` };
}

async function sendOne(r: Recipient, person: ProbationNoticePerson, inApp: InApp): Promise<void> {
  try {
    const { subject, message } = emailCopy(r, person.name);
    await dispatchNotification({
      userId: r.id,
      category: CATEGORY,
      title: inApp.title,
      body: inApp.body,
      link: r.isPerson ? PERSON_LINK : MANAGER_LINK,
      email: { templateKey: "hr.probation", vars: { name: r.name, subject, message }, fallback: { subject, html: templates.hrNotice({ name: r.name, subject, message }) } },
      metadata: { probationUserId: person.id }
    });
  } catch (error) {
    console.error(`${LOG} notice failed for user ${r.id}: ${errorCodeOf(error)}`);
  }
}

/** To the person and their active manager, each with its own in-app copy. Never throws. */
async function sendAll(person: ProbationNoticePerson, inAppFor: (r: Recipient) => InApp): Promise<void> {
  let recipients: Recipient[];
  try {
    recipients = await recipientsOf(person);
  } catch (error) {
    console.error(`${LOG} notice failed for user ${person.id}: ${errorCodeOf(error)}`);
    return;
  }
  for (const r of recipients) await sendOne(r, person, inAppFor(r));
}

/** D11: the person and their manager are told the employment is confirmed with effect from `effectiveOn`
 *  (YYYY-MM-DD). Never throws. */
export async function noticeProbationConfirmed(person: ProbationNoticePerson, effectiveOn: string): Promise<void> {
  await sendAll(person, (r) =>
    r.isPerson
      ? { title: "Your employment has been confirmed", body: `Your probation is complete and your employment is confirmed with effect from ${effectiveOn}.` }
      : {
          title: `${person.name}'s employment has been confirmed`,
          body: `${person.name}'s probation is complete and their employment is confirmed with effect from ${effectiveOn}.`
        }
  );
}

/** D11: the person and their manager are told the probation now ends on `change.to` (from `change.from`, both
 *  YYYY-MM-DD). `reason` is the legacy path's in-app reason (People (HR) off); the request path passes null (the
 *  reason was written for the checker). Never in an email. Never throws. */
export async function noticeProbationExtended(person: ProbationNoticePerson, change: { from: string; to: string; reason: string | null }): Promise<void> {
  const reason = change.reason?.trim() ? ` Reason: ${change.reason.trim()}` : "";
  await sendAll(person, (r) =>
    r.isPerson
      ? {
          title: "Your probation has been extended",
          body: `Your probation has been extended to ${change.to}. Your manager or HR will discuss the reasons and what is expected with you.${reason}`
        }
      : { title: `${person.name}'s probation has been extended`, body: `${person.name}'s probation has been extended from ${change.from} to ${change.to}.${reason}` }
  );
}
