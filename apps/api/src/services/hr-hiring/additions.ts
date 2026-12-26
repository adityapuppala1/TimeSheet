/**
 * What staff put in themselves (programme phase 3 D5, D10): one candidate, a file of candidates, a referral. All go through
 * intake.ts, so the rules on repeats are the ones of the careers page.
 *
 * The person confirms that the candidate knows. Nobody is emailed for an added or imported candidate; a referred one gets the
 * workspace's privacy notice. A referrer never learns whether that person had applied already.
 */
import {
  hrCandidateAddSchema,
  hrCandidateImportSchema,
  hrCandidateUpdateSchema,
  hrReferralSchema,
  type EmploymentTypeKey,
  type HrApplicationView,
  type HrCandidateImportInput,
  type HrCandidateImportResult,
  type HrCandidateUpdateInput,
  type HrReferralsView,
  type HrReferralState,
  type HrWorkMode
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { HR_ORG_PERSON_WHERE, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrForbidden, hrJobNotFound, hrReferralJobsWhere, loadHrJobFor, type HrJobRecord } from "./access.js";
import { hrStringsOf } from "./application-views.js";
import { getHrApplication } from "./applications.service.js";
import { holdHrResume } from "./files.js";
import { earlierHrApplication, isBeforeHrClosingDate, placeHrApplication, tellAboutNewApplication, type HrApplicationIntake } from "./intake.js";
import { getHrHiringSettings } from "./settings.js";

type Resume = { buffer: Buffer; originalName: string };

const exists = () => new AppError(409, "This person has already applied for this job. Open their application instead.", { code: "HR_APPLICATION_EXISTS" });
const jobNotOpen = () => new AppError(409, "This job is not open, so nobody can be added to it.", { code: "HR_JOB_STATE" });

/** Before the file is scanned and stored; intake.ts asks again under the job's lock. */
export async function assertTakesCandidates(actor: HrHiringActor, jobId: string): Promise<HrJobRecord> {
  const { job } = await loadHrJobFor(actor, jobId, "work");
  await assertHrmsModuleEnabled("hiring");
  if (job.status !== "OPEN" && job.status !== "ON_HOLD") throw jobNotOpen();
  return job;
}

export const byStaff = (actor: HrHiringActor) => ({ answers: null, keepForOtherJobs: null, notice: null, ipHash: null, byId: actor.id, referral: null });

export async function addHrCandidate(actor: HrHiringActor, body: unknown, resume: Resume | null): Promise<HrApplicationView> {
  const { jobId, name, email, phone, expectedPay, sourceId, currentCompany, currentTitle, experienceYears, noticeDays, location } = hrCandidateAddSchema.parse(body);
  const details = { currentCompany, currentTitle, experienceYears, noticeDays, location };
  await assertTakesCandidates(actor, jobId);
  const held = resume && (await holdHrResume(resume));
  const placed = await placeHrApplication({ ...byStaff(actor), jobId, origin: "ADDED", person: { name, email, phone }, details, expectedPay, sourceId }, held);
  if (placed.repeat) throw exists();
  return getHrApplication(actor, placed.applicationId);
}

/* ---------- Import ---------- */

type ImportRow = HrCandidateImportInput["rows"][number];

const NUMBER = /^\d{1,3}(?:[.,]\d{1,2})?$/;
const numberOf = (text: string): number | null | undefined => {
  const typed = text.trim();
  if (typed === "") return null;
  return NUMBER.test(typed) ? Number(typed.replace(",", ".")) : undefined;
};

function checkRow(row: ImportRow): HrCandidateUpdateInput | string {
  const experienceYears = numberOf(row.experienceYears);
  if (experienceYears === undefined) return "Enter the experience as a number of years.";
  const noticeDays = numberOf(row.noticeDays);
  if (noticeDays === undefined || !Number.isInteger(noticeDays ?? 0)) return "Enter the notice period as a whole number of days.";
  const parsed = hrCandidateUpdateSchema.safeParse({ ...row, experienceYears, noticeDays });
  return parsed.success ? parsed.data : (parsed.error.issues[0]?.message ?? "Check this row.");
}

/** Every row checked alone, then the emails against each other. A message never repeats what the file holds. */
function checkRows(rows: readonly ImportRow[]): { people: HrCandidateUpdateInput[]; errors: HrCandidateImportResult["errors"] } {
  const people: HrCandidateUpdateInput[] = [];
  const errors: HrCandidateImportResult["errors"] = [];
  const firstRowOf = new Map<string, number>();
  for (const [i, raw] of rows.entries()) {
    const row = i + 1;
    const checked = checkRow(raw);
    if (typeof checked === "string") {
      errors.push({ row, message: checked });
      continue;
    }
    const first = firstRowOf.get(checked.email);
    if (first === undefined) {
      firstRowOf.set(checked.email, row);
      people.push(checked);
    } else errors.push({ row, message: `This is the same email address as in row ${first}.` });
  }
  return { people, errors };
}

/** What an import would skip now, by the rule intake.ts applies when it is done. */
async function isRepeat(jobId: string, email: string, reapplyDays: number): Promise<boolean> {
  const person = await prisma.hrCandidate.findUnique({ where: { email }, select: { id: true } });
  return person !== null && (await earlierHrApplication(prisma, jobId, person.id, reapplyDays, new Date())) !== null;
}

/** One transaction a person. Stopped half way, the same file can be sent again: those already in are skipped. */
export async function importHrCandidates(actor: HrHiringActor, body: unknown): Promise<HrCandidateImportResult> {
  const input = hrCandidateImportSchema.parse(body);
  const job = await assertTakesCandidates(actor, input.jobId);
  const { people, errors } = checkRows(input.rows);
  if (errors.length > 0) return { added: 0, skipped: 0, errors };
  const { reapplyDays } = await getHrHiringSettings();
  let skipped = 0;
  for (const { name, email, phone, ...details } of people) {
    const repeat = input.dryRun
      ? await isRepeat(job.id, email, reapplyDays)
      : (await placeHrApplication({ ...byStaff(actor), jobId: job.id, origin: "IMPORT", person: { name, email, phone }, details, expectedPay: "", sourceId: input.sourceId })).repeat;
    if (repeat) skipped += 1;
  }
  const added = people.length - skipped;
  if (!input.dryRun) await auditTx(prisma, actor.id, "hr.candidates_imported", "HrJob", job.id, { jobId: job.id, counts: { added, skipped } }, ipOf(actor));
  return { added, skipped, errors: [] };
}

/* ---------- Referrals ---------- */

async function assertMayRefer(viewer: HrViewer): Promise<{ email: string }> {
  const person = await prisma.user.findFirst({ where: { AND: [{ id: viewer.id }, HR_ORG_PERSON_WHERE] }, select: { email: true } });
  if (!person) throw hrForbidden();
  await assertHrmsModuleEnabled("hiring");
  return person;
}

export async function getHrReferrals(viewer: HrViewer): Promise<HrReferralsView> {
  await assertMayRefer(viewer);
  const jobs = await prisma.hrJob.findMany({ where: hrReferralJobsWhere(), orderBy: [{ openedAt: "desc" }, { code: "desc" }] });
  const [departments, mine] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { id: { in: jobs.map((j) => j.departmentId) } }, select: { id: true, name: true } }),
    referredBy(viewer.id)
  ]);
  return {
    jobs: jobs.map((j) => ({
      id: j.id,
      title: j.title,
      department: departments.find((d) => d.id === j.departmentId)?.name ?? "",
      location: j.location,
      workMode: j.workMode as HrWorkMode,
      employmentType: j.employmentType as EmploymentTypeKey,
      experienceMin: j.experienceMin,
      experienceMax: j.experienceMax,
      skills: hrStringsOf(j.skills),
      description: j.description,
      closesOn: j.closesOn?.toISOString().slice(0, 10) ?? null
    })),
    mine
  };
}

