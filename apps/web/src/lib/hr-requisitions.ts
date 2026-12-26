/** Pure rules for requisitions (HRMS programme phase 2): menu visibility, the form draft and skills. */
import {
  hrJobDraftInputSchema,
  hrRequisitionInputSchema,
  hrRequisitionPathSchema,
  type HrHiringAccess,
  type HrJobDraftInput,
  type HrRequisitionInput,
  type HrRequisitionOptions,
  type HrRequisitionPathInput,
  type HrRequisitionStatus,
  type HrRequisitionView
} from "@timesheet/shared";
import { fieldErrors } from "./hr-organisation";
import type { TagVariant } from "./hr-positions";

/** With hiring on: anyone who can raise or see one. With it off: only those who already have one. */
export function hiringMenuVisible(access: HrHiringAccess | undefined): boolean {
  if (!access) return false;
  // A recruiter sees the approved requisitions that name them or nobody.
  return access.hiring ? access.canRaise || access.seesAll || access.hasAny || access.recruits === true : access.hasAny;
}

export const HR_REQUISITION_STATUS_VARIANTS: Record<HrRequisitionStatus, TagVariant | "destructive"> = {
  DRAFT: "muted",
  PENDING: "info",
  APPROVED: "success",
  REJECTED: "destructive",
  CANCELLED: "muted"
};

/**
 * The time zone a value is shown in: a day means the same day everywhere, an instant falls on the reader's own day.
 * Midnight UTC exactly is a day that was sent as an instant.
 */
export const dayZone = (value: string): string | undefined => (value.length === 10 || value.endsWith("T00:00:00.000Z") ? "UTC" : undefined);

/** A day ("2027-02-15") or an instant, as "15 Feb 2027". */
export function longDay(value: string): string {
  const at = new Date(value.length === 10 ? `${value}T12:00:00Z` : value);
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: dayZone(value) });
}

export interface RequisitionDraft {
  positionId: string;
  title: string;
  departmentId: string;
  siteId: string;
  openings: string;
  employmentType: string;
  reason: "NEW" | "REPLACEMENT";
  replaces: { id: string; name: string } | null;
  hireBy: string;
  experienceMin: string;
  experienceMax: string;
  skills: string[];
  justification: string;
  hiringManager: { id: string; name: string } | null;
  /** "" = decided when the job is opened. */
  recruiterId: string;
  description: string;
}

export function emptyRequisitionDraft(me: { id: string; name: string } | null): RequisitionDraft {
  return { positionId: "", title: "", departmentId: "", siteId: "", openings: "1", employmentType: "FULL_TIME", reason: "NEW", replaces: null, hireBy: "", experienceMin: "0", experienceMax: "", skills: [], justification: "", hiringManager: me, recruiterId: "", description: "" };
}

const person = (p: { id: string; name: string } | null) => (p ? { id: p.id, name: p.name } : null);

export function toRequisitionDraft(r: HrRequisitionView): RequisitionDraft {
  return {
    positionId: r.position?.id ?? "",
    title: r.title,
    departmentId: r.department.id,
    siteId: r.site?.id ?? "",
    openings: String(r.openings),
    employmentType: r.employmentType,
    reason: r.reason,
    replaces: person(r.replaces),
    hireBy: r.hireBy,
    experienceMin: String(r.experienceMin),
    experienceMax: r.experienceMax === null ? "" : String(r.experienceMax),
    skills: r.skills,
    justification: r.justification,
    hiringManager: person(r.hiringManager),
    recruiterId: r.recruiter?.id ?? "",
    description: r.description
  };
}

/** Choosing a position fills what it already says, and takes back who the previous one replaced. "" clears only that and the link. */
export function withPosition(d: RequisitionDraft, positions: HrRequisitionOptions["positions"], positionId: string): RequisitionDraft {
  const p = positions.find((x) => x.id === positionId);
  const previous = positions.find((x) => x.id === d.positionId)?.replaces;
  const base: RequisitionDraft = previous && previous.id === d.replaces?.id ? { ...d, reason: "NEW", replaces: null } : d;
  if (!p) return { ...base, positionId };
  const filled = { ...base, positionId, title: p.title, departmentId: p.departmentId, siteId: p.siteId ?? "", employmentType: p.employmentType, openings: "1" };
  return p.replaces ? { ...filled, reason: "REPLACEMENT", replaces: person(p.replaces) } : filled;
}

const wholeNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : -1);

export function parseRequisitionDraft(d: RequisitionDraft): { input: HrRequisitionInput | null; errors: Record<string, string> } {
  const parsed = hrRequisitionInputSchema.safeParse({
    positionId: d.positionId || null,
    title: d.title,
    departmentId: d.departmentId,
    siteId: d.siteId || null,
    openings: wholeNumber(d.openings),
    employmentType: d.employmentType,
    reason: d.reason,
    replacesId: d.reason === "REPLACEMENT" ? (d.replaces?.id ?? null) : null,
    hireBy: d.hireBy,
    experienceMin: wholeNumber(d.experienceMin),
    experienceMax: d.experienceMax.trim() === "" ? null : wholeNumber(d.experienceMax),
    skills: d.skills,
    justification: d.justification,
    hiringManagerId: d.hiringManager?.id ?? "",
    recruiterId: d.recruiterId || null,
    description: d.description
  });
  const errors = parsed.success ? {} : fieldErrors(parsed.error.issues);
  // The schema cannot know a replacement was chosen with nobody picked: it sends null.
  if (d.reason === "REPLACEMENT" && !d.replaces) errors.replacesId = "Choose who this replaces.";
  if (errors.departmentId) errors.departmentId = "Choose a department.";
  if (errors.hiringManagerId) errors.hiringManagerId = "Choose the hiring manager.";
  const skill = Object.keys(errors).find((k) => k.startsWith("skills."));
  if (skill) errors.skills ??= errors[skill];
  if (!parsed.success || Object.keys(errors).length > 0) return { input: null, errors };
  return { input: parsed.data, errors };
}

/** What the approval preview needs, or null while the draft cannot be checked yet. */
export function pathInput(d: RequisitionDraft, requisitionId: string | null = null): HrRequisitionPathInput | null {
  const parsed = hrRequisitionPathSchema.safeParse({ positionId: d.positionId || null, departmentId: d.departmentId, openings: wholeNumber(d.openings), hireBy: d.hireBy, replacesId: d.reason === "REPLACEMENT" ? (d.replaces?.id ?? null) : null, requisitionId: requisitionId ?? undefined });
  return parsed.success ? parsed.data : null;
}

export function jobDraftInput(d: RequisitionDraft): HrJobDraftInput | null {
  const parsed = hrJobDraftInputSchema.safeParse({
    title: d.title,
    departmentId: d.departmentId,
    employmentType: d.employmentType,
    experienceMin: wholeNumber(d.experienceMin),
    experienceMax: d.experienceMax.trim() === "" ? null : wholeNumber(d.experienceMax),
    skills: d.skills
  });
  return parsed.success ? parsed.data : null;
}

/** Typed text as skills: split on commas, no repeats whatever the case, at most 20. */
export function addSkills(current: readonly string[], typed: string): string[] {
  const out = [...current];
  const seen = new Set(out.map((s) => s.toLocaleLowerCase("en")));
  for (const part of typed.split(",")) {
    const skill = part.trim().slice(0, 60);
    const key = skill.toLocaleLowerCase("en");
    if (!skill || seen.has(key) || out.length >= 20) continue;
    seen.add(key);
    out.push(skill);
  }
  return out;
}
