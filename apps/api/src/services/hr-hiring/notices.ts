/**
 * Who is told about an application (programme phase 3 D12), after the commit. To the candidate: email, through the workspace's own
 * templates, never copied to the audit BCC. To the recruiter: in-app only, the job's code and title, never the candidate's name.
 * Logs carry ids and codes only.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hrCandidateEmail, type HrCandidateEmailKey } from "../mail-templates.js";
import type { MailAttachment } from "../mail.service.js";
import { dispatchInAppToMany, dispatchTransactional } from "../notify.service.js";
import { hrCompanyName } from "./company.js";

const LOG = "[hr-hiring]";
/** Every email to a candidate; their rows in the email log go when the candidate is erased. */
export const HR_CANDIDATE_EMAIL_KEYS: readonly HrCandidateEmailKey[] = ["hr.candidate_received", "hr.candidate_referred", "hr.candidate_board", "hr.candidate_rejected", "hr.candidate_message", "hr.candidate_interview", "hr.candidate_interview_changed",
  "hr.candidate_interview_cancelled", "hr.candidate_offer", "hr.candidate_offer_withdrawn", "hr.candidate_offer_accepted"];

/** Leaves no copy of what was sent to an address that is no longer a candidate's: erased, merged away or corrected. */
export async function forgetHrCandidateEmailsTx(tx: Prisma.TransactionClient, email: string | null): Promise<void> {
  if (email !== null) await tx.emailLog.deleteMany({ where: { to: email, template: { in: [...HR_CANDIDATE_EMAIL_KEYS] } } });
}

/** Of emails to candidates, those to an address no candidate has now. Before `before`: an email just sent is left alone. */
async function forgetNobodysEmails(addresses: readonly string[], before: Date): Promise<number> {
  const held = await prisma.hrCandidate.findMany({ where: { email: { in: [...addresses] } }, select: { email: true } });
  const live = new Set(held.map((c) => c.email));
  const nobodys = addresses.filter((to) => !live.has(to.toLowerCase()));
  if (nobodys.length === 0) return 0;
  const { count } = await prisma.emailLog.deleteMany({ where: { to: { in: nobodys }, template: { in: [...HR_CANDIDATE_EMAIL_KEYS] }, createdAt: { lte: before } } });
  return count;
}

const SWEEP_BATCH = 500;

/** The daily run's: what an email sent while its candidate was erased, merged or corrected has left behind. */
export async function sweepHrCandidateEmails(): Promise<number> {
  const startedAt = new Date();
  const rows = await prisma.emailLog.groupBy({ by: ["to"], where: { template: { in: [...HR_CANDIDATE_EMAIL_KEYS] } } });
  let removed = 0;
  for (let i = 0; i < rows.length; i += SWEEP_BATCH) removed += await forgetNobodysEmails(rows.slice(i, i + SWEEP_BATCH).map((r) => r.to), startedAt);
  return removed;
}

/** A stranger typed the name: one that holds an address or a link is not put in an email to somebody else. */
const greeted = (name: string) => (/[/@:]|\.\p{L}{2}/u.test(name) ? "there" : name);

/**
 * True when the mail left, or waits in the queue to be tried again. Never throws. `name`: who the caller is shown
 * (shown-person.ts), when staff send it. `extra.make`: what needs the address (an invitation names its attendee). `extra.sensitive`:
 * the text holds a private link, so it is never stored, and never tried again.
 */
export async function emailHrCandidate(
  candidateId: string,
  key: HrCandidateEmailKey,
  facts: Record<string, string>,
  name = "",
  extra: { sensitive?: boolean; make?: (to: { email: string; name: string }) => MailAttachment[] } = {}
): Promise<boolean> {
  let to: string | null = null;
  try {
    const person = await prisma.hrCandidate.findUnique({ where: { id: candidateId }, select: { name: true, email: true, erasedAt: true } });
    if (!person?.email || person.erasedAt !== null) return false;
    to = person.email;
    const { contactEmail, ...rest } = facts;
    const companyName = await hrCompanyName();
    // The address from Hiring settings, else words that name nobody.
    const vars = { ...rest, name: greeted(name || person.name), companyName, hiringContact: contactEmail || `the hiring team at ${companyName}` };
    const result = await dispatchTransactional({ to, templateKey: key, vars, fallback: hrCandidateEmail(key, vars), skipBcc: true, sensitive: extra.sensitive, attachments: extra.make?.({ email: person.email, name: vars.name }) });
    return result.ok || result.status === "QUEUED";
  } catch (error) {
    console.error(`${LOG} an email to candidate ${candidateId} failed: ${errorCodeOf(error)}`);
    return false;
  } finally {
    // Sending writes the address to the email log, perhaps after an erase has emptied it.
    if (to !== null) await forgetNobodysEmails([to], new Date()).catch((error: unknown) => console.error(`${LOG} the email log of candidate ${candidateId} was not checked: ${errorCodeOf(error)}`));
  }
}

/** Tells the job's recruiter that somebody applied or was referred. Never throws. */
export async function noticeNewHrApplication(job: { id: string; code: string; title: string; recruiterId: string }, applicationId: string): Promise<void> {
  try {
    await dispatchInAppToMany({
      userIds: [job.recruiterId],
      category: "hr.application_new",
      title: `New application for ${job.code}`,
      body: `Somebody applied for ${job.title}.`,
      link: `/app/hiring/candidates/${applicationId}`
    });
  } catch (error) {
    console.error(`${LOG} the notice of application ${applicationId} failed: ${errorCodeOf(error)}`);
  }
}
