/** The hiring dashboard on a phone: what waits for you first, a few figures, then the rest. */
import { CalendarClock, ClipboardList, Clock, MessageSquare } from "lucide-react";
import type { HrHiringDashboard, HrJobStart, HrStageKind } from "@timesheet/shared";
import { daysCount } from "../../../lib/hr-hiring";
import { browserTimeZone, whenText } from "../../../lib/hr-interviews";
import { HrLoadError } from "../../people/hr-org-ui";
import { Figures, Note, PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./hire.css";

const FUNNEL: Record<HrStageKind, string> = { APPLIED: "Applied", SCREENING: "Screening", INTERVIEW: "Interview", OFFER: "Offer", HIRED: "Hired" };
const candidate = (id: string) => `/app/hiring/candidates/${encodeURIComponent(id)}`;

interface Props {
  d: HrHiringDashboard;
  /** Approved requisitions without a job, for whoever may open one. */
  toOpen: { list: HrJobStart[]; loading: boolean; failed: unknown; retry: () => Promise<unknown> } | null;
}

function Waiting({ d, toOpen }: Readonly<Props>) {
  const io = d.interviewsAndOffers;
  const today = io?.today ?? [];
  const requisitions = toOpen?.list ?? [];
  const listed = today.length + d.waitingList.length + requisitions.length;
  // Said only when it is known: nothing counted, and no list still on its way.
  const quiet = listed === 0 && d.waiting === 0 && !toOpen?.loading && !toOpen?.failed;
  return (
    <PhoneSection title="Waiting for you">
      {io && io.feedbackOverdue > 0 && <Note tone="warn" icon={MessageSquare}>{`Feedback overdue: ${io.feedbackOverdue}`}</Note>}
      {io && io.offersExpiringSoon > 0 && <Note tone="warn" icon={Clock}>{`Offers expiring in three days or fewer: ${io.offersExpiringSoon}`}</Note>}
      {toOpen?.failed ? <HrLoadError error={toOpen.failed} fallback="The requisitions could not be loaded." onRetry={toOpen.retry} /> : null}
      {quiet && <p className="text-sm text-muted-foreground">{io ? "Nobody is waiting, and there is no interview today." : "Nobody is waiting."}</p>}
      {toOpen?.loading && <p role="status" className="text-sm text-muted-foreground">Loading the requisitions…</p>}
      {listed > 0 && (
        <PhoneList label="Waiting for you">
          {today.map((t) => (
            <PhoneItem key={t.interviewId} icon={CalendarClock} tone="info" to={candidate(t.applicationId)} title={`Interview with ${t.candidateName}`} text={`${whenText(t.startsAt, t.timeZone, browserTimeZone())} · ${t.job} · ${t.round}`} />
          ))}
          {d.waitingList.map((w) => (
            <PhoneItem key={w.applicationId} icon={Clock} tone="warn" to={candidate(w.applicationId)} title={w.name} text={`${w.job} · ${w.stageName}`} end={daysCount(w.stageDays)} />
          ))}
          {requisitions.map((r) => (
            <PhoneItem key={r.requisitionId} icon={ClipboardList} to={`/app/hiring/jobs/new?requisition=${encodeURIComponent(r.requisitionId)}`} title={`Open a job: ${r.title}`} text={r.code} />
          ))}
        </PhoneList>
      )}
    </PhoneSection>
  );
}

function Shares({ label, rows }: Readonly<{ label: string; rows: { id: string; name: string; count: number; text: string }[] }>) {
  const top = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul aria-label={label} className="phone-card grid gap-3">
      {rows.map((r) => (
        <li key={r.id} className="grid gap-1">
          <span className="flex flex-wrap justify-between gap-x-2 text-sm">
            <span>{r.name}</span>
            <span className="tabular-nums text-muted-foreground">{r.text}</span>
          </span>
          <span aria-hidden="true" className="hire-meter"><i style={{ width: `${(r.count / top) * 100}%` }} /></span>
        </li>
      ))}
    </ul>
  );
}

const dash = (value: number | string | null) => value ?? "–";

/** A rate from fewer than 5 answers says nothing. */
function acceptedRate(io: NonNullable<HrHiringDashboard["interviewsAndOffers"]>): string {
  return io.offersClosed >= 5 ? `${Math.round((io.offersAccepted / io.offersClosed) * 100)}%` : "–";
}

export function PhoneHiring({ d, toOpen }: Readonly<Props>) {
  const io = d.interviewsAndOffers;
  return (
    <div className="min-w-0">
      <Figures
        of={[
          { value: d.openJobs, label: "Open jobs" },
          { value: d.activeCandidates, label: "Active candidates" },
          { value: d.waiting, label: "Waiting on us" },
          ...(io ? [{ value: io.offersWaiting, label: "Offers out" }] : [])
        ]}
      />
      {d.maxOpenJobs !== null && <p className="mt-2 text-sm text-muted-foreground">{`Your plan allows ${d.maxOpenJobs} open jobs.`}</p>}
      {d.toOpen > 0 && !toOpen && <p className="mt-2 text-sm text-muted-foreground">{`Approved requisitions without a job: ${d.toOpen}`}</p>}
      <Waiting d={d} toOpen={toOpen} />
      <PhoneSection title="Last 90 days">
        <Figures
          of={[
            { value: d.hires, label: "Hires" },
            { value: dash(d.averageDaysToHire), label: "Days to hire" },
            { value: dash(d.averageDaysToFill), label: "Days to fill" }
          ]}
        />
        {io && <p className="mt-2 text-sm text-muted-foreground">{`Offers accepted: ${acceptedRate(io)} (${io.offersAccepted} of ${io.offersClosed}).`}</p>}
      </PhoneSection>
      <PhoneSection title="How far applications got">
        <Shares label="Funnel" rows={d.funnel.map((f) => ({ id: f.kind, name: FUNNEL[f.kind], count: f.count, text: String(f.count) }))} />
      </PhoneSection>
      <PhoneSection title="Where applications came from">
        {d.sources.length === 0 && <p className="text-sm text-muted-foreground">No applications yet.</p>}
        {d.sources.length > 0 && <Shares label="Sources" rows={d.sources.map((s) => ({ id: s.source.id, name: s.source.name, count: s.applications, text: `${s.applications} applied, ${s.hired} hired` }))} />}
      </PhoneSection>
    </div>
  );
}
