/**
 * One payroll month: the state and its actions, the figures, the new joiners and leavers check, the pending items and
 * preview, what changed since the lock, the version history and the checklist. Which buttons show comes from the
 * server's `can`; the browser decides nothing about who may do what (plan 7 D18).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, Download, Lock, LockOpen, Send } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { permissions, type HrPayrollMonthView } from "@timesheet/shared";
import { useAuthStore } from "../../store/auth";
import { HR_PAYROLL_OFF_BANNER, HR_PAYROLL_YOUR_FIGURES_CHANGED, approversNote, personDayLine, personStatusLabel, HR_PAYROLL_PREVIEW_ADMIN_ONLY, canLoadPayrollPreview, checklistLine, lockedLine, monthStateText, monthStateTone, monthTitle, payrollServerMessage, requesterWaitingLine, waitingLine } from "../../lib/hr-payroll";
import { hrExpiryDay } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrPayrollApi, hrPayrollChangesKey, hrPayrollMonthKey, hrPayrollPreviewKey } from "../../services/hr-api";
import { PayrollPendingPanel } from "../attendance/PayrollPendingPanel";
import { PayrollPreviewTable } from "../attendance/PayrollPreviewTable";
import { SectionCard } from "../attendance/attendance-ui";
import { HrPageHeader, revealProps } from "./ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrPayrollChanges } from "./HrPayrollChanges";
import { ApproveLockDialog, CancelLockDialog, SendBackDialog, SendLockDialog } from "./HrPayrollLockDialogs";
import { PayrollLoadError } from "./HrPayrollMonthList";
import { HrPayrollPeopleCheck } from "./HrPayrollPeopleCheck";
import { HrPayrollExportDialog } from "./HrPayrollExportDialog";
import { HrPayrollReopenDialog } from "./HrPayrollReopenDialog";

type Dialogs = "send" | "approve" | "sendBack" | "cancel" | "reopen" | "export" | null;

const NO_PERMISSIONS: string[] = [];

/** Payroll figures are shown as they are: no count-up, so a half-animated number is never read as a total. */
function TileValue({ value }: Readonly<{ value: number | null }>) {
  if (value === null) return <>–</>;
  return <>{value.toLocaleString("en-US")}</>;
}

function Tiles({ v }: Readonly<{ v: HrPayrollMonthView }>) {
  const tiles: Array<[string, number | null]> = [
    ["People", v.people],
    ["Joined", v.newPeople],
    ["Leaving", v.leavers],
    ["Paid days", v.totals.paidDays],
    ["Loss of pay days", v.totals.lopDays],
    ["Pending items", v.totals.pendingItems]
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
      {tiles.map(([label, value], i) => (
        <div key={label} {...revealProps(i, "flex min-w-0 flex-col-reverse justify-end rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35")}>
          <dd className="text-2xl font-black tracking-tight tabular-nums">
            <TileValue value={value} />
          </dd>
          <dt className="text-xs text-muted-foreground">{label}</dt>
        </div>
      ))}
    </dl>
  );
}

const LOCK_STEPS = ["Check figures", "Send for approval", "Second person approves and locks"];
/** Steps already finished, read from the month's state. Display only: what anyone may do still comes from `can`. */
const LOCK_STEPS_DONE: Record<HrPayrollMonthView["state"], number> = { OPEN: 0, LOCK_REQUESTED: 2, LOCKED: 3, REOPEN_REQUESTED: 3 };

function stepMarkerClass(i: number, done: number): string {
  if (i < done) return "bg-primary text-primary-foreground";
  if (i === done) return "border-2 border-primary text-primary";
  return "border-2 border-border text-muted-foreground";
}

