/** How far a cycle is, and the spread of a finished one (programme phase 9 D11, D12). The spread is printed as the performance page gets it. */
import { HR_PERF_STEP_LABELS } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { getPerfSpread } from "../../hr-performance/calibration.service.js";
import { peerProgress, perfProgress } from "../../hr-performance/lists.js";
import { loadCycle, loadRecords, perfToday, type PerfCycleRecord } from "../../hr-performance/records.js";
import { withoutPeers } from "../facts.js";
import { bars, column, figure, groupBy, percentOf, rowOf, sumOf, totalOf, type ReportBody, type ReportBuilder } from "./shape.js";

const NO_CYCLE: ReportBody = { notes: ["SOURCE_MISSING"], summary: [], chart: null, columns: [], rows: [] };

/** null for an anonymous round: any number would say who answered. */
async function peersDone(cycle: PerfCycleRecord): Promise<{ done: number; total: number } | null> {
  const { phases, peer } = cycle.config;
  if (phases.PEER === null || peer?.anonymous !== false) return null;
  const { done, total } = peerProgress(cycle, perfToday(), await prisma.hrPerfPeerRequest.findMany({ where: { cycleId: cycle.id }, select: { entryId: true, status: true } }));
  return done === null ? null : { done, total };
}

export const goalsReviewsReport: ReportBuilder = async ({ filters }) => {
  if (filters.cycleId === undefined) return NO_CYCLE;
  const cycle = await loadCycle(prisma, filters.cycleId);
  const [records, peers] = [await loadRecords(prisma, { cycleId: cycle.id }, [cycle]), await peersDone(cycle)];
  // Peer feedback is counted for the whole cycle only.
  const steps = (own: typeof records) => perfProgress(withoutPeers(cycle), own, perfToday());
  const all = await steps(records);
  const groups = await Promise.all([...groupBy(records, (r) => r.entry.departmentName ?? "No department")].map(async ([name, own]) => ({ name, steps: await steps(own) })));
  const cells = (name: string, counts: typeof all) => [name, counts[0].total, ...counts.map((s) => s.done), sumOf(counts, (s) => s.overdue)];
  const link = `/app/people/performance/${cycle.id}`;
  return {
    notes: cycle.config.phases.PEER !== null && cycle.config.peer?.anonymous === true ? ["ANONYMOUS_ROUND"] : [],
    summary: [figure("People", all[0].total), figure("Manager reviews done", percentOf(all[all.length - 1].done ?? 0, all[0].total), "PERCENT"), ...(peers ? [figure("Peer feedback done", percentOf(peers.done, peers.total), "PERCENT")] : [])],
    chart: bars("department", ...all.map((s) => s.step)),
    columns: [column("department", "Department", "TEXT"), column("people", "People"), ...all.map((s) => column(s.step, `${HR_PERF_STEP_LABELS[s.step]} done`)), column("overdue", "Steps overdue")],
    rows: [...groups.filter((g) => g.steps[0].total > 0).sort((a, b) => a.name.localeCompare(b.name)).map((g) => rowOf(cells(g.name, g.steps), link)), ...(all[0].total > 0 ? [totalOf(cells("Total", all))] : [])]
  };
};

export const ratingsReport: ReportBuilder = async ({ viewer, filters }) => {
  if (filters.cycleId === undefined) return NO_CYCLE;
  const spread = await getPerfSpread(viewer, filters.cycleId);
  const link = `/app/people/performance/${filters.cycleId}`;
  const cells = (name: string, counts: number[]) => [name, ...counts, sumOf(counts, (n) => n)];
  const shown = spread.groups.length > 0 || spread.others !== null || spread.total !== null;
  const small = spread.others !== null || spread.hidden > 0;
  const total = spread.total ? sumOf(spread.total, (n) => n) : null;
  return {
    notes: [...(small && shown ? ["SMALL_GROUPS" as const] : []), ...(shown ? [] : ["TOO_FEW" as const])],
    summary: [figure("People rated", total)],
    chart: null,
    columns: [column("department", "Department", "TEXT"), ...spread.levels.map((label, i) => column(`level${i + 1}`, label)), column("people", "People")],
    rows: [
      ...spread.groups.map((g) => rowOf(cells(g.name, g.counts), link)),
      ...(spread.others ? [{ kind: "OTHERS" as const, cells: cells("Other departments", spread.others), link: null }] : []),
      ...(spread.total ? [totalOf(cells("Total", spread.total))] : [])
    ]
  };
};
