/**
 * The board, the table and the dashboard (programme phase 3 D7). All ordered by time alone: no score, no rank, no filter or sort on
 * an answer, on evidence or on anything read from a résumé. Tests pin this.
 */
import type { Prisma } from "@prisma/client";
import {
  HR_APPLICATION_PAGE_SIZE,
  HR_BOARD_COLUMN_SIZE,
  hrApplicationListStates,
  hrPhoneKey,
  hrStageKinds,
  hrStrictObject,
  permissions,
  type HrApplicationList,
  type HrApplicationListState,
  type HrBoardView,
  type HrHiringDashboard,
  type HrStageKind
} from "@timesheet/shared";
import { z } from "zod";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { hrInterviewOfferNumbers } from "../hr-offers/numbers.js";
import { hrArrangedApplications } from "../hr-offers/around.js";
import { contactHrJobs, hrApplicationsOf, loadHrJobFor, visibleHrJobs, type HrApplicationRecord } from "./access.js";
import { hrApplicationCards } from "./application-views.js";
import { HR_DAY_MS, hrDaysBetween, hrStagesOf, hrWaitingWhere } from "./job-shared.js";
import { assertHrRecruits, countRequisitionsToOpen, requisitionsToOpen } from "./jobs.service.js";
import { hrApplicationsBeyond, hrShownPeople } from "./shown-person.js";
import { countOpenHrJobs, getHrHiringSettings, hrSourceNamed, maxOpenHrJobs, type HrHiringSettings } from "./settings.js";

type Where = Prisma.HrApplicationWhereInput;
const LIVE = ["ACTIVE", "HIRED"];
/** The one order of applications: who applied first is first. */
const BY_TIME = [{ appliedAt: "asc" }, { id: "asc" }] as const satisfies Prisma.HrApplicationOrderByWithRelationInput[];
/** Those jobs, or {} for every one. */
type JobIds = { jobId?: { in: string[] } };
const BY_WAITING = [{ stageAt: "asc" }, { id: "asc" }] as const satisfies Prisma.HrApplicationOrderByWithRelationInput[];

/* ---------- Search ---------- */

const PEOPLE_MATCHED = 5000;

/**
 * By name, job title or company. By email and phone, and anything that looks like a piece of one, only among applications whose
 * contact details the caller may see: otherwise a hiring manager could find out an address by searching for it. A person whose stored
 * name and phone the caller is not shown (shown-person.ts) is found by the ones they are shown, and never by the stored ones.
 */
export async function hrApplicationSearch(viewer: HrViewer, typed: string): Promise<Where> {
  const q = typed.trim();
  if (q === "") return {};
  const digits = q.replaceAll(/\D/g, "");
  const phone = digits.length >= 4 ? digits.slice(-10) : null;
  const idsOf = async (where: Prisma.HrCandidateWhereInput) => (await prisma.hrCandidate.findMany({ where: { erasedAt: null, AND: [where] }, take: PEOPLE_MATCHED, select: { id: true } })).map((c) => c.id);
  const [byName, byEmail, byPhone, scope] = await Promise.all([
    idsOf({ name: { contains: q } }),
    idsOf({ email: { contains: q } }),
    phone === null ? [] : idsOf({ phoneKey: { contains: phone } }),
    hrApplicationsOf(contactHrJobs(viewer))
  ]);
  const sent = await sentMatches(viewer, q, phone, scope);
  const { asStored, asSent } = await shownWheres(viewer, [...byName, ...byPhone, ...sent.candidateIds]);
  const named: Where = { OR: [{ AND: [asStored, { candidateId: { in: byName } }] }, { AND: [asSent, { sentName: { contains: q } }] }] };
  const phoned: Where = { OR: [{ AND: [asStored, { candidateId: { in: byPhone } }] }, { AND: [asSent, { id: { in: sent.byPhone } }] }] };
  const typedTexts: Where = { OR: [named, { currentTitle: { contains: q } }, { currentCompany: { contains: q } }] };
  // People type addresses into these too, where a hiring manager sees them hidden (redact.ts).
  const likeContact = q.includes("@") || digits.length >= 3;
  return { OR: [likeContact ? { AND: [scope, typedTexts] } : typedTexts, { AND: [scope, { OR: [{ candidateId: { in: byEmail } }, phoned] }] }] };
}

