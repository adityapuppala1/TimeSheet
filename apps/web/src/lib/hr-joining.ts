/** Pure helpers of the phase 5 joining screens: the joiner's words about steps, days and file sizes. */
import type { HrPortalStep, HrPublicJoiningPolicy } from "@timesheet/shared";
import { dayZone } from "./hr-requisitions";

/** A calendar day is the same everywhere; an instant (a time something happened) falls on the reader's own day. */
const format = (value: string, options: Intl.DateTimeFormatOptions) => new Date(value.length === 10 ? `${value}T12:00:00Z` : value).toLocaleDateString("en-GB", { timeZone: dayZone(value), ...options });

/** "Monday 11 January" from a YYYY-MM-DD day, the same on every clock, or from an instant. */
export const dayWithWeekday = (day: string) => format(day, { weekday: "long", day: "numeric", month: "long" }).replace(",", "");
export const weekdayName = (day: string) => format(day, { weekday: "long" });
export const dayAndMonth = (day: string) => format(day, { day: "numeric", month: "long" });

const WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

/** "Three things are left to do." */
export function leftToDo(left: number): string {
  if (left <= 0) return "Everything we asked for is in.";
  const count = WORDS[left] ?? String(left);
  return left === 1 ? `${count} thing is left to do.` : `${count} things are left to do.`;
}

const optional = (step: HrPortalStep, text: string) => (step.required ? text : `Optional. ${text}`);

function todoLine(step: HrPortalStep, policies: readonly HrPublicJoiningPolicy[]): string {
  if (step.kind === "BANK") return optional(step, "For your salary");
  if (step.kind === "POLICIES") return optional(step, `${policies.filter((p) => p.acceptedAt === null).length} left to read`);
  return step.required ? "Needed" : "Optional";
}

export function stepLine(step: HrPortalStep, policies: readonly HrPublicJoiningPolicy[]): string {
  if (step.state === "AGAIN") return step.reason ?? "Needs to be done again";
  if (step.state === "CHECKING") return "Uploaded, HR is checking it";
  if (step.state === "TODO") return todoLine(step, policies);
  return step.at && step.kind === "OFFER" ? `Done on ${dayAndMonth(step.at)}` : "Done";
}

/** The button of a step's row. null: there is nothing to do or to change. */
export function stepButton(step: HrPortalStep): string | null {
  if (step.kind === "OFFER") return null;
  const open = step.state === "TODO" || step.state === "AGAIN";
  if (step.kind === "DOCUMENT") {
    if (open) return "Upload";
    return step.state === "CHECKING" ? "Replace" : null;
  }
  if (step.kind === "POLICIES") return open ? "Read" : "View";
  return open ? "Add" : "Change";
}

/** The one step whose button is filled: a redo first, else the first still to do. */
export function mainStepKey(steps: readonly HrPortalStep[]): string | null {
  const next = steps.find((s) => s.state === "AGAIN") ?? steps.find((s) => s.state === "TODO" && s.kind !== "OFFER");
  return next?.key ?? null;
}
