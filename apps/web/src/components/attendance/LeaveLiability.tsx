/**
 * Leave liability and lapse forecast (7.x). Read-only: every figure comes from the API, which never
 * writes the leave ledger for this report. Shown only while the workspace setting is on (the API
 * answers `{ enabled: false }` otherwise, and these components then render nothing).
 *
 *   - LeaveLiabilitySection: Team, Insights. Totals, by type / department / manager / location (groups
 *     below the minimum group size are hidden), the "at risk of lapsing" list, a per-person
 *     month-by-month forecast, and the CSV export for admins.
 *   - MyLapseForecastLine: the employee's own "By <year end>: X will carry forward, Y will lapse" line.
 *
 * Wording and small rules live in lib/leave-liability.ts (unit-tested).
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarClock, Download } from "lucide-react";
import { useState } from "react";
import { saveBlob } from "../../lib/download";
import { formatDays } from "../../lib/leave-ui";
import {
  carryRuleText,
  figureText,
  groupRows,
  isDateKey,
  lapseLine,
  lastDayText,
  liabilityFilename,
  monthBars,
  monthText,
  shortDate,
  suppressedText,
  totalsLine
} from "../../lib/leave-liability";
import { atRiskHeader, isTooLate, nameMatches, sortRows, tooLateCount, tooLateNote, type SortDir } from "../../lib/insight-tables";
import { runInBackground } from "../../lib/run-in-background";
import type { TeamFilterParams } from "../../services/attendance-api";
import { leaveLiabilityApi, type AtRiskDto, type LiabilityGroupDto, type LiabilityReportDto, type TypeForecastRow } from "../../services/leave-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { CardError, todayKey } from "./attendance-ui";
import { InsightSection } from "./insights/InsightSection";
import { nextSort, SortHeader } from "./insights/SortHeader";

type Report = Extract<LiabilityReportDto, { enabled: true }>;
type GroupTab = "type" | "department" | "manager" | "location";

const TABS: Array<{ value: GroupTab; label: string }> = [
  { value: "type", label: "Leave type" },
  { value: "department", label: "Department" },
  { value: "manager", label: "Manager" },
  { value: "location", label: "Location" }
];

/* ------------------------------------ employee line ------------------------------------ */

