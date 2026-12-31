/** WHAT: /app/people/dashboard (hr:view). One page over the numbers the other People pages already own. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, FileText, LayoutDashboard } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { HrLoadError } from "../components/people/hr-org-ui";
import { AskCard } from "../components/people/insights/AskCard";
import { BriefCard, ReminderSheet, type ReminderDraft } from "../components/people/insights/BriefCard";
import { AttentionCard, AttritionCard, DashboardTiles, FunnelCard, PerformanceCard, PositionsCard, RatingsCard, TrendCard } from "../components/people/insights/DashboardCards";
import { saveBlob } from "../components/people/insights/logic";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Segmented } from "../components/attendance/attendance-ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { hrDashboardPeriods, hrInsightFactText, type HrDashboardPeriod, type HrInsightDashboard } from "@timesheet/shared";
import { HR_INSIGHTS_KEY, hrInsightsApi } from "../lib/hr-insights-api";
import { usePhoneFrame } from "../lib/phone-look";
import { PhoneAttention, PhoneDashboardTop } from "../components/phone/people/PhoneDashboard";
import { runInBackground } from "../lib/run-in-background";

const PERIODS: ReadonlyArray<{ value: HrDashboardPeriod; label: string }> = [
  { value: "THIS_MONTH", label: "This month" },
  { value: "THIS_QUARTER", label: "Quarter" },
  { value: "THIS_YEAR", label: "Year" }
];

export function PeopleDashboardPage() {
  const [params, setParams] = useSearchParams();
  const period = hrDashboardPeriods.find((p) => p === params.get("period")) ?? "THIS_MONTH";
  const dashboard = useQuery({ queryKey: [...HR_INSIGHTS_KEY, "dashboard", period], queryFn: () => hrInsightsApi.dashboard(period), retry: false });
  const csv = useMutation({
    mutationFn: () => hrInsightsApi.dashboardCsv(period),
    onSuccess: (blob) => saveBlob(blob, "hr-dashboard.csv"),
    onError: () => toast.error("Could not export", { description: "Try again in a moment." })
  });
  const d = dashboard.data;
  const phone = usePhoneFrame();
  const missing = (dashboard.error as { response?: { status?: number } } | null)?.response?.status === 404;
  if (missing) return <HrEmptyState icon={FileText} title="This page was not found" description="It may have moved, or you may not have access to it." />;
  const change = (value: HrDashboardPeriod) => {
    const next = new URLSearchParams(params);
    if (value === "THIS_MONTH") next.delete("period");
    else next.set("period", value);
    setParams(next, { replace: true });
  };
  const tools = (
    <div className="flex min-w-0 max-w-full flex-wrap gap-2">
      <Segmented label="Period" value={period} onChange={change} options={PERIODS} />
      {d?.can.csv && (
        <Button variant="outline" className="min-h-[44px]" disabled={csv.isPending} onClick={() => csv.mutate()}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Export
        </Button>
      )}
    </div>
  );
  return (
    <div className="grid min-w-0 gap-5">
      {phone ? (
        <PhoneDashboardTop d={d} onRetry={() => runInBackground(dashboard.refetch())} tools={tools} />
      ) : (
        <HrPageHeader title="HR dashboard" icon={LayoutDashboard} description="What needs HR today, and how the workforce is changing." actions={tools} />
      )}
      {dashboard.isLoading && <Skeleton className="h-96 w-full" />}
      {dashboard.isError && <HrLoadError error={dashboard.error} fallback="The dashboard could not be loaded." onRetry={() => dashboard.refetch()} />}
      {d && <Body d={d} period={period} phone={phone} onRetry={() => runInBackground(dashboard.refetch())} />}
    </div>
  );
}

function Body({ d, period, onRetry, phone }: Readonly<{ d: HrInsightDashboard; period: HrDashboardPeriod; onRetry: () => void; phone: boolean }>) {
  const [drafts, setDrafts] = useState<ReminderDraft[] | null>(null);
  // With the briefing on, reminders are drafted from the brief. Without it each row can be reminded by hand.
  const remind = d.can.remind && !d.can.brief ? (f: { code: ReminderDraft["code"]; count: number }) => setDrafts([{ code: f.code, text: `${hrInsightFactText(f)}. Please have a look.` }]) : undefined;
  const lower = d.trend || d.attrition || d.ratings;
  return (
    <>
      {phone ? <PhoneAttention d={d} onRetry={onRetry} onRemind={remind} /> : <DashboardTiles d={d} onRetry={onRetry} />}
      <BriefCard period={period} facts={d.attention} ai={d.can.brief} canRemind={d.can.remind} onDrafts={setDrafts} />
      {(d.positions || d.funnel) && (
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <PositionsCard d={d} onRetry={onRetry} />
          <FunnelCard d={d} onRetry={onRetry} />
        </div>
      )}
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        {!phone && <AttentionCard items={d.attention} failed={d.attentionFailed} onRetry={onRetry} onRemind={remind} />}
        <PerformanceCard d={d} onRetry={onRetry} />
      </div>
      {lower && (
        <div className="grid min-w-0 gap-4 md:grid-cols-2">
          <TrendCard d={d} onRetry={onRetry} />
          <AttritionCard d={d} onRetry={onRetry} />
          <RatingsCard d={d} onRetry={onRetry} />
        </div>
      )}
      {d.can.ask && <AskCard key={period} about={{ about: "DASHBOARD", period }} />}
      {drafts && <ReminderSheet drafts={drafts} onClose={() => setDrafts(null)} />}
    </>
  );
}
