/**
 * The cards of the HR dashboard. A card the caller may not see is null and is left out without a word. Each card has its
 * own state: switched off, not available yet, or could not be loaded ("Try again" asks for the dashboard again).
 */
import { Briefcase, DoorOpen, FileClock, ShieldCheck, TriangleAlert, UserPlus, Users } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { HR_INSIGHT_FACTS, hrInsightFactText, type HrInsightCard, type HrInsightDashboard, type HrInsightFact, type HrInsightFactCode, hrHalfYearMonths } from "@timesheet/shared";
import { Segmented } from "../../attendance/attendance-ui";
import { HR_CARD_CLASS } from "../hr-org-ui";
import { HrStatTile, HrStepper } from "../ui";
import { Button } from "../../ui/button";
import { InsightBars, InsightLine, ShareBars } from "./Charts";
import { longDay, monthLabel, monthName, monthTick, tenths } from "./logic";

const STATE_WORDS = { OFF: "Switched off", MISSING: "Not available yet", FAILED: "Could not be loaded" } as const;

/** A card in any state but READY says which, and only a failure offers to try again. */
function NotReady({ state, onRetry, what }: Readonly<{ state: "OFF" | "MISSING" | "FAILED"; onRetry: () => void; what: string }>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground" role={state === "FAILED" ? "alert" : undefined}>{STATE_WORDS[state]}</p>
      {state === "FAILED" && (
        <Button variant="outline" className="min-h-[44px]" aria-label={`Try again: ${what}`} onClick={onRetry}>Try again</Button>
      )}
    </div>
  );
}

function Section<T>({ title, card, onRetry, open, children }: Readonly<{ title: string; card: HrInsightCard<T> | null; onRetry: () => void; open?: { to: string; text: string }; children: (data: T) => ReactNode }>) {
  if (!card) return null;
  return (
    <section className={`${HR_CARD_CLASS} content-start`} aria-label={title}>
      <div className="flex min-w-0 items-center justify-between gap-x-3">
        <h2 className="min-w-0 break-words text-sm font-semibold">{title}</h2>
        {open && card.state === "READY" && (
          <Button asChild variant="ghost" className="-my-2 -mr-2 min-h-[44px] shrink-0 px-2 text-primary">
            <Link to={open.to}>{open.text}</Link>
          </Button>
        )}
      </div>
      {card.state === "READY" ? children(card.data) : <NotReady state={card.state} onRetry={onRetry} what={title} />}
    </section>
  );
}

/** A number that links to its list. */
function Tile<T>({ label, card, to, icon, onRetry, value, hint }: Readonly<{ label: string; card: HrInsightCard<T> | null; to: string; icon: ReactNode; onRetry: () => void; value: (d: T) => number; hint: (d: T) => string | undefined }>) {
  if (!card) return null;
  if (card.state !== "READY") {
    return (
      <div className="rounded-lg border border-border bg-card p-2.5 sm:p-3.5">
        <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-muted-foreground sm:text-xs">{label}</p>
        <NotReady state={card.state} onRetry={onRetry} what={label} />
      </div>
    );
  }
  return (
    <Link to={to} className="focus-ring block min-w-0 rounded-lg" aria-label={`${label}: ${value(card.data)}`}>
      <HrStatTile label={label} value={value(card.data)} hint={hint(card.data)} icon={icon} />
    </Link>
  );
}

const PERIOD_WORDS = { THIS_MONTH: (from: string) => `in ${monthName(from)}`, THIS_QUARTER: () => "this quarter", THIS_YEAR: () => "this year" } as const;

export function DashboardTiles({ d, onRetry }: Readonly<{ d: HrInsightDashboard; onRetry: () => void }>) {
  const when = PERIOD_WORDS[d.period.key](d.period.from);
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
      <Tile label="Headcount" card={d.headcount} to="/app/people" icon={<Users className="h-4 w-4" />} onRetry={onRetry} value={(x) => x.people} hint={(x) => (x.approved ? `of ${x.approved} approved` : undefined)} />
      <Tile label={`Joiners ${when}`} card={d.joiners} to="/app/people/onboarding" icon={<UserPlus className="h-4 w-4" />} onRetry={onRetry} value={(x) => x.joined} hint={(x) => `${x.stillToJoin} still to join`} />
      <Tile
        label={`Leavers ${when}`}
        card={d.leavers}
        to="/app/people/exits"
        icon={<DoorOpen className="h-4 w-4" />}
        onRetry={onRetry}
        value={(x) => x.left}
        hint={(x) => (x.settlementsDueIn7Days === null ? `${x.stillToLeave} still to leave` : `${x.settlementsDueIn7Days} F&F due this week`)}
      />
      <Tile label="Vacancies" card={d.vacancies} to="/app/people/organisation?tab=positions" icon={<Briefcase className="h-4 w-4" />} onRetry={onRetry} value={(x) => x.vacant} hint={(x) => (x.openJobs === null ? undefined : `${x.openJobs} jobs open`)} />
    </div>
  );
}

