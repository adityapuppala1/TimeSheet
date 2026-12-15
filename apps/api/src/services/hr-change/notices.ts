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
 *  - Plan 2 D7: a handler's `subjectLink` (validated as an /app/ path at registration) is the
 *    subject's in-app link and email button, and the maker's decided link when the maker IS the
 *    subject (an employee cannot open the approvals inbox). Without one, 1b behaviour.
 *  - Plan 2 D8 (S1): for 30 days after a work-email change the subject's email goes to the previous
 *    address as well (subjectNoticeAddresses), one sendMail per address, each with skipBcc, so a
 *    swapped address cannot hide a bank change from the person it belongs to.
 *  - These run AFTER the decision committed (hr-change.service hands them to runInBackground). They
 *    never throw: a failed notice is logged with the request id and an error code (never the
 *    message, which can carry an address or a query) and a decision is never undone.
 */
import { prisma } from "../../config/prisma.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";
import { sendMail } from "../mail.service.js";
import { templates } from "../mail-templates.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { sameUserId } from "./eligibility.js";
import { HR_SUBJECT_HIDDEN_KINDS } from "../../utils/hr-audit-visibility.js";
import type { HrChangeKind } from "@timesheet/shared";

/** `kind` is the request's kind: a hidden kind (HR_SUBJECT_HIDDEN_KINDS) gets the fixed email copy below. */
export type NoticeRow = { id: string; kind?: HrChangeKind; fieldLabel: string; subjectUserId: string; subjectName: string; makerId: string; makerName: string };
export type NoticeOutcome = "APPROVED" | "REJECTED" | "EXPIRED";
/** A handler's subjectLink (plan 2 D7), passed by the engine only when the handler declares one. */
export type NoticeLinkOptions = { link?: string };

const APPROVALS_PATH = "/app/people/approvals";
const link = (id: string) => `${APPROVALS_PATH}?id=${encodeURIComponent(id)}`;

/**
 * Plan 6 D16 (final review SF1): an email about a request of a hidden kind (probation, exit,
 * retention) names nobody and no kind, so a pending termination never sits in a mailbox. Fixed copy
 * for the checkers' and the maker's emails; the in-app notice (behind sign-in) keeps the names.
 */
const isHiddenKind = (req: NoticeRow): boolean => req.kind !== undefined && HR_SUBJECT_HIDDEN_KINDS.includes(req.kind);
const HIDDEN_REQUESTED_SUBJECT = "An HR request is waiting for your approval";
const HIDDEN_REQUESTED_MESSAGE = "An HR request is waiting for your approval. Open TimeSphere to review it.";
const HIDDEN_DECIDED_SUBJECT = "There's an update on your HR request";
const HIDDEN_DECIDED_MESSAGE = "There's an update on an HR request you made. Open TimeSphere to read it.";

/** Never throws: the reason is logged by request id and error code only (no names, no values, no message). */
async function safely(requestId: string, what: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    console.error(`[hr-change-notice] ${what} failed for request ${requestId}: ${errorCodeOf(error)}`);
  }
}

function emailPayload(templateKey: string, name: string, subject: string, message: string, path?: string) {
  return { templateKey, vars: { name, subject, message }, fallback: { subject, html: templates.hrNotice({ name, subject, message, path }) } };
}

