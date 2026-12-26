/**
 * HRMS programme phase 7, Support: the HR helpdesk (ordinary cases), private reports (POSH and grievance, read by a committee
 * only), and answers from published policies. Served under /api/hr/help/* and /api/hr/private-cases/*.
 * Plan: docs/superpowers/plans/2026-12-25-hrms-support.md.
 *
 * Ordinary cases and private reports share no table, no route and no view type, on purpose: nothing that lists, counts, exports or
 * searches ordinary cases can reach a private one.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrNamed } from "./hrms-positions.js";

const id = z.string().min(1).max(191);
/** Ids of settings items: made by the browser for a new one, never changed afterwards. */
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
const wholeDays = (min: number, max: number) => {
  const message = `Enter ${min} to ${max} days.`;
  return z.number(message).int(message).min(min, message).max(max, message);
};
/** `version` of what the caller was looking at. A changed one is refused (409), never merged. */
const version = z.number().int().min(0);

/* ---------- Files, for both kinds ---------- */

/** PDF, PNG, JPEG or WebP, checked by content, scanned, then encrypted (as HR documents are). Multipart field `files`, beside `data` (JSON). */
export const HR_CASE_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const HR_CASE_FILES_PER_MESSAGE = 5;
export const HR_CASE_FILE_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp";
export interface HrCaseFileView {
  id: string;
  /** As uploaded. Shown as plain text. */
  name: string;
  sizeBytes: number;
  mime: string;
}

/* ---------- Helpdesk settings (saved by a super admin) ---------- */

export const hrCasePriorities = ["NORMAL", "HIGH"] as const;
export type HrCasePriority = (typeof hrCasePriorities)[number];
export const HR_CASE_PRIORITY_LABELS: Record<HrCasePriority, string> = { NORMAL: "Normal", HIGH: "Urgent" };

export const hrCaseCategorySchema = z.strictObject({
  id: itemId,
  name: required("Name the category.", 60),
  /** Gets every new case of this category. null = nobody: it waits in the queue. */
  ownerId: id.nullable(),
  /** Others who may work on this category. With no owner and no handlers, everyone with hr:manage may. */
  handlerIds: z.array(id).max(20, "Use 20 people or fewer.").refine((all) => uniqueBy(all, (p) => p), "Each person can be listed once."),
  /** Working time to resolve a case, in whole working days. An urgent case gets half. */
  targetDays: wholeDays(1, 60),
  /** Told once when the target passes. null = everyone with hr:config. */
  escalateToId: id.nullable(),
  /** AI may read cases of this category, for reply drafts and category suggestions. Off for anything about pay, bank, health or ID. */
  aiAllowed: z.boolean(),
  archived: z.boolean()
});
export type HrCaseCategory = z.infer<typeof hrCaseCategorySchema>;

export const hrHelpdeskSettingsInputSchema = z.strictObject({
  /** 409 HR_HELP_SETTINGS_CHANGED when somebody saved in between. */
  version,
  categories: z
    .array(hrCaseCategorySchema)
    .min(1)
    .max(30, "Use 30 categories or fewer.")
    .refine((all) => uniqueBy(all, (c) => c.id) && uniqueBy(all, (c) => nameKey(c.name)), "Each category needs its own name.")
    .refine((all) => all.some((c) => !c.archived), "Keep at least one category in use."),
  /** Waiting for the employee this long: reminded once halfway, then resolved. */
  waitingDays: wholeDays(2, 60),
  /** Days after it was resolved until a case closes by itself. */
  closeAfterDays: wholeDays(1, 60),
  /** Days after closing in which it can be reopened. Later, a new one is raised. */
  reopenDays: wholeDays(0, 180)
});
export type HrHelpdeskSettingsInput = z.infer<typeof hrHelpdeskSettingsInputSchema>;
export interface HrHelpdeskSettingsView extends HrHelpdeskSettingsInput {
  /** Everybody the settings name, for showing them. */
  people: HrOrgPerson[];
  /** Category ids used by a case: they can be renamed or archived, not removed. */
  used: string[];
  /** HR encryption keys are set up. Without them no case can be stored. */
  keysReady: boolean;
  canEdit: boolean;
}

