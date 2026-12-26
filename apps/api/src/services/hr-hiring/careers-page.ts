/**
 * What a stranger sees of the careers page (hiring plan D8). Every door that is not open is the same 404: page or module off, a slug
 * nobody has, a job that is a draft, on hold, closed, internal, or past its last day. Only what the two contract types name leaves here.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { EmploymentTypeKey, HrCareersJob, HrCareersJobCard, HrCareersPage, HrJobVisibility, HrScreeningQuestion, HrWorkMode } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { departmentNames } from "../hr-approval-requests/subjects.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { isSubModuleAllowed } from "../module-access.service.js";
import { hrHiringAiOn, hrHiringAiSwitches } from "./ai/index.js";
import { hrCompanyName } from "./company.js";
import { getHrHiringSettings, type HrHiringSettings } from "./settings.js";

const MAX_JOBS = 200;
const SLUG = /^[a-z0-9_-]{16,120}$/i;

export const hrCareersNotFound = () => new AppError(404, "This page is not available. The job may no longer be open.", { code: "HR_CAREERS_NOT_FOUND" });
export const hrNoticeHash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const openTo = (visibilities: HrJobVisibility[]): Prisma.HrJobWhereInput => ({
  status: "OPEN",
  visibility: { in: visibilities },
  OR: [{ closesOn: null }, { closesOn: { gte: hrToday() } }]
});

const CARD = { slug: true, title: true, departmentId: true, location: true, workMode: true, employmentType: true, experienceMin: true, experienceMax: true, closesOn: true } satisfies Prisma.HrJobSelect;
type CardRow = Prisma.HrJobGetPayload<{ select: typeof CARD }>;

const cardOf = (job: CardRow, departments: ReadonlyMap<string, string>): HrCareersJobCard => ({
  slug: job.slug,
  title: job.title,
  department: departments.get(job.departmentId) ?? "",
  location: job.location,
  workMode: job.workMode as HrWorkMode,
  employmentType: job.employmentType as EmploymentTypeKey,
  experienceMin: job.experienceMin,
  experienceMax: job.experienceMax,
  closesOn: job.closesOn?.toISOString().slice(0, 10) ?? null
});

async function openPage(): Promise<HrHiringSettings> {
  // Without candidates (which need jobs) nobody could read an application, so nobody is asked to send one.
  const [on, inPlan, settings] = await Promise.all([isHrmsModuleOn("hiring"), isSubModuleAllowed("hiring.candidates"), getHrHiringSettings()]);
  if (!on || !inPlan || !settings.careers.enabled) throw hrCareersNotFound();
  return settings;
}

export async function getHrCareersPage(): Promise<HrCareersPage> {
  const { careers } = await openPage();
  const [company, rows] = await Promise.all([hrCompanyName(), prisma.hrJob.findMany({ where: openTo(["PUBLIC"]), orderBy: [{ openedAt: "desc" }, { id: "asc" }], take: MAX_JOBS, select: CARD })]);
  const departments = await departmentNames(prisma, rows.map((r) => r.departmentId));
  return { company, accent: careers.accent || null, headline: careers.headline, intro: careers.intro, jobs: rows.map((r) => cardOf(r, departments)), contactEmail: careers.contactEmail || null };
}

export interface HrOpenCareersJob {
  settings: HrHiringSettings;
  job: CardRow & { id: string; visibility: string; description: string; skills: string[]; questions: HrScreeningQuestion[] };
}

/** The job behind a public link, or the one 404. */
export async function loadHrCareersJob(slug: string): Promise<HrOpenCareersJob> {
  const settings = await openPage();
  const row = SLUG.test(slug) ? await prisma.hrJob.findFirst({ where: { slug, ...openTo(["PUBLIC", "LINK"]) }, select: { ...CARD, id: true, visibility: true, description: true, skills: true, questions: true } }) : null;
  if (!row) throw hrCareersNotFound();
  return { settings, job: { ...row, skills: row.skills as string[], questions: row.questions as unknown as HrScreeningQuestion[] } };
}

/** By the switches alone: a budget that is spent today does not change what may happen to a résumé tomorrow. */
async function aiNotice(): Promise<string[]> {
  const on = await hrHiringAiSwitches();
  return [
    ...(on.resumeFill ? ["If you choose to fill the form from your résumé, AI reads it to fill in the fields. You check them before you send."] : []),
    ...(on.evidence ? ["When our hiring team asks, AI points to where your résumé mentions the skills for this job. It does not score, rank or reject anyone."] : []),
    ...(on.update ? ["AI may help us draft an email to you about your application. A person checks and sends it."] : []),
    ...(on.notes ? ["AI may help an interviewer put their own notes of an interview in order, without your name or contact details. It does not rate anyone."] : [])
  ];
}

export async function getHrCareersJob({ settings, job }: HrOpenCareersJob): Promise<HrCareersJob> {
  const [company, departments, notice, ai] = await Promise.all([hrCompanyName(), departmentNames(prisma, [job.departmentId]), aiNotice(), hrHiringAiOn()]);
  return {
    ...cardOf(job, departments),
    company,
    accent: settings.careers.accent || null,
    description: job.description,
    skills: job.skills,
    process: settings.careers.process,
    questions: job.questions,
    privacyNotice: settings.careers.privacyNotice,
    noticeHash: hrNoticeHash(settings.careers.privacyNotice),
    aiNotice: notice,
    resumeFill: ai.resumeFill,
    contactEmail: settings.careers.contactEmail || null
  };
}