function stateOf(a: { status: string; reachedKind: string }, jobClosed: boolean): HrReferralState {
  if (a.status === "HIRED") return "HIRED";
  if (a.status !== "ACTIVE" || jobClosed) return "CLOSED";
  return a.reachedKind === "APPLIED" ? "RECEIVED" : "IN_PROGRESS";
}

/**
 * Their own referrals, newest first, with the name as they typed it: never what the hiring team made of it. Someone who had already
 * applied is recorded on the earlier application (intake.ts#recordRepeat) and only ever shows as received or closed.
 */
async function referredBy(userId: string): Promise<HrReferralsView["mine"]> {
  const [own, repeats] = await Promise.all([
    prisma.hrApplication.findMany({ where: { referredById: userId, erasedAt: null }, select: { id: true, jobId: true, status: true, reachedKind: true, appliedAt: true, sentName: true } }),
    prisma.hrApplicationEvent.findMany({ where: { byId: userId, kind: "APPLIED_AGAIN", text: { not: null } }, select: { id: true, applicationId: true, at: true, text: true } })
  ]);
  const earlier = await prisma.hrApplication.findMany({ where: { id: { in: repeats.map((r) => r.applicationId) }, erasedAt: null }, select: { id: true, jobId: true } });
  const jobIdOf = new Map(earlier.map((a) => [a.id, a.jobId]));
  const jobs = await prisma.hrJob.findMany({ where: { id: { in: [...own.map((a) => a.jobId), ...jobIdOf.values()] } }, select: { id: true, title: true, status: true } });
  const jobOf = (id: string | undefined) => jobs.find((j) => j.id === id);
  const closed = (id: string | undefined) => jobOf(id)?.status === "CLOSED";
  const items = [
    ...own.map((a) => ({ id: a.id, name: a.sentName ?? "", job: jobOf(a.jobId)?.title ?? "", state: stateOf(a, closed(a.jobId)), at: a.appliedAt })),
    ...repeats
      .filter((r) => jobIdOf.has(r.applicationId))
      .map((r) => {
        const jobId = jobIdOf.get(r.applicationId);
        return { id: r.id, name: r.text ?? "", job: jobOf(jobId)?.title ?? "", state: (closed(jobId) ? "CLOSED" : "RECEIVED") as HrReferralState, at: r.at };
      })
  ];
  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).map(({ at, ...item }) => ({ ...item, referredAt: at.toISOString() }));
}

