/**
 * Who hears about an offer (programme phase 4 D13, D24, D26), after the commit. The candidate: by email, the link never stored or
 * logged. The hiring team: in-app, the offer's number and designation, never the candidate's name or a pay figure. Nothing here
 * throws; logs carry ids and codes only.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { emailHrCandidate } from "../hr-hiring/notices.js";
import { getHrHiringSettings } from "../hr-hiring/settings.js";
import { hrShownPerson } from "../hr-hiring/shown-person.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { dispatchInAppToMany } from "../notify.service.js";
import { tenantBaseUrl } from "../workspace-directory.service.js";
import { hrOfferVersionOf } from "./access.js";
import { hrLetterDay } from "./terms.js";

const LOG = "[hr-offers]";

async function quietly<T>(what: string, id: string, work: () => Promise<T>, otherwise: T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    console.error(`${LOG} ${what} ${id} failed: ${errorCodeOf(error)}`);
    return otherwise;
  }
}

/* ---------- To the candidate ---------- */

/** The part after # reaches no server and no log. True when the mail left: it is never queued, since it is never stored. */
export const mailHrOffer = (actor: HrViewer, offerId: string, token: string): Promise<boolean> =>
  quietly(
    "the email of offer",
    offerId,
    async () => {
      const offer = await prisma.hrOffer.findUniqueOrThrow({ where: { id: offerId }, select: { applicationId: true, candidateId: true, expiresOn: true } });
      const { name } = await hrShownPerson(actor, { id: offer.applicationId, candidateId: offer.candidateId });
      return emailHrCandidate(offer.candidateId, "hr.candidate_offer", { lastDay: hrLetterDay(offer.expiresOn), offerLink: `${tenantBaseUrl()}/offer#${token}` }, name, { sensitive: true });
    },
    false
  );

export const mailHrOfferWithdrawn = (actor: HrViewer, offerId: string, candidateId: string): Promise<boolean> =>
  quietly(
    "the withdrawal email of offer",
    offerId,
    async () => {
      const [offer, settings] = await Promise.all([prisma.hrOffer.findUniqueOrThrow({ where: { id: offerId }, select: { applicationId: true } }), getHrHiringSettings()]);
      const { name } = await hrShownPerson(actor, { id: offer.applicationId, candidateId });
      return emailHrCandidate(candidateId, "hr.candidate_offer_withdrawn", { contactEmail: settings.careers.contactEmail ?? "" }, name);
    },
    false
  );

/** "We have your answer", by the name in the letter they accepted. */
const confirmAcceptance = async (offer: { id: string; version: number; candidateId: string }) => {
  const version = await hrOfferVersionOf(prisma, offer);
  await emailHrCandidate(offer.candidateId, "hr.candidate_offer_accepted", { joiningDate: hrLetterDay(version.joiningDate) }, version.letterName);
};

/* ---------- To the hiring team ---------- */

type End = "ACCEPTED" | "DECLINED" | "EXPIRED";
const WHAT: Record<End, { title: string; body: string }> = {
  ACCEPTED: { title: "was accepted", body: "They are in Onboarding now, as a joiner." },
  DECLINED: { title: "was declined", body: "The offer page shows the reason, if they gave one." },
  EXPIRED: { title: "has expired", body: "Nobody answered it in time. You can extend it or withdraw it." }
};

/** `actorId`: who recorded it, and is not told. Accepting also tells HR, who bring the person in. */
export const tellOfHrOfferEnd = (offerId: string, end: End, actorId: string | null): Promise<void> =>
  quietly(
    "the notice of offer",
    offerId,
    async () => {
      const offer = await prisma.hrOffer.findUniqueOrThrow({ where: { id: offerId }, select: { id: true, code: true, version: true, jobId: true, candidateId: true, preparedById: true } });
      const [version, job, hr] = await Promise.all([hrOfferVersionOf(prisma, offer), prisma.hrJob.findUniqueOrThrow({ where: { id: offer.jobId }, select: { recruiterId: true } }), end === "ACCEPTED" ? loadHrDigestRecipients() : []]);
      const userIds = [...new Set([job.recruiterId, offer.preparedById, ...hr.map((p) => p.id)])].filter((id) => id !== actorId);
      const { title, body } = WHAT[end];
      if (userIds.length > 0) await dispatchInAppToMany({ userIds, category: "hr.hiring_update", title: `${offer.code} ${title}`, body: `Offer ${offer.code}, ${version.designation}, ${title}. ${body}`, link: `/app/hiring/offers/${offer.id}` });
      if (end === "ACCEPTED") await confirmAcceptance(offer);
    },
    undefined
  );

/** Once per offer (filing.ts). */
export const tellHrLetterNotFiled = (offerId: string): Promise<void> =>
  quietly(
    "the filing notice of offer",
    offerId,
    async () => {
      const [{ code }, hr] = await Promise.all([prisma.hrOffer.findUniqueOrThrow({ where: { id: offerId }, select: { code: true } }), loadHrDigestRecipients()]);
      if (hr.length === 0) return;
      await dispatchInAppToMany({
        userIds: hr.map((p) => p.id),
        category: "hr.hiring_update",
        title: `The accepted letter of ${code} could not be filed`,
        body: "It has failed for a day. Check the document storage and the HR encryption keys. We go on trying, and the letter can be downloaded on the offer's page until the candidate is erased.",
        link: `/app/hiring/offers/${offerId}`
      });
    },
    undefined
  );

export const tellHrOfferAdvice = (job: { code: string; title: string; recruiterId: string }, applicationId: string, actorId: string): Promise<void> =>
  quietly(
    "the advice notice of application",
    applicationId,
    async () => {
      if (job.recruiterId === actorId) return;
      await dispatchInAppToMany({
        userIds: [job.recruiterId],
        category: "hr.hiring_update",
        title: `The hiring manager recommends an offer for ${job.code}`,
        body: `Read their note on the candidate's page and prepare the offer for ${job.title}.`,
        link: `/app/hiring/candidates/${applicationId}`
      });
    },
    undefined
  );

/** D27: the position went to somebody else, or was closed, between the offer and the joining. */
export const tellPositionNotFilled = (offer: { id: string; code: string; jobId: string }): Promise<void> =>
  quietly(
    "the position notice of offer",
    offer.id,
    async () => {
      const job = await prisma.hrJob.findUniqueOrThrow({ where: { id: offer.jobId }, select: { recruiterId: true } });
      await dispatchInAppToMany({
        userIds: [job.recruiterId],
        category: "hr.hiring_update",
        title: `The position of ${offer.code} was not filled`,
        body: "The person joined, but the position is no longer open and vacant. Check who holds it on the Positions page.",
        link: `/app/hiring/offers/${offer.id}`
      });
    },
    undefined
  );
