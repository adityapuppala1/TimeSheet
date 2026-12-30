/** Pure rules of private reports (programme phase 7 D14, D17, D19). */
import { HR_COMMITTEE_MIN_MEMBERS, HR_POSH_DATE_FROM, hrPoshDateKeys, hrPrivateCaseKinds, type HrPoshDateKey, type HrPrivateCaseKind } from "@timesheet/shared";
import type { PrivateBody } from "./records.js";

/** A member of the committee with an account. */
export interface CommitteePerson {
  memberId: string;
  personId: string;
  kinds: readonly HrPrivateCaseKind[];
  /** An active person with an active account. */
  active: boolean;
  /** Somebody else reset their sign-in (D18). */
  locked: boolean;
}

/** Kinds that can be reported: enough active members. A locked one counts, so the page never tells whose sign-in was reset. */
export const openKinds = (members: readonly CommitteePerson[]): HrPrivateCaseKind[] =>
  hrPrivateCaseKinds.filter((kind) => members.filter((m) => m.active && m.kinds.includes(kind)).length >= HR_COMMITTEE_MIN_MEMBERS);

/** Who gets a new report: active members who handle the kind, without the people it is about and whoever raises it. */
export const readersFor = (members: readonly CommitteePerson[], kind: HrPrivateCaseKind, keptOut: readonly string[]): CommitteePerson[] => {
  const out = new Set(keptOut);
  return members.filter((m) => m.active && m.kinds.includes(kind) && !out.has(m.personId));
};

/** Everyone ever named in a report. A body from before this was kept has the present names only. */
export const everNamed = (body: Pick<PrivateBody, "aboutIds" | "namedEver">): string[] => [...new Set([...(body.namedEver ?? []), ...body.aboutIds])];

/** The names the sender gave. In a body from before this was kept, nobody can tell, so all present names count. */
export const senderNamed = (body: Pick<PrivateBody, "aboutIds" | "namedBySender">): string[] => body.namedBySender ?? body.aboutIds;

/** Who may never read a report as a member: everyone ever named in it, whoever raised it, and whoever is kept out without a word about it. */
export const shutOutOf = (report: { raisedById: string; body: Pick<PrivateBody, "aboutIds" | "namedEver" | "keptOut"> }): string[] => [...everNamed(report.body), report.raisedById, ...(report.body.keptOut ?? [])];

/** The last day something is kept that is kept `years` years from `day`. */
export const keptUntil = (day: string, years: number): Date => {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCFullYear(at.getUTCFullYear() + years);
  return at;
};

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

export interface PoshDate {
  key: HrPoshDateKey;
  /** null: it counts from the end of the inquiry, which is not known yet. */
  on: string | null;
  done: boolean;
  overdue: boolean;
}

/** The dates of a report. One without a number of days is not shown. */
export function poshDates(dates: PrivateBody["dates"], receivedOn: string, today: string): PoshDate[] {
  if (dates === null) return [];
  return hrPoshDateKeys.flatMap((key) => {
    const days = dates.days[key];
    if (days === null) return [];
    const from = HR_POSH_DATE_FROM[key] === "RECEIVED" ? receivedOn : dates.inquiryEndedOn;
    const on = from === null ? null : addDays(from, days);
    const done = dates.done.includes(key);
    return [{ key, on, done, overdue: !done && on !== null && on < today }];
  });
}

/** The nearest date that is not done. */
export function nextPoshDate(dates: readonly PoshDate[]): { key: HrPoshDateKey; on: string; overdue: boolean } | null {
  const waiting = dates.flatMap((d) => (d.done || d.on === null ? [] : [{ key: d.key, on: d.on, overdue: d.overdue }]));
  return waiting.sort((a, b) => a.on.localeCompare(b.on))[0] ?? null;
}

/** Reminders due today that were not sent: once `remindBeforeDays` before, once on the day (or as soon after as the worker runs). */
export function dueReminders(dates: PrivateBody["dates"], receivedOn: string, today: string): string[] {
  if (dates === null) return [];
  return poshDates(dates, receivedOn, today).flatMap(({ key, on, done }) => {
    if (done || on === null) return [];
    if (on <= today) return [`${key}:${on}:DAY`];
    return addDays(on, -dates.remindBeforeDays) <= today ? [`${key}:${on}:BEFORE`] : [];
  }).filter((mark) => !dates.reminded.includes(mark));
}
