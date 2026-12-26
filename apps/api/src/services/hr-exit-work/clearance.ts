/**
 * Clearance (programme phase 8 D7): one sign-off per exit and area. The rows and the rules are copied from the settings when the exit is
 * accepted; what is open is read live (open-items.ts). It never stops the settlement (D8).
 *
 * LOCKS: the User rows, HrExit, then the HrExitClearance row (D4). Mail and the checklist tick follow the commit.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { hrClearanceClearSchema, hrClearanceReopenSchema, hrExitSeenSchema, type HrClearanceArea, type HrClearanceAreaView, type HrClearanceState } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS } from "../hr-change/hr-change.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { hrExitNotFound } from "../hr-offboarding/exit-access.js";
import { hrOrgPersonOf, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { areasAsked, assertManages, assertSettlementSeen, dayOf, exitWorkTransaction, loadExitSight, momentDay, type ExitSight } from "./access.js";
import { loadDoneItems } from "./done-items.js";
import { clearanceNote, clearanceOff, clearanceReminded, exitChanged, exitForbidden, exitState, settlementState } from "./errors.js";
import { clearanceNotice, tellHrWork } from "./notices.js";
import { loadOpenItems } from "./open-items.js";
import { clearanceRulesOf, getHrExitSettings, hrExitSettingsSavedAt, type HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrExitClearance";
const WORKER: AuditProvenance = { actorType: "SYSTEM", actorLabel: "hr-exit-work" };

/* ---------- Starting ---------- */

/** The rules on the exit and one row per area. Under the lock on HrExit. false: it has them already, or nobody switched clearance on. */
async function startTx(tx: Tx, exitId: string, by: { actorId: string; ip?: string } | null): Promise<boolean> {
  const settings = await getHrExitSettings(tx);
  if (!settings.clearanceOn) return false;
  const rules = clearanceRulesOf(settings);
  await tx.hrExit.update({ where: { id: exitId }, data: { clearanceRules: rules as unknown as Prisma.InputJsonValue }, select: { id: true } });
  await tx.hrExitClearance.createMany({ data: rules.areas.map(({ area }) => ({ id: randomUUID(), exitId, area })), skipDuplicates: true });
  const { userId } = await tx.hrExit.findUniqueOrThrow({ where: { id: exitId }, select: { userId: true } });
  const meta = { exitId, subjectUserId: userId, areas: rules.areas.map((a) => a.area) };
  await auditTx(tx, by?.actorId, "hr.exit_clearance_started", "HrExit", exitId, meta, by === null ? WORKER : ipOf({ id: by.actorId, ip: by.ip }));
  return true;
}

