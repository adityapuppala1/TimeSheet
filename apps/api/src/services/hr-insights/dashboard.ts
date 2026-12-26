/**
 * The HR dashboard (programme phase 9 D3 to D6). Every number comes from the service of the page behind it. Each card loads by itself: one that
 * fails says so and the others show. A failure is logged by card and error code only.
 */
import {
  HR_REPORT_PERIOD_LABELS,
  HR_PERF_STEP_LABELS,
  hrDashboardQuerySchema,
  hrInsightFactText,
  hrLastFullHalf,
  hrReportPeriodOf,
  type HrDashboardPeriod,
  type HrInsightCard,
  type HrInsightDashboard,
  type HrPerfStepDates,
  type HrStageKind
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { CSV_EOL, UTF8_BOM, csvCell } from "../../utils/csv.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { countOpenHrJobs } from "../hr-hiring/settings.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { hrFunnelOf } from "../hr-hiring/lists.js";
import { hrInsightsAiOn } from "../hr-organisation/ai-features.js";
import { getPerfSpread } from "../hr-performance/calibration.service.js";
import { insightSources, loadHrInsightFacts, type InsightSources } from "./facts.js";
import { completedExits, headcountAt, joinedIn, leavingIn, leftIn, monthCounts, monthsOf } from "./people.js";
import { attritionTenthsOf } from "./sources.js";
import { insightToday, leadsHr, managesHr, once, type InsightViewer } from "./viewer.js";

export const STAGE_LABELS: Record<HrStageKind, string> = { APPLIED: "Applied", SCREENING: "Screening", INTERVIEW: "Interview", OFFER: "Offer", HIRED: "Hired" };
const FUNNEL_DAYS = 90;
const DEPARTMENTS_SHOWN = 8;

const OFF = { state: "OFF" } as const;
const MISSING = { state: "MISSING" } as const;
type Loaded<T> = T | typeof OFF | typeof MISSING;

async function card<T extends object>(name: string, load: () => Promise<Loaded<T>>): Promise<HrInsightCard<T>> {
  try {
    const data = await load();
    return "state" in data ? data : { state: "READY", data };
  } catch (error) {
    console.error(`[hr-insights] card ${name} failed: ${errorCodeOf(error)}`);
    return { state: "FAILED" };
  }
}

/** The module's switch; off with nothing saved, there is no card (D1). */
const isOff = async (on: boolean, saved: () => Promise<number>) => !on && (await saved()) === 0;

const previousHalf = (half: string) => `${Number(half.slice(0, 4)) - 1}${half.slice(4)}`;
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);
const later = (a: string, b: string) => (a > b ? a : b);

function stepState(dates: HrPerfStepDates, today: string): "DONE" | "NOW" | "NEXT" {
  if (dates.dueOn < today) return "DONE";
  return dates.startsOn <= today ? "NOW" : "NEXT";
}

async function performanceCard({ status, cycles }: InsightSources, today: string): Promise<Loaded<Extract<NonNullable<HrInsightDashboard["performance"]>, { state: "READY" }>["data"]>> {
  if (await isOff((await status()).enabled.performance, () => prisma.hrPerfCycle.count())) return OFF;
  const [open] = await cycles();
  if (!open) return MISSING;
  const { phases, peer } = open.cycle.config;
  const steps = (["GOALS", "SELF", "PEER", "REVIEW", "CALIBRATION"] as const).flatMap((step) => {
    const dates = phases[step];
    return dates === null ? [] : [{ label: HR_PERF_STEP_LABELS[step], day: dates.dueOn, state: stepState(dates, today) }];
  });
  // An anonymous round gives no count here, and neither does a step that has not begun.
  const silent = (phases.PEER !== null && peer?.anonymous === true) || phases.REVIEW.startsOn > today;
  return {
    cycle: { id: open.cycle.id, name: open.cycle.name },
    managerReviews: silent ? null : open.reviews,
    steps: [...steps, { label: "Results", day: open.cycle.publishOn, state: open.cycle.publishOn <= today ? "NOW" : "NEXT" }]
  };
}

async function ratingsCard({ viewer, status, allCycles }: InsightSources) {
  const cycle = (await allCycles()).find((c) => c.status === "CLOSED");
  if (!cycle) return (await status()).enabled.performance ? MISSING : OFF;
  return { cycle: { id: cycle.id, name: cycle.name }, spread: await getPerfSpread(viewer, cycle.id, cycle) };
}

async function attritionCard({ users, exits }: InsightSources, today: string) {
  const half = hrLastFullHalf(today);
  // The people and exits of the trend: phase 8's rule, without its own two reads for each year.
  const read = { users: await users(), exits: completedExits(await exits()) };
  return { half, rateTenths: await attritionTenthsOf(half, read), yearBeforeTenths: await attritionTenthsOf(previousHalf(half), read) };
}