const category = (key: string, name: string, targetDays: number, aiAllowed: boolean): HrCaseCategory => ({ id: key, name, ownerId: null, handlerIds: [], targetDays, escalateToId: null, aiAllowed, archived: false });
/** Works as it stands: no owner means that everyone with hr:manage sees the queue. */
export const HR_DEFAULT_HELPDESK_SETTINGS: HrHelpdeskSettingsInput = {
  version: 0,
  categories: [
    category("payroll", "Payroll", 2, false),
    category("leave", "Leave and attendance", 2, true),
    category("documents", "Documents", 3, false),
    category("benefits", "Benefits and insurance", 3, false),
    category("letters", "Letters", 3, true),
    category("it", "IT and equipment", 1, true),
    category("general", "General", 3, true)
  ],
  waitingDays: 14,
  closeAfterDays: 7,
  reopenDays: 30
};

/** Minutes of working time a case has. Days outside the workspace's working week and company holidays do not count; a working day counts as 24 hours. */
export function hrCaseTargetMinutes(c: Pick<HrCaseCategory, "targetDays">, priority: HrCasePriority): number {
  const minutes = c.targetDays * 24 * 60;
  return priority === "HIGH" ? minutes / 2 : minutes;
}

/* ---------- Ordinary cases ---------- */

/** ASSIGNED reads "In progress". WAITING stops the clock. */
export const hrCaseStatuses = ["NEW", "ASSIGNED", "WAITING", "RESOLVED", "CLOSED"] as const;
export type HrCaseStatus = (typeof hrCaseStatuses)[number];
/** For the person it is about. */
export const HR_CASE_STATUS_LABELS: Record<HrCaseStatus, string> = { NEW: "Received", ASSIGNED: "In progress", WAITING: "Waiting for you", RESOLVED: "Resolved", CLOSED: "Closed" };
/** For the people who work on it. */
export const HR_CASE_STATUS_LABELS_DESK: Record<HrCaseStatus, string> = { NEW: "New", ASSIGNED: "In progress", WAITING: "Waiting for employee", RESOLVED: "Resolved", CLOSED: "Closed" };

/** `data` beside `files`. */
export const hrCaseRaiseSchema = z.strictObject({
  categoryId: z.string().min(1, "Choose a category.").max(40),
  subject: required("Enter a subject.", 120),
  details: required("Say what you need.", 5000),
  priority: z.enum(hrCasePriorities),
  /** Only for people who may work on the category: the person it is about. They see the case and are told. null = me. */
  forPersonId: id.nullable()
});
export type HrCaseRaiseInput = z.infer<typeof hrCaseRaiseSchema>;

/** `data` beside `files`. Replies do not send a version: two people may write at once. */
export const hrCaseReplySchema = z
  .strictObject({
    text: required("Write a message.", 5000),
    /** For the people who work on it. The employee never sees it. Refused from the employee. */
    internal: z.boolean(),
    /** Only from the desk, with a reply that is not internal: ask the employee and stop the clock. */
    waitForEmployee: z.boolean()
  })
  .refine((r) => !(r.internal && r.waitForEmployee), { path: ["waitForEmployee"], message: "The employee does not see an internal note, so they cannot answer it." });
export type HrCaseReplyInput = z.infer<typeof hrCaseReplySchema>;

/** Only what changes is sent. */
export const hrCaseUpdateSchema = z
  .strictObject({
    version,
    /** null = back to the queue. */
    assigneeId: id.nullable().optional(),
    categoryId: itemId.optional(),
    priority: z.enum(hrCasePriorities).optional()
  })
  .refine((u) => u.assigneeId !== undefined || u.categoryId !== undefined || u.priority !== undefined, "Change something first.");
export type HrCaseUpdateInput = z.infer<typeof hrCaseUpdateSchema>;

/** resolve: the desk. close and reopen: the desk or the employee. */
export const hrCaseActions = ["resolve", "close", "reopen"] as const;
export type HrCaseAction = (typeof hrCaseActions)[number];
export const hrCaseResolveSchema = z.strictObject({ version, text: required("Say what was done, so the employee can check it.", 5000) });
export const hrCaseCloseSchema = z.strictObject({ version });
export const hrCaseReopenSchema = z.strictObject({ version, text: required("Say what is still open.", 5000) });

