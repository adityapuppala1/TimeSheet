/** An offer as the subject of an approval request (programme phase 4 D20); hr-approval-requests/subjects.ts names these. */
import type { Prisma } from "@prisma/client";
import type { HrOfferEventKind } from "@timesheet/shared";
import type { HrApprovalEnd, HrApprovalSubjectFacts } from "../hr-approval-requests/subjects.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { hrOfferAccessOf } from "./access.js";

type Tx = Prisma.TransactionClient;

export async function addHrOfferEvent(tx: Tx, offer: { id: string; version: number }, kind: HrOfferEventKind, byId: string | null, at: Date): Promise<string> {
  const { id } = await tx.hrOfferEvent.create({ data: { offerId: offer.id, kind, at, byId, version: offer.version }, select: { id: true } });
  return id;
}

const WRITING = ["CREATED", "EDITED", "REVISED"] satisfies HrOfferEventKind[];

/** Whoever wrote any version: a new one starts as a copy of the one before. */
export async function hrOfferWriters(db: Tx, offerId: string): Promise<string[]> {
  const rows = await db.hrOfferEvent.findMany({ where: { offerId, kind: { in: WRITING }, byId: { not: null } }, select: { byId: true } });
  return [...new Set(rows.flatMap((r) => r.byId ?? []))];
}

/** Notes who changed a draft that others wrote so far, so that they cannot decide it. The caller holds the offer. */
export async function noteHrOfferEdit(tx: Tx, offer: { id: string; version: number }, byId: string, at: Date): Promise<void> {
  if ((await tx.hrOfferEvent.count({ where: { offerId: offer.id, version: offer.version, byId, kind: { in: WRITING } } })) === 0) await addHrOfferEvent(tx, offer, "EDITED", byId, at);
}

/** Approved: it may be sent. Rejected or withdrawn: a draft again, whose letter is filled anew at the next submission. */
export async function settleHrOfferApproval(tx: Tx, id: string, end: HrApprovalEnd, byId: string | null): Promise<void> {
  const status = end === "APPROVED" ? "APPROVED" : "DRAFT";
  const offer = await tx.hrOffer.update({ where: { id }, data: { status, seen: { increment: 1 } }, select: { id: true, version: true } });
  if (end !== "APPROVED") await tx.hrOfferVersion.update({ where: { offerId_version: { offerId: id, version: offer.version } }, data: { submittedAt: null, submittedById: null }, select: { id: true } });
  // Taking a request back is no step of the offer.
  if (end !== "WITHDRAWN") await addHrOfferEvent(tx, offer, end, byId, new Date());
}

export async function describeHrOffers(db: Tx, ids: string[]): Promise<Map<string, HrApprovalSubjectFacts>> {
  const offers = await db.hrOffer.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, version: true, departmentId: true } });
  const [versions, departments] = [
    await db.hrOfferVersion.findMany({ where: { offerId: { in: offers.map((o) => o.id) } }, select: { offerId: true, version: true, designation: true } }),
    await db.hrDepartment.findMany({ where: { id: { in: offers.map((o) => o.departmentId) } }, select: { id: true, name: true } })
  ];
  return new Map(
    offers.map((o) => [
      o.id,
      { code: o.code, title: versions.find((v) => v.offerId === o.id && v.version === o.version)?.designation ?? "", department: departments.find((d) => d.id === o.departmentId)?.name ?? null, openings: 1 }
    ])
  );
}

/** Notes on an offer may speak of its pay (D14). */
export async function seesHrOfferNotes(db: Tx, id: string, viewer: HrViewer): Promise<boolean> {
  const offer = await db.hrOffer.findUnique({ where: { id }, select: { id: true, jobId: true } });
  const job = offer && (await db.hrJob.findUnique({ where: { id: offer.jobId }, select: { recruiterId: true, hiringManagerId: true } }));
  return offer !== null && job !== null && (await hrOfferAccessOf(viewer, offer, job, db)).pay;
}
