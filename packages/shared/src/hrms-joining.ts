/**
 * HRMS programme phase 5, Joining: the joiner portal, the joining plan (buddy, first week, 30/60/90 day goals), background checks and
 * staff letters (appointment, confirmation, relieving, experience).
 * Served under /api/hr/joining/* (signed in) and /api/shared/joining/* (the joiner's private link).
 * Plan: docs/superpowers/plans/2026-12-25-hrms-joining.md. "Dn" below names its decisions. Assets: hrms-assets.ts.
 */
import { z } from "zod";
import type { EmploymentTypeKey } from "./hrms.js";
import type { HrDocumentMime, HrDocumentStatus } from "./hrms-documents.js";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrNamed } from "./hrms-positions.js";
import type { HrPreJoinerStatus, HrPreJoinerWithdrawReason } from "./hrms-pre-joiners.js";
import type { HrChecklistOwnerRole } from "./hrms-checklists.js";
import { hrOfferPaySchema, type HrLetterPart, type HrOfferPay } from "./hrms-interviews-offers.js";
import { hrProfileUpdateSchema, hrSensitiveChangeSchema, hrSkillCategories, type HrSkillCategory, type HrAddress, type HrBankDetails, type HrBloodGroup, type HrEmergencyContact, type HrMaritalStatus } from "./hrms-profile.js";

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
/** The row version the caller saw. Another one is 409 HR_JOINING_CHANGED, nothing is written. 0: not saved yet. */
const seen = z.number().int().min(0);

const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[];
const employmentType = z.enum(EMPLOYMENT_TYPES, "Choose an employment type.");

/** Most routes serve a joiner (HrPreJoiner id) and an employee (User id) alike: /joiners/:id/... and /people/:id/... */
export const hrJoiningSubjects = ["joiners", "people"] as const;
export type HrJoiningSubject = (typeof hrJoiningSubjects)[number];

/* ---------- What a joiner fills in ---------- */

export const hrJoinerFields = [
  "legalName",
  "dateOfBirth",
  "parentName",
  "currentAddress",
  "permanentAddress",
  "nationality",
  "maritalStatus",
  "bloodGroup",
  "pan",
  "aadhaarLast4",
  "uan",
  "esiNumber",
  "emergencyContacts",
  "bank"
] as const;
export type HrJoinerField = (typeof hrJoinerFields)[number];
export const HR_JOINER_FIELD_LABELS: Record<HrJoinerField, string> = {
  legalName: "Legal name",
  dateOfBirth: "Date of birth",
  parentName: "Parent's name",
  currentAddress: "Current address",
  permanentAddress: "Permanent address",
  nationality: "Nationality",
  maritalStatus: "Marital status",
  bloodGroup: "Blood group",
  pan: "PAN",
  aadhaarLast4: "Aadhaar (last 4 digits)",
  uan: "UAN",
  esiNumber: "ESI number",
  emergencyContacts: "Emergency contact",
  bank: "Bank account"
};
/** Each step of the page that holds fields, in the order shown. */
export const hrJoinerFieldGroups = ["PERSONAL", "EMERGENCY", "BANK"] as const;
export type HrJoinerFieldGroup = (typeof hrJoinerFieldGroups)[number];
export const HR_JOINER_FIELD_GROUP_LABELS: Record<HrJoinerFieldGroup, string> = { PERSONAL: "Personal details", EMERGENCY: "Emergency contact", BANK: "Bank details" };
export const HR_JOINER_FIELD_GROUP: Record<HrJoinerField, HrJoinerFieldGroup> = {
  legalName: "PERSONAL",
  dateOfBirth: "PERSONAL",
  parentName: "PERSONAL",
  currentAddress: "PERSONAL",
  permanentAddress: "PERSONAL",
  nationality: "PERSONAL",
  maritalStatus: "PERSONAL",
  bloodGroup: "PERSONAL",
  pan: "PERSONAL",
  aadhaarLast4: "PERSONAL",
  uan: "PERSONAL",
  esiNumber: "PERSONAL",
  emergencyContacts: "EMERGENCY",
  bank: "BANK"
};
/** Approved by a second person after conversion (change kind JOINING_DETAILS, D12). Served masked to everyone, the joiner included. */
export const HR_JOINER_SEALED_FIELDS = ["legalName", "dateOfBirth", "pan", "aadhaarLast4", "uan", "esiNumber", "bank"] as const satisfies readonly HrJoinerField[];
export type HrJoinerSealedField = (typeof HR_JOINER_SEALED_FIELDS)[number];

export const hrJoinerFieldNeeds = ["REQUIRED", "OPTIONAL", "OFF"] as const;
export type HrJoinerFieldNeed = (typeof hrJoinerFieldNeeds)[number];
export const HR_JOINER_FIELD_NEED_LABELS: Record<HrJoinerFieldNeed, string> = { REQUIRED: "Required", OPTIONAL: "Optional", OFF: "Do not ask" };

/** Validates through the profile's own rules, so a value accepted here is accepted there. Issues keep their path. */
const viaProfile = <T>(parse: (value: unknown) => z.ZodSafeParseResult<unknown>, pick: (data: unknown) => T) =>
  z.unknown().transform((value, ctx): T => {
    const result = parse(value);
    if (result.success) return pick(result.data);
    for (const issue of result.error.issues) ctx.addIssue({ code: "custom", path: issue.path.slice(1), message: issue.message });
    return z.NEVER;
  });
const sensitive = <T>(field: "legalName" | "dateOfBirth" | "pan" | "aadhaarLast4" | "uan" | "bank") =>
  viaProfile<T>((value) => hrSensitiveChangeSchema.safeParse({ field, value }), (data) => (data as { value: T }).value);
const lowRisk = <T>(field: "currentAddress" | "permanentAddress" | "nationality" | "maritalStatus" | "bloodGroup" | "emergencyContacts") =>
  viaProfile<T>((value) => hrProfileUpdateSchema.safeParse({ [field]: value }), (data) => (data as Record<string, T>)[field]);

/**
 * One save of the page's forms. A field left out keeps its value (a masked one cannot be sent back), null clears it. A field that the
 * joiner's rules do not ask for is 422. Nothing is refused for being incomplete: the page shows what is still missing.
 */
