/**
 * What moves when a joiner becomes an employee, and what goes when they withdraw (programme phase 5 D11 to D13). Both run inside the one
 * existing transaction of the pre-joiner service, with the joiner's row FOR UPDATE, so a save or an upload by the link either came before
 * and moves along, or finds the link dead.
 */
import { Prisma } from "@prisma/client";
import { HR_JOINER_SEALED_FIELDS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { moveHrAssetReservationsTx, releaseHrAssetReservationsTx } from "../hr-assets/moves.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { endHrJoinerLinksTx, ensureHrJoinerPortalTx } from "./links.js";
import { tellDetailsNotApproved, tellHrDetailsGivenUp } from "./notices.js";
import { openHrJoinerData, sealHrJoinerData, type HrJoinerData, type HrJoinerSealedData } from "./secrets.js";
import { getHrJoiningSettings } from "./settings.js";
import { hrGivenFields } from "./steps.js";

type Tx = Prisma.TransactionClient;
const HOUR_MS = 3_600_000;
/** An hour longer between each two, so about three days. */
export const HR_JOINING_DETAILS_ATTEMPTS = 12;
const REASON = "Given on the joining page before the first day.";

const json = (value: object | undefined) => (value === undefined ? undefined : (value as Prisma.InputJsonValue));
const sealedOf = (data: HrJoinerData): HrJoinerSealedData => Object.fromEntries(HR_JOINER_SEALED_FIELDS.flatMap((f) => (data[f] === undefined ? [] : [[f, data[f]]])));

/** The columns of the new profile that need nobody's approval. */
export async function hrJoinerProfileTx(tx: Tx, preJoinerId: string): Promise<Partial<Prisma.EmployeeProfileUncheckedCreateInput>> {
  const row = await tx.hrJoinerDetails.findUnique({ where: { preJoinerId }, select: { preJoinerId: true, dataEnc: true } });
  if (!row) return {};
  const d = openHrJoinerData(row);
  const columns = {
    parentName: d.parentName,
    currentAddress: json(d.currentAddress),
    permanentAddress: json(d.permanentAddress),
    nationality: d.nationality,
    maritalStatus: d.maritalStatus,
    bloodGroup: d.bloodGroup,
    emergencyContacts: json(d.emergencyContacts)
  };
  return Object.fromEntries(Object.entries(columns).filter(([, value]) => value !== undefined));
}

/** What they read before joining counts, with its own time; a version that is no longer current is asked again by the library. */
async function moveReadsTx(tx: Tx, preJoinerId: string, userId: string): Promise<void> {
  const reads = await tx.hrJoinerPolicyRead.findMany({ where: { preJoinerId } });
  const opened = reads.flatMap(({ policyId, versionId, openedAt }) => (openedAt === null ? [] : [{ policyId, versionId, userId, openedAt }]));
  const accepted = reads.flatMap(({ policyId, versionId, acceptedAt }) => (acceptedAt === null ? [] : [{ policyId, versionId, userId, acknowledgedAt: acceptedAt }]));
  if (opened.length > 0) await tx.hrPolicyVersionOpen.createMany({ data: opened, skipDuplicates: true });
  if (accepted.length > 0) await tx.hrPolicyAcknowledgement.createMany({ data: accepted, skipDuplicates: true });
  await tx.hrJoinerPolicyRead.deleteMany({ where: { preJoinerId } });
}

/** Only the sealed fields stay, under the joiner's own key, until a second person decided. Whether there are any. */
async function keepSealedTx(tx: Tx, preJoinerId: string, userId: string): Promise<boolean> {
  const row = await tx.hrJoinerDetails.findUnique({ where: { preJoinerId }, select: { preJoinerId: true, dataEnc: true } });
  if (!row) return false;
  const sealed = sealedOf(openHrJoinerData(row));
  const given = hrGivenFields(sealed);
  if (given.length === 0) {
    await tx.hrJoinerDetails.delete({ where: { preJoinerId }, select: { preJoinerId: true } });
    return false;
  }
  await tx.hrJoinerDetails.update({ where: { preJoinerId }, data: { userId, dataEnc: sealHrJoinerData(preJoinerId, sealed), given, state: "DUE", tryAt: new Date() }, select: { preJoinerId: true } });
  return true;
}

/** Called once, by the conversion. true: a request for the sealed details is to be raised after the commit. */
export async function moveHrJoiningToUserTx(tx: Tx, preJoinerId: string, userId: string): Promise<boolean> {
  await endHrJoinerLinksTx(tx, preJoinerId);
  await tx.hrJoinerPortal.updateMany({ where: { preJoinerId }, data: { mailsDue: [], mailDueAt: null } });
  const due = await keepSealedTx(tx, preJoinerId, userId);
  await moveReadsTx(tx, preJoinerId, userId);
  await tx.hrJoiningPlan.updateMany({ where: { preJoinerId }, data: { userId } });
  await tx.hrBackgroundCheck.updateMany({ where: { preJoinerId }, data: { userId } });
  await moveHrAssetReservationsTx(tx, preJoinerId, userId);
  await tx.hrLetter.updateMany({ where: { preJoinerId, userId: null }, data: { userId } });
  return due;
}

/** Called once, by the withdrawal. Documents, questions, plan and check follow the existing retention. */
export async function closeHrJoiningTx(tx: Tx, preJoinerId: string, actorId: string): Promise<void> {
  await endHrJoinerLinksTx(tx, preJoinerId);
  await tx.hrJoinerPortal.updateMany({ where: { preJoinerId }, data: { mailsDue: [], mailDueAt: null, again: Prisma.DbNull } });
  await tx.hrJoinerDetails.deleteMany({ where: { preJoinerId } });
  await releaseHrAssetReservationsTx(tx, preJoinerId, actorId);
  await tx.hrLetter.deleteMany({ where: { preJoinerId, userId: null, status: "DRAFT" } });
}

/** After HR changed the joiner: a new address ends the links sent to the old one, a new employment type asks for its own list (D5, D8). */
export async function followHrPreJoinerEditTx(tx: Tx, preJoinerId: string, fields: readonly string[]): Promise<void> {
  if (fields.includes("personalEmail")) await endHrJoinerLinksTx(tx, preJoinerId);
  if (!fields.includes("employmentType") || (await tx.hrJoinerPortal.count({ where: { preJoinerId } })) === 0) return;
  const joiner = await tx.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: { id: true, employmentType: true } });
  await ensureHrJoinerPortalTx(tx, joiner, await getHrJoiningSettings(tx));
}

