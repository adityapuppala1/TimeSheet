/**
 * People a job board sent never saw our careers page, so they never read the privacy notice. Each gets one email with it, through the
 * workspace's own template (hr.candidate_board), and the time it went is kept with the application. Without a written notice nobody is
 * taken in from a board (results.ts).
 *
 * NEVER TWICE: the application is claimed before the email leaves. An email that could not be sent gives the claim back, and the hourly
 * run tries again.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { emailHrCandidate } from "../hr-hiring/notices.js";
import { getHrHiringSettings } from "../hr-hiring/settings.js";

const BATCH = 50;

/** The careers privacy notice, or null while none is written. */
export async function hrCandidateNotice(): Promise<string | null> {
  const text = (await getHrHiringSettings()).careers.privacyNotice.trim();
  return text === "" ? null : text;
}

async function record(applicationId: string, sent: boolean, jobTitle: string): Promise<void> {
  const kind = sent ? "EMAILED" : "EMAIL_FAILED";
  if ((await prisma.hrApplication.count({ where: { id: applicationId, erasedAt: null } })) === 0) return;
  // One line about a failure is enough, however often it is tried.
  if (!sent && (await prisma.hrApplicationEvent.count({ where: { applicationId, kind, byId: null } })) > 0) return;
  await prisma.hrApplicationEvent.create({ data: { applicationId, kind, at: new Date(), byId: null, text: sent ? `Your application for ${jobTitle}, with the privacy notice` : null }, select: { id: true } });
}

async function contact(row: { id: string; candidateId: string; jobId: string }, facts: { privacyNotice: string; contactEmail: string }): Promise<boolean> {
  const job = await prisma.hrJob.findUnique({ where: { id: row.jobId }, select: { title: true } });
  if (!job) return false;
  const { count } = await prisma.hrApplication.updateMany({ where: { id: row.id, noticeSentAt: null, erasedAt: null }, data: { noticeSentAt: new Date() } });
  if (count === 0) return false;
  const sent = await emailHrCandidate(row.candidateId, "hr.candidate_board", { jobTitle: job.title, ...facts });
  if (!sent) await prisma.hrApplication.updateMany({ where: { id: row.id }, data: { noticeSentAt: null } });
  await record(row.id, sent, job.title);
  return sent;
}

/** Everybody who still has to get it, or one of them. Never throws. The number of emails sent. */
export async function sendHrFirstContacts(applicationId?: string): Promise<number> {
  let sent = 0;
  try {
    const { careers } = await getHrHiringSettings();
    if (careers.privacyNotice.trim() === "") return 0;
    const rows = await prisma.hrApplication.findMany({ where: { ...(applicationId === undefined ? {} : { id: applicationId }), noticeDueAt: { not: null }, noticeSentAt: null, erasedAt: null }, orderBy: [{ noticeDueAt: "asc" }, { id: "asc" }], take: BATCH, select: { id: true, candidateId: true, jobId: true } });
    for (const row of rows) if (await contact(row, { privacyNotice: careers.privacyNotice, contactEmail: careers.contactEmail ?? "" })) sent += 1;
  } catch (error) {
    console.error(`[hr-services] the privacy notice to people from a board was not sent: ${errorCodeOf(error)}`);
  }
  return sent;
}
