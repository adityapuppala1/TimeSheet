/**
 * An HR delivery as a row of the existing ReportSubscription (programme phase 9 D15): `reportKey` "hr:<KEY>", no dashboard, no address.
 * What the table has no column for is in `filters`: the report's own filters, the people, and the hour in the workspace's time zone.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { hrDeliveryProblems, hrReportFiltersSchema, hrReportKeys, type HrDeliveryCadence, type HrDeliveryProblem, type HrReportKey } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";

export const HR_REPORT_PREFIX = "hr:";
/** Every read of the table for HR uses this, and every other reader leaves these rows out (`dashboardId: { not: null }`). */
export const HR_DELIVERY_WHERE = { dashboardId: null, reportKey: { startsWith: HR_REPORT_PREFIX } } as const satisfies Prisma.ReportSubscriptionWhereInput;

const storedSchema = z.object({
  report: z.enum(hrReportKeys),
  filters: hrReportFiltersSchema,
  personIds: z.array(z.string()),
  hour: z.number().int().min(0).max(23)
});
export type StoredDelivery = z.infer<typeof storedSchema>;

export type DeliveryRow = Pick<
  Prisma.ReportSubscriptionGetPayload<object>,
  "id" | "filters" | "cadence" | "dayOfWeek" | "dayOfMonth" | "hourUtc" | "isActive" | "lastSentAt" | "lastSendError" | "createdById" | "updatedAt"
>;
/** null: not a delivery this version can read. It is neither shown nor sent. */
export function storedOf(row: Pick<DeliveryRow, "filters">): StoredDelivery | null {
  const parsed = storedSchema.safeParse(row.filters);
  return parsed.success ? parsed.data : null;
}
export const problemOf = (row: Pick<DeliveryRow, "lastSendError">): HrDeliveryProblem | null => hrDeliveryProblems.find((p) => p === row.lastSendError) ?? null;

/** A moment on the workspace's own clock. */
export interface LocalMoment {
  hour: number;
  /** 0 = Sunday. */
  weekday: number;
  day: number;
}
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function localMomentOf(at: Date, timeZone: string = serverTimezone): LocalMoment {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23", weekday: "short", day: "numeric" }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { hour: Number(part("hour")), weekday: WEEKDAYS.indexOf(part("weekday")), day: Number(part("day")) };
}

const HOUR_MS = 3_600_000;
/** More hours than this between two looks is no clock change. */
const MAX_SKIPPED = 2;
/** The local hours this look stands for: its own, and those the clock change jumped over since the look an hour before. */
export function momentsOf(at: Date, timeZone: string = serverTimezone): LocalMoment[] {
  const [now, before] = [localMomentOf(at, timeZone), localMomentOf(new Date(at.getTime() - HOUR_MS), timeZone)];
  const skipped = (now.hour - before.hour + 23) % 24;
  if (skipped > MAX_SKIPPED) return [now];
  // Before midnight it was still the day before.
  const jumped = Array.from({ length: skipped }, (_, i) => before.hour + 1 + i).map((hour) => ({ ...(hour < 24 ? before : now), hour: hour % 24 }));
  return [...jumped, now];
}

/** The worker looks at five past every UTC hour (workers/report-subscription.worker.ts). */
const TICK_MINUTE = 5;
const tickOf = (hourUtc: number, now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc, TICK_MINUTE));
export const localHourOf = (hourUtc: number, now: Date, timeZone?: string): number => localMomentOf(tickOf(hourUtc, now), timeZone).hour;
/** The UTC hour whose tick falls into this local hour today. In a zone half an hour off, the mail goes out within that hour. */
export function hourUtcOf(hour: number, now: Date, timeZone?: string): number {
  const found = Array.from({ length: 24 }, (_, h) => h).find((h) => localHourOf(h, now, timeZone) === hour);
  // The hour a clock change skips: the next one stands in for it.
  return found ?? hourUtcOf((hour + 1) % 24, now, timeZone);
}

export interface Slot {
  cadence: HrDeliveryCadence;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  hour: number;
}
export function isSlot(slot: Slot, at: LocalMoment): boolean {
  if (at.hour !== slot.hour) return false;
  if (slot.cadence === "WEEKLY") return at.weekday === slot.dayOfWeek;
  return slot.cadence === "DAILY" || at.day === slot.dayOfMonth;
}

const HOURS_BETWEEN: Record<HrDeliveryCadence, number> = { DAILY: 20, WEEKLY: 6 * 24, MONTHLY: 27 * 24 };
export const sentLately = (cadence: HrDeliveryCadence, lastSentAt: Date | null, now: Date): boolean => lastSentAt !== null && now.getTime() - lastSentAt.getTime() < HOURS_BETWEEN[cadence] * 3_600_000;

export const keyOfReport = (report: HrReportKey) => `${HR_REPORT_PREFIX}${report}`;