export const HR_CASE_RATINGS = [1, 2, 3, 4, 5] as const;
export const hrCaseRatingSchema = z.strictObject({
  rating: z.number("Choose 1 to 5.").int("Choose 1 to 5.").min(1, "Choose 1 to 5.").max(5, "Choose 1 to 5."),
  comment: optional(500)
});
export type HrCaseRatingInput = z.infer<typeof hrCaseRatingSchema>;

export interface HrCaseRow {
  id: string;
  code: string;
  subject: string;
  category: HrNamed;
  priority: HrCasePriority;
  status: HrCaseStatus;
  /** Whose request it is. */
  person: HrOrgPerson | null;
  assignee: HrOrgPerson | null;
  createdAt: string;
  updatedAt: string;
  /** The answer is due then. null while waiting for the employee, and once resolved. */
  dueAt: string | null;
  overdue: boolean;
  resolvedAt: string | null;
  closedAt: string | null;
  /** There is something the caller has not opened yet. */
  unread: boolean;
}
export interface HrCaseList {
  items: HrCaseRow[];
  total: number;
  page: number;
}
export const HR_CASE_PAGE_SIZE = 50;
/** Desk filters. MINE: assigned to me. OPEN: not resolved and not closed. */
export const hrCaseListStates = ["MINE", "UNASSIGNED", "OPEN", "OVERDUE", "WAITING", "RESOLVED", "CLOSED", "ALL"] as const;
export type HrCaseListState = (typeof hrCaseListStates)[number];

export const hrCaseEventKinds = ["RAISED", "MESSAGE", "NOTE", "ASSIGNED", "CATEGORY", "PRIORITY", "WAITING", "RESOLVED", "CLOSED", "REOPENED", "ESCALATED"] as const;
export type HrCaseEventKind = (typeof hrCaseEventKinds)[number];
export interface HrCaseEventView {
  id: string;
  kind: HrCaseEventKind;
  at: string;
  /** null = the system, or somebody who is gone. */
  by: HrOrgPerson | null;
  /** The message, or null. */
  text: string | null;
  /** ASSIGNED, CATEGORY and PRIORITY: names, as they were then. */
  from: string | null;
  to: string | null;
  files: HrCaseFileView[];
}

export interface HrCaseView extends HrCaseRow {
  version: number;
  details: string;
  files: HrCaseFileView[];
  /** Set when the desk raised it for the person. */
  raisedBy: HrOrgPerson | null;
  /** Oldest first. For the employee: without NOTE and ESCALATED. */
  timeline: HrCaseEventView[];
  /** The last day it can be reopened. null while it is open. */
  reopenUntil: string | null;
  rating: { rating: number; comment: string } | null;
  /** True when the caller sees the desk side. Never on one's own case, whatever the role. */
  desk: boolean;
  /** Empty for the employee. */
  assignees: HrOrgPerson[];
  can: { reply: boolean; note: boolean; assign: boolean; change: boolean; wait: boolean; resolve: boolean; close: boolean; reopen: boolean; rate: boolean; draftReply: boolean };
}

/** For the pages and the menu. Any signed-in person. */
export interface HrHelpAccess {
  /** The helpdesk module is on: new cases can be raised. */
  helpdesk: boolean;
  /** The caller works on at least one category, or is an assignee: "HR cases". */
  desk: boolean;
  /** hr:config. */
  configure: boolean;
  hasCases: boolean;
  /** Kinds of private report that can be sent now. Empty = the private report card names who else to turn to. */
  privateKinds: HrPrivateCaseKind[];
  /** The caller is an active committee member. Who is on the committee is known to everyone. */
  committee: boolean;
  ai: { policyAnswers: boolean; category: boolean };
}
export interface HrHelpOptions {
  /** Categories in use. `desk`: the caller may raise one for someone else. */
  categories: Array<{ id: string; name: string; targetDays: number; desk: boolean; aiAllowed: boolean }>;
}

