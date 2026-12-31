/**
 * WHAT: /app/people/reports (the library and the reader's scheduled mails) and /app/people/reports/:key (one report).
 * Who may open what is the server's answer: the library lists only that, and anything else reads as not found.
 */
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import {
  ChevronLeft,
  Clock,
  Download,
  FileBarChart,
  FileText,
  Filter,
  Info,
  GraduationCap, Laptop,
  LifeBuoy,
  Mail,
  Network,
  Percent,
  Receipt,
  Scale,
  Search,
  Target,
  UserPlus,
  Users,
  Wallet,
  type LucideIcon
} from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { HrLoadError, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { AskCard } from "../components/people/insights/AskCard";
import { cellText, filtersComplete, filtersFromParams, parsedFilters, saveBlob, withFilter } from "../components/people/insights/logic";
import { ReportChartCard } from "../components/people/insights/ReportChartCard";
import { ReportFilterBar } from "../components/people/insights/ReportFilters";
import { ScheduledList } from "../components/people/insights/ScheduledList";
import { SendByMailSheet } from "../components/people/insights/SendByMailSheet";
import { HrEmptyState, HrPageHeader, HrStatTile, HrTabsList, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import {
  HR_REPORTS,
  HR_REPORT_GROUP_LABELS,
  HR_REPORT_NOTE_LABELS,
  hrReportGroups,
  hrReportKeys,
  type HrReportKey,
  type HrReportListItem,
  type HrReportView
} from "@timesheet/shared";
import { HR_INSIGHTS_KEY, hrInsightsApi, useInsightsLibrary } from "../lib/hr-insights-api";
import { serverMessage } from "../lib/payroll";
import { usePhoneFrame } from "../lib/phone-look";
import { PhoneLibrary } from "../components/phone/money/ListPages";
import { ActsBar, Filters } from "../components/phone/money/parts";

const ICONS: Record<HrReportKey, LucideIcon> = {
  HEADCOUNT: Users,
  JOINERS_LEAVERS: UserPlus,
  VACANCIES: Network,
  HIRING_FUNNEL: Filter,
  TIME_TO_FILL: Clock,
  SOURCES: Search,
  GOALS_REVIEWS: Target,
  TRAINING: GraduationCap,
  RATINGS: Scale,
  CASES: LifeBuoy,
  ASSETS: Laptop,
  EXPENSES: Receipt,
  ATTRITION: Percent,
  SETTLEMENTS: Wallet
};

const statusOf = (error: unknown) => (error as { response?: { status?: number } } | null)?.response?.status;

/** Unknown and not allowed look the same. */
function NotFound() {
  return <HrEmptyState icon={FileText} title="This page was not found" description="It may have moved, or you may not have access to it." />;
}

export function PeopleReportsPage() {
  const library = useInsightsLibrary();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "scheduled" ? "scheduled" : "all";
  const items = library.data?.items ?? [];
  if (library.isLoading) return <Skeleton className="h-96 w-full" />;
  if (library.isError && statusOf(library.error) === 404) return <NotFound />;
  if (library.isError) return <HrLoadError error={library.error} fallback="The reports could not be loaded." onRetry={() => library.refetch()} />;
  if (items.length === 0) return <NotFound />;
  const ownOnly = items.every((i) => i.ownOnly);
  let description = ownOnly ? "Reports for the jobs you work on." : "Counts from your HR records. No names of people in any report.";
  if (tab === "scheduled") description = "Reports you send by mail.";
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Reports" icon={FileBarChart} description={description} />
      <Tabs value={tab} onValueChange={(v) => setParams(v === "all" ? {} : { tab: v }, { replace: true })} className="grid min-w-0 gap-4">
        <HrTabsList className="w-full justify-start sm:w-fit">
          <TabsTrigger value="all" className="min-h-[44px]">All reports</TabsTrigger>
          <TabsTrigger value="scheduled" className="min-h-[44px]">Scheduled</TabsTrigger>
        </HrTabsList>
        <TabsContent value="all" className="mt-0 grid min-w-0 gap-3">
          {ownOnly && <Note>These cover only the jobs you work on.</Note>}
          <Library items={items} />
        </TabsContent>
        <TabsContent value="scheduled" className="mt-0 grid min-w-0 gap-3">
          <ScheduledList />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Note({ children }: Readonly<{ children: string }>) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-border bg-primary/5 px-3 py-2 text-sm">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** The one tag a report row may carry. */
function rowTag(item: HrReportListItem): { text: string; variant: "warning" | "secondary" } | null {
  if (item.moduleOff) return { text: "Switched off", variant: "warning" };
  if (item.source === "MISSING") return { text: "Not available yet", variant: "secondary" };
  if (item.ownOnly) return { text: "Your jobs", variant: "secondary" };
  return null;
}

function Library({ items }: Readonly<{ items: HrReportListItem[] }>) {
  if (usePhoneFrame()) return <PhoneLibrary items={items} icons={ICONS} tag={rowTag} />;
  return (
    <div className="grid min-w-0 items-stretch gap-4 lg:grid-cols-2">
      {hrReportGroups.map((group, index) => {
        const rows = items.filter((i) => HR_REPORTS[i.key]?.group === group);
        if (rows.length === 0) return null;
        return (
          <section key={group} {...revealProps(index, `${HR_CARD_CLASS} content-start`)} aria-label={HR_REPORT_GROUP_LABELS[group]}>
            <h2 className="text-sm font-semibold">{HR_REPORT_GROUP_LABELS[group]}</h2>
            <ul className="grid min-w-0 content-start">
              {rows.map((item) => {
                const Icon = ICONS[item.key];
                const tag = rowTag(item);
                return (
                  <li key={item.key} className="flex min-w-0 items-center gap-3 border-b border-border py-3 last:border-0">
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium">{HR_REPORTS[item.key].label}</p>
                      <p className="break-words text-xs text-muted-foreground">{HR_REPORTS[item.key].description}</p>
                    </div>
                    {tag && <Badge variant={tag.variant}>{tag.text}</Badge>}
                    <Button asChild variant="outline" className="min-h-[44px]">
                      <Link to={`/app/people/reports/${item.key}`} aria-label={`Open ${HR_REPORTS[item.key].label}`}>Open</Link>
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export function PeopleReportPage() {
  const { key } = useParams();
  const report = hrReportKeys.find((k) => k === key);
  if (!report) return <NotFound />;
  return <Report key={report} report={report} />;
}

function Report({ report }: Readonly<{ report: HrReportKey }>) {
  const definition = HR_REPORTS[report];
  const [params, setParams] = useSearchParams();
  const [mailing, setMailing] = useState(false);
  const library = useInsightsLibrary();
  const phone = usePhoneFrame();
  const values = filtersFromParams(report, params);
  const complete = filtersComplete(values);
  // The period stands under the title in words; the others make it less than the whole company.
  const narrowed = Object.keys(values).filter((name) => !["period", "from", "to", "by"].includes(name)).length;
  const options = useQuery({ queryKey: [...HR_INSIGHTS_KEY, "options", report], queryFn: () => hrInsightsApi.options(report), retry: false });
  const view = useQuery({
    queryKey: [...HR_INSIGHTS_KEY, "report", report, values],
    queryFn: () => hrInsightsApi.report(report, values),
    enabled: complete,
    placeholderData: keepPreviousData,
    retry: false
  });
  const csv = useMutation({
    mutationFn: () => hrInsightsApi.reportCsv(report, values),
    onSuccess: (blob) => saveBlob(blob, `${report.toLowerCase()}.csv`),
    onError: () => toast.error("Could not download", { description: "Try again in a moment." })
  });
  const data = view.data;
  const filters = parsedFilters(values);
  const setFilter = (name: string, value: string) => setParams(withFilter(params, name, value), { replace: true });
  const clear = () => setParams({}, { replace: true });

  if (statusOf(view.error) === 404) return <NotFound />;
  const askOn = Boolean(library.data?.askOn && data?.can.ask && definition.askable);
  const mayMail = data?.can.schedule && filters && filters.period !== "CUSTOM";
  const download = data?.can.csv && (
    <Button variant="outline" className="min-h-[44px]" disabled={csv.isPending || !complete} onClick={() => csv.mutate()}>
      <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
      Download CSV
    </Button>
  );
  const mail = mayMail && (
    <Button className="min-h-[44px]" onClick={() => setMailing(true)}>
      <Mail className="mr-1.5 h-4 w-4" aria-hidden="true" />
      Send by mail
    </Button>
  );
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title={definition.label}
        icon={ICONS[report]}
        crumbLabel={definition.label}
        description={data?.periodText ? `${data.periodText}.` : definition.description}
        actions={phone ? undefined : (
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link to="/app/people/reports">
                <ChevronLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
                All reports
              </Link>
            </Button>
            {download}
            {mail}
          </div>
        )}
      />
      <Filters summary={narrowed > 0 ? `Filters, ${narrowed} on` : "Filters"} startOpen={!complete}>
        <ReportFilterBar report={report} values={values} used={data?.filters} options={options.data} onChange={setFilter} />
      </Filters>
      {!complete && <Note>Choose both dates, two years apart at most.</Note>}
      {view.isLoading && <Skeleton className="h-96 w-full" />}
      {view.isError && (
        <div className="grid gap-2">
          <HrLoadError error={view.error} fallback="This report could not be loaded." onRetry={() => view.refetch()} />
          {statusOf(view.error) === 422 && <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={clear}>Clear filters</Button>}
        </div>
      )}
      {data && !view.isError && <Body view={data} onClear={clear} />}
      {phone && (
        <ActsBar className="">
          {mail}
          {download}
        </ActsBar>
      )}
      {askOn && filters && <AskCard key={JSON.stringify(values)} about={{ about: report, filters }} />}
      {csv.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(csv.error, "The file could not be made. Try again.")}</p>}
      {mailing && filters && (
        <SendByMailSheet report={report} label={definition.label} filters={filters} onClose={() => setMailing(false)} onSaved={() => setMailing(false)} />
      )}
    </div>
  );
}

function Body({ view, onClear }: Readonly<{ view: HrReportView; onClear: () => void }>) {
  const noReasons = view.key === "ATTRITION" && view.filters.by === "REASON" && view.rows.length === 0 && !view.notes.includes("TOO_FEW") && view.source !== "MISSING";
  return (
    <>
      {view.summary.length > 0 && (
        <div className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
          {view.summary.map((s) => (
            <HrStatTile key={s.label} label={s.label} hint={s.hint} value={s.kind === "NUMBER" && typeof s.value === "number" ? s.value : cellText(s.value, s.kind)} />
          ))}
        </div>
      )}
      {view.notes.map((n) => (
        <Note key={n}>{HR_REPORT_NOTE_LABELS[n]}</Note>
      ))}
      {view.rows.length > 0 && <ReportChartCard view={view} />}
      {noReasons && <HrEmptyState icon={FileBarChart} title="No reasons recorded" description="Reasons come from finished exit interviews. Nobody who left in this period has one." />}
      {view.rows.length === 0 && !noReasons && view.source !== "MISSING" && !view.notes.includes("TOO_FEW") && (
        <HrEmptyState
          icon={FileBarChart}
          title="No figures for these filters"
          description="Choose a longer period or remove a filter."
          action={<Button variant="outline" className="min-h-[44px]" onClick={onClear}>Clear filters</Button>}
        />
      )}
    </>
  );
}
