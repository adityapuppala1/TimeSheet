/**
 * Jobs (programme phase 3 D4). One per approved requisition, whose openings, department and hiring manager it keeps.
 *
 * LOCKS (hr-approval-requests/subjects.ts): the settings row in share mode, HrRequisition, HrJob, then the HrCodeCounter row of JOB.
 * Opening a job holds that counter row while it counts the open jobs, so two openings cannot both take the plan's last place.
 * Closing never rejects anyone. Audits hold ids, codes, statuses and field names.
 */
import type { Prisma } from "@prisma/client";
import { closeHrPostingsTx } from "../hr-connectors/life.js";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  HR_JOB_PAGE_SIZE,
  hrJobCloseSchema,
  hrJobCreateSchema,
  hrJobInputSchema,
  hrJobStatuses,
  hrStrictObject,
  permissions,
  type EmploymentTypeKey,
  type HrJobAction,
  type HrJobCloseReason,
  type HrJobInput,
  type HrJobList,
  type HrJobOptions,
  type HrJobRow,
  type HrJobStart,
  type HrJobStatus,
  type HrJobView,
  type HrJobVisibility,
  type HrNamed,
  type HrScreeningQuestion,
  type HrWorkMode
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { lockHrRequisition } from "../hr-approval-requests/subjects.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { hrInterviewPlanAtOpening } from "../hr-interviews/plan.js";
import { assertHrJobWithoutOffer, hrArrangedApplications } from "../hr-offers/around.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday, nextHrCodes } from "../hr-positions/position-shared.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrForbidden, hrJobAccessOf, hrJobNotFound, isHrRecruiter, listHrRecruiters, loadHrJobFor, lockHrJob, visibleHrJobs, type HrJobRecord } from "./access.js";
import { hrHiringAiOn } from "./ai/index.js";
import { hrStringsOf } from "./application-views.js";
import { hrDaysBetween, hrStagesOf, hrWaitingWhere } from "./job-shared.js";
import { countOpenHrJobs, getHrHiringSettings, HR_COUNTED_JOB_STATUSES, hrSourcesInUse, maxOpenHrJobs, readHrHiringSettingsTx, type HrHiringSettings } from "./settings.js";

type Tx = Prisma.TransactionClient;
type RequisitionRow = Prisma.HrRequisitionGetPayload<object>;

const ENTITY = "HrJob";
const invalid = (message: string) => new AppError(422, message, { code: "HR_JOB_INVALID" });
const wrongState = (message: string) => new AppError(409, message, { code: "HR_JOB_STATE" });
const jobExists = () => new AppError(409, "This requisition already has a job.", { code: "HR_JOB_EXISTS" });
const requisitionNotFound = () => new AppError(404, "This requisition was not found.", { code: "HR_REQUISITION_NOT_FOUND" });
const overLimit = (max: number) =>
  new AppError(409, max === 0 ? "This workspace's plan includes no open jobs. Ask your administrator to change the plan." : `This workspace's plan allows ${max} open jobs at once, and jobs on hold count. Close one, or change the plan.`, {
    code: "HR_JOB_LIMIT"
  });

const dateOf = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOf = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

/* ---------- Reading ---------- */

const NAMED = { id: true, name: true } as const;
const namedIn = (list: readonly HrNamed[], id: string): HrNamed => list.find((e) => e.id === id) ?? { id, name: "Removed" };

async function countsOf(jobs: readonly HrJobRecord[], settings: HrHiringSettings, now: Date) {
  const jobId = { in: jobs.map((j) => j.id) };
  const arranged = await hrArrangedApplications(prisma, now);
  const [byStatus, waiting] = await Promise.all([
    prisma.hrApplication.groupBy({ by: ["jobId", "status"], where: { jobId }, _count: { _all: true } }),
    prisma.hrApplication.groupBy({ by: ["jobId"], where: hrWaitingWhere(jobs.map((j) => ({ id: j.id, stages: hrStagesOf(j, settings) })), now, arranged), _count: { _all: true } })
  ]);
  return {
    of: (id: string, status?: string) => byStatus.filter((g) => g.jobId === id && (status === undefined || g.status === status)).reduce((sum, g) => sum + g._count._all, 0),
    waiting: (id: string) => waiting.find((g) => g.jobId === id)?._count._all ?? 0
  };
}

/** Whether this person may add candidates to the job now: they work on it, it is running, and the module is on. */
const mayAddTo = (viewer: HrViewer, job: HrJobRecord, moduleOn: boolean) => moduleOn && HR_COUNTED_JOB_STATUSES.includes(job.status) && hrJobAccessOf(viewer, job).work;