async function namesOf(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** To each checker: "<maker> asked to change <field> for <subject>." (toggle and role mutes apply). A hidden kind's email is the fixed D16 copy. */
export async function noticeChangeRequested(req: NoticeRow, checkerIds: readonly string[]): Promise<void> {
  await safely(req.id, "requested notice", async () => {
    const unique = [...new Set(checkerIds)];
    const names = await namesOf(unique);
    const subject = "HR change waiting for approval";
    const message = `${req.makerName} asked to change ${req.fieldLabel} for ${req.subjectName}.`;
    const hidden = isHiddenKind(req);
    const mailSubject = hidden ? HIDDEN_REQUESTED_SUBJECT : subject;
    const mailMessage = hidden ? HIDDEN_REQUESTED_MESSAGE : message;
    for (const userId of unique) {
      await safely(req.id, "checker notice", () =>
        dispatchNotification({
          userId,
          category: "hr.change_requested",
          title: subject,
          body: message,
          link: link(req.id),
          metadata: { hrChangeRequestId: req.id },
          // The email button opens the inbox itself (the mail path allows no query string).
          email: emailPayload("hr.change_requested", names.get(userId) ?? "there", mailSubject, mailMessage, APPROVALS_PATH)
        })
      );
    }
  });
}

/** To the maker: approved / rejected / expired. The caller does not call this for a maker who decided it themselves. A hidden kind's email is fixed copy (D16). */
export async function noticeChangeDecided(req: NoticeRow, outcome: NoticeOutcome, checkerName: string | null, opts?: NoticeLinkOptions): Promise<void> {
  await safely(req.id, "decided notice", async () => {
    const word = outcome === "APPROVED" ? "approved" : "rejected";
    const subject = outcome === "EXPIRED" ? "Your HR change has expired" : `Your HR change was ${word}`;
    let verdict = "nobody decided it within 14 days.";
    if (outcome !== "EXPIRED") verdict = `${word} by ${checkerName ?? "an HR approver"}.`;
    const message = `${req.fieldLabel} for ${req.subjectName}: ${verdict}`;
    // D7: a maker who is the subject (self-service) cannot open the approvals inbox; their own page
    // can. Canonical ids, compared as the database does (B1).
    const subjectLink = opts?.link && sameUserId(req.makerId, req.subjectUserId) ? opts.link : undefined;
    const hidden = isHiddenKind(req);
    await dispatchNotification({
      userId: req.makerId,
      category: "hr.change_decided",
      title: subject,
      body: message,
      link: subjectLink ?? link(req.id),
      metadata: { hrChangeRequestId: req.id, outcome },
      email: hidden
        ? emailPayload("hr.change_decided", req.makerName, HIDDEN_DECIDED_SUBJECT, HIDDEN_DECIDED_MESSAGE, subjectLink ?? APPROVALS_PATH)
        : emailPayload("hr.change_decided", req.makerName, subject, message, subjectLink ?? APPROVALS_PATH)
    });
  });
}

/**
 * To the person the change is about (sensitive handlers only; the caller checks). Unmuteable (D8)
 * and never BCC'd; sent even when the subject is the maker. Never the approvals inbox (it needs
 * hr:view, which a typical subject does not hold): the handler's subjectLink when it declares one
 * (plan 2 D7), else no in-app link and an email button to the app's home page; the text alone
 * carries the warning. The email goes only to an active human (never an AI agent identity), to
 * every subjectNoticeAddresses address (plan 2 D8), and with fixed copy: `hr.change_notice` is not
 * a template key, so a stored override for it, should one ever exist, is never read.
 */
export async function noticeSubject(req: NoticeRow, moment: "requested" | "applied", checkerName?: string | null, opts?: NoticeLinkOptions): Promise<void> {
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
        ...(opts?.link ? { link: opts.link } : {}),
        metadata: { hrChangeRequestId: req.id, moment }
      })
    );
    const person = await prisma.user.findUnique({
      where: { id: req.subjectUserId },
      select: { email: true, name: true, status: true, deletedAt: true, isAgent: true }
    });
    if (!person || person.deletedAt || person.status !== "ACTIVE" || person.isAgent || !person.email) return;
    const html = templates.hrNotice({ name: person.name, subject, message, path: opts?.link });
    // One send per address, each on its own: a failure to one (logged by code, never the address)
    // must not cost the other. Not `sensitive`: the body carries no credential and no value, and a
    // fraud warning must keep its retry. The log endpoint withholds HR bodies instead
    // (email-templates.controller).
    // Loaded on use: email-swap imports the engine, which imports this module, so a static import
    // would close a load-time cycle (engine -> notices -> email-swap -> engine).
    const { subjectNoticeAddresses } = await import("../hr-profile/email-swap.js");
    for (const to of await subjectNoticeAddresses(req.subjectUserId, new Date())) {
      await safely(req.id, "subject email", () =>
        sendMail({ to, subject, html, template: "hr.change_notice", metadata: { hrChangeRequestId: req.id }, skipBcc: true })
      );
    }
  });
}
