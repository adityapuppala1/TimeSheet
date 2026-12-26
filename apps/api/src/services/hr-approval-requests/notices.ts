/**
 * Telling people about an approval request (programme phase 2 D12): the person it waits for, or the requester (and whoever sent it)
 * once it is approved or rejected. The code and the title only: never the reason, a note or a person. In-app and email.
 *
 * Never throws: a failure is logged by user id and error code only, and one failure does not stop the others.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification } from "../notify.service.js";
import { hrApprovalSubject } from "./subjects.js";

const LOG = "[hr-approval-notice]";
const STATE: Record<string, string> = { PENDING: "is waiting for your approval", APPROVED: "was approved", REJECTED: "was rejected" };
const INBOX = "/app/my-approvals";

/** Who is told, read after the commit: a request that moved on again meanwhile tells its present state. */
async function audienceOf(request: { id: string; status: string; requestedById: string; submittedById: string }): Promise<(string | null)[]> {
  if (request.status === "PENDING") {
    const step = await prisma.hrApprovalStep.findFirst({ where: { requestId: request.id, status: "PENDING" }, select: { personId: true } });
    return [step?.personId ?? null];
  }
  return request.status === "WITHDRAWN" ? [] : [request.requestedById, request.submittedById];
}

/** `actorId` (who caused it) is never told; null for the worker. */
export async function noticeHrApproval(requestId: string, actorId: string | null): Promise<void> {
  try {
    const request = await prisma.hrApprovalRequest.findUnique({ where: { id: requestId }, select: { id: true, kind: true, subjectId: true, status: true, requestedById: true, submittedById: true } });
    if (!request) return;
    const subject = hrApprovalSubject(request.kind);
    const [facts, audience] = await Promise.all([subject.describe(prisma, [request.subjectId]), audienceOf(request)]);
    const about = facts.get(request.subjectId);
    const ids = [...new Set(audience)].filter((id): id is string => id !== null && id !== actorId);
    if (!about || ids.length === 0) return;
    const waiting = request.status === "PENDING";
    const state = STATE[request.status];
    const title = `${about.code} ${state}`;
    const body = `${subject.noun} ${about.code}, ${about.title}, ${state}.`;
    const link = waiting ? INBOX : subject.link(request.subjectId);
    const category = waiting ? "hr.approval_waiting" : "hr.approval_decided";
    const people = await prisma.user.findMany({ where: { id: { in: ids }, ...HR_ORG_PERSON_WHERE }, select: { id: true, name: true } });
    await forEachInOrder(people, async (person) => {
      const vars = { name: person.name, subject: title, message: body };
      await dispatchNotification({
        userId: person.id,
        category,
        title,
        body,
        link,
        metadata: { requestId: request.id },
        email: { templateKey: category, vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path: link }) } }
      }).catch((error: unknown) => console.error(`${LOG} a notice to ${person.id} failed: ${errorCodeOf(error)}`));
    });
  } catch (error) {
    console.error(`${LOG} request ${requestId} failed: ${errorCodeOf(error)}`);
  }
}
