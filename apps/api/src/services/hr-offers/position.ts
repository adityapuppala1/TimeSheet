/** Conversion of a pre-joiner that an offer made (programme phase 4 D27), inside the conversion's own transaction. */
import type { Prisma } from "@prisma/client";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { isHrPositionAvailable, lockHrPosition } from "../hr-positions/position-shared.js";

type Tx = Prisma.TransactionClient;

/**
 * The new person becomes the holder of the offer's position when it is still open and vacant. When it is not, the conversion goes on
 * without it: the offer to tell the recruiter about comes back. LOCKS: the caller holds the pre-joiner; the position comes after.
 */
export async function fillHrOfferPositionTx(tx: Tx, preJoinerId: string, userId: string, actorId: string, provenance: AuditProvenance | undefined): Promise<{ id: string; code: string; jobId: string } | null> {
  const offer = await tx.hrOffer.findUnique({ where: { preJoinerId }, select: { id: true, code: true, jobId: true, positionId: true } });
  if (!offer?.positionId) return null;
  const position = await lockHrPosition(tx, offer.positionId);
  const free = position !== null && (await isHrPositionAvailable(tx, position.id));
  if (free) {
    await tx.hrPosition.update({ where: { id: position.id }, data: { holderId: userId, vacantSince: null, updatedById: actorId }, select: { id: true } });
    await auditTx(tx, actorId, "hr.position_holder_changed", "HrPosition", position.id, { code: position.code, from: position.holderId, to: userId, offerId: offer.id }, provenance);
  } else {
    await auditTx(tx, actorId, "hr.offer_position_not_filled", "HrOffer", offer.id, { offerId: offer.id, positionId: offer.positionId, preJoinerId }, provenance);
  }
  await tx.hrOffer.update({ where: { id: offer.id }, data: { positionFilled: free }, select: { id: true } });
  return free ? null : { id: offer.id, code: offer.code, jobId: offer.jobId };
}