export function PositionsCard({ d, onRetry }: Readonly<{ d: HrInsightDashboard; onRetry: () => void }>) {
  return (
    <Section title="Approved and filled positions" card={d.positions} onRetry={onRetry} open={{ to: "/app/people/organisation", text: "Open organisation" }}>
      {(x) => (
        <>
          <p className="text-xs text-muted-foreground">Filled out of approved, by department</p>
          {x.departments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No approved positions yet.</p>
          ) : (
            <ShareBars label="Filled positions" rows={x.departments.map((r) => ({ id: r.id, label: r.name, share: r.approved > 0 ? r.filled / r.approved : 0, text: `${r.filled} of ${r.approved}` }))} />
          )}
          {x.more > 0 && <p className="text-xs text-muted-foreground">{`${x.more} more departments`}</p>}
        </>
      )}
    </Section>
  );
}

export function FunnelCard({ d, onRetry }: Readonly<{ d: HrInsightDashboard; onRetry: () => void }>) {
  return (
    <Section title="Hiring funnel, last 90 days" card={d.funnel} onRetry={onRetry} open={{ to: "/app/hiring/jobs", text: "Open jobs" }}>
      {(x) => (
        <>
          <p className="text-xs text-muted-foreground">Candidates who reached each stage</p>
          <InsightBars label="Candidates" rows={x.stages.map((s) => ({ label: s.label, value: s.count }))} />
        </>
      )}
    </Section>
  );
}

const ACTION: Partial<Record<HrInsightFactCode, string>> = { DOCUMENTS_TO_CHECK: "Check", PROBATION_DUE: "Review" };

export function AttentionCard({ items, failed, onRetry, onRemind }: Readonly<{ items: HrInsightFact[]; failed: HrInsightFactCode[]; onRetry: () => void; onRemind?: (fact: HrInsightFact) => void }>) {
  return (
    <section className={`${HR_CARD_CLASS} content-start`} aria-label="Needs attention">
      <h2 className="text-sm font-semibold">Needs attention</h2>
      {items.length === 0 && failed.length === 0 && <p className="text-sm text-muted-foreground">Nothing needs attention.</p>}
      <ul className="grid min-w-0">
        {items.map((f) => (
          <li key={f.code} className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border py-2 last:border-0">
            {f.code === "PROBATION_DUE" ? <ShieldCheck className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <FileClock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-medium">{hrInsightFactText(f)}</p>
              {f.due && <p className="text-xs text-muted-foreground">{`Next due ${longDay(f.due)}`}</p>}
            </div>
            {onRemind && f.canRemind && (
              <Button variant="ghost" className="min-h-[44px]" aria-label={`Remind: ${hrInsightFactText(f)}`} onClick={() => onRemind(f)}>Remind</Button>
            )}
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link to={f.link} aria-label={`${ACTION[f.code] ?? "Open"}: ${hrInsightFactText(f)}`}>{ACTION[f.code] ?? "Open"}</Link>
            </Button>
          </li>
        ))}
      </ul>
      {failed.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <TriangleAlert className="h-4 w-4" aria-hidden="true" />
            {`Could not be loaded: ${failed.map((c) => HR_INSIGHT_FACTS[c].source).join(", ")}`}
          </p>
          <Button variant="outline" className="min-h-[44px]" onClick={onRetry}>Try again</Button>
        </div>
      )}
    </section>
  );
}