/** The desk's numbers over the cases the caller may work on, for a period of days ending today. */
export interface HrCaseNumbers {
  days: number;
  open: number;
  unassigned: number;
  overdue: number;
  waiting: number;
  resolved: number;
  /** Whole percent of cases resolved within their target. null when none was resolved. */
  targetMetPercent: number | null;
  /** Working time, without waiting for the employee. null when none was resolved. */
  averageHoursToResolve: number | null;
  /** One decimal. null under HR_CASE_MIN_RATINGS answers, so nobody's answer can be worked out. */
  satisfaction: { average: number | null; answers: number };
  categories: Array<{ category: HrNamed; raised: number; open: number; overdue: number }>;
}
export const HR_CASE_MIN_RATINGS = 5;
export const hrCaseNumberDays = [30, 90, 365] as const;

/* ---------- Help from AI (each behind its own switch, off at first) ---------- */

export const hrPolicyQuestionSchema = z.strictObject({ question: required("Type your question.", 500) });
export interface HrPolicyCitation {
  policyId: string;
  policyTitle: string;
  version: number;
  versionId: string;
  /** "4.2 Carrying leave forward", as in the policy. */
  section: string;
  page: number | null;
  /** The policy's own words, checked to be in that section. */
  quote: string;
}
/** ANSWERED always has at least one citation. NOT_FOUND: "Ask HR instead". PRIVATE: the words point to a private concern; AI was not asked. */
export interface HrPolicyAnswer {
  result: "ANSWERED" | "NOT_FOUND" | "PRIVATE";
  answer: string;
  citations: HrPolicyCitation[];
}
/** What the raise form asks before sending. `categoryId` null = no suggestion. Nothing is stored. */
export const hrCaseSuggestSchema = z.strictObject({ subject: optional(120), details: required("Say what you need first.", 5000) });
export interface HrCaseSuggestion {
  categoryId: string | null;
}
/** A draft for the desk to edit and send. */
export interface HrCaseReplyDraft {
  text: string;
  citations: HrPolicyCitation[];
}

const PRIVATE_STEMS = ["sexual", "harass", "molest", "assault", "stalk", "grope", "groping", "rape", "posh", "bully", "bulli", "discriminat", "threaten", "abuse", "abusi", "victimi", "retaliat", "blackmail"];
/**
 * A fixed list of word beginnings, not AI. When one matches, the page offers a private report before anything is sent, and the text
 * goes to no AI. The person still chooses: it never blocks an ordinary request.
 */
export const hrSoundsPrivate = (text: string): boolean =>
  text
    .toLocaleLowerCase("en")
    .split(/[^a-z]+/)
    .some((word) => PRIVATE_STEMS.some((stem) => word.startsWith(stem)));

/* ---------- Private reports: committee and settings ---------- */

export const hrPrivateCaseKinds = ["POSH", "GRIEVANCE"] as const;
export type HrPrivateCaseKind = (typeof hrPrivateCaseKinds)[number];
export const HR_PRIVATE_CASE_KIND_LABELS: Record<HrPrivateCaseKind, string> = { POSH: "Sexual harassment (POSH)", GRIEVANCE: "Grievance or other serious concern" };

export const hrCommitteeRoles = ["PRESIDING", "MEMBER", "EXTERNAL"] as const;
export type HrCommitteeRole = (typeof hrCommitteeRoles)[number];
export const HR_COMMITTEE_ROLE_LABELS: Record<HrCommitteeRole, string> = { PRESIDING: "Presiding officer", MEMBER: "Member", EXTERNAL: "External member" };
/** A kind can be reported once this many active members with an account handle it, so nobody ever works alone. */
export const HR_COMMITTEE_MIN_MEMBERS = 2;

const kinds = z.array(z.enum(hrPrivateCaseKinds)).min(1, "Choose what this person handles.").refine((all) => uniqueBy(all, (k) => k));
/** Someone with an account, or an external member by name only: shown to employees, reads nothing here. */
export const hrCommitteeAddSchema = z
  .strictObject({ personId: id.nullable(), externalName: optional(120), role: z.enum(hrCommitteeRoles, "Choose a role."), kinds })
  .refine((m) => (m.personId === null) === (m.externalName !== ""), { path: ["personId"], message: "Choose a person, or enter the name of an external member without an account." })
  .refine((m) => m.personId !== null || m.role === "EXTERNAL", { path: ["role"], message: "Someone without an account can only be an external member." });
