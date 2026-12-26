/**
 * HRMS programme phase 2: positions, the headcount plan, requisitions and the approval requests that run on approval chains.
 * Served under /api/hr/positions, /api/hr/headcount-plan, /api/hr/requisitions and /api/hr/approval-requests.
 * Plan: docs/superpowers/plans/2026-12-25-hrms-positions.md.
 */
import { z } from "zod";
import type { EmploymentTypeKey } from "./hrms.js";
import type { HrApprovalChainKind, HrChainApprover, HrChainOutcome, HrChainTestResult, HrOrgPerson } from "./hrms-organisation.js";
import { hrPayRangeSchema, type HrPayCurrency, type HrPayRange } from "./hrms-interviews-offers.js";

const id = z.string().min(1).max(191);
/** A real calendar day: 2026-02-31 is refused, not moved to March. */
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const employmentType = z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[], "Choose an employment type.");

export interface HrNamed {
  id: string;
  name: string;
}

/* ---------- Approval requests: one engine for every chain kind ---------- */

export const hrApprovalRequestStatuses = ["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"] as const;
export type HrApprovalRequestStatus = (typeof hrApprovalRequestStatuses)[number];
/** WAITING: its turn has not come. SKIPPED: the chain did not need it (see `outcome`), or the person had already approved. */
export const hrApprovalStepStatuses = ["WAITING", "PENDING", "APPROVED", "REJECTED", "SKIPPED"] as const;
export type HrApprovalStepStatus = (typeof hrApprovalStepStatuses)[number];

export interface HrApprovalStepView {
  id: string;
  approver: HrChainApprover;
  outcome: HrChainOutcome;
  /** Who decides it now. null for a step its condition skipped. */
  person: HrOrgPerson | null;
  status: HrApprovalStepStatus;
  /** Set while PENDING: after this it goes to the fallback person. null once it has. */
  dueAt: string | null;
  /** Who it was first asked of, when it moved on (time limit, or HR reassigned it). */
  movedFrom: HrOrgPerson | null;
  decidedAt: string | null;
  note: string | null;
}

export interface HrApprovalRequestView {
  id: string;
  kind: HrApprovalChainKind;
  status: HrApprovalRequestStatus;
  requestedBy: HrOrgPerson | null;
  requestedAt: string;
  /** null: not for this viewer. The claimant of an expense claim never gets it, as it would tell them about the project's budget. */
  inBudget: boolean | null;
  steps: HrApprovalStepView[];
  can: { decide: boolean; withdraw: boolean; reassign: boolean };
}

/** One row of "waiting for my decision". No personal data beyond the requester's name. */
export interface HrApprovalInboxItem {
  requestId: string;
  /** The step waiting for the caller: sent back with the decision. */
  stepId: string;
  kind: HrApprovalChainKind;
  subjectId: string;
  code: string;
  title: string;
  department: string | null;
  openings: number;
  requestedBy: HrOrgPerson | null;
  /** When this step reached the caller. */
  since: string;
  dueAt: string | null;
  inBudget: boolean;
  /** EXPENSE only: the claim's total. */
  amount?: { currency: string; value: string } | null;
}

export const hrApprovalDecisionSchema = z
  .strictObject({
    /** The step the caller was looking at: a decision never lands on a later one. */
    stepId: id,
    decision: z.enum(["APPROVE", "REJECT"]),
    note: z.string().trim().max(500, "Keep the note to 500 characters or fewer.").optional()
  })
  .refine((d) => d.decision === "APPROVE" || Boolean(d.note), { path: ["note"], message: "Give a reason the requester can read." });
export type HrApprovalDecisionInput = z.infer<typeof hrApprovalDecisionSchema>;

export const hrApprovalReassignSchema = z.strictObject({ stepId: id, personId: id });
export type HrApprovalReassignInput = z.infer<typeof hrApprovalReassignSchema>;

/* ---------- Positions ---------- */

/** Filled or vacant is not a status: it follows from the holder. */
export const hrPositionStatuses = ["DRAFT", "PENDING", "OPEN", "FROZEN", "CLOSED"] as const;
export type HrPositionStatus = (typeof hrPositionStatuses)[number];
export const HR_POSITION_STATUS_LABELS: Record<HrPositionStatus, string> = {
  DRAFT: "Draft",
  PENDING: "Waiting for approval",
  OPEN: "Open",
  FROZEN: "Frozen",
  CLOSED: "Closed"
};

