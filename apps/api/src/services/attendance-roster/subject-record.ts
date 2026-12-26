/**
 * What the anonymiser and Download my data do with the roster (programme phase 9). Published days are working-time records, like punches:
 * kept, never changed. The notes on a swap are free text, and they go.
 */
import type { Prisma } from "@prisma/client";
import { ROSTER_SWAP_STATUS_LABELS, type RosterSwapStatus } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { keyOf } from "./days.js";

type Tx = Prisma.TransactionClient;
const theirs = (userId: string) => ({ OR: [{ askerId: userId }, { colleagueId: userId }] });

export async function rosterEraseItems(db: Tx, userId: string): Promise<string[]> {
  const rows = await db.attendanceRosterSwap.findMany({ where: { AND: [theirs(userId), { OR: [{ note: { not: null } }, { decisionNote: { not: null } }] }] }, select: { id: true } });
  return rows.map((r) => r.id);
}
export async function eraseRosterTx(tx: Tx, rowIds: readonly string[]): Promise<void> {
  await tx.attendanceRosterSwap.updateMany({ where: { id: { in: [...rowIds] } }, data: { note: null, decisionNote: null } });
}

export const ROSTER_EXPORT_KEYS = {
  rosterDays: ["date", "roster", "starts", "ends"],
  rosterSwaps: ["askedOn", "date", "otherDate", "askedBy", "with", "status", "note", "decisionNote"]
} as const;
type Row<K extends keyof typeof ROSTER_EXPORT_KEYS> = Record<(typeof ROSTER_EXPORT_KEYS)[K][number], string | null>;
export interface RosterExport {
  rosterDays: Row<"rosterDays">[];
  rosterSwaps: Row<"rosterSwaps">[];
}

const clock = (minute: number | null) => (minute === null ? null : `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`);
const COLLEAGUE = "a colleague";

/** Their published days and their swaps, oldest first. The other person is never named; a note is only in the file of who wrote it. */
export async function rosterForExport(userId: string): Promise<RosterExport> {
  const [days, swaps] = await Promise.all([
    prisma.attendanceRosterDay.findMany({ where: { userId }, orderBy: { date: "asc" } }),
    prisma.attendanceRosterSwap.findMany({ where: theirs(userId), orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
  ]);
  return {
    rosterDays: days.map((d) => ({ date: keyOf(d.date), roster: d.kind === "SHIFT" ? (d.shiftName ?? "Shift") : "Day off", starts: clock(d.startMinute), ends: clock(d.endMinute) })),
    rosterSwaps: swaps.map((s) => {
      const asked = s.askerId === userId;
      return {
        askedOn: keyOf(s.createdAt),
        date: keyOf(s.date),
        otherDate: s.otherDate === null ? null : keyOf(s.otherDate),
        askedBy: asked ? "themselves" : COLLEAGUE,
        with: COLLEAGUE,
        status: ROSTER_SWAP_STATUS_LABELS[s.status as RosterSwapStatus] ?? s.status,
        note: asked ? s.note : null,
        decisionNote: s.decisionNote
      };
    })
  };
}