/** Beside every ensureExitChecklist after an acceptance. Safe to run twice and at the same time as the worker. Never throws. */
export async function ensureExitClearance(exitId: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${exitId} FOR UPDATE`;
      const exit = await tx.hrExit.findUnique({ where: { id: exitId }, select: { status: true, clearanceRules: true } });
      if (exit?.status === "ACCEPTED" && exit.clearanceRules === null) await startTx(tx, exitId, null);
    }, HR_TX_OPTIONS);
  } catch (error) {
    console.error(`[hr-exit-work] clearance of exit ${exitId} not started: ${errorCodeOf(error)}`);
  }
}

/** The worker's repair: accepted since the settings were last saved, without rules. Exits accepted earlier are started by hand. */
export async function repairExitClearance(): Promise<number> {
  const since = await hrExitSettingsSavedAt();
  if (since === null || !(await getHrExitSettings()).clearanceOn) return 0;
  const missed = await prisma.hrExit.findMany({ where: { status: "ACCEPTED", acceptedAt: { gte: since }, clearanceRules: { equals: Prisma.DbNull } }, select: { id: true }, take: 200 });
  for (const { id } of missed) await ensureExitClearance(id);
  return missed.length;
}

/** "Start clearance" for an exit accepted before it was switched on. */
export async function startExitClearance(actor: HrExitActor, exitId: string, body: unknown): Promise<void> {
  const { seen } = hrExitSeenSchema.parse(body);
  const early = await loadExitSight(actor, exitId);
  assertManages(early);
  await assertHrmsModuleEnabled("offboarding");
  await exitWorkTransaction(actor, early, async (tx, sight) => {
    assertManages(sight);
    assertSettlementSeen(sight, seen);
    if (sight.rules !== null) throw exitState("Clearance has started already.");
    if (!(await startTx(tx, exitId, { actorId: actor.id, ip: actor.ip }))) throw clearanceOff();
  });
}

/* ---------- Reading ---------- */

type ClearanceRow = Prisma.HrExitClearanceGetPayload<{ select: typeof ROW_SELECT }>;
const ROW_SELECT = { id: true, area: true, state: true, version: true, noteEnc: true, clearedById: true, clearedAt: true, remindedOn: true } as const satisfies Prisma.HrExitClearanceSelect;
const rowsOf = (db: Tx, exitId: string): Promise<ClearanceRow[]> => db.hrExitClearance.findMany({ where: { exitId }, select: ROW_SELECT });

/** An area without an active owner is HR's. */
const signs = (sight: ExitSight, area: HrClearanceArea) => sight.mine.includes(area) || sight.manages;
const mayReopen = (sight: ExitSight, viewer: HrExitActor, row: ClearanceRow) =>
  row.state !== "OPEN" && sight.exit.fnfStatus !== "SIGNED_OFF" && sight.exit.erasedAt === null && (sight.manages || (row.clearedById !== null && sameUserId(row.clearedById, viewer.id)));

export interface ClearanceSummary {
  areas: HrClearanceAreaView[];
  cleared: { done: number; total: number };
}
/** The areas this reader answers for; HR reads all. The count covers the others too. */
export async function clearanceViewOf(db: Tx, viewer: HrExitActor, sight: ExitSight): Promise<ClearanceSummary> {
  if (sight.rules === null) return { areas: [], cleared: { done: 0, total: 0 } };
  const rows = await rowsOf(db, sight.exit.id);
  const shown = sight.rules.areas.map((a) => a.area).filter((area) => sight.hr || sight.mine.includes(area));
  const items = await loadOpenItems(db, viewer, sight, shown);
  const done = await loadDoneItems(db, viewer, sight, shown);
  const people = await loadHrOrgPeople(db, [...[...sight.owners.values()].flat(), ...rows.map((r) => r.clearedById)]);
  const on = await isHrmsModuleOn("offboarding");
  const today = dayOf(hrToday());
  const areas = shown.flatMap((area): HrClearanceAreaView[] => {
    const row = rows.find((r) => r.area === area);
    if (!row) return [];
    const open = row.state === "OPEN" && sight.exit.erasedAt === null;
    return [
      {
        area,
        seen: row.version,
        state: row.state as HrClearanceState,
        owners: (sight.owners.get(area) ?? []).map((id) => hrOrgPersonOf(people, id)!),
        items: items.get(area) ?? [],
        done: done.get(area) ?? [],
        clearedBy: hrOrgPersonOf(people, row.clearedById),
        clearedAt: row.clearedAt ? momentDay(row.clearedAt) : null,
        note: openHrText(ENTITY, row.id, "note", row.noteEnc) ?? "",
        can: {
          clear: open && signs(sight, area),
          reopen: mayReopen(sight, viewer, row),
          remind: on && open && sight.manages && (sight.owners.get(area) ?? []).length > 0 && (row.remindedOn === null || dayOf(row.remindedOn) < today)
        }
      }
    ];
  });
  return { areas, cleared: { done: rows.filter((r) => r.state !== "OPEN").length, total: rows.length } };
}

/* ---------- Signing ---------- */

/** The row FOR UPDATE, as the caller saw it. An area this reader has nothing to do with is the 404 of an unknown exit. */
async function lockArea(tx: Tx, sight: ExitSight, area: HrClearanceArea, seen: number): Promise<ClearanceRow> {
  await tx.$queryRaw`SELECT id FROM \`HrExitClearance\` WHERE exitId = ${sight.exit.id} AND area = ${area} FOR UPDATE`;
  const row = await tx.hrExitClearance.findUnique({ where: { exitId_area: { exitId: sight.exit.id, area } }, select: ROW_SELECT });
  if (!row || (!sight.hr && !sight.mine.includes(area))) throw hrExitNotFound();
  if (row.version !== seen) throw exitChanged();
  return row;
}
const metaOf = (sight: ExitSight, area: HrClearanceArea) => ({ exitId: sight.exit.id, subjectUserId: sight.exit.userId, area });

