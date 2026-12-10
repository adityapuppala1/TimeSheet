/**
 * The monthly payroll export (admins: ADMIN and SUPER_ADMIN, the role the API checks). 7.0.0 shipped
 * the per-person report and its CSV; 7.x makes it payroll-ready:
 *
 *   - a month picker and the Department / Manager / Location filters (the URL-backed TeamFilterBar);
 *   - a preview table with a TOTAL row (payable days, loss of pay, absent, leave, pending items);
 *   - a pending-items panel (leave, corrections, late-mark proposals, open punch-outs) with links to
 *     where each is decided;
 *   - two downloads, both authenticated blob requests: the summary CSV (totals + Notes with the
 *     payable-days formula) and the daily register (muster roll) with its legend;
 *   - while the workspace has the month lock on: a locked badge (who, when), Lock (with "lock anyway"
 *     when items are pending) and Unlock (a reason is required) confirmations. A locked month's
 *     figures and files come from its snapshot, unchanged.
 *
 * All rules live in lib/payroll.ts (unit-tested); the API is the authority for every one of them.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, Lock, LockOpen } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { saveBlob } from "../../lib/download";
import {
  PREVIEW_ROWS,
  UNLOCK_REASON,
  exportFilename,
  isMonthKey,
  lastMonth,
  lockActions,
  lockedLine,
  monthLabel,
  optionalColumns,
  pendingBreakdown,
  pendingFromError,
  pendingKindLabel,
  serverMessage,
  unlockReasonProblem,
  type PayrollReportDto,
  type PayrollRowDto,
  type PendingItem
} from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { useTeamFilters } from "../../lib/team-filters";
import { api } from "../../services/api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { CardError, SectionCard, todayKey } from "./attendance-ui";
import { TeamFilterBar } from "./TeamFilterBar";

/** Kept for existing imports: the month before `today` as YYYY-MM. */
export { lastMonth };

type Num = (r: PayrollRowDto) => number | undefined;

export function PayrollExportCard() {
  const role = useAuthStore((s) => s.user?.role);
  const admin = role === "ADMIN" || role === "SUPER_ADMIN";
  const [month, setMonth] = useState(lastMonth(todayKey()));
  const valid = isMonthKey(month);
  const filters = useTeamFilters();
  const { filterParams, active } = filters;
  const qc = useQueryClient();
  const [lockOpen, setLockOpen] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);

  const queryKey = ["leave", "payroll", month, filterParams] as const;
  const q = useQuery({
    queryKey,
    queryFn: async () => (await api.get<PayrollReportDto>("/leave/payroll", { params: { month, ...filterParams } })).data,
    enabled: admin && valid
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["leave", "payroll", month] });

  const download = useMutation({
    mutationFn: async (kind: "summary" | "register") => {
      const url = kind === "summary" ? "/leave/payroll" : "/leave/payroll/register";
      const params = { month, ...filterParams, ...(kind === "summary" ? { format: "summary" } : {}) };
      return { kind, blob: (await api.get(url, { params, responseType: "blob" })).data as Blob };
    },
    onSuccess: ({ kind, blob }) => saveBlob(blob, exportFilename(kind, month, active > 0)),
    onError: () => toast.error("Could not download the file", { description: "Try again. A month being locked right now cannot be exported for a moment." })
  });

  if (!admin) return null;
  const report = q.data;
  const actions = lockActions(report?.lock, admin);

  return (
    <SectionCard
      title="Payroll export"
      description="One row per person for a calendar month: working days, present, leave by type, holidays, weekly offs, absent, late marks, loss of pay and payable days. The summary file explains every figure in its Notes."
    >
      <div className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="payroll-month">Month</Label>
            <Input id="payroll-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="min-h-[44px] w-44" />
          </div>
          <Button className="min-h-[44px]" disabled={!valid || download.isPending} onClick={() => download.mutate("summary")}>
            <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Export summary
          </Button>
          <Button variant="outline" className="min-h-[44px]" disabled={!valid || download.isPending} onClick={() => download.mutate("register")}>
            <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Export register
          </Button>
          {actions.show && report?.lock.status === "OPEN" && (
            <Button variant="outline" className="min-h-[44px]" disabled={!actions.canLock} onClick={() => setLockOpen(true)}>
              <Lock className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Lock month
            </Button>
          )}
          {actions.show && actions.canUnlock && (
            <Button variant="outline" className="min-h-[44px]" onClick={() => setUnlockOpen(true)}>
              <LockOpen className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Unlock month
            </Button>
          )}
        </div>
        <TeamFilterBar filters={filters} showSort={false} showGroup={false} />

        {q.isLoading && <Skeleton className="h-40 w-full" />}
        {q.isError && <CardError message={serverMessage(q.error, "The payroll preview could not be loaded.")} onRetry={() => runInBackground(q.refetch())} />}
        {report && (
          <>
            <StatusLines report={report} why={actions.show ? actions.why : null} filtered={active > 0} />
            <Totals report={report} />
            {report.pending.total > 0 && <PendingPanel pending={report.pending} locked={report.lock.status === "LOCKED"} />}
            <PreviewTable report={report} />
          </>
        )}
      </div>

      {report && (
        <LockDialog
          open={lockOpen}
          month={month}
          pendingTotal={report.lockedSnapshot ? 0 : report.pending.total}
          onClose={() => setLockOpen(false)}
          onDone={() => {
            setLockOpen(false);
            runInBackground(refresh());
          }}
        />
      )}
      <UnlockDialog
        open={unlockOpen}
        month={month}
        onClose={() => setUnlockOpen(false)}
        onDone={() => {
          setUnlockOpen(false);
          runInBackground(refresh());
        }}
      />
    </SectionCard>
  );
}

