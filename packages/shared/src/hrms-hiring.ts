/**
 * HRMS programme phase 3, Hiring core: jobs, candidates, the pipeline, referrals, the careers page and their settings.
 * Served under /api/hr/hiring/* (signed in) and /api/shared/careers/* (public).
 * Plan: docs/superpowers/plans/2026-12-25-hrms-hiring.md.
 */
import { z } from "zod";
import type { EmploymentTypeKey } from "./hrms.js";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrNamed } from "./hrms-positions.js";
import type { HrCardStep, HrInterviewOfferNumbers } from "./hrms-interviews-offers.js";

const id = z.string().min(1).max(191);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
/** Ids of settings items (pipelines, stages, reasons, sources, questions): made by the browser for a new one, never changed afterwards. */
const itemId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
const nameKey = (text: string) => text.trim().toLocaleLowerCase("en");

/* ---------- Settings (saved by a super admin) ---------- */

/** What a stage means. Names are the workspace's own; numbers and later phases read the kind. */
export const hrStageKinds = ["APPLIED", "SCREENING", "INTERVIEW", "OFFER", "HIRED"] as const;
export type HrStageKind = (typeof hrStageKinds)[number];

export const hrPipelineStageSchema = z.strictObject({
  id: itemId,
  name: required("Name the stage.", 40),
  kind: z.enum(hrStageKinds),
  /** After this many days in the stage, the candidate counts as waiting on us. null = never. */
  replyDays: z.number().int().min(1, "Enter 1 to 60 days.").max(60, "Enter 1 to 60 days.").nullable()
});
export type HrPipelineStage = z.infer<typeof hrPipelineStageSchema>;

const stages = z
  .array(hrPipelineStageSchema)
  .min(3, "A pipeline needs at least three stages.")
  .max(12, "Use 12 stages or fewer.")
  .refine((all) => uniqueBy(all, (s) => s.id) && uniqueBy(all, (s) => nameKey(s.name)), "Each stage needs its own name.")
  .refine((all) => all[0]?.kind === "APPLIED" && all.filter((s) => s.kind === "APPLIED").length === 1, "The first stage, and only the first, is where applications arrive.")
  .refine((all) => all.at(-1)?.kind === "HIRED" && all.filter((s) => s.kind === "HIRED").length === 1, "The last stage, and only the last, is Hired.");

const listItem = z.strictObject({ id: itemId, name: required("Enter a name.", 60), archived: z.boolean() });
const list = (max: number) => z.array(listItem).max(max).refine((all) => uniqueBy(all, (i) => i.id) && uniqueBy(all, (i) => nameKey(i.name)), "Each name can be used once.");
export type HrHiringListItem = z.infer<typeof listItem>;

/** Built-in sources, always present, set by the server. The workspace adds its own beside them. */
export const hrBuiltInSources = ["CAREERS", "REFERRAL", "ADDED", "IMPORT", "JOB_BOARD"] as const;
export type HrBuiltInSource = (typeof hrBuiltInSources)[number];
export const HR_BUILT_IN_SOURCE_LABELS: Record<HrBuiltInSource, string> = { CAREERS: "Careers page", REFERRAL: "Referral", ADDED: "Added by hand", IMPORT: "Import", JOB_BOARD: "Job board" };

export const HR_CANDIDATE_RETENTION_DAYS = { min: 30, max: 1095, default: 180 } as const;
export const HR_REAPPLY_DAYS = { min: 0, max: 365, default: 90 } as const;
const retentionDays = z.number().int().min(HR_CANDIDATE_RETENTION_DAYS.min, "Enter 30 to 1095 days.").max(HR_CANDIDATE_RETENTION_DAYS.max, "Enter 30 to 1095 days.");