export type HrCommitteeAddInput = z.infer<typeof hrCommitteeAddSchema>;
/** Taking on another kind counts from now: only later reports of that kind. */
export const hrCommitteeUpdateSchema = z.strictObject({ role: z.enum(hrCommitteeRoles, "Choose a role."), kinds });
export type HrCommitteeUpdateInput = z.infer<typeof hrCommitteeUpdateSchema>;

export interface HrCommitteeMember {
  id: string;
  person: HrOrgPerson | null;
  name: string;
  role: HrCommitteeRole;
  kinds: HrPrivateCaseKind[];
  since: string;
}
/** Every change, for hr:config and for the members. It never says anything about a report. */
export interface HrCommitteeChange {
  id: string;
  at: string;
  by: HrOrgPerson | null;
  what: "ADDED" | "CHANGED" | "REMOVED" | "SETTINGS";
  /** The member's name. null for SETTINGS. */
  name: string | null;
}

/** Dates counted from the day a POSH report was received, or from the day the inquiry ended. */
export const hrPoshDateKeys = ["COPY_TO_RESPONDENT", "INQUIRY", "REPORT", "ACTION"] as const;
export type HrPoshDateKey = (typeof hrPoshDateKeys)[number];
export const HR_POSH_DATE_LABELS: Record<HrPoshDateKey, string> = {
  COPY_TO_RESPONDENT: "Send a copy to the person it is about",
  INQUIRY: "Finish the inquiry",
  REPORT: "Give the report",
  ACTION: "Act on the report"
};
export const HR_POSH_DATE_FROM: Record<HrPoshDateKey, "RECEIVED" | "INQUIRY_ENDED"> = { COPY_TO_RESPONDENT: "RECEIVED", INQUIRY: "RECEIVED", REPORT: "INQUIRY_ENDED", ACTION: "INQUIRY_ENDED" };
export const HR_POSH_DATES_NOTE = "These dates are reminders, not legal advice. Rules differ and change: check them with your legal adviser.";

const reminder = wholeDays(1, 365).nullable();
export const hrPrivateSettingsInputSchema = z.strictObject({
  /** 409 HR_PRIVATE_SETTINGS_CHANGED. */
  version,
  /** Calendar days. null = no reminder. Copied to a report when it is sent. */
  poshDays: z.strictObject({ COPY_TO_RESPONDENT: reminder, INQUIRY: reminder, REPORT: reminder, ACTION: reminder }),
  /** Days before a date on which the committee gets "You have an update". */
  remindBeforeDays: wholeDays(1, 60),
  /** Years a closed report is kept. Fixed for each report when it closes: a shorter period never erases one that is already closed. */
  keepYears: z.number("Enter 1 to 30 years.").int("Enter 1 to 30 years.").min(1, "Enter 1 to 30 years.").max(30, "Enter 1 to 30 years."),
  /** Shown on the form: who else to turn to, for example the district's Local Committee or a phone number. */
  outsideHelp: optional(1000)
});
export type HrPrivateSettingsInput = z.infer<typeof hrPrivateSettingsInputSchema>;
/** The design names the 90-day inquiry limit only. The others stay off until someone enters the days their adviser confirmed. */
export const HR_DEFAULT_PRIVATE_SETTINGS: HrPrivateSettingsInput = {
  version: 0,
  poshDays: { COPY_TO_RESPONDENT: null, INQUIRY: 90, REPORT: null, ACTION: null },
  remindBeforeDays: 14,
  keepYears: 8,
  outsideHelp: ""
};
/** hr:config, and the members (read only). Holds no count of reports and no hint that any exist. */
export interface HrCommitteeSettingsView {
  settings: HrPrivateSettingsInput;
  members: HrCommitteeMember[];
  /** Kinds that can be reported now. */
  open: HrPrivateCaseKind[];
  changes: HrCommitteeChange[];
  keysReady: boolean;
  canEdit: boolean;
}

