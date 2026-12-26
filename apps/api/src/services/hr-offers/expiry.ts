/** Offers nobody answered in time (programme phase 4 D29). The link stopped at the end of the last day; this writes it down. */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx } from "../audit.service.js";
import { addHrApplicationEvent } from "../hr-hiring/timeline.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { lockHrOffer, lockHrOfferParties } from "./access.js";
import { tellOfHrOfferEnd } from "./notices.js";
import { endHrOfferTx } from "./sending.js";

const due = () => ({ status: "SENT", expiresOn: { lt: hrToday() } });

async function expireOne(id: string): Promise<boolean> {
  return hrOrgTransaction(async (tx) => {
    const before = await tx.hrOffer.findUnique({ where: { id }, select: { jobId: true, candidateId: true, applicationId: true } });
    if (!before) return false;
    await lockHrOfferParties(tx, before);
    const offer = await lockHrOffer(tx, id);
    // Answered, extended or withdrawn since it was read.
    if (offer?.status !== "SENT" || offer.expiresOn >= hrToday()) return false;
    const now = new Date();
    await endHrOfferTx(tx, offer, "EXPIRED", null, now);
    await addHrApplicationEvent(tx, offer.applicationId, "OFFER_EXPIRED", null, offer.code, now);
    await auditTx(tx, undefined, "hr.offer_expired", "HrOffer", id, { code: offer.code, version: offer.version, from: "SENT", to: "EXPIRED" }, { actorType: "SYSTEM", actorLabel: "Hiring" });
    return true;
  });
}

/** One workspace's. Safe to run twice, and on two replicas. */
export async function expireHrOffers(): Promise<number> {
  const offers = await prisma.hrOffer.findMany({ where: due(), orderBy: { id: "asc" }, select: { id: true } });
  let expired = 0;
  for (const { id } of offers) {
    try {
      if (!(await expireOne(id))) continue;
      expired += 1;
      await tellOfHrOfferEnd(id, "EXPIRED", null);
    } catch (error) {
      console.error(`[hr-offers] offer ${id} could not be expired: ${errorCodeOf(error)}`);
    }
  }
  return expired;
}
