/**
 * Sending an offer and taking it back (programme phase 4 D21, D22). The link holds 256 random bits, of which only the SHA-256 is
 * stored; each sending makes a new one, so the link before it stops with the commit. The mail leaves after the commit. When it does
 * not leave, the offer goes back to what it was, unless somebody changed it meanwhile, and the answer is 502.
 *
 * All checks of D21 run under the job's and the person's lock, so of two sendings for the last opening, or two offers to one person,
 * the second is refused, and an answer never finds the job full.
 */
import { createHash, randomBytes } from "node:crypto";
import { stopHrSignaturesTx } from "../hr-connectors/life.js";
import type { Prisma } from "@prisma/client";
import { hrOfferExtendSchema, hrOfferSeenSchema, hrOfferWithdrawSchema, type HrOfferEventKind, type HrOfferView } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { withdrawHrApproval, type HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { addHrApplicationEvent } from "../hr-hiring/timeline.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrOfferExists, hrOfferInvalid, hrOfferState, hrOfferVersionOf, loadHrOfferFor, lockHrOffer, lockHrOfferFor, type HrOfferContext } from "./access.js";
import { addHrOfferEvent } from "./approval.js";
import { assertHrOpeningLeft, assertNoUpcomingHrInterview } from "./around.js";
import { mailHrOffer, mailHrOfferWithdrawn } from "./notices.js";
import { assertHrOfferable } from "./offers.service.js";
import { assertHrExpiry, assertHrOfferTerms, dateOfDay, termsOfVersion } from "./terms.js";
import { getHrOffer } from "./views.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrOffer";

export const hrOfferTokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** One open offer or one joining for this person, whichever job it is for; and nobody in Onboarding with their address. */
async function assertPersonFree(tx: Tx, { offer }: HrOfferContext): Promise<void> {
  const others = await tx.hrOffer.findMany({ where: { candidateId: offer.candidateId, id: { not: offer.id }, status: { in: ["SENT", "ACCEPTED"] } }, select: { status: true, preJoinerId: true } });
  if (others.some((o) => o.status === "SENT")) throw hrOfferExists("This person has another offer to answer. Only one can be sent at a time.");
  const joining = await tx.hrPreJoiner.count({ where: { id: { in: others.flatMap((o) => o.preJoinerId ?? []) }, status: { in: ["OFFERED", "ACCEPTED"] } } });
  if (joining > 0) throw hrOfferExists("This person accepted another offer and has not joined yet.");
  const person = await tx.hrCandidate.findUniqueOrThrow({ where: { id: offer.candidateId }, select: { email: true } });
  if (person.email === null) throw hrOfferState("This person has no email address, so no offer can be sent.");
  if ((await tx.hrPreJoiner.count({ where: { personalEmail: person.email, status: { in: ["OFFERED", "ACCEPTED"] } } })) > 0) {
    throw new AppError(409, "Somebody with this email address is already in Onboarding. Withdraw them there first.", { code: "HR_OFFER_JOINER_EXISTS" });
  }
}

/** D21. `expiresOn`: as it will be. */
async function assertSendable(tx: Tx, context: HrOfferContext, expiresOn: Date, now: Date): Promise<void> {
  const { offer, application, job } = context;
  assertHrOfferable(application, job);
  if (expiresOn < hrToday()) throw hrOfferState("The last day to accept has passed. Extend the offer first.");
  await assertHrOfferTerms(tx, { ...termsOfVersion(await hrOfferVersionOf(tx, offer)), expiresOn });
  await assertNoUpcomingHrInterview(tx, application.id, now);
  await assertPersonFree(tx, context);
  await assertHrOpeningLeft(tx, job, application.id);
}

/** What the offer was before a sending, to go back to when the mail does not leave. */
const BEFORE = { status: true, openKey: true, tokenHash: true, sentAt: true, openedAt: true, expiresOn: true } as const;
interface Sent {
  token: string;
  candidateId: string;
  before: Prisma.HrOfferGetPayload<{ select: typeof BEFORE }>;
  eventIds: string[];
}

interface Sending {
  kind: Extract<HrOfferEventKind, "SENT" | "SENT_AGAIN" | "EXTENDED">;
  action: string;
  expiresOn: Date;
}

/** A new link on a locked offer. */
async function sendTx(tx: Tx, actor: HrHiringActor, { offer, application, job }: HrOfferContext, { kind, action, expiresOn }: Sending, now: Date): Promise<Sent> {
  const before = await tx.hrOffer.findUniqueOrThrow({ where: { id: offer.id }, select: BEFORE });
  const token = randomBytes(32).toString("base64url");
  const first = offer.status === "APPROVED";
  await tx.hrOffer.update({
    where: { id: offer.id },
    data: { status: "SENT", openKey: application.id, tokenHash: hrOfferTokenHash(token), sentAt: first ? now : (offer.sentAt ?? now), openedAt: first ? null : offer.openedAt, expiresOn, seen: { increment: 1 }, updatedById: actor.id },
    select: { id: true }
  });
  await tx.hrOfferVersion.update({ where: { offerId_version: { offerId: offer.id, version: offer.version } }, data: { outcome: null, ...(first ? { sentAt: now } : {}) }, select: { id: true } });
  const eventIds = [await addHrOfferEvent(tx, offer, kind, actor.id, now)];
  if (first) await addHrApplicationEvent(tx, application.id, "OFFER_SENT", actor.id, offer.code, now);
  await auditTx(tx, actor.id, action, ENTITY, offer.id, { code: offer.code, version: offer.version, applicationId: application.id, jobId: job.id, from: offer.status, to: "SENT" }, ipOf(actor));
  return { token, candidateId: application.candidateId, before, eventIds };
}

/** The mail did not leave: back to what it was, if this is still the same sending. */
async function undoSending(actor: HrHiringActor, offerId: string, { token, before, eventIds }: Sent): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    const offer = await lockHrOffer(tx, offerId);
    const same = await tx.hrOffer.count({ where: { id: offerId, status: "SENT", tokenHash: hrOfferTokenHash(token) } });
    if (!offer || same === 0) return;
    await tx.hrOffer.update({ where: { id: offerId }, data: { ...before, seen: { increment: 1 } }, select: { id: true } });
    const version = { offerId_version: { offerId, version: offer.version } };
    if (before.status !== "SENT") await tx.hrOfferVersion.update({ where: version, data: before.status === "APPROVED" ? { sentAt: null } : { outcome: before.status }, select: { id: true } });
    await tx.hrOfferEvent.deleteMany({ where: { id: { in: eventIds } } });
    await auditTx(tx, actor.id, "hr.offer_email_failed", ENTITY, offerId, { code: offer.code, version: offer.version, from: "SENT", to: before.status }, ipOf(actor));
  });
}