/** Shown on the form before anything is typed, and on the settings page. Do not shorten it to "only the committee can read it". */
export const HR_PRIVATE_PROMISE: readonly string[] = [
  "Only you and the committee members named here can read your report in TimeSphere. Managers, HR and admins cannot, unless they are on the committee.",
  "If you choose a committee member from the list as a person it is about, that member is shut out of it.",
  "The text and the files are encrypted. Each time a committee member opens them, the committee can see it.",
  "Emails and notices only say that you have an update. AI, search, reports and downloads never include it."
];
export const HR_PRIVATE_LIMITS = "Your report is not anonymous: the committee sees your name. No system can promise more than this: someone who runs the server and has both the database and its encryption keys, or who controls or takes over your sign-in or a member's (for example an administrator of your company's sign-in service), could still reach a report. Your company's mail service can see that an update email was sent, but not what it is about. If that worries you, talk to a committee member in person or use the outside contact below.";

/* ---------- Private reports ---------- */

export const hrPrivateCaseStatuses = ["RECEIVED", "IN_PROGRESS", "CLOSED"] as const;
export type HrPrivateCaseStatus = (typeof hrPrivateCaseStatuses)[number];
export const HR_PRIVATE_CASE_STATUS_LABELS: Record<HrPrivateCaseStatus, string> = { RECEIVED: "Received", IN_PROGRESS: "Being looked at", CLOSED: "Closed" };
export const hrPrivateOutcomes = ["UPHELD", "NOT_UPHELD", "SETTLED", "WITHDRAWN", "OTHER"] as const;
export type HrPrivateOutcome = (typeof hrPrivateOutcomes)[number];
export const HR_PRIVATE_OUTCOME_LABELS: Record<HrPrivateOutcome, string> = { UPHELD: "Upheld", NOT_UPHELD: "Not upheld", SETTLED: "Settled", WITHDRAWN: "Withdrawn by the person who raised it", OTHER: "Other" };

const aboutIds = z.array(id).max(10, "Name 10 people or fewer.").refine((all) => uniqueBy(all, (p) => p), "Each person can be listed once.");
/** `data` beside `files`. */
export const hrPrivateRaiseSchema = z.strictObject({
  kind: z.enum(hrPrivateCaseKinds, "Choose what it is about."),
  /** People in the company it is about. A committee member among them never gets the report. */
  aboutIds,
  /** Anyone else, or a description. */
  aboutText: optional(300),
  happenedOn: optional(120),
  details: required("Say what happened.", 10_000),
  /** They have read HR_PRIVATE_PROMISE and HR_PRIVATE_LIMITS. */
  understood: z.literal(true, "Confirm that you have read who can see this.")
});
export type HrPrivateRaiseInput = z.infer<typeof hrPrivateRaiseSchema>;
/** `data` beside `files`. `internal`: committee only; refused from the person who raised it. */
export const hrPrivateReplySchema = z.strictObject({ text: required("Write a message.", 10_000), internal: z.boolean() });
export type HrPrivateReplyInput = z.infer<typeof hrPrivateReplySchema>;
/**
 * Committee only: the whole list, not a change to it. Whoever is added here loses access at once, in the same transaction, also a member.
 * Leaving out a name with `givenBySender` is refused (409 HR_PRIVATE_STATE). Any other name may come off the list, but that person stays
 * shut out of the report for good.
 */
export const hrPrivateAboutSchema = z.strictObject({ version, aboutIds, aboutText: optional(300) });
export type HrPrivateAboutInput = z.infer<typeof hrPrivateAboutSchema>;
/** Dates the committee sets by hand. inquiryEndedOn starts the dates that count from it. */
export const hrPrivateProgressSchema = z.strictObject({ version, inquiryEndedOn: day.nullable(), done: z.array(z.enum(hrPoshDateKeys)).max(4).refine((all) => uniqueBy(all, (k) => k)) });
export type HrPrivateProgressInput = z.infer<typeof hrPrivateProgressSchema>;
export const hrPrivateCloseSchema = z.strictObject({
  version,
  outcome: z.enum(hrPrivateOutcomes, "Choose the outcome."),
  /** The person who raised it reads this. They do not see the outcome word. */
  message: required("Write a closing message to the person who raised it.", 10_000)
});
export type HrPrivateCloseInput = z.infer<typeof hrPrivateCloseSchema>;
/** For start and resend. */
export const hrPrivateVersionSchema = z.strictObject({ version });
export const hrPrivateReopenSchema = z.strictObject({ version, text: required("Say why it needs to be opened again.", 10_000) });
/** A reader lets a newer member into one report. Nobody who was ever named in it, and not the person who raised it. */
export const hrPrivateLetInSchema = z.strictObject({ version, memberId: id });
/** A POST, so the name typed never stands in a server log. At least 2 characters, at most 10 answers. */
export const hrPrivatePeopleSchema = z.strictObject({ q: z.string().trim().min(2, "Type at least two letters.").max(100) });
/** A member confirms, after speaking to the person, that they are back in control of their sign-in. */
export const hrPrivateUnlockSchema = z.strictObject({ personId: id });