const positionFields = {
  title: required("Enter the title.", 120),
  departmentId: id,
  designationId: id,
  /** null = the designation's grade. */
  gradeId: id.nullable(),
  /** Required by the server when the workspace has at least one enabled site. */
  siteId: id.nullable(),
  reportsToId: id.nullable(),
  employmentType,
  budgeted: z.boolean(),
  targetDate: day.nullable(),
  /** A person this position replaces. */
  replacementForId: id.nullable(),
  reason: required("Say why this position is needed.", 500)
};
export const hrPositionInputSchema = z.strictObject(positionFields);
export type HrPositionInput = z.infer<typeof hrPositionInputSchema>;

/** Recording a position that already exists in the company: no approval, hr:config only. */
export const hrPositionRecordSchema = z.strictObject({ ...positionFields, holderId: id.nullable() });
export type HrPositionRecordInput = z.infer<typeof hrPositionRecordSchema>;

export const hrPositionHolderSchema = z.strictObject({ holderId: id.nullable() });
export const hrPositionActions = ["freeze", "unfreeze", "close"] as const;
export type HrPositionAction = (typeof hrPositionActions)[number];

export interface HrPositionRow {
  id: string;
  code: string;
  title: string;
  department: HrNamed;
  designation: HrNamed;
  grade: HrNamed | null;
  site: HrNamed | null;
  employmentType: EmploymentTypeKey;
  budgeted: boolean;
  status: HrPositionStatus;
  /** The active person in it. Someone who left is no holder. */
  holder: HrOrgPerson | null;
  /** OPEN with no active holder. */
  vacant: boolean;
  /** Whole days vacant; null when filled, not open, or not known. */
  vacantDays: number | null;
  /** Its open requisition (draft, pending or approved), if any. */
  requisition: { id: string; code: string; status: HrRequisitionStatus } | null;
}

export interface HrPositionView extends HrPositionRow {
  reportsTo: { id: string; code: string; title: string; holder: HrOrgPerson | null } | null;
  targetDate: string | null;
  replacementFor: HrOrgPerson | null;
  /** `grade` is the designation's: the position names none of its own. */
  gradeInherited: boolean;
  reason: string;
  /** The latest approval request, if it ever had one. */
  approval: HrApprovalRequestView | null;
  can: { edit: boolean; editBudget: boolean; submit: boolean; assign: boolean; freeze: boolean; unfreeze: boolean; close: boolean; raiseRequisition: boolean };
}

export const hrPositionListStates = ["ALL", "VACANT", "FILLED", "PENDING", "DRAFT", "FROZEN", "CLOSED"] as const;
export type HrPositionListState = (typeof hrPositionListStates)[number];
export const HR_POSITION_PAGE_SIZE = 50;

export interface HrPositionList {
  items: HrPositionRow[];
  total: number;
  page: number;
  canManage: boolean;
  canConfigure: boolean;
}

export interface HrPositionSummary {
  /** Per live department. `approved` counts OPEN positions; `filled` those with an active holder. */
  departments: Array<{ id: string; name: string; parentId: string | null; approved: number; filled: number; vacant: number; pending: number }>;
  approved: number;
  filled: number;
  vacant: number;
  averageDaysVacant: number | null;
  /** Active direct reports per person who has any. */
  managerSpan: { average: number | null; largest: number | null };
  /** Active people who hold no position. */
  peopleWithoutPosition: number;
}

/** "Create positions for people who have none": one OPEN, filled position each, from their matched department and designation. */
export interface HrPositionBackfillPreview {
  ready: number;
  /** Their department or designation text matches nothing yet. */
  unmatched: number;
}
export const HR_POSITION_BACKFILL_MAX = 200;
export interface HrPositionBackfillResult {
  created: number;
  /** Still ready: run it again. */
  remaining: number;
}

/** The position chart (hr:view): every OPEN position, filled or vacant. `parentId` is the nearest OPEN position above it. */
export interface HrOrgChartNode {
  id: string;
  parentId: string | null;
  title: string;
  department: string;
  holder: Pick<HrOrgPerson, "id" | "name" | "avatarUrl"> | null;
}

/* ---------- Headcount plan ---------- */

/** Calendar quarters: 1 is January to March. */
export const hrHeadcountPlanInputSchema = z.strictObject({
  year: z.number().int().min(2020).max(2100),
  cells: z
    .array(z.strictObject({ departmentId: id, quarter: z.number().int().min(1).max(4), approved: z.number().int().min(0, "Enter 0 or more.").max(100_000, "This number is too large.").nullable() }))
    .min(1)
    .max(2000)
});
export type HrHeadcountPlanInput = z.infer<typeof hrHeadcountPlanInputSchema>;