export async function clearExitArea(actor: HrExitActor, exitId: string, area: HrClearanceArea, body: unknown): Promise<void> {
  const { seen, note } = hrClearanceClearSchema.parse(body);
  const early = await loadExitSight(actor, exitId);
  const { leaverId, all } = await exitWorkTransaction(actor, early, async (tx, sight) => {
    const row = await lockArea(tx, sight, area, seen);
    if (!signs(sight, area)) throw exitForbidden();
    if (row.state !== "OPEN") throw exitState("This area is cleared already.");
    const open = ((await loadOpenItems(tx, actor, sight, [area])).get(area) ?? []).length;
    if (open > 0 && note === "") throw clearanceNote("Something is still open. Say why you sign it off anyway.");
    if (!sight.mine.includes(area) && (sight.owners.get(area) ?? []).length > 0 && note === "") throw clearanceNote("This area has its own people. Say why you sign it off for them.");
    const state = open > 0 ? "WITH_NOTE" : "CLEARED";
    await tx.hrExitClearance.update({
      where: { id: row.id },
      data: { state, version: { increment: 1 }, clearedById: actor.id, clearedAt: new Date(), noteEnc: note === "" ? null : sealHrText(ENTITY, row.id, "note", note) },
      select: { id: true }
    });
    await auditTx(tx, actor.id, "hr.exit_area_cleared", ENTITY, row.id, { ...metaOf(sight, area), state, open, forOwners: !sight.mine.includes(area) }, ipOf(actor));
    return { leaverId: sight.exit.userId, all: (await tx.hrExitClearance.count({ where: { exitId, state: "OPEN" } })) === 0 };
  });
  if (all) runInBackground(tickHrChecklistActions({ userId: leaverId }, ["CLEARANCE"]), "hr-exit-work");
}

export async function reopenExitArea(actor: HrExitActor, exitId: string, area: HrClearanceArea, body: unknown): Promise<void> {
  const { seen, note } = hrClearanceReopenSchema.parse(body);
  const early = await loadExitSight(actor, exitId);
  const owners = await exitWorkTransaction(actor, early, async (tx, sight) => {
    const row = await lockArea(tx, sight, area, seen);
    if (row.state === "OPEN") throw exitState("This area is open already.");
    if (sight.exit.fnfStatus === "SIGNED_OFF") throw settlementState("The final settlement is signed off, so clearance stays as it is.");
    if (!mayReopen(sight, actor, row)) throw exitForbidden();
    await tx.hrExitClearance.update({
      where: { id: row.id },
      data: { state: "OPEN", version: { increment: 1 }, clearedById: null, clearedAt: null, remindedOn: null, noteEnc: sealHrText(ENTITY, row.id, "note", note) },
      select: { id: true }
    });
    await auditTx(tx, actor.id, "hr.exit_area_reopened", ENTITY, row.id, metaOf(sight, area), ipOf(actor));
    // Before the areas are asked, their people do not know of this exit.
    return areasAsked(sight.exit, sight.rules) ? (sight.owners.get(area) ?? []) : [];
  });
  tellHrWork(owners.filter((id) => !sameUserId(id, actor.id)), clearanceNotice(exitId, "REOPENED"));
}

/** Once a day for each area, the worker's own reminder included. */
export async function remindExitArea(actor: HrExitActor, exitId: string, area: HrClearanceArea, body: unknown): Promise<void> {
  const { seen } = hrExitSeenSchema.parse(body);
  const early = await loadExitSight(actor, exitId);
  assertManages(early);
  await assertHrmsModuleEnabled("offboarding");
  const owners = await exitWorkTransaction(actor, early, async (tx, sight) => {
    assertManages(sight);
    const row = await lockArea(tx, sight, area, seen);
    if (row.state !== "OPEN") throw exitState("This area is cleared already.");
    const people = sight.owners.get(area) ?? [];
    if (people.length === 0) throw exitState("Nobody is named for this area. HR signs it.");
    const today = hrToday();
    const { count } = await tx.hrExitClearance.updateMany({ where: { id: row.id, state: "OPEN", OR: [{ remindedOn: null }, { remindedOn: { lt: today } }] }, data: { remindedOn: today } });
    if (count === 0) throw clearanceReminded();
    await tx.hrExit.updateMany({ where: { id: exitId, clearanceAskedOn: null }, data: { clearanceAskedOn: today } });
    await auditTx(tx, actor.id, "hr.exit_area_reminded", ENTITY, row.id, metaOf(sight, area), ipOf(actor));
    return people;
  });
  tellHrWork(owners, clearanceNotice(exitId, "REMINDED"));
}
