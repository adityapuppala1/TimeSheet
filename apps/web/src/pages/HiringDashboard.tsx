/** WHAT: /app/hiring. Counts, the funnel and sources as labelled bars, who is waiting, and requisitions still to open. */
import { MyJobsCard } from "../components/people/insights/PersonalCards";
import { useQuery } from "@tanstack/react-query";
import { Briefcase, CalendarClock, Clock, ClipboardList, FileText, Gauge, MessageSquare, Users } from "lucide-react";
import { Link } from "react-router";
import type { HrHiringDashboard, HrStageKind } from "@timesheet/shared";
import { HrHiringGate } from "../components/hiring/HrHiringGate";
import { PhoneHiring } from "../components/phone/hire/PhoneHiring";
import { usePhoneFrame } from "../lib/phone-look";
import { HrCard } from "../components/hiring/HrCandidateCards";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrPageHeader, HrStatTile, revealProps } from "../components/people/ui";
import { Skeleton } from "../components/ui/skeleton";
import { daysCount } from "../lib/hr-hiring";
import { browserTimeZone, whenText } from "../lib/hr-interviews";
import { useHiringAccess } from "../lib/use-hiring";
import { HR_HIRING_KEY, hrHiringApi } from "../services/hr-hiring-api";
import { useAuthStore } from "../store/auth";

const FUNNEL: Record<HrStageKind, string> = { APPLIED: "Applied", SCREENING: "Screening", INTERVIEW: "Interview", OFFER: "Offer", HIRED: "Hired" };

export function HiringDashboardPage() {
  return (
    <HrHiringGate need="dashboard">
      <Dashboard />
    </HrHiringGate>
  );
}

function Dashboard() {
  const dashboard = useQuery({ queryKey: [...HR_HIRING_KEY, "dashboard"], queryFn: () => hrHiringApi.dashboard(browserTimeZone()), retry: false });
  const d = dashboard.data;
  // The jobs a person works on: only who may work on jobs has any.
  const worksOnJobs = useAuthStore((s) => Boolean(s.user?.permissions?.includes("hr:hiring")));
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Hiring" icon={Gauge} description="Open jobs, candidates and who is waiting on us." />
      {dashboard.isLoading && <Skeleton className="h-96 w-full" />}
      {dashboard.isError && <HrLoadError error={dashboard.error} fallback="The dashboard could not be loaded." onRetry={() => dashboard.refetch()} />}
      {d && <Body d={d} />}
      {d && <MyJobsCard allowed={worksOnJobs} />}
    </div>
  );
}

