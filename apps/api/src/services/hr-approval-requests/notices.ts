/**
 * Telling people about an approval request (programme phase 2 D12): the person it waits for, or the requester (and whoever sent it)
 * once it is approved or rejected. The code and the title only: never the reason, a note or a person. In-app and email. One exception:
 * whoever gets their own expense claim back reads why in the app. The email never says it, because ADMIN reads the email log.
 *
 * Never throws: a failure is logged by user id and error code only, and one failure does not stop the others.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification } from "../notify.service.js";
import { hrApprovalSubject, type HrApprovalSubject } from "./subjects.js";

const LOG = "[hr-approval-notice]";
const STATE: Record<string, string> = { PENDING: "is waiting for your approval", APPROVED: "was approved", REJECTED: "was rejected" };

/** Who is told, read after the commit: a request that moved on again meanwhile tells its present state. */
async function audienceOf(request: { id: string; status: string; requestedById: string; submittedById: string }): Promise<(string | null)[]> {
  if (request.status === "PENDING") {
    const step = await prisma.hrApprovalStep.findFirst({ where: { requestId: request.id, status: "PENDING" }, select: { personId: true } });
    return [step?.personId ?? null];
  }
  return request.status === "WITHDRAWN" ? [] : [request.requestedById, request.submittedById];
}

/** Why it was sent back, for a subject that says so. */
async function whyOf(request: { id: string; status: string }, subject: HrApprovalSubject): Promise<string | null> {
  if (!subject.sentBack || request.status !== "REJECTED") return null;
  return (await prisma.hrApprovalStep.findFirst({ where: { requestId: request.id, status: "REJECTED" }, select: { note: true } }))?.note ?? null;
}

/** `actorId` (who caused it) is never told; null for the worker. */
export async function noticeHrApproval(requestId: string, actorId: string | null): Promise<void> {
  try {
    const request = await prisma.hrApprovalRequest.findUnique({ where: { id: requestId }, select: { id: true, kind: true, subjectId: true, status: true, requestedById: true, submittedById: true } });
    if (!request) return;
    const subject = hrApprovalSubject(request.kind);
    const [facts, audience, why] = await Promise.all([subject.describe(prisma, [request.subjectId]), audienceOf(request), whyOf(request, subject)]);
    const about = facts.get(request.subjectId);
    const ids = [...new Set(audience)].filter((id): id is string => id !== null && id !== actorId);
    if (!about || ids.length === 0) return;
    const waiting = request.status === "PENDING";
    const state = subject.sentBack && request.status === "REJECTED" ? "was sent back" : STATE[request.status];
    const title = `${about.code} ${state}`;
    const body = `${subject.noun} ${about.code}, ${about.title}, ${state}.`;
    const link = subject.link(request.subjectId);
    // The button of the email takes the part after "?" on its own (hrNotice).
    const [path, search] = link.split("?");
    const query = Object.fromEntries(new URLSearchParams(search));
    const category = waiting ? "hr.approval_waiting" : "hr.approval_decided";
    const people = await prisma.user.findMany({ where: { id: { in: ids }, ...HR_ORG_PERSON_WHERE }, select: { id: true, name: true } });
    await forEachInOrder(people, async (person) => {
      const vars = { name: person.name, subject: title, message: body };
      await dispatchNotification({
        userId: person.id,
        category,
        title,
        body: why ? `${subject.noun} ${about.code}, ${about.title}, ${state}: ${why}` : body,
        link,
        metadata: { requestId: request.id },
        email: { templateKey: category, vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path, query }) } }
      }).catch((error: unknown) => console.error(`${LOG} a notice to ${person.id} failed: ${errorCodeOf(error)}`));
    });
  } catch (error) {
    console.error(`${LOG} request ${requestId} failed: ${errorCodeOf(error)}`);
  }
}
