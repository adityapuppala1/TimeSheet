/**
 * What needs attention (programme phase 9 D6): one list of counts with the nearest due date and the page behind each. The dashboard, the
 * brief, the reminders and the questions all read this list. A fact is asked for only when the viewer may open its page, and a private
 * report is in none of them. While its module is off a fact is left out, except work that can still be finished then.
 */
import { HR_INSIGHT_FACTS, hrInsightFactCodes, type HrInsightFact, type HrInsightFactCode, type HrmsModule } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { countHrAssetsNotReturned } from "../hr-assets/views.js";
import { hrAssetAccessOf } from "../hr-assets/access.js";
import { countHrDocumentQueue } from "../hr-documents/document.service.js";
import { deskCasesWhere, isOnDesk } from "../hr-helpdesk/access.js";
import { HR_CASE_LIVE } from "../hr-helpdesk/case-views.js";
import { getHrHelpdeskSettings } from "../hr-helpdesk/settings.js";
import { contactHrJobs } from "../hr-hiring/access.js";
import { countRequisitionsToOpen } from "../hr-hiring/jobs.service.js";
import { overdueHrFeedback } from "../hr-interviews/access.js";
import { overdueHrJoiningTasks } from "../hr-joining/numbers.js";
import { hrOffersExpiringSoon } from "../hr-offers/views.js";
import { managerReviewCounts } from "../hr-performance/lists.js";
import { loadCycles, perfToday, type PerfCycleRecord } from "../hr-performance/records.js";
import { hasStarted } from "../hr-performance/rules.js";
import { getHrPositionSummary } from "../hr-positions/positions.service.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { mayManageProbation } from "../hr-probation/probation-access.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { listProbationDue } from "../probation.service.js";
import { exitsOfUsers, insightPeopleOf, isActiveUser, loadInsightExits, loadInsightUsers } from "./people.js";
import { settlementsDue } from "./sources.js";
import { inTurns, managesHr, once, readsHr, type InsightViewer } from "./viewer.js";

const dayOf = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? null;

export interface OpenCycle {
  cycle: PerfCycleRecord;
  reviews: { done: number; total: number };
}
/** Of the cycles, the open ones that have entries, with how far their manager reviews are. */
async function openCyclesOf(all: readonly PerfCycleRecord[]): Promise<OpenCycle[]> {
  const open = all.filter((c) => c.status === "OPEN");
  const counts = await managerReviewCounts(open.map((c) => c.id));
  return open.flatMap((cycle) => {
    const reviews = counts.get(cycle.id);
    return reviews ? [{ cycle, reviews }] : [];
  });
}

/** Cards and facts that load at the same time. Each may ask a few questions at once, and the pool has five connections. */
const AT_ONCE = 2;

/** What several cards and facts read, each at most once in a request. */
export function insightSources(viewer: InsightViewer) {
  const users = once(loadInsightUsers);
  const exits = once(async () => exitsOfUsers(await loadInsightExits(), await users()));
  /** Open and closed cycles, the newest first. */
  const allCycles = once(() => loadCycles(prisma, { status: { in: ["OPEN", "CLOSED"] } }));
  return {
    viewer,
    turn: inTurns(AT_ONCE),
    status: once(getHrmsStatus),
    users,
    exits,
    people: once(async () => insightPeopleOf(await users(), await exits())),
    positions: once(async () => getHrPositionSummary((await users()).map((u) => ({ id: u.id, managerId: u.managerId, active: isActiveUser(u), lastWorkingDate: u.lastWorkingDate })))),
    allCycles,
    cycles: once(async () => openCyclesOf(await allCycles())),
    settlements: once(() => settlementsDue(viewer)),
    helpdesk: once(getHrHelpdeskSettings)
  };
}
export type InsightSources = ReturnType<typeof insightSources>;

export const withoutPeers = (cycle: PerfCycleRecord): PerfCycleRecord => ({ ...cycle, config: { ...cycle.config, phases: { ...cycle.config.phases, PEER: null } } });
/** The open cycles whose manager reviews have begun. */
export const reviewingCycles = async (sources: InsightSources) => (await sources.cycles()).filter((c) => hasStarted(c.cycle.config.phases.REVIEW, perfToday()));

type Found = Pick<HrInsightFact, "count" | "due" | "link">;
interface FactSource {
  /** Left out while this module is off. */
  module?: HrmsModule;
  allowed: (viewer: InsightViewer, sources: InsightSources) => boolean | Promise<boolean>;
  load: (sources: InsightSources) => Promise<Found>;
}
const LINKS = {
  offers: "/app/hiring/offers",
  interviews: "/app/hiring/interviews",
  checklists: "/app/people/checklists",
  documents: "/app/people/documents",
  probation: "/app/people/probation",
  performance: "/app/people/performance",
  cases: "/app/people/cases",
  settlement: "/app/people/exits?view=settlement",
  assets: "/app/people/assets?view=LEAVERS",
  positions: "/app/people/organisation?tab=positions",
  requisitions: "/app/hiring/requisitions"
} as const;

/** The ids of the viewer's jobs, or undefined for every one. */
async function jobIdsOf(viewer: InsightViewer): Promise<string[] | undefined> {
  const where = contactHrJobs(viewer);
  if (Object.keys(where).length === 0) return undefined;
  return (await prisma.hrJob.findMany({ where, select: { id: true } })).map((j) => j.id);
}
async function jobScope(viewer: InsightViewer): Promise<{ jobId?: { in: string[] } }> {
  const ids = await jobIdsOf(viewer);
  return ids === undefined ? {} : { jobId: { in: ids } };
}