/** By the name or phone sent with an application: whose, and which by phone. Nothing for a caller who is shown every stored one. */
async function sentMatches(viewer: HrViewer, q: string, phone: string | null, scope: Where): Promise<{ candidateIds: string[]; byPhone: string[] }> {
  if (Object.keys(contactHrJobs(viewer)).length === 0) return { candidateIds: [], byPhone: [] };
  const [named, withPhone] = await Promise.all([
    prisma.hrApplication.findMany({ where: { AND: [await hrApplicationsOf(visibleHrJobs(viewer)), { sentName: { contains: q } }] }, take: PEOPLE_MATCHED, select: { candidateId: true } }),
    phone === null ? [] : prisma.hrApplication.findMany({ where: { AND: [scope, { sentPhone: { not: null } }] }, select: { id: true, candidateId: true, sentPhone: true } })
  ]);
  const phoned = phone === null ? [] : withPhone.filter((a) => hrPhoneKey(a.sentPhone ?? "")?.includes(phone));
  return { candidateIds: [...named, ...phoned].map((a) => a.candidateId), byPhone: phoned.map((a) => a.id) };
}

/** Of these people's applications: those shown with the stored name and phone, and those shown with the sent ones. */
async function shownWheres(viewer: HrViewer, candidateIds: readonly string[]): Promise<{ asStored: Where; asSent: Where }> {
  const beyond = await hrApplicationsBeyond(prisma, contactHrJobs(viewer), candidateIds);
  const people = [...beyond.keys()];
  // A hiring manager's own row is beyond their contact rights too. Alone, it shares the person with nothing.
  const alone = [...beyond.values()].flatMap((ids) => (ids.length === 1 ? ids : []));
  return { asStored: { OR: [{ candidateId: { notIn: people } }, { id: { in: alone } }] }, asSent: { candidateId: { in: people }, id: { notIn: alone } } };
}

const text = z.string().max(100, "Use a shorter search.").optional();
const key = z.string().max(191).optional();

/* ---------- Board ---------- */

const boardQuery = hrStrictObject({ q: text, source: key });

export async function getHrBoard(viewer: HrViewer, jobId: string, query: unknown): Promise<HrBoardView> {
  const input = boardQuery.parse(query);
  const { job } = await loadHrJobFor(viewer, jobId, "read");
  const [settings, search] = await Promise.all([getHrHiringSettings(), hrApplicationSearch(viewer, input.q ?? "")]);
  const where: Where = { AND: [{ jobId: job.id, erasedAt: null, status: { in: LIVE }, ...(input.source ? { source: input.source } : {}) }, search] };
  const stages = hrStagesOf(job, settings);
  const ctx = { jobs: new Map([[job.id, job]]), settings, now: new Date() };
  const totals = await prisma.hrApplication.groupBy({ by: ["stageId"], where, _count: { _all: true } });
  const rows = await Promise.all(stages.map((stage) => prisma.hrApplication.findMany({ where: { AND: [where, { stageId: stage.id }] }, orderBy: [...BY_TIME], take: HR_BOARD_COLUMN_SIZE })));
  const cards = await hrApplicationCards(viewer, rows.flat(), ctx);
  return { columns: stages.map((stage) => ({ stage, total: totals.find((t) => t.stageId === stage.id)?._count._all ?? 0, items: cards.filter((c) => c.stageId === stage.id) })) };
}

/* ---------- Table ---------- */

const listQuery = hrStrictObject({
  state: z.enum(hrApplicationListStates, "Choose one of the listed states.").optional(),
  jobId: key,
  stageId: key,
  source: key,
  q: text,
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page from 1.").optional()
});

/** Jobs with someone in progress, with their stages. */
export async function jobsInProgress(scope: Prisma.HrJobWhereInput, settings: HrHiringSettings) {
  const active = await prisma.hrApplication.groupBy({ by: ["jobId"], where: { status: "ACTIVE", erasedAt: null }, _count: { _all: true } });
  const jobs = await prisma.hrJob.findMany({ where: { AND: [scope, { id: { in: active.map((a) => a.jobId) } }] }, select: { id: true, code: true, title: true, stages: true, pipelineId: true } });
  return jobs.map((j) => ({ id: j.id, code: j.code, title: j.title, stages: hrStagesOf(j, settings) }));
}

export const waitingWhereOf = async (jobs: Parameters<typeof hrWaitingWhere>[0], now: Date) => hrWaitingWhere(jobs, now, await hrArrangedApplications(prisma, now));