/* ---------- The request for a second person (D12) ---------- */

const pendingOf = (userId: string) => prisma.hrChangeRequest.findFirst({ where: { kind: "JOINING_DETAILS", subjectUserId: userId, status: "PENDING", expiresAt: { gt: new Date() } }, select: { id: true } });

async function raise(userId: string, payload: HrJoinerSealedData): Promise<string> {
  try {
    const { id } = await createHrChangeRequest({ id: userId, role: "EMPLOYEE", permissions: [] }, { kind: "JOINING_DETAILS", subjectUserId: userId, payload, reason: REASON });
    return id;
  } catch (error) {
    // An earlier try made it and did not get to say so.
    const before = errorCodeOf(error) === "HR_REQUEST_PENDING" ? await pendingOf(userId) : null;
    if (before) return before.id;
    throw error;
  }
}

/** Later again; after the last try the row stays sealed for the retention, and HR is told once. */
async function detailsFailed(preJoinerId: string): Promise<void> {
  const row = await prisma.hrJoinerDetails.findUnique({ where: { preJoinerId }, select: { attempts: true } });
  if (!row) return;
  const where = { preJoinerId, state: "DUE" };
  if (row.attempts < HR_JOINING_DETAILS_ATTEMPTS) {
    await prisma.hrJoinerDetails.updateMany({ where, data: { tryAt: new Date(Date.now() + row.attempts * HOUR_MS) } });
    return;
  }
  const { count } = await prisma.hrJoinerDetails.updateMany({ where, data: { state: "FAILED", tryAt: null } });
  const joiner = count === 0 ? null : await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { id: true, name: true } });
  if (joiner) await tellHrDetailsGivenUp(joiner);
}

/** Raises the one request for a new employee's sealed details. Whether it did. Never throws: what fails is tried again by the worker. */
export async function raiseHrJoiningDetails(preJoinerId: string): Promise<boolean> {
  try {
    const now = new Date();
    const { count } = await prisma.hrJoinerDetails.updateMany({ where: { preJoinerId, state: "DUE", tryAt: { lte: now } }, data: { tryAt: new Date(now.getTime() + HOUR_MS), attempts: { increment: 1 } } });
    if (count === 0) return false;
    const row = await prisma.hrJoinerDetails.findUnique({ where: { preJoinerId }, select: { preJoinerId: true, userId: true, dataEnc: true } });
    if (!row || row.userId === null) return false;
    const requestId = await raise(row.userId, sealedOf(openHrJoinerData(row)));
    await prisma.hrJoinerDetails.updateMany({ where: { preJoinerId, state: "DUE" }, data: { state: "WAITING", requestId, tryAt: null, attempts: 0 } });
    return true;
  } catch (error) {
    console.error(`[hr-joining] the details of joiner ${preJoinerId} still wait for a request: ${errorCodeOf(error)}`);
    await detailsFailed(preJoinerId).catch((failure: unknown) => console.error(`[hr-joining] the next try for joiner ${preJoinerId} was not set: ${errorCodeOf(failure)}`));
    return false;
  }
}

/** Hourly: asks for what is due, and closes what was decided. An approval deleted the row itself. The number of both. */
export async function settleHrJoiningDetails(): Promise<number> {
  let done = 0;
  const waiting = await prisma.hrJoinerDetails.findMany({ where: { state: "WAITING" }, select: { preJoinerId: true, userId: true, requestId: true } });
  const requests = await prisma.hrChangeRequest.findMany({ where: { id: { in: waiting.flatMap((w) => w.requestId ?? []) } }, select: { id: true, status: true, expiresAt: true } });
  for (const { preJoinerId, userId, requestId } of waiting) {
    const request = requests.find((r) => r.id === requestId);
    const open = request?.status === "PENDING";
    if (open && request.expiresAt > new Date()) continue;
    const where = { preJoinerId, state: "WAITING", requestId };
    if (request === undefined || open || request.status === "EXPIRED") {
      await prisma.hrJoinerDetails.updateMany({ where, data: { state: "DUE", requestId: null, tryAt: new Date() } });
      continue;
    }
    const { count } = await prisma.hrJoinerDetails.deleteMany({ where });
    done += count;
    if (count > 0 && request.status === "REJECTED" && userId !== null) await tellDetailsNotApproved(userId);
  }
  const due = await prisma.hrJoinerDetails.findMany({ where: { state: "DUE", tryAt: { lte: new Date() } }, select: { preJoinerId: true } });
  for (const { preJoinerId } of due) if (await raiseHrJoiningDetails(preJoinerId)) done += 1;
  return done;
}