export const hrJoinerDetailsSchema = z
  .strictObject({
    legalName: sensitive<string>("legalName").nullable(),
    dateOfBirth: sensitive<string>("dateOfBirth").nullable(),
    parentName: required("Enter a parent's name.", 120).nullable(),
    currentAddress: lowRisk<HrAddress | null>("currentAddress"),
    permanentAddress: lowRisk<HrAddress | null>("permanentAddress"),
    nationality: lowRisk<string | null>("nationality"),
    maritalStatus: lowRisk<HrMaritalStatus | null>("maritalStatus"),
    bloodGroup: lowRisk<HrBloodGroup | null>("bloodGroup"),
    pan: sensitive<string>("pan").nullable(),
    aadhaarLast4: sensitive<string>("aadhaarLast4").nullable(),
    uan: sensitive<string>("uan").nullable(),
    esiNumber: z.string().trim().regex(/^\d{10}$/, "Enter a valid ESI number: 10 digits.").nullable(),
    emergencyContacts: lowRisk<HrEmergencyContact[]>("emergencyContacts"),
    bank: sensitive<HrBankDetails>("bank").nullable()
  })
  .partial()
  .refine((d) => Object.values(d).some((v) => v !== undefined), "Fill in at least one detail.");
export type HrJoinerDetailsInput = z.infer<typeof hrJoinerDetailsSchema>;

/** What is on file, for the joiner and for HR. */
export interface HrJoinerDetailsView {
  open: {
    parentName: string | null;
    currentAddress: HrAddress | null;
    permanentAddress: HrAddress | null;
    nationality: string | null;
    maritalStatus: HrMaritalStatus | null;
    bloodGroup: HrBloodGroup | null;
    emergencyContacts: HrEmergencyContact[];
  };
  /** null: not given. Never the full value on any route. */
  masked: Record<HrJoinerSealedField, string | null>;
}

/* ---------- The steps ---------- */

export const hrPortalStepKinds = ["OFFER", "PERSONAL", "EMERGENCY", "DOCUMENT", "BANK", "POLICIES"] as const;
export type HrPortalStepKind = (typeof hrPortalStepKinds)[number];
/** CHECKING: a document HR has not looked at yet; it counts as done for the joiner. AGAIN: HR sent it back. */
export const hrPortalStepStates = ["TODO", "AGAIN", "CHECKING", "DONE"] as const;
export type HrPortalStepState = (typeof hrPortalStepStates)[number];
export const HR_PORTAL_STEP_STATE_LABELS: Record<HrPortalStepState, string> = { TODO: "To do", AGAIN: "Needs to be done again", CHECKING: "HR is checking it", DONE: "Done" };
export interface HrPortalStep {
  /** The document type's id for DOCUMENT, else the kind. */
  key: string;
  kind: HrPortalStepKind;
  title: string;
  state: HrPortalStepState;
  required: boolean;
  /** HR's reason, for AGAIN. */
  reason: string | null;
  /** When it was finished or sent. */
  at: string | null;
}
/** "4 of 7 done": required steps only, so an optional one never keeps somebody from finishing. */
export function hrPortalProgress(steps: readonly HrPortalStep[]): { done: number; total: number } {
  const counted = steps.filter((s) => s.required);
  return { done: counted.filter((s) => s.state === "DONE" || s.state === "CHECKING").length, total: counted.length };
}

/** Plain checks by code on every photo (size, sharpness, light), and by AI on certificates only (D21). Hints: they never refuse a file. */
export const hrPhotoHints = ["TOO_SMALL", "BLURRED", "TOO_DARK", "TOO_BRIGHT", "NOT_READABLE", "NAME_DIFFERS"] as const;
export type HrPhotoHint = (typeof hrPhotoHints)[number];
/** The whole text shown. No words of a model or of the file ever reach the page. */
export const HR_PHOTO_HINT_TEXT: Record<HrPhotoHint, string> = {
  TOO_SMALL: "This photo is very small. Take it again from closer, so that the text can be read.",
  BLURRED: "This photo looks blurred. Take it again and hold the phone still.",
  TOO_DARK: "This photo is dark. Take it again in good light.",
  TOO_BRIGHT: "This photo is too bright in places. Take it again without flash.",
  NOT_READABLE: "The text on this photo is hard to read. Take it again in good light.",
  NAME_DIFFERS: "The name on this document looks different from your name here. Check that you chose the right file."
};

/* ---------- The joiner's page (public) ---------- */

/** The link is <workspace>/joining#<token>. The part after # reaches no server log; the page sends it in this header. */
export const HR_JOINING_TOKEN_HEADER = "x-joining-token";
export const HR_JOINING_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Everything one joiner may have on file through the link, replaced files included. */
export const HR_JOINER_FILES_MAX = 40;
export const HR_JOINER_FILES_MAX_MB = 100;

export interface HrPublicJoiningDocument {
  typeId: string;
  title: string;
  /** Shown before the upload, for example that Aadhaar must be masked. */
  notice: string | null;
  required: boolean;
  needsExpiry: boolean;
  maskedCopyOnly: boolean;
  state: HrPortalStepState;
  reason: string | null;
  /** The latest file. It cannot be opened from the link. `id` is only for the check. */
  file: { id: string; mime: HrDocumentMime; sentAt: string; hints: HrPhotoHint[] } | null;
  /** The AI check may be asked for this file. */
  canCheck: boolean;
}
export interface HrPublicJoiningPolicy {
  /** Sent back when it is accepted: a newer version is 409 HR_JOINING_POLICY_CHANGED. */
  versionId: string;
  title: string;
  /** The privacy notice is text; a policy is a file. */
  body: string | null;
  file: { mime: HrDocumentMime; sizeBytes: number } | null;
  /** Opened from this link. A file cannot be accepted before. */
  opened: boolean;
  acceptedAt: string | null;
}
export interface HrFirstWeekItem {
  id: string;
  /** 1 is the joining day. */
  day: number;
  /** YYYY-MM-DD: working days from the joining date. */
  date: string;
  title: string;
  /** Name only. */
  withPerson: string | null;
}
export interface HrOfficeView {
  name: string | null;
  address: string;
  hours: string;
  bring: string;
  contact: string;
}
export interface HrPublicJoining {
  company: string;
  accent: string | null;
  firstName: string;
  designation: string | null;
  joiningDate: string;
  managerName: string | null;
  buddyName: string | null;
  linkExpiresOn: string;
  steps: HrPortalStep[];
  fields: Array<{ key: HrJoinerField; group: HrJoinerFieldGroup; required: boolean }>;
  details: HrJoinerDetailsView;
  documents: HrPublicJoiningDocument[];
  /** The privacy notice first. */
  policies: HrPublicJoiningPolicy[];
  firstWeek: HrFirstWeekItem[];
  office: HrOfficeView | null;
  questions: Array<{ id: string; text: string; askedAt: string; answer: string | null; answeredAt: string | null }>;
  /** Titles of the guides an answer can come from. Empty: the AI answer is off, only HR can be asked. */
  askFrom: string[];
  /** They told HR through this page that they cannot join. */
  cannotJoinAt: string | null;
}

