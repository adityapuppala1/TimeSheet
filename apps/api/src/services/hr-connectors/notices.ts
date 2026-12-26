/** What a person who asked an outside service for something is told. Never who it is about, nor a result: the email log keeps what is sent. */
import { HR_SERVICE_KIND_LABELS, permissions, type HrServiceKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { sendHrNotice } from "../hr-notice.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { grants, holdsRoleWhere, HR_RECIPIENTS_MAX } from "../hr-recipients.js";
import { kindOf, type HrServiceRow } from "./core.js";

export type HrServiceNews = "DONE" | "DECLINED" | "FAILED";
const WHAT: Record<HrServiceKind, Record<HrServiceNews, { title: string; body: string }>> = {
  JOB_BOARD: {
    DONE: { title: "The job was taken down", body: "The board took the posting of" },
    DECLINED: { title: "The board refused the job", body: "The board did not accept the posting of" },
    FAILED: { title: "The job board could not be reached", body: "Something could not be sent to the board for" }
  },
  BACKGROUND_CHECK: {
    DONE: { title: "A background check is finished", body: "There is a result for an application to" },
    DECLINED: { title: "A background check was refused", body: "The service did not accept the check for an application to" },
    FAILED: { title: "A background check could not be sent", body: "The service could not be asked about an application to" }
  },
  E_SIGNATURE: {
    DONE: { title: "A signed letter came back", body: "The letter is signed for an offer for" },
    DECLINED: { title: "A letter was not signed", body: "The person did not sign the letter of an offer for" },
    FAILED: { title: "A letter could not be sent", body: "The letter could not be sent for a signature, for an offer for" }
  }
};
const NEXT: Record<HrServiceKind, Record<HrServiceNews, string>> = {
  JOB_BOARD: { DONE: " offline. Nothing is left to do.", DECLINED: ". Open the job to see it.", FAILED: ". Open the job to try again." },
  BACKGROUND_CHECK: { DONE: ". Open the application to read it.", DECLINED: ". Open the application to see it.", FAILED: ". Open the application to try again." },
  E_SIGNATURE: { DONE: ". Read it, then record the answer on the offer.", DECLINED: ". Open the offer to see it.", FAILED: ". Open the offer to try again." }
};

const linkOf = (row: HrServiceRow): string => {
  if (row.offerId) return `/app/hiring/offers/${row.offerId}`;
  return row.applicationId ? `/app/hiring/candidates/${row.applicationId}` : `/app/hiring/jobs/${row.jobId}`;
};

const LEFT_BODY: Record<HrServiceKind, string> = {
  JOB_BOARD: "A posting could not be taken down at the job board.",
  BACKGROUND_CHECK: "Something could not be deleted at the background check service.",
  E_SIGNATURE: "Something could not be deleted at the signature service."
};
/**
 * A service did not take something back, and the application has stopped asking: whoever sets up HR is told, once a day for each kind,
 * and finds the list in the settings (leftovers.ts). Never throws.
 */
export async function tellHrLeftBehind(kind: HrServiceKind, now: Date = new Date()): Promise<void> {
  try {
    const { count } = await prisma.hrServiceEvent.createMany({ data: [{ kind, direction: "HERE", action: "CANCEL", outcome: "FAILED", deliveryKey: `left:${kind}:${now.toISOString().slice(0, 10)}`, at: now }], skipDuplicates: true });
    if (count === 0) return;
    const people = await prisma.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, holdsRoleWhere(grants(permissions.HR_CONFIG))] }, orderBy: { id: "asc" }, take: HR_RECIPIENTS_MAX, select: { id: true, name: true } });
    const notice = { title: `Delete it at the service by hand: ${HR_SERVICE_KIND_LABELS[kind]}`, body: `${LEFT_BODY[kind]} Open Outside services in the HR settings. "Still to delete at the service" says what to look for there.`, link: "/app/settings?tab=people&section=services", email: true };
    for (const person of people) await sendHrNotice("hr.service", person, notice);
  } catch (error) {
    console.error(`[hr-services] the notice of something left at a service failed: ${errorCodeOf(error)}`);
  }
}

/** Never throws. */
export async function tellHrService(row: HrServiceRow, news: HrServiceNews): Promise<void> {
  try {
    const [person, job] = await Promise.all([
      prisma.user.findFirst({ where: { AND: [{ id: row.createdById }, HR_ORG_PERSON_WHERE] }, select: { id: true, name: true } }),
      prisma.hrJob.findUnique({ where: { id: row.jobId }, select: { code: true, title: true } })
    ]);
    if (!person || !job) return;
    const kind = kindOf(row);
    const { title, body } = WHAT[kind][news];
    await sendHrNotice("hr.service", person, { title: `${title} (${job.code})`, body: `${body} ${job.title} (${job.code})${NEXT[kind][news]}`, link: linkOf(row), email: true });
  } catch (error) {
    console.error(`[hr-services] the notice of ${row.id} failed: ${errorCodeOf(error)}`);
  }
}