export interface HrHeadcountPlanView {
  year: number;
  rows: Array<{
    departmentId: string;
    name: string;
    parentId: string | null;
    /** Four entries, January to March first. null = not planned. */
    approved: Array<number | null>;
    /** Active people in the department now, by its matched text. Sub-departments are not included. */
    people: number;
    /** Openings on pending and approved requisitions. */
    openings: number;
  }>;
  canEdit: boolean;
}

/* ---------- Requisitions ---------- */

export const hrRequisitionStatuses = ["DRAFT", "PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const;
export type HrRequisitionStatus = (typeof hrRequisitionStatuses)[number];
export const HR_REQUISITION_STATUS_LABELS: Record<HrRequisitionStatus, string> = {
  DRAFT: "Draft",
  PENDING: "Waiting for approval",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled"
};
export const hrRequisitionReasons = ["NEW", "REPLACEMENT"] as const;
export type HrRequisitionReason = (typeof hrRequisitionReasons)[number];

const skills = z
  .array(z.string().trim().min(1).max(60, "Keep each skill to 60 characters or fewer."))
  .min(1, "Add at least one must-have skill.")
  .max(20, "Use 20 skills or fewer.")
  .refine((all) => new Set(all.map((s) => s.toLocaleLowerCase("en"))).size === all.length, "Each skill can be listed once.");
const years = z.number().int().min(0, "Enter 0 to 50 years.").max(50, "Enter 0 to 50 years.");

export const hrRequisitionInputSchema = z
  .strictObject({
    /** null = no position: the title stands alone. */
    positionId: id.nullable(),
    title: required("Enter the title.", 120),
    departmentId: id,
    siteId: id.nullable(),
    openings: z.number().int().min(1, "Enter 1 to 50.").max(50, "Enter 1 to 50."),
    employmentType,
    reason: z.enum(hrRequisitionReasons),
    replacesId: id.nullable(),
    hireBy: day,
    experienceMin: years,
    experienceMax: years.nullable(),
    skills,
    justification: required("Say why this role is needed.", 2000),
    hiringManagerId: id,
    /** Phase 3: who will run the job. null = decided when the job is opened. */
    recruiterId: id.nullable(),
    /** The job description. May be empty until a job is opened. */
    description: z.string().trim().max(10_000, "Keep the description to 10,000 characters or fewer."),
    /** Phase 4 D16. Absent keeps the stored one, null clears it. */
    budget: hrPayRangeSchema.nullable().optional()
  })
  .refine((r) => r.positionId === null || r.openings === 1, { path: ["openings"], message: "A position has one opening." })
  .refine((r) => r.experienceMax === null || r.experienceMax >= r.experienceMin, { path: ["experienceMax"], message: "The highest is below the lowest." })
  .refine((r) => (r.reason === "REPLACEMENT") === (r.replacesId !== null), { path: ["replacesId"], message: "Choose who this replaces." });
export type HrRequisitionInput = z.infer<typeof hrRequisitionInputSchema>;

export interface HrRequisitionRow {
  id: string;
  code: string;
  title: string;
  department: HrNamed;
  site: HrNamed | null;
  openings: number;
  employmentType: EmploymentTypeKey;
  hireBy: string;
  status: HrRequisitionStatus;
  /** Decided at submission; null for a draft. */
  inBudget: boolean | null;
  requestedBy: HrOrgPerson | null;
  hiringManager: HrOrgPerson | null;
  /** Who it is waiting for. */
  waitingFor: HrOrgPerson | null;
  createdAt: string;
}

export interface HrRequisitionView extends HrRequisitionRow {
  position: { id: string; code: string; title: string } | null;
  reason: HrRequisitionReason;
  replaces: HrOrgPerson | null;
  experienceMin: number;
  experienceMax: number | null;
  skills: string[];
  justification: string;
  description: string;
  recruiter: HrOrgPerson | null;
  /** The job made from it, if the caller may see it. */
  job: { id: string; code: string } | null;
  approval: HrApprovalRequestView | null;
  /** Phase 4: the yearly pay range. null when there is none, or when the caller may not see it (budgetHidden). */
  budget: HrPayRange | null;
  budgetHidden: boolean;
  can: { edit: boolean; submit: boolean; withdraw: boolean; cancel: boolean; openJob: boolean };
}

export interface HrRequisitionList {
  items: HrRequisitionRow[];
  total: number;
  page: number;
}

/** What the caller may do, for the menu and the forms. Any signed-in person may ask. */
export interface HrHiringAccess {
  /** The Hiring and Positions modules are on. */
  hiring: boolean;
  positions: boolean;
  /** hr:manage, or an active person with direct reports, or the head of a live department. */
  canRaise: boolean;
  /** hr:view: every requisition. Otherwise only those they raised, manage the hire for, or were asked to decide. */
  seesAll: boolean;
  /** They can see at least one requisition. */
  hasAny: boolean;
  /** Approval requests waiting for them now, of any kind. */
  waiting: number;
  /** Phase 3. hr:hiring: may open jobs. */
  recruits: boolean;
  /** They can see at least one job: hr:view, a recruiter, or the hiring manager of one. */
  jobs: boolean;
  /** Hiring is on and at least one open job takes referrals. */
  refer: boolean;
  /** Phase 4. They interview for at least one application, feedback they still owe, and whether they may see any offer. */
  interviews: boolean;
  feedbackDue: number;
  offers: boolean;
}

/** The lists the form needs. Only for canRaise or hr:view. Names only. */
export interface HrRequisitionOptions {
  departments: HrNamed[];
  sites: HrNamed[];
  /** Vacant, open positions without an open requisition. Without hr:view: those in departments the caller heads or belongs to, or reporting to them. */
  positions: Array<{ id: string; code: string; title: string; departmentId: string; siteId: string | null; employmentType: EmploymentTypeKey; budgeted: boolean; vacantDays: number | null; replaces: HrOrgPerson | null }>;
  /** A requisition must name a position (workspace setting). */
  positionRequired: boolean;
  /** People who may be a recruiter (hr:hiring). */
  recruiters: HrOrgPerson[];
  /** The JOB_DESCRIPTION switch is on and AI is available. */
  aiDraft: boolean;
  /** Phase 4: the currency a new pay range starts with, and whether pay can be stored at all (HR encryption keys). */
  currency: HrPayCurrency;
  payReady: boolean;
}

/** The path a requisition would take if submitted now. Same rules as submission. `requisitionId`: an existing one being edited. */
export const hrRequisitionPathSchema = z.strictObject({ positionId: id.nullable(), departmentId: id, openings: z.number().int().min(1).max(50), hireBy: day, replacesId: id.nullable().optional(), requisitionId: id.optional() });
export type HrRequisitionPathInput = z.infer<typeof hrRequisitionPathSchema>;
export interface HrRequisitionPath extends HrChainTestResult {
  inBudget: boolean;
  /** One plain sentence: why it is or is not in budget. With figures only for hr:view and the head of the department. */
  budgetNote: string;
}

/* ---------- Job description help ---------- */

export const hrJobDraftInputSchema = z.strictObject({
  title: required("Enter the title.", 120),
  departmentId: id,
  employmentType,
  experienceMin: years,
  experienceMax: years.nullable(),
  skills
});
export type HrJobDraftInput = z.infer<typeof hrJobDraftInputSchema>;
export interface HrJobDraft {
  text: string;
}

export interface HrWordingFlag {
  /** As written in the text. */
  phrase: string;
  /** Why it may put people off, with a suggestion. */
  advice: string;
}

/** A fixed list, not AI: the same text always gets the same answer. */
const WORDING: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:rock ?star|ninja|guru|wizard)\b/giu, "Name the skill instead, for example “experienced engineer”."],
  [/\b(?:young|youthful|energetic|digital native|recent graduate)s?\b/giu, "Can read as an age limit. Describe the work or the experience needed."],
  [/\b(?:he|his|him|she|her)\b/giu, "Use “you” or “they”."],
  [/\b(?:salesman|saleswoman|chairman|manpower|foreman|waitress|office boy|lady|ladies|gentlemen|guys)\b/giu, "Use a neutral title."],
  [/\b(?:male|female)s?(?: candidates?)?(?: only)?\b/giu, "Do not limit a role by gender unless the law requires it."],
  [/\b(?:unmarried|bachelors? only|single candidates?)\b/giu, "Marital status is not a job requirement."],
  [/\b(?:native english speaker|mother tongue)\b/giu, "Say the level of the language the work needs."],
  [/\b(?:work hard,? play hard|aggressive|dominant|crush(?:ing)? it)\b/giu, "May put people off. Say what the work is like."]
];

export function hrWordingFlags(text: string): HrWordingFlag[] {
  const found = new Map<string, HrWordingFlag & { at: number }>();
  for (const [pattern, advice] of WORDING) {
    for (const match of text.matchAll(pattern)) {
      const key = match[0].toLocaleLowerCase("en");
      if (!found.has(key)) found.set(key, { phrase: match[0], advice, at: match.index });
    }
  }
  return [...found.values()].sort((a, b) => a.at - b.at).map(({ phrase, advice }) => ({ phrase, advice }));
}