async function send(actor: HrHiringActor, id: string, seen: number, work: (tx: Tx, context: HrOfferContext, now: Date) => Promise<Sending | null>): Promise<HrOfferView> {
  await loadHrOfferFor(actor, id, "prepare");
  await assertHrmsModuleEnabled("hiring");
  const now = new Date();
  const sent = await hrOrgTransaction(
    async (tx) => {
      const context = await lockHrOfferFor(tx, actor, id, seen);
      const sending = await work(tx, context, now);
      return sending && sendTx(tx, actor, context, sending, now);
    },
    (names) => (names.some((n) => n.includes("openKey")) ? hrOfferExists() : null)
  );
  if (sent && !(await mailHrOffer(actor, id, sent.token))) {
    await undoSending(actor, id, sent).catch((error: unknown) => console.error(`[hr-offers] offer ${id} was not set back after its email failed: ${errorCodeOf(error)}`));
    throw new AppError(502, "The email could not be sent, so the offer was not sent. Check the candidate's address and the workspace's email settings, then try again.", { code: "HR_CANDIDATE_EMAIL_FAILED" });
  }
  return getHrOffer(actor, id);
}

export async function sendHrOffer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen } = hrOfferSeenSchema.parse(body);
  return send(actor, id, seen, async (tx, context, now) => {
    if (context.offer.status !== "APPROVED") throw hrOfferState("Only an approved offer can be sent.");
    await assertSendable(tx, context, context.offer.expiresOn, now);
    return { kind: "SENT", action: "hr.offer_sent", expiresOn: context.offer.expiresOn };
  });
}