/** The `data` text beside the one `file` of POST /documents. A later file for the same type replaces an earlier one. */
export const hrPublicJoiningDocumentSchema = z.strictObject({
  typeId: id,
  expiresOn: day.nullable(),
  maskedCopyConfirmed: z.boolean()
});
export type HrPublicJoiningDocumentInput = z.infer<typeof hrPublicJoiningDocumentSchema>;
export const hrPublicJoiningAcceptSchema = z.strictObject({ agree: z.literal(true, "Confirm that you have read this.") });
export const HR_JOINER_QUESTIONS_MAX = 30;
export const hrPublicJoiningQuestionSchema = z.strictObject({ text: required("Write your question.", 1000) });
/** Tells HR. It changes nothing by itself: HR withdraws the joiner. */
export const hrPublicCannotJoinSchema = z.strictObject({ note: optional(500), confirm: z.literal(true, "Confirm that you cannot join.") });
/** Not stored. */
export const hrPublicJoiningAskSchema = z.strictObject({ text: required("Write your question.", 300) });
/** `answer` null: the guides do not say, so the page offers to ask HR. `quote` stands word for word in the guide. */
export interface HrJoiningAnswer {
  answer: string | null;
  source: { title: string; quote: string } | null;
}

/* ---------- HR's side of the portal ---------- */

/** NONE: never sent. ENDED: HR ended it, or the joiner joined or withdrew. */
export const hrJoinerLinkStates = ["NONE", "OPEN", "EXPIRED", "ENDED"] as const;
export type HrJoinerLinkState = (typeof hrJoinerLinkStates)[number];
export const HR_JOINER_LINK_STATE_LABELS: Record<HrJoinerLinkState, string> = { NONE: "Not sent", OPEN: "Open", EXPIRED: "Expired", ENDED: "Ended" };

export interface HrJoinerQuestionView {
  id: string;
  joiner: { id: string; name: string };
  text: string;
  askedAt: string;
  answer: string | null;
  answeredAt: string | null;
  answeredBy: HrOrgPerson | null;
}
export interface HrJoinerPortalView {
  joiner: { id: string; name: string; status: HrPreJoinerStatus; userId: string | null };
  link: { state: HrJoinerLinkState; sentAt: string | null; expiresOn: string | null; openedAt: string | null; /** Since when HR has ended the access: no email goes to the joiner until HR sends a new link. */ accessEndedAt: string | null; /** Whether the last mail left. */ mailed: boolean | null };
  steps: HrPortalStep[];
  /** null for a reader without hr:manage: then `given` still says which fields are filled in. */
  details: HrJoinerDetailsView | null;
  given: HrJoinerField[];
  /** After conversion: what happened to the sealed details (D12). NONE: there were none. */
  detailsApproval: "NONE" | "NOT_YET" | "WAITING" | "APPROVED" | "REJECTED";
  documents: Array<{ id: string; typeName: string; status: HrDocumentStatus; hints: HrPhotoHint[] }>;
  questions: HrJoinerQuestionView[];
  cannotJoin: { at: string; note: string } | null;
  /** Why no link can be sent, in one sentence. null: it can. */
  sendProblem: string | null;
  can: { send: boolean; end: boolean; sendBack: boolean; answer: boolean };
}
/** `endOthers`: links mailed before stop at once. Off: they run on to their own last day. */
export const hrJoinerLinkSchema = z.strictObject({ endOthers: z.boolean() });
/** Asks for one part of the details again: it is emptied, and the reason is shown on the page (never in the email). */
export const hrJoinerSendBackSchema = z.strictObject({ fields: z.array(z.enum(hrJoinerFields)).min(1, "Choose what to ask for again.").max(hrJoinerFields.length), reason: required("Say what is wrong.", 300) });
export type HrJoinerSendBackInput = z.infer<typeof hrJoinerSendBackSchema>;
export const hrJoinerAnswerSchema = z.strictObject({ answer: required("Write an answer.", 2000) });
export const HR_JOINER_QUESTION_PAGE_SIZE = 50;
export interface HrJoinerQuestionList {
  items: HrJoinerQuestionView[];
  total: number;
  page: number;
}

/* ---------- The joining plan ---------- */

export const hrGoalDays = [30, 60, 90] as const;
export type HrGoalDay = (typeof hrGoalDays)[number];
export const HR_FIRST_WEEK_MAX = 15;
export const HR_JOINING_GOALS_MAX = 12;
const weekDay = z.number().int().min(1, "Choose day 1 to 5.").max(5, "Choose day 1 to 5.");
const goalDay = z.literal([30, 60, 90], "Choose 30, 60 or 90 days.");

