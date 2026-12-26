/**
 * HRMS programme phase 4, Interviews and offers: interview plans, scheduling, scorecards, offers and their letters.
 * Served under /api/hr/hiring/* (signed in) and /api/shared/offers/* (the candidate's private link).
 * Plan: docs/superpowers/plans/2026-12-25-hrms-interviews-offers.md. "Dn" below names its decisions.
 *
 * Type-only imports from the sibling modules: hrms-positions.ts uses `hrPayRangeSchema` from here.
 */
import { z } from "zod";
import type { EmploymentTypeKey } from "./hrms.js";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrApprovalRequestView, HrNamed } from "./hrms-positions.js";

const id = z.string().min(1).max(191);
const itemId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
const nameKey = (text: string) => text.trim().toLocaleLowerCase("en");
/** The row version the caller saw. Every write to an interview or an offer sends it: another one is 409, nothing is written. */
const seen = z.number().int().min(1);

/* ---------- Interview plan ---------- */

export const hrInterviewModes = ["VIDEO", "PHONE", "ONSITE"] as const;
export type HrInterviewMode = (typeof hrInterviewModes)[number];
export const HR_INTERVIEW_MODE_LABELS: Record<HrInterviewMode, string> = { VIDEO: "Video call", PHONE: "Phone call", ONSITE: "In person" };

export const HR_INTERVIEW_MINUTES = { min: 15, max: 480, default: 45 } as const;
export const HR_ROUND_SKILLS_MAX = 10;
export const HR_INTERVIEW_ROUNDS_MAX = 8;
const minutes = z.number().int().min(HR_INTERVIEW_MINUTES.min, "Enter 15 to 480 minutes.").max(HR_INTERVIEW_MINUTES.max, "Enter 15 to 480 minutes.");
const skillNames = z
  .array(z.string().trim().min(1).max(60, "Keep each skill to 60 characters or fewer."))
  .max(HR_ROUND_SKILLS_MAX, "Use 10 skills or fewer in one round.")
  .refine((all) => uniqueBy(all, nameKey), "Each skill can be listed once.");

const round = {
  /** Made by the browser for a new round, never changed afterwards. */
  id: itemId,
  name: required("Name the round.", 60),
  mode: z.enum(hrInterviewModes, "Choose how the interview takes place."),
  minutes,
  /** For the interviewers only. */
  guidance: optional(1000)
};
/** A round in the settings. `useJobSkills`: the job's own must-have skills are added when the plan is copied to a job. */
export const hrPlanRoundSchema = z
  .strictObject({ ...round, skills: skillNames, useJobSkills: z.boolean() })
  .refine((r) => r.useJobSkills || r.skills.length > 0, { path: ["skills"], message: "Add a skill to rate, or use the job's must-have skills." });
export type HrPlanRound = z.infer<typeof hrPlanRoundSchema>;
/** A round of one job: every skill the scorecard asks about is named. */
export const hrJobRoundSchema = z.strictObject({ ...round, skills: skillNames.min(1, "Add at least one skill to rate.") });
export type HrJobRound = z.infer<typeof hrJobRoundSchema>;

const distinctRounds = (all: ReadonlyArray<{ id: string; name: string }>) => uniqueBy(all, (r) => r.id) && uniqueBy(all, (r) => nameKey(r.name));
const ROUNDS_MESSAGE = "Each round needs its own name.";
const planRounds = z.array(hrPlanRoundSchema).min(1, "Add at least one round.").max(HR_INTERVIEW_ROUNDS_MAX, "Use 8 rounds or fewer.").refine(distinctRounds, ROUNDS_MESSAGE);

export const hrJobInterviewPlanSchema = z.strictObject({
  /** From HrJobInterviewPlanView. */
  seen: z.number().int().min(0),
  /** May be empty: a job without interviews. */
  rounds: z.array(hrJobRoundSchema).max(HR_INTERVIEW_ROUNDS_MAX, "Use 8 rounds or fewer.").refine(distinctRounds, ROUNDS_MESSAGE)
});
export type HrJobInterviewPlanInput = z.infer<typeof hrJobInterviewPlanSchema>;
export interface HrJobInterviewPlanView extends HrJobInterviewPlanInput {
  /** Rounds with an interview: they can be changed, not removed. A change does not touch interviews already arranged. */
  used: string[];
  can: { edit: boolean };
}

export const HR_DEFAULT_ROUNDS: readonly HrPlanRound[] = [
  { id: "skills", name: "Skills", mode: "VIDEO", minutes: 60, guidance: "", skills: [], useJobSkills: true },
  { id: "team", name: "Team and values", mode: "VIDEO", minutes: 45, guidance: "", skills: ["Communication", "Working with others"], useJobSkills: false }
];

/** The rounds a job starts with. Pure: the settings rounds with the job's skills filled in, at most ten a round. */
export function hrRoundsForJob(rounds: readonly HrPlanRound[], jobSkills: readonly string[]): HrJobRound[] {
  return rounds.map(({ useJobSkills, skills, ...rest }) => {
    const all = useJobSkills ? [...skills, ...jobSkills] : skills;
    return { ...rest, skills: all.filter((s, i) => all.findIndex((other) => nameKey(other) === nameKey(s)) === i).slice(0, HR_ROUND_SKILLS_MAX) };
  });
}

/* ---------- Interviews ---------- */