async function rowsOf(viewer: HrViewer, jobs: readonly HrJobRecord[], settings: HrHiringSettings, moduleOn: boolean): Promise<Array<HrJobRow & { totalApplications: number }>> {
  if (jobs.length === 0) return [];
  const [counts, departments, people] = await Promise.all([
    countsOf(jobs, settings, new Date()),
    prisma.hrDepartment.findMany({ where: { id: { in: jobs.map((j) => j.departmentId) } }, select: NAMED }),
    loadHrOrgPeople(prisma, jobs.flatMap((j) => [j.recruiterId, j.hiringManagerId]))
  ]);
  return jobs.map((j) => ({
    id: j.id,
    code: j.code,
    title: j.title,
    department: namedIn(departments, j.departmentId),
    location: j.location,
    workMode: j.workMode as HrWorkMode,
    employmentType: j.employmentType as EmploymentTypeKey,
    visibility: j.visibility as HrJobVisibility,
    status: j.status as HrJobStatus,
    openings: j.openings,
    hired: counts.of(j.id, "HIRED"),
    active: counts.of(j.id, "ACTIVE"),
    waiting: counts.waiting(j.id),
    openedAt: j.openedAt?.toISOString() ?? null,
    closesOn: dayOf(j.closesOn),
    recruiter: hrOrgPersonOf(people, j.recruiterId),
    hiringManager: hrOrgPersonOf(people, j.hiringManagerId),
    canAdd: mayAddTo(viewer, j, moduleOn),
    totalApplications: counts.of(j.id)
  }));
}

const listQuery = hrStrictObject({
  status: z.enum(hrJobStatuses, "Choose one of the listed statuses.").optional(),
  q: z.string().max(100, "Use a shorter search.").optional(),
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page from 1.").optional()
});

export async function listHrJobs(viewer: HrViewer, query: unknown): Promise<HrJobList> {
  const input = listQuery.parse(query);
  const page = Number(input.page ?? "1");
  const q = (input.q ?? "").trim();
  const where: Prisma.HrJobWhereInput = { AND: [visibleHrJobs(viewer), input.status ? { status: input.status } : {}, q === "" ? {} : { OR: [{ title: { contains: q } }, { code: { contains: q } }] }] };
  const [total, rows, settings, moduleOn] = await Promise.all([
    prisma.hrJob.count({ where }),
    prisma.hrJob.findMany({ where, orderBy: [{ createdAt: "desc" }, { code: "desc" }], skip: (page - 1) * HR_JOB_PAGE_SIZE, take: HR_JOB_PAGE_SIZE }),
    getHrHiringSettings(),
    isHrmsModuleOn("hiring")
  ]);
  const items = (await rowsOf(viewer, rows, settings, moduleOn)).map(({ totalApplications: _total, ...row }) => row);
  return { items, total, page };
}

/** The public path while strangers can use it; the careers routes check the same again. */
export function publicPathOf(job: HrJobRecord, careersOn: boolean): string | null {
  return careersOn && job.status === "OPEN" && job.visibility !== "INTERNAL" ? `/careers/${job.slug}` : null;
}

export async function hrJobView(viewer: HrViewer, job: HrJobRecord): Promise<HrJobView> {
  const [settings, moduleOn, requisition] = await Promise.all([getHrHiringSettings(), isHrmsModuleOn("hiring"), prisma.hrRequisition.findUnique({ where: { id: job.requisitionId }, select: { id: true, code: true } })]);
  const [row] = await rowsOf(viewer, [job], settings, moduleOn);
  const { work, team } = hrJobAccessOf(viewer, job);
  const works = work && moduleOn;
  return {
    ...row,
    requisition: requisition ?? { id: job.requisitionId, code: "" },
    description: job.description,
    skills: hrStringsOf(job.skills),
    experienceMin: job.experienceMin,
    experienceMax: job.experienceMax,
    pipelineId: job.pipelineId,
    stages: hrStagesOf(job, settings),
    questions: job.questions as unknown as HrScreeningQuestion[],
    closeReason: job.closeReason as HrJobCloseReason | null,
    daysOpen: job.openedAt === null ? null : hrDaysBetween(job.openedAt, job.closedAt ?? new Date()),
    hireBy: job.hireBy.toISOString().slice(0, 10),
    publicPath: publicPathOf(job, moduleOn && settings.careers.enabled),
    sources: hrSourcesInUse(settings),
    can: {
      edit: works && job.status !== "CLOSED",
      open: works && job.status === "DRAFT",
      hold: works && job.status === "OPEN",
      resume: works && job.status === "ON_HOLD",
      close: work && job.status !== "CLOSED",
      addCandidate: row.canAdd,
      move: team && moduleOn,
      reject: work,
      email: works
    }
  };
}

