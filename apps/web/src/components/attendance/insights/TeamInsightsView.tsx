/**
 * Attendance → Team → Insights, answer first and detail last:
 *   1 controls + one-sentence summary   2 key figures   3 needs attention
 *   4 trend by day   5 breakdown   6 patterns   7 more detail
 *
 * Every figure is computed by the server over the FILTERED people (department / manager / location
 * ANDed onto the caller's scope). The previous period is the same endpoint asked for the period
 * before; "unexplained" is the guard list asked for the same period (7 / 30 / 90 days ending today).
 */
import { useQuery } from "@tanstack/react-query";
import { Users2 } from "lucide-react";
import { useMemo, useState } from "react";
import { attendanceAnalyticsApi, attendanceApi, attendanceTeamApi, type TeamBreakdownDimension } from "../../../services/attendance-api";
import { attentionRows, previousRange, summarySentence, trendPoints, unexplainedTotals, withUnexplained } from "../../../lib/attendance-insights";
import { lateMarksLine } from "../../../lib/late-marks";
import type { TeamFiltersApi } from "../../../lib/team-filters";
import { runInBackground } from "../../../lib/run-in-background";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Skeleton } from "../../ui/skeleton";
import { RangeSelector, useRange } from "../AttendanceAnalytics";
import { CardError } from "../attendance-ui";
import { TeamFilterBar } from "../TeamFilterBar";
import { PersonDialog } from "../PersonDialog";
import { rowKey } from "../TeamViews";
import { AttendanceTrendChart } from "./AttendanceTrendChart";
import { BreakdownTable, DIMENSION_OPTIONS } from "./BreakdownTable";
import { InsightSection } from "./InsightSection";
import { InsightsKpis, InsightsKpisSkeleton } from "./InsightsKpis";
import { MoreDetail } from "./MoreDetail";
import { NeedsAttentionList } from "./NeedsAttentionCard";
import { PatternsCard } from "./PatternsCard";
import { absenceApi } from "../../../services/absence-api";
import { AbsenceScoresTable } from "../AbsenceInsights";
import { LeaveLiabilitySection } from "../LeaveLiability";
import { WeeklySummaryCard } from "./WeeklySummaryCard";