export async function resendHrOffer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen } = hrOfferSeenSchema.parse(body);
  return send(actor, id, seen, async (_tx, { offer, application, job }) => {
    if (offer.status !== "SENT") throw hrOfferState("This offer is not waiting for an answer.");
    assertHrOfferable(application, job);
    if (offer.expiresOn < hrToday()) throw hrOfferState("The last day to accept has passed. Extend the offer first.");
    return { kind: "SENT_AGAIN", action: "hr.offer_sent_again", expiresOn: offer.expiresOn };
  });
}

/** A later last day. No new approval: nothing else of the offer changes. */
export async function extendHrOffer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const input = hrOfferExtendSchema.parse(body);
  const expiresOn = dateOfDay(input.expiresOn);
  return send(actor, id, input.seen, async (tx, context, now) => {
    const { offer, application, job } = context;
    if (!["APPROVED", "SENT", "EXPIRED"].includes(offer.status)) throw hrOfferState("Only an approved, a sent or an expired offer can be extended.");
    if (expiresOn <= offer.expiresOn) throw hrOfferInvalid("Choose a day after the present last day to accept.");
    assertHrOfferable(application, job);
    assertHrExpiry(expiresOn, (await hrOfferVersionOf(tx, offer)).joiningDate);
    if (offer.status === "APPROVED") {
      await tx.hrOffer.update({ where: { id: offer.id }, data: { expiresOn, seen: { increment: 1 }, updatedById: actor.id }, select: { id: true } });
      await addHrOfferEvent(tx, offer, "EXTENDED", actor.id, now);
      await auditTx(tx, actor.id, "hr.offer_extended", ENTITY, offer.id, { code: offer.code, version: offer.version, from: "APPROVED", to: "APPROVED" }, ipOf(actor));
      return null;
    }
    // One whose day has passed gave its opening back, whether or not the worker has seen it yet.
    if (offer.status === "EXPIRED" || offer.expiresOn < hrToday()) await assertSendable(tx, context, expiresOn, now);
    return { kind: "EXTENDED", action: "hr.offer_extended", expiresOn };
  });
}

const LIVE = ["DRAFT", "PENDING", "APPROVED", "SENT"];

/** Possible while the module is off (D1). The candidate is told only when asked, and never why. */
export async function withdrawHrOffer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen, note, emailCandidate } = hrOfferWithdrawSchema.parse(body);
  await loadHrOfferFor(actor, id, "prepare");
  const now = new Date();
  const { wasSent, candidateId } = await hrOrgTransaction(async (tx) => {
    const { offer, application, job } = await lockHrOfferFor(tx, actor, id, seen);
    if (!LIVE.includes(offer.status)) throw hrOfferState("This offer is closed already.");
    await endHrOfferTx(tx, offer, "WITHDRAWN", actor, now, note || null);
    if (offer.status === "SENT") await addHrApplicationEvent(tx, application.id, "OFFER_WITHDRAWN", actor.id, offer.code, now);
    await auditTx(tx, actor.id, "hr.offer_withdrawn", ENTITY, offer.id, { code: offer.code, version: offer.version, applicationId: application.id, jobId: job.id, from: offer.status, to: "WITHDRAWN" }, ipOf(actor));
    return { wasSent: offer.status === "SENT", candidateId: application.candidateId };
  });
  if (wasSent && emailCandidate) runInBackground(mailHrOfferWithdrawn(actor, id, candidateId), "hr-offers");
  return getHrOffer(actor, id);
}

/** Ends a locked, live offer without an answer: its approval, its link and its place go. */
export async function endHrOfferTx(tx: Tx, offer: { id: string; status: string; version: number }, end: "WITHDRAWN" | "EXPIRED", by: { id: string; ip?: string } | null, now: Date, note: string | null = null): Promise<void> {
  if (offer.status === "PENDING") await withdrawHrApproval(tx, "OFFER", offer.id, by ?? { id: "" });
  await tx.hrOffer.update({ where: { id: offer.id }, data: { status: end, openKey: null, tokenHash: null, seen: { increment: 1 }, ...(end === "WITHDRAWN" ? { withdrawNote: note } : {}), ...(by?.id ? { updatedById: by.id } : {}) }, select: { id: true } });
  await tx.hrOfferVersion.updateMany({ where: { offerId: offer.id, version: offer.version, submittedAt: { not: null } }, data: { outcome: end } });
  await addHrOfferEvent(tx, offer, end, by?.id || null, now);
  await stopHrSignaturesTx(tx, offer.id, now);
}

