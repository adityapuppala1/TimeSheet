/** When somebody may choose: a yearly window, as a new joiner, or after a life event. */
import type { HrBenefitWindow } from "@prisma/client";
import { HR_BENEFIT_EVENT_LABELS, hrBenefitWindowState, type HrBenefitEventView, type HrBenefitOccasion, type HrBenefitSettings } from "@timesheet/shared";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { addDays, addMonths, dateOf, dayOf, openDetails, type Tx } from "./core.js";
import { runningCover, servedFrom, type BenefitPerson, type PlanRow } from "./rules.js";

export interface OpenOccasion {
  occasion: HrBenefitOccasion;
  title: string;
  closesOn: string;
  /** The first day of cover. null: this plan can't start for them. */
  startsOn: (plan: PlanRow) => string | null;
  /** From this day on, a choice that was approved before never starts. */
  cancelFrom: string;
  /** The first day without cover for somebody who declines: a cover that runs goes on to the end of a month. */
  declineFrom: string;
}

export const windowDays = (w: HrBenefitWindow) => ({ name: w.name, opensOn: dayOf(w.opensOn), closesOn: dayOf(w.closesOn), coverFrom: dayOf(w.coverFrom) });
export const isWindowOpen = (w: HrBenefitWindow, today: string): boolean => hrBenefitWindowState({ ...windowDays(w), cancelled: w.cancelledAt !== null }, today) === "OPEN";

/** The event somebody may still choose for. */
export async function openEventOf(db: Tx, userId: string, today: string, settings: HrBenefitSettings): Promise<HrBenefitEventView | null> {
  const row = await db.hrBenefitEvent.findUnique({ where: { openKey: userId }, select: { id: true, detailsEnc: true } });
  if (!row) return null;
  const details = openDetails("HrBenefitEvent", row.id, row.detailsEnc);
  const closesOn = addDays(details.happenedOn, settings.lifeEventDays);
  return closesOn < today ? null : { ...details, id: row.id, closesOn };
}

const later = (a: string, b: string) => (a > b ? a : b);
/** `day`, when it is the first of a month, or else the first of the next one. */
export const monthStart = (day: string): string => (day.endsWith("-01") ? day : addMonths(`${day.slice(0, 7)}-01`, 1));
const from = (day: string) => ({ cancelFrom: day, declineFrom: monthStart(day) });
/** The last day HR has set for a cover, by slot. A new cover of that kind starts after it. */
async function endsSetByHr(db: Tx, userId: string, today: string): Promise<ReadonlyMap<string, string>> {
  const rows = await db.hrBenefitEnrolment.findMany({ where: { userId, endReason: "ENDED", ...runningCover(today) }, orderBy: { endsOn: "asc" }, select: { slot: true, endsOn: true } });
  return new Map(rows.map((r) => [r.slot, dayOf(r.endsOn!)]));
}

export async function openOccasions(db: Tx, person: BenefitPerson, today: string): Promise<{ occasions: OpenOccasion[]; event: HrBenefitEventView | null }> {
  const settings = await getHrModuleSettings("benefits", db);
  const [ends, windows, event] = await Promise.all([endsSetByHr(db, person.id, today), db.hrBenefitWindow.findMany({ where: { cancelledAt: null, closesOn: { gte: dateOf(today) } }, orderBy: { opensOn: "asc" } }), openEventOf(db, person.id, today, settings)]);
  const afterEnd = (plan: PlanRow, day: string): string => {
    const end = ends.get(plan.slot);
    return end === undefined ? day : later(day, addDays(end, 1));
  };
  // What starts at once is declined from tomorrow at the earliest: today counts.
  const atOnce = from(addDays(today, 1));
  const occasions = windows
    .filter((w) => isWindowOpen(w, today))
    .map((w): OpenOccasion => ({ occasion: { kind: "YEARLY", windowId: w.id }, title: w.name, closesOn: dayOf(w.closesOn), startsOn: (plan) => afterEnd(plan, dayOf(w.coverFrom)), ...from(dayOf(w.coverFrom)) }));
  if (person.joinDate !== null) {
    const closesOn = addDays(person.joinDate, settings.newJoinerDays - 1);
    // Somebody who has not reached the months of service starts on the day they do.
    const startsOn = (plan: PlanRow) => {
      const served = servedFrom(plan.rules, person);
      return served === null ? null : afterEnd(plan, later(today, served));
    };
    if (person.joinDate <= today && today <= closesOn) occasions.push({ occasion: { kind: "NEW_JOINER" }, title: "New joiner", closesOn, startsOn, ...atOnce });
  }
  if (event) occasions.push({ occasion: { kind: "LIFE_EVENT", eventId: event.id }, title: HR_BENEFIT_EVENT_LABELS[event.kind], closesOn: event.closesOn, startsOn: (plan) => afterEnd(plan, today), ...atOnce });
  return { occasions, event };
}

/** The window or the event; null for a new joiner. */
export function occasionId(o: HrBenefitOccasion): string | null {
  if (o.kind === "YEARLY") return o.windowId;
  return o.kind === "LIFE_EVENT" ? o.eventId : null;
}
export const findOccasion = (open: readonly OpenOccasion[], wanted: HrBenefitOccasion): OpenOccasion | undefined => open.find((o) => o.occasion.kind === wanted.kind && occasionId(o.occasion) === occasionId(wanted));