export function TeamInsightsView({ filters }: Readonly<{ filters: TeamFiltersApi }>) {
  const range = useRange();
  const f = filters.filterParams;
  const prev = previousRange(range.from, range.to);
  const [dimension, setDimension] = useState<TeamBreakdownDimension>("department");

  const q = useQuery({ queryKey: ["attendance", "analytics", "team", range.from, range.to, f], queryFn: () => attendanceAnalyticsApi.team(range.from, range.to, f) });
  const before = useQuery({ queryKey: ["attendance", "analytics", "team", prev.from, prev.to, f], queryFn: () => attendanceAnalyticsApi.team(prev.from, prev.to, f), retry: false });
  const un = useQuery({ queryKey: ["attendance", "team", "unexplained", range.days, f], queryFn: () => attendanceApi.teamUnexplained(f, range.days), staleTime: 60_000, retry: false });
  // 7.x absence insights: a rolling 52 weeks (not the period selector). { enabled: false } while off.
  const absence = useQuery({ queryKey: ["attendance", "absence", "team", f], queryFn: () => absenceApi.team(f), staleTime: 60_000, retry: false });
  const absenceData = absence.data?.enabled ? absence.data : null;

  const data = q.data;
  const items = un.data?.items;
  const attention = useMemo(
    () => (data && items ? attentionRows(items, data.overview.people, data.people, data.lateMarks?.byUser, absenceData?.people ?? []) : null),
    [data, items, absenceData]
  );
  const unexplainedTotal = useMemo(() => (items ? unexplainedTotals(items) : undefined), [items]);
  const points = useMemo(() => (data?.overview.daily ? trendPoints(data.overview.daily) : null), [data]);
  const breakdownRows = useMemo(() => (data && items ? withUnexplained(dimension, data.overview.breakdown[dimension], items, data.overview.people) : null), [data, items, dimension]);

  // "Details" on a Needs-attention row: fetch that person's row for today (the same row Who's in lists)
  // and open the same dialog. One small request on demand, nothing loaded until someone asks.
  const [openFor, setOpenFor] = useState<{ id: string; name: string } | null>(null);
  const personRow = useQuery({
    queryKey: ["attendance", "team", "person-row", range.to, openFor?.id],
    queryFn: async () => (await attendanceTeamApi.teamDay({ date: range.to, search: openFor!.name, pageSize: 100 })).rows.find((r) => r.user.id === openFor!.id) ?? null,
    enabled: Boolean(openFor),
    retry: false
  });
  const dialogRow = openFor ? (personRow.data ?? null) : null;
  const lateness = data?.lateness ?? null;

  const pick = (dim: TeamBreakdownDimension, value: string) => {
    const key = DIMENSION_OPTIONS.find((o) => o.value === dim)!.filter;
    filters.update({ [key]: [value] });
  };

  const empty = data && data.people.length === 0;
  const hidden = data ? `Group figures are hidden: fewer than ${data.minGroupSize} people match, and averages would describe individuals.` : null;

  return (
    <section aria-label="Team insights" className="grid min-w-0 gap-4">
      {/* Renders nothing while the weekly summary setting is off. */}
      <WeeklySummaryCard />
      <div className="grid min-w-0 gap-2">
        <div className="flex min-w-0 flex-wrap items-start gap-2">
          <RangeSelector value={range.days} onChange={range.setDays} />
          <div className="min-w-0 flex-1 basis-80"><TeamFilterBar filters={filters} showSort={false} showGroup={false} /></div>
        </div>
        <div className="text-sm font-medium" aria-live="polite" data-testid="insights-summary">
          {q.isLoading && <Skeleton className="h-5 w-72 max-w-full" />}
          {data && !empty && summarySentence({ people: data.people.length, from: range.from, to: range.to, presenceRate: data.overview.totals?.presenceRate ?? null, needAttention: attention?.length ?? 0 })}
        </div>
      </div>

      {empty && filters.active > 0 && <EmptyState compact icon={Users2} title="No one matches these filters" action={<Button variant="outline" onClick={filters.clearFilters}>Clear filters</Button>} />}
      {empty && filters.active === 0 && <EmptyState compact icon={Users2} title="No one reports to you yet" />}

      {!empty && (
        <>
          {q.isLoading && <InsightsKpisSkeleton />}
          {q.isError && <CardError message="Key figures could not be loaded." onRetry={() => runInBackground(q.refetch())} />}
          {data && <InsightsKpis current={data} previous={before.data} unexplained={unexplainedTotal} periodDays={range.days} hidden={hidden} />}

          <InsightSection id="ti-attention" title="Needs attention" description={absenceData ? "People with days nobody can explain, an absence score in a band, an absence pattern, or repeated late punch-ins, most serious first." : "People with days nobody can explain, or repeated late punch-ins, most serious first."} query={un} skeletonClass="h-28">
            <NeedsAttentionList rows={attention ?? []} lateness={Boolean(data?.lateness.enabled)} windowDays={range.days} openingId={personRow.isFetching ? (openFor?.id ?? null) : null} onOpenPerson={(r) => setOpenFor({ id: r.userId, name: r.name })} />
          </InsightSection>

          {absenceData && (
            <InsightSection
              id="ti-absence"
              title="Absence scores"
              description={absenceData.bradford ? "Bradford factor over the last 52 weeks (separate absences × separate absences × days), and absences around weekends or holidays. Only counted leave types and unapproved absences count." : `Absences around weekends or holidays over the last ${absenceData.patternWindowDays} days. Only counted leave types and unapproved absences count.`}
              query={absence}
              skeletonClass="h-40"
            >
              <AbsenceScoresTable data={absenceData} onOpenPerson={(id, name) => setOpenFor({ id, name })} />
            </InsightSection>
          )}

          {/* 7.x leave liability: renders nothing while the workspace setting is off. */}
          <LeaveLiabilitySection filterParams={f} filtered={filters.active > 0} />

          <InsightSection id="ti-trend" title="Day by day" description="Who was in, late, on leave or away on each day of the period." query={q} skeletonClass="h-72">
            {points ? <AttendanceTrendChart points={points} lateness={Boolean(data?.lateness.enabled)} /> : <p className="text-xs text-muted-foreground">{hidden}</p>}
          </InsightSection>

          <InsightSection id="ti-breakdown" title="Breakdown" description="Compare groups. Select one to narrow this page to it." query={q} skeletonClass="h-48">
            {data && (
              <BreakdownTable
                dimension={dimension}
                onDimension={setDimension}
                rows={breakdownRows ?? data.overview.breakdown[dimension].map((r) => ({ ...r, unexplained: null }))}
                lateness={data.lateness.enabled}
                minGroupSize={data.minGroupSize}
                onPick={pick}
              />
            )}
            {data?.lateMarks && data.lateMarks.total > 0 && data.people.length >= data.minGroupSize && (
              <p className="mt-2 text-xs text-muted-foreground" data-testid="insights-late-marks">
                {lateMarksLine(data.lateMarks)} waiting for a decision across these people (Team, Late marks).
              </p>
            )}
          </InsightSection>

          <InsightSection id="ti-patterns" title="Patterns" description="When people punch in, and which weekdays they miss most." query={q} skeletonClass="h-56">
            {data && <PatternsCard group={data.group} min={data.minGroupSize} />}
          </InsightSection>

          <PersonDialog row={dialogRow} date={range.to} lateness={lateness} statusKey={dialogRow ? rowKey(dialogRow, lateness) : null} onClose={() => setOpenFor(null)} />
          {data && <MoreDetail data={data} from={range.from} to={range.to} filters={f} />}
        </>
      )}
    </section>
  );
}