export function PerformanceCard({ d, onRetry }: Readonly<{ d: HrInsightDashboard; onRetry: () => void }>) {
  const title = d.performance?.state === "READY" ? `Performance cycle: ${d.performance.data.cycle.name}` : "Performance cycle";
  return (
    <Section title={title} card={d.performance} onRetry={onRetry} open={d.performance?.state === "READY" ? { to: `/app/people/performance/${d.performance.data.cycle.id}`, text: "Open cycle" } : undefined}>
      {(x) => {
        const now = x.steps.findIndex((s) => s.state === "NOW");
        const current = now >= 0 ? now : x.steps.filter((s) => s.state === "DONE").length;
        const reviews = x.managerReviews;
        return (
          <>
            {reviews && (
              <div className="grid gap-1.5">
                <p className="text-sm font-semibold">{`${reviews.done} of ${reviews.total} manager reviews done`}</p>
                <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${reviews.total > 0 ? (reviews.done / reviews.total) * 100 : 0}%` }} />
                </div>
              </div>
            )}
            <HrStepper label="Cycle steps" orientation="vertical" current={current} steps={x.steps.map((s) => ({ id: s.label, label: s.label, hint: s.day ? longDay(s.day) : undefined }))} />
          </>
        );
      }}
    </Section>
  );
}

export function TrendCard({ d, onRetry }: Readonly<{ d: HrInsightDashboard; onRetry: () => void }>) {
  const [params, setParams] = useSearchParams();
  const table = params.get("trend") === "table";
  const show = (v: "chart" | "table") => {
    const next = new URLSearchParams(params);
    if (v === "table") next.set("trend", "table");
    else next.delete("trend");
    setParams(next, { replace: true });
  };
  return (
    <Section title="Headcount trend" card={d.trend} onRetry={onRetry}>
      {(x) => {
        const first = x.months[0];
        const last = x.months.at(-1);
        const summary = first && last ? `Headcount went from ${first.people} in ${monthLabel(first.month)} to ${last.people} in ${monthLabel(last.month)}.` : "No months yet.";
        return (
          <>
            <Segmented label="Show trend as" value={table ? "table" : "chart"} onChange={show} options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} className="justify-self-end" />
            <p className="text-xs text-muted-foreground">{summary}</p>
            {table ? (
              <div className="max-w-full overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <caption className="sr-only">{summary}</caption>
                  <thead>
                    <tr className="border-b border-border bg-muted/40">
                      {["Month", "People", "Joined", "Left"].map((h, i) => <th key={h} scope="col" className={i === 0 ? "px-3 py-2 text-left" : "px-3 py-2 text-right"}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {x.months.map((m) => (
                      <tr key={m.month} className="border-b border-border last:border-0">
                        <th scope="row" className="px-3 py-2 text-left font-normal">{monthLabel(m.month)}</th>
                        {[m.people, m.joined, m.left].map((n, i) => <td key={["p", "j", "l"][i]} className="px-3 py-2 text-right tabular-nums">{n}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <InsightLine labels={x.months.map((m) => monthTick(m.month))} series={[{ label: "People", values: x.months.map((m) => m.people) }]} summary={summary} />
            )}
          </>
        );
      }}
    </Section>
  );
}

export function AttritionCard({ d, onRetry }: Readonly<{ d: HrInsightDashboard; onRetry: () => void }>) {
  return (
    <Section title="Attrition" card={d.attrition} onRetry={onRetry} open={{ to: "/app/people/reports/ATTRITION", text: "Open attrition report" }}>
      {(x) => (
        <>
          <p className="text-2xl font-black tabular-nums">{tenths(x.rateTenths)}</p>
          <p className="text-xs text-muted-foreground">{`Twelve months to ${monthLabel(hrHalfYearMonths(x.half).to)}. A year earlier: ${tenths(x.yearBeforeTenths)}.`}</p>
        </>
      )}
    </Section>
  );
}

export function RatingsCard({ d, onRetry }: Readonly<{ d: HrInsightDashboard; onRetry: () => void }>) {
  return (
    <Section title="Rating spread" card={d.ratings} onRetry={onRetry} open={{ to: "/app/people/reports/RATINGS", text: "Open rating report" }}>
      {({ cycle, spread }) => {
        const lines = [...spread.groups, ...(spread.others ? [{ name: "Smaller groups together", counts: spread.others }] : []), ...(spread.total ? [{ name: "Everyone", counts: spread.total }] : [])];
        return (
          <>
            <p className="text-xs text-muted-foreground">{`${cycle.name}, a finished cycle.`}</p>
            {lines.length === 0 ? (
              <p className="text-sm text-muted-foreground">There are too few results to show without naming people.</p>
            ) : (
              <div className="relative max-w-full overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">{`Ratings by department, ${cycle.name}`}</caption>
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th scope="col" className="p-2 text-left">Department</th>
                      {spread.levels.map((l, i) => <th key={l} scope="col" className="p-2 text-center">{`${i + 1} ${l}`}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr key={line.name} className="border-b border-border last:border-0">
                        <th scope="row" className="p-2 text-left font-semibold">{line.name}</th>
                        {spread.levels.map((l, i) => <td key={l} className="p-2 text-center tabular-nums">{line.counts[i] ?? 0}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {spread.hidden > 0 && <p className="text-xs text-muted-foreground">{`${spread.hidden} people are in groups too small to show.`}</p>}
          </>
        );
      }}
    </Section>
  );
}
