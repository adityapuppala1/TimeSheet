/** The small cards on My work, My team and the hiring dashboard (programme phase 9 D7, D8). Always the caller's own things, or their team's by User.managerId. */
import { permissions, type HrMyJobs, type HrPersonalCards, type HrPersonalCode, type HrPersonalItem, type HrmsModule } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { HR_CASE_LIVE } from "../hr-helpdesk/case-views.js";
import { hrForbidden, workHrJobs } from "../hr-hiring/access.js";
import { hrStagesOf, hrWaitingWhere } from "../hr-hiring/job-shared.js";
import { getHrHiringSettings, HR_COUNTED_JOB_STATUSES } from "../hr-hiring/settings.js";
import { hrArrangedApplications } from "../hr-offers/around.js";
import { getPerfInbox } from "../hr-performance/mine.service.js";
import { goalsOf, loadRecords, perfToday } from "../hr-performance/records.js";
import { hasGoals, hasStarted, isOpen, nextStep } from "../hr-performance/rules.js";
import { listMyHrPolicies } from "../hr-policy-library/acknowledgement.service.js";
import { listMyProbationReviews } from "../hr-probation/review.service.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { loadApprovedLeave } from "../leave-query.service.js";
import { getBalances, isLeaveOn } from "../leave.service.js";
import { may } from "../hr-approval-requests/views.js";
import { hasModule } from "../module-access.service.js";
import { insightToday, pageNotFound, type InsightViewer } from "./viewer.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Figure = Pick<HrPersonalItem, "count" | "due" | "link">;
type Item = [code: HrPersonalCode, module: HrmsModule | null, load: () => Promise<Figure>];
/** The module of the shared access catalogue each card belongs to. My policies are always on. */
const CARD_ACCESS: Partial<Record<HrPersonalCode, string>> = {
  GOALS: "performance.mine",
  REQUESTS: "helpdesk.ask",
  AWAY_TODAY: "leave.who_is_off",
  GOAL_SHEETS: "performance.team",
  TEAM_REVIEWS: "performance.team",
  PROBATION: "probation",
  OPEN_POSITIONS: "hiring.jobs"
};

/** Only the parts whose module is on, for the workspace and for the viewer's role. */
async function itemsOf(viewer: InsightViewer, enabled: Record<HrmsModule, boolean>, items: readonly Item[]): Promise<HrPersonalItem[]> {
  const open = ([code, module]: Item) => {
    const access = CARD_ACCESS[code];
    return (module === null || enabled[module]) && (access === undefined || hasModule(viewer, access));
  };
  return Promise.all(items.filter(open).map(async ([code, , load]) => ({ code, ...(await load()) })));
}
const earliest = (days: ReadonlyArray<string | null | undefined>): string | null => days.filter((d): d is string => Boolean(d)).sort((a, b) => a.localeCompare(b))[0] ?? null;

async function myGoals(viewer: InsightViewer): Promise<Figure> {
  const own = (await loadRecords(prisma, { userId: viewer.id, state: "ACTIVE" })).filter((r) => isOpen(r.facts) && hasGoals(r.facts));
  const sheets = await prisma.hrPerfSheet.findMany({ where: { entryId: { in: own.map((r) => r.entry.id) } }, select: { goals: true } });
  return { count: sheets.reduce((sum, s) => sum + goalsOf(s.goals).length, 0), due: earliest(own.map((r) => nextStep(r.facts)?.dueOn)), link: "/app/my-goals" };
}

async function leaveLeft(viewer: InsightViewer): Promise<HrPersonalCards["leave"]> {
  if (!hasModule(viewer, "leave.requests") || !(await isLeaveOn())) return [];
  return (await getBalances(viewer.id)).balances.map((b) => ({ type: b.leaveType.name, days: String(b.available) }));
}

export async function getMyInsightCards(viewer: InsightViewer): Promise<HrPersonalCards> {
  const { enabled } = await assertHrmsModuleEnabled("core");
  const [items, leave] = await Promise.all([
    itemsOf(viewer, enabled, [
      ["POLICIES", null, async () => ({ count: (await listMyHrPolicies(viewer)).pendingCount, due: null, link: "/app/profile/hr?tab=policies" })],
      ["GOALS", "performance", () => myGoals(viewer)],
      ["REQUESTS", "helpdesk", async () => ({ count: await prisma.hrCase.count({ where: { personId: viewer.id, erasedAt: null, status: { in: [...HR_CASE_LIVE] } } }), due: null, link: "/app/hr-help" })]
    ]),
    leaveLeft(viewer)
  ]);
  return { day: insightToday(), items, leave };
}

