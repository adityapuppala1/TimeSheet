/**
 * 7.6 work from home. Four pieces, all hidden while WFH is off (plan capability + workspace switch,
 * read once from /attendance/hr/status):
 *
 * - MyWfh (Leave -> Work from home): the quarter's quota, a request form and the person's own list.
 * - WfhInbox (Team -> approvals rail): requests waiting on you; reject needs a note. The approver sees the reason.
 * - WfhReportView (Organisation -> Work from home, admins): one row per person for a quarter.
 * - useWfhTeam: the days people work from home, for the team calendar (status only, never a reason).
 *
 * Server messages (quota exceeded, overlap, on leave) are shown verbatim.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Home, Inbox, UserX } from "lucide-react";
import { useMemo, useState } from "react";
import { addDayKeys } from "../../lib/attendance-calendar";
import { decidesAsLine } from "../../lib/decides-as";
import { quotaLine, recentQuarters, WFH_STATUS_TEXT, WFH_STATUS_TONE, wfhCancellable, wfhRangeLine } from "../../lib/hr-ui";
import { runInBackground } from "../../lib/run-in-background";
import { hrPolicyApi } from "../../services/attendance-api";
import { wfhApi, type WfhRequest } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { DatePicker } from "../ui/date-picker";
import { EmptyState } from "../ui/empty-state";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { CardError, PersonAvatar, SectionCard, Segmented, todayKey } from "./attendance-ui";
import { useModuleAllowed } from "../../lib/module-access";

const HR_STATUS_KEY = ["attendance", "hr", "status"] as const;
const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

export function useHrStatus() {
  const user = useAuthStore((s) => s.user);
  return useQuery({ queryKey: HR_STATUS_KEY, queryFn: hrPolicyApi.status, enabled: Boolean(user), staleTime: 60_000, retry: false });
}

/** Own attendance, leave and work from home are for people tagged Employee (accountType). True until the server says otherwise. */
export function useIsEmployee(): boolean {
  return useHrStatus().data?.employee !== false;
}

export function NotAnEmployeeNotice() {
  return <EmptyState icon={UserX} title="Not for this account" description="Attendance and leave are for employees. Your account is tagged as external. Ask a super admin if that is wrong." />;
}

export function useWfhEnabled(): boolean {
  const allowed = useModuleAllowed("leave.wfh");
  return Boolean(useHrStatus().data?.wfhEnabled) && allowed;
}

export function useProbationEnabled(): boolean {
  const allowed = useModuleAllowed("probation");
  return Boolean(useHrStatus().data?.probationEnabled) && allowed;
}

/** Approved and pending WFH days for the calendar window (status only). Empty while WFH is off. */
export function useWfhTeam(from: string, to: string) {
  const on = useWfhEnabled();
  const q = useQuery({ queryKey: ["attendance", "wfh", "team", from, to], queryFn: () => wfhApi.team(from, to), enabled: on, retry: false, staleTime: 60_000 });
  return useMemo(() => {
    const map = new Map<string, string>();
    if (on && q.data?.enabled) for (const i of q.data.items) map.set(`${i.userId}|${i.date}`, i.status);
    return map;
  }, [on, q.data]);
}

function StatusBadge({ r }: Readonly<{ r: Pick<WfhRequest, "status" | "overQuota"> }>) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge variant={WFH_STATUS_TONE[r.status]}>{WFH_STATUS_TEXT[r.status]}</Badge>
      {r.overQuota && (
        <Badge variant="warning" title="More days than the quarterly allowance">
          Over quota
        </Badge>
      )}
    </span>
  );
}

function invalidateWfh(qc: ReturnType<typeof useQueryClient>) {
  runInBackground(qc.invalidateQueries({ queryKey: ["attendance", "wfh"] }));
}

export const WFH_ADMIN_CANCEL_MIN = 3;
export const WFH_ADMIN_CANCEL_MAX = 500;

