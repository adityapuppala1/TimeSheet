/**
 * The small cards on My work ("For you"), My team ("Your team now") and the hiring dashboard ("My jobs"). They show
 * only once the insights routes answer, and a card the server answers 404 for is left out. A line with 0 is quiet text.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { HR_PERSONAL_LABELS, type HrPersonalCards, type HrPersonalItem } from "@timesheet/shared";
import { HR_INSIGHTS_KEY, hrInsightsApi, useInsightsThere } from "../../../lib/hr-insights-api";
import { useHrmsStatus } from "../../../lib/use-hrms";
import { HrLoadError, HR_CARD_CLASS } from "../hr-org-ui";
import { Skeleton } from "../../ui/skeleton";
import { cn } from "../../../lib/utils";
import { longDay, shortDay } from "./logic";

const statusOf = (error: unknown) => (error as { response?: { status?: number } } | null)?.response?.status;

function useCard<T>(name: string, queryFn: () => Promise<T>, allowed: boolean) {
  const there = useInsightsThere();
  const on = Boolean(useHrmsStatus()?.enabled.core);
  return useQuery({ queryKey: [...HR_INSIGHTS_KEY, name], queryFn, enabled: there && on && allowed, retry: false });
}

function Line({ to, label, count, hint }: Readonly<{ to: string; label: string; count: number | string; hint?: string }>) {
  return (
    <li className="border-b border-border last:border-0">
      <Link to={to} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-sm py-1">
        <span className="min-w-0 break-words text-sm">{label}</span>
        <span className="flex items-baseline gap-2">
          {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
          <span className={cn("text-sm tabular-nums", count === 0 ? "text-muted-foreground" : "font-semibold")}>{count}</span>
        </span>
      </Link>
    </li>
  );
}

function Lines({ items }: Readonly<{ items: HrPersonalItem[] }>) {
  return (
    <>
      {items.map((i) => (
        <Line key={i.code} to={i.link} label={HR_PERSONAL_LABELS[i.code]} count={i.count} hint={i.due && i.count > 0 ? `by ${shortDay(i.due)}` : undefined} />
      ))}
    </>
  );
}

function Card({ title, query, fallback, children }: Readonly<{ title: string; query: { isLoading: boolean; isError: boolean; error: unknown; data?: HrPersonalCards; refetch: () => Promise<unknown> }; fallback: string; children: (d: HrPersonalCards) => React.ReactNode }>) {
  if (statusOf(query.error) === 404) return null;
  if (!query.data && !query.isLoading && !query.isError) return null;
  return (
    <section className={HR_CARD_CLASS} aria-label={title}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {query.isLoading && <Skeleton className="h-24 w-full" />}
      {query.isError && <HrLoadError error={query.error} fallback={fallback} onRetry={() => query.refetch()} />}
      {query.data && <ul className="grid min-w-0">{children(query.data)}</ul>}
    </section>
  );
}

export function ForYouCard() {
  const me = useCard("me", hrInsightsApi.me, true);
  return (
    <Card title="For you" query={me} fallback="Your summary could not be loaded.">
      {(d) => (
        <>
          <Lines items={d.items} />
          {d.leave.map((l) => (
            <Line key={l.type} to="/app/attendance/leave" label={/leave$/i.test(l.type) ? `${l.type} left` : `${l.type} leave left`} count={`${l.days} days`} />
          ))}
        </>
      )}
    </Card>
  );
}

/** `waiting` is the number on My approvals, counted by the same inboxes. */
export function TeamNowCard({ waiting }: Readonly<{ waiting?: number }>) {
  const team = useCard("my-team", hrInsightsApi.myTeam, true);
  return (
    <Card title="Your team now" query={team} fallback="Your team summary could not be loaded.">
      {(d) => (
        <>
          {waiting !== undefined && <Line to="/app/my-approvals" label="Approvals waiting" count={waiting} />}
          <Lines items={d.items} />
        </>
      )}
    </Card>
  );
}

export function MyJobsCard({ allowed }: Readonly<{ allowed: boolean }>) {
  const there = useInsightsThere();
  const jobs = useQuery({ queryKey: [...HR_INSIGHTS_KEY, "my-jobs"], queryFn: hrInsightsApi.myJobs, enabled: there && allowed, retry: false });
  if (statusOf(jobs.error) === 404 || (!jobs.data && !jobs.isError && !jobs.isLoading)) return null;
  return (
    <section className={HR_CARD_CLASS} aria-label="My jobs">
      <h2 className="text-sm font-semibold">My jobs</h2>
      {jobs.isLoading && <Skeleton className="h-24 w-full" />}
      {jobs.isError && <HrLoadError error={jobs.error} fallback="Your jobs could not be loaded." onRetry={() => jobs.refetch()} />}
      {jobs.data?.items.length === 0 && <p className="text-sm text-muted-foreground">You work on no open job.</p>}
      <ul className="grid min-w-0">
        {(jobs.data?.items ?? []).map((j) => (
          <li key={j.id} className="border-b border-border last:border-0">
            <Link to={`/app/hiring/jobs/${encodeURIComponent(j.id)}`} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-sm py-1">
              <span className="min-w-0">
                <span className="block break-words text-sm font-medium">{`${j.code} · ${j.title}`}</span>
                <span className="block text-xs text-muted-foreground">
                  {[`${j.activeCandidates} active`, j.waiting > 0 ? `${j.waiting} waiting` : "", j.hireBy ? `hire by ${longDay(j.hireBy)}` : "", `${j.hired} of ${j.openings} hired`].filter(Boolean).join(" · ")}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {jobs.data && jobs.data.more > 0 && <p className="text-xs text-muted-foreground">{`${jobs.data.more} more jobs`}</p>}
    </section>
  );
}