export const hrJoiningPlanSchema = z.strictObject({
  seen,
  /** An active person other than the joiner. */
  buddyId: id.nullable(),
  firstWeek: z
    .array(z.strictObject({ id: itemId, day: weekDay, title: required("Say what happens.", 120), withPersonId: id.nullable() }))
    .max(HR_FIRST_WEEK_MAX, "Use 15 lines or fewer.")
    .refine((all) => uniqueBy(all, (i) => i.id)),
  /** Plain targets for the first months, not a rated goal sheet (phase 6). A goal that is done keeps its text. */
  goals: z
    .array(z.strictObject({ id: itemId, dueDay: goalDay, title: required("Write the goal.", 200) }))
    .max(HR_JOINING_GOALS_MAX, "Use 12 goals or fewer.")
    .refine((all) => uniqueBy(all, (g) => g.id))
});
export type HrJoiningPlanInput = z.infer<typeof hrJoiningPlanSchema>;
export const hrJoiningGoalDoneSchema = z.strictObject({ seen, done: z.boolean() });
export interface HrJoiningGoalView {
  id: string;
  dueDay: HrGoalDay;
  dueOn: string;
  title: string;
  doneAt: string | null;
  doneBy: HrOrgPerson | null;
  overdue: boolean;
}
export interface HrJoiningPlanView {
  seen: number;
  person: { name: string; joiningDate: string; designation: string | null };
  manager: HrOrgPerson | null;
  buddy: HrOrgPerson | null;
  firstWeek: Array<HrFirstWeekItem & { withPersonId: string | null }>;
  /** null for the buddy, who sees the first week only. */
  goals: HrJoiningGoalView[] | null;
  can: { edit: boolean; markGoals: boolean };
}
/** "My joiners": people I manage or am buddy to, joining soon or joined in the last 100 days. No contact details. */
export interface HrMyJoiners {
  items: Array<{ subject: HrJoiningSubject; id: string; name: string; designation: string | null; joiningDate: string; role: "MANAGER" | "BUDDY"; planReady: boolean; goalsOpen: number }>;
}

/* ---------- Checklist actions ---------- */

/** A checklist task that opens a part of this phase, and is ticked off by the system when that part is done (D14). */
export const hrChecklistActions = ["DETAILS", "POLICIES", "ASSETS", "ASSETS_BACK", "BUDDY", "FIRST_WEEK", "GOALS", "APPOINTMENT_LETTER", "BACKGROUND_CHECK", "HANDOVER", "CLEARANCE", "EXIT_LETTERS"] as const;
export type HrChecklistAction = (typeof hrChecklistActions)[number];
export const HR_CHECKLIST_ACTION_LABELS: Record<HrChecklistAction, string> = {
  DETAILS: "Fill in bank and emergency contact details",
  POLICIES: "Read the policies",
  ASSETS: "Issue equipment",
  ASSETS_BACK: "Take equipment back",
  BUDDY: "Choose a buddy",
  FIRST_WEEK: "Plan the first week",
  GOALS: "Set 30, 60 and 90 day goals",
  APPOINTMENT_LETTER: "Issue the appointment letter",
  BACKGROUND_CHECK: "Finish the background check",
  HANDOVER: "Hand over the work",
  CLEARANCE: "Get every area cleared",
  EXIT_LETTERS: "Issue the relieving letter"
};
/** Which kind of checklist may hold it. */
export const HR_CHECKLIST_ACTION_KIND: Record<HrChecklistAction, "ONBOARDING" | "OFFBOARDING"> = {
  DETAILS: "ONBOARDING",
  POLICIES: "ONBOARDING",
  ASSETS: "ONBOARDING",
  ASSETS_BACK: "OFFBOARDING",
  BUDDY: "ONBOARDING",
  FIRST_WEEK: "ONBOARDING",
  GOALS: "ONBOARDING",
  APPOINTMENT_LETTER: "ONBOARDING",
  BACKGROUND_CHECK: "ONBOARDING",
  HANDOVER: "OFFBOARDING",
  CLEARANCE: "OFFBOARDING",
  EXIT_LETTERS: "OFFBOARDING"
};

/* ---------- Background check ---------- */

export const hrBackgroundStatuses = ["NOT_STARTED", "IN_PROGRESS", "CLEAR", "CONCERN", "NOT_NEEDED"] as const;
export type HrBackgroundStatus = (typeof hrBackgroundStatuses)[number];
export const HR_BACKGROUND_STATUS_LABELS: Record<HrBackgroundStatus, string> = {
  NOT_STARTED: "Not started",
  IN_PROGRESS: "In progress",
  CLEAR: "Finished, no concerns",
  CONCERN: "Finished, needs a decision",
  NOT_NEEDED: "Not needed"
};
export const hrBackgroundCheckSchema = z
  .strictObject({
    seen,
    status: z.enum(hrBackgroundStatuses, "Choose a status."),
    /** Who does the check. */
    provider: optional(120),
    /** The person agreed to it. Needed to start one. */
    agreed: z.boolean(),
    /** For HR only, stored encrypted. */
    note: optional(1000)
  })
  .refine((c) => c.agreed || c.status === "NOT_STARTED" || c.status === "NOT_NEEDED", { path: ["agreed"], message: "Confirm that the person agreed to the check." });
export type HrBackgroundCheckInput = z.infer<typeof hrBackgroundCheckSchema>;
export interface HrBackgroundCheckView extends Omit<HrBackgroundCheckInput, "seen"> {
  seen: number;
  /** The report, opened through /api/hr/documents/:id. The person does not see it on their own page. */
  report: { documentId: string; uploadedAt: string } | null;
  updatedAt: string | null;
  updatedBy: HrOrgPerson | null;
  /** `see` false: the reader may only know that a check is kept, and every other field is empty. */
  can: { see: boolean; edit: boolean };
}

/* ---------- Staff letters ---------- */

export const hrStaffLetterKinds = ["APPOINTMENT", "CONFIRMATION", "RELIEVING", "EXPERIENCE"] as const;
export type HrStaffLetterKind = (typeof hrStaffLetterKinds)[number];
export const HR_STAFF_LETTER_KIND_LABELS: Record<HrStaffLetterKind, string> = {
  APPOINTMENT: "Appointment letter",
  CONFIRMATION: "Confirmation letter",
  RELIEVING: "Relieving letter",
  EXPERIENCE: "Experience letter"
};
/** Kinds that can be made now. The others have templates already; phase 8 adds them here, with nothing else to change. */
export const HR_STAFF_LETTER_KINDS_OPEN: readonly HrStaffLetterKind[] = ["APPOINTMENT", "CONFIRMATION", "RELIEVING", "EXPERIENCE"];