export async function referHrCandidate(actor: HrHiringActor, body: unknown, resume: Resume | null): Promise<HrReferralsView> {
  const { jobId, name, email, phone, relationship, note } = hrReferralSchema.parse(body);
  const me = await assertMayRefer(actor);
  if (me.email.trim().toLowerCase() === email) throw new AppError(422, "You cannot refer yourself. Ask the recruiter how to apply.", { code: "HR_REFERRAL_SELF" });
  if (!resume) throw new AppError(422, "Add their résumé.", { code: "HR_RESUME_INVALID" });
  const job = await prisma.hrJob.findUnique({ where: { id: jobId } });
  if (job?.status !== "OPEN" || job.visibility === "LINK" || !isBeforeHrClosingDate(job)) throw hrJobNotFound();
  const held = await holdHrResume(resume);
  const input: HrApplicationIntake = {
    ...byStaff(actor),
    jobId,
    origin: "REFERRAL",
    person: { name, email, phone },
    details: { currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "" },
    expectedPay: "",
    sourceId: null,
    referral: { relationship, note }
  };
  const placed = await placeHrApplication(input, held);
  if (!placed.repeat) runInBackground(tellReferred(placed), "hr-hiring");
  return getHrReferrals(actor);
}

async function tellReferred(placed: Parameters<typeof tellAboutNewApplication>[0]): Promise<void> {
  const { careers } = await getHrHiringSettings();
  await tellAboutNewApplication(placed, "hr.candidate_referred", { privacyNotice: careers.privacyNotice, contactEmail: careers.contactEmail ?? "" });
}