function StatusLines({ report, why, filtered }: Readonly<{ report: PayrollReportDto; why: string | null; filtered: boolean }>) {
  const lock = report.lock;
  return (
    <div className="grid gap-1.5 text-xs text-muted-foreground">
      {lock.enabled && lock.status === "LOCKED" && (
        <p className="flex flex-wrap items-center gap-1.5">
          <Badge variant="info">
            <Lock className="mr-1 h-3 w-3" aria-hidden="true" />
            Locked
          </Badge>
          <span>
            {lockedLine(lock)}. Version {lock.version}
            {lock.forced ? `, locked with ${lock.pendingAtLock ?? 0} pending item(s)` : ""}. These figures and both files come from the locked snapshot and do not change.
          </span>
        </p>
      )}
      {lock.enabled && lock.status === "OPEN" && (
        <p className="flex flex-wrap items-center gap-1.5">
          <Badge variant="muted">Open</Badge>
          <span>Live figures. {lock.lastUnlock ? `Unlocked by ${lock.lastUnlock.by?.name ?? "an administrator"}: "${lock.lastUnlock.reason}".` : ""}</span>
        </p>
      )}
      {why && <p>{why}</p>}
      {filtered && <p>Filtered: the preview and both files hold only the people the filters match.</p>}
      {report.leaveYearClosed && (
        <p className="flex items-center gap-1.5">
          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
          This month's leave year is closed. Treat this export as final.
        </p>
      )}
      {report.rules.absentIsUnpaid ? <p>Absent days count as loss of pay (workspace setting).</p> : <p>Absent days are listed apart and are not counted as unpaid: payroll decides.</p>}
    </div>
  );
}

function Totals({ report }: Readonly<{ report: PayrollReportDto }>) {
  const t = report.totals;
  const tiles: Array<[string, number]> = [
    ["People", t.people],
    ["Payable days", t.payableDays],
    ["Loss of pay days", t.lossOfPayDays],
    ["Absent (unapproved)", t.absent],
    ["Paid leave days", t.paidLeave],
    ["Pending items", t.pendingItems]
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 text-center sm:grid-cols-3 lg:grid-cols-6">
      {tiles.map(([label, value]) => (
        <div key={label} className="rounded-md border border-border p-2">
          <dd className="text-lg font-black tabular-nums">{value}</dd>
          <dt className="text-xs text-muted-foreground">{label}</dt>
        </div>
      ))}
    </dl>
  );
}