async function lateCases({ viewer, helpdesk }: InsightSources): Promise<Found> {
  const late = { status: { in: [...HR_CASE_LIVE] }, dueAt: { lt: new Date() } };
  const count = await prisma.hrCase.count({ where: { AND: [deskCasesWhere(viewer, await helpdesk()), late] } });
  return { count, due: null, link: LINKS.cases };
}

async function openReviews(sources: InsightSources): Promise<Found> {
  const cycles = await reviewingCycles(sources);
  const open = cycles.filter(({ reviews }) => reviews.total > reviews.done);
  return {
    count: open.reduce((sum, { reviews }) => sum + reviews.total - reviews.done, 0),
    due: open.map((c) => c.cycle.config.phases.REVIEW.dueOn).sort((a, b) => a.localeCompare(b))[0] ?? null,
    link: open.length === 1 ? `${LINKS.performance}/${open[0].cycle.id}` : LINKS.performance
  };
}

export const FACT_SOURCES: Record<HrInsightFactCode, FactSource> = {
  OFFERS_EXPIRING: {
    module: "hiring",
    allowed: readsHr,
    load: async ({ viewer }) => {
      const soon = await prisma.hrOffer.aggregate({ where: { AND: [await jobScope(viewer), hrOffersExpiringSoon()] }, _count: { _all: true }, _min: { expiresOn: true } });
      return { count: soon._count._all, due: dayOf(soon._min.expiresOn), link: LINKS.offers };
    }
  },
  FEEDBACK_OVERDUE: {
    module: "hiring",
    allowed: readsHr,
    load: async ({ viewer }) => ({ count: (await overdueHrFeedback(prisma, new Date(), await jobIdsOf(viewer))).length, due: null, link: LINKS.interviews })
  },
  JOINING_TASKS_OVERDUE: {
    module: "onboarding",
    allowed: readsHr,
    load: async () => {
      const tasks = await overdueHrJoiningTasks(hrToday());
      return { count: tasks.length, due: dayOf(tasks[0]?.dueDate), link: LINKS.checklists };
    }
  },
  DOCUMENTS_TO_CHECK: { module: "documents", allowed: readsHr, load: async ({ viewer }) => ({ count: await countHrDocumentQueue(viewer), due: null, link: LINKS.documents }) },
  PROBATION_DUE: {
    allowed: (viewer) => readsHr(viewer) && mayManageProbation(viewer),
    load: async () => {
      const due = await listProbationDue();
      return { count: due.length, due: due[0]?.endDate ?? null, link: LINKS.probation };
    }
  },
  MANAGER_REVIEWS_OPEN: { module: "performance", allowed: readsHr, load: openReviews },
  CASES_LATE: { module: "helpdesk", allowed: async (viewer, { helpdesk }) => isOnDesk(viewer, await helpdesk()), load: lateCases },
  SETTLEMENTS_DUE: {
    allowed: readsHr,
    load: async ({ settlements }) => {
      const { soon, overdue, next } = await settlements();
      return { count: soon + overdue, due: next, link: LINKS.settlement };
    }
  },
  // hr:view reads the register; a keeper only by the asset settings.
  ASSETS_NOT_RETURNED: { allowed: async (viewer) => readsHr(viewer) || (await hrAssetAccessOf(viewer)) !== null, load: async () => ({ count: await countHrAssetsNotReturned(), due: null, link: LINKS.assets }) },
  POSITIONS_VACANT: { module: "positions", allowed: readsHr, load: async ({ positions }) => ({ count: (await positions()).vacant, due: null, link: LINKS.positions }) },
  REQUISITIONS_TO_OPEN: {
    module: "hiring",
    allowed: readsHr,
    load: async () => {
      const { count, hireBy } = await countRequisitionsToOpen();
      return { count, due: dayOf(hireBy), link: LINKS.requisitions };
    }
  }
};

export interface InsightFacts {
  facts: HrInsightFact[];
  failed: HrInsightFactCode[];
}

/** The nearest due date first, those without one last, in the order of the catalogue. */
export async function loadHrInsightFacts(viewer: InsightViewer, sources: InsightSources = insightSources(viewer), codes: readonly HrInsightFactCode[] = hrInsightFactCodes): Promise<InsightFacts> {
  const [{ enabled }, reminded] = await Promise.all([sources.status(), managesHr(viewer) ? prisma.hrInsightReminder.findMany({ where: { day: hrToday() }, select: { factCode: true } }) : []]);
  const sent = new Set(reminded.map((r) => r.factCode));
  const failed: HrInsightFactCode[] = [];
  const found = await Promise.all(
    codes.map(async (code): Promise<HrInsightFact[]> => {
      const { module, allowed, load } = FACT_SOURCES[code];
      try {
        const fact = module && !enabled[module] ? null : await sources.turn(async () => ((await allowed(viewer, sources)) ? load(sources) : null));
        if (fact === null) return [];
        return fact.count === 0 ? [] : [{ code, ...fact, canRemind: HR_INSIGHT_FACTS[code].remind && managesHr(viewer) && !sent.has(code) }];
      } catch (error) {
        console.error(`[hr-insights] fact ${code} failed: ${errorCodeOf(error)}`);
        failed.push(code);
        return [];
      }
    })
  );
  return { facts: found.flat().sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999")), failed: hrInsightFactCodes.filter((c) => failed.includes(c)) };
}
