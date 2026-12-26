/**
 * Pure rules for Hiring (HRMS programme phase 3): the menu, the job form, the board move, candidate and apply forms,
 * the CSV import and the settings editor. Contract: packages/shared/src/hrms-hiring.ts.
 *
 * NOTHING HERE SORTS OR SCORES A CANDIDATE: cards keep the order the server sent (time of application).
 */
import {
  HR_RESUME_MAX_BYTES,
  hrCandidateAddSchema,
  hrJobInputSchema,
  hrPublicApplicationSchema,
  hrReferralSchema,
  type HrApplicationCard,
  type HrBoardView,
  type HrCandidateAddInput,
  type HrCandidateImportInput,
  type HrHiringAccess,
  type HrHiringSettingsInput,
  type HrHiringSettingsView,
  type HrJobInput,
  type HrJobStart,
  type HrJobView,
  type HrJobVisibility,
  type HrPublicApplicationInput,
  type HrReferralInput,
  type HrResumeFill,
  type HrScreeningQuestion,
  type HrWorkMode
} from "@timesheet/shared";
import { toCsv } from "./csv-export";
import { fieldErrors } from "./hr-organisation";
import { hiringMenuVisible } from "./hr-requisitions";

/* ---------- Menu ---------- */

export interface HiringMenus {
  requisitions: boolean;
  dashboard: boolean;
  jobs: boolean;
  refer: boolean;
}

/** Which Hiring entries this person gets. With the module off, only what they can still read. */
export function hiringMenus(access: HrHiringAccess | undefined): HiringMenus {
  if (!access) return { requisitions: false, dashboard: false, jobs: false, refer: false };
  const jobs = access.jobs || (access.hiring && (access.recruits || access.seesAll));
  return {
    requisitions: hiringMenuVisible(access),
    dashboard: jobs && (access.seesAll || access.recruits),
    jobs,
    refer: access.hiring && access.refer
  };
}

/* ---------- Wording ---------- */

export function daysCount(n: number): string {
  return n === 1 ? "1 day" : `${n} days`;
}

export function experienceRange(min: number, max: number | null): string {
  if (max === null) return min === 0 ? "Any experience" : `${min} years or more`;
  return `${min} to ${max} years`;
}

export function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/* ---------- Board ---------- */

/**
 * The board with one card moved, shown while the server is asked. The other cards keep their order; the moved one goes
 * where the server will put it: in order of application.
 */
export function moveOnBoard(board: HrBoardView, applicationId: string, toStageId: string): HrBoardView {
  const from = board.columns.find((c) => c.items.some((i) => i.id === applicationId));
  const to = board.columns.find((c) => c.stage.id === toStageId);
  const card = from?.items.find((i) => i.id === applicationId);
  if (!from || !to || !card || from === to) return board;
  const status = to.stage.kind === "HIRED" ? "HIRED" : "ACTIVE";
  const moved: HrApplicationCard = { ...card, stageId: toStageId, status, stageDays: 0, waiting: false };
  return {
    columns: board.columns.map((column) => {
      if (column === from) return { ...column, total: column.total - 1, items: column.items.filter((i) => i.id !== applicationId) };
      if (column !== to) return column;
      const later = column.items.findIndex((i) => i.appliedAt > moved.appliedAt);
      const at = later < 0 ? column.items.length : later;
      return { ...column, total: column.total + 1, items: [...column.items.slice(0, at), moved, ...column.items.slice(at)] };
    })
  };
}

/* ---------- Job form ---------- */

export interface JobDraft {
  title: string;
  description: string;
  skills: string[];
  experienceMin: string;
  experienceMax: string;
  location: string;
  workMode: HrWorkMode;
  visibility: HrJobVisibility;
  closesOn: string;
  pipelineId: string;
  questions: HrScreeningQuestion[];
  recruiterId: string;
}

/** A new job, filled from its approved requisition. */
export function jobDraftFromStart(start: HrJobStart, pipelineId: string, meId: string): JobDraft {
  return {
    title: start.title,
    description: start.description,
    skills: start.skills,
    experienceMin: String(start.experienceMin),
    experienceMax: start.experienceMax === null ? "" : String(start.experienceMax),
    location: start.site?.name ?? "",
    workMode: "ONSITE",
    visibility: "PUBLIC",
    closesOn: "",
    pipelineId,
    questions: [],
    recruiterId: start.recruiter?.id ?? meId
  };
}

export function jobDraftFromView(job: HrJobView): JobDraft {
  return {
    title: job.title,
    description: job.description,
    skills: job.skills,
    experienceMin: String(job.experienceMin),
    experienceMax: job.experienceMax === null ? "" : String(job.experienceMax),
    location: job.location,
    workMode: job.workMode,
    visibility: job.visibility,
    closesOn: job.closesOn?.slice(0, 10) ?? "",
    pipelineId: job.pipelineId,
    questions: job.questions,
    recruiterId: job.recruiter?.id ?? ""
  };
}

const wholeNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : -1);

export function parseJobDraft(d: JobDraft): { input: HrJobInput | null; errors: Record<string, string> } {
  const parsed = hrJobInputSchema.safeParse({
    ...d,
    experienceMin: wholeNumber(d.experienceMin),
    experienceMax: d.experienceMax.trim() === "" ? null : wholeNumber(d.experienceMax),
    closesOn: d.closesOn || null,
    questions: d.questions.map((q) => ({ ...q, options: q.type === "CHOICE" ? q.options.map((o) => o.trim()).filter(Boolean) : [] }))
  });
  if (parsed.success) return { input: parsed.data, errors: {} };
  const errors = fieldErrors(parsed.error.issues);
  if (errors.recruiterId) errors.recruiterId = "Choose the recruiter.";
  if (errors.pipelineId) errors.pipelineId = "Choose a pipeline.";
  const skill = Object.keys(errors).find((k) => k.startsWith("skills."));
  if (skill) errors.skills ??= errors[skill];
  return { input: null, errors };
}

/** A new id for a settings item or a question. The server never changes it afterwards. */
export function newItemId(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 20);
}

/** The list with the item at `index` moved one place up (-1) or down (+1). */
export function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  const next = [...items];
  if (target < 0 || target >= next.length) return [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/* ---------- Details a person types about a candidate ---------- */

export interface PersonDraft {
  name: string;
  email: string;
  phone: string;
  currentCompany: string;
  currentTitle: string;
  experienceYears: string;
  noticeDays: string;
  location: string;
}

export const EMPTY_PERSON: PersonDraft = { name: "", email: "", phone: "", currentCompany: "", currentTitle: "", experienceYears: "", noticeDays: "", location: "" };

const decimal = (text: string) => {
  const t = text.trim();
  if (t === "") return null;
  return /^\d+(\.\d)?$/.test(t) ? Number(t) : -1;
};
const wholeOrNull = (text: string) => (text.trim() === "" ? null : wholeNumber(text));

export function personValues(d: PersonDraft) {
  return {
    name: d.name,
    email: d.email,
    phone: d.phone.trim(),
    currentCompany: d.currentCompany,
    currentTitle: d.currentTitle,
    experienceYears: decimal(d.experienceYears),
    noticeDays: wholeOrNull(d.noticeDays),
    location: d.location
  };
}

/** What was read from a résumé, put only where the person has not typed. */
export function withResumeFill<T extends PersonDraft>(d: T, fill: HrResumeFill): T {
  const keep = (typed: string, read: string) => (typed.trim() === "" ? read : typed);
  return {
    ...d,
    name: keep(d.name, fill.name),
    email: keep(d.email, fill.email),
    phone: keep(d.phone, fill.phone),
    currentCompany: keep(d.currentCompany, fill.currentCompany),
    currentTitle: keep(d.currentTitle, fill.currentTitle),
    experienceYears: keep(d.experienceYears, fill.experienceYears === null ? "" : String(fill.experienceYears)),
    location: keep(d.location, fill.location)
  };
}

/** Why a chosen file cannot be sent, or null. The server checks the content itself. */
export function resumeProblem(file: { name: string; size: number }): string | null {
  if (!/\.(pdf|docx)$/i.test(file.name)) return "Choose a PDF or Word (.docx) file.";
  if (file.size > HR_RESUME_MAX_BYTES) return "That file is over 5 MB. Choose a smaller one.";
  if (file.size === 0) return "That file is empty. Choose another one.";
  return null;
}

export interface CandidateAddDraft extends PersonDraft {
  jobId: string;
  expectedPay: string;
  sourceId: string;
  personInformed: boolean;
}

export function parseCandidateAdd(d: CandidateAddDraft): { input: HrCandidateAddInput | null; errors: Record<string, string> } {
  const parsed = hrCandidateAddSchema.safeParse({ ...personValues(d), jobId: d.jobId, expectedPay: d.expectedPay, sourceId: d.sourceId || null, personInformed: d.personInformed });
  if (parsed.success) return { input: parsed.data, errors: {} };
  const errors = fieldErrors(parsed.error.issues);
  if (errors.jobId) errors.jobId = "Choose a job.";
  return { input: null, errors };
}

export interface ReferralDraft {
  name: string;
  email: string;
  phone: string;
  relationship: string;
  note: string;
  personAgreed: boolean;
}

export function parseReferral(d: ReferralDraft, jobId: string, file: File | null): { input: HrReferralInput | null; errors: Record<string, string> } {
  const parsed = hrReferralSchema.safeParse({ ...d, phone: d.phone.trim(), jobId });
  const errors = parsed.success ? {} : fieldErrors(parsed.error.issues);
  if (!file) errors.resume = "Attach their résumé.";
  if (!parsed.success || !file) return { input: null, errors };
  return { input: parsed.data, errors };
}

/* ---------- The public application ---------- */

export interface ApplyDraft extends PersonDraft {
  expectedPay: string;
  answers: Record<string, string>;
  acceptNotice: boolean;
  keepForOtherJobs: boolean;
  website: string;
}

export const EMPTY_APPLY: ApplyDraft = { ...EMPTY_PERSON, expectedPay: "", answers: {}, acceptNotice: false, keepForOtherJobs: false, website: "" };

export function parseApply(
  d: ApplyDraft,
  questions: readonly HrScreeningQuestion[],
  noticeHash: string,
  source: string | null,
  file: File | null
): { input: HrPublicApplicationInput | null; errors: Record<string, string> } {
  const answers: Record<string, string> = {};
  for (const q of questions) {
    const answer = d.answers[q.id]?.trim() ?? "";
    if (answer) answers[q.id] = answer;
  }
  const parsed = hrPublicApplicationSchema.safeParse({
    ...personValues(d),
    expectedPay: d.expectedPay,
    answers,
    noticeHash,
    acceptNotice: d.acceptNotice,
    keepForOtherJobs: d.keepForOtherJobs,
    source: source ?? undefined,
    website: d.website || undefined
  });
  const errors = parsed.success ? {} : fieldErrors(parsed.error.issues);
  for (const q of questions) {
    if (q.required && !answers[q.id]) errors[`answers.${q.id}`] = "Answer this question.";
    else if (q.type === "NUMBER" && answers[q.id] && !/^\d+(\.\d+)?$/.test(answers[q.id])) errors[`answers.${q.id}`] = "Enter a number.";
  }
  if (!file) errors.resume = "Attach your résumé.";
  if (!parsed.success || Object.keys(errors).length > 0) return { input: null, errors };
  return { input: parsed.data, errors };
}

/** What a stranger is told when the careers page refuses. Plain, and never about what they typed. */
export function careersError(error: unknown): { kind: "gone" | "notice" | "large" | "busy" | "other"; message: string } {
  const response = (error as { response?: { status?: number; data?: { code?: string; message?: string } } })?.response;
  const status = response?.status;
  if (status === 404) return { kind: "gone", message: "This job is no longer taking applications." };
  if (status === 409 && response?.data?.code === "HR_CAREERS_NOTICE_CHANGED") {
    return { kind: "notice", message: "The privacy notice changed while you were filling this in. Read it again, then accept it. What you typed is still here." };
  }
  if (status === 413) return { kind: "large", message: "That file is too large. Attach a PDF or Word file of up to 5 MB." };
  if (status === 429) return { kind: "busy", message: "Too many applications are arriving just now. Wait a few minutes, then try again." };
  return { kind: "other", message: response?.data?.message || "That did not go through. Try again." };
}

/* ---------- CSV import ---------- */

export const CANDIDATE_CSV_HEADERS = ["name", "email", "phone", "currentCompany", "currentTitle", "experienceYears", "noticeDays", "location"] as const;
type CsvKey = (typeof CANDIDATE_CSV_HEADERS)[number];

/** "Current company" and "current_company" both mean currentCompany. */
export function candidateCsvHeader(header: string): string {
  const bare = header.toLowerCase().replace(/[^a-z]/g, "");
  return CANDIDATE_CSV_HEADERS.find((key) => key.toLowerCase() === bare) ?? header.trim();
}

export function candidateCsvSample(): string {
  return toCsv(CANDIDATE_CSV_HEADERS, [["Asha Sample", "asha@example.com", "+91 90000 00001", "Sample Co", "Developer", "4", "30", "Pune"]]);
}

/** Parsed CSV records as the rows the server takes: every column present, blank when the file lacks it. */
export function candidateCsvRows(records: ReadonlyArray<Record<string, unknown>>): HrCandidateImportInput["rows"] {
  return records
    .filter((r) => Object.values(r).some((v) => String(v ?? "").trim() !== ""))
    .map((r) => Object.fromEntries(CANDIDATE_CSV_HEADERS.map((key: CsvKey) => [key, String(r[key] ?? "").trim()])) as HrCandidateImportInput["rows"][number]);
}

/* ---------- Settings ---------- */

/** The saved settings as the form sends them back: the read-only facts are dropped. */
export function toHiringSettingsInput(view: HrHiringSettingsView): HrHiringSettingsInput {
  return {
    version: view.version,
    pipelines: view.pipelines,
    rejectionReasons: view.rejectionReasons,
    sources: view.sources,
    careers: view.careers,
    candidateRetentionDays: view.candidateRetentionDays,
    talentPoolDays: view.talentPoolDays,
    reapplyDays: view.reapplyDays
  };
}
