/**
 * WHAT: the one notice of the HR documents feature (plan 3a D16): the person a document belongs to is
 * told it was verified, or not accepted, by HR. Sent after the decision committed (document.service.ts
 * hands it to runInBackground).
 *
 * THE RULES:
 *   - FIXED copy. Never the document type (a type name can say "medical"), never the reject reason
 *     (free text HR wrote) and never a file name (it can carry an ID number). The function is not even
 *     handed them. The reason is shown in-app only, on the document row, to the owner and to HR who
 *     can see the document.
 *   - Category hr.document_decided: exempt from the super-admin audit BCC by its `hr.` prefix
 *     (skipsAuditBcc), the leave-decided email toggle and role mutes, like hr.change_decided. The email
 *     is the hrNotice template (editable under the same key), its button opening /app/profile/hr.
 *   - Only to an active human: never an inactive or deleted user and never an AI agent identity.
 *   - Never throws: a failed notice is logged with the document id and an error code (never the
 *     message, which can carry an address), and a decision is never undone.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";

/** Where the person sees their documents (and a reject reason). A plain /app path, as hrNotice's button requires. */
export const HR_DOCUMENT_NOTICE_PATH = "/app/profile/hr";

const CATEGORY = "hr.document_decided" satisfies NotificationCategory;

const COPY: Record<"VERIFIED" | "REJECTED", { title: string; body: string }> = {
  VERIFIED: { title: "HR document checked", body: "HR checked one of your documents." },
  REJECTED: {
    title: "An HR document needs another look",
    body: "HR couldn't accept one of your documents. Open My HR profile > Documents to see why."
  }
};

/** Never throws (the safely() pattern of hr-change/notices.ts; logged by document id and error code only). In-app + email via
 *  dispatchNotification, category "hr.document_decided", link "/app/profile/hr". Fixed copy, no type, reason or file name. */
export async function noticeHrDocumentDecided(subjectUserId: string, documentId: string, outcome: "VERIFIED" | "REJECTED"): Promise<void> {
  try {
    const copy = COPY[outcome];
    const person = await prisma.user.findUnique({ where: { id: subjectUserId }, select: { name: true, status: true, deletedAt: true, isAgent: true } });
    if (!person || person.deletedAt || person.status !== "ACTIVE" || person.isAgent) return;
    await dispatchNotification({
      userId: subjectUserId,
      category: CATEGORY,
      title: copy.title,
      body: copy.body,
      link: HR_DOCUMENT_NOTICE_PATH,
      // The outcome only. This metadata is stored in EmailLog (the in-app row keeps none), where a document
      // id would say which document a person was told about; the fixed link needs no id.
      metadata: { outcome },
      email: {
        templateKey: CATEGORY,
        vars: { name: person.name, subject: copy.title, message: copy.body },
        fallback: { subject: copy.title, html: templates.hrNotice({ name: person.name, subject: copy.title, message: copy.body, path: HR_DOCUMENT_NOTICE_PATH }) }
      }
    });
  } catch (error) {
    console.error(`[hr-document-notice] decided notice failed for document ${documentId}: ${errorCodeOf(error)}`);
  }
}