/** The whole list. There is none for a PAN, an Aadhaar or a bank account: those never go into a letter. */
export const hrStaffLetterPlaceholders = [
  "personName",
  "parentName",
  "personAddress",
  "employeeCode",
  "companyName",
  "companyAddress",
  "labourId",
  "letterCode",
  "letterDate",
  "designation",
  "department",
  "grade",
  "skillCategory",
  "site",
  "managerName",
  "employmentType",
  "joiningDate",
  "contractEndDate",
  "noticeDays",
  "totalPay",
  "payTable",
  "confirmedOn",
  "lastWorkingDay",
  "senderName",
  "senderTitle"
] as const;
export type HrStaffLetterPlaceholder = (typeof hrStaffLetterPlaceholders)[number];
export const HR_STAFF_LETTER_PLACEHOLDER_LABELS: Record<HrStaffLetterPlaceholder, string> = {
  personName: "Person's name",
  parentName: "Parent's name",
  personAddress: "Person's address",
  employeeCode: "Employee code",
  companyName: "Company name",
  companyAddress: "Company address",
  labourId: "Labour Identification Number of the company",
  letterCode: "Letter number",
  letterDate: "Date of the letter",
  designation: "Designation",
  department: "Department",
  grade: "Grade",
  skillCategory: "Skill category",
  site: "Site",
  managerName: "Manager's name",
  employmentType: "Employment type",
  joiningDate: "Joining date",
  contractEndDate: "Contract end date",
  noticeDays: "Notice period in days",
  totalPay: "Total pay for the year",
  payTable: "Table of pay",
  confirmedOn: "Day of confirmation",
  lastWorkingDay: "Last working day",
  senderName: "Name of the person issuing it",
  senderTitle: "Designation of the person issuing it"
};
const LEAVING: readonly HrStaffLetterPlaceholder[] = ["lastWorkingDay"];
const PAY: readonly HrStaffLetterPlaceholder[] = ["totalPay", "payTable"];
/** Placeholders that make no sense in a kind: refused in its templates. */
export const HR_STAFF_LETTER_NOT_ALLOWED: Record<HrStaffLetterKind, readonly HrStaffLetterPlaceholder[]> = {
  APPOINTMENT: ["confirmedOn", ...LEAVING],
  CONFIRMATION: LEAVING,
  RELIEVING: PAY,
  EXPERIENCE: PAY
};
export const HR_STAFF_LETTER_REQUIRED: Record<HrStaffLetterKind, readonly HrStaffLetterPlaceholder[]> = {
  APPOINTMENT: ["personName", "designation", "joiningDate"],
  CONFIRMATION: ["personName", "confirmedOn"],
  RELIEVING: ["personName", "lastWorkingDay"],
  EXPERIENCE: ["personName", "designation", "joiningDate", "lastWorkingDay"]
};

const LETTER_PLACEHOLDER = /\{\{\s*([A-Za-z]+)\s*\}\}/g;
const isStaffPlaceholder = (name: string): name is HrStaffLetterPlaceholder => (hrStaffLetterPlaceholders as readonly string[]).includes(name);
/** One plain sentence, or null when the text can be used for this kind of letter. */
export function hrStaffLetterProblem(kind: HrStaffLetterKind, body: string): string | null {
  const names = [...body.matchAll(LETTER_PLACEHOLDER)].map((m) => m[1]);
  const unknown = names.find((n) => !isStaffPlaceholder(n));
  if (unknown !== undefined) return `{{${unknown}}} is not in the list of placeholders.`;
  if (/\{\{|\}\}/.test(body.replace(LETTER_PLACEHOLDER, ""))) return "A placeholder is not complete. Write it as {{designation}}.";
  const wrong = HR_STAFF_LETTER_NOT_ALLOWED[kind].find((n) => names.includes(n));
  if (wrong !== undefined) return `{{${wrong}}} cannot be used in this kind of letter.`;
  const missing = HR_STAFF_LETTER_REQUIRED[kind].find((n) => !names.includes(n));
  return missing === undefined ? null : `Add {{${missing}}} to the letter.`;
}
export const hrStaffLetterUsesPay = (body: string) => [...body.matchAll(LETTER_PLACEHOLDER)].some((m) => m[1] === "totalPay" || m[1] === "payTable");

