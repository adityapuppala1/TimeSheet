/**
 * Who may do what with an offer (programme phase 4 D13, D14), by relation to its job:
 *   prepare: "work" on the job, or HR with hr:view, hr:manage and hr:documents:sensitive.
 *   read:    "read" of the job, or whoever its approval asked. Without a pay figure.
 *   pay:     "work" on the job; hr:view with hr:documents:sensitive or hr:sensitive:view; whoever its approval asked, while the settings say so.
 * Not allowed to read is the 404 of an unknown id. Allowed to read but not to act, or not to see the pay, is 403.
 */
import type { Prisma } from "@prisma/client";
import { permissions } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrSubjectsAskedOf, may, type HrViewer } from "../hr-approval-requests/views.js";
import { hrForbidden, hrJobAccessOf, loadHrApplicationFor, lockHrJob, visibleHrJobs, type HrApplicationRecord, type HrJobRecord } from "../hr-hiring/access.js";
import { hrOrgBusy } from "../hr-organisation/org-shared.js";
import { getHrInterviewOfferSettings } from "../hr-interviews/settings.js";

type Tx = Prisma.TransactionClient;
/** As the tenant client returns it: without the token and the address hash (TENANT_CLIENT_OMIT). */
export type HrOfferRecord = Omit<Prisma.HrOfferGetPayload<object>, "tokenHash" | "answerIpHash">;
export type HrOfferVersionRecord = Omit<Prisma.HrOfferVersionGetPayload<object>, "payEnc" | "letterEnc">;

export const hrOfferNotFound = () => new AppError(404, "This offer was not found.", { code: "HR_OFFER_NOT_FOUND" });
export const hrOfferInvalid = (message: string) => new AppError(422, message, { code: "HR_OFFER_INVALID" });
export const hrOfferState = (message: string) => new AppError(409, message, { code: "HR_OFFER_STATE" });
export const hrOfferChanged = () => new AppError(409, "Somebody else changed this offer first. Reload it and look again.", { code: "HR_OFFER_CHANGED" });
export const hrOfferExists = (message = "This application already has an offer. Open that one, or withdraw it first.") => new AppError(409, message, { code: "HR_OFFER_EXISTS" });

type JobParties = { recruiterId: string; hiringManagerId: string };

const holdsAll = (viewer: HrViewer, keys: readonly string[]) => keys.every((k) => may(viewer, k));
export const mayPrepareHrOffer = (viewer: HrViewer, job: JobParties) => hrJobAccessOf(viewer, job).work || holdsAll(viewer, [permissions.HR_VIEW, permissions.HR_MANAGE, permissions.HR_DOCUMENTS_SENSITIVE]);

/** Without the approvers, who see it only where the settings say so. */
export const maySeeHrOfferPay = (viewer: HrViewer, job: JobParties | null) =>
  (job !== null && hrJobAccessOf(viewer, job).pay) || (may(viewer, permissions.HR_VIEW) && (may(viewer, permissions.HR_DOCUMENTS_SENSITIVE) || may(viewer, permissions.HR_SENSITIVE_VIEW)));

export interface HrOfferAccess {
  prepare: boolean;
  read: boolean;
  pay: boolean;
  /** Contact details of the candidate, as for the job (hr-hiring/access.ts). */
  contact: boolean;
}

export async function hrOfferAccessOf(viewer: HrViewer, offer: { id: string }, job: JobParties, db: Tx = prisma): Promise<HrOfferAccess> {
  const own = hrJobAccessOf(viewer, job);
  const prepare = mayPrepareHrOffer(viewer, job);
  const pay = maySeeHrOfferPay(viewer, job);
  if (pay && (own.read || prepare)) return { prepare, read: true, pay, contact: own.contact };
  const asked = (await hrSubjectsAskedOf(db, "OFFER", viewer.id)).includes(offer.id);
  const askedMaySee = asked && (await getHrInterviewOfferSettings(db)).approversSeePay;
  return { prepare, read: own.read || prepare || asked, pay: pay || askedMaySee, contact: own.contact };
}