async function awayToday(team: readonly string[], today: string): Promise<Figure> {
  const leave = await loadApprovedLeave(team, today, today);
  return { count: team.filter((id) => leave(id, today) !== null).length, due: null, link: "/app/team" };
}

async function reviewsToWrite(viewer: InsightViewer): Promise<Figure> {
  const waiting = (await loadRecords(prisma, { reviewerId: viewer.id, userId: { not: viewer.id }, state: "ACTIVE" })).filter((r) => isOpen(r.facts) && r.person.active && !r.facts.reviewDone && hasStarted(r.facts.phases.REVIEW, perfToday()));
  return { count: waiting.length, due: earliest(waiting.map((r) => r.facts.phases.REVIEW.dueOn)), link: "/app/team/reviews" };
}

async function probationReviews(viewer: InsightViewer): Promise<Figure> {
  const { items } = await listMyProbationReviews(viewer);
  return { count: items.length, due: items[0]?.dueOn ?? null, link: "/app/team" };
}

/** 404 for somebody nobody reports to. */
export async function getMyTeamCards(viewer: InsightViewer): Promise<HrPersonalCards> {
  const { enabled } = await assertHrmsModuleEnabled("core");
  const team = (await prisma.user.findMany({ where: { managerId: viewer.id, ...ACTIVE_EMPLOYEE_WHERE }, select: { id: true } })).map((p) => p.id);
  if (team.length === 0) throw pageNotFound();
  const today = insightToday();
  const items = await itemsOf(viewer, enabled, [
    ["AWAY_TODAY", null, () => awayToday(team, today)],
    ["GOAL_SHEETS", "performance", async () => ({ count: (await getPerfInbox(viewer)).total, due: null, link: "/app/my-approvals" })],
    ["TEAM_REVIEWS", "performance", () => reviewsToWrite(viewer)],
    ["PROBATION", null, () => probationReviews(viewer)],
    ["OPEN_POSITIONS", "hiring", async () => ({ count: await prisma.hrJob.count({ where: { hiringManagerId: viewer.id, status: { in: HR_COUNTED_JOB_STATUSES } } }), due: null, link: "/app/hiring/jobs" })]
  ]);
  return { day: today, items, leave: [] };
}

/* ---------- The recruiter's jobs ---------- */

const JOBS_SHOWN = 20;

/** hr:hiring: the open jobs the caller works on. */
export async function getMyInsightJobs(viewer: InsightViewer): Promise<HrMyJobs> {
  if (!may(viewer, permissions.HR_HIRING)) throw hrForbidden();
  const now = new Date();
  const where = { AND: [workHrJobs(viewer), { status: { in: HR_COUNTED_JOB_STATUSES } }] };
  const [settings, total, jobs] = await Promise.all([
    getHrHiringSettings(),
    prisma.hrJob.count({ where }),
    prisma.hrJob.findMany({ where, orderBy: [{ hireBy: "asc" }, { code: "asc" }], take: JOBS_SHOWN, select: { id: true, code: true, title: true, openings: true, hireBy: true, stages: true, pipelineId: true } })
  ]);
  const jobId = { in: jobs.map((j) => j.id) };
  const waitingWhere = hrWaitingWhere(jobs.map((j) => ({ id: j.id, stages: hrStagesOf(j, settings) })), now, await hrArrangedApplications(prisma, now));
  const count = { by: ["jobId"] as ["jobId"], _count: { _all: true as const } };
  const [active, hired, waiting, interviews] = await Promise.all([
    prisma.hrApplication.groupBy({ ...count, where: { jobId, status: "ACTIVE", erasedAt: null } }),
    prisma.hrApplication.groupBy({ ...count, where: { jobId, status: "HIRED" } }),
    prisma.hrApplication.groupBy({ ...count, where: { AND: [{ jobId }, waitingWhere] } }),
    prisma.hrInterview.groupBy({ by: ["jobId"], where: { jobId, status: "SCHEDULED", startsAt: { gte: now } }, _min: { startsAt: true } })
  ]);
  const of = (rows: typeof active, id: string) => rows.find((r) => r.jobId === id)?._count._all ?? 0;
  return {
    items: jobs.map((j) => ({
      id: j.id,
      code: j.code,
      title: j.title,
      activeCandidates: of(active, j.id),
      waiting: of(waiting, j.id),
      nextInterviewAt: interviews.find((i) => i.jobId === j.id)?._min.startsAt?.toISOString() ?? null,
      hireBy: j.hireBy.toISOString().slice(0, 10),
      openings: j.openings,
      hired: of(hired, j.id)
    })),
    more: total - jobs.length
  };
}