export type HrStaffLetterValues = Partial<Record<Exclude<HrStaffLetterPlaceholder, "payTable">, string>>;
/** "[[Your employee code was {{employeeCode}}.]]": left out as a whole when one of its values is not known. */
const OPTIONAL_PART = /\[\[((?:(?!\[\[|\]\])[\s\S])*)\]\]/g;
function withoutEmptyParts(body: string, values: HrStaffLetterValues): string {
  const known = (name: string) => !isStaffPlaceholder(name) || name === "payTable" || Boolean(values[name]);
  const kept = body.replace(OPTIONAL_PART, (_, part: string) => ([...part.matchAll(LETTER_PLACEHOLDER)].every((m) => known(m[1])) ? part : ""));
  // A part that went leaves no space at the edge of a line and no empty paragraph.
  const tidy = () => kept.split("\n").map((line) => line.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return kept === body ? body : tidy();
}
/** As phase 4's fillHrLetter, for this list: one pass, braces inside a value stay text. The parts render and print the same way. */
export function fillHrStaffLetter(text: string, values: HrStaffLetterValues): { parts: HrLetterPart[]; missing: HrStaffLetterPlaceholder[] } {
  return fillParts(withoutEmptyParts(text, values), values);
}
function fillParts(body: string, values: HrStaffLetterValues): { parts: HrLetterPart[]; missing: HrStaffLetterPlaceholder[] } {
  const parts: HrLetterPart[] = [];
  const missing = new Set<HrStaffLetterPlaceholder>();
  const text = (value: string, filled: boolean) => {
    if (value !== "") parts.push({ kind: "TEXT", text: value, filled });
  };
  let at = 0;
  for (const match of body.matchAll(LETTER_PLACEHOLDER)) {
    const name = match[1];
    text(body.slice(at, match.index), false);
    at = match.index + match[0].length;
    if (name === "payTable") {
      parts.push({ kind: "PAY_TABLE" });
      continue;
    }
    const value = isStaffPlaceholder(name) && name !== "payTable" ? values[name] : undefined;
    if (value) text(value, true);
    else {
      if (isStaffPlaceholder(name)) missing.add(name);
      text(match[0], false);
    }
  }
  text(body.slice(at), false);
  return { parts, missing: [...missing] };
}

export const HR_SKILL_CATEGORY_LABELS: Record<HrSkillCategory, string> = { UNSKILLED: "Unskilled", SEMI_SKILLED: "Semi-skilled", SKILLED: "Skilled", HIGHLY_SKILLED: "Highly skilled" };

export const HR_STAFF_LETTER_MAX = 12_000;
const letterText = required("Write the letter.", HR_STAFF_LETTER_MAX);
const letterFields = {
  /** Letters of the Latin alphabet, as in an offer: the PDF has no others. */
  personName: z.string().trim().min(2, "Enter the person's name as it should appear in the letter.").max(120, "Keep this to 120 characters or fewer."),
  /** The template's text, copied, with its placeholders. */
  body: letterText,
  letterDate: day,
  skillCategory: z.enum(hrSkillCategories).nullable(),
  contractEndsOn: day.nullable(),
  /** CONFIRMATION. Suggested: the day the probation review confirmed them. */
  confirmedOn: day.nullable(),
  /** Needed when the text uses it. Left out by someone who may not see pay: what is stored stays. */
  pay: hrOfferPaySchema.nullable().optional()
};
const checkLetter = (l: { kind: HrStaffLetterKind; body: string }, ctx: z.RefinementCtx) => {
  const problem = hrStaffLetterProblem(l.kind, l.body);
  if (problem !== null) ctx.addIssue({ code: "custom", path: ["body"], message: problem });
};
export const hrStaffLetterCreateSchema = z.strictObject({ kind: z.enum(hrStaffLetterKinds, "Choose a kind of letter."), ...letterFields }).superRefine(checkLetter);
export type HrStaffLetterCreateInput = z.infer<typeof hrStaffLetterCreateSchema>;
/** The kind never changes; the server checks the text against it. */
export const hrStaffLetterUpdateSchema = z.strictObject({ seen, ...letterFields });
export type HrStaffLetterUpdateInput = z.infer<typeof hrStaffLetterUpdateSchema>;
/** issue, revise and delete. */
export const hrStaffLetterSeenSchema = z.strictObject({ seen });

/** ISSUED is frozen. Revising one makes a DRAFT with the next version; the issued one counts until that is issued. */
export const hrStaffLetterStatuses = ["DRAFT", "ISSUED", "REPLACED"] as const;
export type HrStaffLetterStatus = (typeof hrStaffLetterStatuses)[number];
export const HR_STAFF_LETTER_STATUS_LABELS: Record<HrStaffLetterStatus, string> = { DRAFT: "Draft", ISSUED: "Issued", REPLACED: "Replaced by a newer one" };
export interface HrStaffLetterRow {
  id: string;
  code: string;
  kind: HrStaffLetterKind;
  status: HrStaffLetterStatus;
  version: number;
  letterDate: string;
  issuedAt: string | null;
  issuedBy: HrOrgPerson | null;
  /** Its PDF is with the person's documents. false: issued, and the worker is still trying to file it. */
  filed: boolean;
}
export interface HrStaffLetterView extends HrStaffLetterRow {
  seen: number;
  personName: string;
  /** null once frozen, and for a reader who may not see the pay it holds. */
  body: string | null;
  skillCategory: HrSkillCategory | null;
  contractEndsOn: string | null;
  confirmedOn: string | null;
  usesPay: boolean;
  /** null: no pay, or the reader may not see it. */
  pay: HrOfferPay | null;
  /** The filled letter. null for a reader who may not see the pay it holds. */
  parts: HrLetterPart[] | null;
  /** Placeholders without a value: it cannot be issued. */
  missing: HrStaffLetterPlaceholder[];
  can: { edit: boolean; issue: boolean; revise: boolean; remove: boolean; download: boolean; seePay: boolean };
}
export interface HrStaffLetterList {
  /** Newest first. */
  items: HrStaffLetterRow[];
  /** What a new letter starts with. `pay`: the accepted offer's, for a reader who may see it. */
  options: {
    kinds: HrStaffLetterKind[];
    templates: Array<{ id: string; kind: HrStaffLetterKind; name: string; body: string }>;
    suggested: { personName: string; skillCategory: HrSkillCategory | null; contractEndsOn: string | null; confirmedOn: string | null; pay: HrOfferPay | null };
  };
  /** `seePay`: without it a new letter cannot hold pay (403 HR_LETTER_PAY). */
  can: { create: boolean; seePay: boolean };
}

/* ---------- Settings (saved by a super admin) ---------- */

export const HR_JOINER_LINK_DAYS = { min: 1, max: 90, default: 30 } as const;
export const HR_JOINER_REMIND_DAYS = { min: 0, max: 30, default: 5 } as const;
export const HR_JOINING_GUIDES_MAX = 20;
export const HR_JOINING_GUIDE_MAX = 8000;

const need = z.enum(hrJoinerFieldNeeds, "Choose whether this is asked for.");
const fieldNeeds = z.record(z.enum(hrJoinerFields), need);
const joinerRules = z.strictObject({
  fields: fieldNeeds,
  /** Types a joiner may upload, never health types or types only HR uploads: 422 HR_JOINING_INVALID. */
  documents: z
    .array(z.strictObject({ typeId: id, required: z.boolean() }))
    .max(15, "Ask for 15 documents or fewer.")
    .refine((all) => uniqueBy(all, (d) => d.typeId), "Each document can be listed once.")
});
export type HrJoinerRules = z.infer<typeof joinerRules>;

const letterTemplate = z.strictObject({ id: itemId, kind: z.enum(hrStaffLetterKinds), name: required("Name the template.", 60), body: letterText }).superRefine(checkLetter);

export const hrJoiningSettingsInputSchema = z.strictObject({
  /** The version the form was loaded with: a save over somebody else's is 409 HR_JOINING_SETTINGS_CHANGED. */
  version: z.number().int().min(0),
  /** The joiner portal. Off: every link answers 404; nothing is deleted. */
  portalEnabled: z.boolean(),
  /** Mail the link when an offer is accepted. Off: HR sends it. */
  sendAfterOffer: z.boolean(),
  linkDays: z.number().int().min(HR_JOINER_LINK_DAYS.min, "Enter 1 to 90 days.").max(HR_JOINER_LINK_DAYS.max, "Enter 1 to 90 days."),
  /** One reminder this many days before the joining date, if something required is missing. 0 = never. */
  remindDaysBefore: z.number().int().min(HR_JOINER_REMIND_DAYS.min, "Enter 0 to 30 days.").max(HR_JOINER_REMIND_DAYS.max, "Enter 0 to 30 days."),
  rules: z.record(employmentType, joinerRules),
  /** Ask joiners to read the policies and the privacy notice that will apply to them. */
  askPolicies: z.boolean(),
  /** Copied into a new plan. `who` becomes the person's own manager or buddy. */
  firstWeek: z
    .array(z.strictObject({ id: itemId, day: weekDay, title: required("Say what happens.", 120), who: z.enum(["MANAGER", "BUDDY"]).nullable() }))
    .max(HR_FIRST_WEEK_MAX, "Use 15 lines or fewer.")
    .refine((all) => uniqueBy(all, (i) => i.id)),
  goals: z
    .array(z.strictObject({ id: itemId, dueDay: goalDay, title: required("Write the goal.", 200) }))
    .max(HR_JOINING_GOALS_MAX, "Use 12 goals or fewer.")
    .refine((all) => uniqueBy(all, (g) => g.id)),
  /** One for everybody (siteId null), and one a site where it differs. */
  offices: z
    .array(z.strictObject({ siteId: id.nullable(), address: optional(400), hours: optional(200), bring: optional(500), /** Shown to joiners. */ contact: optional(200) }))
    .max(51)
    .refine((all) => uniqueBy(all, (o) => o.siteId ?? ""), "Each site can be listed once."),
  /** Plain text. The only thing an AI answer may come from, beside the office information. */
  guides: z
    .array(z.strictObject({ id: itemId, title: required("Name the guide.", 80), body: required("Write the guide.", HR_JOINING_GUIDE_MAX) }))
    .max(HR_JOINING_GUIDES_MAX, "Use 20 guides or fewer.")
    .refine((all) => uniqueBy(all, (g) => g.id) && uniqueBy(all, (g) => nameKey(g.title)), "Each guide needs its own name."),
  /** For letters. */
  companyAddress: optional(400),
  labourId: optional(40),
  letterTemplates: z
    .array(letterTemplate)
    .max(30, "Use 30 templates or fewer.")
    .refine((all) => uniqueBy(all, (t) => t.id) && uniqueBy(all, (t) => `${t.kind} ${nameKey(t.name)}`), "Each template needs its own name.")
    .refine((all) => hrStaffLetterKinds.every((k) => all.some((t) => t.kind === k)), "Keep at least one template for each kind of letter.")
});
export type HrJoiningSettingsInput = z.infer<typeof hrJoiningSettingsInputSchema>;
export interface HrJoiningSettingsView extends HrJoiningSettingsInput {
  documentTypes: Array<{ id: string; name: string; maskedCopyOnly: boolean }>;
  sites: HrNamed[];
  /** What is not ready, as plain sentences: no encryption keys, documents off, no privacy notice published. */
  problems: string[];
  /** The AI photo check: NO_IMAGE_MODEL means that the model in use could not read a test image. */
  photoCheck: "OFF" | "NO_IMAGE_MODEL" | "ON";
  aiAnswers: boolean;
}

const needs = (asRequired: readonly HrJoinerField[], off: readonly HrJoinerField[]): Record<HrJoinerField, HrJoinerFieldNeed> => {
  const need = (f: HrJoinerField): HrJoinerFieldNeed => {
    if (asRequired.includes(f)) return "REQUIRED";
    return off.includes(f) ? "OFF" : "OPTIONAL";
  };
  return Object.fromEntries(hrJoinerFields.map((f): [HrJoinerField, HrJoinerFieldNeed] => [f, need(f)])) as Record<HrJoinerField, HrJoinerFieldNeed>;
};
const STAFF_FIELDS = needs(["legalName", "dateOfBirth", "currentAddress", "pan", "emergencyContacts", "bank"], ["bloodGroup"]);
const SHORT_FIELDS = needs(["legalName", "dateOfBirth", "currentAddress", "emergencyContacts", "bank"], ["bloodGroup", "uan", "esiNumber"]);
export const HR_DEFAULT_JOINER_FIELDS: Record<EmploymentTypeKey, Record<HrJoinerField, HrJoinerFieldNeed>> = { FULL_TIME: STAFF_FIELDS, PART_TIME: STAFF_FIELDS, CONTRACT: SHORT_FIELDS, INTERN: SHORT_FIELDS };
/** By the seeded types' codes; the server turns them into ids and leaves out one that was archived. */
export const HR_DEFAULT_JOINER_DOCUMENTS: Record<EmploymentTypeKey, ReadonlyArray<{ code: string; required: boolean }>> = {
  FULL_TIME: [{ code: "PAN_CARD", required: true }, { code: "ADDRESS_PROOF", required: true }, { code: "DEGREE_CERTIFICATE", required: true }, { code: "AADHAAR_MASKED", required: false }, { code: "RELIEVING_LETTER", required: false }],
  PART_TIME: [{ code: "PAN_CARD", required: true }, { code: "ADDRESS_PROOF", required: true }, { code: "DEGREE_CERTIFICATE", required: false }],
  CONTRACT: [{ code: "PAN_CARD", required: true }, { code: "ADDRESS_PROOF", required: true }],
  INTERN: [{ code: "ADDRESS_PROOF", required: true }, { code: "DEGREE_CERTIFICATE", required: false }]
};
const SIGNED = "For {{companyName}}\n{{senderName}}\n{{senderTitle}}";
const OPENING = "{{letterCode}}\n{{letterDate}}";
/** Starting points. The page says that counsel should confirm what an appointment letter must state where the company works. */
export const HR_DEFAULT_LETTER_TEMPLATES: HrJoiningSettingsInput["letterTemplates"] = [
  {
    id: "appointment",
    kind: "APPOINTMENT",
    name: "Standard appointment letter",
    body: [
      "{{letterCode}}\n{{letterDate}}",
      "Dear {{personName}},",
      "We are pleased to appoint you as {{designation}} at {{companyName}}, from {{joiningDate}}. Your employment is {{employmentType}}, and you report to {{managerName}}.",
      "Your total pay for the year is {{totalPay}}, made up as follows:",
      "{{payTable}}",
      "The notice period is {{noticeDays}} days on either side. The policies of the company apply to you as they are published from time to time.",
      "We are glad that you are joining us.",
      SIGNED
    ].join("\n\n")
  },
  {
    id: "confirmation",
    kind: "CONFIRMATION",
    name: "Standard confirmation letter",
    body: ["{{letterCode}}\n{{letterDate}}", "Dear {{personName}},", "You have completed your probation. We confirm your employment as {{designation}} at {{companyName}} from {{confirmedOn}}.", "Your other terms stay the same. Thank you for your work so far.", SIGNED].join("\n\n")
  },
  {
    id: "relieving",
    kind: "RELIEVING",
    name: "Standard relieving letter",
    body: [
      OPENING,
      "Dear {{personName}},",
      "This confirms that you are relieved from your role of {{designation}} at {{companyName}} at the close of work on {{lastWorkingDay}}.",
      "[[You joined us on {{joiningDate}}.]] [[Your employee code was {{employeeCode}}.]]",
      "We thank you for your work and wish you well.",
      SIGNED
    ].join("\n\n")
  },
  {
    id: "experience",
    kind: "EXPERIENCE",
    name: "Standard experience letter",
    body: [
      OPENING,
      "To whom it may concern,",
      "This is to confirm that {{personName}}[[ (employee code {{employeeCode}})]] worked with {{companyName}} from {{joiningDate}} to {{lastWorkingDay}}.",
      "The last role held was {{designation}}[[ in the {{department}} department]].",
      "We wish them well.",
      SIGNED
    ].join("\n\n")
  }
];
/** The first wording of two of them, by id. A workspace that never changed it reads the present one. */
const FIRST_LETTER_BODIES: Readonly<Record<string, string>> = {
  relieving: [OPENING, "Dear {{personName}},", "You worked at {{companyName}} as {{designation}}. You are relieved of your duties from the end of {{lastWorkingDay}}, your last working day.", "We wish you well.", SIGNED].join("\n\n"),
  experience: [OPENING, "To whom it may concern,", "{{personName}} worked at {{companyName}} from {{joiningDate}} to {{lastWorkingDay}}. The last designation held was {{designation}}.", "We wish them well.", SIGNED].join("\n\n")
};
/** Pure: a stored template that is, letter for letter, a default of before reads as the default of now. One that somebody changed stays. */
export function hrPresentLetterTemplates(stored: HrJoiningSettingsInput["letterTemplates"]): HrJoiningSettingsInput["letterTemplates"] {
  return stored.map((t) => {
    const now = HR_DEFAULT_LETTER_TEMPLATES.find((d) => d.id === t.id && d.kind === t.kind && d.name === t.name);
    return now && FIRST_LETTER_BODIES[t.id] === t.body ? now : t;
  });
}
/** `rules.documents` is filled in by the server from HR_DEFAULT_JOINER_DOCUMENTS. */
export const HR_DEFAULT_JOINING_SETTINGS: Readonly<HrJoiningSettingsInput> = {
  version: 0,
  portalEnabled: false,
  sendAfterOffer: true,
  linkDays: HR_JOINER_LINK_DAYS.default,
  remindDaysBefore: HR_JOINER_REMIND_DAYS.default,
  rules: {
    FULL_TIME: { fields: HR_DEFAULT_JOINER_FIELDS.FULL_TIME, documents: [] },
    PART_TIME: { fields: HR_DEFAULT_JOINER_FIELDS.PART_TIME, documents: [] },
    CONTRACT: { fields: HR_DEFAULT_JOINER_FIELDS.CONTRACT, documents: [] },
    INTERN: { fields: HR_DEFAULT_JOINER_FIELDS.INTERN, documents: [] }
  },
  askPolicies: true,
  firstWeek: [
    { id: "manager", day: 1, title: "Meet your manager", who: "MANAGER" },
    { id: "setup", day: 2, title: "Set up your tools with your buddy", who: "BUDDY" },
    { id: "hr", day: 5, title: "First check-in with HR", who: null }
  ],
  goals: [
    { id: "g30", dueDay: 30, title: "Knows the team, the tools and the main process" },
    { id: "g60", dueDay: 60, title: "Handles everyday work with little help" },
    { id: "g90", dueDay: 90, title: "Owns a piece of work from start to finish" }
  ],
  offices: [],
  guides: [],
  companyAddress: "",
  labourId: "",
  letterTemplates: HR_DEFAULT_LETTER_TEMPLATES
};

/* ---------- Numbers ---------- */

/** On the Onboarding page (hr:view). Joining this month: planned in it, accepted or joined, the workspace's month. */
export interface HrJoiningNumbers {
  joiningThisMonth: number;
  joinedThisMonth: number;
  /** Open joining checklists: tasks done and all tasks. The page shows the percentage. */
  checklist: { done: number; total: number };
  overdueByOwner: Array<{ owner: HrChecklistOwnerRole; tasks: number }>;
  documents: { toCheck: number; missing: number };
  /** Withdrawn in the last 90 days after accepting, and how many accepted in that time. */
  dropOuts: { count: number; accepted: number; byReason: Array<{ reason: HrPreJoinerWithdrawReason; count: number }> };
  questionsWaiting: number;
}