export type HrOfferNeed = "read" | "prepare" | "pay";
export interface HrOfferContext {
  offer: HrOfferRecord;
  application: HrApplicationRecord;
  job: HrJobRecord;
  access: HrOfferAccess;
}

async function contextOf(viewer: HrViewer, offer: HrOfferRecord | null, need: HrOfferNeed, db: Tx): Promise<HrOfferContext> {
  if (!offer || offer.erasedAt !== null) throw hrOfferNotFound();
  const [application, job] = [await db.hrApplication.findUnique({ where: { id: offer.applicationId } }), await db.hrJob.findUnique({ where: { id: offer.jobId } })];
  if (!application || application.erasedAt !== null || !job) throw hrOfferNotFound();
  const access = await hrOfferAccessOf(viewer, offer, job, db);
  if (!access.read) throw hrOfferNotFound();
  if (!access[need]) throw hrForbidden();
  return { offer, application, job, access };
}

/** An exact match on purpose: the id columns ignore case. */
export async function loadHrOfferFor(viewer: HrViewer, id: string, need: HrOfferNeed, db: Tx = prisma): Promise<HrOfferContext> {
  const offer = await db.hrOffer.findUnique({ where: { id } });
  return contextOf(viewer, offer?.id === id ? offer : null, need, db);
}

export async function lockHrOffer(tx: Tx, id: string): Promise<HrOfferRecord | null> {
  await tx.$queryRaw`SELECT id FROM \`HrOffer\` WHERE id = ${id} FOR UPDATE`;
  return tx.hrOffer.findUnique({ where: { id } });
}

/** The job, the person, the application, in that order (phase 4 D3). */
export async function lockHrOfferParties(tx: Tx, of: { jobId: string; candidateId: string; applicationId: string }): Promise<{ job: HrJobRecord; application: HrApplicationRecord } | null> {
  const job = await lockHrJob(tx, of.jobId);
  await tx.$queryRaw`SELECT id FROM \`HrCandidate\` WHERE id = ${of.candidateId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM \`HrApplication\` WHERE id = ${of.applicationId} FOR UPDATE`;
  const application = await tx.hrApplication.findUnique({ where: { id: of.applicationId } });
  if (!job || !application) return null;
  // Merged into another person between the read and the lock: that person is not locked.
  if (application.candidateId !== of.candidateId) throw hrOrgBusy();
  return { job, application };
}

/** Everything a change of an offer reads, locked, with the caller's access checked again. `seen`: the row version they were shown. */
export async function lockHrOfferFor(tx: Tx, viewer: HrViewer, id: string, seen: number): Promise<HrOfferContext> {
  const before = await tx.hrOffer.findUnique({ where: { id } });
  if (!before) throw hrOfferNotFound();
  await lockHrOfferParties(tx, before);
  const context = await contextOf(viewer, await lockHrOffer(tx, id), "prepare", tx);
  if (context.offer.seen !== seen) throw hrOfferChanged();
  return context;
}

/** For a new offer: may this person prepare one for the application? */
export async function loadHrApplicationToOffer(viewer: HrViewer, applicationId: string, db: Tx = prisma) {
  const context = await loadHrApplicationFor(viewer, applicationId, "read", db);
  if (!mayPrepareHrOffer(viewer, context.job)) throw hrForbidden();
  return context;
}

/** The present version. Its two encrypted columns are read by secrets.ts alone. */
export const hrOfferVersionOf = (db: Tx, offer: { id: string; version: number }): Promise<HrOfferVersionRecord> => db.hrOfferVersion.findUniqueOrThrow({ where: { offerId_version: { offerId: offer.id, version: offer.version } } });

/** The offers this person may read, as a filter. */
export async function visibleHrOffers(viewer: HrViewer): Promise<Prisma.HrOfferWhereInput> {
  const jobs = visibleHrJobs(viewer);
  if (Object.keys(jobs).length === 0) return { erasedAt: null };
  const [rows, asked] = [await prisma.hrJob.findMany({ where: jobs, select: { id: true } }), await hrSubjectsAskedOf(prisma, "OFFER", viewer.id)];
  return { erasedAt: null, OR: [{ jobId: { in: rows.map((r) => r.id) } }, { id: { in: asked } }] };
}