/** Stored. "Held" is not: an interview that was arranged and whose end has passed counts as held. */
export const hrInterviewStatuses = ["SCHEDULED", "CANCELLED", "NO_SHOW"] as const;
export type HrInterviewStatus = (typeof hrInterviewStatuses)[number];
export const hrInterviewStates = ["UPCOMING", "HELD", "CANCELLED", "NO_SHOW"] as const;
export type HrInterviewState = (typeof hrInterviewStates)[number];
export const HR_INTERVIEW_STATE_LABELS: Record<HrInterviewState, string> = { UPCOMING: "Scheduled", HELD: "Held", CANCELLED: "Cancelled", NO_SHOW: "Did not take place" };
export function hrInterviewStateOf(status: HrInterviewStatus, endsAt: Date, now: Date): HrInterviewState {
  if (status !== "SCHEDULED") return status;
  return endsAt.getTime() <= now.getTime() ? "HELD" : "UPCOMING";
}

export const hrNoShowParties = ["CANDIDATE", "INTERVIEWER"] as const;
export type HrNoShowParty = (typeof hrNoShowParties)[number];
export const HR_NO_SHOW_LABELS: Record<HrNoShowParty, string> = { CANDIDATE: "The candidate did not come", INTERVIEWER: "An interviewer could not come" };

export const HR_INTERVIEWERS_MAX = 6;
/** An interview may be recorded up to this many days after it took place, and arranged up to this many days ahead. */
export const HR_INTERVIEW_PAST_DAYS = 30;
export const HR_INTERVIEW_FUTURE_DAYS = 180;