export async function getHrJob(viewer: HrViewer, id: string): Promise<HrJobView> {
  return hrJobView(viewer, (await loadHrJobFor(viewer, id, "read")).job);
}

/* ---------- Opening one: what the form needs ---------- */

/** Approved requisitions a recruiter may take: those naming them or nobody, or any with hr:config (D3). */
export function openableHrRequisitions(viewer: HrViewer): Prisma.HrRequisitionWhereInput {
  // An impossible id: without the key, none.
  if (!may(viewer, permissions.HR_HIRING)) return { id: "" };
  return { status: "APPROVED", ...(may(viewer, permissions.HR_CONFIG) ? {} : { OR: [{ recruiterId: null }, { recruiterId: viewer.id }] }) };
}

/** The same without those that have a job already. */
export async function requisitionsToOpen(viewer: HrViewer, scope: Prisma.HrRequisitionWhereInput = openableHrRequisitions(viewer)): Promise<RequisitionRow[]> {
  const rows = await prisma.hrRequisition.findMany({ where: scope, orderBy: [{ hireBy: "asc" }, { code: "asc" }] });
  const jobs = await prisma.hrJob.findMany({ where: { requisitionId: { in: rows.map((r) => r.id) } }, select: { requisitionId: true } });
  const taken = new Set(jobs.map((j) => j.requisitionId));
  return rows.filter((r) => !taken.has(r.id));
}

/** How many approved requisitions have no job yet, and the earliest day somebody is wanted by. One read, no text. For hr:view. */
export async function countRequisitionsToOpen(): Promise<{ count: number; hireBy: Date | null }> {
  const [row] = await prisma.$queryRaw<Array<{ n: bigint; hireBy: Date | null }>>`
    SELECT COUNT(*) AS n, MIN(r.hireBy) AS hireBy FROM \`HrRequisition\` r
    WHERE r.status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM \`HrJob\` j WHERE j.requisitionId = r.id)`;
  return { count: Number(row.n), hireBy: row.hireBy };
}

export const assertHrRecruits = (viewer: HrViewer) => {
  if (!may(viewer, permissions.HR_VIEW) && !may(viewer, permissions.HR_HIRING)) throw hrForbidden();
};

export async function getHrJobOptions(viewer: HrViewer): Promise<HrJobOptions> {
  assertHrRecruits(viewer);
  const [settings, rows, recruiters, maxOpenJobs, openJobs, ai] = await Promise.all([getHrHiringSettings(), requisitionsToOpen(viewer), listHrRecruiters(), maxOpenHrJobs(), countOpenHrJobs(), hrHiringAiOn()]);
  const [departments, sites, people] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { id: { in: rows.map((r) => r.departmentId) } }, select: NAMED }),
    prisma.attendanceSite.findMany({ where: { id: { in: rows.flatMap((r) => r.siteId ?? []) } }, select: NAMED }),
    loadHrOrgPeople(prisma, rows.flatMap((r) => [r.recruiterId, r.hiringManagerId]))
  ]);
  const live = <T extends { archived: boolean }>(list: readonly T[]) => list.filter((e) => !e.archived);
  const named = (list: ReadonlyArray<HrNamed & { archived: boolean }>): HrNamed[] => live(list).map(({ id, name }) => ({ id, name }));
  return {
    requisitions: rows.map(
      (r): HrJobStart => ({
        requisitionId: r.id,
        code: r.code,
        title: r.title,
        department: namedIn(departments, r.departmentId),
        site: r.siteId === null ? null : namedIn(sites, r.siteId),
        openings: r.openings,
        employmentType: r.employmentType as EmploymentTypeKey,
        hireBy: r.hireBy.toISOString().slice(0, 10),
        experienceMin: r.experienceMin,
        experienceMax: r.experienceMax,
        skills: hrStringsOf(r.skills),
        description: r.description,
        recruiter: hrOrgPersonOf(people, r.recruiterId),
        hiringManager: hrOrgPersonOf(people, r.hiringManagerId)
      })
    ),
    pipelines: live(settings.pipelines).map(({ id, name, stages }) => ({ id, name, stages })),
    recruiters,
    rejectionReasons: named(settings.rejectionReasons),
    sources: named(settings.sources),
    careersEnabled: settings.careers.enabled,
    maxOpenJobs,
    openJobs,
    ai: { resumeFill: ai.resumeFill, evidence: ai.evidence, update: ai.update }
  };
}

/* ---------- Writing ---------- */