/** The route has checked hr:view. */
export async function getHrInsightDashboard(viewer: InsightViewer, query: unknown): Promise<HrInsightDashboard> {
  const key: HrDashboardPeriod = hrDashboardQuerySchema.parse(query).period ?? "THIS_MONTH";
  const today = insightToday();
  const { from, to } = hrReportPeriodOf(key, today);
  const sources = insightSources(viewer);
  const { people, turn } = sources;
  const load = <T extends object>(name: string, read: () => Promise<Loaded<T>>) => turn(() => card(name, read));
  const lead = leadsHr(viewer);
  const ahead = { gte: dayStart(later(from, today)), lte: dayStart(to) };
  const on = async (module: "positions" | "hiring") => (await sources.status()).enabled[module];
  const positionsOff = once(async () => isOff(await on("positions"), () => prisma.hrPosition.count()));
  const hiringOff = once(async () => isOff(await on("hiring"), () => prisma.hrJob.count()));

  const [headcount, joiners, leavers, vacancies, positions, funnel, performance, attention, ai] = await Promise.all([
    load("headcount", async () => ({ people: headcountAt(await people(), today, today), approved: (await positionsOff()) ? null : (await sources.positions()).approved })),
    load("joiners", async () => ({ joined: joinedIn(await people(), from, to, today), stillToJoin: await prisma.hrPreJoiner.count({ where: { status: "ACCEPTED", plannedJoinDate: ahead } }) })),
    load("leavers", async () => {
      const due = await sources.settlements();
      return { left: leftIn(await people(), from, to), stillToLeave: leavingIn(await sources.exits(), later(from, today), to), settlementsDueIn7Days: due.soon + due.overdue };
    }),
    load("vacancies", async () => ((await positionsOff()) ? OFF : { vacant: (await sources.positions()).vacant, openJobs: (await hiringOff()) ? null : await countOpenHrJobs() })),
    load("positions", async () => {
      if (await positionsOff()) return OFF;
      const all = (await sources.positions()).departments.filter((d) => d.approved > 0).sort((a, b) => b.approved - a.approved || a.name.localeCompare(b.name));
      return { departments: all.slice(0, DEPARTMENTS_SHOWN).map(({ id, name, approved, filled }) => ({ id, name, approved, filled })), more: Math.max(0, all.length - DEPARTMENTS_SHOWN) };
    }),
    load("funnel", async () => {
      if (await hiringOff()) return OFF;
      const reached = await hrFunnelOf({ appliedAt: { gte: new Date(Date.now() - FUNNEL_DAYS * HR_DAY_MS) } });
      return { stages: reached.map((s) => ({ label: STAGE_LABELS[s.kind], count: s.count })) };
    }),
    load("performance", () => performanceCard(sources, today)),
    loadHrInsightFacts(viewer, sources),
    hrInsightsAiOn()
  ]);
  const year = hrReportPeriodOf("LAST_12_MONTHS", today);
  const [trend, attrition, ratings] = lead
    ? await Promise.all([
        load("trend", async () => ({ months: monthCounts(await people(), monthsOf(year.from, year.to, today), today) })),
        load("attrition", () => attritionCard(sources, today)),
        load("ratings", () => ratingsCard(sources))
      ])
    : [null, null, null];
  return {
    day: today,
    generatedAt: new Date().toISOString(),
    period: { key, label: HR_REPORT_PERIOD_LABELS[key], from, to },
    headcount,
    joiners,
    leavers,
    vacancies,
    positions,
    funnel,
    attention: attention.facts,
    attentionFailed: attention.failed,
    performance,
    trend,
    attrition,
    ratings,
    can: { csv: true, reports: true, brief: ai.brief, ask: ai.questions, remind: managesHr(viewer) }
  };
}

type Line = [string, string, string | number | null];
const ready = <T, R>(c: HrInsightCard<T> | null, of: (data: T) => R[]): R[] => (c?.state === "READY" ? of(c.data) : []);
const percent = (tenths: number | null) => (tenths === null ? null : tenths / 10);

/** Card, figure, value. The rating spread stays on its own page and report. */
export function dashboardLines(d: HrInsightDashboard): Line[] {
  return [
    ...ready(d.headcount, (x): Line[] => [["Headcount", "People", x.people], ...(x.approved === null ? [] : [["Headcount", "Approved positions", x.approved] as Line])]),
    ...ready(d.joiners, (x): Line[] => [["Joiners", "Joined", x.joined], ["Joiners", "Still to join", x.stillToJoin]]),
    ...ready(d.leavers, (x): Line[] => [["Leavers", "Left", x.left], ["Leavers", "Still to leave", x.stillToLeave], ["Leavers", "Final settlements due in 7 days or overdue", x.settlementsDueIn7Days]]),
    ...ready(d.vacancies, (x): Line[] => [["Vacancies", "Empty positions", x.vacant], ["Vacancies", "Open jobs", x.openJobs]]),
    ...ready(d.positions, (x) => x.departments.flatMap((p): Line[] => [["Positions", `${p.name}: approved`, p.approved], ["Positions", `${p.name}: filled`, p.filled]])),
    ...ready(d.funnel, (x) => x.stages.map((s): Line => ["Hiring funnel, last 90 days", s.label, s.count])),
    ...d.attention.map((f): Line => ["Needs attention", hrInsightFactText(f), f.count]),
    ...ready(d.performance, (x): Line[] => (x.managerReviews === null ? [] : [["Performance", `${x.cycle.name}: manager reviews done`, x.managerReviews.done], ["Performance", `${x.cycle.name}: manager reviews`, x.managerReviews.total]])),
    ...ready(d.trend, (x) => x.months.flatMap((m): Line[] => [["Trend", `${m.month}: people`, m.people], ["Trend", `${m.month}: joined`, m.joined], ["Trend", `${m.month}: left`, m.left]])),
    ...ready(d.attrition, (x): Line[] => [["Attrition", `Twelve months to ${x.half}, percent`, percent(x.rateTenths)], ["Attrition", "A year earlier, percent", percent(x.yearBeforeTenths)]])
  ];
}
export const csvOf = (lines: ReadonlyArray<ReadonlyArray<string | number | null>>): string => UTF8_BOM + lines.map((cells) => cells.map(csvCell).join(",") + CSV_EOL).join("");
export const dashboardCsv = (d: HrInsightDashboard): string => csvOf([["Card", "Figure", "Value"], ["Period", "From", d.period.from], ["Period", "To", d.period.to], ...dashboardLines(d)]);
