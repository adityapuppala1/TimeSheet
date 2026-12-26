/**
 * Pure rules and wording for interviews and scorecards (HRMS programme phase 4). Contract:
 * packages/shared/src/hrms-interviews-offers.ts. NOTHING HERE adds up, averages, sorts or compares ratings.
 */
import {
  hrInterviewCreateSchema,
  hrScorecardDraftSchema,
  hrScorecardSubmitSchema,
  type HrCardStep,
  type HrHiringAccess,
  type HrInterviewCreateInput,
  type HrInterviewMode,
  type HrInterviewView,
  type HrMyScorecard,
  type HrRating,
  type HrRecommendation,
  type HrScorecardDraftInput,
  type HrScorecardSubmitInput
} from "@timesheet/shared";
import { fieldErrors } from "./hr-organisation";

/* ---------- Menu ---------- */

/** "My interviews" for anyone put on one; "Offers" for anyone who may see an offer. */
export function interviewMenus(access: HrHiringAccess | undefined): { mine: boolean; offers: boolean; feedbackDue: number } {
  return { mine: Boolean(access?.interviews), offers: Boolean(access?.offers), feedbackDue: access?.feedbackDue ?? 0 };
}

/* ---------- Times ---------- */

export const browserTimeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Every zone the browser knows, the reader's own first. */
export function timeZoneChoices(current: string): string[] {
  const list = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return [...new Set([current, browserTimeZone(), ...list])].filter(Boolean);
}

const parts = (at: Date, zone: string) =>
  Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((p) => [p.type, p.value]));

/** An instant as the value of a date and time box, on the clock of `zone`. */
export function zonedInput(iso: string, zone: string): string {
  const p = parts(new Date(iso), zone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

const format = (iso: string, zone: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...options }).format(new Date(iso));
const DAY: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "long" };
const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", hour12: true };

/** "Wed 23 December, 3:00 pm (Asia/Kolkata)", with the reader's own clock when it differs. */
export function whenText(iso: string, zone: string, own = browserTimeZone()): string {
  const there = `${format(iso, zone, DAY)}, ${format(iso, zone, TIME)}`;
  if (zonedInput(iso, zone) === zonedInput(iso, own)) return there;
  return `${there} (${zone}). ${format(iso, own, DAY)}, ${format(iso, own, TIME)} your time`;
}

export const dayText = (iso: string, zone = browserTimeZone()) => format(iso, zone, { day: "numeric", month: "long" });

/** "26 Dec 2026", the day an instant fell on for the reader: longDay is for plain dates and names the UTC day. */
export const instantDay = (iso: string) => format(iso, browserTimeZone(), { day: "numeric", month: "short", year: "numeric" });
/** "26 Dec", the same day without the year, for a step bar. */
export const instantShortDay = (iso: string) => format(iso, browserTimeZone(), { day: "numeric", month: "short" });

/** "Tue" within a week, else "18 Dec". */
function shortWhen(iso: string, zone: string, now: Date): string {
  const days = (new Date(iso).getTime() - now.getTime()) / 86_400_000;
  return days >= -1 && days < 7 ? format(iso, zone, { weekday: "short" }) : format(iso, zone, { day: "numeric", month: "short" });
}

/* ---------- Board badges ---------- */

export interface CardBadge {
  text: string;
  warning: boolean;
}

/** "today", "tomorrow" or "soon", from a YYYY-MM-DD. */
export function expiryWord(day: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (day === local(now)) return "today";
  if (day === local(new Date(now.getTime() + 86_400_000))) return "tomorrow";
  return "soon";
}

const localDay = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

/** "today", "on Thursday" within the last week, else "on 18 December". */
export function openedWhen(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const days = Math.round((Date.parse(localDay(now)) - Date.parse(localDay(at))) / 86_400_000);
  if (days <= 0) return "today";
  if (days < 7) return `on ${new Intl.DateTimeFormat("en-GB", { weekday: "long" }).format(at)}`;
  return `on ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" }).format(at)}`;
}

/** Three days or fewer left, today included: the server's own rule for "expires soon". */
function offerSentBadge(lastDay: string | null, now: Date): CardBadge {
  const left = lastDay ? (Date.parse(lastDay) - Date.parse(localDay(now))) / 86_400_000 : Number.POSITIVE_INFINITY;
  return left <= 2 ? { text: `Expires ${expiryWord(lastDay!, now)}`, warning: true } : { text: "Offer sent", warning: false };
}

/** "Round 2 Tue". The round's number comes from the job's plan where the page has it; elsewhere its name is shown. */
function interviewBadge(step: HrCardStep, rounds: ReadonlyArray<{ name: string }>, now: Date): CardBadge {
  const at = rounds.findIndex((r) => r.name === step.round);
  const name = at < 0 ? (step.round ?? "Interview") : `Round ${at + 1}`;
  const when = step.at ? ` ${shortWhen(step.at, step.timeZone ?? browserTimeZone(), now)}` : "";
  return { text: `${name}${when}`, warning: false };
}

