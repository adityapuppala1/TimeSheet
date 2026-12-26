/**
 * The answer to an offer (programme phase 4 D25 to D28): the candidate's own, through their link, or one the hiring team records. Both
 * run the same transaction, once.
 *
 * LOCKS: the hiring settings (shared), the job, the person, the application, the offer, then a pre-joiner that is taken over. The first
 * to lock wins: a second acceptance finds the offer accepted, and anything that ended it leaves the link dead.
 * Accepting makes the pre-joiner in the same commit, with Onboarding on or off. No seat is taken: conversion does that.
 */
import type { Prisma } from "@prisma/client";
import { stopHrSignaturesTx } from "../hr-connectors/life.js";
import { hrOfferRecordAnswerSchema, hrPreJoinerCreateSchema, type EmploymentTypeKey, type HrOfferDeclineReason, type HrOfferView } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import type { HrApplicationRecord, HrJobRecord } from "../hr-hiring/access.js";
import { hrStagesOf } from "../hr-hiring/job-shared.js";
import { readHrHiringSettingsTx, type HrHiringSettings } from "../hr-hiring/settings.js";
import { addHrApplicationEvent } from "../hr-hiring/timeline.js";
import { queueFirstHrJoinerLinkTx, sendFirstHrJoinerLink } from "../hr-joining/links.js";
import { HR_ORG_PERSON_WHERE, hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { HR_PRE_JOINER_ENTITY, lockHrPreJoiner } from "../hr-pre-joiners/pre-joiner-lock.js";
import { hrOfferState, hrOfferVersionOf, loadHrOfferFor, lockHrOfferFor, type HrOfferRecord, type HrOfferVersionRecord } from "./access.js";
import { addHrOfferEvent } from "./approval.js";
import { fileHrOfferLetter } from "./filing.js";
import { tellOfHrOfferEnd } from "./notices.js";
import { getHrOffer } from "./views.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrOffer";
const DEPARTMENT_MAX = 80;

export interface HrAnswerer {
  /** null: the candidate. */
  byId: string | null;
  provenance: AuditProvenance | undefined;
  ipHash: string | null;
  /** How they told us, when it was recorded. */
  how: string | null;
}
export interface HrAnswerable {
  offer: HrOfferRecord;
  application: HrApplicationRecord;
  job: HrJobRecord;
}

const answered = (by: HrAnswerer, now: Date) => ({ answeredAt: now, answerIpHash: by.ipHash, recordedById: by.byId, recordedHow: by.how, openKey: null, seen: { increment: 1 } });
const noteOf = (offer: HrOfferRecord, by: HrAnswerer) => (by.how === null ? offer.code : `${offer.code}\n${by.how}`);

/* ---------- Accepting ---------- */

/** As Onboarding stores one: a phone or a department it could not take is left out, never cut. */
async function joinerData(tx: Tx, offer: HrOfferRecord, version: HrOfferVersionRecord) {
  const [person, department, manager, site] = [
    await tx.hrCandidate.findUniqueOrThrow({ where: { id: offer.candidateId }, select: { email: true, phone: true } }),
    await tx.hrDepartment.findUnique({ where: { id: offer.departmentId }, select: { name: true } }),
    await tx.user.findFirst({ where: { id: version.managerId, ...HR_ORG_PERSON_WHERE }, select: { id: true } }),
    version.siteId === null ? null : await tx.attendanceSite.findUnique({ where: { id: version.siteId }, select: { id: true } })
  ];
  // A whole pre-joiner, for the rule on its phone alone.
  const phone = hrPreJoinerCreateSchema.safeParse({ name: "Phone", plannedJoinDate: "2000-01-01", phone: person.phone });
  return {
    name: version.letterName,
    personalEmail: person.email,
    phone: phone.success ? phone.data.phone : null,
    plannedJoinDate: version.joiningDate,
    designation: version.designation,
    department: department && department.name.length <= DEPARTMENT_MAX ? department.name : null,
    managerId: manager?.id ?? null,
    siteId: site?.id ?? null,
    employmentType: version.employmentType as EmploymentTypeKey
  };
}

/** An open joiner with this email that HR made by hand meanwhile, and that no other offer made. */
async function openJoinerId(tx: Tx, email: string | null): Promise<string | null> {
  if (email === null) return null;
  const rows = await tx.hrPreJoiner.findMany({ where: { personalEmail: email, status: { in: ["OFFERED", "ACCEPTED"] }, erasedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true } });
  const linked = await tx.hrOffer.findMany({ where: { preJoinerId: { in: rows.map((r) => r.id) } }, select: { preJoinerId: true } });
  return rows.find((r) => !linked.some((l) => l.preJoinerId === r.id))?.id ?? null;
}

async function makeJoiner(tx: Tx, offer: HrOfferRecord, version: HrOfferVersionRecord, by: HrAnswerer, now: Date): Promise<string> {
  const data = await joinerData(tx, offer, version);
  // Staff ids are never null here: whoever prepared the offer stands for the candidate's own click.
  const actorId = by.byId ?? offer.preparedById;
  const existing = await openJoinerId(tx, data.personalEmail);
  if (existing !== null) {
    const { status } = await lockHrPreJoiner(tx, existing, "update");
    if (status === "OFFERED" || status === "ACCEPTED") {
      await tx.hrPreJoiner.update({ where: { id: existing }, data: { ...data, status: "ACCEPTED", acceptedAt: now, updatedById: actorId }, select: { id: true } });
      await auditTx(tx, by.byId ?? undefined, "hr.pre_joiner_updated", HR_PRE_JOINER_ENTITY, existing, { preJoinerId: existing, offerId: offer.id, fields: Object.keys(data) }, by.provenance);
      return existing;
    }
  }
  const { id } = await tx.hrPreJoiner.create({ data: { ...data, status: "ACCEPTED", acceptedAt: now, createdById: actorId }, select: { id: true } });
  await auditTx(tx, by.byId ?? undefined, "hr.pre_joiner_created", HR_PRE_JOINER_ENTITY, id, { preJoinerId: id, offerId: offer.id }, by.provenance);
  return id;
}

export async function acceptHrOfferTx(tx: Tx, { offer, application, job }: HrAnswerable, settings: HrHiringSettings, by: HrAnswerer, now: Date): Promise<void> {
  const version = await hrOfferVersionOf(tx, offer);
  const hiredStage = hrStagesOf(job, settings).find((s) => s.kind === "HIRED")?.id ?? application.stageId;
  await tx.hrApplication.update({ where: { id: application.id }, data: { status: "HIRED", stageId: hiredStage, stageAt: now, hiredAt: now, reachedKind: "HIRED" }, select: { id: true } });
  await addHrApplicationEvent(tx, application.id, "OFFER_ACCEPTED", by.byId, noteOf(offer, by), now);
  await tx.hrApplicationEvent.create({ data: { applicationId: application.id, kind: "HIRED", at: now, byId: by.byId, fromStageId: application.stageId, toStageId: hiredStage }, select: { id: true } });
  const preJoinerId = await makeJoiner(tx, offer, version, by, now);
  // Programme phase 5 D5: the mail with their joining page leaves after the commit.
  await queueFirstHrJoinerLinkTx(tx, preJoinerId);
  await tx.hrOffer.update({ where: { id: offer.id }, data: { ...answered(by, now), status: "ACCEPTED", preJoinerId }, select: { id: true } });
  await tx.hrOfferVersion.update({ where: { id: version.id }, data: { outcome: "ACCEPTED" }, select: { id: true } });
  await addHrOfferEvent(tx, offer, "ACCEPTED", by.byId, now);
  await auditTx(tx, by.byId ?? undefined, "hr.offer_accepted", ENTITY, offer.id, { code: offer.code, version: offer.version, applicationId: application.id, jobId: job.id, preJoinerId, from: "SENT", to: "ACCEPTED" }, by.provenance);
}

/* ---------- Declining ---------- */

export async function declineHrOfferTx(tx: Tx, { offer, application, job }: HrAnswerable, answer: { reason: HrOfferDeclineReason | null; note: string }, by: HrAnswerer, now: Date): Promise<void> {
  await tx.hrOffer.update({ where: { id: offer.id }, data: { ...answered(by, now), status: "DECLINED", declineReason: answer.reason, declineNote: answer.note || null }, select: { id: true } });
  await tx.hrOfferVersion.update({ where: { offerId_version: { offerId: offer.id, version: offer.version } }, data: { outcome: "DECLINED" }, select: { id: true } });
  await addHrOfferEvent(tx, offer, "DECLINED", by.byId, now);
  await stopHrSignaturesTx(tx, offer.id, now);
  await addHrApplicationEvent(tx, application.id, "OFFER_DECLINED", by.byId, noteOf(offer, by), now);
  await auditTx(tx, by.byId ?? undefined, "hr.offer_declined", ENTITY, offer.id, { code: offer.code, version: offer.version, applicationId: application.id, jobId: job.id, from: "SENT", to: "DECLINED" }, by.provenance);
}

/** The effects of an answer, once it is committed: accepting never fails for one of them. */
export function afterHrAnswer(offerId: string, answer: "ACCEPTED" | "DECLINED", actorId: string | null): void {
  runInBackground(tellOfHrOfferEnd(offerId, answer, actorId), "hr-offers");
  if (answer !== "ACCEPTED") return;
  runInBackground(fileHrOfferLetter(offerId), "hr-offers");
  runInBackground(sendFirstHrJoinerLink(offerId), "hr-joining");
}

/* ---------- Recorded by the hiring team ---------- */

/** Possible while the module is off (D1), as the candidate's own link is. */
export async function recordHrOfferAnswer(actor: HrHiringActor, id: string, body: unknown): Promise<HrOfferView> {
  const { seen, answer, declineReason, how } = hrOfferRecordAnswerSchema.parse(body);
  await loadHrOfferFor(actor, id, "prepare");
  await hrOrgTransaction(async (tx) => {
    const settings = await readHrHiringSettingsTx(tx);
    const locked = await lockHrOfferFor(tx, actor, id, seen);
    if (locked.offer.status !== "SENT") throw hrOfferState("This offer is not waiting for an answer.");
    if (locked.offer.expiresOn < hrToday()) throw hrOfferState("The last day to accept has passed. Extend the offer first.");
    if (locked.application.status !== "ACTIVE") throw hrOfferState("This person is no longer in progress.");
    const by: HrAnswerer = { byId: actor.id, provenance: ipOf(actor), ipHash: null, how };
    if (answer === "ACCEPTED") await acceptHrOfferTx(tx, locked, settings, by, new Date());
    else await declineHrOfferTx(tx, locked, { reason: declineReason, note: "" }, by, new Date());
  }, (names) => (names.some((n) => n.includes("preJoinerId")) ? new AppError(409, "This joiner belongs to another offer. Reload and try again.", { code: "HR_OFFER_CHANGED" }) : null));
  afterHrAnswer(id, answer, actor.id);
  return getHrOffer(actor, id);
}

