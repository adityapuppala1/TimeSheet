/**
 * When a final settlement is due (programme phase 8 D9). The rule is copied to the exit on acceptance, so a last working day that moves
 * gives a new date by the old rule. Used by the exit writers (hr-offboarding/exit-writes.ts) inside their transaction, so this file imports
 * neither them nor anything that writes an exit.
 */
import type { Prisma } from "@prisma/client";
import type { HrSettlementDayKind } from "@timesheet/shared";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { hrDaysAfter, hrNextWorkingDays } from "../hr-working-days.js";
import { getHrExitSettings } from "./settings.js";

type Tx = Prisma.TransactionClient;

export async function hrSettlementDueOn(db: Tx, lastDay: Date, days: number, kind: HrSettlementDayKind): Promise<Date> {
  if (kind === "CALENDAR") return hrDaysAfter(lastDay, days);
  // Far enough for one working day a week with holidays. A workspace without working days counts calendar days.
  const dates = await hrNextWorkingDays(db, lastDay, days, days * 7 + 45);
  return dates.length < days ? hrDaysAfter(lastDay, days) : dateKeyToUtc(dates[days - 1]);
}

/** The settlement columns of an exit that is accepted now. */
export async function newSettlementColumns(db: Tx, lastDay: Date): Promise<{ fnfDays: number; fnfDayKind: HrSettlementDayKind; fnfDueOn: Date }> {
  const { settlementDays, settlementDayKind } = await getHrExitSettings(db);
  return { fnfDays: settlementDays, fnfDayKind: settlementDayKind, fnfDueOn: await hrSettlementDueOn(db, lastDay, settlementDays, settlementDayKind) };
}

/** The same exit with another last day: its own rule. Nothing for an exit that never had one. The alerts start again. */
export async function movedSettlementColumns(db: Tx, exit: { fnfDays: number | null; fnfDayKind: string | null }, lastDay: Date): Promise<{ fnfDueOn?: Date; fnfRemindedOn?: null }> {
  if (!exit.fnfDays) return {};
  return { fnfDueOn: await hrSettlementDueOn(db, lastDay, exit.fnfDays, exit.fnfDayKind === "CALENDAR" ? "CALENDAR" : "WORKING"), fnfRemindedOn: null };
}
