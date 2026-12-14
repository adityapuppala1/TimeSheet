/**
 * HRMS 1b (Task 6): the notices around an HR change request. HR-confidential, so:
 *
 *  - Titles and bodies are FIXED copy built from names and the field LABEL only. No value (before or
 *    after, plain or masked), no reason and no decision note ever reaches a notification or an email.
 *  - Every category is `hr.*`, so none is copied to the super-admin audit BCC (`skipsAuditBcc`). The
 *    subject's email is sent with `sendMail({ skipBcc: true })` directly, so it is never BCC'd
 *    whatever the category rule (D8).
 *  - The subject's notice (D8) is outside the category toggles and role mutes: an in-app row (its
 *    category has no toggle) plus an email. Muting it would defeat the account-takeover guard, so it
 *    is also sent when the subject is the maker. Its email is NOT an editable template: fixed
 *    `hrNotice` copy straight through sendMail, so a super admin cannot reword or blank the warning.
 *  - These run AFTER the decision committed (hr-change.service hands them to runInBackground). They
 *    never throw: a failed notice is logged with the request id and an error code (never the
 *    message, which can carry an address or a query) and a decision is never undone.
 */
import { prisma } from "../../config/prisma.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";
import { sendMail } from "../mail.service.js";
import { templates } from "../mail-templates.js";
import { errorCodeOf } from "../../utils/error-code.js";

export type NoticeRow = { id: string; fieldLabel: string; subjectUserId: string; subjectName: string; makerId: string; makerName: string };
export type NoticeOutcome = "APPROVED" | "REJECTED" | "EXPIRED";

const APPROVALS_PATH = "/app/people/approvals";
const link = (id: string) => `${APPROVALS_PATH}?id=${encodeURIComponent(id)}`;

/** Never throws: the reason is logged by request id and error code only (no names, no values, no message). */
async function safely(requestId: string, what: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    console.error(`[hr-change-notice] ${what} failed for request ${requestId}: ${errorCodeOf(error)}`);
  }
}

function emailPayload(templateKey: string, name: string, subject: string, message: string) {
  return { templateKey, vars: { name, subject, message }, fallback: { subject, html: templates.hrNotice({ name, subject, message }) } };
}

async function namesOf(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** To each checker: "<maker> asked to change <field> for <subject>." (toggle and role mutes apply). */
export async function noticeChangeRequested(req: NoticeRow, checkerIds: readonly string[]): Promise<void> {
  await safely(req.id, "requested notice", async () => {
    const unique = [...new Set(checkerIds)];
    const names = await namesOf(unique);
    const subject = "HR change waiting for approval";
    const message = `${req.makerName} asked to change ${req.fieldLabel} for ${req.subjectName}.`;
    for (const userId of unique) {
      await safely(req.id, "checker notice", () =>
        dispatchNotification({
          userId,
          category: "hr.change_requested",
          title: subject,
          body: message,
          link: link(req.id),
          metadata: { hrChangeRequestId: req.id },
          email: emailPayload("hr.change_requested", names.get(userId) ?? "there", subject, message)
        })
      );
    }
  });
}

/** To the maker: approved / rejected / expired. The caller does not call this for a maker who decided it themselves. */
export async function noticeChangeDecided(req: NoticeRow, outcome: NoticeOutcome, checkerName: string | null): Promise<void> {
  await safely(req.id, "decided notice", async () => {
    const word = outcome === "APPROVED" ? "approved" : "rejected";
    const subject = outcome === "EXPIRED" ? "Your HR change has expired" : `Your HR change was ${word}`;
    let verdict = "nobody decided it within 14 days.";
    if (outcome !== "EXPIRED") verdict = `${word} by ${checkerName ?? "an HR approver"}.`;
    const message = `${req.fieldLabel} for ${req.subjectName}: ${verdict}`;
    await dispatchNotification({
      userId: req.makerId,
      category: "hr.change_decided",
      title: subject,
      body: message,
      link: link(req.id),
      metadata: { hrChangeRequestId: req.id, outcome },
      email: emailPayload("hr.change_decided", req.makerName, subject, message)
    });
  });
}

/**
 * To the person the change is about (sensitive handlers only; the caller checks). Unmuteable (D8)
 * and never BCC'd; sent even when the subject is the maker. No link: the approvals inbox needs
 * hr:view, which a typical subject does not hold, so the text alone carries the warning (the email's
 * only button opens the app's home page). The email goes only to an active human
 * (never an AI agent identity), and with fixed copy: `hr.change_notice` is not a template key, so
 * a stored override for it, should one ever exist, is never read.
 */
export async function noticeSubject(req: NoticeRow, moment: "requested" | "applied", checkerName?: string | null): Promise<void> {
  await safely(req.id, "subject notice", async () => {
    const subject = moment === "requested" ? "A change to your HR record was requested" : `Your ${req.fieldLabel} was changed`;
    const message =
      moment === "requested"
        ? `${req.makerName} asked to change your ${req.fieldLabel}. You will get another notice if it is approved. If you did not expect this, tell HR now.`
        : `${checkerName ?? "An HR approver"} approved a change to your ${req.fieldLabel} that ${req.makerName} requested. If you did not expect this, tell HR now.`;
    // In-app first: it must not depend on the mail leg. `hr.change_notice` has no toggle, and
    // dispatchNotification with no `email` applies no mute.
    await safely(req.id, "subject in-app notice", () =>
      dispatchNotification({
        userId: req.subjectUserId,
        category: "hr.change_notice" satisfies NotificationCategory,
        title: subject,
        body: message,
        metadata: { hrChangeRequestId: req.id, moment }
      })
    );
    const person = await prisma.user.findUnique({
      where: { id: req.subjectUserId },
      select: { email: true, name: true, status: true, deletedAt: true, isAgent: true }
    });
    if (!person || person.deletedAt || person.status !== "ACTIVE" || person.isAgent || !person.email) return;
    // Not `sensitive`: the body carries no credential and no value, and a fraud warning must keep
    // its retry. The log endpoint withholds HR bodies instead (email-templates.controller).
    await sendMail({
      to: person.email,
      subject,
      html: templates.hrNotice({ name: person.name, subject, message }),
      template: "hr.change_notice",
      metadata: { hrChangeRequestId: req.id },
      skipBcc: true
    });
  });
}