/** The caller's own forecast, one line per type with something to say. Nothing while the feature is off. */
export function MyLapseForecastLine({ className }: Readonly<{ className?: string }>) {
  const q = useQuery({ queryKey: ["leave", "lapse-forecast", "me"], queryFn: leaveLiabilityApi.mine, staleTime: 5 * 60_000, retry: false });
  const data = q.data;
  if (!data?.enabled) return null;
  const lines = data.types.flatMap((t) => {
    const line = lapseLine(t, data.yearEnd);
    return line ? [{ id: t.leaveTypeId, name: t.name, line, lapse: t.lapse }] : [];
  });
  if (lines.length === 0) return null;
  const hint = data.totalLapse > 0 ? lastDayText(data.lastDayToStart, todayKey()) : null;
  return (
    <div className={className} data-testid="my-lapse-forecast">
      <ul className="grid gap-1 text-xs">
        {lines.map((l) => (
          <li key={l.id} className="flex items-start gap-1.5">
            <CalendarClock className={l.lapse > 0 ? "mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-ink" : "mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground"} aria-hidden="true" />
            <span>
              <span className="font-medium">{l.name}.</span> {l.line}
            </span>
          </li>
        ))}
      </ul>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/* ------------------------------------ team / admin ------------------------------------ */

export function LeaveLiabilitySection({ filterParams, filtered }: Readonly<{ filterParams: TeamFilterParams; filtered: boolean }>) {
  const role = useAuthStore((s) => s.user?.role);
  const admin = role === "ADMIN" || role === "SUPER_ADMIN";
  const [asOfInput, setAsOfInput] = useState("");
  const asOf = isDateKey(asOfInput) ? asOfInput : null;
  const [openFor, setOpenFor] = useState<{ id: string; name: string } | null>(null);

  const q = useQuery({
    queryKey: ["leave", "liability", asOf, filterParams],
    queryFn: () => leaveLiabilityApi.report(asOf, filterParams),
    staleTime: 60_000,
    retry: false
  });
  const download = useMutation({
    mutationFn: () => leaveLiabilityApi.exportCsv(asOf, filterParams),
    onSuccess: (blob) => saveBlob(blob, liabilityFilename(asOf, filtered)),
    onError: () => toast.error("Could not download the file", { description: "Try again in a moment." })
  });

  // Nothing at all while the feature is off, or before we know it is on.
  if (q.isLoading || q.data?.enabled === false) return null;
  const report = q.data?.enabled ? q.data : null;

  return (
    <InsightSection
      id="ti-liability"
      title="Leave balances and lapse forecast"
      description="Paid leave held today, what would carry forward at each person's leave-year end, and what would lapse if not used. Days only; approved future leave is already taken off."
      query={q}
      skeletonClass="h-48"
      action={
        admin ? (
          <Button variant="outline" size="sm" className="min-h-[36px]" disabled={download.isPending || !report} onClick={() => download.mutate()}>
            <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Export CSV
          </Button>
        ) : undefined
      }
    >
      <div className="grid min-w-0 gap-3" data-testid="leave-liability">
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="liability-as-of">As of</Label>
            <Input id="liability-as-of" type="date" value={asOfInput} onChange={(e) => setAsOfInput(e.target.value)} className="min-h-[40px] w-44" />
          </div>
          {asOfInput && (
            <Button variant="ghost" size="sm" onClick={() => setAsOfInput("")}>
              Today
            </Button>
          )}
          {report?.payrollMonthLocked && (
            <Badge variant="secondary" data-testid="liability-locked">
              Payroll month locked: figures are live, not the locked snapshot
            </Badge>
          )}
        </div>
        {report && <ReportBody report={report} onOpenPerson={(id, name) => setOpenFor({ id, name })} />}
      </div>
      <PersonForecastDialog person={openFor} asOf={asOf} onClose={() => setOpenFor(null)} />
    </InsightSection>
  );
}

function ReportBody({ report, onOpenPerson }: Readonly<{ report: Report; onOpenPerson: (id: string, name: string) => void }>) {
  const [tab, setTab] = useState<GroupTab>("type");
  if (report.people.length === 0) return <p className="text-xs text-muted-foreground">No one matches these filters.</p>;
  return (
    <>
      <p className="text-sm" data-testid="liability-totals">
        {report.totals.suppressed ? suppressedText(report.minGroupSize) : totalsLine(report.totals)}
      </p>
      <AtRiskList report={report} onOpenPerson={onOpenPerson} />
      {report.encashCap != null && <LeaversCard report={report} onOpenPerson={onOpenPerson} />}
      <div className="grid min-w-0 gap-2">
        <div role="tablist" aria-label="Group by" className="flex flex-wrap gap-1">
          {TABS.map((t) => (
            <Button key={t.value} role="tab" aria-selected={tab === t.value} size="sm" variant={tab === t.value ? "secondary" : "ghost"} onClick={() => setTab(t.value)}>
              {t.label}
            </Button>
          ))}
        </div>
        {tab === "type" ? <TypeTable report={report} /> : <GroupTable groups={groupsOf(report, tab)} minGroupSize={report.minGroupSize} />}
      </div>
      {report.notes.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">How these figures are worked out</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {report.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function groupsOf(report: Report, tab: Exclude<GroupTab, "type">): LiabilityGroupDto[] {
  if (tab === "department") return report.byDepartment;
  if (tab === "manager") return report.byManager;
  return report.byLocation;
}

type AtRiskSortKey = "name" | "department" | "lapse" | "yearEnd" | "lastDay";
const AT_RISK_PAGE = 10;

function AtRiskList({ report, onOpenPerson }: Readonly<{ report: Report; onOpenPerson: (id: string, name: string) => void }>) {
  const today = todayKey();
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [sort, setSort] = useState<{ key: AtRiskSortKey; dir: SortDir }>({ key: "lapse", dir: "desc" });
  if (report.atRisk.length === 0) return <p className="text-xs text-muted-foreground">No one is set to lose leave at their year end.</p>;

  const keyOf = {
    name: (p: AtRiskDto) => p.name,
    department: (p: AtRiskDto) => p.department,
    lapse: (p: AtRiskDto) => p.totalLapse,
    yearEnd: (p: AtRiskDto) => p.yearEnd,
    lastDay: (p: AtRiskDto) => p.lastDayToStart
  }[sort.key];
  const matching = report.atRisk.filter((p) => nameMatches(p.name, query));
  const rows = sortRows(matching, keyOf, sort.dir);
  const shown = showAll ? rows : rows.slice(0, AT_RISK_PAGE);
  const lateCount = tooLateCount(report.atRisk, today);
  const head = (key: AtRiskSortKey, label: string, firstDir: SortDir = "asc") => (
    <SortHeader label={label} active={sort.key === key} dir={sort.dir} onSort={() => setSort((s) => nextSort(s, key, firstDir))} />
  );

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">At risk of lapsing</h3>
          <p className="text-xs text-muted-foreground">{atRiskHeader(report.atRisk, formatDays)}</p>
        </div>
        <Input type="search" aria-label="Search people at risk" placeholder="Search by name" value={query} onChange={(e) => setQuery(e.target.value)} className="h-[44px] w-48 sm:h-9" />
      </div>
      {lateCount > 0 && <p className="text-xs text-muted-foreground">{tooLateNote(lateCount)}</p>}
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">No one matches.</p>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-md border border-border">
          <table className="w-full min-w-[40rem] text-left text-xs tabular-nums">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                {head("name", "Person")}
                {head("department", "Department")}
                {head("lapse", "Would lapse", "desc")}
                <th scope="col" className="px-2 py-1.5 font-medium">By type</th>
                {head("yearEnd", "Year end")}
                {head("lastDay", "Last day to start")}
              </tr>
            </thead>
            <tbody data-testid="liability-at-risk">
              {shown.map((p) => (
                <tr key={p.userId} className="border-t border-border">
                  <td className="px-2 py-1.5">
                    <button type="button" className="focus-ring rounded font-medium hover:underline" onClick={() => onOpenPerson(p.userId, p.name)}>
                      {p.name}
                    </button>
                  </td>
                  <td className="px-2 py-1.5 text-muted-foreground">{p.department ?? "—"}</td>
                  <td className="px-2 py-1.5">
                    <Badge variant="warning">{formatDays(p.totalLapse)}</Badge>
                  </td>
                  <td className="px-2 py-1.5 text-muted-foreground">{p.types.map((t) => `${t.code} ${formatDays(t.lapse).replace(/ days?$/, "")}`).join(", ")}</td>
                  <td className="px-2 py-1.5 text-muted-foreground">{shortDate(p.yearEnd)}</td>
                  <td className="px-2 py-1.5">
                    {isTooLate(p, today) ? <Badge variant="secondary">Too late</Badge> : <span>{p.lastDayToStart ? shortDate(p.lastDayToStart) : "—"}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > AT_RISK_PAGE && (
        <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      )}
    </div>
  );
}

/** Exit encashment: people with a recent or upcoming last working day, and the days that would be paid out. */
function LeaversCard({ report, onOpenPerson }: Readonly<{ report: Report; onOpenPerson: (id: string, name: string) => void }>) {
  const leavers = report.leavers ?? [];
  return (
    <div className="grid min-w-0 gap-1.5" data-testid="liability-leavers">
      <h3 className="text-sm font-medium">Leavers</h3>
      {leavers.length === 0 ? (
        <p className="text-xs text-muted-foreground">No one has a last working day in the past 30 days or ahead.</p>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-md border border-border">
          <table className="w-full min-w-[28rem] text-left text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th scope="col" className="px-2 py-1.5 font-medium">Name</th>
                <th scope="col" className="px-2 py-1.5 font-medium">Department</th>
                <th scope="col" className="px-2 py-1.5 font-medium">Last working day</th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">Encashable days</th>
              </tr>
            </thead>
            <tbody>
              {leavers.map((l) => (
                <tr key={l.userId} className="border-t border-border">
                  <td className="px-2 py-1.5">
                    <button type="button" className="focus-ring rounded font-medium hover:underline" onClick={() => onOpenPerson(l.userId, l.name)}>
                      {l.name}
                    </button>
                  </td>
                  <td className="px-2 py-1.5 text-muted-foreground">{l.department ?? "—"}</td>
                  <td className="px-2 py-1.5">{shortDate(l.lastWorkingDate)}</td>
                  <td className={NUM}>{l.encashable == null ? "—" : formatDays(l.encashable)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const NUM = "px-2 py-1.5 text-right tabular-nums";

function TypeTable({ report }: Readonly<{ report: Report }>) {
  return (
    <div className="min-w-0 overflow-x-auto rounded-md border border-border">
      <table className="w-full min-w-[34rem] text-left text-xs" data-testid="liability-by-type">
        <thead className="bg-muted/40 text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1.5 font-medium">Leave type</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Held today</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">At year end</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Carry forward</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Would lapse</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">People lapsing</th>
          </tr>
        </thead>
        <tbody>
          {report.byType.map((t) => (
            <tr key={t.leaveTypeId} className="border-t border-border">
              <td className="px-2 py-1.5">
                <span className="font-medium">{t.name}</span>
                {!t.isPaid && <span className="ml-1 text-muted-foreground">(unpaid, not counted)</span>}
              </td>
              <td className={NUM}>{figureText(t.balance, t.suppressed)}</td>
              <td className={NUM}>{figureText(t.projectedYearEnd, t.suppressed)}</td>
              <td className={NUM}>{figureText(t.carryForward, t.suppressed)}</td>
              <td className={NUM}>{figureText(t.lapse, t.suppressed)}</td>
              <td className={NUM}>{figureText(t.peopleLapsing, t.suppressed)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.byType.some((t) => t.suppressed) && <p className="border-t border-border px-2 py-1.5 text-xs text-muted-foreground">{suppressedText(report.minGroupSize)}</p>}
    </div>
  );
}

function GroupTable({ groups, minGroupSize }: Readonly<{ groups: readonly LiabilityGroupDto[]; minGroupSize: number }>) {
  const rows = groupRows(groups);
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">No groups to show.</p>;
  return (
    <div className="min-w-0 overflow-x-auto rounded-md border border-border">
      <table className="w-full min-w-[30rem] text-left text-xs" data-testid="liability-groups">
        <thead className="bg-muted/40 text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1.5 font-medium">Group</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">People</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Held today</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Carry forward</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Would lapse</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={g.key} className="border-t border-border">
              <td className="px-2 py-1.5 font-medium" title={g.suppressed ? suppressedText(minGroupSize) : undefined}>
                {g.label}
              </td>
              <td className={NUM}>{figureText(g.people, g.suppressed)}</td>
              <td className={NUM}>{figureText(g.balance, g.suppressed)}</td>
              <td className={NUM}>{figureText(g.carryForward, g.suppressed)}</td>
              <td className={NUM}>{figureText(g.lapse, g.suppressed)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.some((g) => g.suppressed) && <p className="border-t border-border px-2 py-1.5 text-xs text-muted-foreground">{suppressedText(minGroupSize)}</p>}
    </div>
  );
}

/* ------------------------------------ person forecast ------------------------------------ */

function PersonForecastDialog({ person, asOf, onClose }: Readonly<{ person: { id: string; name: string } | null; asOf: string | null; onClose: () => void }>) {
  const q = useQuery({
    queryKey: ["leave", "liability", "person", person?.id, asOf],
    queryFn: () => leaveLiabilityApi.person(person!.id, asOf),
    enabled: Boolean(person),
    retry: false
  });
  const data = q.data?.enabled ? q.data.person : null;
  return (
    <Dialog open={Boolean(person)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl" data-testid="liability-person-dialog">
        <DialogHeader>
          <DialogTitle>{person?.name ?? "Forecast"}</DialogTitle>
          <DialogDescription>{data ? `Leave year ending ${shortDate(data.yearEnd)}. Month by month, assuming no more leave is booked.` : "Month by month, assuming no more leave is booked."}</DialogDescription>
        </DialogHeader>
        {q.isLoading && <Skeleton className="h-48 w-full" />}
        {q.isError && <CardError message="This forecast could not be loaded." onRetry={() => runInBackground(q.refetch())} />}
        {data && (
          <div className="grid max-h-[65vh] gap-4 overflow-y-auto">
            {data.encashable != null && (
              <p className="text-xs" data-testid="liability-person-encashable">
                <span className="font-medium">Encashable on leaving: {formatDays(data.encashable)}.</span>
                {data.lastWorkingDate ? ` Last working day ${shortDate(data.lastWorkingDate)}.` : ""} A forecast in days; nothing is paid by this report.
              </p>
            )}
            {data.types.map((t) => (
              <TypeForecast key={t.leaveTypeId} t={t} />
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TypeForecast({ t }: Readonly<{ t: TypeForecastRow }>) {
  const bars = monthBars(t.monthly ?? []);
  return (
    <section className="grid gap-2" aria-label={t.name}>
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="text-sm font-medium">{t.name}</h3>
        <span className="text-xs text-muted-foreground">{carryRuleText(t.carryRule)}</span>
        {t.lapse > 0 && <Badge variant="warning">{formatDays(t.lapse)} would lapse</Badge>}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-4">
        <Fact label="Opening" value={t.opening} />
        <Fact label="Accrued so far" value={t.accruedToDate} />
        <Fact label="Taken" value={t.taken} />
        <Fact label="Booked ahead" value={t.scheduled} />
        <Fact label="Pending approval" value={t.pending} />
        <Fact label="Available" value={t.available} />
        <Fact label="Still to accrue" value={t.projectedAccrual} />
        <Fact label="At year end" value={t.projectedYearEnd} />
        <Fact label="Carry forward" value={t.carryForward} />
        <Fact label="Would lapse" value={t.lapse} />
        {t.encashable != null && <Fact label="Encashable on exit" value={t.encashable} />}
      </dl>
      {bars.length > 0 && (
        <div className="min-w-0 overflow-x-auto rounded-md border border-border">
          <table className="w-full min-w-[26rem] text-left text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th scope="col" className="px-2 py-1 font-medium">Month end</th>
                <th scope="col" className="px-2 py-1 text-right font-medium">Accrued</th>
                <th scope="col" className="px-2 py-1 text-right font-medium">Available</th>
                <th scope="col" className="w-2/5 px-2 py-1 font-medium"><span className="sr-only">Chart</span></th>
              </tr>
            </thead>
            <tbody>
              {bars.map((m) => (
                <tr key={m.month} className="border-t border-border">
                  <td className="px-2 py-1">{monthText(m.month)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{m.accrued}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{m.available}</td>
                  <td className="px-2 py-1">
                    <div className="relative h-2 rounded bg-muted" aria-hidden="true">
                      <div className="absolute inset-y-0 left-0 rounded bg-primary/60" style={{ width: `${m.pct}%` }} />
                      {m.lapsePct > 0 && <div className="absolute inset-y-0 left-0 rounded bg-warning/70" style={{ width: `${m.lapsePct}%` }} />}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-border px-2 py-1 text-[11px] text-muted-foreground">Bar: days available at the month end. The amber part would lapse if the year ended then.</p>
        </div>
      )}
      {t.expiringCredits.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Comp-off credits expiring on their own date: {t.expiringCredits.map((c) => `${formatDays(c.days)} on ${shortDate(c.date)}`).join(", ")}.
        </p>
      )}
    </section>
  );
}

function Fact({ label, value }: Readonly<{ label: string; value: number }>) {
  return (
    <div className="flex justify-between gap-2 border-b border-border/50 py-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