function PendingPanel({ pending, locked }: Readonly<{ pending: PayrollReportDto["pending"]; locked: boolean }>) {
  const shown = pending.items.slice(0, 8);
  return (
    <div role="status" className="grid gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
      <p className="flex items-start gap-1.5 font-medium">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
        {pending.total} item(s) still waiting: {pendingBreakdown(pending)}.
      </p>
      <p className="text-xs text-muted-foreground">
        {locked ? "These were waiting when the month was locked." : "Decide them before locking, or the figures may still change. Locking with items pending needs a second confirmation."}
      </p>
      <ul className="grid gap-1 text-xs">
        {shown.map((item: PendingItem) => (
          <li key={`${item.kind}-${item.id}`} className="flex flex-wrap items-center gap-1.5">
            <Badge variant="warning">{pendingKindLabel(item.kind)}</Badge>
            <span className="min-w-0 truncate">
              {item.name || "Someone"}, {item.date}
            </span>
            <Link to={item.link} className="text-primary underline-offset-2 hover:underline">
              Open
            </Link>
          </li>
        ))}
      </ul>
      {pending.total > shown.length && <p className="text-xs text-muted-foreground">and {pending.total - shown.length} more. All of them are under Attendance, Team, in Approvals.</p>}
    </div>
  );
}