function LockSteps({ state }: Readonly<{ state: HrPayrollMonthView["state"] }>) {
  const done = LOCK_STEPS_DONE[state];
  return (
    <ol aria-label="Progress towards locking the month" className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3 shadow-xs lg:flex-row lg:items-center">
      {LOCK_STEPS.map((label, i) => (
        <li key={label} aria-current={i === done ? "step" : undefined} className={`flex min-w-0 items-center gap-3 ${i < LOCK_STEPS.length - 1 ? "lg:flex-1" : ""}`}>
          <span aria-hidden="true" className={`grid h-6 w-6 shrink-0 place-items-center rounded-md text-xs font-semibold ${stepMarkerClass(i, done)}`}>
            {i < done ? <Check className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <span className={`min-w-0 text-sm ${i <= done ? "font-semibold" : "text-muted-foreground"}`}>
            {label}
            {i < done && <span className="sr-only"> (done)</span>}
          </span>
          {i < LOCK_STEPS.length - 1 && (
            <span aria-hidden="true" className="hidden h-1.5 min-w-4 flex-1 overflow-hidden rounded-full bg-muted lg:block">
              <span className={`block h-full origin-left rounded-full bg-primary motion-safe:transition-transform motion-safe:duration-500 ${i < done ? "scale-x-100" : "scale-x-0"}`} />
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

function StateLines({ v, onResend, resending }: Readonly<{ v: HrPayrollMonthView; onResend: () => void; resending: boolean }>) {
  const req = v.lockRequest;
  const waiting = v.state === "LOCK_REQUESTED" || v.state === "REOPEN_REQUESTED";
  const approvers = waiting ? approversNote(v.approvers) : null;
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge variant={monthStateTone(v.state)}>{monthStateText(v)}</Badge>
        {lockedLine(v) && <span className="min-w-0 break-words text-muted-foreground">{lockedLine(v)}</span>}
      </p>
      {req && (
        <p className="min-w-0 break-words text-muted-foreground">
          {`Sent for lock approval by ${req.requestedBy.name} on ${hrExpiryDay(req.requestedAt)}. ${waitingLine(req.daysWaiting)}.`}
          {req.expired && " It is too old: send it again."}
          {req.stale && !req.expired && " The figures changed since it was sent: send it again."}
        </p>
      )}
      {req && !v.can.approveLock && v.approveRefusal === null && v.can.cancelRequest && <p className="text-muted-foreground">{requesterWaitingLine(req.requestedBy.name)}</p>}
      {req && v.approveRefusal && <p className="text-muted-foreground">{v.approveRefusal.message}</p>}
      {approvers && (
        <p role={approvers.tone === "warning" ? "alert" : "status"} className={`min-w-0 break-words rounded-md border p-2 ${approvers.tone === "warning" ? "border-warning/40 bg-warning/10" : "border-border bg-muted/40"}`}>
          {approvers.tone === "info" && <Badge variant="outline" className="mr-2">Fallback</Badge>}
          {approvers.text}
        </p>
      )}
      {req && v.can.cancelRequest && (req.stale || req.expired) && (
        <div>
          <Button variant="outline" className="min-h-[44px]" disabled={resending} onClick={onResend}>
            <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {resending ? "Sending..." : "Send again"}
          </Button>
        </div>
      )}
      {v.sentBack && (
        <p role="status" className="min-w-0 break-words rounded-md border border-warning/40 bg-warning/10 p-2">
          {`${v.sentBack.by.name} sent this back on ${hrExpiryDay(v.sentBack.at)}: ${v.sentBack.reason}`}
        </p>
      )}
      {v.state === "REOPEN_REQUESTED" && (
        <p className="text-muted-foreground">
          A re-open is waiting for approval.{" "}
          <Link to="/app/people/approvals" className="focus-ring rounded text-primary underline-offset-2 hover:underline">
            Open HR approvals
          </Link>
        </p>
      )}
    </div>
  );
}

function ViewerRow({ row }: Readonly<{ row: NonNullable<HrPayrollMonthView["viewerRow"]> }>) {
  return (
    <SectionCard className="rounded-xl" title="Your row" description="You are in this month's payroll too. This is what would be locked for you.">
      <div data-viewer="true" className="grid min-w-0 gap-1.5 rounded-xl border border-primary/40 bg-primary/5 p-3 text-sm">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words font-medium">{row.user.name}</span>
          <Badge>You</Badge>
          {row.employeeCode && <span className="text-xs text-muted-foreground">{row.employeeCode}</span>}
          <Badge variant="outline">{personStatusLabel(row.status, row)}</Badge>
        </p>
        <p className="text-muted-foreground">{[personDayLine(row), `Paid days ${row.paidDays}`, `Loss of pay days ${row.lopDays}`].filter(Boolean).join(". ")}.</p>
        {row.changedSinceLastLock === true && (
          <p role="status" className="min-w-0 break-words font-medium text-warning-ink">
            {HR_PAYROLL_YOUR_FIGURES_CHANGED}
          </p>
        )}
      </div>
    </SectionCard>
  );
}

function versionLine(x: HrPayrollMonthView["versions"][number]): string {
  const by = x.lockedBy ? " by " + x.lockedBy.name : "";
  const prepared = x.preparedBy ? ", prepared by " + x.preparedBy.name : "";
  return "Locked " + hrExpiryDay(x.lockedAt) + by + prepared;
}

function History({ v }: Readonly<{ v: HrPayrollMonthView }>) {
  if (v.versions.length === 0) return null;
  return (
    <SectionCard className="rounded-xl" title="Version history" description="Every lock keeps its figures. A later version never replaces an earlier one.">
      <ul className="grid min-w-0 gap-1.5" aria-label="Versions">
        {v.versions.map((x) => (
          <li key={x.version} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-border p-2 text-sm">
            <Badge variant="outline">{`Version ${x.version}`}</Badge>
            <span className="min-w-0 break-words text-muted-foreground">
              {versionLine(x)}
            </span>
            {x.forced && <Badge variant="warning">Locked with items pending</Badge>}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function Checklist({ v }: Readonly<{ v: HrPayrollMonthView }>) {
  return (
    <SectionCard className="rounded-xl" title="Payroll checklist" description="The steps HR and Finance follow for this month.">
      <p className="text-sm text-muted-foreground">
        {v.checklist ? checklistLine(v.checklist) : "No checklist for this month."}{" "}
        <Link to={v.checklist ? `/app/people/checklists/${encodeURIComponent(v.checklist.runId)}` : "/app/people/checklists"} className="focus-ring inline-flex min-h-[44px] items-center rounded text-primary underline-offset-2 hover:underline">
          {v.checklist ? "Open the checklist" : "Start one in Checklists"}
        </Link>
      </p>
    </SectionCard>
  );
}

export function HrPayrollMonthPage({ month }: Readonly<{ month: string }>) {
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const role = useAuthStore((s) => s.user?.role);
  const on = status?.enabled.payroll === true;
  const q = useQuery({ queryKey: hrPayrollMonthKey(month), queryFn: () => hrPayrollApi.month(month), retry: false });
  const v = q.data;
  // D2: the preview route keeps its ADMIN rule with payroll off, so an HR user without ADMIN never asks it (no 403 panel).
  const previewOk = v !== undefined && canLoadPayrollPreview(v.can.export, on, role);
  const preview = useQuery({ queryKey: hrPayrollPreviewKey(month), queryFn: () => hrPayrollApi.preview(month), enabled: previewOk, retry: false });
  const changes = useQuery({ queryKey: hrPayrollChangesKey(month), queryFn: () => hrPayrollApi.changes(month), enabled: v?.state === "LOCKED" && v.can.viewChanges, retry: false });
  const resend = useMutation({
    mutationFn: () => hrPayrollApi.resendLock(month),
    onSuccess: async () => {
      toast.success("Sent again", { description: monthTitle(month) });
      await qc.invalidateQueries({ queryKey: ["hr", "payroll"] });
    },
    onError: (err) => toast.error("That didn't work", { description: payrollServerMessage(err) })
  });
  const close = () => setDialog(null);
  const can = v?.can;
  const bankChanged = changes.data?.changes.filter((c) => c.bankChangedAfterLock).length ?? 0;
  const actions = v && can && (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {on && can.sendForLock && (
        <Button className="min-h-[44px]" onClick={() => setDialog("send")}>
          <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Send for lock approval
        </Button>
      )}
      {can.approveLock && (
        <Button className="min-h-[44px]" onClick={() => setDialog("approve")}>
          <Lock className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Approve and lock
        </Button>
      )}
      {can.sendBack && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setDialog("sendBack")}>
          Send back
        </Button>
      )}
      {can.cancelRequest && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setDialog("cancel")}>
          Cancel request
        </Button>
      )}
      {on && can.askReopen && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setDialog("reopen")}>
          <LockOpen className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Ask to re-open
        </Button>
      )}
      {can.export && (
        <Button variant="outline" className="min-h-[44px]" onClick={() => setDialog("export")}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Export
        </Button>
      )}
    </div>
  );
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={monthTitle(month)} icon={CalendarDays} crumbLabel="Payroll month" actions={actions || undefined} />
      {held.includes(permissions.HR_PAYROLL) && (
        <div>
          <Button asChild variant="outline" className="min-h-[44px]">
            <Link to="/app/people/payroll">Back to Payroll</Link>
          </Button>
        </div>
      )}
      {status && !on && <p className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">{HR_PAYROLL_OFF_BANNER}</p>}
      {q.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading the payroll month" />}
      {q.isError && <PayrollLoadError error={q.error} onRetry={() => runInBackground(q.refetch())} />}
      {v && (
        <>
          <StateLines v={v} onResend={() => resend.mutate()} resending={resend.isPending} />
          <LockSteps state={v.state} />
          <Tiles v={v} />
          {v.viewerRow && <ViewerRow row={v.viewerRow} />}
          <div className={can?.export ? "grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_19rem]" : "grid min-w-0 gap-4"}>
          {(can?.export || (v.state === "LOCKED" && can?.viewChanges)) && (
          <div className="grid min-w-0 gap-4 max-xl:order-last">
          {can?.export && (
            <SectionCard className="rounded-xl [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-primary/5" title="Figures" description="One row per person. The files carry everyone.">
              <div className="grid min-w-0 gap-3">
                {status && !previewOk && <p className="text-sm text-muted-foreground">{HR_PAYROLL_PREVIEW_ADMIN_ONLY}</p>}
                {preview.isLoading && <Skeleton className="h-32 w-full" aria-busy="true" aria-label="Loading the preview" />}
                {preview.isError && <PayrollLoadError error={preview.error} onRetry={() => runInBackground(preview.refetch())} />}
                {preview.data && preview.data.pending.total > 0 && <PayrollPendingPanel pending={preview.data.pending} locked={v.state === "LOCKED"} />}
                {preview.data && <PayrollPreviewTable report={preview.data} />}
              </div>
            </SectionCard>
          )}
          {v.state === "LOCKED" && can?.viewChanges && <HrPayrollChanges month={month} />}
          </div>
          )}
          <div className="grid min-w-0 gap-4">
            <HrPayrollPeopleCheck check={v.peopleCheck} />
            <Checklist v={v} />
            <History v={v} />
          </div>
          </div>
          <SendLockDialog open={dialog === "send"} month={month} pendingTotal={preview.data?.pending.total ?? v.totals.pendingItems} onClose={close} />
          <ApproveLockDialog open={dialog === "approve"} month={month} view={v} onClose={close} />
          <SendBackDialog open={dialog === "sendBack"} month={month} onClose={close} />
          <CancelLockDialog open={dialog === "cancel"} month={month} onClose={close} />
          <HrPayrollReopenDialog open={dialog === "reopen"} month={month} version={v.version ?? 1} onClose={close} />
          <HrPayrollExportDialog open={dialog === "export"} view={v} bankChangedCount={bankChanged} onClose={close} />
        </>
      )}
    </div>
  );
}