/** People who agreed to hear about other jobs and are not in progress anywhere: their latest application, in the order they applied. */
async function talentPoolIds(where: Where): Promise<string[]> {
  const people = await prisma.hrCandidate.findMany({ where: { talentPool: true, erasedAt: null }, select: { id: true } });
  const ids = people.map((p) => p.id);
  const live = await prisma.hrApplication.findMany({ where: { candidateId: { in: ids }, status: { in: LIVE } }, select: { candidateId: true } });
  const busy = new Set(live.map((a) => a.candidateId));
  const rows = await prisma.hrApplication.findMany({ where: { AND: [where, { candidateId: { in: ids.filter((id) => !busy.has(id)) } }] }, orderBy: [...BY_TIME], select: { id: true, candidateId: true } });
  // Oldest first, so the last one written for a person is their latest.
  return [...new Map(rows.map((r) => [r.candidateId, r.id])).values()];
}

const STATUS_OF: Partial<Record<HrApplicationListState, string>> = { ACTIVE: "ACTIVE", HIRED: "HIRED", REJECTED: "REJECTED", WITHDRAWN: "WITHDRAWN" };

async function stateWhere(state: HrApplicationListState, base: Where, viewer: HrViewer, settings: HrHiringSettings): Promise<Where> {
  if (state === "WAITING") return waitingWhereOf(await jobsInProgress(visibleHrJobs(viewer), settings), new Date());
  // Only where the caller may see contact details: a hiring manager has no talent pool (D3).
  if (state === "TALENT_POOL") return { id: { in: await talentPoolIds({ AND: [base, await hrApplicationsOf(contactHrJobs(viewer))] }) } };
  const status = STATUS_OF[state];
  return status === undefined ? {} : { status };
}

export async function listHrApplications(viewer: HrViewer, query: unknown): Promise<HrApplicationList> {
  const input = listQuery.parse(query);
  const page = Number(input.page ?? "1");
  const state = input.state ?? "ALL";
  const settings = await getHrHiringSettings();
  const { jobId, stageId, source } = input;
  const base: Where = { AND: [await hrApplicationsOf(visibleHrJobs(viewer)), { ...(jobId ? { jobId } : {}), ...(stageId ? { stageId } : {}), ...(source ? { source } : {}) }, await hrApplicationSearch(viewer, input.q ?? "")] };
  const where: Where = { AND: [base, await stateWhere(state, base, viewer, settings)] };
  const [total, rows] = await Promise.all([
    prisma.hrApplication.count({ where }),
    prisma.hrApplication.findMany({ where, orderBy: state === "WAITING" ? [...BY_WAITING] : [...BY_TIME], skip: (page - 1) * HR_APPLICATION_PAGE_SIZE, take: HR_APPLICATION_PAGE_SIZE })
  ]);
  return { items: await listItems(viewer, rows, settings), total, page };
}

async function listItems(viewer: HrViewer, rows: readonly HrApplicationRecord[], settings: HrHiringSettings): Promise<HrApplicationList["items"]> {
  const jobs = new Map((await prisma.hrJob.findMany({ where: { id: { in: rows.map((r) => r.jobId) } } })).map((j) => [j.id, j]));
  const cards = await hrApplicationCards(viewer, rows, { jobs, settings, now: new Date() });
  return cards.map((card, i) => {
    const job = jobs.get(rows[i].jobId)!;
    return { ...card, job: { id: job.id, code: job.code, title: job.title }, stageName: hrStagesOf(job, settings).find((s) => s.id === card.stageId)?.name ?? "Removed stage" };
  });
}

/* ---------- Dashboard ---------- */

const WINDOW_DAYS = 90;
const WAITING_LISTED = 10;

const average = (days: readonly number[]): number | null => (days.length === 0 ? null : Math.round(days.reduce((sum, d) => sum + d, 0) / days.length));

const isTimeZone = (zone: string) => {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone }).format() !== "";
  } catch {
    return false;
  }
};
/** The reader's time zone: which day "today" is. */
const dashboardQuery = hrStrictObject({ timeZone: z.string().max(64, "Choose a time zone.").refine(isTimeZone, "Choose a time zone.").optional() });

/** How many of these applications reached each stage kind. Also the hiring funnel report (programme phase 9). */
export async function hrFunnelOf(where: Where): Promise<HrHiringDashboard["funnel"]> {
  const reached = await prisma.hrApplication.groupBy({ by: ["reachedKind"], where, _count: { _all: true } });
  const rankOf = (kind: string) => hrStageKinds.indexOf(kind as HrStageKind);
  return hrStageKinds.map((kind, rank) => ({ kind, count: reached.filter((r) => rankOf(r.reachedKind) >= rank).reduce((sum, r) => sum + r._count._all, 0) }));
}