/** Admin-only "Cancel request" with a required reason. The API accepts pending and approved requests. */
export function WfhAdminCancel({ request }: Readonly<{ request: Pick<WfhRequest, "id" | "status" | "startDate" | "endDate" | "days" | "user"> }>) {
  const qc = useQueryClient();
  const admin = useAuthStore((s) => s.user?.role === "SUPER_ADMIN" || s.user?.role === "ADMIN");
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const cancel = useMutation({
    mutationFn: () => wfhApi.adminCancel(request.id, reason.trim()),
    onSuccess: () => {
      toast.success("Request cancelled", { description: "The person has been told." });
      setOpen(false);
      setReason("");
      invalidateWfh(qc);
    },
    onError: (err) => {
      toast.error("Could not cancel the request", { description: serverMessage(err, "Try again.") });
      invalidateWfh(qc);
    }
  });
  if (!admin || (request.status !== "PENDING" && request.status !== "APPROVED")) return null;
  const valid = reason.trim().length >= WFH_ADMIN_CANCEL_MIN;
  return (
    <>
      <Button variant="outline" size="sm" className="min-h-[44px] text-destructive sm:min-h-8" onClick={() => setOpen(true)}>
        Cancel request…
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (cancel.isPending) return;
          setOpen(o);
          // A draft written for one request must never reappear for the next one.
          if (!o) setReason("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel this work-from-home request?</DialogTitle>
            <DialogDescription>
              {request.user?.name ?? "The person"}, {wfhRangeLine(request)}. They get an email with your reason.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor={`wfh-admin-cancel-${request.id}`}>Reason (required)</Label>
            <Textarea id={`wfh-admin-cancel-${request.id}`} rows={3} maxLength={WFH_ADMIN_CANCEL_MAX} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </div>
          <DialogFooter>
            <Button variant="ghost" disabled={cancel.isPending} onClick={() => setOpen(false)}>
              Keep request
            </Button>
            <Button variant="destructive" disabled={!valid || cancel.isPending} onClick={() => cancel.mutate()}>
              Cancel request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* --------------------------------- employee --------------------------------- */

export function MyWfh() {
  const qc = useQueryClient();
  const today = todayKey();
  const on = useWfhEnabled();
  const mine = useQuery({ queryKey: ["attendance", "wfh", "me"], queryFn: wfhApi.me, enabled: on });
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const submit = useMutation({
    mutationFn: () => wfhApi.request({ startDate: start, endDate: end || start, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
    onSuccess: () => {
      toast.success("Work from home requested");
      setStart("");
      setEnd("");
      setReason("");
      setFormError(null);
      invalidateWfh(qc);
    },
    onError: (err) => setFormError(serverMessage(err, "The request could not be sent. Try again."))
  });
  const cancel = useMutation({
    mutationFn: (id: string) => wfhApi.cancel(id),
    onSuccess: () => {
      toast.success("Request cancelled");
      invalidateWfh(qc);
    },
    onError: (err) => {
      toast.error("Could not cancel", { description: serverMessage(err, "Try again.") });
      invalidateWfh(qc);
    }
  });

  if (!on) return <EmptyState icon={Home} title="Work from home is not switched on" description="Your workspace has not turned work from home on. Ask an admin if you expected to see it." />;
  if (mine.isLoading) return <Skeleton className="h-48 w-full" aria-busy="true" />;
  if (mine.isError || !mine.data) return <CardError message="Work from home could not be loaded." onRetry={() => runInBackground(mine.refetch())} />;
  const d = mine.data;
  const canSubmit = Boolean(start) && !submit.isPending;

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="grid min-w-0 content-start gap-4">
        <SectionCard title={`Allowance for ${d.quarter}`} description={d.eligible ? `${d.quarterFrom} to ${d.quarterTo}` : undefined} headingId="wfh-quota">
          {d.eligible ? (
            <>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Work from home allowance">
                {[
                  ["Quota", d.quota],
                  ["Approved", d.approved],
                  ["Pending", d.pending],
                  ["Remaining", Math.max(d.remaining, 0)]
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-border bg-card p-3">
                    <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
                    <dd className="mt-0.5 text-xl font-black tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">
                {quotaLine(d)}.{" "}
                {d.overQuotaRule === "ALLOW_FLAGGED" ? "Asking for more than your allowance is allowed, and is flagged for your approver." : "Asking for more than your allowance is not allowed."}
              </p>
            </>
          ) : (
            <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground" data-testid="wfh-not-eligible">
              Work from home is for office-based people. Your work mode{d.workMode ? ` (${d.workMode.toLowerCase()})` : ""} does not include a work-from-home allowance.
            </p>
          )}
        </SectionCard>

        {d.eligible && (
          <SectionCard title="Ask to work from home" description={d.requiresApproval ? "Your approver decides." : "Approved automatically."} headingId="wfh-form">
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                setFormError(null);
                submit.mutate();
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="wfh-start">First day</Label>
                  <DatePicker id="wfh-start" value={start} onChange={(v) => { setStart(v); if (end && end < v) setEnd(""); }} minValue={addDayKeys(today, -30)} className="w-full" placeholder="First day" />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="wfh-end">Last day</Label>
                  <DatePicker id="wfh-end" value={end} onChange={setEnd} minValue={start || addDayKeys(today, -30)} className="w-full" placeholder="Same day" />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="wfh-reason">Reason (optional)</Label>
                <Textarea id="wfh-reason" rows={2} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              {formError && (
                <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-ink" data-testid="wfh-form-error">
                  {formError}
                </p>
              )}
              <Button type="submit" className="min-h-[44px] justify-self-start" disabled={!canSubmit}>
                Send request
              </Button>
            </form>
          </SectionCard>
        )}
      </div>

      <SectionCard title="Your requests" description="This year" headingId="wfh-list">
        {d.requests.length === 0 && <EmptyState compact icon={Home} title="No requests yet" description="Days you ask to work from home appear here." />}
        {d.requests.length > 0 && (
          <ul className="grid gap-2">
            {d.requests.map((r) => (
              <li key={r.id} className="grid min-w-0 gap-1 rounded-lg border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">{wfhRangeLine(r)}</p>
                  <StatusBadge r={r} />
                </div>
                {r.reason && <p className="text-xs text-muted-foreground">“{r.reason}”</p>}
                {r.decisionNote && <p className="text-xs text-muted-foreground">Note: {r.decisionNote}</p>}
                {r.cancelReason && <p className="text-xs text-muted-foreground">Cancelled: {r.cancelReason}</p>}
                {wfhCancellable(r, today) && (
                  <Button variant="outline" size="sm" className="min-h-[44px] justify-self-start sm:min-h-8" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                    Cancel request
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

/* --------------------------------- approver --------------------------------- */

export function WfhInbox() {
  const qc = useQueryClient();
  const on = useWfhEnabled();
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const inbox = useQuery({ queryKey: ["attendance", "wfh", "inbox"], queryFn: wfhApi.inbox, enabled: on, retry: false });
  const decide = useMutation({
    mutationFn: ({ id, decision, text }: { id: string; decision: "APPROVE" | "REJECT"; text?: string }) => wfhApi.decide(id, decision, text),
    onSuccess: (_r, v) => {
      toast.success(v.decision === "APPROVE" ? "Work from home approved" : "Work from home rejected");
      setRejecting(null);
      setNote("");
      invalidateWfh(qc);
    },
    onError: (err) => {
      toast.error("Could not record that decision", { description: serverMessage(err, "Try again.") });
      invalidateWfh(qc);
    }
  });
  if (!on) return null;
  const items = inbox.data?.items ?? [];
  return (
    <SectionCard title="Work from home" description={items.length > 0 ? `${items.length} waiting on you` : "Requests waiting on you"} headingId="wfh-inbox-heading">
      {inbox.isLoading && <Skeleton className="h-16 w-full" />}
      {inbox.isError && <CardError message="Work-from-home requests could not be loaded." onRetry={() => runInBackground(inbox.refetch())} />}
      {inbox.data && items.length === 0 && <EmptyState compact icon={Inbox} title="Nothing waiting" description="Work-from-home requests for you to decide show up here." />}
      {items.length > 0 && (
        <ul className="grid gap-2">
          {items.map((r) => (
            <li key={r.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-sm">
              <div className="flex min-w-0 items-start gap-2">
                <PersonAvatar name={r.user?.name ?? "Someone"} avatarUrl={r.user?.avatarUrl} className="h-7 w-7" />
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.user?.name ?? "Someone"}</p>
                  <p className="text-xs text-muted-foreground">{wfhRangeLine(r)}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.quarter}: {r.quarterUsed} of {r.quota} approved days used
                  </p>
                  {decidesAsLine(r) && <p className="text-xs text-muted-foreground">{decidesAsLine(r)}</p>}
                  {r.reason && <p className="mt-1 text-xs">“{r.reason}”</p>}
                </div>
              </div>
              {r.overQuota && (
                <p>
                  <Badge variant="warning">Over quota</Badge>
                </p>
              )}
              {rejecting === r.id ? (
                <div className="grid gap-2">
                  <Label htmlFor={`wfh-reject-${r.id}`} className="text-xs">
                    Why (required)
                  </Label>
                  <Textarea id={`wfh-reject-${r.id}`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
                  <div className="flex flex-wrap gap-2">
                    <Button variant="destructive" className="min-h-[44px]" disabled={!note.trim() || decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "REJECT", text: note.trim() })}>
                      Reject
                    </Button>
                    <Button variant="ghost" className="min-h-[44px]" onClick={() => setRejecting(null)}>
                      Back
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button className="min-h-[44px] sm:min-h-8" size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "APPROVE" })}>
                    Approve
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-[44px] sm:min-h-8"
                    onClick={() => {
                      setRejecting(r.id);
                      setNote("");
                    }}
                  >
                    Reject…
                  </Button>
                  <WfhAdminCancel request={r} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/* ---------------------------------- admin ---------------------------------- */

const allowanceText = (quota: number) => `Allowance ${quota} ${quota === 1 ? "day" : "days"} per person per quarter`;

export function WfhReportView() {
  const on = useWfhEnabled();
  const quarters = useMemo(() => recentQuarters(todayKey(), 6), []);
  const [quarter, setQuarter] = useState(quarters[0]);
  const report = useQuery({ queryKey: ["attendance", "wfh", "report", quarter], queryFn: () => wfhApi.report(quarter), enabled: on, retry: false });
  const requests = useQuery({ queryKey: ["attendance", "wfh", "requests", quarter], queryFn: () => wfhApi.requests(quarter), enabled: on, retry: false });
  if (!on) return <EmptyState icon={Home} title="Work from home is not switched on" description="Turn it on in Workspace Settings, Attendance & Leave." />;
  const people = report.data?.people ?? [];
  return (
    <SectionCard
      title="Work from home by quarter"
      description={report.data ? allowanceText(report.data.quota) : undefined}
      headingId="wfh-report"
      action={<Segmented label="Quarter" value={quarter} onChange={setQuarter} options={quarters.slice(0, 4).map((q) => ({ value: q, label: q }))} />}
    >
      {report.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" />}
      {report.isError && <CardError message="The report could not be loaded." onRetry={() => runInBackground(report.refetch())} />}
      {report.data && people.length === 0 && <EmptyState compact icon={Home} title="No one to show" description="People appear here once they are in the workspace." />}
      {people.length > 0 && (
        <div className="min-w-0 overflow-x-auto rounded-md border border-border">
          <table className="w-full border-collapse text-sm" aria-label={`Work from home, ${quarter}`}>
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="px-3 py-2 font-medium">Person</th>
                <th scope="col" className="px-3 py-2 font-medium">Work mode</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Approved</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Pending</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Remaining</th>
                <th scope="col" className="px-3 py-2 font-medium">Flag</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.userId} className="border-t border-border">
                  <th scope="row" className="px-3 py-2 text-left font-medium">
                    <span className="block truncate">{p.name}</span>
                    {p.department && <span className="block truncate text-xs font-normal text-muted-foreground">{p.department}</span>}
                  </th>
                  <td className="px-3 py-2 text-muted-foreground">{p.eligible ? (p.workMode ?? "Not set").toLowerCase() : "Not eligible"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{p.approved}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{p.pending}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{p.remaining ?? "–"}</td>
                  <td className="px-3 py-2">{p.overQuota && <Badge variant="warning">Over quota</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="grid min-w-0 gap-2">
        <h3 className="text-sm font-medium">Requests this quarter</h3>
        {requests.isLoading && <Skeleton className="h-20 w-full" aria-busy="true" />}
        {requests.isError && <CardError message="The requests could not be loaded." onRetry={() => runInBackground(requests.refetch())} />}
        {requests.data && requests.data.items.length === 0 && <p className="text-xs text-muted-foreground">No pending or approved requests in {quarter}.</p>}
        {requests.data && requests.data.items.length > 0 && (
          <div className="min-w-0 overflow-x-auto rounded-md border border-border">
            <table className="w-full border-collapse text-sm" aria-label={`Work-from-home requests, ${quarter}`}>
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th scope="col" className="px-3 py-2 font-medium">Person</th>
                  <th scope="col" className="px-3 py-2 font-medium">Dates</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Days</th>
                  <th scope="col" className="px-3 py-2 font-medium">Status</th>
                  <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {requests.data.items.map((r) => (
                  <tr key={r.id} className="border-t border-border">
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      <span className="block truncate">{r.user?.name ?? "Someone"}</span>
                    </th>
                    <td className="px-3 py-2 tabular-nums">{r.startDate === r.endDate ? r.startDate : `${r.startDate} to ${r.endDate}`}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.days}</td>
                    <td className="px-3 py-2">
                      <Badge variant={r.status === "APPROVED" ? "success" : "secondary"}>{r.status === "APPROVED" ? "Approved" : "Pending"}</Badge>
                      {r.overQuota && <Badge variant="warning" className="ml-1">Over quota</Badge>}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <WfhAdminCancel request={r} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Cancelling a request gives the days back and emails the person your reason.</p>
      </div>
    </SectionCard>
  );
}
