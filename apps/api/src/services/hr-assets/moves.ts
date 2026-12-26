/**
 * Moving an asset from hand to hand (programme phase 5 D25, D26, D28).
 *
 * LOCKS: the joiner or the person in share mode first, so that nobody is deactivated, withdrawn or converted meanwhile, then the asset FOR
 * UPDATE. The version the caller saw decides between two at once; the unique openKey is the second guard: one open issue per asset.
 * Notices and checklist ticks come after the commit.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  HR_ASSET_ACTION_FROM,
  hrAssetConfirmSchema,
  hrAssetIssueSchema,
  hrAssetMoveSchema,
  hrAssetReserveSchema,
  hrAssetReturnSchema,
  hrStrictObject,
  type HrAssetAction,
  type HrAssetEventKind,
  type HrAssetStatus,
  type HrAssetView,
  type HrMyAssets
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { lockHrPreJoiner } from "../hr-pre-joiners/pre-joiner-lock.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { HR_ASSET_ENTITY, holdHrAsset, hrAssetHolderInvalid, hrAssetNotFound, hrAssetState, hrAssetWorker, lockHrAsset, type HrAssetRecord } from "./access.js";
import { askHrAssetBack, askHrAssetBackByEmail, tellHrAssetIssued, tellHrAssetProblem } from "./notices.js";
import { getHrAssetSettings, hrAssetInvalid, hrAssetPackOf } from "./settings.js";
import { getMyHrAssets, hrAssetViewOf } from "./views.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);
const ISSUE_BACK_DAYS = 30;
const DAY_MS = 86_400_000;

export async function addHrAssetEvent(tx: Tx, assetId: string, kind: HrAssetEventKind, byId: string | null, note = "", at = new Date()): Promise<void> {
  await tx.hrAssetEvent.create({ data: { id: randomUUID(), assetId, kind, at, byId, note }, select: { id: true } });
}

function assertFrom(asset: HrAssetRecord, action: HrAssetAction): void {
  if (!HR_ASSET_ACTION_FROM[action].includes(asset.status as HrAssetStatus)) throw hrAssetState();
}

/** An active employee, held in share mode: they cannot be deactivated before this commits. The id as the database spells it. */
async function holdActivePerson(tx: Tx, userId: string): Promise<string> {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} LOCK IN SHARE MODE`;
  const person = await tx.user.findFirst({ where: { id: userId, ...ACTIVE_EMPLOYEE_WHERE }, select: { id: true, lastWorkingDate: true } });
  if (!person || (person.lastWorkingDate !== null && person.lastWorkingDate < hrToday())) throw hrAssetHolderInvalid("Choose an active employee.");
  return person.id;
}
async function holdAcceptedJoiner(tx: Tx, preJoinerId: string): Promise<string> {
  const joiner = await lockHrPreJoiner(tx, preJoinerId, "share").catch((error: unknown) => {
    throw error instanceof AppError && error.statusCode === 404 ? hrAssetHolderInvalid() : error;
  });
  if (joiner.status !== "ACCEPTED" || joiner.erasedAt !== null) throw hrAssetHolderInvalid();
  return joiner.id;
}

interface Move {
  status: HrAssetStatus;
  event: HrAssetEventKind;
  note: string;
  condition?: string | null;
  holder?: { reservedUserId: string | null; reservedPreJoinerId: string | null };
}
async function moveTx(tx: Tx, actor: HrHiringActor, asset: HrAssetRecord, action: HrAssetAction, move: Move, meta: object = {}): Promise<void> {
  await tx.hrAsset.update({
    where: { id: asset.id },
    data: {
      status: move.status,
      statusAt: new Date(),
      ...(move.condition ? { condition: move.condition } : {}),
      ...(move.holder ?? { reservedUserId: null, reservedPreJoinerId: null }),
      version: { increment: 1 },
      updatedById: actor.id
    },
    select: { id: true }
  });
  await addHrAssetEvent(tx, asset.id, move.event, actor.id, move.note);
  await auditTx(tx, actor.id, `hr.asset_${action}`, HR_ASSET_ENTITY, asset.id, { code: asset.code, from: asset.status, to: move.status, ...meta }, ipOf(actor));
}

export async function reserveHrAsset(actor: HrHiringActor, id: string, body: unknown): Promise<HrAssetView> {
  const access = await hrAssetWorker(actor, "reserve");
  const input = hrAssetReserveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const reservedPreJoinerId = input.preJoinerId === null ? null : await holdAcceptedJoiner(tx, input.preJoinerId);
    const reservedUserId = input.userId === null ? null : await holdActivePerson(tx, input.userId);
    const asset = await lockHrAsset(tx, id, input.seen);
    assertFrom(asset, "reserve");
    await moveTx(tx, actor, asset, "reserve", { status: "RESERVED", event: "RESERVED", note: "", holder: { reservedUserId, reservedPreJoinerId } }, { userId: reservedUserId, preJoinerId: reservedPreJoinerId });
  });
  return hrAssetViewOf(access, id);
}

export async function issueHrAsset(actor: HrHiringActor, id: string, body: unknown): Promise<HrAssetView> {
  const access = await hrAssetWorker(actor, "issue");
  const input = hrAssetIssueSchema.parse(body);
  const issuedOn = dateOf(input.issuedOn);
  const today = hrToday();
  if (issuedOn > today || issuedOn.getTime() < today.getTime() - ISSUE_BACK_DAYS * DAY_MS) throw hrAssetInvalid("Choose today or a day in the last 30 days.");
  if (input.dueBackOn !== null && input.dueBackOn < input.issuedOn) throw hrAssetInvalid("The return date is before the day it was issued.");
  const userId = await hrOrgTransaction(
    async (tx) => {
      const holder = await holdActivePerson(tx, input.userId);
      const asset = await lockHrAsset(tx, id, input.seen);
      assertFrom(asset, "issue");
      const issueId = randomUUID();
      await tx.hrAssetIssue.create({
        data: {
          id: issueId,
          assetId: asset.id,
          openKey: asset.id,
          userId: holder,
          issuedOn,
          issuedById: actor.id,
          conditionOut: input.condition,
          note: input.note,
          dueBackOn: input.dueBackOn === null ? null : dateOf(input.dueBackOn),
          confirmText: access.settings.confirmText,
          confirmState: "WAITING",
          confirmNote: ""
        },
        select: { id: true }
      });
      await moveTx(tx, actor, asset, "issue", { status: "ISSUED", event: "ISSUED", note: input.note, condition: input.condition }, { userId: holder, issueId });
      return holder;
    },
    (names) => (names.some((n) => n.includes("openKey")) ? hrAssetState() : null)
  );
  runInBackground(tellHrAssetIssued(userId, [id]), "hr-assets");
  await tickHrPackIssued(userId);
  return hrAssetViewOf(access, id);
}

/** Ends the open issue of a locked asset. Returns whose it was. */
async function endIssue(tx: Tx, actor: HrHiringActor, asset: HrAssetRecord, ended: "RETURNED" | "REPAIR" | "LOST", returnedOn: Date, conditionIn: string): Promise<string | null> {
  const issue = await tx.hrAssetIssue.findUnique({ where: { openKey: asset.id }, select: { id: true, userId: true, issuedOn: true } });
  if (!issue) return null;
  if (returnedOn < issue.issuedOn) throw hrAssetInvalid("The day it came back is before the day it was issued.");
  await tx.hrAssetIssue.update({ where: { id: issue.id }, data: { openKey: null, ended, returnedOn, receivedById: actor.id, conditionIn }, select: { id: true } });
  return issue.userId;
}

export async function returnHrAsset(actor: HrHiringActor, id: string, body: unknown): Promise<HrAssetView> {
  const access = await hrAssetWorker(actor, "return");
  const input = hrAssetReturnSchema.parse(body);
  const returnedOn = dateOf(input.returnedOn);
  if (returnedOn > hrToday()) throw hrAssetInvalid("Choose today or an earlier day.");
  const userId = await hrOrgTransaction(async (tx) => {
    const asset = await lockHrAsset(tx, id, input.seen);
    assertFrom(asset, "return");
    const holder = await endIssue(tx, actor, asset, "RETURNED", returnedOn, input.condition);
    await moveTx(tx, actor, asset, "return", { status: input.toRepair ? "REPAIR" : "IN_STOCK", event: "RETURNED", note: input.note, condition: input.condition }, { userId: holder });
    if (input.toRepair) await addHrAssetEvent(tx, asset.id, "REPAIR", actor.id, "", new Date(Date.now() + 1));
    return holder;
  });
  await tickHrAssetsBack(userId);
  return hrAssetViewOf(access, id);
}

const PLAIN: Record<"release" | "repair" | "restock" | "lose" | "retire", { status: HrAssetStatus; event: HrAssetEventKind; ends?: "REPAIR" | "LOST" }> = {
  release: { status: "IN_STOCK", event: "RELEASED" },
  repair: { status: "REPAIR", event: "REPAIR", ends: "REPAIR" },
  restock: { status: "IN_STOCK", event: "RESTOCKED" },
  lose: { status: "LOST", event: "LOST", ends: "LOST" },
  retire: { status: "RETIRED", event: "RETIRED" }
};
export type HrPlainAssetMove = keyof typeof PLAIN;

export async function moveHrAsset(actor: HrHiringActor, action: HrPlainAssetMove, id: string, body: unknown): Promise<HrAssetView> {
  const access = await hrAssetWorker(actor, action);
  const input = hrAssetMoveSchema.parse(body);
  const { status, event, ends } = PLAIN[action];
  const userId = await hrOrgTransaction(async (tx) => {
    const asset = await lockHrAsset(tx, id, input.seen);
    assertFrom(asset, action);
    const holder = ends ? await endIssue(tx, actor, asset, ends, hrToday(), input.condition ?? asset.condition) : null;
    await moveTx(tx, actor, asset, action, { status, event, note: input.note, condition: input.condition }, holder === null ? {} : { userId: holder });
    return holder;
  });
  await tickHrAssetsBack(userId);
  return hrAssetViewOf(access, id);
}

/* ---------- The checklists (D14) ---------- */

/** The ASSETS step is done when every type of the person's pack is issued to them. Without a pack it is ticked by hand. */
export async function tickHrPackIssued(userId: string): Promise<void> {
  try {
    if (await hasWholeHrPack(userId)) await tickHrChecklistActions({ userId }, ["ASSETS"]);
  } catch (error) {
    console.error(`[hr-assets] the pack of a person was not checked: ${errorCodeOf(error)}`);
  }
}
export async function hasWholeHrPack(userId: string): Promise<boolean> {
  const [settings, person, held] = await Promise.all([
    getHrAssetSettings(),
    prisma.user.findUnique({ where: { id: userId }, select: { designation: true } }),
    prisma.hrAssetIssue.findMany({ where: { userId, openKey: { not: null } }, select: { assetId: true } })
  ]);
  const pack = await hrAssetPackOf(prisma, settings, person?.designation ?? null);
  if (pack.length === 0) return false;
  const types = new Set((await prisma.hrAsset.findMany({ where: { id: { in: held.map((h) => h.assetId) } }, select: { typeId: true } })).map((a) => a.typeId));
  return pack.every((t) => types.has(t.id));
}

/** The ASSETS_BACK step is done when nothing is left to return. */
async function tickHrAssetsBack(userId: string | null): Promise<void> {
  if (userId === null) return;
  if ((await prisma.hrAssetIssue.count({ where: { userId, openKey: { not: null } } })) === 0) await tickHrChecklistActions({ userId }, ["ASSETS_BACK"]);
}

/* ---------- The employee's answer (D26). Possible while the module is off. ---------- */

export async function confirmHrAsset(actor: HrHiringActor, issueId: string, body: unknown): Promise<HrMyAssets> {
  const own = await prisma.hrAssetIssue.findFirst({ where: { id: issueId, userId: actor.id }, select: { assetId: true, issuedById: true } });
  if (!own) throw hrAssetNotFound();
  const { ok, note } = hrAssetConfirmSchema.parse(body);
  const state = ok ? "CONFIRMED" : "PROBLEM";
  const told = await hrOrgTransaction(async (tx) => {
    const asset = await holdHrAsset(tx, own.assetId);
    const issue = await tx.hrAssetIssue.findUniqueOrThrow({ where: { id: issueId }, select: { openKey: true, confirmState: true, confirmNote: true } });
    if (issue.openKey === null) throw hrAssetState("This equipment is not with you any more. Reload the page.");
    if (issue.confirmState === state && issue.confirmNote === note) return false;
    if (issue.confirmState === "CONFIRMED") throw hrAssetState("You confirmed this already. Tell HR if something is not right.");
    await tx.hrAssetIssue.update({ where: { id: issueId }, data: { confirmState: state, confirmedAt: new Date(), confirmNote: note }, select: { id: true } });
    await addHrAssetEvent(tx, asset.id, state, actor.id, note);
    await auditTx(tx, actor.id, ok ? "hr.asset_confirmed" : "hr.asset_problem_reported", HR_ASSET_ENTITY, asset.id, { code: asset.code, issueId }, ipOf(actor));
    return !ok;
  });
  if (told) runInBackground(tellHrAssetProblem(own.assetId, own.issuedById), "hr-assets");
  return getMyHrAssets(actor);
}

/* ---------- Asking for it back (D28) ---------- */

const noAddress = () => new AppError(409, "This person has left and has no personal email address on file. Add one to their profile, or call them.", { code: "HR_ASSET_NO_ADDRESS" });
const reminded = () => new AppError(409, "They were reminded today already. Try again tomorrow.", { code: "HR_ASSET_REMINDED" });
const notSent = () => new AppError(502, "The reminder could not be sent. Check the workspace's email settings, then try again.", { code: "HR_ASSET_MAIL_FAILED" });

export async function remindHrAsset(actor: HrHiringActor, id: string, body: unknown): Promise<HrAssetView> {
  const access = await hrAssetWorker(actor, null);
  hrStrictObject({}).parse(body);
  const claim = await hrOrgTransaction(async (tx) => {
    const asset = await holdHrAsset(tx, id);
    const issue = await tx.hrAssetIssue.findUnique({ where: { openKey: asset.id }, select: { id: true, userId: true, remindedOn: true } });
    if (!issue) throw hrAssetState("This asset is not issued to anybody.");
    if (issue.remindedOn !== null && issue.remindedOn >= hrToday()) throw reminded();
    const person = await tx.user.findUnique({ where: { id: issue.userId }, select: { id: true, name: true, status: true, deletedAt: true } });
    const active = person !== null && person.status === "ACTIVE" && person.deletedAt === null;
    const profile = active ? null : await tx.employeeProfile.findUnique({ where: { userId: issue.userId }, select: { personalEmail: true } });
    if (!active && !profile?.personalEmail) throw noAddress();
    await tx.hrAssetIssue.update({ where: { id: issue.id }, data: { remindedOn: hrToday() }, select: { id: true } });
    const eventId = randomUUID();
    await tx.hrAssetEvent.create({ data: { id: eventId, assetId: asset.id, kind: "REMINDED", at: new Date(), byId: actor.id, note: "" }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.asset_reminded", HR_ASSET_ENTITY, asset.id, { code: asset.code, issueId: issue.id, to: active ? "ACCOUNT" : "PERSONAL_EMAIL" }, ipOf(actor));
    return { issue, eventId, email: active ? null : { id: issue.userId, name: person?.name ?? "there", email: profile!.personalEmail! } };
  });
  const sent = claim.email === null ? await askHrAssetBack(claim.issue.userId, id) : await askHrAssetBackByEmail(claim.email, id);
  if (!sent) {
    // It did not leave: they may be reminded again today.
    await prisma.hrAssetIssue.updateMany({ where: { id: claim.issue.id, openKey: id }, data: { remindedOn: claim.issue.remindedOn } });
    await prisma.hrAssetEvent.deleteMany({ where: { id: claim.eventId } });
    throw notSent();
  }
  return hrAssetViewOf(access, id);
}

/* ---------- With a joiner ---------- */

/** D11: what was set aside for the joiner is set aside for the employee they became. Called with the joiner locked. */
export async function moveHrAssetReservationsTx(tx: Tx, preJoinerId: string, userId: string): Promise<void> {
  await tx.hrAsset.updateMany({ where: { reservedPreJoinerId: preJoinerId, status: "RESERVED" }, data: { reservedPreJoinerId: null, reservedUserId: userId, version: { increment: 1 } } });
}

/** D13: the joiner withdrew. */
export async function releaseHrAssetReservationsTx(tx: Tx, preJoinerId: string, actorId: string): Promise<void> {
  const reserved = await tx.hrAsset.findMany({ where: { reservedPreJoinerId: preJoinerId, status: "RESERVED" }, orderBy: { id: "asc" }, select: { id: true } });
  for (const { id } of reserved) {
    const asset = await holdHrAsset(tx, id);
    if (asset.reservedPreJoinerId !== preJoinerId) continue;
    await tx.hrAsset.update({ where: { id }, data: { status: "IN_STOCK", statusAt: new Date(), reservedPreJoinerId: null, version: { increment: 1 } }, select: { id: true } });
    await addHrAssetEvent(tx, id, "RELEASED", actorId);
  }
}