/** Applications and hires by source, by name. */
export async function hrSourcesOf(where: Where, settings: HrHiringSettings): Promise<HrHiringDashboard["sources"]> {
  const [sources, hired] = await Promise.all([
    prisma.hrApplication.groupBy({ by: ["source"], where, _count: { _all: true } }),
    prisma.hrApplication.groupBy({ by: ["source"], where: { AND: [where, { status: "HIRED" }] }, _count: { _all: true } })
  ]);
  return sources.map((s) => ({ source: hrSourceNamed(settings, s.source), applications: s._count._all, hired: hired.find((h) => h.source === s.source)?._count._all ?? 0 })).sort((a, b) => a.source.name.localeCompare(b.source.name));
}

/** Each hire: whole days from applying, and from opening its job (null when it was never opened). */
export async function hrHireDaysOf(where: Where, now: Date): Promise<Array<{ jobId: string; toHire: number; toFill: number | null }>> {
  const hires = await prisma.hrApplication.findMany({ where: { AND: [where, { status: "HIRED" }] }, select: { jobId: true, appliedAt: true, hiredAt: true } });
  const jobs = await prisma.hrJob.findMany({ where: { id: { in: hires.map((h) => h.jobId) } }, select: { id: true, openedAt: true } });
  const openedAt = new Map(jobs.map((j) => [j.id, j.openedAt]));
  return hires.map((h) => {
    const opened = openedAt.get(h.jobId) ?? null;
    return { jobId: h.jobId, toHire: hrDaysBetween(h.appliedAt, h.hiredAt ?? now), toFill: opened === null ? null : hrDaysBetween(opened, h.hiredAt ?? now) };
  });
}

/** hr:view: everything. hr:hiring: the jobs they are the recruiter of. Erased applications count and are never listed. */
export async function getHrHiringDashboard(viewer: HrViewer, query: unknown = {}): Promise<HrHiringDashboard> {
  const { timeZone } = dashboardQuery.parse(query);
  assertHrRecruits(viewer);
  const jobScope = contactHrJobs(viewer);
  const all = Object.keys(jobScope).length === 0;
  const now = new Date();
  const since = new Date(now.getTime() - WINDOW_DAYS * HR_DAY_MS);
  const [settings, maxOpenJobs, openJobs, scope, toOpen] = await Promise.all([
    getHrHiringSettings(),
    maxOpenHrJobs(),
    countOpenHrJobs(),
    all ? ({} as JobIds) : prisma.hrJob.findMany({ where: jobScope, select: { id: true } }).then((rows): JobIds => ({ jobId: { in: rows.map((r) => r.id) } })),
    may(viewer, permissions.HR_VIEW) ? countRequisitionsToOpen().then((r) => r.count) : requisitionsToOpen(viewer).then((rows) => rows.length)
  ]);
  const jobs = await jobsInProgress(jobScope, settings);
  const waitingWhere = await waitingWhereOf(jobs, now);
  const recent: Where = { AND: [scope, { appliedAt: { gte: since } }] };
  const [activeCandidates, waiting, funnel, sources, hires, waitingRows] = await Promise.all([
    prisma.hrApplication.count({ where: { AND: [scope, { status: "ACTIVE", erasedAt: null }] } }),
    prisma.hrApplication.count({ where: waitingWhere }),
    hrFunnelOf(recent),
    hrSourcesOf(recent, settings),
    hrHireDaysOf({ AND: [scope, { hiredAt: { gte: since } }] }, now),
    prisma.hrApplication.findMany({ where: waitingWhere, orderBy: [...BY_WAITING], take: WAITING_LISTED, select: { id: true, jobId: true, candidateId: true, stageId: true, stageAt: true } })
  ]);
  const [people, interviewsAndOffers] = await Promise.all([
    hrShownPeople(viewer, waitingRows),
    hrInterviewOfferNumbers(viewer, scope, timeZone ?? serverTimezone, now)
  ]);
  return {
    openJobs,
    maxOpenJobs,
    activeCandidates,
    waiting,
    toOpen,
    averageDaysToHire: average(hires.map((h) => h.toHire)),
    averageDaysToFill: average(hires.flatMap((h) => h.toFill ?? [])),
    hires: hires.length,
    funnel,
    sources,
    waitingList: waitingRows.map((r) => {
      const job = jobs.find((j) => j.id === r.jobId);
      return {
        applicationId: r.id,
        name: people.get(r.id)?.name ?? "",
        job: job ? `${job.code} ${job.title}` : "",
        stageName: job?.stages.find((s) => s.id === r.stageId)?.name ?? "",
        stageDays: hrDaysBetween(r.stageAt, now)
      };
    }),
    interviewsAndOffers
  };
}
