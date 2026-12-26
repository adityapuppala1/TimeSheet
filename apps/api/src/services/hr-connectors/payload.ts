/** What is sent to a service, read when it leaves: only the fields it needs. null: there is nothing to send any more. */
import { prisma } from "../../config/prisma.js";
import type { HrJobRecord } from "../hr-hiring/access.js";
import { hrStringsOf } from "../hr-hiring/application-views.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { publicPathOf } from "../hr-hiring/jobs.service.js";
import { getHrHiringSettings } from "../hr-hiring/settings.js";
import { hrOfferVersionOf } from "../hr-offers/access.js";
import { hrOfferLetterFileName, renderHrOfferLetter } from "../hr-offers/letter-pdf.js";
import { openHrOfferVersion } from "../hr-offers/secrets.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { tenantBaseUrl } from "../workspace-directory.service.js";
import { dayOf, type HrServiceRow } from "./core.js";
import { sha256, type HrPostedJob, type HrServicePayload } from "./provider.js";

export interface HrReadyPayload {
  payload: HrServicePayload;
  /** Of a job, so a later change of it shows. */
  hash: string | null;
}

/** The job's own words. Never its pay, its budget, who runs it, or how many applied. */
export async function hrPostedJobOf(job: HrJobRecord): Promise<HrPostedJob> {
  const path = publicPathOf(job, (await getHrHiringSettings()).careers.enabled);
  return {
    code: job.code,
    title: job.title,
    description: job.description,
    skills: hrStringsOf(job.skills),
    location: job.location,
    workMode: job.workMode,
    employmentType: job.employmentType,
    experienceMin: job.experienceMin,
    experienceMax: job.experienceMax,
    lastDay: dayOf(job.closesOn),
    url: path === null ? null : `${tenantBaseUrl()}${path}`
  };
}
export const hrPostedJobHash = (job: HrPostedJob): string => sha256(JSON.stringify(job));

/** Open, not only for the people here, and before its last day. */
export const isPostable = (job: HrJobRecord): boolean => job.status === "OPEN" && job.visibility !== "INTERNAL" && (job.closesOn === null || job.closesOn >= hrToday());

async function jobPayload(row: HrServiceRow): Promise<HrReadyPayload | null> {
  const record = await prisma.hrJob.findUnique({ where: { id: row.jobId } });
  if (!record || !isPostable(record)) return null;
  const job = await hrPostedJobOf(record);
  return { payload: { kind: "JOB_BOARD", job }, hash: hrPostedJobHash(job) };
}

/** The person behind an application, unless they were erased or have no address. */
async function personOf(applicationId: string | null, wanted: (status: string) => boolean = () => true): Promise<{ name: string; email: string } | null> {
  const application = applicationId === null ? null : await prisma.hrApplication.findUnique({ where: { id: applicationId }, select: { candidateId: true, status: true, erasedAt: true } });
  if (!application || application.erasedAt !== null || !wanted(application.status)) return null;
  const person = await prisma.hrCandidate.findUnique({ where: { id: application.candidateId }, select: { name: true, email: true, erasedAt: true } });
  return person?.email && person.erasedAt === null ? { name: person.name, email: person.email } : null;
}

/** Somebody who was rejected, or took their application back, is not checked. */
export const mayBeChecked = (applicationStatus: string): boolean => applicationStatus === "ACTIVE" || applicationStatus === "HIRED";

async function checkPayload(row: HrServiceRow): Promise<HrReadyPayload | null> {
  // The schema asks for it, and once more here: nobody is checked without having agreed, or after taking it back.
  if (row.consentOn === null || row.consentWithdrawnOn !== null) return null;
  const person = await personOf(row.applicationId, mayBeChecked);
  return person && { payload: { kind: "BACKGROUND_CHECK", person, checks: hrStringsOf(row.checks) as Extract<HrServicePayload, { kind: "BACKGROUND_CHECK" }>["checks"] }, hash: null };
}

/** The very version that was sent for a signature, while it is still the offer. */
async function letterPayload(row: HrServiceRow): Promise<HrReadyPayload | null> {
  const offer = row.offerId === null ? null : await prisma.hrOffer.findUnique({ where: { id: row.offerId } });
  if (!offer || offer.erasedAt !== null || offer.version !== row.offerVersion || (offer.status !== "SENT" && offer.status !== "ACCEPTED")) return null;
  const [person, version] = [await personOf(row.applicationId), await hrOfferVersionOf(prisma, offer)];
  const stored = await openHrOfferVersion(version.id);
  if (!person || !stored?.letter.parts) return null;
  const bytes = await renderHrOfferLetter({ company: await hrCompanyName(), code: offer.code, parts: stored.letter.parts, pay: stored.pay });
  return { payload: { kind: "E_SIGNATURE", person: { ...person, name: version.letterName }, letter: { fileName: hrOfferLetterFileName(offer.code), bytes }, lastDay: dayOf(offer.expiresOn)! }, hash: null };
}

const PAYLOADS: Record<string, (row: HrServiceRow) => Promise<HrReadyPayload | null>> = { JOB_BOARD: jobPayload, BACKGROUND_CHECK: checkPayload, E_SIGNATURE: letterPayload };
export const hrServicePayload = (row: HrServiceRow): Promise<HrReadyPayload | null> => PAYLOADS[row.kind](row);