function isTimeZone(zone: string): boolean {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

const meeting = {
  interviewerIds: z.array(id).min(1, "Choose at least one interviewer.").max(HR_INTERVIEWERS_MAX, "Choose 6 interviewers or fewer.").refine((all) => uniqueBy(all, (i) => i), "Each interviewer can be chosen once."),
  /** The clock time in `timeZone`. The server turns it into an instant and refuses an hour that a clock change skips. */
  startsAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, "Choose a date and time.")
    .refine((t) => isRealDay(t.slice(0, 10)), "Choose a date and time."),
  /** An IANA name, for example Asia/Kolkata. The browser offers its own first. */
  timeZone: z.string().max(80).refine(isTimeZone, "Choose a time zone."),
  minutes,
  mode: z.enum(hrInterviewModes, "Choose how the interview takes place."),
  link: z.literal("").or(z.string().trim().max(500).regex(/^https:\/\/[^\s<>"]+$/, "Enter a link that starts with https://.")),
  place: optional(300),
  /** Goes to the candidate and the interviewers. */
  note: optional(1000),
  /** Emails the candidate the invitation, the change or the cancellation. Interviewers always get theirs. No email for a past time. */
  tellCandidate: z.boolean(),
  /** Set after 409 HR_INTERVIEW_CLASH, when the person arranges it anyway. */
  allowClash: z.boolean()
};
type MeetingPlace = { mode: HrInterviewMode; link: string; place: string };
const hasLink = (m: MeetingPlace) => m.mode !== "VIDEO" || m.link !== "";
const hasPlace = (m: MeetingPlace) => m.mode !== "ONSITE" || m.place !== "";
const LINK = { path: ["link"], message: "Add the link for the video call." };
const PLACE = { path: ["place"], message: "Say where the interview takes place." };

export const hrInterviewCreateSchema = z.strictObject({ roundId: itemId, ...meeting }).refine(hasLink, LINK).refine(hasPlace, PLACE);
export type HrInterviewCreateInput = z.infer<typeof hrInterviewCreateSchema>;
/** Any change, the time included. After NO_SHOW it arranges the interview again. */
export const hrInterviewUpdateSchema = z.strictObject({ seen, ...meeting }).refine(hasLink, LINK).refine(hasPlace, PLACE);
export type HrInterviewUpdateInput = z.infer<typeof hrInterviewUpdateSchema>;
export const hrInterviewCancelSchema = z.strictObject({ seen, tellCandidate: z.boolean(), /** For the hiring team only. */ note: optional(500) });
export type HrInterviewCancelInput = z.infer<typeof hrInterviewCancelSchema>;
export const hrInterviewNoShowSchema = z.strictObject({ seen, who: z.enum(hrNoShowParties, "Say who did not come.") });
export type HrInterviewNoShowInput = z.infer<typeof hrInterviewNoShowSchema>;
export const hrInterviewRemindSchema = z.strictObject({ interviewerId: id });

/** WAITING: the interview has not ended. REOPENED: HR reopened it, and it is waiting to be sent again. */
export const hrFeedbackStates = ["WAITING", "DUE", "OVERDUE", "SUBMITTED", "REOPENED"] as const;
export type HrFeedbackState = (typeof hrFeedbackStates)[number];
export const HR_FEEDBACK_STATE_LABELS: Record<HrFeedbackState, string> = {
  WAITING: "After the interview",
  DUE: "Feedback due",
  OVERDUE: "Feedback overdue",
  SUBMITTED: "Feedback given",
  REOPENED: "Being corrected"
};

export interface HrInterviewView {
  id: string;
  /** Sent back with a write. */
  seen: number;
  applicationId: string;
  /** Without contact details for anyone who may not see them. */
  candidateName: string;
  job: { id: string; code: string; title: string };
  round: HrNamed;
  skills: string[];
  state: HrInterviewState;
  /** ISO instants; show them in `timeZone`, and in the reader's own zone when that differs. */
  startsAt: string;
  endsAt: string;
  timeZone: string;
  mode: HrInterviewMode;
  link: string;
  place: string;
  note: string;
  interviewers: Array<{ person: HrOrgPerson; feedback: HrFeedbackState; submittedAt: string | null }>;
  feedbackDueAt: string;
  noShow: HrNoShowParty | null;
  /** Whether the last invitation email to the candidate left. null: none was asked for. */
  candidateTold: boolean | null;
  can: { edit: boolean; cancel: boolean; noShow: boolean; remind: boolean; giveFeedback: boolean };
}

/** The interviews page (recruiters, hiring managers, HR). FEEDBACK: held, with feedback missing. */
export const hrInterviewListStates = ["UPCOMING", "FEEDBACK", "PAST", "ALL"] as const;
export type HrInterviewListState = (typeof hrInterviewListStates)[number];
export const HR_INTERVIEW_PAGE_SIZE = 50;
export interface HrInterviewList {
  items: HrInterviewView[];
  total: number;
  page: number;
}

/** "My interviews": for anyone who was put on one. By time alone. */
export interface HrMyInterviews {
  /** Held (or reopened), and my feedback is missing. Oldest first. */
  toGive: HrInterviewView[];
  /** Soonest first. */
  upcoming: HrInterviewView[];
  /** The last 90 days, newest first, at most 50. */
  past: HrInterviewView[];
}

/* ---------- Scorecards ---------- */

export const hrRatings = [1, 2, 3, 4, 5] as const;
export type HrRating = (typeof hrRatings)[number];
export const HR_RATING_LABELS: Record<HrRating, string> = { 1: "Far below what the job needs", 2: "Below what the job needs", 3: "Meets what the job needs", 4: "Above what the job needs", 5: "Far above what the job needs" };
export const hrRecommendations = ["STRONG_NO", "NO", "YES", "STRONG_YES"] as const;
export type HrRecommendation = (typeof hrRecommendations)[number];
export const HR_RECOMMENDATION_LABELS: Record<HrRecommendation, string> = { STRONG_NO: "Strong no", NO: "No", YES: "Yes", STRONG_YES: "Strong yes" };

const skillName = z.string().trim().min(1).max(60);
const rating = z.literal([1, 2, 3, 4, 5]);
const evidence = optional(2000);
export const HR_INTERVIEW_NOTES_MAX = 4000;
const notes = optional(HR_INTERVIEW_NOTES_MAX);

/** Saving a draft: anything may still be missing. Only its writer ever sees it. */
export const hrScorecardDraftSchema = z.strictObject({
  skills: z.array(z.strictObject({ skill: skillName, notCovered: z.boolean(), rating: rating.nullable(), evidence })).max(HR_ROUND_SKILLS_MAX),
  strengths: optional(2000),
  concerns: optional(2000),
  recommendation: z.enum(hrRecommendations).nullable(),
  /** The interviewer's own rough notes: shown to nobody else, and deleted when the feedback is submitted. */
  notes
});
export type HrScorecardDraftInput = z.infer<typeof hrScorecardDraftSchema>;

/**
 * Submitting. Every skill of the interview, in its order, is either rated with evidence or marked "not covered": a rating nobody can
 * explain is worse than none. The server checks that the skills are the interview's own.
 */
export const hrScorecardSubmitSchema = z.strictObject({
  skills: z
    .array(
      z
        .strictObject({ skill: skillName, notCovered: z.boolean(), rating: rating.nullable(), evidence })
        .refine((s) => s.notCovered || s.rating !== null, { path: ["rating"], message: "Rate this skill, or mark it as not covered." })
        .refine((s) => s.notCovered || s.evidence.length >= 10, { path: ["evidence"], message: "Say what you saw or heard. One example is enough." })
        .refine((s) => !s.notCovered || (s.rating === null && s.evidence === ""), { path: ["notCovered"], message: "Remove the rating and the evidence, or say that the skill was covered." })
    )
    .min(1)
    .max(HR_ROUND_SKILLS_MAX)
    .refine((all) => all.some((s) => !s.notCovered), "Rate at least one skill."),
  strengths: optional(2000),
  concerns: optional(2000),
  recommendation: z.enum(hrRecommendations, "Choose your recommendation.")
});
export type HrScorecardSubmitInput = z.infer<typeof hrScorecardSubmitSchema>;

export const hrScorecardReopenSchema = z.strictObject({ interviewerId: id, reason: required("Say why it is reopened.", 500) });
export type HrScorecardReopenInput = z.infer<typeof hrScorecardReopenSchema>;

export interface HrScorecardContent {
  skills: Array<{ skill: string; rating: HrRating | null; evidence: string }>;
  strengths: string;
  concerns: string;
  recommendation: HrRecommendation;
  submittedAt: string;
}
/** Submitted feedback. There is no total, average, order or comparison anywhere, by design (D9). */
export interface HrScorecardView extends HrScorecardContent {
  interviewId: string;
  round: string;
  interviewer: HrOrgPerson | null;
  /** Reopened and not sent again yet: what is shown is the last version that was submitted. */
  beingCorrected: boolean;
  /** Versions it replaced, newest first, with why each was reopened. */
  earlier: Array<HrScorecardContent & { reopenedBy: HrOrgPerson | null; reopenedReason: string }>;
}
export interface HrMyScorecard extends HrScorecardDraftInput {
  submittedAt: string | null;
  /** Set while it is reopened. */
  reopenedReason: string | null;
}

/** Everything an interviewer needs on one page. They need no HR role. */
export interface HrInterviewPack {
  interview: HrInterviewView;
  guidance: string;
  candidate: { name: string; headline: string | null; experienceYears: number | null };
  /** null once their feedback is in, or when there is none. The page says that the file may hold contact details. */
  resume: { fileName: string; sizeBytes: number; mime: string } | null;
  mine: HrMyScorecard;
  /** null while theirs is missing: hidden, not empty. Afterwards: this interview's other submitted feedback. */
  others: HrScorecardView[] | null;
  can: { save: boolean; submit: boolean; suggestQuestions: boolean; tidyNotes: boolean };
}

/** The interview part of a candidate's page. */
export interface HrApplicationInterviews {
  /** The job's rounds in order, each with its latest interview. */
  rounds: Array<{ round: HrNamed; minutes: number; mode: HrInterviewMode; interview: HrInterviewView | null }>;
  /** Submitted feedback, by time. null: hidden until the caller has given their own. */
  feedback: HrScorecardView[] | null;
  can: { schedule: boolean; reopenFeedback: boolean };
}

/* ---------- Pay ---------- */

/** Pay is typed by a person, stored encrypted, and never calculated beyond adding up the lines. A year's gross amounts. */
export const hrPayCurrencies = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD", "CAD"] as const;
export type HrPayCurrency = (typeof hrPayCurrencies)[number];
const currency = z.enum(hrPayCurrencies, "Choose a currency.");
const AMOUNT_MESSAGE = "Enter a whole amount for the year, without decimals.";
const amount = z.number(AMOUNT_MESSAGE).int(AMOUNT_MESSAGE).min(0, AMOUNT_MESSAGE).max(10_000_000_000, "This amount is too large.");

/** One text everywhere, the PDF included, whose fonts have no rupee sign: "INR 24,00,000". */
export function formatHrPay(value: number, code: HrPayCurrency): string {
  return `${code} ${new Intl.NumberFormat(code === "INR" ? "en-IN" : "en-US", { maximumFractionDigits: 0 }).format(value)}`;
}

/** The budget of a requisition: for one person, a year. */
export const hrPayRangeSchema = z.strictObject({ currency, min: amount, max: amount }).refine((r) => r.max >= r.min, { path: ["max"], message: "The highest is below the lowest." });
export type HrPayRange = z.infer<typeof hrPayRangeSchema>;

export const hrOfferPaySchema = z.strictObject({
  currency,
  lines: z
    .array(
      z.strictObject({
        label: required("Name this part of the pay.", 60),
        amount,
        /** Counts as basic pay or DA for the minimum share in the settings. */
        basic: z.boolean()
      })
    )
    .min(1, "Add at least one line of pay.")
    .max(20, "Use 20 lines or fewer.")
    .refine((all) => uniqueBy(all, (l) => nameKey(l.label)), "Each name can be used once.")
    .refine((all) => all.some((l) => l.amount > 0), "Enter at least one amount.")
});
export type HrOfferPay = z.infer<typeof hrOfferPaySchema>;
export const hrPayTotal = (pay: Pick<HrOfferPay, "lines">) => pay.lines.reduce((sum, l) => sum + l.amount, 0);

/* ---------- Offer letters ---------- */

/** The whole list. A template or a letter with any other placeholder is refused. */
export const hrLetterPlaceholders = [
  "candidateName",
  "companyName",
  "offerCode",
  "letterDate",
  "designation",
  "department",
  "grade",
  "site",
  "managerName",
  "employmentType",
  "joiningDate",
  "contractEndDate",
  "totalPay",
  "payTable",
  "offerExpiryDate",
  "senderName"
] as const;
export type HrLetterPlaceholder = (typeof hrLetterPlaceholders)[number];
export const HR_LETTER_PLACEHOLDER_LABELS: Record<HrLetterPlaceholder, string> = {
  candidateName: "Candidate's name",
  companyName: "Company name",
  offerCode: "Offer number",
  letterDate: "Date of the letter",
  designation: "Designation",
  department: "Department",
  grade: "Grade",
  site: "Site",
  managerName: "Manager's name",
  employmentType: "Employment type",
  joiningDate: "Joining date",
  contractEndDate: "Contract end date",
  totalPay: "Total pay for the year",
  payTable: "Table of pay",
  offerExpiryDate: "Last day to accept",
  senderName: "Name of the person sending it"
};
/** Without these the letter does not say what is offered. Pay: `totalPay` or `payTable`, at least one. */
export const HR_LETTER_REQUIRED: readonly HrLetterPlaceholder[] = ["candidateName", "designation", "joiningDate", "offerExpiryDate"];
const PLACEHOLDER = /\{\{\s*([A-Za-z]+)\s*\}\}/g;
const isPlaceholder = (name: string): name is HrLetterPlaceholder => (hrLetterPlaceholders as readonly string[]).includes(name);

/** One plain sentence, or null when the text can be used as a letter. */
export function hrLetterProblem(body: string): string | null {
  const names = [...body.matchAll(PLACEHOLDER)].map((m) => m[1]);
  const unknown = names.find((n) => !isPlaceholder(n));
  if (unknown !== undefined) return `{{${unknown}}} is not in the list of placeholders.`;
  if (/\{\{|\}\}/.test(body.replace(PLACEHOLDER, ""))) return "A placeholder is not complete. Write it as {{designation}}.";
  const missing = HR_LETTER_REQUIRED.find((n) => !names.includes(n));
  if (missing !== undefined) return `Add {{${missing}}} to the letter.`;
  if (!names.includes("totalPay") && !names.includes("payTable")) return "Add {{totalPay}} or {{payTable}} to the letter.";
  return null;
}
export const HR_LETTER_MAX = 12_000;
const letterBody = required("Write the letter.", HR_LETTER_MAX).superRefine((body, ctx) => {
  const problem = hrLetterProblem(body);
  if (problem !== null) ctx.addIssue({ code: "custom", message: problem });
});

/** A letter ready to show. Plain text, line ends kept, never HTML. `filled`: came from the offer (highlighted in the preview). */
export type HrLetterPart = { kind: "TEXT"; text: string; filled: boolean } | { kind: "PAY_TABLE" };
export type HrLetterValues = Partial<Record<Exclude<HrLetterPlaceholder, "payTable">, string>>;
/** Fills a letter in one pass: braces inside a value stay text. `missing`: placeholders used without a value. */
export function fillHrLetter(body: string, values: HrLetterValues): { parts: HrLetterPart[]; missing: HrLetterPlaceholder[] } {
  const parts: HrLetterPart[] = [];
  const missing = new Set<HrLetterPlaceholder>();
  const text = (value: string, filled: boolean) => {
    if (value !== "") parts.push({ kind: "TEXT", text: value, filled });
  };
  let at = 0;
  for (const match of body.matchAll(PLACEHOLDER)) {
    const name = match[1];
    text(body.slice(at, match.index), false);
    at = match.index + match[0].length;
    if (name === "payTable") {
      parts.push({ kind: "PAY_TABLE" });
      continue;
    }
    const value = isPlaceholder(name) && name !== "payTable" ? values[name] : undefined;
    if (value) text(value, true);
    else {
      if (isPlaceholder(name)) missing.add(name);
      text(match[0], false);
    }
  }
  text(body.slice(at), false);
  return { parts, missing: [...missing] };
}

export const HR_DEFAULT_OFFER_LETTER = [
  "{{letterDate}}",
  "Dear {{candidateName}},",
  "We are pleased to offer you the role of {{designation}} at {{companyName}}, reporting to {{managerName}}.",
  "Your joining date is {{joiningDate}}. Your total pay for the year is {{totalPay}}, made up as follows:",
  "{{payTable}}",
  "Please accept by {{offerExpiryDate}}. We look forward to working with you.",
  "Regards,\n{{senderName}}\n{{companyName}}"
].join("\n\n");

/* ---------- Offers ---------- */

/** A rejected or withdrawn approval returns to DRAFT. ACCEPTED and WITHDRAWN are final; DECLINED and EXPIRED can be revised. */
export const hrOfferStatuses = ["DRAFT", "PENDING", "APPROVED", "SENT", "ACCEPTED", "DECLINED", "EXPIRED", "WITHDRAWN"] as const;
export type HrOfferStatus = (typeof hrOfferStatuses)[number];
export const HR_OFFER_STATUS_LABELS: Record<HrOfferStatus, string> = {
  DRAFT: "Draft",
  PENDING: "Waiting for approval",
  APPROVED: "Approved, not sent",
  SENT: "Sent, waiting for an answer",
  ACCEPTED: "Accepted",
  DECLINED: "Declined",
  EXPIRED: "Expired",
  WITHDRAWN: "Withdrawn"
};
/** An application has at most one offer in these. */
export const HR_LIVE_OFFER_STATUSES: readonly HrOfferStatus[] = ["DRAFT", "PENDING", "APPROVED", "SENT"];
/** Of those, the ones that stop a rejection, a withdrawal, a move into Hired and closing the job. */
export const HR_FIRM_OFFER_STATUSES: readonly HrOfferStatus[] = ["PENDING", "APPROVED", "SENT"];

/** The last day to accept is at most this many days ahead, and never after the joining date. */
export const HR_OFFER_EXPIRY_MAX_DAYS = 90;
/** The joining date is from today to this many days ahead (the existing pre-joiner limit). */
export const HR_OFFER_JOINING_MAX_DAYS = 365;

const employmentType = z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[], "Choose an employment type.");
/** The department, and the position if there is one, are the job's and cannot be changed here. */
const offerTerms = {
  /** As it appears in the letter: letters of the Latin alphabet, because the PDF has no others. */
  letterName: z.string().trim().min(2, "Enter the candidate's name as it should appear in the letter.").max(120, "Keep this to 120 characters or fewer."),
  /** Free text, as on a person's record. The form suggests the designations of the organisation. */
  designation: required("Enter the designation.", 120),
  gradeId: id.nullable(),
  joiningDate: day,
  /** Required by the server when the workspace has at least one enabled site. */
  siteId: id.nullable(),
  managerId: z.string().min(1, "Choose the manager.").max(191),
  employmentType,
  /** For CONTRACT and INTERN: optional. */
  contractEndsOn: day.nullable(),
  expiresOn: day,
  pay: hrOfferPaySchema,
  /** The template's text, copied when the draft was made, with its placeholders. It may be changed for this offer. */
  letter: letterBody
};
type OfferDates = { joiningDate: string; expiresOn: string; contractEndsOn: string | null; employmentType: EmploymentTypeKey };
const expiresInTime = (o: OfferDates) => o.expiresOn <= o.joiningDate;
const contractHasEnd = (o: OfferDates) => o.contractEndsOn === null || o.employmentType === "CONTRACT" || o.employmentType === "INTERN";
const contractEndsLater = (o: OfferDates) => o.contractEndsOn === null || o.contractEndsOn > o.joiningDate;
const EXPIRES = { path: ["expiresOn"], message: "The last day to accept is after the joining date." };
const NO_END = { path: ["contractEndsOn"], message: "Only a contract or an internship has an end date." };
const END_LATER = { path: ["contractEndsOn"], message: "The contract ends before it starts." };

export const hrOfferCreateSchema = z.strictObject(offerTerms).refine(expiresInTime, EXPIRES).refine(contractHasEnd, NO_END).refine(contractEndsLater, END_LATER);
export type HrOfferCreateInput = z.infer<typeof hrOfferCreateSchema>;
export const hrOfferUpdateSchema = z.strictObject({ seen, ...offerTerms }).refine(expiresInTime, EXPIRES).refine(contractHasEnd, NO_END).refine(contractEndsLater, END_LATER);
export type HrOfferUpdateInput = z.infer<typeof hrOfferUpdateSchema>;

/** submit, withdraw-approval, send, resend and revise. */
export const hrOfferSeenSchema = z.strictObject({ seen });
export const hrOfferActions = ["submit", "withdraw-approval", "send", "resend", "revise"] as const;
export type HrOfferAction = (typeof hrOfferActions)[number];
export const hrOfferExtendSchema = z.strictObject({ seen, expiresOn: day });
export type HrOfferExtendInput = z.infer<typeof hrOfferExtendSchema>;
export const hrOfferWithdrawSchema = z.strictObject({
  seen,
  /** For the hiring team only: never sent. */
  note: optional(500),
  /** Only matters for one that was sent. The email gives no reason. */
  emailCandidate: z.boolean()
});
export type HrOfferWithdrawInput = z.infer<typeof hrOfferWithdrawSchema>;

export const hrOfferDeclineReasons = ["PAY", "OTHER_OFFER", "STAYING", "LOCATION", "ROLE", "PERSONAL", "OTHER"] as const;
export type HrOfferDeclineReason = (typeof hrOfferDeclineReasons)[number];
export const HR_OFFER_DECLINE_REASON_LABELS: Record<HrOfferDeclineReason, string> = {
  PAY: "The pay",
  OTHER_OFFER: "I accepted another offer",
  STAYING: "I am staying where I am",
  LOCATION: "The location or work mode",
  ROLE: "The role is not right for me",
  PERSONAL: "Personal reasons",
  OTHER: "Another reason"
};
/** An answer given on paper or by phone, recorded by the recruiter. It does exactly what the candidate's own answer does. */
export const hrOfferRecordAnswerSchema = z
  .strictObject({
    seen,
    answer: z.enum(["ACCEPTED", "DECLINED"], "Choose the answer."),
    declineReason: z.enum(hrOfferDeclineReasons).nullable(),
    how: required("Say how they told you, for example a signed letter.", 500)
  })
  .refine((a) => a.answer === "DECLINED" || a.declineReason === null, { path: ["declineReason"], message: "Only a declined offer has a reason." });
export type HrOfferRecordAnswerInput = z.infer<typeof hrOfferRecordAnswerSchema>;
/** The hiring manager asks the recruiter to prepare an offer. A note on the timeline, no pay, no record of its own. */
export const hrOfferAdviceSchema = z.strictObject({ text: required("Say what you recommend.", 1000) });

export interface HrOfferRow {
  id: string;
  code: string;
  applicationId: string;
  candidateName: string;
  job: { id: string; code: string; title: string };
  designation: string;
  status: HrOfferStatus;
  /** Raised by every revision, from 1. */
  version: number;
  joiningDate: string;
  expiresOn: string;
  /** SENT, with three days or fewer left, today included. */
  expiresSoon: boolean;
  sentAt: string | null;
  /** First opened by whoever has the link. Not proof that it was read. */
  openedAt: string | null;
  answeredAt: string | null;
  preparedBy: HrOrgPerson | null;
}
export const hrOfferListStates = ["OPEN", "SENT", "ACCEPTED", "CLOSED", "ALL"] as const;
/** OPEN: draft, pending, approved or sent. CLOSED: declined, expired or withdrawn. */
export type HrOfferListState = (typeof hrOfferListStates)[number];
export const HR_OFFER_PAGE_SIZE = 50;
export interface HrOfferList {
  items: HrOfferRow[];
  total: number;
  page: number;
}

/** EDITED: once per person and version, who else changed a draft. LETTER_NOT_FILED: the accepted letter could not be filed for a day. */
export const hrOfferEventKinds = ["CREATED", "SUBMITTED", "APPROVED", "REJECTED", "SENT", "SENT_AGAIN", "EXTENDED", "OPENED", "ACCEPTED", "DECLINED", "EXPIRED", "WITHDRAWN", "REVISED", "EDITED", "LETTER_NOT_FILED"] as const;
export type HrOfferEventKind = (typeof hrOfferEventKinds)[number];

/** Never holds a pay figure or the letter: those come from /pay and /letter, for people with `can.seePay`, each read audited. */
export interface HrOfferView extends HrOfferRow {
  /** As the letter, its PDF and the candidate's page name the company. */
  companyName: string;
  seen: number;
  department: HrNamed;
  position: { id: string; code: string; title: string } | null;
  letterName: string;
  grade: HrNamed | null;
  site: HrNamed | null;
  manager: HrOrgPerson | null;
  employmentType: EmploymentTypeKey;
  contractEndsOn: string | null;
  /** Of the present version. Notes on it are null for a reader who may not see the pay, except their own. */
  approval: HrApprovalRequestView | null;
  /** Approval is needed (settings). */
  approvalNeeded: boolean;
  /** Accepting: a person's own click, or recorded by the hiring team. */
  recordedBy: HrOrgPerson | null;
  /** `note` null: hidden, because it may speak of the pay and the reader may not see that. "": none was written. */
  decline: { reason: HrOfferDeclineReason | null; note: string | null } | null;
  /** Why it was withdrawn. null: no note, not withdrawn, or the reader may not see the pay. */
  withdrawNote: string | null;
  /** The pre-joiner this offer made. `positionFilled`: null without a position or before they join. */
  joiner: { id: string; status: "OFFERED" | "ACCEPTED" | "JOINED" | "WITHDRAWN"; positionFilled: boolean | null } | null;
  /** The Onboarding module is on, so the joiner can be opened there. */
  onboardingOn: boolean;
  versions: Array<{ version: number; submittedAt: string; sentAt: string | null; designation: string; joiningDate: string; expiresOn: string; outcome: HrOfferStatus }>;
  /** Newest first. `by` null: the candidate, or the system. */
  history: Array<{ kind: HrOfferEventKind; at: string; by: HrOrgPerson | null; version: number }>;
  can: {
    edit: boolean;
    submit: boolean;
    withdrawApproval: boolean;
    send: boolean;
    resend: boolean;
    extend: boolean;
    revise: boolean;
    withdraw: boolean;
    recordAnswer: boolean;
    seePay: boolean;
  };
}

/** Fixed rules, not AI. A failed one is a warning: it never stops an offer. */
export const hrOfferCheckKinds = ["BASIC_SHARE", "BUDGET", "NOTICE_PERIOD"] as const;
export type HrOfferCheckKind = (typeof hrOfferCheckKinds)[number];
export interface HrOfferCheck {
  kind: HrOfferCheckKind;
  ok: boolean;
  /** "Basic pay is 50% of the total, which meets your setting." */
  text: string;
}
export interface HrOfferPayView {
  pay: HrOfferPay;
  total: number;
  /** The requisition's range, if it has one. */
  budget: HrPayRange | null;
  checks: HrOfferCheck[];
}
export interface HrOfferLetterView {
  version: number;
  /** The text with its placeholders. Only while the offer is a draft; null once frozen. */
  body: string | null;
  parts: HrLetterPart[];
  pay: HrOfferPay;
  /** Placeholders without a value: the offer cannot be submitted. */
  missing: HrLetterPlaceholder[];
}

/** What the "New offer" form starts with. Pay is empty: nothing is taken from the expected pay or the budget. */
export interface HrOfferOptions {
  suggested: Pick<HrOfferCreateInput, "letterName" | "designation" | "siteId" | "employmentType" | "expiresOn"> & {
    managerId: string | null;
    /** The same person, and the job's department, by name. */
    manager: HrNamed | null;
    department: HrNamed;
  };
  /** As the letter names the company. */
  companyName: string;
  designations: Array<{ name: string; gradeId: string | null }>;
  grades: HrNamed[];
  sites: HrNamed[];
  templates: Array<{ id: string; name: string; body: string }>;
  currency: HrPayCurrency;
  /** The checks as rules, so that the form can show them while typing. 0 = no minimum. */
  minBasicPercent: number;
  budget: HrPayRange | null;
  /** The letter wording switch is on and AI is available. */
  aiWording: boolean;
}
export interface HrApplicationOffers {
  /** Newest first. */
  items: HrOfferRow[];
  can: { create: boolean; advise: boolean };
}

/* ---------- The candidate's page (public) ---------- */

/** The link is <workspace>/offer#<token>. The part after # never reaches a server log; the page sends it in this header. */
export const HR_OFFER_TOKEN_HEADER = "x-offer-token";
export const HR_OFFER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** After an answer the same link still shows the letter for this many days. */
export const HR_OFFER_READ_DAYS = 30;

export interface HrPublicOffer {
  company: string;
  /** "#rrggbb" from the careers page settings, or null. */
  accent: string | null;
  state: "OPEN" | "ACCEPTED" | "DECLINED";
  code: string;
  letterName: string;
  designation: string;
  joiningDate: string;
  /** Counts even where the letter still shows an earlier date. */
  expiresOn: string;
  extended: boolean;
  parts: HrLetterPart[];
  pay: HrOfferPay;
  answeredAt: string | null;
}
export const hrPublicOfferAcceptSchema = z.strictObject({
  /** Compared with the name in the letter by hrSameLetterName: 422 HR_OFFER_NAME. */
  name: required("Type your full name.", 120),
  agree: z.literal(true, "Confirm that you accept this offer.")
});
export type HrPublicOfferAcceptInput = z.infer<typeof hrPublicOfferAcceptSchema>;
export const hrPublicOfferDeclineSchema = z.strictObject({ reason: z.enum(hrOfferDeclineReasons).nullable(), note: optional(500) });
export type HrPublicOfferDeclineInput = z.infer<typeof hrPublicOfferDeclineSchema>;
/**
 * The one comparison of the typed name. What a keyboard decides does not count: the shape of an apostrophe or a dash, an accent or a
 * vowel sign typed as its own character, and the invisible joiners of Indian scripts. Another letter does.
 */
export const hrSameLetterName = (a: string, b: string) => {
  const plain = (s: string) =>
    s
      .replace(/[\u0060\u00B4\u02B9\u02BB-\u02BD\u2018\u2019\u201B\u2032\uFF07]/g, "'")
      .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-")
      .replace(/\u00AD|[\u200B-\u200F]|\u2060|\uFEFF/g, "")
      .normalize("NFKC")
      .trim()
      .replace(/\s+/g, " ")
      .toLocaleLowerCase("en");
  return plain(a) === plain(b);
};

/* ---------- Settings (saved by a super admin) ---------- */

export const HR_FEEDBACK_DUE_HOURS = { min: 1, max: 168, default: 24 } as const;
export const HR_OFFER_DAYS = { min: 1, max: HR_OFFER_EXPIRY_MAX_DAYS, default: 7 } as const;
export const HR_MIN_BASIC_PERCENT_DEFAULT = 50;

export const hrInterviewOfferSettingsInputSchema = z.strictObject({
  /** The version the form was loaded with: a save over somebody else's is 409 HR_HIRING_SETTINGS_CHANGED. */
  version: z.number().int().min(0),
  /** For a pipeline without rounds of its own. */
  defaultRounds: planRounds,
  /** Rounds of one pipeline (HrHiringSettingsInput.pipelines). An id that no longer exists is dropped by the server. */
  pipelineRounds: z.array(z.strictObject({ pipelineId: itemId, rounds: planRounds })).max(10).refine((all) => uniqueBy(all, (p) => p.pipelineId)),
  /** Hours after an interview ends until its feedback is overdue. */
  feedbackDueHours: z.number().int().min(HR_FEEDBACK_DUE_HOURS.min, "Enter 1 to 168 hours.").max(HR_FEEDBACK_DUE_HOURS.max, "Enter 1 to 168 hours."),
  /** Offers go through the Offer approval chain. Off: whoever prepares one may send it. */
  offerApproval: z.boolean(),
  /** People asked to approve an offer, or a requisition with a budget, see its pay. Off: only people who may see pay anyway. */
  approversSeePay: z.boolean(),
  /** Suggested in a new offer. */
  offerDays: z.number().int().min(HR_OFFER_DAYS.min, "Enter 1 to 90 days.").max(HR_OFFER_DAYS.max, "Enter 1 to 90 days."),
  currency,
  /** Warn when basic pay and DA are less than this share of the total. 0 = never. */
  minBasicPercent: z.number().int().min(0, "Enter 0 to 100.").max(100, "Enter 0 to 100."),
  /** Copied into an offer, so one can be changed or removed at any time. */
  offerTemplates: z
    .array(z.strictObject({ id: itemId, name: required("Name the template.", 60), body: letterBody }))
    .min(1, "Keep at least one letter template.")
    .max(10, "Use 10 templates or fewer.")
    .refine((all) => uniqueBy(all, (t) => t.id) && uniqueBy(all, (t) => nameKey(t.name)), "Each template needs its own name.")
});
export type HrInterviewOfferSettingsInput = z.infer<typeof hrInterviewOfferSettingsInputSchema>;
export interface HrInterviewOfferSettingsView extends HrInterviewOfferSettingsInput {
  pipelines: HrNamed[];
  /** HR encryption keys are set up. Without them no pay can be stored, so no offer can be made. */
  payReady: boolean;
  /** The Offer approval chain can find an approver: it was saved with a fallback person. */
  approvalChainSet: boolean;
  aiWording: boolean;
}
export const HR_DEFAULT_INTERVIEW_OFFER_SETTINGS: Readonly<HrInterviewOfferSettingsInput> = {
  version: 0,
  defaultRounds: HR_DEFAULT_ROUNDS.map((r) => ({ ...r })),
  pipelineRounds: [],
  feedbackDueHours: HR_FEEDBACK_DUE_HOURS.default,
  offerApproval: true,
  approversSeePay: false,
  offerDays: HR_OFFER_DAYS.default,
  currency: "INR",
  minBasicPercent: HR_MIN_BASIC_PERCENT_DEFAULT,
  offerTemplates: [{ id: "standard", name: "Standard offer", body: HR_DEFAULT_OFFER_LETTER }]
};

/* ---------- AI: off by default, suggests only ---------- */

/** Questions for the skills that have no evidence yet. Made from the job, never from the person. Not stored. */
export interface HrInterviewQuestions {
  /** At most two a skill. Empty: every skill of this round has evidence. */
  items: Array<{ skill: string; question: string }>;
}
export const hrTidyNotesSchema = z.strictObject({ notes: required("Write your notes first.", HR_INTERVIEW_NOTES_MAX) });
/** The interviewer puts it where they want it. It holds no rating and no recommendation. */
export interface HrTidyNotes {
  text: string;
}
export const hrLetterChanges = ["CLEARER", "WARMER", "SHORTER"] as const;
export type HrLetterChange = (typeof hrLetterChanges)[number];
export const HR_LETTER_CHANGE_LABELS: Record<HrLetterChange, string> = { CLEARER: "Clearer", WARMER: "Warmer", SHORTER: "Shorter" };
/** Works on the text with its placeholders, never on a filled letter. */
export const hrLetterWordingSchema = z.strictObject({ body: letterBody, change: z.enum(hrLetterChanges, "Choose what to improve.") });
export type HrLetterWordingInput = z.infer<typeof hrLetterWordingSchema>;
export interface HrLetterWording {
  body: string;
}

/* ---------- Cards ---------- */

/** The one next thing of an application, on its card: an offer first, then feedback that is missing, then the next interview. */
export const hrCardStepKinds = ["INTERVIEW", "FEEDBACK_DUE", "OFFER_PREPARING", "OFFER_SENT"] as const;
export type HrCardStepKind = (typeof hrCardStepKinds)[number];
export interface HrCardStep {
  kind: HrCardStepKind;
  /** INTERVIEW: when it starts. FEEDBACK_DUE: when the feedback is or was due. OFFER_SENT: the last day to accept (YYYY-MM-DD). */
  at: string | null;
  /** Of an interview. */
  round: string | null;
  timeZone: string | null;
}

/* ---------- Dashboard ---------- */

/** Part of HrHiringDashboard, for the same jobs as the rest of it. */
export interface HrInterviewOfferNumbers {
  /** Today in the reader's time zone (?timeZone=, else the workspace's), by time. */
  today: Array<{ interviewId: string; applicationId: string; candidateName: string; job: string; round: string; startsAt: string; timeZone: string }>;
  feedbackOverdue: number;
  offersWaiting: number;
  offersExpiringSoon: number;
  /** Offers answered or expired in the last 90 days, by their latest version. The page shows a percentage only from 5 up. */
  offersClosed: number;
  offersAccepted: number;
}