function Bars({ label, rows }: Readonly<{ label: string; rows: Array<{ id: string; name: string; count: number; text: string }> }>) {
  const top = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul aria-label={label} className="grid min-w-0 gap-2">
      {rows.map((r, i) => (
        <li key={r.id} {...revealProps(i, "grid min-w-0 gap-1")}>
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="min-w-0 break-words">{r.name}</span>
            <span className="tabular-nums text-muted-foreground">{r.text}</span>
          </div>
          <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary motion-safe:transition-[width] motion-safe:duration-500" style={{ width: `${(r.count / top) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Body({ d }: Readonly<{ d: HrHiringDashboard }>) {
  const recruits = Boolean(useHiringAccess().data?.recruits);
  const toOpen = useQuery({ queryKey: [...HR_HIRING_KEY, "options"], queryFn: hrHiringApi.options, enabled: recruits && d.toOpen > 0, retry: false });
  const phone = usePhoneFrame();
  if (phone) {
    const open = recruits && d.toOpen > 0 ? { list: toOpen.data?.requisitions ?? [], loading: toOpen.isLoading, failed: toOpen.error, retry: () => toOpen.refetch() } : null;
    return <PhoneHiring d={d} toOpen={open} />;
  }
  const limit = d.maxOpenJobs === null ? undefined : `Your plan allows ${d.maxOpenJobs}.`;
  const io = d.interviewsAndOffers;
  // A rate from fewer than 5 answers says nothing.
  const accepted = io && io.offersClosed >= 5 ? `${Math.round((io.offersAccepted / io.offersClosed) * 100)}%` : null;
  return (
    <>
      <div {...revealProps(0, "grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4")}>
        <HrStatTile label="Open jobs" value={d.openJobs} icon={<Briefcase className="h-4 w-4" />} hint={limit} />
        <HrStatTile label="Active candidates" value={d.activeCandidates} icon={<Users className="h-4 w-4" />} />
        <HrStatTile label="Waiting on us" value={d.waiting} icon={<Clock className="h-4 w-4" />} tone={d.waiting > 0 ? "warning" : "default"} />
        <HrStatTile label="To open" value={d.toOpen} icon={<ClipboardList className="h-4 w-4" />} hint="Approved requisitions without a job." />
        <HrStatTile label="Hires" value={d.hires} hint="In the last 90 days." />
        <HrStatTile label="Days to hire" value={d.averageDaysToHire} icon={<CalendarClock className="h-4 w-4" />} hint="Average, from applying. Last 90 days." />
        <HrStatTile label="Days to fill" value={d.averageDaysToFill} icon={<CalendarClock className="h-4 w-4" />} hint="Average, from opening the job." />
      </div>
      {io && (
        <div {...revealProps(1, "grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4")}>
          <HrStatTile label="Feedback overdue" value={io.feedbackOverdue} icon={<MessageSquare className="h-4 w-4" />} tone={io.feedbackOverdue > 0 ? "warning" : "default"} />
          <HrStatTile label="Offers out" value={io.offersWaiting} icon={<FileText className="h-4 w-4" />} hint="Waiting for an answer." />
          <HrStatTile label="Offers expiring" value={io.offersExpiringSoon} icon={<Clock className="h-4 w-4" />} tone={io.offersExpiringSoon > 0 ? "warning" : "default"} hint="Three days or fewer." />
          <HrStatTile label="Offers accepted" value={accepted} icon={<FileText className="h-4 w-4" />} hint={`${io.offersAccepted} of ${io.offersClosed} in the last 90 days.`} />
        </div>
      )}
      <div {...revealProps(1, "grid min-w-0 items-start gap-4 lg:grid-cols-2")}>
        {io && (
          <HrCard title="Interviews today">
            {io.today.length === 0 && <p className="text-sm text-muted-foreground">No interviews today.</p>}
            <ul className="grid min-w-0 gap-1">
              {io.today.map((t) => (
                <li key={t.interviewId}>
                  <Link to={`/app/hiring/candidates/${encodeURIComponent(t.applicationId)}`} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-sm">
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-medium">{t.candidateName}</span>
                      <span className="block break-words text-xs text-muted-foreground">{`${t.job} · ${t.round}`}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">{whenText(t.startsAt, t.timeZone, browserTimeZone())}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </HrCard>
        )}
        <HrCard title="How far applications got (last 90 days)">
          <Bars label="Funnel" rows={d.funnel.map((f) => ({ id: f.kind, name: FUNNEL[f.kind], count: f.count, text: String(f.count) }))} />
        </HrCard>
        <HrCard title="Where applications came from (last 90 days)">
          {d.sources.length === 0 && <p className="text-sm text-muted-foreground">No applications yet.</p>}
          <Bars label="Sources" rows={d.sources.map((s) => ({ id: s.source.id, name: s.source.name, count: s.applications, text: `${s.applications} applied, ${s.hired} hired` }))} />
        </HrCard>
        <HrCard title="Waiting on us">
          {d.waitingList.length === 0 && <p className="text-sm text-muted-foreground">Nobody is waiting.</p>}
          <ul className="grid min-w-0 gap-1">
            {d.waitingList.map((w) => (
              <li key={w.applicationId}>
                <Link to={`/app/hiring/candidates/${encodeURIComponent(w.applicationId)}`} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-sm">
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-medium">{w.name}</span>
                    <span className="block break-words text-xs text-muted-foreground">{`${w.job} · ${w.stageName}`}</span>
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">{daysCount(w.stageDays)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </HrCard>
        {recruits && d.toOpen > 0 && (
          <HrCard title="Requisitions still to open">
            {toOpen.isError && <HrLoadError error={toOpen.error} fallback="The requisitions could not be loaded." onRetry={() => toOpen.refetch()} />}
            <ul className="grid min-w-0 gap-1">
              {(toOpen.data?.requisitions ?? []).map((r) => (
                <li key={r.requisitionId}>
                  <Link to={`/app/hiring/jobs/new?requisition=${encodeURIComponent(r.requisitionId)}`} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-sm">
                    <span className="min-w-0 break-words text-sm font-medium">{`${r.code} · ${r.title}`}</span>
                    <span className="text-xs text-primary">Open a job</span>
                  </Link>
                </li>
              ))}
            </ul>
          </HrCard>
        )}
      </div>
    </>
  );
}