/** The title in ASCII plus 128 random bits, so a LINK job cannot be guessed. */
function slugOf(title: string): string {
  const words = title
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replaceAll(/^-|-$/g, "");
  return `${words === "" ? "job" : words}-${randomBytes(16).toString("hex")}`;
}

const dataOf = (input: HrJobInput) => ({ ...input, closesOn: input.closesOn === null ? null : dateOf(input.closesOn) });

/** What the input names. `current` is null for a new job; an unchanged value is left alone. */
async function checkInput(tx: Tx, actor: HrHiringActor, settings: HrHiringSettings, input: HrJobInput, current: HrJobRecord | null): Promise<void> {
  if (input.recruiterId !== current?.recruiterId) {
    if (input.recruiterId !== actor.id && !may(actor, permissions.HR_CONFIG)) throw invalid("Only someone with the HR configuration permission can make somebody else the recruiter.");
    if (!(await isHrRecruiter(tx, input.recruiterId))) throw invalid("Choose a recruiter from the list.");
  }
  if (input.pipelineId !== current?.pipelineId) {
    if (current !== null && current.status !== "DRAFT") throw invalid("The pipeline can no longer be changed: this job has been opened.");
    if (!settings.pipelines.some((p) => p.id === input.pipelineId && !p.archived)) throw invalid("Choose a pipeline from the list.");
  }
  if (input.closesOn !== null && input.closesOn !== dayOf(current?.closesOn ?? null) && dateOf(input.closesOn) < hrToday()) throw invalid("Choose a last day to apply that has not passed.");
}