export interface HrPrivateCaseRow {
  id: string;
  /** "PR-7K3QX9": random, so numbers never show how many there are, or that one is missing. */
  code: string;
  kind: HrPrivateCaseKind;
  status: HrPrivateCaseStatus;
  createdAt: string;
  updatedAt: string;
  unread: boolean;
  /** Committee only: the nearest date not done. */
  nextDate: { key: HrPoshDateKey; on: string; overdue: boolean } | null;
}
export interface HrPrivateHome {
  /**
   * Somebody else reset the caller's sign-in, so private pages are shut on this account until a committee member unlocks them. Judged
   * by the reset alone and said to everyone in that state, so it never tells whether the person has a report. `mine` and `desk` are
   * then null. Sending a new report still works.
   */
  locked: boolean;
  /** Reports the caller raised. */
  mine: HrPrivateCaseRow[] | null;
  /** Reports the caller may read as a member. null for anyone else. */
  desk: HrPrivateCaseRow[] | null;
  members: HrCommitteeMember[];
  open: HrPrivateCaseKind[];
  outsideHelp: string;
}

export const hrPrivateEventKinds = ["RAISED", "MESSAGE", "NOTE", "STARTED", "ABOUT_CHANGED", "PROGRESS", "LET_IN", "CLOSED", "REOPENED"] as const;
export type HrPrivateEventKind = (typeof hrPrivateEventKinds)[number];
export interface HrPrivateEventView {
  id: string;
  kind: HrPrivateEventKind;
  at: string;
  by: HrOrgPerson | null;
  text: string | null;
  files: HrCaseFileView[];
}
/** Every opening, written before the content is sent: if it cannot be written, nothing is shown. */
export interface HrPrivateAccessEntry {
  at: string;
  by: HrOrgPerson | null;
  what: "OPENED" | "FILE_OPENED";
}
/** `givenBySender`: the person who raised the report named them, so the committee cannot take this name off the list. */
export interface HrPrivateNamedPerson extends HrOrgPerson {
  givenBySender: boolean;
}
export interface HrPrivateCaseView extends HrPrivateCaseRow {
  version: number;
  /** The caller raised it. Then `about`, `dates`, `accessLog` and `outcome` are null and the timeline has only RAISED, MESSAGE, CLOSED and REOPENED. */
  mine: boolean;
  raisedBy: HrOrgPerson | null;
  details: string;
  happenedOn: string;
  files: HrCaseFileView[];
  about: { people: HrPrivateNamedPerson[]; text: string } | null;
  /** Who can read it now, for both sides. */
  readers: HrOrgPerson[];
  timeline: HrPrivateEventView[];
  /** POSH only. */
  dates: { inquiryEndedOn: string | null; items: Array<{ key: HrPoshDateKey; on: string | null; done: boolean; overdue: boolean }> } | null;
  accessLog: HrPrivateAccessEntry[] | null;
  outcome: HrPrivateOutcome | null;
  closedAt: string | null;
  /** The day it is erased. Set when it closes. */
  keepUntil: string | null;
  /** Active members who cannot read it yet and may be let in. Never says why someone else is missing. */
  mayLetIn: HrCommitteeMember[];
  can: { reply: boolean; note: boolean; start: boolean; about: boolean; progress: boolean; close: boolean; reopen: boolean; letIn: boolean; /** The person who raised it, when nobody on the committee can read it any more. */ resend: boolean };
}
