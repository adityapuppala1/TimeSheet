/** What the anonymiser and Download my data do with the clearance and the handover of an exit (programme phase 8 D27, D28). */
import type { Prisma } from "@prisma/client";
import { HR_CLEARANCE_AREA_LABELS, HR_CLEARANCE_STATE_LABELS, HR_HANDOVER_KIND_LABELS, hrClearanceAreas, type HrClearanceState, type HrHandoverKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { openHrText } from "../hr-support/seal.js";
import { dayOrNull, momentDay } from "./access.js";

/** The notes go; who cleared what, and when, stays with the exit. */
export async function eraseExitWorkTx(tx: Prisma.TransactionClient, exitIds: readonly string[]): Promise<void> {
  const where = { exitId: { in: [...exitIds] } };
  await tx.hrExitClearance.updateMany({ where, data: { noteEnc: null } });
  await tx.hrExitHandover.updateMany({ where, data: { note: null } });
}

export const HANDOVER_EXPORT_KEYS = ["lastWorkingDate", "kind", "note"] as const;
/** What the leaver wrote in the plan of their own handover. Not what it is about, nor who takes it: that is the company's work and other people. */
export async function handoverNotesForExport(userId: string): Promise<Array<Record<string, string | null>>> {
  const exits = await prisma.hrExit.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, lastWorkingDate: true } });
  const rows = await prisma.hrExitHandover.findMany({ where: { exitId: { in: exits.map((e) => e.id) }, plannedById: userId, note: { not: null } }, orderBy: { createdAt: "asc" }, select: { exitId: true, kind: true, note: true } });
  return rows.map((r) => ({ lastWorkingDate: dayOrNull(exits.find((e) => e.id === r.exitId)?.lastWorkingDate ?? null), kind: HR_HANDOVER_KIND_LABELS[r.kind as HrHandoverKind], note: r.note }));
}

const SELF_KEYS = ["lastWorkingDate", "area", "state"] as const;
export const CLEARANCE_EXPORT_KEYS = { self: SELF_KEYS, hr: [...SELF_KEYS, "clearedOn", "note"] } as const;

/** Self: area and state only, as on their own page. HR: the day and the note too. */
export async function clearanceForExport(edition: "self" | "hr", userId: string): Promise<Array<Record<string, string | null>>> {
  const exits = await prisma.hrExit.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, lastWorkingDate: true } });
  const hr = edition === "hr";
  const rows = await prisma.hrExitClearance.findMany({ where: { exitId: { in: exits.map((e) => e.id) } }, select: { id: true, exitId: true, area: true, state: true, clearedAt: true, noteEnc: hr } });
  const readable = hr && hrKeyRingConfigured();
  return exits.flatMap((exit) =>
    hrClearanceAreas.flatMap((area) =>
      rows
        .filter((r) => r.exitId === exit.id && r.area === area)
        .map((r) => ({
          lastWorkingDate: dayOrNull(exit.lastWorkingDate),
          area: HR_CLEARANCE_AREA_LABELS[area],
          state: HR_CLEARANCE_STATE_LABELS[r.state as HrClearanceState],
          clearedOn: r.clearedAt ? momentDay(r.clearedAt) : null,
          note: readable ? openHrText("HrExitClearance", r.id, "note", r.noteEnc) : null
        }))
    )
  );
}
