/**
 * Pure helpers for People > Onboarding (phase 4b). Join state, days to join and retention are the SERVER's
 * fields (D16): nothing here reads the browser clock. A planned join date is a calendar day, so it is
 * formatted in UTC.
 */
import {
  HR_PRE_JOINER_STATUS_LABELS,
  type HrPreJoinerInput,
  type HrPreJoinerStatus,
  type HrPreJoinerSummary,
  type HrSeatHeadroomView
} from "@timesheet/shared";
import { hrExpiryDay } from "./hr-documents";

export type JoinTone = "neutral" | "warning" | "danger" | "success";

export const HR_PRE_JOINERS_OFF_BANNER = "Onboarding is switched off, so joiners are read-only.";
export const HR_PRE_JOINERS_PAGE_DESCRIPTION = "People who have accepted or been offered a job. They don't take a seat until you convert them.";

const days = (n: number): string => (n === 1 ? "1 day" : `${n} days`);

export function joinLabel(p: Pick<HrPreJoinerSummary, "plannedJoinDate" | "joinState" | "daysToJoin" | "status">): { text: string; tone: JoinTone } {
  if (p.status === "JOINED") return { text: "Joined", tone: "success" };
  if (p.status === "WITHDRAWN") return { text: `Was due to join ${hrExpiryDay(p.plannedJoinDate)}`, tone: "neutral" };
  if (p.joinState === "today") return { text: "Joins today", tone: "warning" };
  if (p.joinState === "past") return { text: `Was due to join ${days(Math.abs(p.daysToJoin))} ago`, tone: "danger" };
  return { text: `Joins ${hrExpiryDay(p.plannedJoinDate)} (in ${days(p.daysToJoin)})`, tone: "neutral" };
}

export const preJoinerStatusLabel = (status: HrPreJoinerStatus): string => HR_PRE_JOINER_STATUS_LABELS[status];

/** D5: null when nobody accepted is waiting. Advisory, never a reservation. */
export function seatBannerText(s: HrSeatHeadroomView): string | null {
  if (s.acceptedWaiting <= 0) return null;
  const waiting = s.acceptedWaiting === 1 ? "1 accepted joiner is waiting" : `${s.acceptedWaiting} accepted joiners are waiting`;
  const free = s.free === 1 ? "1 seat is free" : `${s.free} seats are free`;
  const base = `${waiting}, and ${free}.`;
  return s.acceptedWaiting > s.free ? `${base} Some of them can't be converted until seats are freed.` : base;
}

export const documentsToCheckLabel = (n: number): string | null => {
  if (n <= 0) return null;
  return n === 1 ? "1 document to check" : `${n} documents to check`;
};

export interface JoinerBlocker {
  text: string;
  tone: JoinTone;
}

/** The one thing most worth doing next for a joiner, from fields the list row already carries. Null once closed. Pure. */
export function nextBlocker(p: Pick<HrPreJoinerSummary, "status" | "joinState" | "checklist" | "documentsToCheck">): JoinerBlocker | null {
  if (p.status === "JOINED" || p.status === "WITHDRAWN") return null;
  const c = p.checklist;
  if (!c) return { text: "No checklist yet", tone: "warning" };
  if (c.progress.overdue > 0) return { text: c.progress.overdue === 1 ? "1 task overdue" : `${c.progress.overdue} tasks overdue`, tone: "danger" };
  const docs = documentsToCheckLabel(p.documentsToCheck);
  if (docs) return { text: docs, tone: "warning" };
  if (p.joinState === "past") return { text: "Join date has passed", tone: "danger" };
  const left = c.progress.total - c.progress.done;
  if (left > 0) return { text: left === 1 ? "1 task left" : `${left} tasks left`, tone: "neutral" };
  return { text: "Checklist done", tone: "success" };
}

export interface JoinerKpis {
  joiningThisWeek: number;
  overdueTasks: number;
  noChecklist: number;
  documentsToCheck: number;
}

/** Counts over the rows on screen (an upcoming list). Pure. */
export function joinerKpis(rows: ReadonlyArray<Pick<HrPreJoinerSummary, "joinState" | "daysToJoin" | "checklist" | "documentsToCheck">>): JoinerKpis {
  return {
    joiningThisWeek: rows.filter((r) => r.joinState !== "past" && r.daysToJoin <= 7).length,
    overdueTasks: rows.reduce((n, r) => n + (r.checklist?.progress.overdue ?? 0), 0),
    noChecklist: rows.filter((r) => r.checklist === null).length,
    documentsToCheck: rows.reduce((n, r) => n + r.documentsToCheck, 0)
  };
}