function PreviewTable({ report }: Readonly<{ report: PayrollReportDto }>) {
  const opt = optionalColumns(report);
  const cols: Array<[string, Num]> = [
    ["Working", (r) => r.workingDays],
    ["Present", (r) => r.present],
    ["Leave", (r) => r.leaveDays],
    ["Unpaid leave", (r) => r.unpaidLeave],
    ["Holidays", (r) => r.holidays],
    ["Weekly offs", (r) => r.weeklyOffs],
    ["Absent", (r) => r.absent],
    ...(opt.late ? ([["Late", (r) => r.lateCount]] as Array<[string, Num]>) : []),
    ...(opt.lateMarks ? ([["Late-mark unpaid", (r) => r.lateMarkUnpaidDays]] as Array<[string, Num]>) : []),
    ...(opt.workHours ? ([["Overtime h", (r) => r.workOvertimeHours], ["Short h", (r) => r.workShortHours]] as Array<[string, Num]>) : []),
    ["Auto-closed", (r) => r.autoClosedDays],
    ["Loss of pay", (r) => r.lossOfPayDays],
    ["Payable", (r) => r.payableDays],
    ["Pending", (r) => r.pendingTotal]
  ];
  const rows = report.rows.slice(0, PREVIEW_ROWS);
  const total = (pick: Num) => Math.round(report.rows.reduce((s, r) => s + (pick(r) ?? 0), 0) * 100) / 100;
  if (report.rows.length === 0) return <p className="text-xs text-muted-foreground">Nobody to pay for this month with these filters.</p>;
  return (
    <div className="grid gap-1">
      <div className="max-h-[28rem] min-w-0 overflow-auto rounded-md border border-border">
        <table className="w-full text-xs">
          <caption className="sr-only">Payroll preview for {monthLabel(report.month)}</caption>
          <thead className="sticky top-0 bg-muted text-left">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Person
              </th>
              {cols.map(([h]) => (
                <th key={h} scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.userId} className="border-t border-border">
                <th scope="row" className="max-w-[14rem] truncate px-3 py-1.5 text-left font-normal">
                  {r.name}
                  {r.employeeCode ? <span className="ml-1 text-muted-foreground">({r.employeeCode})</span> : null}
                </th>
                {cols.map(([h, pick]) => (
                  <td key={h} className="px-2 py-1.5 text-right tabular-nums">
                    {pick(r) ?? 0}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot className="sticky bottom-0 bg-muted font-semibold">
            <tr className="border-t border-border">
              <th scope="row" className="px-3 py-2 text-left">
                Total ({report.totals.people})
              </th>
              {cols.map(([h, pick]) => (
                <td key={h} className="px-2 py-2 text-right tabular-nums">
                  {total(pick)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      {report.rows.length > PREVIEW_ROWS && (
        <p className="text-xs text-muted-foreground">
          Showing the first {PREVIEW_ROWS} of {report.rows.length} people; the totals and both files include everyone.
        </p>
      )}
    </div>
  );
}

function LockDialog({ open, month, pendingTotal, onClose, onDone }: Readonly<{ open: boolean; month: string; pendingTotal: number; onClose: () => void; onDone: () => void }>) {
  const [blocked, setBlocked] = useState<ReturnType<typeof pendingFromError>>(null);
  useEffect(() => {
    if (open) setBlocked(null);
  }, [open]);
  const lock = useMutation({
    mutationFn: async (force: boolean) => (await api.post("/leave/payroll/lock", { month, ...(force ? { force: true } : {}) })).data,
    onSuccess: () => {
      toast.success(`${monthLabel(month)} is locked`, { description: "Its figures are kept exactly as exported, and changes to it are refused until it is unlocked." });
      onDone();
    },
    onError: (err) => {
      const pending = pendingFromError(err);
      if (pending) setBlocked(pending);
      else toast.error("Could not lock the month", { description: serverMessage(err, "Try again.") });
    }
  });
  const waiting = blocked?.pending.total ?? pendingTotal;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="payroll-lock-dialog">
        <DialogHeader>
          <DialogTitle>Lock {monthLabel(month)}?</DialogTitle>
          <DialogDescription>
            The figures are saved as they are now and every export of this month returns exactly them. Punches, corrections, leave decisions and late-mark decisions for the month are refused until someone unlocks it with a reason. Other admins are told. The lock covers everyone in the workspace, whatever the filters.
          </DialogDescription>
        </DialogHeader>
        {waiting > 0 && (
          <p role="alert" className="rounded-md border border-warning/40 bg-warning/10 p-2 text-sm">
            {waiting} item(s) are still waiting{blocked ? `: ${pendingBreakdown(blocked.pending)}` : ""}. Locking now freezes the month without them.
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" className="min-h-[44px]" onClick={onClose}>
            Not yet
          </Button>
          {waiting > 0 ? (
            <Button variant="destructive" className="min-h-[44px]" disabled={lock.isPending} onClick={() => lock.mutate(true)}>
              Lock anyway
            </Button>
          ) : (
            <Button className="min-h-[44px]" disabled={lock.isPending} onClick={() => lock.mutate(false)}>
              Lock month
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UnlockDialog({ open, month, onClose, onDone }: Readonly<{ open: boolean; month: string; onClose: () => void; onDone: () => void }>) {
  const id = useId();
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  const problem = unlockReasonProblem(reason);
  const unlock = useMutation({
    mutationFn: async () => (await api.post("/leave/payroll/unlock", { month, reason: reason.trim() })).data,
    onSuccess: () => {
      toast.success(`${monthLabel(month)} is unlocked`, { description: "The locked snapshot is kept. Lock the month again when it is ready." });
      onDone();
    },
    onError: (err) => toast.error("Could not unlock the month", { description: serverMessage(err, "Try again.") })
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="payroll-unlock-dialog">
        <DialogHeader>
          <DialogTitle>Unlock {monthLabel(month)}?</DialogTitle>
          <DialogDescription>Changes to the month are allowed again and exports show live figures. The locked snapshot is kept, and the next lock saves a new version.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-reason`} className="text-sm font-medium">
            Reason (required)
          </label>
          <Textarea
            id={`${id}-reason`}
            rows={3}
            maxLength={UNLOCK_REASON.max}
            autoFocus
            value={reason}
            aria-describedby={`${id}-hint`}
            aria-invalid={reason.length > 0 && Boolean(problem)}
            onChange={(e) => setReason(e.target.value)}
          />
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            Other admins see this reason, and it is kept in the audit log. {reason.length > 0 && problem ? problem : ""}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" className="min-h-[44px]" onClick={onClose}>
            Keep it locked
          </Button>
          <Button variant="destructive" className="min-h-[44px]" disabled={Boolean(problem) || unlock.isPending} onClick={() => unlock.mutate()}>
            Unlock month
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
