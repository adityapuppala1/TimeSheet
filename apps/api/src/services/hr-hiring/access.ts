/**
 * Who may do what with a job and its candidates (programme phase 3 D3), by relation to the job:
 *   read:    hr:view, its recruiter while their role holds hr:hiring, its hiring manager.
 *   work:    hr:hiring and (its recruiter, or hr:config).
 *   team:    work, or its hiring manager.
 *   contact: hr:view, or work. A hiring manager gets no contact details.
 *   pay:     work.
 * Not allowed to read is the 404 of an unknown id; allowed to read but not to act is 403.
 */
import type { Prisma } from "@prisma/client";
import { permissions } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";

type Tx = Prisma.TransactionClient;
export type HrJobRecord = Prisma.HrJobGetPayload<object>;
/** As the tenant client returns it: without what was sent, the expected pay and the address hash (TENANT_CLIENT_OMIT). */
export type HrApplicationRecord = Omit<Prisma.HrApplicationGetPayload<object>, "sentName" | "sentPhone" | "expectedPayEnc" | "ipHash">;

export const hrForbidden = () => new AppError(403, "Forbidden");
export const hrJobNotFound = () => new AppError(404, "This job was not found.", { code: "HR_JOB_NOT_FOUND" });
export const hrApplicationNotFound = () => new AppError(404, "This application was not found.", { code: "HR_APPLICATION_NOT_FOUND" });

export interface HrJobAccess {
  read: boolean;
  work: boolean;
  team: boolean;
  contact: boolean;
  pay: boolean;
}
export type HrJobNeed = "read" | "team" | "work";

/** Runs every job: hr:hiring with hr:config. */
const runsAll = (viewer: HrViewer) => may(viewer, permissions.HR_HIRING) && may(viewer, permissions.HR_CONFIG);

export function hrJobAccessOf(viewer: HrViewer, job: { recruiterId: string; hiringManagerId: string }): HrJobAccess {
  const work = runsAll(viewer) || (may(viewer, permissions.HR_HIRING) && job.recruiterId === viewer.id);
  const manages = job.hiringManagerId === viewer.id;
  const contact = work || may(viewer, permissions.HR_VIEW);
  return { read: contact || manages, work, team: work || manages, contact, pay: work };
}

/** The jobs whose candidates' contact details this person may see. */
export function contactHrJobs(viewer: HrViewer): Prisma.HrJobWhereInput {
  if (may(viewer, permissions.HR_VIEW) || runsAll(viewer)) return {};
  // An impossible id: no key, no job.
  return { recruiterId: may(viewer, permissions.HR_HIRING) ? viewer.id : "" };
}

/** The jobs this person may work on. */
export function workHrJobs(viewer: HrViewer): Prisma.HrJobWhereInput {
  if (runsAll(viewer)) return {};
  return { recruiterId: may(viewer, permissions.HR_HIRING) ? viewer.id : "" };
}

/** The jobs this person may see. */
export function visibleHrJobs(viewer: HrViewer): Prisma.HrJobWhereInput {
  const contact = contactHrJobs(viewer);
  return Object.keys(contact).length === 0 ? {} : { OR: [contact, { hiringManagerId: viewer.id }] };
}

/** Open jobs every active person may refer somebody to: not those only reachable by their link. */
export const hrReferralJobsWhere = (): Prisma.HrJobWhereInput => ({ status: "OPEN", visibility: { in: ["PUBLIC", "INTERNAL"] }, OR: [{ closesOn: null }, { closesOn: { gte: hrToday() } }] });

/** The same as a filter on applications, which name their job by id only. */
export async function hrApplicationsOf(jobs: Prisma.HrJobWhereInput): Promise<Prisma.HrApplicationWhereInput> {
  if (Object.keys(jobs).length === 0) return { erasedAt: null };
  const rows = await prisma.hrJob.findMany({ where: jobs, select: { id: true } });
  return { erasedAt: null, jobId: { in: rows.map((r) => r.id) } };
}

function assertAccess(access: HrJobAccess, need: HrJobNeed, notFound: () => AppError): void {
  if (!access.read) throw notFound();
  if (!access[need]) throw hrForbidden();
}

export async function loadHrJobFor(viewer: HrViewer, jobId: string, need: HrJobNeed, db: Tx = prisma): Promise<{ job: HrJobRecord; access: HrJobAccess }> {
  const job = await db.hrJob.findUnique({ where: { id: jobId } });
  if (!job) throw hrJobNotFound();
  const access = hrJobAccessOf(viewer, job);
  assertAccess(access, need, hrJobNotFound);
  return { job, access };
}

/** An erased application is unknown to everyone. */
export async function loadHrApplicationFor(viewer: HrViewer, applicationId: string, need: HrJobNeed, db: Tx = prisma): Promise<{ application: HrApplicationRecord; job: HrJobRecord; access: HrJobAccess }> {
  const application = await db.hrApplication.findUnique({ where: { id: applicationId } });
  if (!application || application.erasedAt !== null) throw hrApplicationNotFound();
  const job = await db.hrJob.findUniqueOrThrow({ where: { id: application.jobId } });
  const access = hrJobAccessOf(viewer, job);
  assertAccess(access, need, hrApplicationNotFound);
  return { application, job, access };
}

/** Row lock on a job. LOCK ORDER: hr-approval-requests/subjects.ts. */
export async function lockHrJob(tx: Tx, id: string): Promise<HrJobRecord | null> {
  await tx.$queryRaw`SELECT id FROM \`HrJob\` WHERE id = ${id} FOR UPDATE`;
  return tx.hrJob.findUnique({ where: { id } });
}

/** The job then the application, both locked, and the caller's access checked again on what they say now. */
export async function lockHrApplicationFor(tx: Tx, viewer: HrViewer, applicationId: string, need: HrJobNeed) {
  const before = await loadHrApplicationFor(viewer, applicationId, need, tx);
  await lockHrJob(tx, before.job.id);
  await tx.$queryRaw`SELECT id FROM \`HrApplication\` WHERE id = ${before.application.id} FOR UPDATE`;
  return loadHrApplicationFor(viewer, before.application.id, need, tx);
}

/** People who may be a job's recruiter: active, with hr:hiring in any role they hold. */
export const HR_RECRUITER_WHERE: Prisma.UserWhereInput = { AND: [HR_ORG_PERSON_WHERE, holdsRoleWhere(grants(permissions.HR_HIRING))] };

export async function listHrRecruiters() {
  const rows = await prisma.user.findMany({ where: HR_RECRUITER_WHERE, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, avatarUrl: true } });
  return rows.map((r) => ({ ...r, active: true }));
}

/** An exact match on purpose: the id column ignores case, and access compares ids exactly. */
export async function isHrRecruiter(db: Tx, id: string): Promise<boolean> {
  return (await db.user.findFirst({ where: { AND: [{ id }, HR_RECRUITER_WHERE] }, select: { id: true } }))?.id === id;
}