const FALLBACK_MESSAGES: Record<string, string> = {
  HR_PRE_JOINER_NOT_FOUND: "Joiner not found.",
  HR_PRE_JOINER_FORBIDDEN: "You can't change joiners.",
  HR_PRE_JOINER_CHANGED: "This joiner changed. Reload and try again.",
  HR_PRE_JOINER_CLOSED: "This joiner has already joined or withdrawn.",
  HR_PRE_JOINER_DUPLICATE: "Someone with this personal email is already in Onboarding.",
  HR_PRE_JOINER_NOT_ACCEPTED: "Mark the offer as accepted first.",
  HR_PRE_JOINER_EMAIL_TAKEN: "This work email already belongs to an account.",
  HR_PRE_JOINER_CODE_TAKEN: "This employee ID is already used by someone else.",
  HR_PRE_JOINER_PLANNED_DATE_RANGE: "Choose a join date from 30 days ago to a year ahead.",
  HR_PRE_JOINER_JOIN_DATE_RANGE: "Choose a join date within 30 days of today.",
  HR_PRE_JOINER_MANAGER_INVALID: "Choose an active person as the manager.",
  HR_PRE_JOINER_SITE_INVALID: "Choose a site from the list.",
  HR_PRE_JOINER_HAS_CHECKLIST: "This joiner already has a joining checklist.",
  // Conversion can answer the checklist engine's codes too (its start, D8): the same texts as the checklist pages'.
  HR_CHECKLIST_RUN_EXISTS: "This person already has an open joining checklist.",
  HR_CHECKLIST_TEMPLATE_ARCHIVED: "This template is archived. Restore it or choose another.",
  HR_CHECKLIST_TEMPLATE_NOT_FOUND: "This checklist template is no longer available.",
  HR_PRE_JOINER_CODE_INVALID: "Enter a valid employee ID.",
  HR_PRE_JOINER_NO_SEAT: "There's no free seat. Free one, or ask your platform administrator for more.",
  HR_DOCUMENT_NOT_JOINED: "This person hasn't joined. Delete the document instead; the retention rule removes it later.",
  HR_REQUEST_BUSY: "Someone else is changing this right now. Try again in a few seconds.",
  HRMS_MODULE_OFF: "Onboarding is switched off, so you can't do that right now."
};

/**
 * The server's own message for every HR_PRE_JOINER_* code (fixed text that never echoes input, D8), else a
 * fixed fallback. A code sent without a message falls back to this file's wording.
 */
export function preJoinerServerMessage(error: unknown, fallback = "Something went wrong. Try again."): string {
  const r = (error as { response?: { status?: number; data?: { code?: unknown; message?: unknown } } } | null)?.response;
  const code = r?.data?.code;
  const tooMany = r?.status === 429 || code === "HR_PRE_JOINER_RATE_LIMITED";
  if (tooMany) return "Too many changes in a minute. Wait a moment, then try again.";
  if (typeof code === "string" && (code.startsWith("HR_PRE_JOINER_") || code in FALLBACK_MESSAGES)) {
    const message = r?.data?.message;
    if (typeof message === "string" && message.trim() !== "" && code.startsWith("HR_PRE_JOINER_") && code !== "HR_PRE_JOINER_CHANGED") return message;
    return FALLBACK_MESSAGES[code] ?? fallback;
  }
  // The numbering refusals are fixed texts too, and say what to change.
  const numbering = typeof code === "string" && code.startsWith("HR_CODE_");
  if ((r?.status === 422 || numbering) && typeof r?.data?.message === "string" && r.data.message.trim() !== "") return r.data.message;
  return fallback;
}

/** The text drafts of the dialog, before the shared schema cleans them. */
export interface PreJoinerDraft {
  name: string;
  personalEmail: string;
  phone: string;
  plannedJoinDate: string;
  designation: string;
  department: string;
  managerId: string;
  siteId: string;
  employmentType: string;
}

export const emptyPreJoinerDraft = (): PreJoinerDraft => ({
  name: "", personalEmail: "", phone: "", plannedJoinDate: "", designation: "", department: "", managerId: "", siteId: "", employmentType: ""
});

/** The body the create schema parses: blank optional fields are sent as null. */
export function preJoinerBody(d: PreJoinerDraft): Record<keyof HrPreJoinerInput, unknown> {
  const opt = (v: string) => (v.trim() === "" ? null : v);
  return {
    name: d.name,
    personalEmail: opt(d.personalEmail),
    phone: opt(d.phone),
    plannedJoinDate: d.plannedJoinDate,
    designation: opt(d.designation),
    department: opt(d.department),
    managerId: opt(d.managerId),
    siteId: opt(d.siteId),
    employmentType: opt(d.employmentType)
  };
}

/** A checklist run's subject (plan 4b D10): a pre-joiner's id is NOT a user id, so it links to the Onboarding page. */
export const preJoinerPath = (preJoinerId: string): string => `/app/people/onboarding/${encodeURIComponent(preJoinerId)}`;
export const subjectPath = (s: { id: string; preJoiner: boolean }): string => (s.preJoiner ? preJoinerPath(s.id) : `/app/people/${encodeURIComponent(s.id)}`);
/** The run's anchor: a pre-joiner has only a plan. */
export const anchorLabel = (s: { preJoiner: boolean }): string => (s.preJoiner ? "Planned join date" : "Join date");
/** "Open their documents": a person's Documents tab, or the pre-joiner page's documents card. */
export const subjectDocumentsPath = (s: { id: string; preJoiner: boolean }): string =>
  s.preJoiner ? `${preJoinerPath(s.id)}#documents` : `/app/people/${encodeURIComponent(s.id)}?tab=documents`;

export const HR_PRE_JOINER_CONTACT_HELP = "Personal details. Don't copy them into notes or tasks.";
export const HR_PRE_JOINER_WITHDRAW_NOTE = "Their joining checklist stops. Their record and documents are kept for 180 days, then removed.";

export function seatLine(s: HrSeatHeadroomView | null): string | null {
  if (!s) return null;
  if (s.free <= 0) return "No seat is free. Free one before converting.";
  return `Converting uses 1 seat. ${s.free} of ${s.limit} seats are free.`;
}
