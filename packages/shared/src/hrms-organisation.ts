/**
 * HRMS programme phase 1 (foundations): departments, designations, grades, employee code numbering, approval chains and
 * the People AI switches. Served under /api/hr/org, /api/hr/number-series and /api/hr/approval-chains; the switches change in the AI tab.
 * Plan: docs/superpowers/plans/2026-12-25-hrms-foundations.md.
 *
 * A person's department and designation stay the free text on User. A department (or designation) OWNS that text through its
 * name and its aliases, compared with `hrOrgTextKey`. Nothing here ever rewrites a person's text, so reports and imports
 * keep working and a later import of an old spelling still lands in the right department.
 */
import { z } from "zod";

/** The one comparison rule for organisation text, on the server and in the browser. */
export function hrOrgTextKey(text: string | null | undefined): string {
  return (text ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
}

const name = (label: string, max: number) => z.string().trim().min(1, `Enter the ${label}.`).max(max, `Keep the ${label} to ${max} characters or fewer.`);
const optionalText = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`).nullable();
const id = z.string().min(1).max(191);
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,8}$/, "Use 1 to 8 letters or numbers.");

/* ---------- Organisation ---------- */

export const hrDepartmentInputSchema = z.strictObject({
  name: name("department name", 120),
  code,
  parentId: id.nullable(),
  headId: id.nullable(),
  costCentre: optionalText(40)
});
export type HrDepartmentInput = z.infer<typeof hrDepartmentInputSchema>;

export const hrGradeInputSchema = z.strictObject({
  name: name("grade name", 60),
  /** Lower is more junior. */
  rank: z.number().int().min(1, "Enter a whole number from 1 to 999.").max(999, "Enter a whole number from 1 to 999.")
});
export type HrGradeInput = z.infer<typeof hrGradeInputSchema>;

export const hrDesignationInputSchema = z.strictObject({
  name: name("designation", 120),
  gradeId: id.nullable(),
  jobFamily: optionalText(80)
});
export type HrDesignationInput = z.infer<typeof hrDesignationInputSchema>;

export interface HrOrgPerson {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** false when the account was deactivated or deleted: approvals then use the chain's fallback. */
  active: boolean;
}

export interface HrDepartmentView {
  id: string;
  name: string;
  code: string;
  parentId: string | null;
  head: HrOrgPerson | null;
  costCentre: string | null;
  /** Other spellings that count as this department. */
  aliases: string[];
  /** Active people whose department text is this name or an alias (sub-departments not included). */
  people: number;
  archived: boolean;
}

export interface HrGradeView {
  id: string;
  name: string;
  rank: number;
  designations: number;
  archived: boolean;
}

export interface HrDesignationView {
  id: string;
  name: string;
  grade: { id: string; name: string } | null;
  jobFamily: string | null;
  aliases: string[];
  people: number;
  archived: boolean;
}

export const hrOrgAliasKinds = ["DEPARTMENT", "DESIGNATION"] as const;
export type HrOrgAliasKind = (typeof hrOrgAliasKinds)[number];

/** Text typed on people's records that belongs to no department (or designation) yet. */
export interface HrUnmatchedText {
  kind: HrOrgAliasKind;
  text: string;
  people: number;
  /** A suggestion only. HR confirms every match. */
  suggestion: { id: string; name: string; source: "rules" | "ai" } | null;
}

export interface HrOrganisationView {
  departments: HrDepartmentView[];
  designations: HrDesignationView[];
  grades: HrGradeView[];
  unmatched: HrUnmatchedText[];
  /** Active people with no department text at all. */
  peopleWithoutDepartment: number;
  /** The caller may edit (hr:manage and the module on). */
  canEdit: boolean;
  /** The AI matching switch is on and AI is available to this workspace. */
  aiMatching: boolean;
}

export const hrOrgAliasInputSchema = z.strictObject({ kind: z.enum(hrOrgAliasKinds), text: name("text", 191), targetId: id });
export type HrOrgAliasInput = z.infer<typeof hrOrgAliasInputSchema>;

/* ---------- Employee code numbering ---------- */

export const hrCodeSeparators = ["-", "/", ""] as const;
export const hrCodeYearModes = ["NONE", "YY", "YYYY"] as const;
export type HrCodeYearMode = (typeof hrCodeYearModes)[number];
export const hrSeriesScopes = ["DEFAULT", "FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const;
export type HrSeriesScope = (typeof hrSeriesScopes)[number];

export const hrNumberSeriesInputSchema = z
  .strictObject({
    enabled: z.boolean(),
    prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{0,8}$/, "Use up to 8 letters or numbers."),
    separator: z.enum(hrCodeSeparators),
    yearMode: z.enum(hrCodeYearModes),
    includeDepartment: z.boolean(),
    digits: z.number().int().min(3).max(8),
    nextNumber: z.number().int().min(1, "Enter 1 or more.").max(99_999_999, "This number is too large."),
    resetYearly: z.boolean(),
    /** The next number the form loaded with. When `nextNumber` still equals it, HR did not edit it, so the live counter is kept:
     *  codes given while the form was open are not handed back. */
    loadedNextNumber: z.number().int().optional()
  })
  .refine((s) => !s.resetYearly || s.yearMode !== "NONE", { path: ["resetYearly"], message: "Include the joining year to restart numbering each year." })
  .refine((s) => String(s.nextNumber).length <= s.digits, { path: ["nextNumber"], message: "The next number has more digits than the code allows." });
export type HrNumberSeriesInput = z.infer<typeof hrNumberSeriesInputSchema>;

export interface HrNumberSeriesView extends Omit<HrNumberSeriesInput, "loadedNextNumber"> {
  scope: HrSeriesScope;
  /** The year the counter belongs to when it restarts yearly; null before the first code. */
  counterYear: number | null;
  updatedAt: string | null;
}

export type HrCodeFormat = Pick<HrNumberSeriesInput, "prefix" | "separator" | "yearMode" | "includeDepartment" | "digits">;

/** Pure: the code for one number. A missing department code is left out, never written as a blank part. */
export function formatHrEmployeeCode(format: HrCodeFormat, input: { number: number; joinYear: number; departmentCode: string | null }): string {
  const year = { NONE: "", YY: String(input.joinYear).slice(-2), YYYY: String(input.joinYear) }[format.yearMode];
  const department = format.includeDepartment ? (input.departmentCode ?? "") : "";
  return [format.prefix, year, department, String(input.number).padStart(format.digits, "0")].filter((part) => part !== "").join(format.separator);
}

/** What conversion will do for one pre-joiner. `preview` can change if someone else is converted first. */
export interface HrNextEmployeeCode {
  automatic: boolean;
  preview: string | null;
  /** hr:config may type a code instead, with a reason. */
  canOverride: boolean;
}

/* ---------- Approval chains ---------- */

export const hrApprovalChainKinds = ["REQUISITION", "POSITION", "OFFER", "EXPENSE", "GOAL_CHANGE"] as const;
export type HrApprovalChainKind = (typeof hrApprovalChainKinds)[number];
export const HR_APPROVAL_CHAIN_LABELS: Record<HrApprovalChainKind, string> = {
  REQUISITION: "Requisition",
  POSITION: "Position",
  OFFER: "Offer",
  EXPENSE: "Expense",
  GOAL_CHANGE: "Goal change"
};

export const hrChainApprovers = ["REPORTING_MANAGER", "DEPARTMENT_HEAD", "HR_APPROVER", "PERSON"] as const;
export type HrChainApprover = (typeof hrChainApprovers)[number];
export const hrChainConditions = ["ALWAYS", "NOT_IN_BUDGET"] as const;
export type HrChainCondition = (typeof hrChainConditions)[number];
export const HR_CHAIN_MAX_STEPS = 6;

export const hrChainStepSchema = z
  .strictObject({
    approver: z.enum(hrChainApprovers),
    /** Only for PERSON. */
    personId: id.nullable(),
    condition: z.enum(hrChainConditions),
    /** Working time is not counted: calendar days before the step goes to the fallback. */
    escalateAfterDays: z.number().int().min(1, "Enter 1 to 30 days.").max(30, "Enter 1 to 30 days.")
  })
  .refine((s) => (s.approver === "PERSON") === (s.personId !== null), { path: ["personId"], message: "Choose a person for this step." });
export type HrChainStep = z.infer<typeof hrChainStepSchema>;

export const hrApprovalChainInputSchema = z.strictObject({
  steps: z.array(hrChainStepSchema).min(1, "Add at least one step.").max(HR_CHAIN_MAX_STEPS, `Use ${HR_CHAIN_MAX_STEPS} steps or fewer.`),
  /** Who decides when a step finds nobody. */
  fallbackId: id
});
export type HrApprovalChainInput = z.infer<typeof hrApprovalChainInputSchema>;

export interface HrApprovalChainView {
  kind: HrApprovalChainKind;
  steps: Array<HrChainStep & { person: HrOrgPerson | null }>;
  fallback: HrOrgPerson | null;
  /** false until someone saves it; `steps` then holds the suggested default. */
  configured: boolean;
  /** Which feature uses it. Phase 1 ships none, so the page says so. */
  inUse: boolean;
  updatedAt: string | null;
}

export const hrChainTestInputSchema = z.strictObject({
  requesterId: id,
  inBudget: z.boolean(),
  /** The unsaved chain on screen; omitted = the saved one. */
  chain: hrApprovalChainInputSchema.optional()
});
export type HrChainTestInput = z.infer<typeof hrChainTestInputSchema>;

export const hrChainOutcomes = ["ASK", "FALLBACK", "SKIP_CONDITION", "SKIP_REPEAT"] as const;
export type HrChainOutcome = (typeof hrChainOutcomes)[number];

export interface HrChainTestStep {
  approver: HrChainApprover;
  outcome: HrChainOutcome;
  person: HrOrgPerson | null;
}
export interface HrChainTestResult {
  steps: HrChainTestStep[];
  /** true when nobody at all could decide (the fallback is the requester, or inactive): saving is allowed, submitting would not be. */
  blocked: boolean;
}

/* ---------- AI in People ---------- */

/** One switch per capability, all off at first. Later phases append. */
export const hrAiFeatures = ["DEPARTMENT_MATCH", "JOB_DESCRIPTION", "RESUME_FILL", "RESUME_EVIDENCE", "CANDIDATE_UPDATE",
  "INTERVIEW_QUESTIONS", "INTERVIEW_NOTES", "OFFER_WORDING",
  "DOCUMENT_CHECK", "JOINING_ANSWERS",
  "GOAL_WORDING", "REVIEW_COMMENT", "REVIEW_GAPS",
  "POLICY_ANSWERS", "CASE_REPLY", "CASE_CATEGORY", "RECEIPT_FILL",
  "EXIT_HANDOVER", "EXIT_THEMES",
  "HR_BRIEFING", "REPORT_QUESTIONS",
  "ANNOUNCEMENT_WORDING", "SURVEY_THEMES"
] as const;
export type HrAiFeature = (typeof hrAiFeatures)[number];
/** Switches whose helper is not built yet: hidden in the settings, and the API refuses to switch one on (409 HR_AI_NOT_READY).
 *  The phase that builds a helper deletes its line, and nothing else. */
export const HR_AI_FEATURES_NOT_READY: readonly HrAiFeature[] = [];
export function isHrAiFeatureReady(feature: HrAiFeature): boolean {
  // eslint-disable-next-line sonarjs/no-empty-collection -- the next phase that adds a switch puts it in the list first
  return !HR_AI_FEATURES_NOT_READY.includes(feature);
}