/** The badge of a card, from the one next thing the server names for it. */
export function cardStepBadge(step: HrCardStep | null | undefined, rounds: ReadonlyArray<{ name: string }> = [], now = new Date()): CardBadge | null {
  if (!step) return null;
  if (step.kind === "INTERVIEW") return interviewBadge(step, rounds, now);
  if (step.kind === "FEEDBACK_DUE") return { text: "Feedback due", warning: true };
  if (step.kind === "OFFER_SENT") return offerSentBadge(step.at, now);
  return { text: "Offer being prepared", warning: false };
}

/** Who still owes feedback and may be reminded, oldest interview first. */
export function reminders(interviews: readonly HrInterviewView[]) {
  return [...interviews]
    .sort((a, b) => a.endsAt.localeCompare(b.endsAt))
    .flatMap((i) =>
      i.can.remind ? i.interviewers.filter((x) => x.feedback === "DUE" || x.feedback === "OVERDUE").map((x) => ({ interviewId: i.id, person: x.person, candidate: i.candidateName, since: i.endsAt, zone: i.timeZone })) : []
    );
}

/* ---------- Arranging ---------- */

export interface MeetingDraft {
  roundId: string;
  interviewers: Array<{ id: string; name: string }>;
  startsAt: string;
  timeZone: string;
  minutes: string;
  mode: HrInterviewMode;
  link: string;
  place: string;
  note: string;
  tellCandidate: boolean;
}

export function meetingFrom(interview: HrInterviewView): MeetingDraft {
  return {
    roundId: interview.round.id,
    interviewers: interview.interviewers.map((x) => ({ id: x.person.id, name: x.person.name })),
    startsAt: zonedInput(interview.startsAt, interview.timeZone),
    timeZone: interview.timeZone,
    minutes: String(Math.round((new Date(interview.endsAt).getTime() - new Date(interview.startsAt).getTime()) / 60_000)),
    mode: interview.mode,
    link: interview.link,
    place: interview.place,
    note: interview.note,
    tellCandidate: true
  };
}

export function parseMeeting(d: MeetingDraft, allowClash: boolean): { input: HrInterviewCreateInput | null; errors: Record<string, string> } {
  const parsed = hrInterviewCreateSchema.safeParse({
    roundId: d.roundId,
    interviewerIds: d.interviewers.map((p) => p.id),
    startsAt: d.startsAt,
    timeZone: d.timeZone,
    minutes: /^\d+$/.test(d.minutes.trim()) ? Number(d.minutes) : -1,
    mode: d.mode,
    link: d.link,
    place: d.place,
    note: d.note,
    tellCandidate: d.tellCandidate,
    allowClash
  });
  if (parsed.success) return { input: parsed.data, errors: {} };
  const errors = fieldErrors(parsed.error.issues);
  if (errors.roundId) errors.roundId = "Choose the round.";
  return { input: null, errors };
}

/* ---------- Scorecard ---------- */

export interface ScoreDraft {
  skills: Array<{ skill: string; notCovered: boolean; rating: HrRating | null; evidence: string }>;
  strengths: string;
  concerns: string;
  recommendation: HrRecommendation | null;
  notes: string;
}

/** The interview's skills in its order, with what was saved. */
export function scoreDraft(skills: readonly string[], mine: HrMyScorecard): ScoreDraft {
  return {
    skills: skills.map((skill) => mine.skills.find((s) => s.skill === skill) ?? { skill, notCovered: false, rating: null, evidence: "" }),
    strengths: mine.strengths,
    concerns: mine.concerns,
    recommendation: mine.recommendation,
    notes: mine.notes
  };
}

export function parseScoreDraft(d: ScoreDraft): { input: HrScorecardDraftInput | null; errors: Record<string, string> } {
  const parsed = hrScorecardDraftSchema.safeParse(d);
  return parsed.success ? { input: parsed.data, errors: {} } : { input: null, errors: fieldErrors(parsed.error.issues) };
}

export function parseScoreSubmit(d: ScoreDraft): { input: HrScorecardSubmitInput | null; errors: Record<string, string> } {
  const parsed = hrScorecardSubmitSchema.safeParse({ skills: d.skills, strengths: d.strengths, concerns: d.concerns, recommendation: d.recommendation ?? undefined });
  return parsed.success ? { input: parsed.data, errors: {} } : { input: null, errors: fieldErrors(parsed.error.issues) };
}

/* ---------- Refusals ---------- */

export const refusalCode = (error: unknown) => (error as { response?: { data?: { code?: string } } } | null)?.response?.data?.code;