export const hrHiringSettingsInputSchema = z
  .strictObject({
    /** The version the form was loaded with: a save over somebody else's is 409 HR_HIRING_SETTINGS_CHANGED. */
    version: z.number().int().min(0),
    pipelines: z
      .array(z.strictObject({ id: itemId, name: required("Name the pipeline.", 60), archived: z.boolean(), stages }))
      .min(1)
      .max(10, "Use 10 pipelines or fewer.")
      .refine((all) => uniqueBy(all, (p) => p.id) && uniqueBy(all, (p) => nameKey(p.name)), "Each pipeline needs its own name.")
      .refine((all) => all.some((p) => !p.archived), "Keep at least one pipeline in use."),
    rejectionReasons: list(30).refine((all) => all.some((r) => !r.archived), "Keep at least one reason in use."),
    /** The workspace's own sources, beside the built-in ones. */
    sources: list(30),
    careers: z.strictObject({
      enabled: z.boolean(),
      headline: optional(120),
      intro: optional(1000),
      /** Shown on each job: "How we hire". */
      process: optional(1000),
      /** The page's own colour for buttons and links, "#rrggbb". Absent or "" = the app's. The web keeps the text on it readable. */
      accent: z.string().regex(/^(?:#[0-9a-fA-F]{6})?$/, "Choose a colour.").optional(),
      /** The candidate must accept it. Needed before the page can be switched on. */
      privacyNotice: optional(10_000),
      /** Shown on the public careers page and in emails to candidates, so anyone can read it. Absent keeps the stored one, "" removes it. */
      contactEmail: z
        .string()
        .trim()
        .toLowerCase()
        .max(254, "Enter a valid email address.")
        .refine((v) => v === "" || z.email().safeParse(v).success, "Enter a valid email address.")
        .optional()
    }),
    /** Days after the job closes until a candidate is erased. */
    candidateRetentionDays: retentionDays,
    /** The same, for someone who agreed to be kept in the talent pool. Never shorter than the other. */
    talentPoolDays: retentionDays,
    /** Days before the same person may apply for the same job again. 0 = at once. */
    reapplyDays: z.number().int().min(HR_REAPPLY_DAYS.min, "Enter 0 to 365 days.").max(HR_REAPPLY_DAYS.max, "Enter 0 to 365 days.")
  })
  .refine((s) => !s.careers.enabled || s.careers.privacyNotice !== "", { path: ["careers", "privacyNotice"], message: "Write the privacy notice before you switch the careers page on." })
  .refine((s) => s.talentPoolDays >= s.candidateRetentionDays, { path: ["talentPoolDays"], message: "Use at least as many days as for other candidates." });
export type HrHiringSettingsInput = z.infer<typeof hrHiringSettingsInputSchema>;

export interface HrHiringSettingsView extends HrHiringSettingsInput {
  /** HR encryption keys are set up. Without them no résumé can be stored, so the careers page cannot be switched on. */
  filesReady: boolean;
  /** The plan's limit. null = unlimited. */
  maxOpenJobs: number | null;
  /** OPEN and ON_HOLD jobs: both count towards the limit. */
  openJobs: number;
  /** Ids in use somewhere: they can be renamed or archived, not removed. */
  used: { pipelines: string[]; rejectionReasons: string[]; sources: string[] };
}

export const HR_DEFAULT_STAGES: readonly HrPipelineStage[] = [
  { id: "applied", name: "Applied", kind: "APPLIED", replyDays: 5 },
  { id: "screening", name: "Screening", kind: "SCREENING", replyDays: 5 },
  { id: "interview", name: "Interview", kind: "INTERVIEW", replyDays: 7 },
  { id: "offer", name: "Offer", kind: "OFFER", replyDays: 5 },
  { id: "hired", name: "Hired", kind: "HIRED", replyDays: null }
];
export const HR_DEFAULT_REJECTION_REASONS: readonly HrHiringListItem[] = [
  { id: "skills", name: "Must-have skills missing", archived: false },
  { id: "experience", name: "Experience does not fit the role", archived: false },
  { id: "location", name: "Location or work mode does not fit", archived: false },
  { id: "notice", name: "Notice period too long", archived: false },
  { id: "filled", name: "Role filled", archived: false },
  { id: "no-reply", name: "No reply from the candidate", archived: false },
  { id: "other", name: "Other", archived: false }
];
export const HR_DEFAULT_PRIVACY_NOTICE = [
  "We use the details and résumé you send only to consider you for a job here.",
  "The people who can see them are our hiring team and the manager for the job.",
  "We delete them after the job closes, once our keeping period has passed. If you agree to be contacted about other jobs, we keep them longer.",
  "You can ask us at any time for a copy of your details, to correct them, or to delete them."
].join("\n");

/* ---------- Jobs ---------- */

/** A job is made from an approved requisition, one each. Openings, department, position and hiring manager stay the requisition's. */
export const hrJobStatuses = ["DRAFT", "OPEN", "ON_HOLD", "CLOSED"] as const;
export type HrJobStatus = (typeof hrJobStatuses)[number];
export const HR_JOB_STATUS_LABELS: Record<HrJobStatus, string> = { DRAFT: "Draft", OPEN: "Open", ON_HOLD: "On hold", CLOSED: "Closed" };
/** PUBLIC: on the careers page. LINK: only with the link. INTERNAL: only signed-in people, who can refer someone. */
export const hrJobVisibilities = ["PUBLIC", "LINK", "INTERNAL"] as const;
export type HrJobVisibility = (typeof hrJobVisibilities)[number];
export const HR_JOB_VISIBILITY_LABELS: Record<HrJobVisibility, string> = { PUBLIC: "Careers page", LINK: "Only people with the link", INTERNAL: "Only people in the company" };
export const hrWorkModes = ["ONSITE", "HYBRID", "REMOTE"] as const;
export type HrWorkMode = (typeof hrWorkModes)[number];
export const HR_WORK_MODE_LABELS: Record<HrWorkMode, string> = { ONSITE: "On site", HYBRID: "Hybrid", REMOTE: "Remote" };

export const hrQuestionTypes = ["TEXT", "YES_NO", "NUMBER", "CHOICE"] as const;
export type HrQuestionType = (typeof hrQuestionTypes)[number];
/** Answers are read by a person. Nothing is ever filtered or rejected on an answer. */
export const hrScreeningQuestionSchema = z
  .strictObject({
    id: itemId,
    label: required("Write the question.", 200),
    type: z.enum(hrQuestionTypes),
    required: z.boolean(),
    /** CHOICE only. */
    options: z.array(z.string().trim().min(1).max(80)).max(10).refine((o) => uniqueBy(o, nameKey), "Each choice can be listed once.")
  })
  .refine((q) => (q.type === "CHOICE" ? q.options.length >= 2 : q.options.length === 0), { path: ["options"], message: "Add at least two choices." });
export type HrScreeningQuestion = z.infer<typeof hrScreeningQuestionSchema>;

const years = z.number().int().min(0, "Enter 0 to 50 years.").max(50, "Enter 0 to 50 years.");
export const hrJobInputSchema = z
  .strictObject({
    title: required("Enter the title.", 120),
    description: required("Write the job description.", 10_000),
    skills: z
      .array(z.string().trim().min(1).max(60, "Keep each skill to 60 characters or fewer."))
      .min(1, "Add at least one must-have skill.")
      .max(20, "Use 20 skills or fewer.")
      .refine((all) => uniqueBy(all, nameKey), "Each skill can be listed once."),
    experienceMin: years,
    experienceMax: years.nullable(),
    /** As candidates read it, for example "Hyderabad". */
    location: required("Enter the location.", 120),
    workMode: z.enum(hrWorkModes, "Choose a work mode."),
    visibility: z.enum(hrJobVisibilities, "Choose who can see the job."),
    /** The last day to apply. null = until the job is closed. */
    closesOn: day.nullable(),
    /** Fixed once the job has been opened: its stages are copied then. */
    pipelineId: itemId,
    questions: z.array(hrScreeningQuestionSchema).max(10, "Use 10 questions or fewer.").refine((all) => uniqueBy(all, (q) => q.id)),
    recruiterId: id
  })
  .refine((j) => j.experienceMax === null || j.experienceMax >= j.experienceMin, { path: ["experienceMax"], message: "The highest is below the lowest." });
export type HrJobInput = z.infer<typeof hrJobInputSchema>;
export const hrJobCreateSchema = z.strictObject({ requisitionId: id, job: hrJobInputSchema });
export type HrJobCreateInput = z.infer<typeof hrJobCreateSchema>;

/** close takes hrJobCloseSchema; the others take no body. A closed job stays closed. */
export const hrJobActions = ["open", "hold", "resume", "close"] as const;
export type HrJobAction = (typeof hrJobActions)[number];
export const hrJobCloseReasons = ["FILLED", "CANCELLED"] as const;
export type HrJobCloseReason = (typeof hrJobCloseReasons)[number];
export const HR_JOB_CLOSE_REASON_LABELS: Record<HrJobCloseReason, string> = { FILLED: "The role is filled", CANCELLED: "We are no longer hiring for it" };
export const hrJobCloseSchema = z.strictObject({ reason: z.enum(hrJobCloseReasons, "Choose why the job is closing.") });

export interface HrJobRow {
  id: string;
  code: string;
  title: string;
  department: HrNamed;
  location: string;
  workMode: HrWorkMode;
  employmentType: EmploymentTypeKey;
  visibility: HrJobVisibility;
  status: HrJobStatus;
  openings: number;
  hired: number;
  /** Applications still being considered. */
  active: number;
  /** Of those, past their stage's reply time. */
  waiting: number;
  openedAt: string | null;
  closesOn: string | null;
  recruiter: HrOrgPerson | null;
  hiringManager: HrOrgPerson | null;
  /** The caller may add candidates to this job now: job pickers offer only these. */
  canAdd: boolean;
}
export interface HrJobList {
  items: HrJobRow[];
  total: number;
  page: number;
}
export const HR_JOB_PAGE_SIZE = 50;

export interface HrJobView extends HrJobRow {
  requisition: { id: string; code: string };
  description: string;
  skills: string[];
  experienceMin: number;
  experienceMax: number | null;
  pipelineId: string;
  /** The job's own copy once opened; before that, the pipeline's stages now. */
  stages: HrPipelineStage[];
  questions: HrScreeningQuestion[];
  closeReason: HrJobCloseReason | null;
  /** Whole days since it opened, until it closed. */
  daysOpen: number | null;
  /** The requisition's hire-by date. */
  hireBy: string;
  /** Path of the public page, for PUBLIC and LINK jobs that are OPEN while the careers page is on; else null. */
  publicPath: string | null;
  totalApplications: number;
  /** Built-in and workspace sources in use, for the source filter and the share link. GET /jobs/options is for people who open jobs. */
  sources: HrNamed[];
  can: { edit: boolean; open: boolean; hold: boolean; resume: boolean; close: boolean; addCandidate: boolean; move: boolean; reject: boolean; email: boolean };
}

/** An approved requisition without a job, for "Open a job". */
export interface HrJobStart {
  requisitionId: string;
  code: string;
  title: string;
  department: HrNamed;
  site: HrNamed | null;
  openings: number;
  employmentType: EmploymentTypeKey;
  hireBy: string;
  experienceMin: number;
  experienceMax: number | null;
  skills: string[];
  description: string;
  recruiter: HrOrgPerson | null;
  hiringManager: HrOrgPerson | null;
}
export interface HrJobOptions {
  requisitions: HrJobStart[];
  pipelines: Array<{ id: string; name: string; stages: HrPipelineStage[] }>;
  /** People who may be a job's recruiter: active, with the hr:hiring key in any role they hold. */
  recruiters: HrOrgPerson[];
  rejectionReasons: HrNamed[];
  /** Workspace sources in use, for "Add candidate" and the share link (?s=<id>). */
  sources: HrNamed[];
  careersEnabled: boolean;
  /** null = unlimited. */
  maxOpenJobs: number | null;
  openJobs: number;
  ai: { resumeFill: boolean; evidence: boolean; update: boolean };
}

/* ---------- Candidates and applications ---------- */

/** One person, one or more applications. A decision is always a person's: AI and rules never move or reject anyone. */
export const hrApplicationStatuses = ["ACTIVE", "HIRED", "REJECTED", "WITHDRAWN"] as const;
export type HrApplicationStatus = (typeof hrApplicationStatuses)[number];
export const HR_APPLICATION_STATUS_LABELS: Record<HrApplicationStatus, string> = { ACTIVE: "In progress", HIRED: "Hired", REJECTED: "Not selected", WITHDRAWN: "Withdrew" };

export const HR_RESUME_MAX_BYTES = 5 * 1024 * 1024;
export const HR_RESUME_ACCEPT = ".pdf,.docx";

const email = z.string().trim().toLowerCase().max(254).pipe(z.email("Enter a valid email address."));
const phoneDigits = (value: string) => value.replace(/\D/g, "");
/** Digits, spaces and the usual signs; 7 to 15 digits. */
const phone = z
  .string()
  .trim()
  .max(30, "Enter a valid phone number.")
  .regex(/^\+?[\d\s().-]+$/, "Enter a valid phone number.")
  .refine((p) => phoneDigits(p).length >= 7 && phoneDigits(p).length <= 15, "Enter a valid phone number.");
/** The one comparison key for phones: the last 10 digits, so +91 98... and 098... are the same person. */
export function hrPhoneKey(value: string): string | null {
  const digits = phoneDigits(value);
  return digits.length < 7 ? null : digits.slice(-10);
}

const details = {
  currentCompany: optional(120),
  currentTitle: optional(120),
  /** Years, one decimal. */
  experienceYears: z.number().min(0, "Enter 0 to 60 years.").max(60, "Enter 0 to 60 years.").nullable(),
  noticeDays: z.number().int().min(0, "Enter 0 to 365 days.").max(365, "Enter 0 to 365 days.").nullable(),
  location: optional(120)
};
/** question id -> answer. YES_NO is "YES" or "NO"; NUMBER is digits. Checked against the job's own questions by the server. */
const answers = z.record(itemId, z.string().trim().max(1000, "Keep the answer to 1,000 characters or fewer."));

/** Sent as the `data` field (JSON) of a multipart form, beside the `resume` file. */
export const hrPublicApplicationSchema = z.strictObject({
  name: required("Enter your full name.", 120),
  email,
  phone,
  ...details,
  /** Free text such as "18 lakh a year": optional, and never given to AI. */
  expectedPay: optional(60),
  answers,
  /** The notice's hash as shown: the exact text they accepted is recorded. */
  noticeHash: z.string().regex(/^[0-9a-f]{64}$/),
  acceptNotice: z.literal(true, "Accept the privacy notice to apply."),
  /** "Contact me about other jobs": the talent pool. */
  keepForOtherJobs: z.boolean(),
  /** From the link's ?s=: a workspace source id. An unknown one is ignored. */
  source: z.string().max(40).optional(),
  /** Hidden from people; a filled one gets the normal answer and is dropped. */
  website: z.string().max(200).optional()
});
export type HrPublicApplicationInput = z.infer<typeof hrPublicApplicationSchema>;

/** Added by the recruiter: also a `data` field, with an optional `resume` file. */
export const hrCandidateAddSchema = z.strictObject({
  jobId: id,
  name: required("Enter the full name.", 120),
  email,
  phone: phone.or(z.literal("")),
  ...details,
  expectedPay: optional(60),
  /** A workspace source id, or null for "Added by hand". */
  sourceId: itemId.nullable(),
  /** The recruiter confirms the person knows their details are being used. */
  personInformed: z.literal(true, "Confirm that this person knows you are adding them.")
});
export type HrCandidateAddInput = z.infer<typeof hrCandidateAddSchema>;

export const HR_CANDIDATE_IMPORT_MAX = 200;
/** One CSV row, already split by the browser. Values are checked one row at a time by the server. */
export const hrCandidateImportSchema = z.strictObject({
  jobId: id,
  dryRun: z.boolean(),
  sourceId: itemId.nullable(),
  personInformed: z.literal(true, "Confirm that these people know you are adding them."),
  rows: z
    .array(
      z.strictObject({
        name: z.string().max(200),
        email: z.string().max(300),
        phone: z.string().max(60),
        currentCompany: z.string().max(300),
        currentTitle: z.string().max(300),
        experienceYears: z.string().max(20),
        noticeDays: z.string().max(20),
        location: z.string().max(300)
      })
    )
    .min(1, "The file has no rows.")
    .max(HR_CANDIDATE_IMPORT_MAX, `Import up to ${HR_CANDIDATE_IMPORT_MAX} people at a time.`)
});
export type HrCandidateImportInput = z.infer<typeof hrCandidateImportSchema>;
export interface HrCandidateImportResult {
  /** With dryRun: how many would be. */
  added: number;
  /** Already an applicant for this job. */
  skipped: number;
  /** `row` is 1 for the first person. With any error nothing is added. */
  errors: Array<{ row: number; message: string }>;
}

/** Also a `data` field, beside a required `resume` file. */
export const hrReferralSchema = z.strictObject({
  jobId: id,
  name: required("Enter their full name.", 120),
  email,
  phone: phone.or(z.literal("")),
  relationship: required("Say how you know them.", 120),
  note: optional(1000),
  personAgreed: z.literal(true, "Confirm that they agreed to be referred.")
});
export type HrReferralInput = z.infer<typeof hrReferralSchema>;

export interface HrApplicationCard {
  id: string;
  candidateId: string;
  name: string;
  /** "Backend engineer at Brightpay", or null. */
  headline: string | null;
  experienceYears: number | null;
  noticeDays: number | null;
  stageId: string;
  status: HrApplicationStatus;
  /** Built-in key or workspace source id, and its label. */
  source: HrNamed;
  appliedAt: string;
  /** Whole days in this stage. */
  stageDays: number;
  /** ACTIVE and past the stage's reply time. */
  waiting: boolean;
  /** Another candidate has the same phone: see HrApplicationView.possibleDuplicates. */
  possibleDuplicate: boolean;
  /** Phase 4: the interview or offer that comes next, for the badge. null: none. */
  nextStep?: HrCardStep | null;
}

/** ACTIVE and HIRED applications, always in order of application, oldest first. There is no other order, by design. */
export interface HrBoardView {
  columns: Array<{ stage: HrPipelineStage; total: number; items: HrApplicationCard[] }>;
}
/** The rest of a column is in the table, filtered by stage. */
export const HR_BOARD_COLUMN_SIZE = 50;

export interface HrApplicationList {
  items: Array<HrApplicationCard & { job: { id: string; code: string; title: string }; stageName: string }>;
  total: number;
  page: number;
}
export const HR_APPLICATION_PAGE_SIZE = 50;
/** TALENT_POOL: people who agreed to hear about other jobs and are not in progress anywhere. */
export const hrApplicationListStates = ["ACTIVE", "WAITING", "HIRED", "REJECTED", "WITHDRAWN", "TALENT_POOL", "ALL"] as const;
export type HrApplicationListState = (typeof hrApplicationListStates)[number];

export const hrApplicationMoveSchema = z.strictObject({
  /** The stage the caller saw: 409 HR_APPLICATION_CHANGED when somebody moved it first. */
  fromStageId: itemId,
  toStageId: itemId
});
export type HrApplicationMoveInput = z.infer<typeof hrApplicationMoveSchema>;

export const hrApplicationRejectSchema = z.strictObject({
  fromStageId: itemId,
  reasonId: itemId,
  /** For the hiring team only: never sent. */
  note: optional(1000),
  /** Sends the workspace's own "not selected" email. It never states the reason. */
  emailCandidate: z.boolean()
});
export type HrApplicationRejectInput = z.infer<typeof hrApplicationRejectSchema>;
/** Withdrawn by the candidate, recorded by the recruiter. */
export const hrApplicationWithdrawSchema = z.strictObject({ fromStageId: itemId });
export const hrApplicationNoteSchema = z.strictObject({ text: required("Write a note.", 2000) });
export const hrCandidateEmailSchema = z.strictObject({ subject: required("Enter a subject.", 150), body: required("Write the message.", 5000) });
export type HrCandidateEmailInput = z.infer<typeof hrCandidateEmailSchema>;
export const hrCandidateUpdateSchema = z.strictObject({ name: required("Enter the full name.", 120), email, phone: phone.or(z.literal("")), ...details });
export type HrCandidateUpdateInput = z.infer<typeof hrCandidateUpdateSchema>;
export const hrCandidateMergeSchema = z.strictObject({ duplicateId: id });

/* ---------- Many résumés at once ---------- */

/** Files in one upload, sent one by one or in a zip. */
export const HR_RESUME_BATCH_MAX = 50;
export const HR_RESUME_ZIP_MAX_BYTES = 50 * 1024 * 1024;
/** An upload nobody finishes is removed after this many days, with its files. */
export const HR_RESUME_BATCH_DAYS = 7;
/** Uploads one person can have open at once. */
export const HR_RESUME_BATCHES_OPEN_MAX = 5;

/** WAITING: named in a zip, not unpacked yet. STORED: kept, not read yet. READY: to be reviewed. */
export const hrResumeBatchStates = ["WAITING", "STORED", "READY", "REFUSED", "SAVED"] as const;
export type HrResumeBatchState = (typeof hrResumeBatchStates)[number];
export const hrResumeBatchReasons = ["WRONG_TYPE", "EMPTY", "TOO_LARGE", "DAMAGED", "UNSAFE", "NO_ROOM", "INTERRUPTED", "FAILED"] as const;
export type HrResumeBatchReason = (typeof hrResumeBatchReasons)[number];
export const HR_RESUME_BATCH_REASON_LABELS: Record<HrResumeBatchReason, string> = {
  WRONG_TYPE: "Not a PDF or a Word file (.docx).",
  EMPTY: "The file is empty.",
  TOO_LARGE: "Larger than 5 MB.",
  DAMAGED: "The file is damaged. Save it again, or use a PDF.",
  UNSAFE: "The file holds macros or did not pass the virus check.",
  NO_ROOM: "There is no storage left for HR files.",
  INTERRUPTED: "The upload stopped before this file was kept. Upload it again.",
  FAILED: "The file could not be kept. Upload it again."
};

export const hrResumeBatchCreateSchema = z.strictObject({ jobId: id, personInformed: z.literal(true, "Confirm that these people know you are adding them.") });
export const hrResumeBatchSaveSchema = z.strictObject({
  itemIds: z.array(id).min(1, "Choose who to add.").max(HR_RESUME_BATCH_MAX).refine((ids) => new Set(ids).size === ids.length, "Each person can be chosen once."),
  sourceId: itemId.nullable()
});

/** How the details were found: by AI, in the text itself, or from the file's name alone. EDITED: by the person who uploads. */
export type HrResumeBatchRead = "AI" | "TEXT" | "NAME" | "EDITED";

export interface HrResumeBatchItem {
  id: string;
  position: number;
  state: HrResumeBatchState;
  fileName: string;
  reason: HrResumeBatchReason | null;
  /** As read from the résumé or typed since: an email or a phone can still be missing. */
  details: HrCandidateUpdateInput | null;
  read: HrResumeBatchRead | null;
  /** The position of an earlier row with the same email address or the same file. */
  sameAs: number | null;
  /** They have applied for this job already, so they would be left out. */
  alreadyApplied: boolean;
  /** Already a candidate for another job this person may see. */
  known: boolean;
  /** SAVED. */
  applicationId: string | null;
}
export interface HrResumeBatchRow {
  id: string;
  job: { id: string; title: string };
  files: number;
  createdAt: string;
  expiresAt: string;
}
export interface HrResumeBatchView extends HrResumeBatchRow {
  /** Files are being unpacked or read now. */
  working: boolean;
  /** AI reads the files here; otherwise the name, email and phone are found in the text. */
  ai: boolean;
  items: HrResumeBatchItem[];
}
export interface HrResumeBatchSaved {
  added: number;
  /** Already an applicant for this job. */
  skipped: number;
  /** Rows that need a correction first. */
  failed: Array<{ itemId: string; message: string }>;
  batch: HrResumeBatchView;
}

export const hrApplicationEventKinds = ["APPLIED", "APPLIED_AGAIN", "MOVED", "NOTE", "EMAILED", "EMAIL_FAILED", "REJECTED", "REOPENED", "WITHDRAWN", "HIRED", "FILE_ADDED", "EVIDENCE_READ", "MERGED",
  // Phase 4.
  "INTERVIEW_SET", "INTERVIEW_MOVED", "INTERVIEW_OFF", "NO_SHOW", "FEEDBACK_GIVEN", "FEEDBACK_REOPEN",
  "OFFER_ADVICE", "OFFER_SENT", "OFFER_ACCEPTED", "OFFER_DECLINED", "OFFER_WITHDRAWN", "OFFER_EXPIRED"
] as const;
export type HrApplicationEventKind = (typeof hrApplicationEventKinds)[number];
export interface HrApplicationEventView {
  id: string;
  kind: HrApplicationEventKind;
  at: string;
  /** null = the candidate, or the system. */
  by: HrOrgPerson | null;
  /** MOVED: stage names. */
  from: string | null;
  to: string | null;
  /** A note, an internal rejection note, or the sent message (its first line is the subject). */
  text: string | null;
}

/** One row per must-have skill, in the job's own order. No score, no count, no summary and no verdict, by design. */
export interface HrResumeEvidence {
  readAt: string;
  rows: Array<{
    skill: string;
    /** The résumé's own words, checked to be in the file. null = "Not found. Ask in the interview." */
    quote: string | null;
    page: number | null;
    line: number | null;
  }>;
}

export interface HrApplicationView extends HrApplicationCard {
  job: { id: string; code: string; title: string; status: HrJobStatus; stages: HrPipelineStage[]; skills: string[] };
  /** null for a hiring manager: they see the résumé and the work details, not the contact fields. */
  contact: { email: string; phone: string } | null;
  currentCompany: string;
  currentTitle: string;
  location: string;
  /** Only for the job's recruiter and hr:config. null otherwise, or when none was given. */
  expectedPay: string | null;
  answers: Array<{ question: string; answer: string }>;
  referral: { by: HrOrgPerson | null; relationship: string; note: string } | null;
  rejection: { reason: string; at: string; by: HrOrgPerson | null } | null;
  resume: { id: string; fileName: string; sizeBytes: number; mime: string } | null;
  /** A job board sent a file that could not be accepted, and there is no other one yet. */
  resumeRefused: boolean;
  evidence: HrResumeEvidence | null;
  /** Newest first. */
  timeline: HrApplicationEventView[];
  /** Other applications of the same person that the caller may see. */
  otherApplications: Array<{ id: string; job: string; status: HrApplicationStatus; appliedAt: string }>;
  /** Same phone, another email. Merging is a person's choice (hr:config). */
  possibleDuplicates: Array<{ candidateId: string; name: string; applicationId: string }>;
  privacy: {
    /** null: added or referred by somebody else. */
    noticeAcceptedAt: string | null;
    keepForOtherJobs: boolean;
    /** null while a job they applied for is still open. */
    eraseOn: string | null;
  };
  can: { move: boolean; reject: boolean; reopen: boolean; withdraw: boolean; note: boolean; email: boolean; edit: boolean; addFile: boolean; readEvidence: boolean; draftUpdate: boolean; merge: boolean; erase: boolean; exportData: boolean };
}

/* ---------- Referrals, for everyone ---------- */

export interface HrReferralJob {
  id: string;
  title: string;
  department: string;
  location: string;
  workMode: HrWorkMode;
  employmentType: EmploymentTypeKey;
  experienceMin: number;
  experienceMax: number | null;
  skills: string[];
  description: string;
  closesOn: string | null;
}
/** Deliberately coarse: the person who referred someone never learns the stage or the reason. */
export const hrReferralStates = ["RECEIVED", "IN_PROGRESS", "HIRED", "CLOSED"] as const;
export type HrReferralState = (typeof hrReferralStates)[number];
export const HR_REFERRAL_STATE_LABELS: Record<HrReferralState, string> = { RECEIVED: "Received", IN_PROGRESS: "In progress", HIRED: "Hired", CLOSED: "Closed" };
export interface HrReferralsView {
  /** Open jobs, except LINK ones. */
  jobs: HrReferralJob[];
  mine: Array<{ id: string; name: string; job: string; state: HrReferralState; referredAt: string }>;
}

/* ---------- Dashboard ---------- */

export interface HrHiringDashboard {
  openJobs: number;
  /** null = unlimited. */
  maxOpenJobs: number | null;
  activeCandidates: number;
  waiting: number;
  /** Approved requisitions without a job. */
  toOpen: number;
  /** Last 90 days, in whole days. null when nobody was hired. Hire: from applying. Fill: from opening the job. */
  averageDaysToHire: number | null;
  averageDaysToFill: number | null;
  hires: number;
  /** Applications of the last 90 days that reached at least this kind of stage. */
  funnel: Array<{ kind: HrStageKind; count: number }>;
  /** The same applications by source. */
  sources: Array<{ source: HrNamed; applications: number; hired: number }>;
  /** Longest waiting first, at most 10. By time alone: résumés are not compared. */
  waitingList: Array<{ applicationId: string; name: string; job: string; stageName: string; stageDays: number }>;
  /** Phase 4. */
  interviewsAndOffers: HrInterviewOfferNumbers;
}

/* ---------- Careers page (public) ---------- */

export interface HrCareersJobCard {
  slug: string;
  title: string;
  department: string;
  location: string;
  workMode: HrWorkMode;
  employmentType: EmploymentTypeKey;
  experienceMin: number;
  experienceMax: number | null;
  closesOn: string | null;
}
export interface HrCareersPage {
  company: string;
  /** "#rrggbb", or null for the app's own. */
  accent: string | null;
  headline: string;
  intro: string;
  jobs: HrCareersJobCard[];
  /** Where to ask about an application or about personal details. null when the company gave none. */
  contactEmail: string | null;
}
export interface HrCareersJob extends HrCareersJobCard {
  company: string;
  accent: string | null;
  description: string;
  skills: string[];
  process: string;
  questions: HrScreeningQuestion[];
  privacyNotice: string;
  noticeHash: string;
  /** What AI does here, one sentence each, from the switches. Empty when none is on. */
  aiNotice: string[];
  /** "Fill the form from my résumé" is available. */
  resumeFill: boolean;
  contactEmail: string | null;
}
/** The same answer for a new, a repeated and a dropped application: it never tells whether someone applied before. */
export interface HrPublicApplicationResult {
  received: true;
}
/** Read from the résumé for the person to check. "" or null when it does not say. Nothing is stored. */
export interface HrResumeFill {
  name: string;
  email: string;
  phone: string;
  currentCompany: string;
  currentTitle: string;
  experienceYears: number | null;
  location: string;
}
export interface HrCandidateUpdateDraft {
  subject: string;
  body: string;
}