export async function createHrJob(actor: HrHiringActor, body: unknown): Promise<HrJobView> {
  const { requisitionId, job: input } = hrJobCreateSchema.parse(body);
  if (!may(actor, permissions.HR_HIRING)) throw hrForbidden();
  await assertHrmsModuleEnabled("hiring");
  const seen = await prisma.hrRequisition.findFirst({ where: { AND: [{ id: requisitionId }, openableHrRequisitions(actor)] }, select: { id: true } });
  if (seen?.id !== requisitionId) throw requisitionNotFound();
  const id = await hrOrgTransaction(async (tx) => {
    const settings = await readHrHiringSettingsTx(tx);
    const requisition = await lockHrRequisition(tx, requisitionId);
    if (requisition?.status !== "APPROVED") throw requisitionNotFound();
    // Taken by another recruiter since it was read.
    if (requisition.recruiterId !== null && requisition.recruiterId !== actor.id && !may(actor, permissions.HR_CONFIG)) throw requisitionNotFound();
    if ((await tx.hrJob.count({ where: { requisitionId } })) > 0) throw jobExists();
    await checkInput(tx, actor, settings, input, null);
    const [code] = await nextHrCodes(tx, "JOB");
    const { departmentId, hiringManagerId, openings, employmentType, hireBy } = requisition;
    const row = await tx.hrJob.create({
      data: { ...dataOf(input), code, requisitionId, slug: slugOf(input.title), departmentId, hiringManagerId, openings, employmentType, hireBy, status: "DRAFT", createdById: actor.id },
      select: { id: true }
    });
    // The requisition shows who runs it, and leaves the other recruiters' lists.
    if (requisition.recruiterId !== input.recruiterId) await tx.hrRequisition.update({ where: { id: requisitionId }, data: { recruiterId: input.recruiterId }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.job_created", ENTITY, row.id, { code, requisitionId, status: "DRAFT" }, ipOf(actor));
    return row.id;
  }, (names) => (names.some((n) => n.includes("requisitionId")) ? jobExists() : null));
  return hrJobView(actor, await prisma.hrJob.findUniqueOrThrow({ where: { id } }));
}

/** The job, locked, and the caller's right to work on it checked again. */
async function lockedJob(tx: Tx, actor: HrHiringActor, id: string): Promise<HrJobRecord> {
  const job = await lockHrJob(tx, id);
  if (!job) throw hrJobNotFound();
  if (!hrJobAccessOf(actor, job).work) throw hrForbidden();
  return job;
}

const viewAfter = async (actor: HrHiringActor, id: string) => {
  const job = await prisma.hrJob.findUniqueOrThrow({ where: { id } });
  return hrJobView(actor, job);
};

export async function updateHrJob(actor: HrHiringActor, id: string, body: unknown): Promise<HrJobView> {
  const input = hrJobInputSchema.parse(body);
  const { job: before } = await loadHrJobFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  await hrOrgTransaction(async (tx) => {
    const settings = await readHrHiringSettingsTx(tx);
    await lockHrRequisition(tx, before.requisitionId);
    const current = await lockedJob(tx, actor, before.id);
    if (current.status === "CLOSED") throw wrongState("This job is closed. It can no longer be changed.");
    await checkInput(tx, actor, settings, input, current);
    const data = dataOf(input);
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => !isDeepStrictEqual(data[k], current[k]));
    if (changed.length === 0) return;
    await tx.hrJob.update({ where: { id: current.id }, data: { ...data, updatedById: actor.id }, select: { id: true } });
    if (input.recruiterId !== current.recruiterId) await tx.hrRequisition.update({ where: { id: current.requisitionId }, data: { recruiterId: input.recruiterId }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.job_updated", ENTITY, current.id, { code: current.code, changed }, ipOf(actor));
  });
  return viewAfter(actor, before.id);
}

/** Holds the JOB counter row, so openings take turns, then counts. `max` was read before the transaction. */
async function assertRoomForOneMore(tx: Tx, max: number | null): Promise<void> {
  await tx.$queryRaw`SELECT scope FROM \`HrCodeCounter\` WHERE scope = ${"JOB"} FOR UPDATE`;
  if (max !== null && (await countOpenHrJobs(tx)) >= max) throw overLimit(max);
}

export async function openHrJob(actor: HrHiringActor, id: string): Promise<HrJobView> {
  const { job: before } = await loadHrJobFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  const max = await maxOpenHrJobs();
  await hrOrgTransaction(async (tx) => {
    const settings = await readHrHiringSettingsTx(tx);
    const job = await lockedJob(tx, actor, before.id);
    if (job.status !== "DRAFT") throw wrongState("Only a draft can be opened.");
    if (job.closesOn !== null && job.closesOn < hrToday()) throw invalid("Choose a last day to apply that has not passed.");
    const pipeline = settings.pipelines.find((p) => p.id === job.pipelineId);
    if (!pipeline) throw invalid("Choose a pipeline from the list.");
    await assertRoomForOneMore(tx, max);
    await tx.hrJob.update({ where: { id: job.id }, data: { status: "OPEN", stages: pipeline.stages, ...(await hrInterviewPlanAtOpening(tx, job)), openedAt: new Date(), updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.job_opened", ENTITY, job.id, { code: job.code, from: job.status, to: "OPEN" }, ipOf(actor));
  });
  return viewAfter(actor, before.id);
}

/** Between OPEN and ON_HOLD. Both count towards the limit, so neither needs room. */
async function switchHrJob(actor: HrHiringActor, id: string, from: HrJobStatus, to: HrJobStatus, refusal: string): Promise<HrJobView> {
  const { job: before } = await loadHrJobFor(actor, id, "work");
  await assertHrmsModuleEnabled("hiring");
  await hrOrgTransaction(async (tx) => {
    const job = await lockedJob(tx, actor, before.id);
    if (job.status !== from) throw wrongState(refusal);
    await tx.hrJob.update({ where: { id: job.id }, data: { status: to, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, to === "ON_HOLD" ? "hr.job_held" : "hr.job_resumed", ENTITY, job.id, { code: job.code, from, to }, ipOf(actor));
  });
  return viewAfter(actor, before.id);
}

/** Possible while the module is off (D1). Active applications stay as they are: each still needs an answer from a person. */
export async function closeHrJob(actor: HrHiringActor, id: string, body: unknown): Promise<HrJobView> {
  const { reason } = hrJobCloseSchema.parse(body);
  const { job: before } = await loadHrJobFor(actor, id, "work");
  await hrOrgTransaction(async (tx) => {
    const job = await lockedJob(tx, actor, before.id);
    if (job.status === "CLOSED") throw wrongState("This job is already closed.");
    await assertHrJobWithoutOffer(tx, job.id);
    await tx.hrJob.update({ where: { id: job.id }, data: { status: "CLOSED", closeReason: reason, closedAt: new Date(), updatedById: actor.id }, select: { id: true } });
    await closeHrPostingsTx(tx, job.id);
    await auditTx(tx, actor.id, "hr.job_closed", ENTITY, job.id, { code: job.code, from: job.status, to: "CLOSED", cause: reason }, ipOf(actor));
  });
  return viewAfter(actor, before.id);
}

export const HR_JOB_ACTIONS: Record<HrJobAction, (actor: HrHiringActor, id: string, body: unknown) => Promise<HrJobView>> = {
  open: openHrJob,
  hold: (actor, id) => switchHrJob(actor, id, "OPEN", "ON_HOLD", "Only an open job can be put on hold."),
  resume: (actor, id) => switchHrJob(actor, id, "ON_HOLD", "OPEN", "Only a job on hold can be opened again."),
  close: closeHrJob
};
